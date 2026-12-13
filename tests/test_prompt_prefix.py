"""Construction-level lock for the cacheable prompt prefix (P2).

The route and every section lesson of a paper must send a byte-identical stable
prefix (shared system + coverage/metadata/paper blocks first, task last), so the
provider's prefix cache can hit across calls. No model calls; nothing spends tokens.
"""
import importlib.util
from pathlib import Path
import unittest

from route_fixtures import PAGES

spec = importlib.util.spec_from_file_location("reviewer_prefix", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)
route = server.reading_route
deep = server.deep_reading


class PromptPrefixTests(unittest.TestCase):
    def setUp(self):
        self.item = {"key": "P", "title": "Wavefront control", "doi": "10.1/p", "creators": ["A"], "date": "2026"}
        self.corpus = deep.build_corpus(self.item, "PDF", PAGES)
        self.chunks, self.coverage = route.select_context(self.corpus)
        self.stable = deep.stable_context(self.item, self.chunks, self.coverage)

    def test_route_and_lessons_share_byte_identical_stable_prefix(self):
        route_user = route.prompt(self.item, self.chunks, self.coverage)
        lesson_a = deep.prompt(self.item, "s-a", self.chunks, self.coverage, {"title": "A", "focus": "fa"})
        lesson_b = deep.prompt(self.item, "s-b", self.chunks, self.coverage, {"title": "B", "focus": "fb"})
        for user in (route_user, lesson_a, lesson_b):
            self.assertTrue(user.startswith(self.stable))
        # Tasks differ but the shared prefix is exactly the stable material block.
        self.assertNotEqual(route_user, lesson_a)
        self.assertNotEqual(lesson_a, lesson_b)
        common = route_user[:len(self.stable)]
        self.assertEqual(common, lesson_a[:len(self.stable)])
        self.assertEqual(common, lesson_b[:len(self.stable)])

    def test_stable_block_dominates_the_prompt(self):
        route_user = route.prompt(self.item, self.chunks, self.coverage)
        self.assertGreater(len(self.stable) / len(route_user), 0.8)

    def test_rules_live_only_in_the_shared_system(self):
        rules = server.translation.prompt_rules()
        self.assertIn(rules, deep.shared_system())
        self.assertNotIn(rules, route.prompt(self.item, self.chunks, self.coverage))
        self.assertNotIn(rules, deep.prompt(self.item, "s-a", self.chunks, self.coverage, {"title": "A", "focus": "f"}))

    def test_section_focus_travels_in_the_task_tail(self):
        section = {"title": "T", "goal": "g", "why": "w", "pages": [3, 4], "concepts": []}
        focus = route.teaching(section, {"concepts": [], "thesis": "t"})["focus"]
        self.assertIn("3", focus)
        user = deep.prompt(self.item, "s-a", self.chunks, self.coverage, {"title": "T", "focus": focus})
        self.assertTrue(user.startswith(self.stable))
        self.assertIn(focus, user[len(self.stable):])


if __name__ == "__main__":
    unittest.main()