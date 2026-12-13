"""Document-level memory (L1): one card per paper, assembled for free from what
the reader already keeps — the reading route, the earlier summary, and the saved
chapter lessons. Never calls a model.

Every field carries its origin and, where the source provides them, chunk anchors
so a conclusion can be traced back to the PDF. A card built only from the older
plain-text summary is honestly marked partial: it has page hints, not chunk IDs.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

import reading_route
import deep_reading
import translation

# The four L1 questions, mapped to the older summary's field names.
SUMMARY_MAP = {"question": "research_question", "methods": "methods",
               "findings": "findings", "limitations": "limitations"}


def _json_files(directory: Path):
    return sorted(p for p in directory.glob("*.json")) if directory and directory.is_dir() else []


def _deepest_sections(deep_dir: Path, key: str) -> dict[str, Any]:
    """The richest saved chapter version: its sections carry title/intro/blocks."""
    try:
        saved = json.loads(deep_reading.cache_path(deep_dir, key).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    versions = saved.get("versions") if isinstance(saved, dict) else None
    if not isinstance(versions, list):
        return {}
    best = max((v for v in versions if isinstance(v, dict) and isinstance(v.get("sections"), dict)),
               key=lambda v: len(v["sections"]), default=None)
    return best.get("sections", {}) if best else {}


def _field(text: str, source_ids: list[str], pages: list[int], origin: str) -> dict[str, Any]:
    return {"text": text, "sourceIds": source_ids, "pages": pages,
            "basis": "paper", "origin": origin, "partial": origin != "route" or not source_ids}


def document_card(key: str, routes: Path, deep_reading_dir: Path, load_analysis: Callable[[str], dict[str, Any]],
                  title: str | None = None) -> dict[str, Any]:
    """Assemble the L1 card for one paper from saved files only."""
    analysis = load_analysis(key) or {}
    plan = reading_route.latest_plan(routes, key) or {}
    summary = analysis.get("summary") if isinstance(analysis.get("summary"), dict) else {}
    deep_sections = _deepest_sections(deep_reading_dir, key)

    paper_title = title or plan.get("paperTitle") or analysis.get("title") or key
    document: dict[str, Any] = {}
    route_doc = plan.get("document") if isinstance(plan.get("document"), dict) else {}
    for field, summary_key in SUMMARY_MAP.items():
        routed = route_doc.get(field)
        if isinstance(routed, dict) and routed.get("text"):
            document[field] = _field(routed["text"], routed.get("sourceIds", []), routed.get("pages", []), "route")
            continue
        text = summary.get(summary_key)
        if isinstance(text, str) and text.strip():
            # The older summary names pages inline but has no chunk anchors.
            document[field] = _field(text.strip(), [], [], "summary")

    # Sections: the route's planned sections, enriched with any saved lesson intro.
    sections = []
    for section in plan.get("sections", []):
        lesson = deep_sections.get(section["id"]) or {}
        sections.append({"id": section["id"], "title": section.get("title", ""), "goal": section.get("goal", ""),
                         "pages": section.get("pages", []), "concepts": section.get("concepts", []),
                         "intro": lesson.get("intro", ""), "lessonAvailable": bool(lesson.get("blocks"))})
    if not sections:
        for sid, lesson in deep_sections.items():
            if isinstance(lesson, dict):
                sections.append({"id": sid, "title": lesson.get("title", sid), "goal": "", "pages": [],
                                 "concepts": [], "intro": lesson.get("intro", ""),
                                 "lessonAvailable": bool(lesson.get("blocks"))})

    has_route_doc = bool(route_doc) and all(f in document and document[f]["origin"] == "route" for f in SUMMARY_MAP)
    if has_route_doc:
        completeness = "full"
    elif document or plan:
        completeness = "partial"
    else:
        completeness = "minimal"

    fingerprints = {"route": reading_route.latest_fingerprint(routes, key), "summary": analysis.get("updatedAt", ""),
                    "glossary": translation.glossary()["version"],
                    "deepReading": bool(deep_sections)}
    return {"paper": key, "title": paper_title, "type": plan.get("type", ""), "thesis": plan.get("thesis", ""),
            "prerequisites": plan.get("prerequisites", ""), "document": document, "sections": sections,
            "concepts": plan.get("concepts", []), "links": plan.get("links", []),
            "completeness": completeness,
            "sources": {"route": bool(plan), "summary": bool(summary), "deepReading": bool(deep_sections)},
            "inputFingerprints": fingerprints}


def cards(keys: list[str], routes: Path, deep_reading_dir: Path, load_analysis: Callable[[str], dict[str, Any]],
          papers_meta: Callable[[str], dict[str, Any] | None] | None = None) -> list[dict[str, Any]]:
    out = []
    for key in keys:
        title = (papers_meta(key) or {}).get("title") if papers_meta else None
        out.append(document_card(key, routes, deep_reading_dir, load_analysis, title))
    return sorted(out, key=lambda c: c["title"].casefold())


def trace(key: str, chunk: str, routes: Path, deep_reading_dir: Path) -> dict[str, Any]:
    """Resolve a chunk ID back to its page and original text using saved sources.

    Free and local: the route's concept sources and the lessons' block sources
    already carry {id, page, text}, so no PDF is re-read to audit a citation.
    """
    plan = reading_route.latest_plan(routes, key) or {}
    for concept in plan.get("concepts", []):
        for source in concept.get("sources", []):
            if source.get("id") == chunk:
                return {"paper": key, "chunk": chunk, "page": source.get("page"),
                        "text": source.get("text", ""), "found": True, "origin": "route"}
    for sid, lesson in _deepest_sections(deep_reading_dir, key).items():
        for block in lesson.get("blocks", []):
            for source in block.get("sources", []):
                if source.get("id") == chunk:
                    return {"paper": key, "chunk": chunk, "page": source.get("page"),
                            "text": source.get("text", ""), "found": True, "origin": "lesson", "section": sid}
    return {"paper": key, "chunk": chunk, "found": False}