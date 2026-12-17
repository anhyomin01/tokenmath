/* TokenMath cost engine — pure functions, no DOM.
   Prices are USD per 1M tokens. Token counts are raw tokens for the
   selected workload before the model's tokenizer factor is applied. */
(function (root) {
  'use strict';

  var M = 1e6;

  function num(v, fallback) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : fallback;
  }

  function clampPct(v) {
    return Math.min(100, Math.max(0, num(v, 0)));
  }

  /* Rates actually used for a model, after the tokenizer adjustment.
     The tokenizer factor models the documented ~30% extra tokens that
     Claude 4.7+ tokenizers emit for the same text, so comparing two models
     on one token count would otherwise understate the newer Claude bill. */
  function ratesFor(model, opts) {
    opts = opts || {};
    var tf = opts.tokenizer === false ? 1 : (model.tokenFactor || 1);
    var r = {
      input: model.input * tf,
      output: model.output * tf,
      cacheRead: model.cacheRead == null ? null : model.cacheRead * tf,
      tier: null,
      tokenFactor: tf
    };
    if (model.tier) {
      r.tier = {
        over: model.tier.over,
        input: model.tier.input * tf,
        output: model.tier.output * tf,
        cacheRead: model.tier.cacheRead == null ? null : model.tier.cacheRead * tf
      };
    }
    return r;
  }

  /* Pick the rate row that applies to one unit of work.
     `peakInput` is the largest input of a single request inside that unit. */
  function pickRates(rates, peakInput) {
    if (rates.tier && peakInput > rates.tier.over) {
      return {
        input: rates.tier.input,
        output: rates.tier.output,
        cacheRead: rates.tier.cacheRead,
        baseInput: rates.input,
        tierApplied: true
      };
    }
    return {
      input: rates.input,
      output: rates.output,
      cacheRead: rates.cacheRead,
      baseInput: rates.input,
      tierApplied: false
    };
  }

  /* Token accounting for one unit: one chat request, or one whole agent task.
     Agent context compounds, because every step re-sends the conversation so far. */
  function unitTokens(w) {
    if (w.mode === 'agent') {
      var steps = Math.max(1, Math.round(num(w.steps, 1)));
      var base = Math.max(0, num(w.baseTokens, 0));
      var perStep = Math.max(0, num(w.stepTokens, 0));
      var outStep = Math.max(0, num(w.stepOutput, 0));
      return {
        steps: steps,
        // step i sends base + (i-1) * perStep tokens
        input: steps * base + perStep * steps * (steps - 1) / 2,
        // naive math that forgets re-sent context counts each step once
        naiveInput: steps * (base + perStep),
        output: steps * outStep,
        peakInput: base + perStep * (steps - 1),
        naivePeakInput: base + perStep,
        // only the stable prompt prefix is realistically cacheable
        cacheable: steps * base,
        naiveCacheable: steps * base
      };
    }
    var inp = Math.max(0, num(w.inputTokens, 0));
    var out = Math.max(0, num(w.outputTokens, 0));
    return {
      steps: 1,
      input: inp,
      naiveInput: inp,
      output: out,
      peakInput: inp,
      naivePeakInput: inp,
      cacheable: inp,
      naiveCacheable: inp
    };
  }

  function costOfTokens(tokens, cacheableTokens, rates, cacheSharePct, batchMultiplier) {
    var share = clampPct(cacheSharePct) / 100;
    var cacheRate = rates.cacheRead == null ? rates.input : rates.cacheRead;
    var cachedTokens = cacheableTokens * share;
    var freshTokens = Math.max(0, tokens - cachedTokens);
    var inputCost = freshTokens / M * rates.input + cachedTokens / M * cacheRate;
    var outputCost = 0;
    return {
      inputCost: inputCost * batchMultiplier,
      cachedTokens: cachedTokens,
      freshTokens: freshTokens,
      outputCost: outputCost
    };
  }

  function pack(tokens, cacheable, rates, share, batch, outTokens) {
    var c = costOfTokens(tokens, cacheable, rates, share, batch);
    c.outputCost = outTokens / M * rates.output * batch;
    c.total = c.inputCost + c.outputCost;
    return c;
  }

  /* Full evaluation of a workload against one model. */
  function evaluate(model, w, opts) {
    opts = opts || {};
    var rates = ratesFor(model, opts);
    var t = unitTokens(w);
    var used = pickRates(rates, t.peakInput);
    var batchOn = w.batch === true && model.batch != null;
    var batchMul = batchOn ? model.batch : 1;

    var cost = pack(t.input, t.cacheable, used, w.cachedShare, batchMul, t.output);

    var naive = null;
    if (w.mode === 'agent') {
      var naiveRates = pickRates(rates, t.naivePeakInput);
      var n = pack(t.naiveInput, t.naiveCacheable, naiveRates, w.cachedShare, batchMul, t.output);
      naive = n.total;
    }

    var units = Math.max(1, num(w.units, 1));
    var margin = 1 + Math.max(0, num(w.margin, 0)) / 100;
    var monthly = cost.total * units * margin;

    return {
      modelId: model.id,
      unitCost: cost.total,
      unitCostWithMargin: cost.total * margin,
      inputCost: cost.inputCost,
      outputCost: cost.outputCost,
      cachedTokens: cost.cachedTokens,
      monthly: monthly,
      annual: monthly * 12,
      per1k: cost.total * 1000 * margin,
      tokens: t,
      rates: used,
      tokenFactor: rates.tokenFactor,
      batchApplied: batchOn,
      tierApplied: used.tierApplied,
      naiveUnitCost: naive,
      compoundingFactor: naive && naive > 0 ? cost.total / naive : 1
    };
  }

  function evaluateAll(models, w, opts) {
    return models.map(function (m) { return evaluate(m, w, opts); })
      .sort(function (a, b) { return a.monthly - b.monthly; });
  }

  function affordableUnits(model, w, budget, opts) {
    var r = evaluate(model, w, opts);
    return r.unitCostWithMargin > 0 ? num(budget, 0) / r.unitCostWithMargin : Infinity;
  }

  var api = {
    ratesFor: ratesFor,
    unitTokens: unitTokens,
    evaluate: evaluate,
    evaluateAll: evaluateAll,
    affordableUnits: affordableUnits
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.Calc = api;
})(typeof window !== 'undefined' ? window : this);
