"""Reading routes decide what a paper calls for; lessons are written for those sections.

Model calls are mocked; nothing here spends tokens.
"""
import copy
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.request
from unittest.mock import Mock, patch

from route_fixtures import seed_route

spec = importlib.util.spec_from_file_location("reviewer_deep", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
deep = server.deep_reading
route = server.reading_route


class DeepReadingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.item = {"key": "TEST", "title": "Wavefront control methods", "doi": "10.1234/test"}
        self.pages = [f"Page {p}. The optical method measures the field and controls the residual. " * 8 for p in range(1, 19)]
        self.corpus = deep.build_corpus(self.item, "PDF", self.pages)
        self.store = Mock()
        self.store.deep_corpus.return_value = (self.item, self.corpus)
        self.config = {"configured": True, "model": "test-model", "baseUrl": "https://model.invalid/v1", "apiKey": "fake-for-tests"}

    def output(self, source_id="P0018C001"):
        return {"intro": "Understand the measurement and control loop.", "blocks": [
            {"title": "Measurement", "body": "An explanation of input, operation and output. $I=|E|^2$", "basis": "paper", "sourceIds": [source_id]},
            {"title": "Teaching example", "body": "These illustrative values are not paper measurements.", "basis": "background", "sourceIds": []},
        ]}

    def response(self, value):
        return io.BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(value)}}]}).encode())

    def test_full_pdf_and_long_pdf_report_actual_coverage(self):
        chunks, coverage = deep.select_context(self.corpus, "methods")
        self.assertEqual(coverage["includedPages"], list(range(1, 19)))
        self.assertFalse(coverage["partial"])
        self.assertIn("P0018C001", [c["id"] for c in chunks])
        selected, limited = deep.select_context(self.corpus, "methods", max_chars=3500)
        self.assertTrue(limited["partial"])
        self.assertIn(18, limited["includedPages"])
        self.assertEqual(limited["includedPages"], sorted({c["page"] for c in selected}))
        self.assertLessEqual(sum(len(c["text"]) + len(c["id"]) + 30 for c in selected), 3500)
        self.assertLess(limited["includedChunks"], limited["totalChunks"])
        everything, whole = deep.spread_context(self.corpus)
        self.assertEqual(len(everything), len(self.corpus["chunks"]))
        self.assertEqual(whole["characters"], sum(len(c["text"]) for c in everything))

    def test_missing_text_is_explicit_and_scans_cannot_trigger_generation(self):
        mixed = deep.build_corpus(self.item, "PDF", [self.pages[0], "", self.pages[-1]])
        _, coverage = deep.select_context(mixed, "overview")
        self.assertEqual(coverage["emptyPages"], [2])
        self.assertEqual(coverage["readablePages"], [1, 3])
        with self.assertRaisesRegex(ValueError, "正文不足"):
            deep.build_corpus(self.item, "PDF", ["", "scanned"])
        with self.assertRaisesRegex(ValueError, "正文不足"):
            deep.build_corpus(self.item, "PDF", ["Journal header and page number"] * 50)

    def test_zotero_attachment_extraction_uses_all_pages(self):
        store = server.ZoteroStore.__new__(server.ZoteroStore)
        store.item = Mock(return_value={**self.item, "attachments": [{"key": "PDF", "exists": True, "contentType": "application/pdf"}]})
        store.pdf_page = Mock(return_value={"page": 1})
        store._pdf_cache = {"PDF": {"pages": self.pages}}
        _, corpus = store.deep_corpus("TEST")
        self.assertEqual(corpus["pageCount"], 18)
        self.assertEqual(corpus["chunks"][-1]["page"], 18)
        store.item.return_value["attachments"] = []
        with self.assertRaisesRegex(ValueError, "本地 PDF"):
            store.deep_corpus("TEST")

    def test_citations_use_only_sent_chunks_and_keep_unverified_output(self):
        selected = self.corpus["chunks"][:1]
        output = self.output()
        result = deep.normalize_result(output, "methods", selected)
        self.assertTrue(result["blocks"][0]["unverified"])
        self.assertFalse(result["blocks"][0]["sources"])
        self.assertTrue(result["notices"])
        self.assertFalse(result["blocks"][1]["unverified"])
        output["blocks"][0]["sourceIds"] = ["P0001C001", "P0001C001"]
        verified = deep.normalize_result(output, "methods", selected)
        self.assertEqual(verified["blocks"][0]["sources"], selected)
        self.assertFalse(verified["notices"])
        for invalid in ([], "wrong", {"blocks": []}, {"blocks": [{"title": "bad", "body": "text", "basis": "fact"}]}):
            with self.assertRaises(ValueError):
                deep.normalize_result(invalid, "methods", selected)
        named = deep.normalize_result(output, "s-anything", selected, "路线里的标题")
        self.assertEqual(named["title"], "路线里的标题")

    def test_formula_teaching_requires_original_notation_and_separate_examples(self):
        chunks, coverage = deep.select_context(self.corpus, "formulas")
        instruction = deep.prompt(self.item, "formulas", chunks, coverage)
        for requirement in ("原文式（实际编号）", "上下标", "控制字符", "每个符号", "补充教学公式", "双重转义"):
            self.assertIn(requirement, instruction)
        # The teaching rules name no discipline; domain words belong to the reader's own glossary.
        teaching_rules = instruction.split("你是一位耐心、严谨的科研导师", 1)[1]
        for domain_word in ("光学", "wavefront", "机器学习训练"):
            self.assertNotIn(domain_word, teaching_rules)

    def test_lessons_follow_route_sections_and_keep_history(self):
        with patch.object(server, "STORE", self.store), patch.object(server, "ROUTE_DIR", self.directory / "routes"), \
                patch.object(server, "DEEP_READING_DIR", self.directory / "deep"), patch.object(server, "ANALYSIS_DIR", self.directory / "legacy"), \
                patch.object(server, "model_config", return_value=self.config), \
                patch.object(server.urllib.request, "urlopen", side_effect=lambda *a, **k: self.response(self.output())) as model:
            plan = seed_route(server.ROUTE_DIR, "TEST", self.corpus)
            section = plan["sections"][0]
            initial = server.generate_deep_chapter("TEST", section["id"])
            self.assertFalse(initial["cached"])
            self.assertEqual(initial["reading"]["sections"][section["id"]]["blocks"][0]["sources"][0]["page"], 18)
            request = json.loads(model.call_args.args[0].data)
            instruction = request["messages"][-1]["content"]
            self.assertIn("[P0018C001]", instruction)
            # The lesson is written for this section of this paper, not for a generic chapter.
            self.assertIn(section["goal"], instruction)
            self.assertIn(section["why"], instruction)
            self.assertIn("coronagraph（日冕仪）", instruction)
            self.assertIn(plan["thesis"], instruction)
            self.assertEqual(initial["reading"]["sections"][section["id"]]["title"], section["title"])
            self.assertTrue(server.generate_deep_chapter("TEST", section["id"])["cached"])
            self.assertEqual(model.call_count, 1)
            server.generate_deep_chapter("TEST", plan["sections"][1]["id"])
            regenerated = server.generate_deep_chapter("TEST", section["id"], True)
            self.assertEqual(len(regenerated["reading"]["history"][section["id"]]), 1)
            before = copy.deepcopy(regenerated["reading"])
            model.side_effect = lambda *a, **k: self.response({"blocks": []})
            pending = server.generate_deep_chapter("TEST", section["id"], True)
            self.assertTrue(pending["pending"])
            stored = deep.current_reading(server.DEEP_READING_DIR, "TEST", self.corpus)
            self.assertEqual(stored["sections"], before["sections"])
            self.assertEqual(stored["history"], before["history"])
            self.assertIn('"blocks": []', stored["drafts"][section["id"]]["content"])

    def test_fixed_chapters_are_read_only_and_missing_sections_are_refused(self):
        with patch.object(server, "STORE", self.store), patch.object(server, "ROUTE_DIR", self.directory / "routes"), \
                patch.object(server, "DEEP_READING_DIR", self.directory), patch.object(server, "model_config", side_effect=AssertionError("No paid call")):
            plan = seed_route(self.directory / "routes", "TEST", self.corpus)
            deep.save_section(self.directory, "TEST", self.corpus, "methods", {"title": "Saved", "blocks": []})
            self.assertTrue(server.generate_deep_chapter("TEST", "methods")["cached"])
            for section, message in (("overview", "阅读路线"), ("s-doesnotexist", "不在当前阅读路线")):
                with self.subTest(section=section), self.assertRaisesRegex(ValueError, message):
                    server.generate_deep_chapter("TEST", section)
            kept = [s for s in server.route_state("TEST")["lessons"] if s["id"] == "methods"]
            self.assertEqual([(s["legacy"], s["current"]) for s in kept], [(True, True)])
            self.assertEqual([(s["id"], s["legacy"]) for s in server.route_state("TEST")["lessons"]], [("methods", True)])

    def test_double_requests_only_call_model_once(self):
        with patch.object(server, "STORE", self.store), patch.object(server, "ROUTE_DIR", self.directory / "routes"), \
                patch.object(server, "DEEP_READING_DIR", self.directory), patch.object(server, "model_config", return_value=self.config), \
                patch.object(server.urllib.request, "urlopen", side_effect=lambda *a, **k: self.response(self.output())) as model:
            section = seed_route(server.ROUTE_DIR, "TEST", self.corpus)["sections"][0]
            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(lambda _: server.generate_deep_chapter("TEST", section["id"]), range(2)))
            self.assertEqual(model.call_count, 1)
            self.assertEqual(sorted(r["cached"] for r in results), [False, True])

    def test_other_papers_do_not_wait_for_a_running_generation(self):
        other = Mock()
        other.deep_corpus.return_value = ({**self.item, "key": "OTHER"}, deep.build_corpus({**self.item, "key": "OTHER"}, "PDF", self.pages))
        running = threading.Event()
        calls = []

        def slow(*args, **kwargs):
            calls.append(json.loads(args[0].data)["messages"][-1]["content"][:40])
            if not running.is_set():
                running.set()
                threading.Event().wait(1.5)
            return self.response(self.output())

        with patch.object(server, "ROUTE_DIR", self.directory / "routes"), patch.object(server, "DEEP_READING_DIR", self.directory), \
                patch.object(server, "model_config", return_value=self.config), patch.object(server.urllib.request, "urlopen", side_effect=slow) as model:
            first = seed_route(server.ROUTE_DIR, "TEST", self.corpus)["sections"][0]
            with patch.object(server, "STORE", other):
                second = seed_route(server.ROUTE_DIR, "OTHER", other.deep_corpus.return_value[1])["sections"][0]
            with ThreadPoolExecutor(max_workers=2) as pool:
                with patch.object(server, "STORE", self.store):
                    mine = pool.submit(server.generate_deep_chapter, "TEST", first["id"])
                    self.assertTrue(running.wait(3))
                with patch.object(server, "STORE", other):
                    theirs = pool.submit(server.generate_deep_chapter, "OTHER", second["id"])
                    self.assertFalse(theirs.result(timeout=10)["cached"])
                self.assertFalse(mine.result(timeout=10)["cached"])
            self.assertEqual(model.call_count, 2)

    def test_changed_pdf_creates_new_version_and_keeps_prior_results(self):
        value = {"blocks": [], "generatedAt": "test"}
        deep.save_section(self.directory, "TEST", self.corpus, "s-section", value)
        changed = deep.build_corpus(self.item, "PDF", self.pages + ["Appendix results. " * 70])
        self.assertEqual(deep.current_reading(self.directory, "TEST", changed)["sections"], {})
        deep.save_section(self.directory, "TEST", changed, "overview", value)
        self.assertEqual(len(deep.load(self.directory, "TEST")["versions"]), 2)
        self.assertEqual(deep.current_reading(self.directory, "TEST", self.corpus)["sections"]["s-section"], value)
        # A changed diagram/formula image can change PDF bytes while leaving
        # extracted text identical; that must invalidate the reading too.
        image_changed = deep.build_corpus(self.item, "PDF", self.pages, "different-pdf-bytes")
        self.assertNotEqual(image_changed["fingerprint"], self.corpus["fingerprint"])

    def test_api_opens_cache_and_never_calls_model(self):
        with patch.object(server, "STORE", self.store), patch.object(server, "ROUTE_DIR", self.directory / "routes"), \
                patch.object(server, "DEEP_READING_DIR", self.directory), patch.object(server, "ANALYSIS_DIR", self.directory / "legacy"), \
                patch.object(server, "model_config", side_effect=AssertionError("No model configuration needed to view cache")):
            plan = seed_route(server.ROUTE_DIR, "TEST", self.corpus)
            deep.save_section(self.directory, "TEST", self.corpus, plan["sections"][0]["id"], {"title": plan["sections"][0]["title"], "blocks": []})
            http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            worker = threading.Thread(target=http.serve_forever, daemon=True)
            worker.start()
            try:
                base = f"http://127.0.0.1:{http.server_port}/api/items/TEST"
                with urllib.request.urlopen(base + "/route") as response:
                    data = json.load(response)
                self.assertEqual(data["plan"]["thesis"], plan["thesis"])
                self.assertEqual(data["source"]["pageCount"], 18)
                self.assertEqual([s["title"] for s in data["lessons"]], [plan["sections"][0]["title"]])
                request = urllib.request.Request(base + "/deep-reading", data=json.dumps({"section": plan["sections"][0]["id"]}).encode(), headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request) as response:
                    self.assertTrue(json.load(response)["cached"])
                status = server.analysis_status("TEST")
                self.assertTrue(status["summary"] and status["route"])
                self.store.deep_corpus.side_effect = ValueError("PDF no longer available")
                with urllib.request.urlopen(base + "/route") as response:
                    missing = json.load(response)
                self.assertIsNone(missing["source"])
                self.assertEqual(missing["sourceError"], "PDF no longer available")
                self.assertIsNone(missing["fingerprint"])
                self.assertTrue(missing["earlierPdf"])
                self.assertEqual(missing["plan"]["thesis"], plan["thesis"])
            finally:
                http.shutdown()
                http.server_close()
                worker.join()


if __name__ == "__main__":
    unittest.main()
