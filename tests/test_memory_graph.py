"""Memory graph correctness regressions.

A deep-read paper must appear even without a route or analysis; a concept's size
must count a paper once when it is both a route concept and a term lesson; and the
reader's confirmed glossary must merge a Chinese term with its English original.
Model calls are mocked away entirely — nothing here spends tokens.
"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from route_fixtures import PAGES, seed_route

spec = importlib.util.spec_from_file_location("reviewer_memory", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
deep = server.deep_reading


class MemoryGraphTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.item = {"key": "TEST", "title": "Wavefront control methods", "doi": "10.1234/test"}
        self.corpus = deep.build_corpus(self.item, "PDF", PAGES)
        self.store = Mock()
        self.store._all_items.return_value = [self.item]
        self.store.item.return_value = self.item
        for name, target in (("STORE", self.store), ("ROUTE_DIR", self.directory / "routes"),
                             ("DEEP_READING_DIR", self.directory / "deep"),
                             ("TERM_READING_DIR", self.directory / "terms"),
                             ("ANALYSIS_DIR", self.directory / "analysis")):
            patcher = patch.object(server, name, target)
            patcher.start()
            self.addCleanup(patcher.stop)
        # Only the confirmed seed glossary applies; no real terminology file leaks in.
        gp = patch.object(server.term_reading.translation, "GLOSSARY_PATH", self.directory / "terminology.json")
        gp.start()
        self.addCleanup(gp.stop)

    def test_deep_read_paper_appears_without_route_or_analysis(self):
        deep.save_section(server.DEEP_READING_DIR, "DEEP", self.corpus, "overview",
                          {"title": "阅读导览", "intro": "建立阅读主线。", "blocks": []})
        graph = server.memory_network()
        by_key = {p["key"]: p for p in graph["papers"]}
        self.assertIn("DEEP", by_key)
        self.assertTrue(by_key["DEEP"]["deepRead"])
        self.assertFalse(by_key["DEEP"]["routed"])
        self.assertEqual(by_key["DEEP"]["readSections"], 1)

    def test_concept_size_counts_a_paper_once_when_route_and_lesson_overlap(self):
        seed_route(server.ROUTE_DIR, "TEST", self.corpus)
        deep.save_section(server.TERM_READING_DIR, "TEST", self.corpus, "term-coronagraph",
                          {"title": "coronagraph", "term": "coronagraph", "blocks": []})
        graph = server.memory_network()
        node = next(c for c in graph["concepts"] if c["term"] == "coronagraph")
        self.assertEqual(sorted(node["papers"]), ["TEST"])
        self.assertEqual(node["lessons"], ["TEST"])
        self.assertEqual(node["size"], 1)  # double-counted as 2 before the fix

    def test_glossary_merges_chinese_term_with_english_original(self):
        seed_route(server.ROUTE_DIR, "TEST", self.corpus)  # coronagraph (English)
        server.ANALYSIS_DIR.mkdir()
        (server.ANALYSIS_DIR / "ZH.json").write_text(json.dumps(
            {"title": "中文综述", "terms": [{"term": "日冕仪", "explanation": "抑制恒星光。", "page": 1}]}), encoding="utf-8")
        graph = server.memory_network()
        node = next(c for c in graph["concepts"] if c["term"] == "coronagraph")
        self.assertEqual(sorted(node["papers"]), ["TEST", "ZH"])
        self.assertEqual(node["size"], 2)


if __name__ == "__main__":
    unittest.main()