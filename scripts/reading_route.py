"""A reading route built from one paper: the sections this paper calls for and
the chain of concepts that connects them. Chapters and term lessons cite it.

Model calls live in server.py. This module owns the contract, the per-paper
cache and the library-wide memory graph assembled from every saved route.
"""
import hashlib
import json
import re
from pathlib import Path

import deep_reading
import term_reading
import translation

VERSION = 1
MAX_ROUTE_CHARS = 90000
MAX_SECTIONS, MAX_CONCEPTS, MAX_LINKS = 6, 16, 40
CONCEPT_KINDS = {'prerequisite': '前置', 'core': '核心', 'method': '方法', 'evidence': '证据', 'result': '结论'}
# Document-level memory (L1): the four questions a paper-level card answers. Each
# is produced in the same paid planning call and must cite the chunks it rests on.
DOCUMENT_FIELDS = {'question': '研究问题', 'methods': '方法', 'findings': '结论', 'limitations': '局限'}
LINK_TYPES = {'prerequisite': '前置', 'part-of': '组成', 'leads-to': '导出',
              'contrasts': '对比', 'supports': '支持', 'applies': '应用'}


def fingerprint(value):
    return deep_reading.fingerprint(value)


def prompt(item, chunks, coverage):
    # Stable material first (shared with section lessons), task + schema last,
    # so the provider's prefix cache hits across the route and its sections.
    return (
        deep_reading.stable_context(item, chunks, coverage)
        + "\n你是一位科研导师。先通读上面这篇论文，为读者规划只属于这篇论文的阅读路线和概念链。"
        + "路线必须来自本文的具体内容：它真正要回答的问题、理解它必须先懂什么、哪些方法或证据最关键、结论在什么条件下成立。"
        + "不要套用通用模板，不要用“研究背景、研究方法、实验结果”这类任何论文都能用的标题。\n"
        + "输出严格 JSON 对象：\n"
        + '{"thesis":"本文核心主张，一句话","type":"理论|实验|观测|仿真|方法与仪器|综述|其他","prerequisites":"读者需要的基础",'
        + '"document":{"question":{"text":"本文要回答的核心研究问题","sourceIds":["P0001C001"]},'
        + '"methods":{"text":"关键方法与技术路线","sourceIds":["P0001C001"]},'
        + '"findings":{"text":"主要结果与结论","sourceIds":["P0001C001"]},'
        + '"limitations":{"text":"适用条件与局限","sourceIds":["P0001C001"]}},'
        + '"sections":[{"title":"具体标题","goal":"读完本节能回答的一个具体问题","why":"为什么理解本文必须有这一节","pages":[1,2],"concepts":["c1"]}],'
        + '"concepts":[{"id":"c1","term":"论文中的英文术语","aliases":["缩写或同义词"],"zh":"中文译名",'
        + '"kind":"prerequisite|core|method|evidence|result","gloss":"一句话解释","role":"在本文中的作用","sourceIds":["P0001C001"]}],'
        + '"links":[{"source":"c1","target":"c2","type":"prerequisite|part-of|leads-to|contrasts|supports|applies","fact":"一句话说明两者在本文中的关系"}]}\n'
        + "document 是这篇论文的文档级记忆卡片：question/methods/findings/limitations 各写一句到一段（不超过 400 字），"
        + "概括本文真正的问题、方法、结论与局限，并各自用 sourceIds 指向支撑它的原文片段；只写本文给出的内容，不编造。\n"
        + "sections 给 3–6 节，按建议阅读顺序排列，合起来是理解本文的完整路径；pages 填该节对应的 PDF 页序，concepts 填该节要讲清的概念 id。\n"
        + "concepts 给 5–14 个，每个概念必须用 sourceIds 指向实际定义或使用它的片段。kind 的含义："
        + "prerequisite 是读懂本文所需的预备知识，core 是本文的核心概念或问题，method 是方法与关键步骤，"
        + "evidence 是关键实验、数据或论证，result 是结论与适用条件。\n"
        + "links 给出概念之间有方向的关系：prerequisite 是先懂 A 才能懂 B，part-of 是 A 为 B 的组成部分或步骤，"
        + "leads-to 是 A 推出或导致 B，contrasts 是 A 与 B 形成对比或容易混淆，supports 是 A 的证据支持 B，applies 是 A 被用于 B。"
        + "每条 fact 必须写本文中的具体关系，不写空泛的定义式关系。\n"
        + "只用给定片段 ID，不编造页码、术语或关系；术语保留论文中的英文写法，译名遵守个人术语表。"
        + "JSON 字符串里不写 LaTeX 公式，提到符号用纯文字。\n"
    )


def _text(value, limit):
    return re.sub(r'\s+', ' ', str(value or '')).strip()[:limit]


def _ids(raw):
    return [i for i in raw if isinstance(i, str)] if isinstance(raw, list) else []


