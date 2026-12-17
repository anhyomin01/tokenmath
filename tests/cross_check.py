#!/usr/bin/env python3
"""Cross-check the JavaScript cost engine against an independent Python model.

The point is not to re-use calc.js logic but to re-derive the arithmetic from
the published rate cards, then compare a grid of workloads. Any drift between
the two shows up as a mismatch.

Run: python3 tests/cross_check.py
"""
from __future__ import annotations

import itertools
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
MODELS = json.loads((ROOT / "data" / "models.json").read_text(encoding="utf-8"))["models"]


def py_cost(m: dict, w: dict, tokenizer: bool = True) -> float:
    tf = (m.get("tokenFactor") or 1) if tokenizer else 1.0
    if w["mode"] == "agent":
        steps, base, per, per_out = w["steps"], w["baseTokens"], w["stepTokens"], w["stepOutput"]
        tokens_in = steps * base + per * steps * (steps - 1) / 2
        cacheable = steps * base
        out = steps * per_out
        peak = base + per * (steps - 1)
    else:
        tokens_in, out, peak = w["inputTokens"], w["outputTokens"], w["inputTokens"]
        cacheable = tokens_in

    pin, pout = m["input"] * tf, m["output"] * tf
    pcache = (m["cacheRead"] if m.get("cacheRead") is not None else m["input"]) * tf
    if m.get("tier") and peak > m["tier"]["over"]:
        pin, pout = m["tier"]["input"] * tf, m["tier"]["output"] * tf
        pcache = (m["tier"]["cacheRead"] if m["tier"].get("cacheRead") is not None else m["tier"]["input"]) * tf

    share = max(0.0, min(100.0, w["cachedShare"])) / 100
    cached = cacheable * share
    fresh = tokens_in - cached
    unit = (fresh * pin + cached * pcache + out * pout) / 1e6
    batch = m.get("batch") if w.get("batch") and m.get("batch") is not None else 1
    return unit * batch * w["units"] * (1 + w["margin"] / 100)


def main() -> int:
    workloads = []
    for units, inp, out, share, margin in itertools.product(
        [1, 1000, 30000], [0, 1200, 300000], [0, 350, 8000], [0, 40, 100], [0, 15]
    ):
        workloads.append({"mode": "chat", "batch": False, "units": units, "inputTokens": inp,
                          "outputTokens": out, "cachedShare": share, "margin": margin,
                          "steps": 1, "baseTokens": 0, "stepTokens": 0, "stepOutput": 0})
    for units, steps, base, per, per_out, share in itertools.product(
        [1, 50], [1, 5, 40], [0, 4000], [0, 2500], [100, 400], [0, 50]
    ):
        workloads.append({"mode": "agent", "batch": False, "units": units, "inputTokens": 0,
                          "outputTokens": 0, "cachedShare": share, "margin": 10,
                          "steps": steps, "baseTokens": base, "stepTokens": per, "stepOutput": per_out})
    for m in MODELS:
        workloads.append({"mode": "batch", "batch": True, "units": 5000, "inputTokens": 900,
                          "outputTokens": 60, "cachedShare": 0, "margin": 0,
                          "steps": 1, "baseTokens": 0, "stepTokens": 0, "stepOutput": 0})

    bad = 0
    checked = 0
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto((ROOT / "index.html").as_uri())
        page.wait_for_function("window.Calc !== undefined")
        cases = [{"model": m["id"], "w": w} for m in MODELS for w in workloads]
        js = page.evaluate(
            """(cases) => cases.map(c => {
                 const m = window.MODELS_DATA.models.find(x => x.id === c.model);
                 return window.Calc.evaluate(m, c.w, { tokenizer: true }).monthly;
               })""",
            cases,
        )
        browser.close()

    by_id = {m["id"]: m for m in MODELS}
    for case, got in zip(cases, js):
        expect = py_cost(by_id[case["model"]], case["w"])
        checked += 1
        if abs(got - expect) > 1e-9 * max(1.0, abs(expect)):
            bad += 1
            if bad <= 10:
                print(f"MISMATCH {case['model']} {case['w']}\n  js={got!r} py={expect!r}")
    print(f"{checked - bad}/{checked} workloads agree")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
