"""Shared fixtures for route tests: one paper and a model's route for it."""
import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location("reviewer_fixture", Path(__file__).resolve().parents[1] / "scripts/server.py")
server = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(server)
route = server.reading_route

PAGES = [f"Page {p}. The optical method measures the field and controls the residual. " * 8 for p in range(1, 19)]


def route_reply(source_id="P0018C001"):
    """A model's route, with one dangling relation and one unknown source on purpose."""
    return {"thesis": "Residual wavefront error limits contrast; the control loop predicts and cancels it.",
            "type": "方法与仪器", "prerequisites": "Fourier optics and feedback control",
            "sections": [
                {"title": "测量与校正回路", "goal": "回路怎样测出残余误差并把它压下去？", "why": "这是本文的核心机制。",
                 "pages": [18], "concepts": ["c1", "c2", "c3"]},
                {"title": "暗区是怎么得到的", "goal": "哪一项测量支持了对比度的结论？", "why": "结论需要实验室证据。",
                 "pages": [1], "concepts": ["c2", "c4"]},
                {"title": "没有概念的空节", "goal": "应被略去", "concepts": ["c404"]},
            ],
            "concepts": [
                {"id": "c1", "term": "wavefront sensor", "aliases": ["WFS"], "zh": "波前传感器", "kind": "method",
                 "gloss": "测量残余波前。", "role": "提供误差信号。", "sourceIds": [source_id]},
                {"id": "c2", "term": "coronagraph", "aliases": ["coronagraphs"], "zh": "日冕仪", "kind": "core",
                 "gloss": "抑制轴上恒星光。", "role": "形成暗区。", "sourceIds": [source_id, "P9999C001"]},
                {"id": "c3", "term": "dark hole", "zh": "暗区", "kind": "result",
                 "gloss": "高对比度区域。", "role": "方法的产出。", "sourceIds": ["P9999C001"]},
                {"id": "c4", "term": "control loop", "zh": "控制回路", "kind": "method", "sourceIds": [source_id]},
            ],
            "links": [
                {"source": "c1", "target": "c2", "type": "supports", "fact": "传感器给出日冕仪校正所需的误差信号。"},
                {"source": "c2", "target": "c3", "type": "leads-to", "fact": "压低恒星光后得到暗区。"},
                {"source": "c9", "target": "c1", "type": "leads-to", "fact": "指向了不存在的概念。"},
            ]}


def seed_route(directory, key, corpus, title="Wavefront control methods", source_id="P0018C001"):
    plan = route.normalize(route_reply(source_id), corpus["chunks"])
    plan.update({"model": "seed", "generatedAt": "2026-01-01T00:00:00+00:00", "paperTitle": title})
    route.store(directory, key, corpus, plan=plan)
    return plan
