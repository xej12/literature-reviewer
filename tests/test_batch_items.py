"""Batched item assembly must equal the single-item path, field for field.

_all_items now loads fields/creators/collections/attachments with four set-based
queries instead of four per item; this locks that the two paths agree so the
optimisation cannot silently drop or reorder metadata.
"""
import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("reviewer_batch", Path(__file__).resolve().parents[1] / "scripts/server.py")
reviewer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reviewer)


class BatchItemsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
            CREATE TABLE items (itemID INTEGER, key TEXT, itemTypeID INTEGER, dateModified TEXT, dateAdded TEXT);
            CREATE TABLE itemTypes (itemTypeID INTEGER, typeName TEXT);
            CREATE TABLE deletedItems (itemID INTEGER);
            CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
            CREATE TABLE fields (fieldID INTEGER, fieldName TEXT);
            CREATE TABLE itemDataValues (valueID INTEGER, value TEXT);
            CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, orderIndex INTEGER);
            CREATE TABLE creators (creatorID INTEGER, firstName TEXT, lastName TEXT);
            CREATE TABLE collections (collectionID INTEGER, key TEXT, collectionName TEXT);
            CREATE TABLE deletedCollections (collectionID INTEGER);
            CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
            CREATE TABLE itemAttachments (itemID INTEGER, parentItemID INTEGER, contentType TEXT, path TEXT, storageHash TEXT);
            INSERT INTO itemTypes VALUES (2, 'journalArticle'), (3, 'attachment');
            INSERT INTO items VALUES (1, 'A', 2, '2026-02-01', '2026-01-01'), (2, 'B', 2, '2026-01-01', '2026-01-01'), (3, 'GONE', 2, '2026-03-01', '2026-01-01'), (9, '9', 3, '2026-01-01', '2026-01-01');
            INSERT INTO deletedItems VALUES (3);
            INSERT INTO fields VALUES (10, 'title'), (11, 'DOI'), (12, 'abstractNote');
            INSERT INTO itemDataValues VALUES (100, 'Paper A'), (101, '10.1/a'), (102, 'Paper B'), (103, 'abs A');
            INSERT INTO itemData VALUES (1, 10, 100), (1, 11, 101), (1, 12, 103), (2, 10, 102);
            INSERT INTO creators VALUES (20, 'Ada', 'Lovelace'), (21, 'Alan', 'Turing');
            INSERT INTO itemCreators VALUES (1, 21, 0), (1, 20, 1), (2, 20, 0);
            INSERT INTO collections VALUES (1, 'C1', 'Active'), (2, 'C2', 'Deleted');
            INSERT INTO deletedCollections VALUES (2);
            INSERT INTO collectionItems VALUES (1, 1), (2, 1), (1, 2);
            INSERT INTO itemAttachments VALUES (9, 1, 'application/pdf', 'storage:a.pdf', 'h1');
        """)
        self.store = reviewer.ZoteroStore.__new__(reviewer.ZoteroStore)
        self.store.data_dir = Path(self.temp.name)
        self.store.connect = Mock(return_value=self.conn)

    def test_batch_equals_single_item(self):
        batch = self.store._all_items()
        self.assertEqual([i["key"] for i in batch], ["A", "B"])  # dateModified desc, trash excluded
        for item in batch:
            self.assertEqual(item, self.store.item(item["key"]))
        a = batch[0]
        self.assertEqual(a["title"], "Paper A")
        self.assertEqual(a["doi"], "10.1/a")
        self.assertEqual(a["creators"], ["Alan Turing", "Ada Lovelace"])  # orderIndex respected
        self.assertEqual([c["key"] for c in a["collections"]], ["C1"])  # deleted collection dropped
        self.assertEqual(a["attachments"][0]["key"], "9")
        self.assertEqual(a["attachments"][0]["filename"], "a.pdf")

    def test_empty_library_returns_no_rows(self):
        self.conn.execute("DELETE FROM items")
        self.assertEqual(self.store._all_items(), [])


if __name__ == "__main__":
    unittest.main()