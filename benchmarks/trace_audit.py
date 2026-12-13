# -*- coding: utf-8 -*-
"""Free, read-only provenance audit for the layered memory chain (P1 exit gate).

Every chunk citation kept in L1 (document card), L3 (route concept sources) and
the saved chapter lessons must resolve to a real chunk of the CURRENT corpus
(re-extracted from the local PDF). Every L4 cross-paper edge must have both
endpoint concepts present in the graph. A route whose fingerprint no longer
matches the current PDF is stale: its citations are reported separately and not
held to the current corpus (the UI already marks it stale and keeps it readable).

No model calls, no tokens. Exit code 1 if any non-stale citation dangles or any
L4 edge has a missing endpoint, so a release can be blocked on a failed audit.

Usage:
  python benchmarks/trace_audit.py [--extra-route PATH ...] [--json OUT]
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("reviewer_audit", ROOT / "scripts/server.py")
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--extra-route", action="append", default=[],
                    help="a real route JSON to overlay (e.g. a freshly generated one)")
    ap.add_argument("--json", help="write the full report as JSON here")
    args = ap.parse_args()

    # Overlay real routes onto a temporary routes dir; keep real lessons/analysis.
    tmp = tempfile.TemporaryDirectory()
    routes = Path(tmp.name) / "routes"
    routes.mkdir()
    real_routes = server.ROUTE_DIR
    if real_routes.is_dir():
        for f in real_routes.glob("*.json"):
            shutil.copy(f, routes / f.name)
    for extra in args.extra_route:
        src = Path(extra)
        if src.is_file():
            shutil.copy(src, routes / src.name)
    server.ROUTE_DIR = routes

    view = server.memory_layers_view()
    concept_ids = {c["id"] for c in view["concepts"]}
    route = server.reading_route
    deep = server.deep_reading

    report = {"papers": [], "l4_edges": {"total": 0, "valid": 0, "dangling": []},
              "totals": {"checked": 0, "resolved": 0, "dangling": []},
              "stale_papers": [], "corpus_unavailable": []}

    for card in view["papers"]:
        key = card["paper"]
        entry = {"paper": key, "title": card["title"][:60], "completeness": card["completeness"],
                 "stale": card["stale"], "checked": 0, "resolved": 0, "dangling": []}
        try:
            _, corpus = server.STORE.deep_corpus(key)
        except (ValueError, OSError, FileNotFoundError) as exc:
            entry["corpusError"] = str(exc)[:80]
            report["corpus_unavailable"].append(key)
            report["papers"].append(entry)
            continue
        chunk_set = {c["id"] for c in corpus["chunks"]}

        def check(chunk, where):
            entry["checked"] += 1
            report["totals"]["checked"] += 1
            if chunk in chunk_set:
                entry["resolved"] += 1
                report["totals"]["resolved"] += 1
            else:
                entry["dangling"].append({"chunk": chunk, "where": where})
                report["totals"]["dangling"].append({"paper": key, "chunk": chunk, "where": where})

        if card["stale"]:
            report["stale_papers"].append(key)
        else:
            plan = route.latest_plan(routes, key) or {}
            for field, val in (plan.get("document") or {}).items():
                for sid in val.get("sourceIds", []):
                    check(sid, f"L1.document.{field}")
            for concept in plan.get("concepts", []):
                for src in concept.get("sources", []):
                    if src.get("id"):
                        check(src["id"], f"L3.concept.{concept.get('term', concept.get('id'))}")

        # Saved chapter lessons (real paid deep-reading) — audited regardless of route staleness.
        sections = server.memory_layers._deepest_sections(server.DEEP_READING_DIR, key)
        for sid, lesson in sections.items():
            for block in lesson.get("blocks", []):
                for src in block.get("sources", []):
                    if src.get("id"):
                        check(src["id"], f"lesson.{sid}")
        report["papers"].append(entry)

    for link in view["links"]:
        report["l4_edges"]["total"] += 1
        s, t = link.get("source"), link.get("target")
        if s in concept_ids and t in concept_ids:
            report["l4_edges"]["valid"] += 1
        else:
            report["l4_edges"]["dangling"].append({"source": s, "target": t, "paper": link.get("paper")})

    # L2 topic synthesis: every claim citation and both ends of every proposed edge
    # must resolve to the member's current corpus. Stale topics are reported but not
    # held to the current corpus (the UI marks them and keeps them readable).
    report["synthesis"] = {"topics": 0, "stale_topics": [], "claims_checked": 0, "claims_resolved": 0,
                           "edges_checked": 0, "edges_valid": 0, "dangling": []}
    chunk_cache = {}

    def chunks_for(key):
        if key not in chunk_cache:
            try:
                _, corpus = server.STORE.deep_corpus(key)
                chunk_cache[key] = {c["id"] for c in corpus["chunks"]}
            except (ValueError, OSError, FileNotFoundError):
                chunk_cache[key] = None
        return chunk_cache[key]

    workspace = server.synthesis_workspace()
    concept_terms = {}
    for card in view["papers"]:
        plan = route.latest_plan(routes, card["paper"]) or {}
        for concept in plan.get("concepts", []):
            concept_terms.setdefault(card["paper"], set()).add(str(concept.get("term", "")).strip().lower())
    for topic in server.synthesis.index(workspace):
        report["synthesis"]["topics"] += 1
        state = server.synthesis.state(workspace, topic["topicId"])
        if state["stale"]:
            report["synthesis"]["stale_topics"].append(topic["topicId"])
            continue
        result = state["synthesis"]
        if not result:
            continue
        for claim in result.get("claims", []):
            for src in claim.get("sources", []):
                pool = chunks_for(src.get("paper"))
                for sid in src.get("sourceIds", []):
                    report["synthesis"]["claims_checked"] += 1
                    if pool is not None and sid in pool:
                        report["synthesis"]["claims_resolved"] += 1
                    else:
                        report["synthesis"]["dangling"].append({"topic": topic["topicId"], "kind": "claim", "chunk": sid, "paper": src.get("paper")})
        for edge in result.get("edges", []):
            report["synthesis"]["edges_checked"] += 1
            ends_ok = True
            for end in (edge.get("source"), edge.get("target")):
                paper, term = (end or {}).get("paper"), str((end or {}).get("term", "")).strip().lower()
                pool = chunks_for(paper)
                cites = [sid for src in edge.get("sources", []) if src.get("paper") == paper for sid in src.get("sourceIds", [])]
                if term not in concept_terms.get(paper, set()) or pool is None or not any(sid in pool for sid in cites):
                    ends_ok = False
            if ends_ok:
                report["synthesis"]["edges_valid"] += 1
            else:
                report["synthesis"]["dangling"].append({"topic": topic["topicId"], "kind": "edge", "edge": edge.get("id")})

    t = report["totals"]
    rate = (t["resolved"] / t["checked"] * 100) if t["checked"] else 100.0
    report["resolutionRate"] = round(rate, 2)
    ok = not t["dangling"] and not report["l4_edges"]["dangling"] and not report["synthesis"]["dangling"]
    report["pass"] = ok

    print(f"papers audited: {len(report['papers'])}  stale: {report['stale_papers']}  "
          f"corpus unavailable: {report['corpus_unavailable']}")
    print(f"chunk citations: {t['resolved']}/{t['checked']} resolved ({rate:.2f}%)")
    print(f"L4 edges: {report['l4_edges']['valid']}/{report['l4_edges']['total']} both endpoints present")
    sy = report["synthesis"]
    print(f"L2 synthesis: {sy['topics']} topics (stale {sy['stale_topics']}), claims {sy['claims_resolved']}/{sy['claims_checked']} resolved, edges {sy['edges_valid']}/{sy['edges_checked']} valid")
    for p in report["papers"]:
        flag = "STALE" if p["stale"] else ("ERR" if p.get("corpusError") else "ok")
        print(f"  [{flag}] {p['paper']} {p['resolved']}/{p['checked']} {p['title']}")
    if t["dangling"]:
        print("DANGLING chunk citations:")
        for d in t["dangling"][:30]:
            print(f"  {d['paper']} {d['chunk']} @ {d['where']}")
    if report["l4_edges"]["dangling"]:
        print("DANGLING L4 edges:", report["l4_edges"]["dangling"][:10])
    if report["synthesis"]["dangling"]:
        print("DANGLING synthesis citations:", report["synthesis"]["dangling"][:10])
    print("AUDIT", "PASS" if ok else "FAIL")

    if args.json:
        Path(args.json).write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.cleanup()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())