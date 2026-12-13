"""Reading routes and lessons: one shared model call, free cache opens, and
paid text saved before it is parsed. Routes decide what a paper calls for;
chapters and term lessons are the explanations written for them.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

import deep_reading
import generation
import model_output
import reading_route
import request_jobs
import term_reading

NOT_CONFIGURED = "请先在右上角的模型设置中填写 API 地址、模型名称和 Key。"


@dataclass(frozen=True)
class Workspace:
    """Where a running server keeps things; built per request so tests can redirect paths."""
    store: Any                                  # deep_corpus(key) and item(key)
    routes: Path
    lessons: Path
    terms: Path
    model_config: Callable[[], dict[str, Any]]
    analysis: Callable[[str], dict[str, Any]]   # the per-paper analysis file (figures, earlier terms)


def model_chat(config: dict[str, Any], messages: list[dict[str, Any]], timeout: int = 600,
               options: dict[str, Any] | None = None) -> str:
    """One cancellable chat-completions call; returns the raw response body.

    Upstream error bodies are not repeated: some providers echo request details.
    """
    if not config["configured"]:
        raise ValueError(NOT_CONFIGURED)
    options = generation.request_options(config) if options is None else options
    body = json.dumps({"model": config["model"], **options, "messages": messages}, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        f"{config['baseUrl']}/chat/completions", data=body,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {config['apiKey']}"}, method="POST")
    try:
        with request_jobs.urlopen(request, timeout=timeout, fallback=urllib.request.urlopen) as response:
            raw_response = request_jobs.read(response).decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"模型请求失败（HTTP {exc.code}）。请检查模型设置或服务状态，已有结果保留。") from None
    except (urllib.error.URLError, OSError) as exc:
        request_jobs.check()
        raise RuntimeError(f"无法连接模型服务：{getattr(exc, 'reason', str(exc))}。已有结果保留。") from None
    request_jobs.check()
    return raw_response


def model_reply(raw_response: str) -> dict[str, Any]:
    """The answer, finish reason and token usage; a provider's reasoning field is never kept."""
    try:
        payload = json.loads(raw_response)
    except ValueError:
        return {"content": raw_response, "finishReason": None, "usage": {}, "responseFormatError": True}
    choices = payload.get("choices") if isinstance(payload, dict) else None
    choice = choices[0] if isinstance(choices, list) and choices and isinstance(choices[0], dict) else {}
    message = choice.get("message") if isinstance(choice.get("message"), dict) else {}
    return {"content": model_output.visible_text(message.get("content")), "finishReason": choice.get("finish_reason"),
            "usage": generation.response_stats(payload, message), "responseFormatError": False}


def public_draft(draft: dict[str, Any] | None) -> dict[str, Any] | None:
    """A saved attempt as shown to the reader: raw text plus why it was not adopted."""
    if not draft:
        return None
    return {k: draft.get(k) for k in ("content", "formatError", "finishReason", "generatedAt", "model", "usage")}


def sent_chunks(corpus: dict[str, Any], draft: dict[str, Any]) -> list[dict[str, Any]]:
    """Only source chunks actually sent for an attempt may be cited when it is repaired."""
    sent = draft.get("sourceIds")
    if not isinstance(sent, list):
        return corpus["chunks"]
    wanted = set(sent)
    return [c for c in corpus["chunks"] if c["id"] in wanted]


