"""Golden-file lock for the L1 document-card JSON contract the layered UI reads.

The card is assembled from a fixed route fixture (no model, no tokens) and must
match the stored golden snapshot byte-for-byte after normalizing the dynamic
glossary version. Any accidental change to the card schema — field names, origin
flags, completeness rules, section shape — fails here before it reaches the UI.
"""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from route_fixtures import PAGES, route_reply

spec = importlib.util.spec_from_file_location("reviewer_golden", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)

GOLDEN = Path(__file__).resolve().parent / "golden" / "l1_card.json"


class MemoryGoldenTests(unittest.TestCase):
    def test_l1_card_matches_golden(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        directory = Path(temp.name)
        item = {"key": "GOLD", "title": "Golden paper", "doi": "10.0/gold"}
        corpus = server.deep_reading.build_corpus(item, "PDFGOLD", PAGES)
        reply = route_reply()
        reply["document"] = {
            "question": {"text": "核心问题。", "sourceIds": ["P0001C001"]},
            "methods": {"text": "关键方法。", "sourceIds": ["P0002C001"]},
            "findings": {"text": "主要结论。", "sourceIds": ["P0003C001"]},
            "limitations": {"text": "适用条件。", "sourceIds": ["P0004C001"]}}
        plan = server.reading_route.normalize(reply, corpus["chunks"])
        plan["paperTitle"] = "Golden paper"
        routes = directory / "routes"
        server.reading_route.store(routes, "GOLD", corpus, plan=plan)
        store = Mock()
        store._all_items.return_value = [item]
        store.deep_corpus.return_value = (item, corpus)
        with patch.object(server, "STORE", store), patch.object(server, "ROUTE_DIR", routes), \
                patch.object(server, "DEEP_READING_DIR", directory / "deep"), \
                patch.object(server, "ANALYSIS_DIR", directory / "ana"), \
                patch.object(server.term_reading.translation, "GLOSSARY_PATH", directory / "g.json"):
            card = server.memory_layers.document_card("GOLD", routes, directory / "deep", server.load_analysis)
        card["inputFingerprints"]["glossary"] = "<version>"
        actual = json.dumps(card, ensure_ascii=False, indent=1, sort_keys=True)
        self.assertEqual(actual, GOLDEN.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()