def _document_field(raw, lookup, notices, label):
    """One L1 card field: keep the text, anchor it to real chunks, flag what cannot be located."""
    if isinstance(raw, str):
        raw = {"text": raw}
    if not isinstance(raw, dict):
        return None
    text = _text(raw.get("text"), 400)
    if not text:
        return None
    offered = _ids(raw.get("sourceIds"))
    valid = [i for i in dict.fromkeys(offered) if i in lookup]
    if len(valid) != len(set(offered)):
        notices.append(f"文档卡片“{label}”缺少可定位的原文片段，已保留并标记待核对。")
    return {"text": text, "sourceIds": valid, "pages": sorted({lookup[i]["page"] for i in valid}),
            "unverified": not valid}


def normalize(value, chunks):
    """Keep only what the paper supports: unknown sources and dangling links are dropped and reported."""
    if not isinstance(value, dict):
        raise ValueError("模型没有返回阅读路线对象，原始答复已保存。")
    lookup = {c["id"]: c for c in chunks}
    sections_in = value.get("sections") if isinstance(value.get("sections"), list) else []
    concepts_in = value.get("concepts") if isinstance(value.get("concepts"), list) else []
    if len(sections_in) < 2 or len(concepts_in) < 3:
        raise ValueError("模型给出的阅读路线过短，未作为路线采用；原始答复已保存，已有路线不受影响。")
    notices, concepts, labels, signatures = [], [], {}, {}
    for raw in concepts_in[:MAX_CONCEPTS]:
        if not isinstance(raw, dict):
            continue
        term = _text(raw.get("term"), 150)
        if not term:
            continue
        try:
            signature = term_reading.term_id(term)
        except ValueError:
            continue
        if signature in signatures:
            continue
        offered = _ids(raw.get("sourceIds"))
        valid = [i for i in dict.fromkeys(offered) if i in lookup]
        if len(valid) != len(set(offered)):
            notices.append(f"“{term}”缺少可定位的原文片段，已保留并标记待核对。")
        label = f"c{len(concepts) + 1}"
        labels[str(raw.get("id"))] = label
        signatures[signature] = label
        aliases = list(dict.fromkeys(a for a in (_text(x, 150) for x in (raw.get("aliases") if isinstance(raw.get("aliases"), list) else [])) if a))
        concepts.append({"id": label, "term": term, "aliases": aliases[:6], "zh": _text(raw.get("zh"), 150),
                         "kind": raw.get("kind") if raw.get("kind") in CONCEPT_KINDS else "core",
                         "gloss": _text(raw.get("gloss"), 400), "role": _text(raw.get("role"), 400),
                         "sources": [lookup[i] for i in valid], "pages": sorted({lookup[i]["page"] for i in valid}),
                         "unverified": not valid, "lessonId": signature})
    sections = []
    for raw in sections_in[:MAX_SECTIONS]:
        if not isinstance(raw, dict) or not _text(raw.get("title"), 120):
            continue
        title, goal = _text(raw.get("title"), 120), _text(raw.get("goal"), 400)
        members = list(dict.fromkeys(labels[i] for i in _ids(raw.get("concepts")) if i in labels))
        pages = sorted({p for p in raw.get("pages", []) if type(p) is int and 1 <= p <= 2000}) if isinstance(raw.get("pages"), list) else []
        if not pages:
            pages = sorted({p for c in concepts if c["id"] in members for p in c["pages"]})
        if not members and not pages:
            continue  # A section with nothing to explain and nowhere to read is not a section.
        # A section is identified by what it asks, so lessons stay attached to
        # their own section when the route is regenerated.
        sections.append({"id": "s-" + fingerprint({"title": title.casefold(), "goal": goal})[:10], "title": title,
                         "goal": goal, "why": _text(raw.get("why"), 400), "pages": pages, "concepts": members})
    links_in = value.get("links") if isinstance(value.get("links"), list) else []
    links = []
    for raw in links_in[:MAX_LINKS]:
        if not isinstance(raw, dict) or raw.get("source") not in labels or raw.get("target") not in labels:
            continue
        source, target = labels[raw["source"]], labels[raw["target"]]
        fact = _text(raw.get("fact"), 400)
        if source == target or not fact:
            continue
        links.append({"source": source, "target": target,
                      "type": raw.get("type") if raw.get("type") in LINK_TYPES else "leads-to", "fact": fact})
    if len(sections) < 2 or len(concepts) < 3:
        raise ValueError("模型给出的阅读路线缺少可用的章节或概念，未作为路线采用；原始答复已保存。")
    dropped = len(links_in) - len(links)
    if dropped > 0:
        notices.append(f"{dropped} 条关系指向了不存在的概念，已略去。")
    raw_document = value.get("document") if isinstance(value.get("document"), dict) else {}
    document = {}
    for field, label in DOCUMENT_FIELDS.items():
        parsed = _document_field(raw_document.get(field), lookup, notices, label)
        if parsed:
            document[field] = parsed
    return {"thesis": _text(value.get("thesis"), 400), "type": _text(value.get("type"), 40),
            "prerequisites": _text(value.get("prerequisites"), 600), "document": document,
            "sections": sections, "concepts": concepts,
            "links": links, "notices": list(dict.fromkeys(notices))}


