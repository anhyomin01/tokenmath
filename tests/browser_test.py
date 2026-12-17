#!/usr/bin/env python3
"""Browser tests for tokenmath. Runs a headless Chromium over file:// URLs.

Checks:
  * no console errors / page errors / failed requests
  * no requests leave the local filesystem (privacy promise)
  * default estimate matches hand-computed arithmetic
  * agent preset matches hand-computed compounding arithmetic
  * batch toggle, tier warning and dated price-change warning appear
  * comparison table lists every model and marks the selected one
  * mobile layout has no horizontal overflow
  * screenshots saved to tests/shots/
"""
from __future__ import annotations

import json
import math
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
SHOTS = pathlib.Path(__file__).resolve().parent / "shots"
SHOTS.mkdir(exist_ok=True)

fails: list[str] = []
checks = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global checks
    checks += 1
    if not cond:
        fails.append(f"{name} {detail}".strip())
        print(f"FAIL  {name}  {detail}")
    else:
        print(f"ok    {name}")


def close(a: float, b: float, tol: float = 1e-6) -> bool:
    return math.isclose(a, b, rel_tol=tol, abs_tol=1e-9)


def main() -> int:
    url = (ROOT / "index.html").as_uri()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        console_errors = []
        page_errors = []
        foreign = []
        page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: page_errors.append(str(e)))
        page.on("request", lambda r: foreign.append(r.url) if not r.url.startswith(("file:", "data:")) else None)

        page.goto(url)
        page.wait_for_function("document.getElementById('outMonthly').textContent !== '$0'")
        page.wait_for_timeout(250)

        # --- default state arithmetic (independent Python calculation) ---
        expected = {
            "unit": (720 / 1e6 * 2.6) + (480 / 1e6 * 0.13) + (350 / 1e6 * 13.0),
        }
        expected["monthly"] = expected["unit"] * 30000 * 1.15

        got = page.evaluate("""() => {
            const m = window.MODELS_DATA.models.find(x => x.id === 'claude-sonnet-5-5');
            const r = window.Calc.evaluate(m, {
              mode: 'chat', batch: false, units: 30000, inputTokens: 1200, outputTokens: 350,
              cachedShare: 40, margin: 15
            }, { tokenizer: true });
            return { unit: r.unitCost, monthly: r.monthly, inCost: r.inputCost, outCost: r.outputCost };
        }""")
        check("default per-request cost", close(got["unit"], expected["unit"]), f"{got['unit']} vs {expected['unit']}")
        check("default monthly cost", close(got["monthly"], expected["monthly"]), f"{got['monthly']} vs {expected['monthly']}")
        check("monthly shown in UI", page.inner_text("#outMonthly").startswith("$223.7"), page.inner_text("#outMonthly"))
        check("stat per request shown", page.inner_text("#statUnit").startswith("$0.00745"), page.inner_text("#statUnit"))

        # --- agent preset ---
        page.click('#presets .chip[data-preset="agent"]')
        page.wait_for_timeout(200)
        agent = page.evaluate("""() => {
            const m = window.MODELS_DATA.models.find(x => x.id === 'claude-sonnet-5-5');
            const w = { mode:'agent', batch:false, units:400, steps:20, baseTokens:4000,
                        stepTokens:2500, stepOutput:400, cachedShare:50, margin:15 };
            const r = window.Calc.evaluate(m, w, { tokenizer: true });
            const t = window.Calc.unitTokens(w);
            return { input: t.input, naiveInput: t.naiveInput, unit: r.unitCost, monthly: r.monthly,
                     naive: r.naiveUnitCost, factor: r.compoundingFactor };
        }""")
        exp_input = 20 * 4000 + 2500 * 20 * 19 / 2
        exp_unit = (515000 / 1e6 * 2.6) + (40000 / 1e6 * 0.13) + (8000 / 1e6 * 13.0)
        check("agent input tokens compound", agent["input"] == exp_input, f"{agent['input']} vs {exp_input}")
        check("agent naive input", agent["naiveInput"] == 130000, str(agent["naiveInput"]))
        check("agent unit cost", close(agent["unit"], exp_unit), f"{agent['unit']} vs {exp_unit}")
        check("agent monthly cost", close(agent["monthly"], exp_unit * 400 * 1.15), f"{agent['monthly']}")
        check("agent compounding factor ~4.2", abs(agent["factor"] - 4.22) < 0.02, str(agent["factor"]))
        body = page.inner_text("#notices")
        check("compounding notice shown", "Context compounding" in body, body[:120])
        check("agent UI monthly", page.inner_text("#outMonthly").startswith("$666"), page.inner_text("#outMonthly"))
        check("landing shows per task", page.inner_text("#statUnitKey").strip().lower() == "per task", page.inner_text("#statUnitKey"))

        # --- batch toggle ---
        page.click('input[name="mode"][value="batch"]')
        page.wait_for_timeout(150)
        batch = page.evaluate("""() => {
            const m = window.MODELS_DATA.models.find(x => x.id === 'claude-sonnet-5-5');
            const base = { mode:'chat', units:1000, inputTokens:1000, outputTokens:100, cachedShare:0, margin:0 };
            const a = window.Calc.evaluate(m, base, {});
            const b = window.Calc.evaluate(m, Object.assign({}, base, {batch:true}), {});
            return { a: a.unitCost, b: b.unitCost };
        }""")
        check("batch is half price", close(batch["b"], batch["a"] / 2), f"{batch}")
        check("batch notice", "Batch discount applied" in page.inner_text("#notices"))

        # --- tier warning: 300k input on GPT-6.3 Astra ---
        page.select_option("#model", "gpt-6-3-astra")
        page.click('input[name="mode"][value="chat"]')
        page.fill("#inputTokens", "300000")
        page.fill("#cachedShare", "0")
        page.dispatch_event("#cachedShare", "input")
        page.wait_for_timeout(200)
        tier = page.evaluate("""() => {
            const m = window.MODELS_DATA.models.find(x => x.id === 'gpt-6-3-astra');
            const r = window.Calc.evaluate(m, { mode:'chat', units:1, inputTokens:300000, outputTokens:1000,
                                                 cachedShare:0, margin:0 }, {});
            return { tier: r.tierApplied, rate: r.rates.input };
        }""")
        check("long-context tier applies", tier["tier"] is True and tier["rate"] == 16, json.dumps(tier))
        check("tier warning shown", "Long-context rates applied" in page.inner_text("#notices"), page.inner_text("#notices")[:120])

        # --- dated price change ---
        page.select_option("#model", "gemini-3-8-flash")
        page.fill("#inputTokens", "1200")
        page.wait_for_timeout(200)
        notices = page.inner_text("#notices")
        check("2027 price change warning", "ends Dec 31, 2026" in notices, notices[:160])

        # --- table ---
        rows = page.eval_on_selector_all("#compareTable tbody tr", "els => els.length")
        check("table row count matches data", rows == page.evaluate("window.MODELS_DATA.models.length"), f"{rows}")
        check("table has 17 rows", rows == 17, str(rows))
        selected = page.eval_on_selector_all("#compareTable tbody tr.selected", "els => els.map(e => e.dataset.model)")
        check("selected row highlighted", selected == ["gemini-3-8-flash"], str(selected))
        page.screenshot(path=str(SHOTS / "desktop-default.png"), full_page=False)

        # click a row loads it
        page.click("#compareTable tbody tr:nth-child(1)")
        page.wait_for_timeout(250)
        check("row click loads model", page.eval_on_selector("#model", "s => s.value") ==
              page.eval_on_selector("#compareTable tbody tr:nth-child(1)", "tr => tr.dataset.model"))

        # --- share link round trip ---
        page.select_option("#model", "claude-sonnet-5-5")
        page.click('#presets .chip[data-preset="rag"]')
        page.wait_for_timeout(150)
        expected_monthly = page.evaluate("""() => {
            const m = window.MODELS_DATA.models.find(x => x.id === document.getElementById('model').value);
            return window.Calc.evaluate(m, { mode:'chat', units:10000, inputTokens:12000, outputTokens:500,
                                              cachedShare:70, margin:15 }, { tokenizer: true }).monthly;
        }""")
        link = page.evaluate("""() => {
            const s = { mode:'chat', model:'claude-sonnet-5-5', units:10000, inputTokens:12000, outputTokens:500,
                        cachedShare:70, margin:15, tokenizer:true, steps:20, baseTokens:4000, stepTokens:2500,
                        stepOutput:400, budget:500 };
            return location.origin + location.pathname + '?w=' + btoa(unescape(encodeURIComponent(JSON.stringify(s))))
                     .replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
        }""")
        page.goto(link)
        page.wait_for_function("document.getElementById('outMonthly').textContent !== '$0'")
        page.wait_for_timeout(200)
        shared_monthly = page.inner_text("#outMonthly")
        check("share link restores workload", "12K in" in page.inner_text("#outSub"), page.inner_text("#outSub"))
        check("share link restores number", abs(expected_monthly - 194.95) < 0.01 and shared_monthly.startswith("$194.95"),
              f"{shared_monthly} vs expected $194.95")
        check("share link restores model", page.eval_on_selector("#model", "s => s.value") == "claude-sonnet-5-5")

        # --- copy button writes the link ---
        page.context.grant_permissions(["clipboard-read", "clipboard-write"])
        page.click("#copyLink")
        page.wait_for_timeout(200)
        clip = page.evaluate("() => navigator.clipboard.readText()")
        check("copy link puts ?w= on clipboard", "?w=" in clip and clip.startswith("file://"), clip[:80])
        check("copy link toast", "copied" in page.inner_text("#toast").lower(), page.inner_text("#toast"))
        page.click("#copyMd")
        page.wait_for_timeout(200)
        md = page.evaluate("() => navigator.clipboard.readText()")
        check("markdown copy has a table", "| Model |" in md and "| --- |" in md, md[:60])

        # --- pages load cleanly ---
        for name in ["compare.html", "guide.html", "about.html", "privacy.html"]:
            page.goto((ROOT / name).as_uri())
            page.wait_for_timeout(150)
            check(f"{name} renders", page.eval_on_selector("h1", "h => h.textContent.trim().length > 3"))

        # --- compare page table ---
        page.goto((ROOT / "compare.html").as_uri())
        page.wait_for_timeout(150)
        n_rows = page.eval_on_selector_all(".price-table tbody tr", "els => els.length")
        check("compare page lists every model", n_rows == 17, str(n_rows))
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(150)
        cmp_overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check("compare page no page overflow", cmp_overflow <= 1, str(cmp_overflow))
        page.set_viewport_size({"width": 1280, "height": 900})

        # --- mobile ---
        page.set_viewport_size({"width": 390, "height": 844})
        page.goto(url)
        page.wait_for_function("document.getElementById('outMonthly').textContent !== '$0'")
        page.wait_for_timeout(250)
        overflow = page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        check("no horizontal overflow at 390px", overflow <= 1, f"{overflow}px")
        page.screenshot(path=str(SHOTS / "mobile-default.png"), full_page=False)
        page.click("#presets .chip[data-preset=agent]")
        page.wait_for_timeout(250)
        page.screenshot(path=str(SHOTS / "mobile-agent.png"), full_page=False)

        # --- console / network hygiene ---
        check("no page errors", not page_errors, "; ".join(page_errors[:3]))
        check("no console errors", not console_errors, "; ".join(console_errors[:3]))
        check("no external requests", not foreign, "; ".join(foreign[:3]))

        browser.close()

    print(f"\n{checks - len(fails)}/{checks} checks passed")
    if fails:
        print("FAILURES:")
        for f in fails:
            print(" -", f)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
