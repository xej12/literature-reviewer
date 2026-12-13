"""Topic synthesis (L2) and the cross-paper edge ledger (L4).

One explicit paid call synthesizes a group of papers from their free L1 cards
and the original excerpts those cards already cite — never by re-reading the
full papers. Every claim and every edge must cite resolvable chunks; an edge
without evidence on BOTH ends is not kept. Proposed edges become confirmed or
rejected only by the reader, and every decision leaves an audit trail.

Opening, listing and deciding are free. Results are cached per member
fingerprint, flagged stale when an input changes, and old versions stay
readable; nothing is silently reused or automatically regenerated.
"""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import deep_reading
import generation
import lessons
import memory_layers
import model_output
import reading_route
import request_jobs
import translation

VERSION = 1
CLAIM_KINDS = {"consensus": "共识", "controversy": "争议", "comparison": "方法比较", "lineage": "脉络"}
MAX_MEMBERS = 6
MAX_CLAIMS = 12
MAX_EDGES = 12
MAX_CONCEPTS_PER_MEMBER = 12
MAX_SOURCES_PER_CONCEPT = 2
EXCERPT_CHARS = 200


@dataclass(frozen=True)
class Workspace:
    routes: Path
    deep: Path
    directory: Path                       # data/synthesis
    load_analysis: Callable[[str], dict[str, Any]]
    model_config: Callable[[], dict[str, Any]]
    titles: Callable[[str], str]


def topic_id(papers: list[str]) -> str:
    keys = sorted(dict.fromkeys(papers))
    return "t-" + hashlib.sha1("|".join(keys).encode("utf-8")).hexdigest()[:10]


def validate_members(papers: Any) -> list[str]:
    if not isinstance(papers, list) or not 2 <= len(papers) <= MAX_MEMBERS:
        raise ValueError(f"主题综合需要 2–{MAX_MEMBERS} 篇论文。")
    keys = list(dict.fromkeys(str(k).strip().upper() for k in papers))
    if len(keys) != len(papers) or any(not re.fullmatch(r"[A-Z0-9]{8}", k) for k in keys):
        raise ValueError("论文键无效或重复。")
    return keys


def member_cards(workspace: Workspace, keys: list[str]) -> list[dict[str, Any]]:
    return memory_layers.cards(keys, workspace.routes, workspace.deep, workspace.load_analysis,
                               lambda key: {"title": workspace.titles(key)})


