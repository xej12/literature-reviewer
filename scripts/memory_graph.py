"""The memory graph: everything the reader has kept, as one network of papers,
concepts and typed relations. Built from saved files only; never calls a model."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Callable

import reading_route
import term_reading


def _signature(value: str) -> str:
    try:
        return term_reading.term_id(value)
    except ValueError:
        return ""


def _describe(meta: dict[str, tuple[str, str]], term: str) -> tuple[str, str]:
    """Kind and translation of the chosen name; other mentions fill in only what it lacks."""
    kind, zh = meta.get(term, ("", ""))
    for other_kind, other_zh in meta.values():
        if not kind and other_kind in reading_route.CONCEPT_KINDS:
            kind = other_kind
        zh = zh or other_zh
    return kind, zh


def _is_acronym(word: str) -> bool:
    """A bare abbreviation such as "WFS" or "DMs": not a name to show when the full one is known."""
    letters = word.replace("-", "")
    return bool(letters) and len(letters) <= 7 and (letters[:-1] if letters.endswith("s") else letters).isupper()


def _singular(term: str) -> str:
    lower = term.casefold()
    if lower.endswith("ies") and len(lower) > 4:
        return lower[:-3] + "y"
    if lower.endswith(("ses", "xes", "zes", "ches", "shes")):
        return lower[:-2]
    return lower[:-1] if lower.endswith("s") and not lower.endswith("ss") else lower


def _display_term(term: str, variants: list[str]) -> str:
    """The name a concept is shown under.

    The first paper's wording stays, in the singular when another paper spells
    it so: "coronagraph" rather than "coronagraphs". A shorter but different
    alias does not replace it, and a bare acronym gives way to a spelled-out name.
    """
    forms = list(dict.fromkeys([term, *variants]))
    words = [word for word in forms if not _is_acronym(word)]
    if term not in words:
        return min(words, key=lambda word: (len(word), word.casefold())) if words else term
    singular = _singular(term)
    return next((word for word in words if word.casefold() == singular), term)


def _json_files(directory: Path):
    return sorted(p for p in directory.glob("*.json")) if directory.is_dir() else []


def build(routes: Path, analysis: Path, lessons: Path, load_analysis: Callable[[str], dict[str, Any]],
          papers_meta: Callable[[str], dict[str, Any] | None] | None = None,
          deep_reading_dir: Path | None = None) -> dict[str, Any]:
    """Merge every saved route, earlier term list, term lesson and deep-reading
    chapter into one graph. Built from saved files only; never calls a model.

    Two mentions are the same concept when their term or any alias normalizes
    alike (the identity a term lesson is cached under). The user's confirmed
    glossary is expanded too, so a Chinese term and its English original merge
    only when the reader has actually linked them — no alias is invented here.
    """
    papers: dict[str, dict[str, Any]] = {}
    concepts: dict[str, dict[str, Any]] = {}
    known: dict[str, str] = {}
    links: list[dict[str, Any]] = []
    expanded: dict[str, list[str]] = {}

    def expand(term: str) -> list[str]:
        # Glossary expansion is cached per unique term: the glossary file is read
        # once per distinct name rather than once per mention across all papers.
        if term not in expanded:
            try:
                expanded[term] = term_reading.names(term)
            except (ValueError, OSError, TypeError, AttributeError):
                expanded[term] = [term]
        return expanded[term]

    def paper(key: str, title: str | None = None) -> dict[str, Any]:
        return papers.setdefault(key, {"key": key, "title": title or key, "routed": False, "deepRead": False,
                                       "thesis": "", "type": ""})

    def concept(term: str, aliases: list[str], kind: str = "", zh: str = "") -> dict[str, Any]:
        forms = [term, *aliases, *expand(term)]
        signatures = [s for s in (_signature(value) for value in forms) if s]
        if not signatures:
            raise ValueError("empty term")
        identifier = next((known[s] for s in signatures if s in known), signatures[0])
        node = concepts.setdefault(identifier, {"id": identifier, "term": term, "aliases": [], "_forms": [], "_meta": {},
                                                "zh": "", "kind": "", "papers": {}, "lessons": []})
        for signature in signatures:
            known.setdefault(signature, identifier)
        node["_forms"] = list(dict.fromkeys([*node["_forms"], *forms]))
        node["_meta"].setdefault(term, (kind, zh))
        node["term"] = _display_term(node["_forms"][0], node["_forms"][1:])
        node["aliases"] = sorted((form for form in node["_forms"] if form != node["term"]), key=str.casefold)
        node["kind"], node["zh"] = _describe(node["_meta"], node["term"])
        return node

    for path in _json_files(routes):
        key = path.stem
        plan = reading_route.latest_plan(routes, key)
        if not plan:
            continue
        paper(key, plan.get("paperTitle")).update(routed=True, thesis=plan.get("thesis", ""), type=plan.get("type", ""),
                                                  generatedAt=plan.get("generatedAt"))
        members, pages = {}, {}
        for item in plan.get("concepts", []):
            try:
                node = concept(str(item.get("term") or ""), [a for a in item.get("aliases", []) if isinstance(a, str)],
                               str(item.get("kind") or ""), str(item.get("zh") or ""))
            except ValueError:
                continue
            members[item["id"]] = node["id"]
            pages[item["id"]] = item.get("pages", [])
            # The paper's own concept id is kept so the memory chain can open that paper's concept card.
            node["papers"].setdefault(key, {"gloss": item.get("gloss", ""), "role": item.get("role", ""),
                                            "pages": item.get("pages", []), "id": item["id"]})
        for relation in plan.get("links", []):
            source, target = members.get(relation.get("source")), members.get(relation.get("target"))
            if source and target:
                links.append({"source": source, "target": target, "type": relation.get("type", ""),
                              "fact": relation.get("fact", ""), "paper": key, "pages": pages.get(relation.get("source"), [])})

    for path in _json_files(analysis):
        for item in load_analysis(path.stem).get("terms") or []:
            if not isinstance(item, dict) or not isinstance(item.get("term"), str):
                continue
            try:
                node = concept(item["term"], [])
            except ValueError:
                continue
            page = item.get("page") if type(item.get("page")) is int else None
            node["papers"].setdefault(path.stem, {"gloss": str(item.get("explanation") or ""),
                                                  "role": str(item.get("context") or ""), "pages": [page] if page else []})

    for path in _json_files(lessons):
        try:
            versions = json.loads(path.read_text(encoding="utf-8")).get("versions", [])
        except (OSError, ValueError, AttributeError):
            continue
        for version in versions if isinstance(versions, list) else []:
            for lesson in (version.get("sections", {}) if isinstance(version, dict) else {}).values():
                if isinstance(lesson, dict) and isinstance(lesson.get("term"), str):
                    try:
                        node = concept(lesson["term"], [])
                    except ValueError:
                        continue
                    if path.stem not in node["lessons"]:
                        node["lessons"].append(path.stem)

    # Papers the reader paid to deep-read must appear even without a route or an
    # earlier term list: their chapter lessons are kept reading, not forgotten.
    if deep_reading_dir is not None:
        for path in _json_files(deep_reading_dir):
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            versions = saved.get("versions") if isinstance(saved, dict) else None
            if not isinstance(versions, list):
                continue
            sections = max((len(v.get("sections", {})) for v in versions
                            if isinstance(v, dict) and isinstance(v.get("sections"), dict)), default=0)
            if not sections:
                continue
            node = paper(path.stem, (papers_meta(path.stem) or {}).get("title") if papers_meta else None)
            node["deepRead"] = True
            node["readSections"] = sections

    for node in concepts.values():
        for key in [*node["papers"], *node["lessons"]]:
            if not papers.get(key, {}).get("routed"):
                paper(key, (papers_meta(key) or {}).get("title") if papers_meta else None)
    return {
        "papers": sorted(papers.values(), key=lambda p: p["title"].casefold()),
        "concepts": [{**{k: v for k, v in node.items() if not k.startswith("_")}, "kind": node["kind"] or "term",
                      "size": len(set(node["papers"]) | set(node["lessons"]))} for node in concepts.values()],
        "links": links,
        "relations": [{"id": k, "label": v} for k, v in reading_route.LINK_TYPES.items()],
        "kinds": [{"id": k, "label": v} for k, v in reading_route.CONCEPT_KINDS.items()] + [{"id": "term", "label": "术语"}],
    }