def select_context(corpus, max_chars=MAX_ROUTE_CHARS):
    """Everything the paper says when it fits; otherwise the spread used for an overview."""
    chunks = corpus["chunks"]
    if sum(len(c["text"]) + len(c["id"]) + 30 for c in chunks) <= max_chars:
        selected = list(chunks)
    else:
        selected, _ = deep_reading.select_context(corpus, "overview", max_chars=max_chars)
    selected = sorted(selected, key=lambda c: (c["page"], c["id"]))
    return selected, deep_reading.coverage_of(corpus, selected)


def section_chunks(corpus, section, max_chars=60000):
    """The section's own pages first, then an overview spread to keep the paper's argument in view."""
    chunks = corpus["chunks"]
    pages = set(section.get("pages") or [])
    nearby = {c["page"] + 1 for c in chunks if c["page"] in pages}
    own = [c for c in chunks if c["page"] in pages | nearby]
    spread, _ = deep_reading.select_context(corpus, "overview", max_chars=max_chars)
    seen, selected, used = set(), [], 0
    for chunk in own + spread:
        cost = len(chunk["text"]) + len(chunk["id"]) + 30
        if chunk["id"] not in seen and used + cost <= max_chars:
            selected.append(chunk)
            seen.add(chunk["id"])
            used += cost
    selected.sort(key=lambda c: (c["page"], c["id"]))
    return selected, deep_reading.coverage_of(corpus, selected)


def teaching(section, plan):
    lines = [f"本节目标：{section['goal']}" if section.get("goal") else "",
             f"为什么理解本文必须有这一节：{section['why']}" if section.get("why") else ""]
    if section.get("pages"):
        lines.append("本节对应 PDF 页：" + "、".join(str(p) for p in section["pages"]) + "（以这些页为主，其余页仅作呼应）")
    members = [c for c in plan.get("concepts", []) if c["id"] in section.get("concepts", [])]
    if members:
        lines.append("本节要讲清的概念（沿用这里的译名，逐一说明它们在本文中的具体含义与作用）：\n" +
                     "\n".join(f"- {c['term']}" + (f"（{c['zh']}）" if c.get("zh") else "") + (f"：{c['gloss']}" if c.get("gloss") else "") for c in members))
    if plan.get("thesis"):
        lines.append("全文核心主张（仅供本节呼应，不必重复解释）：" + plan["thesis"])
    return {"title": section["title"], "focus": "\n".join(line for line in lines if line)}


def cache_path(directory, key):
    return deep_reading.cache_path(directory, key)


def load(directory, key):
    try:
        value = json.loads(cache_path(directory, key).read_text(encoding="utf-8"))
        if isinstance(value, dict) and isinstance(value.get("versions"), list):
            return value
    except (OSError, ValueError):
        pass
    return {"itemKey": key, "versions": []}


def current(directory, key, corpus):
    saved = load(directory, key)
    found = next((v for v in saved["versions"] if v.get("fingerprint") == corpus["fingerprint"] and v.get("schemaVersion") == VERSION), None)
    return found or {"fingerprint": corpus["fingerprint"], "schemaVersion": VERSION, "plan": None}


def has_route(directory, key):
    return any(v.get("plan") for v in load(directory, key)["versions"])


def latest_plan(directory, key):
    """The newest saved route for a paper, whatever PDF it was built from."""
    planned = [v for v in load(directory, key)["versions"] if v.get("plan")]
    return max(planned, key=lambda v: v["plan"].get("generatedAt", ""))["plan"] if planned else None


def latest_fingerprint(directory, key):
    """The PDF fingerprint the newest saved route was built from (versions carry
    it; the plan object itself does not)."""
    planned = [v for v in load(directory, key)["versions"] if v.get("plan")]
    return max(planned, key=lambda v: v["plan"].get("generatedAt", "")).get("fingerprint", "") if planned else ""


def store(directory, key, corpus, plan=None, draft=None):
    # Callers hold the route lock; a short write lock keeps saves from other
    # generations on this paper from interleaving.
    with deep_reading.keyed_lock("write:" + str(cache_path(directory, key))):
        saved = load(directory, key)
        entry = next((v for v in saved["versions"] if v.get("fingerprint") == corpus["fingerprint"] and v.get("schemaVersion") == VERSION), None)
        if entry is None:
            entry = {"fingerprint": corpus["fingerprint"], "schemaVersion": VERSION, "plan": None}
            saved["versions"].append(entry)
        if plan is not None:
            previous = entry.pop("draft", None)
            if previous:
                entry.setdefault("attemptHistory", []).append(previous)
            entry["plan"] = plan
        elif draft is not None:
            before = entry.get("draft")
            if before and before.get("attemptId") != draft.get("attemptId"):
                entry.setdefault("attemptHistory", []).append(before)
            entry["draft"] = draft
        path = cache_path(directory, key)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(saved, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)
        return entry
