"""Document-level memory (L1) assembly and the route document-card extension.

A card is full when the route supplies all four anchored fields, partial when it
falls back to the older plain-text summary, minimal when only chapter lessons
exist. The route normalizer must anchor document fields to real chunks and report
what it cannot locate. No model calls; nothing spends tokens.
"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from route_fixtures import PAGES, route_reply, seed_route

spec = importlib.util.spec_from_file_location("reviewer_layers", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
deep = server.deep_reading
route = server.reading_route
layers = server.memory_layers


class MemoryLayersTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.item = {"key": "TEST", "title": "Wavefront control methods", "doi": "10.1234/test"}
        self.corpus = deep.build_corpus(self.item, "PDF", PAGES)
        self.store = Mock()
        self.store._all_items.return_value = [self.item]
        self.store.deep_corpus.return_value = (self.item, self.corpus)
        for name, target in (("STORE", self.store), ("ROUTE_DIR", self.directory / "routes"),
                             ("DEEP_READING_DIR", self.directory / "deep"),
                             ("TERM_READING_DIR", self.directory / "terms"),
                             ("ANALYSIS_DIR", self.directory / "analysis")):
            patcher = patch.object(server, name, target)
            patcher.start()
            self.addCleanup(patcher.stop)
        gp = patch.object(server.term_reading.translation, "GLOSSARY_PATH", self.directory / "terminology.json")
        gp.start()
        self.addCleanup(gp.stop)

    def _store_route(self, document):
        reply = route_reply()
        reply["document"] = document
        plan = route.normalize(reply, self.corpus["chunks"])
        plan["paperTitle"] = "Test Paper"
        route.store(server.ROUTE_DIR, "TEST", self.corpus, plan=plan)
        return plan

    def test_card_is_full_when_route_supplies_anchored_document(self):
        self._store_route({
            "question": {"text": "本文要回答的核心问题。", "sourceIds": ["P0001C001"]},
            "methods": {"text": "关键方法。", "sourceIds": ["P0002C001"]},
            "findings": {"text": "主要结论。", "sourceIds": ["P0003C001"]},
            "limitations": {"text": "适用条件。", "sourceIds": ["P0004C001"]}})
        card = layers.document_card("TEST", server.ROUTE_DIR, server.DEEP_READING_DIR, server.load_analysis)
        self.assertEqual(card["completeness"], "full")
        self.assertEqual(card["title"], "Test Paper")
        question = card["document"]["question"]
        self.assertEqual((question["origin"], question["partial"]), ("route", False))
        self.assertEqual(question["sourceIds"], ["P0001C001"])
        self.assertEqual(question["pages"], [1])

    def test_card_is_partial_when_falling_back_to_plain_summary(self):
        server.ANALYSIS_DIR.mkdir()
        (server.ANALYSIS_DIR / "TEST.json").write_text(json.dumps({"title": "Old summary paper", "summary": {
            "research_question": "旧问题（第1页）。", "methods": "旧方法。",
            "findings": "旧结论。", "limitations": "旧局限。"}}), encoding="utf-8")
        card = layers.document_card("TEST", server.ROUTE_DIR, server.DEEP_READING_DIR, server.load_analysis)
        self.assertEqual(card["completeness"], "partial")
        self.assertEqual(card["document"]["question"]["origin"], "summary")
        self.assertTrue(card["document"]["question"]["partial"])
        self.assertEqual(card["document"]["question"]["sourceIds"], [])
        self.assertTrue(card["sources"]["summary"])

    def test_card_is_minimal_with_only_chapter_lessons(self):
        deep.save_section(server.DEEP_READING_DIR, "TEST", self.corpus, "overview",
                          {"title": "阅读导览", "intro": "建立主线。", "blocks": [{"title": "x", "body": "y"}]})
        card = layers.document_card("TEST", server.ROUTE_DIR, server.DEEP_READING_DIR, server.load_analysis)
        self.assertEqual(card["completeness"], "minimal")
        self.assertEqual(card["document"], {})
        self.assertEqual(len(card["sections"]), 1)
        self.assertTrue(card["sections"][0]["lessonAvailable"])
        self.assertEqual(card["sections"][0]["intro"], "建立主线。")

    def test_route_document_drops_unknown_sources_and_reports(self):
        plan = self._store_route({
            "question": {"text": "问题。", "sourceIds": ["P0001C001", "P9999C999"]},
            "methods": {"text": "方法。", "sourceIds": ["P9999C999"]}})
        self.assertEqual(plan["document"]["question"]["sourceIds"], ["P0001C001"])
        self.assertFalse(plan["document"]["question"]["unverified"])
        self.assertEqual(plan["document"]["methods"]["sourceIds"], [])
        self.assertTrue(plan["document"]["methods"]["unverified"])
        self.assertTrue(any("文档卡片" in n for n in plan["notices"]))

    def test_old_route_without_document_still_reads(self):
        seed_route(server.ROUTE_DIR, "TEST", self.corpus)  # fixture has no document
        card = layers.document_card("TEST", server.ROUTE_DIR, server.DEEP_READING_DIR, server.load_analysis)
        self.assertEqual(card["document"], {})
        self.assertEqual(card["completeness"], "partial")
        self.assertTrue(card["sources"]["route"])
        self.assertGreaterEqual(len(card["sections"]), 2)

    def test_trace_resolves_chunk_from_route_sources(self):
        self._store_route({"question": {"text": "问题。", "sourceIds": ["P0001C001"]}})
        hit = layers.trace("TEST", "P0018C001", server.ROUTE_DIR, server.DEEP_READING_DIR)
        self.assertTrue(hit["found"])
        self.assertEqual((hit["page"], hit["origin"]), (18, "route"))
        self.assertTrue(hit["text"])
        self.assertFalse(layers.trace("TEST", "P9999C999", server.ROUTE_DIR, server.DEEP_READING_DIR)["found"])

    def test_trace_resolves_chunk_from_lesson_sources(self):
        deep.save_section(server.DEEP_READING_DIR, "TEST", self.corpus, "overview",
                          {"title": "导览", "blocks": [{"title": "x", "body": "y",
                           "sources": [{"id": "P0002C001", "page": 2, "text": "原文片段"}]}]})
        hit = layers.trace("TEST", "P0002C001", server.ROUTE_DIR, server.DEEP_READING_DIR)
        self.assertTrue(hit["found"])
        self.assertEqual((hit["page"], hit["origin"], hit["section"]), (2, "lesson", "overview"))

    def test_deep_reading_state_index_and_section_are_free(self):
        deep.save_section(server.DEEP_READING_DIR, "TEST", self.corpus, "overview",
                          {"title": "阅读导览", "intro": "建立主线。", "blocks": [{"title": "x", "body": "y"}]})
        ws = server.reading_workspace()
        index = server.lessons.deep_reading_state(ws, "TEST")
        self.assertEqual(index["sections"][0]["id"], "overview")
        one = server.lessons.deep_reading_state(ws, "TEST", "overview")
        self.assertTrue(one["found"])
        self.assertEqual(one["lesson"]["intro"], "建立主线。")
        self.assertFalse(server.lessons.deep_reading_state(ws, "TEST", "nope")["found"])

    def test_route_reading_is_index_and_body_fetch_matches_saved(self):
        lesson = {"title": "阅读导览", "intro": "建立主线。",
                  "blocks": [{"title": "x", "body": "y", "sources": [{"id": "P0002C001", "page": 2, "text": "原文片段"}]}]}
        deep.save_section(server.DEEP_READING_DIR, "TEST", self.corpus, "overview", lesson)
        state = server.route_state("TEST")
        version = next(v for v in state["reading"] if v["sections"].get("overview"))
        entry = version["sections"]["overview"]
        self.assertEqual(entry["blocks"], 1)  # a count, not the body
        self.assertNotIn("sources", entry)
        self.assertNotIn("history", version)
        ws = server.reading_workspace()
        body = server.lessons.deep_reading_state(ws, "TEST", "overview", version["fingerprint"])
        self.assertTrue(body["found"])
        self.assertEqual(body["lesson"]["blocks"], lesson["blocks"])
        self.assertFalse(server.lessons.deep_reading_state(ws, "TEST", "overview", "no-such-fingerprint")["found"])

    def test_layers_view_assembles_cards_concepts_and_stale(self):
        self._store_route({
            "question": {"text": "问题。", "sourceIds": ["P0001C001"]},
            "methods": {"text": "方法。", "sourceIds": ["P0002C001"]},
            "findings": {"text": "结论。", "sourceIds": ["P0003C001"]},
            "limitations": {"text": "局限。", "sourceIds": ["P0004C001"]}})
        view = server.memory_layers_view()
        self.assertEqual(len(view["layers"]), 5)
        self.assertIn("concepts", view)
        card = next(c for c in view["papers"] if c["paper"] == "TEST")
        self.assertEqual(card["completeness"], "full")
        self.assertFalse(card["stale"])  # route matches the current corpus fingerprint


if __name__ == "__main__":
    unittest.main()