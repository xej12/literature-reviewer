"""Topic synthesis (L2) and the cross-paper edge ledger (L4), with a mocked model.

Evidence enforcement, draft-before-parse, free cached opens, staleness and the
confirm/reject audit trail are all checked without spending a token.
"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from route_fixtures import PAGES, seed_route

spec = importlib.util.spec_from_file_location("reviewer_synthesis", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
deep = server.deep_reading
syn = server.synthesis
A, B = "AAAA1111", "BBBB2222"


def model_raw(reply):
    return json.dumps({"choices": [{"message": {"content": json.dumps(reply, ensure_ascii=False)}, "finish_reason": "stop"}],
                       "usage": {"prompt_tokens": 100, "completion_tokens": 50}})


def synthesis_reply():
    return {"thesis": "两篇共同说明残余波前误差决定对比度。",
            "claims": [
                {"kind": "consensus", "text": "两篇都把波前校正作为高对比度的前提。", "basis": "paper",
                 "sources": [{"paper": A, "sourceIds": ["P0018C001"]}, {"paper": B, "sourceIds": ["P0018C001"]}]},
                {"kind": "controversy", "text": "只有一篇支撑的争议。", "sources": [{"paper": A, "sourceIds": ["P0018C001"]}]},
                {"kind": "comparison", "text": "没有引用的比较。", "sources": [{"paper": A, "sourceIds": ["P9999C999"]}]},
                {"kind": "lineage", "text": "思路演进。", "basis": "inference",
                 "sources": [{"paper": B, "sourceIds": ["P0018C001"]}]},
            ],
            "edges": [
                {"source": {"paper": A, "concept": "c1"}, "target": {"paper": B, "concept": "c2"},
                 "type": "supports", "fact": "甲的传感器为乙的日冕仪提供误差信号。",
                 "sources": [{"paper": A, "sourceIds": ["P0018C001"]}, {"paper": B, "sourceIds": ["P0018C001"]}]},
                {"source": {"paper": A, "concept": "c1"}, "target": {"paper": B, "concept": "c2"},
                 "type": "supports", "fact": "缺少乙端证据。", "sources": [{"paper": A, "sourceIds": ["P0018C001"]}]},
                {"source": {"paper": A, "concept": "c404"}, "target": {"paper": B, "concept": "c2"},
                 "type": "supports", "fact": "端点概念不存在。",
                 "sources": [{"paper": A, "sourceIds": ["P0018C001"]}, {"paper": B, "sourceIds": ["P0018C001"]}]},
            ]}


class SynthesisTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.item = {"key": A, "title": "Paper A", "doi": "10.1234/a"}
        self.corpus = deep.build_corpus(self.item, "PDF", PAGES)
        self.store = Mock()
        self.store.demo = False
        self.store._all_items.return_value = [self.item]
        self.store.deep_corpus.return_value = (self.item, self.corpus)
        self.store.item.return_value = self.item
        for name, target in (("STORE", self.store), ("ROUTE_DIR", self.directory / "routes"),
                             ("DEEP_READING_DIR", self.directory / "deep"),
                             ("TERM_READING_DIR", self.directory / "terms"),
                             ("ANALYSIS_DIR", self.directory / "analysis"),
                             ("SYNTHESIS_DIR", self.directory / "synthesis")):
            patcher = patch.object(server, name, target)
            patcher.start()
            self.addCleanup(patcher.stop)
        gp = patch.object(server.term_reading.translation, "GLOSSARY_PATH", self.directory / "terminology.json")
        gp.start()
        self.addCleanup(gp.stop)
        seed_route(server.ROUTE_DIR, A, self.corpus, title="Paper A")
        seed_route(server.ROUTE_DIR, B, self.corpus, title="Paper B")
        self.ws = syn.Workspace(routes=server.ROUTE_DIR, deep=server.DEEP_READING_DIR,
                                directory=server.SYNTHESIS_DIR, load_analysis=server.load_analysis,
                                model_config=lambda: {"configured": True, "model": "mock", "baseUrl": "http://x", "apiKey": "k"},
                                titles=lambda key: key)

    def test_normalize_enforces_evidence_and_both_ends(self):
        cards = syn.member_cards(self.ws, [A, B])
        result = syn.normalize(synthesis_reply(), cards)
        self.assertEqual(len(result["claims"]), 3)  # the unsupported comparison is dropped
        self.assertEqual(result["claims"][0]["kind"], "consensus")
        self.assertEqual(result["claims"][1]["kind"], "comparison")  # single-paper controversy demoted
        self.assertEqual(result["claims"][2]["basis"], "inference")
        self.assertEqual(len(result["edges"]), 1)  # missing-end and unknown-concept edges not kept
        self.assertEqual(result["edges"][0]["status"], "proposed")
        self.assertTrue(any("两端证据" in n for n in result["notices"]))
        self.assertTrue(any("未采用" in n for n in result["notices"]))

    def test_generate_saves_draft_first_then_caches_free(self):
        with patch.object(server.lessons, "model_chat", return_value=model_raw({"bad": True})) as chat:
            first = syn.generate(self.ws, [A, B])
            self.assertTrue(first["pending"])
            self.assertEqual(chat.call_count, 1)
            again = syn.generate(self.ws, [A, B])  # local reparse of the saved draft, no new call
            self.assertTrue(again["pending"])
            self.assertEqual(chat.call_count, 1)
        with patch.object(server.lessons, "model_chat", return_value=model_raw(synthesis_reply())) as chat:
            done = syn.generate(self.ws, [A, B], force=True)
            self.assertFalse(done["pending"])
            self.assertEqual(len(done["synthesis"]["claims"]), 3)
            self.assertEqual(chat.call_count, 1)
            cached = syn.generate(self.ws, [A, B])
            self.assertTrue(cached["cached"])
            self.assertEqual(chat.call_count, 1)  # opening the saved result is free

    def test_stale_on_glossary_and_member_route_change(self):
        with patch.object(server.lessons, "model_chat", return_value=model_raw(synthesis_reply())):
            syn.generate(self.ws, [A, B])
        identifier = syn.topic_id([A, B])
        self.assertFalse(syn.state(self.ws, identifier)["stale"])
        (self.directory / "terminology.json").write_text(
            json.dumps({"entries": [{"term": "synthesis stale marker", "translation": "综合失效标记", "note": ""}]}), encoding="utf-8")
        self.assertTrue(syn.state(self.ws, identifier)["stale"])
        (self.directory / "terminology.json").unlink()
        self.assertFalse(syn.state(self.ws, identifier)["stale"])
        other = deep.build_corpus({**self.item, "title": "Paper A changed"}, "PDF", PAGES)
        seed_route(server.ROUTE_DIR, A, other, title="Paper A v2")
        route_file = server.reading_route.cache_path(server.ROUTE_DIR, A)
        saved = json.loads(route_file.read_text(encoding="utf-8"))
        saved["versions"][-1]["plan"]["generatedAt"] = "2026-02-01T00:00:00+00:00"
        route_file.write_text(json.dumps(saved, ensure_ascii=False), encoding="utf-8")
        self.assertTrue(syn.state(self.ws, identifier)["stale"])
        self.assertIsNotNone(syn.state(self.ws, identifier)["synthesis"])  # old result stays readable

    def test_pdf_replacement_flags_stale_via_corpus(self):
        with patch.object(server.lessons, "model_chat", return_value=model_raw(synthesis_reply())):
            syn.generate(self.ws, [A, B])
        identifier = syn.topic_id([A, B])
        self.assertFalse(syn.state(self.ws, identifier, lambda key: self.corpus["fingerprint"])["stale"])
        self.assertTrue(syn.state(self.ws, identifier, lambda key: "different")["stale"])

    def test_decide_ledger_keeps_trail_and_gates_graph(self):
        with patch.object(server.lessons, "model_chat", return_value=model_raw(synthesis_reply())):
            syn.generate(self.ws, [A, B])
        identifier = syn.topic_id([A, B])
        graph = server.memory_graph.build(server.ROUTE_DIR, server.ANALYSIS_DIR, server.TERM_READING_DIR,
                                          server.load_analysis, None, deep_reading_dir=server.DEEP_READING_DIR)
        self.assertEqual(syn.confirmed_links(self.ws, graph["concepts"]), [])  # proposed edges stay out
        result = syn.decide(self.ws, identifier, "e1", "confirm")
        self.assertEqual(result["edge"]["status"], "confirmed")
        links = syn.confirmed_links(self.ws, graph["concepts"])
        self.assertEqual(len(links), 1)
        self.assertTrue(links[0]["cross"])
        self.assertEqual(links[0]["papers"], [A, B])
        state = syn.state(self.ws, identifier)
        self.assertEqual(state["decisions"], [{"edgeId": "e1", "action": "confirm", "at": state["decisions"][0]["at"]}])
        with self.assertRaises(ValueError):
            syn.decide(self.ws, identifier, "e1", "maybe")
        with self.assertRaises(ValueError):
            syn.decide(self.ws, identifier, "e99", "confirm")

    def test_index_and_state_are_free(self):
        with patch.object(server.lessons, "model_chat", return_value=model_raw(synthesis_reply())):
            syn.generate(self.ws, [A, B])
        with patch.object(server.lessons, "model_chat", side_effect=AssertionError("must not call the model")):
            topics = syn.index(self.ws)
            self.assertEqual(len(topics), 1)
            self.assertEqual(topics[0]["claims"], 3)
            self.assertNotIn("synthesis", topics[0])  # index carries no bodies
            self.assertTrue(syn.state(self.ws, topics[0]["topicId"])["found"])

    def test_member_validation_and_context_bound(self):
        for bad in ([A], [A, B, "C", "D", "E", "F", "G"], [A, A], ["short", B]):
            with self.assertRaises(ValueError):
                syn.validate_members(bad)
        cards = syn.member_cards(self.ws, [A, B])
        text = syn.context(cards)
        self.assertIn(A, text)
        self.assertIn("P0018C001", text)
        self.assertLess(len(text), 12000)  # bounded excerpts, not full papers


if __name__ == "__main__":
    unittest.main()