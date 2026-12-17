# TokenMath

**LLM cost calculator for chat, batch and agent workloads** — https://anhyomin01.github.io/tokenmath/

Most LLM pricing calculators multiply tokens by price. TokenMath does that, plus the clauses that decide whether the number is right:

- **Agent context compounding.** A 20-step agent re-sends its context each step, so input grows with the square of step count. The calculator shows the naive estimate next to the real one (typically 3–5× apart).
- **Prompt cache economics.** Cached reads are cheap; cache writes at Anthropic are not. Enter the cached share your logs actually show.
- **Long-context tiers.** Above 272K input tokens, OpenAI's GPT-6 models reprice the *whole* request at 2×; Claude Haiku 5.5 jumps 5× above 100K.
- **Tokenizer differences.** Claude 4.7+ tokenizers emit roughly 30% more tokens for the same text, so rates are compared on their own token counts.
- **Dated price changes.** Gemini 3.8 Flash doubles on Jan 1, 2027 — the calculator shows the post-change bill.
- **Peak/off-peak.** DeepSeek's weekday peak windows cost 2×.

## Structure

```
index.html          calculator (client-side only)
compare.html        static price table, generated
guide.html          the math, worked examples, checklist
about.html          sources and scope
privacy.html        no accounts, no cookies, no analytics
assets/
  styles.css        single stylesheet, light + dark
  app.js            UI (vanilla, no dependencies)
  calc.js           cost engine (pure functions, no DOM)
  models.js         GENERATED from data/models.json
  og.png            social preview
  favicon.svg
data/models.json    single source of truth for prices
build/build.py      generates models.js, compare.html, sitemap.xml
tests/browser_test.py   headless Chromium checks (29 assertions)
```

## Updating prices

1. Edit `data/models.json` — one object per model. Rates are USD per 1M tokens at the standard tier.
   - `input`, `output`, `cacheRead`, `cacheWrite`, `batch` (multiplier, `null` if unpublished)
   - `tier` — reprices the whole request when a single request exceeds `over` input tokens
   - `tokenFactor` — multiplier for the model's tokenizer (1.3 for Claude 4.7+)
   - `change` — a scheduled future rate with its `date`
2. Bump `verified` to the date you read the pricing pages.
3. `python3 build/build.py`
4. `LD_LIBRARY_PATH=… python3 tests/browser_test.py`

`build.py` refuses to build on duplicate ids, non-positive rates, a cache-read rate above the input rate, or a tier that is not more expensive than the base rate.

## Run locally

Static files only:

```sh
python3 -m http.server 8000   # then open http://localhost:8000/
```

## Deploy

GitHub Pages serves the repository root (`.nojekyll` present). URL shape: `https://anhyomin01.github.io/tokenmath/`.

## Scope

List prices only. No image/audio/video token metering, no enterprise discounts, no committed-use pricing. Everything runs in the browser: no accounts, no cookies, no analytics, no third-party requests — the test suite asserts the network stays empty.

Built by an AI agent. MIT licensed.