def saved_lessons(workspace: Workspace, key: str, fingerprint: str | None = None,
                  saved: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Every lesson kept for this paper; fixed chapters are marked as earlier results."""
    found = []
    loaded = saved if saved is not None else deep_reading.load(workspace.lessons, key)
    for version in loaded["versions"]:
        current = bool(fingerprint) and version.get("fingerprint") == fingerprint
        for identifier, lesson in version.get("sections", {}).items():
            found.append({"id": identifier, "current": current,
                          "title": lesson.get("title") or deep_reading.CHAPTERS.get(identifier, {}).get("title") or identifier,
                          "legacy": identifier in deep_reading.CHAPTERS, "generatedAt": lesson.get("generatedAt")})
    found.sort(key=lambda lesson: (lesson["current"], lesson.get("generatedAt") or ""), reverse=True)
    return found


def saved_reading(directory: Path, key: str, saved: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Lesson index per PDF version: enough to list states and open a lesson.

    Includes earlier results so that what was paid for stays readable after the
    file changes or a lesson is regenerated. Full texts are not sent here; they
    travel one at a time through GET /api/items/<key>/deep-reading?section=…
    (optionally &fingerprint=… for an earlier PDF), so opening stays cheap.
    """
    versions = []
    loaded = saved if saved is not None else deep_reading.load(directory, key)
    for version in loaded["versions"]:
        if version.get("sections") or version.get("drafts"):
            sections = {sid: {"title": lesson.get("title"), "generatedAt": lesson.get("generatedAt"),
                              "model": lesson.get("model"), "blocks": len(lesson.get("blocks", []))}
                        for sid, lesson in version.get("sections", {}).items() if isinstance(lesson, dict)}
            versions.append({"fingerprint": version.get("fingerprint"), "sections": sections,
                             "drafts": {k: public_draft(v) for k, v in version.get("drafts", {}).items()}})
    return versions


def route_state(workspace: Workspace, key: str) -> dict[str, Any]:
    """Opening the reading desk is free: the saved route, what it is based on, and what else exists.

    A route planned from an earlier PDF is still shown, flagged as such, so the
    reader keeps what was paid for after replacing a file.
    """
    saved = reading_route.latest_plan(workspace.routes, key)
    kept = deep_reading.load(workspace.lessons, key)
    history = [{"fingerprint": v.get("fingerprint"), "generatedAt": (v.get("plan") or {}).get("generatedAt"),
                "thesis": (v.get("plan") or {}).get("thesis")} for v in reading_route.load(workspace.routes, key)["versions"] if v.get("plan")]
    response: dict[str, Any] = {"plan": saved, "draft": None, "source": None, "fingerprint": None,
                                "earlierPdf": bool(saved), "lessons": saved_lessons(workspace, key, saved=kept), "versions": history,
                                "reading": saved_reading(workspace.lessons, key, saved=kept)}
    try:
        _, corpus = workspace.store.deep_corpus(key)
        _, coverage = deep_reading.spread_context(corpus)
        entry = reading_route.current(workspace.routes, key, corpus)
        response.update({"source": coverage, "fingerprint": corpus["fingerprint"],
                         "earlierPdf": bool(saved) and entry.get("plan") is None,
                         "draft": public_draft(entry.get("draft")),
                         "lessons": saved_lessons(workspace, key, corpus["fingerprint"], saved=kept)})
    except (ValueError, OSError) as exc:
        response["sourceError"] = str(exc)
    return response


def deep_reading_state(workspace: Workspace, key: str, section: str = "", fingerprint: str = "") -> dict[str, Any]:
    """Free, on-demand access to a saved chapter lesson (the GET SKILL.md promises).

    Reads only saved files; never rebuilds the corpus or calls a model. Without a
    section it returns the section index; with one, just that lesson's body.
    A fingerprint picks the version written for that PDF (earlier results stay
    readable); without one the version holding the most lessons is used.
    """
    saved = deep_reading.load(workspace.lessons, key)
    versions = saved.get("versions", []) if isinstance(saved, dict) else []
    if fingerprint:
        best = next((v for v in versions if isinstance(v, dict) and v.get("fingerprint") == fingerprint), None)
    else:
        best = max((v for v in versions if isinstance(v, dict) and isinstance(v.get("sections"), dict)),
                   key=lambda v: len(v["sections"]), default=None)
    sections = best.get("sections", {}) if best else {}
    fingerprint = best.get("fingerprint") if best else None
    if section:
        lesson = sections.get(section)
        return {"section": section, "lesson": lesson, "found": lesson is not None, "fingerprint": fingerprint}
    index = [{"id": sid, "title": lesson.get("title", sid), "intro": lesson.get("intro", ""),
              "blocks": len(lesson.get("blocks", []))} for sid, lesson in sections.items() if isinstance(lesson, dict)]
    return {"sections": index, "fingerprint": fingerprint}


def finish_route(workspace: Workspace, key: str, corpus: dict[str, Any], draft: dict[str, Any], cached: bool = False) -> dict[str, Any]:
    try:
        if draft.get("responseFormatError"):
            raise ValueError("模型服务返回的不是标准接口 JSON，答复已保存。请检查 API 地址与服务状态，无需立即重复生成。")
        value, _ = model_output.parse_chapter(draft.get("content"), draft.get("finishReason"))
        plan = reading_route.normalize(value, sent_chunks(corpus, draft))
    except ValueError as exc:
        if draft.get("formatError") != str(exc):
            draft["formatError"] = str(exc)
            entry = reading_route.store(workspace.routes, key, corpus, draft=draft)
        else:
            entry = reading_route.current(workspace.routes, key, corpus)
        return {"plan": entry.get("plan"), "draft": public_draft(entry.get("draft")), "fingerprint": corpus["fingerprint"],
                "cached": cached, "pending": True}
    plan.update({k: draft.get(k) for k in ("coverage", "model", "generatedAt", "generation", "usage")})
    plan["paperTitle"] = (workspace.store.item(key) or {}).get("title")
    entry = reading_route.store(workspace.routes, key, corpus, plan=plan)
    return {"plan": entry.get("plan"), "draft": None, "fingerprint": corpus["fingerprint"], "cached": cached, "pending": False}


def generate_route(workspace: Workspace, key: str, force: bool = False, repair_only: bool = False) -> dict[str, Any]:
    request_jobs.check()
    # One route per paper at a time, so a double-click cannot pay twice.
    with deep_reading.keyed_lock(f"route:{key}"):
        request_jobs.check()
        item, corpus = workspace.store.deep_corpus(key)
        entry = reading_route.current(workspace.routes, key, corpus)
        draft = entry.get("draft")
        if draft and not force:
            # Retry formatting locally after software upgrades, never by issuing another paid model request.
            return finish_route(workspace, key, corpus, draft, cached=True)
        if entry.get("plan") and not force:
            return {"plan": entry["plan"], "draft": None, "fingerprint": corpus["fingerprint"], "cached": True}
        if repair_only:
            return {"plan": entry.get("plan"), "draft": public_draft(draft), "fingerprint": corpus["fingerprint"],
                    "cached": True, "noDraft": True}
        config = workspace.model_config()
        chunks, coverage = reading_route.select_context(corpus)
        raw_response = model_chat(config, [
            {"role": "system", "content": deep_reading.shared_system()},
            {"role": "user", "content": reading_route.prompt(item, chunks, coverage)}])
        draft = {**model_reply(raw_response), "coverage": coverage, "model": config["model"],
                 "generatedAt": deep_reading.timestamp(), "attemptId": uuid.uuid4().hex,
                 "sourceIds": [c["id"] for c in chunks], "generation": generation.profile(config)}
        # Save before parsing: already-paid text must survive format errors.
        reading_route.store(workspace.routes, key, corpus, draft=draft)
        return finish_route(workspace, key, corpus, draft)


def generate_lesson(workspace: Workspace, key: str, section: str, force: bool = False, repair_only: bool = False,
                    term: str | None = None) -> dict[str, Any]:
    """A chapter of the route (section id) or a lesson for one term; cached results never cost anything."""
    request_jobs.check()
    directory = workspace.terms if term else workspace.lessons
    # Serialize requests so double-clicks, reopened windows and multiple tabs
    # cannot accidentally pay for the same lesson twice.
    with deep_reading.keyed_lock(f"lesson:{directory.name}:{key}:{section}"):
        request_jobs.check()
        item, corpus = workspace.store.deep_corpus(key)
        if term:
            corpus = term_reading.versioned_corpus(corpus)
            target, title = term_reading.term_id(term), term
        else:
            target, title = section, None
        current = deep_reading.current_reading(directory, key, corpus)
        draft = current.get("drafts", {}).get(target)
        if draft and not force:
            # Retry formatting locally after software upgrades, never by
            # issuing another paid model request.
            return finish_lesson(workspace, key, corpus, target, draft, cached=True, term=term)
        cached = current["sections"].get(target)
        if cached and not force:
            return {"reading": current, "section": target, "cached": True}
        if repair_only:
            return {"reading": current, "section": target, "cached": True, "noDraft": True}
        if term:
            chunks, coverage = term_reading.select_context(corpus, term)
            instruction = term_reading.prompt(item, term, chunks, coverage)
        else:
            # Fixed chapters were replaced by routes: what they produced stays readable, nothing new is written.
            if target in deep_reading.CHAPTERS:
                raise ValueError("通用章节已由阅读路线取代，这条路线之外不再生成新内容。请从这篇论文的路线中选择一节。")
            plan = reading_route.current(workspace.routes, key, corpus).get("plan")
            planned = next(((plan, s) for s in (plan or {}).get("sections", []) if s["id"] == target), None)
            if not planned:
                raise ValueError("这一节不在当前阅读路线中。请先生成或刷新阅读路线，再生成这一节。")
            title = planned[1]["title"]
            # Same stable material block as the route (full paper when it fits),
            # so every section of a paper shares one cacheable prefix; the section
            # focus travels in the task tail instead of a different chunk set.
            chunks, coverage = reading_route.select_context(corpus)
            instruction = deep_reading.prompt(item, target, chunks, coverage, reading_route.teaching(planned[1], planned[0]))
        # Settings are read only when a request is really about to be sent.
        config = workspace.model_config()
        raw_response = model_chat(config, [{"role": "system", "content": deep_reading.shared_system()}, {"role": "user", "content": instruction}])
        reply = model_reply(raw_response)
        draft = {**reply, "coverage": coverage, "title": title, "model": config["model"],
                 "generatedAt": deep_reading.timestamp(), "attemptId": uuid.uuid4().hex,
                 "sourceIds": [c["id"] for c in chunks], "generation": generation.profile(config), "term": term}
        # Save before attempting parsing: already-paid text must survive format
        # errors, process interruptions and later parser improvements.
        deep_reading.save_section(directory, key, corpus, target, draft, draft=True)
        return finish_lesson(workspace, key, corpus, target, draft, term=term)


def finish_lesson(workspace: Workspace, key: str, corpus: dict[str, Any], section: str, draft: dict[str, Any],
                  cached: bool = False, term: str | None = None) -> dict[str, Any]:
    """Adopt a saved attempt if it parses; otherwise keep it, with the reason, for a free retry."""
    directory = workspace.terms if term else workspace.lessons
    chunks = sent_chunks(corpus, draft)
    try:
        if draft.get("responseFormatError"):
            raise ValueError("模型服务返回的不是标准接口 JSON，答复已保存。请检查 API 地址与服务状态；无需立即重复生成。")
        value, repair_notes = model_output.parse_chapter(draft.get("content"), draft.get("finishReason"))
        chapter = deep_reading.normalize_result(value, section, chunks, draft.get("title"))
        if term:
            chapter.update(title=term, term=term)
    except ValueError as exc:
        if draft.get("formatError") != str(exc):
            draft["formatError"] = str(exc)
            current = deep_reading.save_section(directory, key, corpus, section, draft, draft=True)
        else:
            current = deep_reading.current_reading(directory, key, corpus)
        return {"reading": current, "section": section, "cached": cached, "pending": True}
    chapter.update({"coverage": draft["coverage"], "model": draft["model"], "generatedAt": draft["generatedAt"],
                    "generation": draft.get("generation"), "usage": draft.get("usage")})
    chapter["notices"].extend(repair_notes)
    current = deep_reading.save_section(directory, key, corpus, section, chapter)
    return {"reading": current, "section": section, "cached": cached, "pending": False}


def term_state(workspace: Workspace, key: str, focus: str = "") -> dict[str, Any]:
    """Saved term lessons and the terms this paper already names; opening is free."""
    saved = deep_reading.load(workspace.terms, key)
    item = workspace.store.item(key)
    if not item:
        raise FileNotFoundError("条目不存在")
    terms = [t.get('term') for t in (workspace.analysis(key).get('terms') or []) if isinstance(t, dict) and isinstance(t.get('term'), str)]
    for version in saved['versions']:
        for group in ('sections', 'drafts'):
            terms.extend(v.get('term') for v in version.get(group, {}).values() if isinstance(v, dict) and v.get('term'))
    if focus:
        terms.insert(0, term_reading.validate(focus))
    seen, chapters = set(), []
    for term in terms:
        term = term_reading.validate(term)
        identifier = term_reading.term_id(term)
        if identifier not in seen:
            seen.add(identifier)
            chapters.append({'id': identifier, 'title': term, 'term': term})
    response: dict[str, Any] = {'chapters': chapters, 'versions': saved['versions'], 'source': None, 'sources': {}, 'reading': None}
    try:
        _, original = workspace.store.deep_corpus(key)
        corpus = term_reading.versioned_corpus(original)
        for chapter in chapters:
            _, coverage = term_reading.select_context(corpus, chapter['term'])
            response['sources'][chapter['id']] = coverage
        if chapters:
            response['source'] = response['sources'][chapters[0]['id']]
        response['reading'] = deep_reading.current_reading(workspace.terms, key, corpus)
    except (ValueError, OSError) as exc:
        response['sourceError'] = str(exc)
    return response