def _member_inputs(cards: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Per member: the citable chunk ids and the concept ids an edge may use."""
    inputs: dict[str, dict[str, Any]] = {}
    for card in cards:
        chunks: dict[str, dict[str, Any]] = {}
        for field in card.get("document", {}).values():
            for cid in field.get("sourceIds", []):
                chunks.setdefault(cid, {"id": cid, "page": (field.get("pages") or [None])[0], "text": ""})
        for concept in card.get("concepts", []):
            for source in concept.get("sources", []):
                if source.get("id"):
                    chunks[source["id"]] = source
        inputs[card["paper"]] = {"chunks": chunks, "concepts": {c["id"]: c for c in card.get("concepts", [])}}
    return inputs


def context(cards: list[dict[str, Any]]) -> str:
    """The paid input: cards plus bounded original excerpts, no full papers."""
    parts = []
    for card in cards:
        lines = [f"论文 {card['paper']}：{card['title']}", f"核心主张：{card.get('thesis') or '（未记录）'}"]
        for field, value in card.get("document", {}).items():
            ids = ",".join(value.get("sourceIds", []))
            label = reading_route.DOCUMENT_FIELDS.get(field, field)
            lines.append(f"{label}：{value.get('text', '')}" + (f"（依据 {ids}）" if ids else ""))
        for concept in card.get("concepts", [])[:MAX_CONCEPTS_PER_MEMBER]:
            sources = concept.get("sources", [])[:MAX_SOURCES_PER_CONCEPT]
            excerpts = "；".join(f"{s['id']}[第{s.get('page')}页] {str(s.get('text', ''))[:EXCERPT_CHARS]}" for s in sources)
            lines.append(f"概念 {concept['id']} {concept.get('term', '')}（{concept.get('zh', '')}）：{concept.get('gloss', '')}"
                         + (f" 原文：{excerpts}" if excerpts else ""))
        parts.append("\n".join(lines))
    return "\n\n".join(parts)


def system() -> str:
    return deep_reading.shared_system() + (
        "你现在做主题综合：只依据给定的文档卡片与原文片段，比较同一主题下的多篇论文。"
        "输出严格 JSON 对象：\n"
        '{"thesis":"一组论文的整体判断，一句话",'
        '"claims":[{"kind":"consensus|controversy|comparison|lineage","text":"一条结论",'
        '"basis":"paper|inference","sources":[{"paper":"论文键","sourceIds":["P0001C001"]}]}],'
        '"edges":[{"source":{"paper":"论文键","concept":"概念id"},"target":{"paper":"论文键","concept":"概念id"},'
        '"type":"supports|contrasts|leads-to|part-of|applies","fact":"两概念跨论文的具体关系",'
        '"sources":[{"paper":"论文键","sourceIds":["P0001C001"]}]}]}\n'
        "claims 给 3–10 条：consensus 是多篇共同支持的结论，controversy 是分歧或张力，comparison 是方法/指标/适用条件的比较，lineage 是思路的演进脉络。"
        "consensus 与 controversy 必须引用至少两篇不同论文的片段；每条 claim 至少一条可解析引用。"
        "edges 给 0–8 条跨论文关系：两端概念必须来自成员卡片，且两端论文各自至少给一条可解析引用；没有两端证据的关系不要输出。"
        "只用给定片段 ID 与概念 id，不编造页码或术语；背景教学与推断标 basis=inference 并仍给最接近的支撑片段。"
        "JSON 字符串里不写 LaTeX 公式，提到符号用纯文字。\n"
    )


def prompt(cards: list[dict[str, Any]]) -> str:
    return ("以下是同一主题下各篇论文的文档级卡片与原文摘录：\n\n" + context(cards)
            + "\n\n请据此写出这组论文的主题综合与跨文献关系。")


def fingerprint(workspace: Workspace, cards: list[dict[str, Any]]) -> str:
    parts = []
    for card in sorted(cards, key=lambda c: c["paper"]):
        parts.append((card["paper"], card.get("inputFingerprints", {}).get("route", ""),
                      bool(card.get("sources", {}).get("deepReading"))))
    parts.append(("glossary", translation.glossary()["version"]))
    return hashlib.sha1(json.dumps(parts, ensure_ascii=False).encode("utf-8")).hexdigest()


def _sources(raw: Any, inputs: dict[str, dict[str, Any]]) -> tuple[list[dict[str, Any]], set[str]]:
    kept, papers = [], set()
    for entry in raw if isinstance(raw, list) else []:
        if not isinstance(entry, dict):
            continue
        paper = str(entry.get("paper", "")).strip().upper()
        if paper not in inputs:
            continue
        valid = [i for i in dict.fromkeys(entry.get("sourceIds") or []) if i in inputs[paper]["chunks"]]
        if valid:
            pages = sorted({inputs[paper]["chunks"][i].get("page") for i in valid if inputs[paper]["chunks"][i].get("page")})
            kept.append({"paper": paper, "sourceIds": valid, "pages": pages})
            papers.add(paper)
    return kept, papers


def normalize(value: Any, cards: list[dict[str, Any]]) -> dict[str, Any]:
    """Evidence enforcement: unsupported claims are dropped, edges need both ends."""
    if not isinstance(value, dict) or not str(value.get("thesis") or "").strip():
        raise ValueError("模型没有返回主题综合对象，原始答复已保存。")
    inputs = _member_inputs(cards)
    notices: list[str] = []
    claims = []
    for raw in (value.get("claims") if isinstance(value.get("claims"), list) else [])[:MAX_CLAIMS]:
        if not isinstance(raw, dict):
            continue
        text = str(raw.get("text") or "").strip()[:600]
        kind = raw.get("kind") if raw.get("kind") in CLAIM_KINDS else "comparison"
        if not text:
            continue
        sources, papers = _sources(raw.get("sources"), inputs)
        if not sources:
            notices.append(f"一条{CLAIM_KINDS[kind]}缺少可解析的原文引用，未采用。")
            continue
        if kind in ("consensus", "controversy") and len(papers) < 2:
            notices.append(f"一条{CLAIM_KINDS[kind]}只引用了一篇论文，已改标为方法比较。")
            kind = "comparison"
        claims.append({"id": f"c{len(claims) + 1}", "kind": kind, "text": text,
                       "basis": "inference" if raw.get("basis") == "inference" else "paper", "sources": sources})
    edges = []
    for raw in (value.get("edges") if isinstance(value.get("edges"), list) else [])[:MAX_EDGES]:
        if not isinstance(raw, dict):
            continue
        ends = []
        for side in ("source", "target"):
            end = raw.get(side) if isinstance(raw.get(side), dict) else {}
            paper = str(end.get("paper", "")).strip().upper()
            concept = str(end.get("concept", "")).strip()
            if paper in inputs and concept in inputs[paper]["concepts"]:
                term = inputs[paper]["concepts"][concept].get("term", concept)
                ends.append({"paper": paper, "concept": concept, "term": term})
        fact = str(raw.get("fact") or "").strip()[:400]
        etype = raw.get("type") if raw.get("type") in reading_route.LINK_TYPES else "supports"
        if len(ends) != 2 or not fact:
            notices.append("一条跨文献关系的端点不在成员概念中，未入库。")
            continue
        sources, papers = _sources(raw.get("sources"), inputs)
        if not {ends[0]["paper"], ends[1]["paper"]} <= papers:
            notices.append("一条跨文献关系缺少两端证据，未入库。")
            continue
        edges.append({"id": f"e{len(edges) + 1}", "source": ends[0], "target": ends[1], "type": etype,
                      "fact": fact, "sources": sources, "status": "proposed"})
    if not claims:
        raise ValueError("主题综合没有任何可溯源的结论，未采用；原始答复已保存。")
    return {"thesis": str(value["thesis"]).strip()[:400], "claims": claims, "edges": edges, "notices": notices}


def _path(workspace: Workspace, identifier: str) -> Path:
    if not re.fullmatch(r"t-[0-9a-f]{10}", identifier):
        raise ValueError("无效的主题编号")
    return workspace.directory / f"{identifier}.json"


def load(workspace: Workspace, identifier: str) -> dict[str, Any]:
    try:
        value = json.loads(_path(workspace, identifier).read_text(encoding="utf-8"))
        if isinstance(value, dict) and isinstance(value.get("versions"), list):
            return value
    except (OSError, ValueError):
        pass
    return {"topicId": identifier, "versions": []}


def _current(saved: dict[str, Any], fp: str) -> dict[str, Any] | None:
    return next((v for v in saved["versions"]
                 if v.get("fingerprint") == fp and v.get("schemaVersion") == VERSION), None)


def _latest(saved: dict[str, Any]) -> dict[str, Any] | None:
    return next((v for v in reversed(saved["versions"]) if v.get("synthesis") or v.get("draft")), None)


def _write(workspace: Workspace, identifier: str, saved: dict[str, Any]) -> None:
    deep_reading._write(_path(workspace, identifier), saved)


def stale(workspace: Workspace, version: dict[str, Any],
          corpus_fingerprint: Callable[[str], str | None] | None = None) -> bool:
    """An input changed: glossary, a member's route, or a member's PDF."""
    if not version:
        return False
    if version.get("glossaryVersion") != translation.glossary()["version"]:
        return True
    for member in version.get("members", []):
        current_fp = reading_route.latest_fingerprint(workspace.routes, member["paper"])
        if member.get("routeFingerprint") and current_fp != member["routeFingerprint"]:
            return True
        if corpus_fingerprint is not None and member.get("routeFingerprint"):
            current = corpus_fingerprint(member["paper"])
            if current and current != member["routeFingerprint"]:
                return True
    return False


def state(workspace: Workspace, identifier: str,
          corpus_fingerprint: Callable[[str], str | None] | None = None) -> dict[str, Any]:
    saved = load(workspace, identifier)
    version = _latest(saved)
    if not version:
        return {"topicId": identifier, "found": False}
    return {"topicId": identifier, "found": True, "members": version.get("members", []),
            "synthesis": version.get("synthesis"), "draft": lessons.public_draft(version.get("draft")),
            "decisions": version.get("decisions", []), "generatedAt": (version.get("synthesis") or {}).get("generatedAt"),
            "stale": stale(workspace, version, corpus_fingerprint)}


def index(workspace: Workspace, corpus_fingerprint: Callable[[str], str | None] | None = None) -> list[dict[str, Any]]:
    out = []
    if not workspace.directory.is_dir():
        return out
    for path in sorted(workspace.directory.glob("t-*.json")):
        entry = state(workspace, path.stem, corpus_fingerprint)
        if entry.get("found"):
            entry["title"] = (entry.get("synthesis") or {}).get("title") or "主题综合"
            entry["claims"] = len((entry.get("synthesis") or {}).get("claims", []))
            entry["edges"] = len((entry.get("synthesis") or {}).get("edges", []))
            entry.pop("synthesis", None)
            entry.pop("draft", None)
            out.append(entry)
    return out


def finish(workspace: Workspace, identifier: str, cards: list[dict[str, Any]], fp: str,
           draft: dict[str, Any], title: str, cached: bool = False) -> dict[str, Any]:
    saved = load(workspace, identifier)
    version = _current(saved, fp)
    if version is None:
        version = {"fingerprint": fp, "schemaVersion": VERSION, "members": [], "decisions": []}
        saved["versions"].append(version)
    try:
        if draft.get("responseFormatError"):
            raise ValueError("模型服务返回的不是标准接口 JSON，答复已保存。请检查 API 地址与服务状态，无需立即重复生成。")
        value, repair_notes = model_output.parse_chapter(draft.get("content"), draft.get("finishReason"))
        synthesis = normalize(value, cards)
    except ValueError as exc:
        if draft.get("formatError") != str(exc):
            draft["formatError"] = str(exc)
            version["draft"] = draft
            _write(workspace, identifier, saved)
        return {"topicId": identifier, "synthesis": version.get("synthesis"),
                "draft": lessons.public_draft(version.get("draft")), "cached": cached, "pending": True}
    synthesis.update({"title": title, "model": draft.get("model"), "generatedAt": draft.get("generatedAt"),
                      "usage": draft.get("usage"), "generation": draft.get("generation")})
    synthesis["notices"].extend(repair_notes)
    version.update(synthesis=synthesis, draft=None,
                   members=[{"paper": c["paper"], "title": c["title"],
                             "routeFingerprint": c.get("inputFingerprints", {}).get("route", ""),
                             "deepReading": bool(c.get("sources", {}).get("deepReading"))} for c in cards],
                   glossaryVersion=translation.glossary()["version"])
    _write(workspace, identifier, saved)
    return {"topicId": identifier, "synthesis": synthesis, "draft": None, "cached": cached, "pending": False}


def generate(workspace: Workspace, papers: list[str], title: str = "", force: bool = False,
             repair_only: bool = False) -> dict[str, Any]:
    request_jobs.check()
    keys = validate_members(papers)
    identifier = topic_id(keys)
    with deep_reading.keyed_lock(f"synthesis:{identifier}"):
        request_jobs.check()
        cards = member_cards(workspace, keys)
        fp = fingerprint(workspace, cards)
        saved = load(workspace, identifier)
        version = _current(saved, fp)
        title = (title or "").strip()[:120] or " · ".join(c["title"][:24] for c in cards[:2]) + (" 等" if len(cards) > 2 else "")
        if version and version.get("draft") and not force:
            return finish(workspace, identifier, cards, fp, version["draft"], title, cached=True)
        if version and version.get("synthesis") and not force:
            return {"topicId": identifier, "synthesis": version["synthesis"], "draft": None, "cached": True}
        if repair_only:
            return {"topicId": identifier, "synthesis": (version or {}).get("synthesis"),
                    "draft": lessons.public_draft((version or {}).get("draft")), "cached": True, "noDraft": True}
        config = workspace.model_config()
        raw_response = lessons.model_chat(config, [{"role": "system", "content": system()},
                                                   {"role": "user", "content": prompt(cards)}])
        draft = {**lessons.model_reply(raw_response), "model": config["model"],
                 "generatedAt": deep_reading.timestamp(), "attemptId": uuid.uuid4().hex,
                 "generation": generation.profile(config)}
        # Save before parsing: already-paid text must survive format errors.
        saved = load(workspace, identifier)
        version = _current(saved, fp)
        if version is None:
            version = {"fingerprint": fp, "schemaVersion": VERSION, "members": [], "decisions": []}
            saved["versions"].append(version)
        version["draft"] = draft
        _write(workspace, identifier, saved)
        return finish(workspace, identifier, cards, fp, draft, title)


def decide(workspace: Workspace, identifier: str, edge_id: str, action: str) -> dict[str, Any]:
    """The reader confirms or rejects a proposed edge; the decision is kept."""
    if action not in ("confirm", "reject"):
        raise ValueError("未知的关系操作。")
    saved = load(workspace, identifier)
    version = _latest(saved)
    if not version or not version.get("synthesis"):
        raise ValueError("这个主题还没有综合结果。")
    edge = next((e for e in version["synthesis"].get("edges", []) if e.get("id") == edge_id), None)
    if edge is None:
        raise ValueError("未知的关系编号。")
    edge["status"] = "confirmed" if action == "confirm" else "rejected"
    edge["decidedAt"] = deep_reading.timestamp()
    version.setdefault("decisions", []).append({"edgeId": edge_id, "action": action, "at": edge["decidedAt"]})
    _write(workspace, identifier, saved)
    return {"topicId": identifier, "edge": edge}


def confirmed_links(workspace: Workspace, concepts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Confirmed cross-paper edges as graph links between merged concept nodes."""
    merged: dict[tuple[str, str], str] = {}
    for node in concepts:
        for paper, info in (node.get("papers") or {}).items():
            if info.get("id"):
                merged[(paper, info["id"])] = node["id"]
    links = []
    if not workspace.directory.is_dir():
        return links
    for path in sorted(workspace.directory.glob("t-*.json")):
        version = _latest(load(workspace, path.stem))
        for edge in ((version or {}).get("synthesis") or {}).get("edges", []):
            if edge.get("status") != "confirmed":
                continue
            source = merged.get((edge["source"]["paper"], edge["source"]["concept"]))
            target = merged.get((edge["target"]["paper"], edge["target"]["concept"]))
            if source and target and source != target:
                links.append({"source": source, "target": target, "type": edge["type"], "fact": edge["fact"],
                              "paper": None, "cross": True, "papers": [edge["source"]["paper"], edge["target"]["paper"]],
                              "edgeId": edge["id"], "topic": path.stem})
    return links