"""A reading route is planned from the paper itself, paid for once, and feeds the memory graph.

Model calls are mocked; nothing here spends tokens.
"""
import importlib.util
import http.client
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import Mock, patch

from route_fixtures import PAGES, route_reply, seed_route

spec = importlib.util.spec_from_file_location("reviewer_route", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
deep = server.deep_reading
route = server.reading_route


class ReadingRouteTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.item = {"key": "TEST", "title": "Wavefront control methods", "doi": "10.1234/test"}
        self.corpus = deep.build_corpus(self.item, "PDF", PAGES)
        self.store = Mock()
        self.store.deep_corpus.return_value = (self.item, self.corpus)
        self.store.item.return_value = self.item
        self.config = {"configured": True, "model": "test-model", "baseUrl": "https://model.invalid/v1", "apiKey": "fake-for-tests"}
        for name, target in (("STORE", self.store), ("ROUTE_DIR", self.directory / "routes"), ("DEEP_READING_DIR", self.directory / "deep"),
                             ("TERM_READING_DIR", self.directory / "terms"), ("ANALYSIS_DIR", self.directory / "analysis"),
                             ("model_config", lambda: self.config)):
            patcher = patch.object(server, name, target)
            patcher.start()
            self.addCleanup(patcher.stop)

    def reply(self, value):
        content = value if isinstance(value, str) else json.dumps(value)
        return io.BytesIO(json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": content}}]}).encode())

    def serve(self):
        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.port = http.server_port
        worker = threading.Thread(target=http.serve_forever, daemon=True)
        worker.start()
        # Cleanups run last-in first-out: stop the loop, close the socket, then join the thread.
        self.addCleanup(worker.join)
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        return "/api/items/TEST/route"

    def call(self, path, payload=None):
        # http.client rather than urllib: the model is mocked by replacing urllib's opener.
        client = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(client.close)
        body = json.dumps(payload).encode() if payload is not None else None
        client.request("POST" if payload is not None else "GET", path, body, {"Content-Type": "application/json"})
        response = client.getresponse()
        return response.status, json.loads(response.read())

    def test_route_is_planned_once_from_the_paper_and_opened_for_free(self):
        with patch.object(server.urllib.request, "urlopen", side_effect=lambda *a, **k: self.reply(route_reply())) as model:
            url = self.serve()
            status, data = self.call(url, {})
            plan = data["plan"]
            self.assertEqual((status, data["cached"], model.call_count), (200, False, 1))
            instruction = json.loads(model.call_args.args[0].data)["messages"][-1]["content"]
            self.assertIn("[P0018C001] [PDF 第 18 页]", instruction)
            self.assertIn("不要套用通用模板", instruction)
            self.assertEqual([s["title"] for s in plan["sections"]], ["测量与校正回路", "暗区是怎么得到的"])
            self.assertTrue(all(s["id"].startswith("s-") and s["pages"] for s in plan["sections"]))
            self.assertEqual(plan["sections"][0]["concepts"], ["c1", "c2", "c3"])
            self.assertEqual([(c["id"], c["unverified"]) for c in plan["concepts"]], [("c1", False), ("c2", False), ("c3", True), ("c4", False)])
            self.assertEqual(plan["concepts"][0]["lessonId"], server.term_reading.term_id("wavefront sensor"))
            self.assertEqual([(l["source"], l["target"], l["type"]) for l in plan["links"]], [("c1", "c2", "supports"), ("c2", "c3", "leads-to")])
            joined = "\n".join(plan["notices"])
            self.assertIn("“dark hole”缺少可定位的原文片段", joined)
            self.assertIn("1 条关系指向了不存在的概念", joined)
            self.assertEqual(plan["coverage"]["pageCount"], 18)
            self.assertEqual(plan["model"], "test-model")
            status, again = self.call(url)
            self.assertEqual((status, again["plan"]["thesis"], again["draft"]), (200, plan["thesis"], None))
            self.assertTrue(self.call(url, {})[1]["cached"])
            self.assertEqual(model.call_count, 1)
            self.assertFalse(self.call(url, {"force": True})[1]["cached"])
            self.assertEqual(model.call_count, 2)

    def test_format_failure_is_kept_and_repaired_without_paying_again(self):
        url = self.serve()
        with patch.object(server.urllib.request, "urlopen", side_effect=lambda *a, **k: self.reply("Here is the route: {oops")) as model:
            status, data = self.call(url, {})
            self.assertEqual(status, 200)
            self.assertTrue(data["pending"])
            self.assertIsNone(data["plan"])
            self.assertEqual(data["draft"]["content"], "Here is the route: {oops")
            self.assertTrue(data["draft"]["formatError"])
            self.assertEqual(model.call_count, 1)
        # A saved attempt that a later parser can read is formatted locally, for free.
        entry = route.load(server.ROUTE_DIR, "TEST")["versions"][0]
        entry["draft"].update(content=json.dumps(route_reply()), finishReason="stop")
        route.store(server.ROUTE_DIR, "TEST", self.corpus, draft=entry["draft"])
        with patch.object(server.urllib.request, "urlopen", side_effect=AssertionError("No paid call for a repair")):
            status, data = self.call(url, {})
            self.assertEqual((status, data["cached"], data["pending"]), (200, True, False))
            self.assertEqual(data["plan"]["thesis"], route_reply()["thesis"])
            self.assertIsNone(data["draft"])
            self.assertTrue(self.call(url, {"repairOnly": True})[1]["cached"])

    def test_unusable_route_is_refused_without_losing_saved_text(self):
        url = self.serve()
        with patch.object(server.urllib.request, "urlopen", side_effect=lambda *a, **k: self.reply({"sections": [], "concepts": []})):
            status, data = self.call(url, {})
            # An unusable answer is kept as a pending attempt, never adopted as a route.
            self.assertEqual(status, 200)
            self.assertTrue(data["pending"])
            self.assertIn("阅读路线过短", data["draft"]["formatError"])
        saved = self.call(url)[1]
        self.assertIsNone(saved["plan"])
        self.assertEqual(json.loads(saved["draft"]["content"]), {"sections": [], "concepts": []})

    def test_changed_pdf_needs_a_new_route_and_keeps_the_old_one(self):
        with patch.object(server.urllib.request, "urlopen", side_effect=lambda *a, **k: self.reply(route_reply())) as model:
            url = self.serve()
            first = self.call(url, {})[1]["plan"]
            changed = deep.build_corpus(self.item, "PDF", PAGES + ["Appendix results. " * 70])
            self.store.deep_corpus.return_value = (self.item, changed)
            data = self.call(url)[1]
            # The route planned from the earlier file stays readable and is flagged as such.
            self.assertTrue(data["earlierPdf"])
            self.assertEqual(data["plan"]["thesis"], first["thesis"])
            self.assertEqual(len(data["versions"]), 1)
            self.assertEqual(data["fingerprint"] != data["versions"][0]["fingerprint"], True)
            self.call(url, {})
            self.assertEqual(model.call_count, 2)
            saved = self.call(url)[1]["versions"]
            self.assertEqual([v["thesis"] for v in saved], [first["thesis"], first["thesis"]])
            self.assertEqual(saved[1]["fingerprint"], self.call(url)[1]["fingerprint"])
            self.assertTrue(all(v["generatedAt"] for v in saved))


    def test_memory_graph_merges_concepts_across_papers_and_earlier_results(self):
        other = deep.build_corpus({**self.item, "key": "OTHER"}, "PDF", PAGES)
        seed_route(server.ROUTE_DIR, "TEST", self.corpus)
        second = route.normalize({"thesis": "另一篇论文。", "sections": [
            {"title": "恒星光的抑制", "goal": "怎样压低恒星光？", "pages": [2], "concepts": ["a1", "a2", "a3"]},
            {"title": "对比度的标定", "goal": "对比度怎样测得？", "pages": [1], "concepts": ["a3"]}],
            "concepts": [{"id": "a1", "term": "coronagraphs", "zh": "星冕仪", "kind": "method", "sourceIds": ["P0002C001"]},
                         {"id": "a2", "term": "apodizer", "zh": "切趾器", "kind": "prerequisite", "sourceIds": ["P0002C001"]},
                         {"id": "a3", "term": "contrast", "zh": "对比度", "kind": "result", "sourceIds": ["P0002C001"]}],
            "links": [{"source": "a2", "target": "a1", "type": "part-of", "fact": "切趾器是日冕仪的一部分。"}]}, other["chunks"])
        second["paperTitle"] = "Apodized coronagraphs"
        route.store(server.ROUTE_DIR, "OTHER", other, plan=second)
        (server.ANALYSIS_DIR).mkdir()
        (server.ANALYSIS_DIR / "THIRD.json").write_text(json.dumps({"title": "Sensing review", "terms": [
            {"term": "Wavefront  sensor", "explanation": "测量波前的器件。", "context": "综述中的定义。", "page": 3}]}), encoding="utf-8")
        deep.save_section(server.TERM_READING_DIR, "FOURTH", other, "term-dark", {"title": "dark hole", "term": "dark hole", "blocks": []})
        graph = server.memory_network()
        by_term = {c["term"]: c for c in graph["concepts"]}
        self.assertEqual(sorted(by_term["coronagraph"]["papers"]), ["OTHER", "TEST"])
        self.assertEqual((by_term["coronagraph"]["kind"], by_term["coronagraph"]["zh"]), ("core", "日冕仪"))
        # Each paper keeps its own concept id (numbered again when the route is saved),
        # so the chain can open that paper's concept card.
        self.assertEqual(by_term["coronagraph"]["papers"]["OTHER"]["id"], "c1")
        self.assertEqual(by_term["coronagraph"]["papers"]["TEST"]["id"], "c2")
        self.assertNotIn("id", by_term["wavefront sensor"]["papers"]["THIRD"])
        self.assertEqual(by_term["wavefront sensor"]["papers"]["THIRD"]["pages"], [3])
        self.assertEqual(by_term["dark hole"]["lessons"], ["FOURTH"])
        self.assertEqual(sorted((l["type"], l["paper"]) for l in graph["links"]),
                         [("leads-to", "TEST"), ("part-of", "OTHER"), ("supports", "TEST")])
        self.assertEqual({p["key"]: p["routed"] for p in graph["papers"]}, {"TEST": True, "OTHER": True, "THIRD": False, "FOURTH": False})
        self.assertIn({"id": "supports", "label": "支持"}, graph["relations"])
        self.assertIn({"id": "term", "label": "术语"}, graph["kinds"])
        self.serve()
        self.assertEqual(self.call("/api/memory")[1]["concepts"], graph["concepts"])

    def test_concept_keeps_its_own_name_unless_another_paper_spells_the_singular(self):
        names = server.memory_graph._display_term
        for term, variants, shown in [
            ("coronagraphs", ["coronagraph"], "coronagraph"),
            ("dark holes", ["dark hole"], "dark hole"),
            ("AO control loop", ["control loop", "wavefront control"], "AO control loop"),
            ("vortex coronagraph", ["vAPP coronagraph", "VortexCoronagraph"], "vortex coronagraph"),
            ("DMs", ["deformable mirrors", "deformable mirror"], "deformable mirror"),
            ("WFS", [], "WFS"),
            ("process", ["processes"], "process"),
        ]:
            with self.subTest(term=term):
                self.assertEqual(names(term, variants), shown)


if __name__ == "__main__":
    unittest.main()
