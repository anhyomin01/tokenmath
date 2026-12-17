/* TokenMath UI — vanilla JS, no dependencies, no network calls. */
(function () {
  'use strict';

  var DATA = window.MODELS_DATA;
  var Calc = window.Calc;
  if (!DATA || !Calc) return;

  var MODELS = DATA.models;
  var BY_ID = {};
  MODELS.forEach(function (m) { BY_ID[m.id] = m; });

  var DEFAULTS = {
    mode: 'chat',
    model: 'claude-sonnet-5-5',
    units: 30000,
    inputTokens: 1200,
    outputTokens: 350,
    cachedShare: 40,
    margin: 15,
    tokenizer: true,
    steps: 20,
    baseTokens: 4000,
    stepTokens: 2500,
    stepOutput: 400,
    budget: 500
  };

  var PRESETS = {
    chatbot: { mode: 'chat', units: 30000, inputTokens: 1200, outputTokens: 350, cachedShare: 40, margin: 15 },
    rag: { mode: 'chat', units: 10000, inputTokens: 12000, outputTokens: 500, cachedShare: 70, margin: 15 },
    agent: { mode: 'agent', units: 400, steps: 20, baseTokens: 4000, stepTokens: 2500, stepOutput: 400, cachedShare: 50, margin: 15 },
    batch: { mode: 'batch', units: 200000, inputTokens: 900, outputTokens: 60, cachedShare: 0, margin: 10 }
  };

  var state = merge(DEFAULTS, decodeState());
  var el = {};
  var $ = function (id) { return document.getElementById(id); };

  function merge(base, over) {
    var out = {};
    Object.keys(base).forEach(function (k) { out[k] = base[k]; });
    if (over && typeof over === 'object') {
      Object.keys(over).forEach(function (k) {
        if (k in base && over[k] != null) out[k] = over[k];
      });
    }
    return out;
  }

  function encodeState(s) {
    try {
      var payload = {};
      Object.keys(DEFAULTS).forEach(function (k) { payload[k] = s[k]; });
      var json = JSON.stringify(payload);
      return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    } catch (e) { return ''; }
  }

  function decodeState() {
    try {
      var q = new URLSearchParams(location.search);
      var raw = q.get('w');
      if (!raw && location.hash.indexOf('w=') > -1) raw = location.hash.split('w=')[1];
      if (!raw) return null;
      raw = raw.replace(/-/g, '+').replace(/_/g, '/');
      var json = decodeURIComponent(escape(atob(raw)));
      return JSON.parse(json);
    } catch (e) { return null; }
  }

  /* ---------- formatting ---------- */
  var nf = new Intl.NumberFormat('en-US');
  var nfCompact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

  function money(v) {
    if (!isFinite(v)) return '—';
    if (v === 0) return '$0';
    var abs = Math.abs(v), d;
    if (abs >= 1000) d = 0;
    else if (abs >= 1) d = 2;
    else if (abs >= 0.01) d = 4;
    else d = 6;
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: d === 0 ? 0 : 2, maximumFractionDigits: d });
  }

  function pct(v) { return Math.round(v) + '%'; }

  /* ---------- model select ---------- */
  function buildModelSelect() {
    var sel = el.model;
    var groups = {};
    var order = [];
    MODELS.forEach(function (m) {
      if (!groups[m.provider]) { groups[m.provider] = []; order.push(m.provider); }
      groups[m.provider].push(m);
    });
    sel.innerHTML = '';
    order.forEach(function (p) {
      var og = document.createElement('optgroup');
      og.label = p;
      groups[p].forEach(function (m) {
        var o = document.createElement('option');
        o.value = m.id;
        o.textContent = m.name + '  ·  $' + trim(m.input) + ' in / $' + trim(m.output) + ' out per 1M';
        og.appendChild(o);
      });
      sel.appendChild(og);
    });
    sel.value = state.model;
  }

  /* Rates read consistently everywhere: at least two decimals, up to four. */
  function trim(n) {
    var s = Number(n).toFixed(4).replace(/0+$/, '');
    if (s.endsWith('.')) s += '00';
    else if (s.indexOf('.') === -1) s += '.00';
    else if (s.split('.')[1].length === 1) s += '0';
    return s;
  }

  /* ---------- read / write form ---------- */
  function readForm() {
    state.model = el.model.value;
    state.units = numOr(el.units.value, 1);
    state.inputTokens = numOr(el.inputTokens.value, 0);
    state.outputTokens = numOr(el.outputTokens.value, 0);
    state.steps = numOr(el.steps.value, 1);
    state.baseTokens = numOr(el.baseTokens.value, 0);
    state.stepTokens = numOr(el.stepTokens.value, 0);
    state.stepOutput = numOr(el.stepOutput.value, 0);
    state.cachedShare = numOr(el.cachedShare.value, 0);
    state.margin = numOr(el.margin.value, 0);
    state.budget = numOr(el.budget.value, 0);
    state.tokenizer = el.tokenizer.checked;
    var modeEl = document.querySelector('input[name="mode"]:checked');
    state.mode = modeEl ? modeEl.value : 'chat';
  }

  function writeForm() {
    el.model.value = state.model;
    el.units.value = state.units;
    el.inputTokens.value = state.inputTokens;
    el.outputTokens.value = state.outputTokens;
    el.steps.value = state.steps;
    el.baseTokens.value = state.baseTokens;
    el.stepTokens.value = state.stepTokens;
    el.stepOutput.value = state.stepOutput;
    el.cachedShare.value = state.cachedShare;
    el.margin.value = state.margin;
    // keep the range labels in step when the values were set from a preset or a share link
    $('cachedShareOut').textContent = pct(state.cachedShare);
    $('marginOut').textContent = pct(state.margin);
    el.budget.value = state.budget;
    el.tokenizer.checked = state.tokenizer;
    document.querySelectorAll('input[name="mode"]').forEach(function (r) { r.checked = r.value === state.mode; });
    syncMode();
  }

  function numOr(v, fallback) {
    var n = parseFloat(v);
    return isFinite(n) ? n : fallback;
  }

  function syncMode() {
    var isAgent = state.mode === 'agent';
    $('agentFields').classList.toggle('hidden', !isAgent);
    $('chatFields').classList.toggle('hidden', isAgent);
    el.unitsLabel.textContent = isAgent ? 'Agent tasks per month' : 'Requests per month';
    el.statUnitKey.textContent = isAgent ? 'Per task' : 'Per request';
    $('thUnit').textContent = isAgent ? 'Per task' : 'Per request';
    $('stat1kKey').textContent = isAgent ? 'Per 1,000 tasks' : 'Per 1,000';
    $('cacheHint').textContent = isAgent ? 'stable prompt prefix' : 'stable prefix hits cache';
  }

  function workload() {
    return {
      mode: state.mode === 'agent' ? 'agent' : 'chat',
      batch: state.mode === 'batch',
      units: state.units,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      steps: state.steps,
      baseTokens: state.baseTokens,
      stepTokens: state.stepTokens,
      stepOutput: state.stepOutput,
      cachedShare: state.cachedShare,
      margin: state.margin
    };
  }

  /* ---------- render ---------- */
  function render() {
    readForm();
    syncMode();

    var model = BY_ID[state.model] || MODELS[0];
    var w = workload();
    var opts = { tokenizer: state.tokenizer };
    var r = Calc.evaluate(model, w, opts);
    var unitWord = state.mode === 'agent' ? 'task' : 'request';

    el.outMonthly.innerHTML = money(r.monthly) + '<small>/mo</small>';
    el.modelBadge.textContent = model.name;
    el.outSub.innerHTML = compact(state.units) + ' ' + (state.mode === 'agent' ? 'tasks' : 'requests') +
      '/mo · ' + (state.mode === 'agent'
        ? compact(r.tokens.steps) + ' steps × ' + compact(r.tokens.input / r.tokens.steps) + ' in'
        : compact(state.inputTokens) + ' in + ' + compact(state.outputTokens) + ' out') +
      (r.batchApplied ? ' · batch' : '');

    var total = r.inputCost + r.outputCost;
    var inShare = total > 0 ? (r.inputCost / total) * 100 : 50;
    $('splitIn').style.width = inShare.toFixed(1) + '%';
    $('splitOut').style.width = (100 - inShare).toFixed(1) + '%';
    $('legendIn').textContent = money(r.inputCost * state.units * (1 + state.margin / 100));
    $('legendOut').textContent = money(r.outputCost * state.units * (1 + state.margin / 100));
    $('legendCached').textContent = model.cacheRead == null || state.cachedShare === 0
      ? ''
      : pct(state.cachedShare) + (state.mode === 'agent' ? ' of base prompt cached' : ' of input cached');

    el.statUnit.textContent = money(r.unitCostWithMargin);
    el.stat1k.textContent = money(r.per1k);
    el.statAnnual.textContent = money(r.annual);
    el.statTokens.innerHTML = nfCompact.format((r.tokens.input + r.tokens.output) * state.units) + '<small>/mo</small>';

    el.stickyMoney.textContent = money(r.monthly) + ' /mo';
    el.stickyModel.textContent = model.name + ' · ' + compact(state.units) + (state.mode === 'agent' ? ' tasks' : ' req') + '/mo';
    renderNotices(model, r);
    renderBudget(model, w, opts);
    renderTable(model, w, opts);
  }

  function compact(n) { return nfCompact.format(n); }

  function renderNotices(model, r) {
    var box = el.notices;
    box.innerHTML = '';
    var items = [];

    if (r.tierApplied) {
      var over = model.tier ? model.tier.over : 0;
      items.push(['warn', '<b>Long-context rates applied.</b> A single request in this workload sends ' +
        compact(r.tokens.peakInput) + ' input tokens, above the ' + compact(over) +
        ' threshold, so the tiered rate reprices the whole request.']);
    }

    if (r.modelId === 'gemini-3-8-flash') {
      var after = Calc.evaluate(Object.assign({}, model, {
        input: model.change.input, output: model.change.output, cacheRead: model.change.cacheRead
      }), workload(), { tokenizer: state.tokenizer });
      items.push(['warn', '<b>This price ends Dec 31, 2026.</b> From Jan 1, 2027 the same workload is ' +
        money(after.monthly) + '/mo (' + (after.monthly / r.monthly).toFixed(1) + '× today).']);
    }

    if (state.mode === 'agent') {
      var naiveMonthly = r.naiveUnitCost * state.units * (1 + state.margin / 100);
      items.push(['info', '<b>Context compounding ×' + r.compoundingFactor.toFixed(1) + '.</b> ' +
        'Counting each step once would estimate ' + money(naiveMonthly) + '/mo; re-sending the growing context costs ' +
        money(r.monthly) + '/mo.']);
    }

    if (state.mode === 'batch' && model.batch == null) {
      items.push(['warn', '<b>No published batch rate for ' + model.provider + '.</b> Standard rates are used, so this row is not a 50% estimate.']);
    }
    if (state.mode === 'batch' && model.batch != null) {
      items.push(['info', '<b>Batch discount applied.</b> ' + Math.round((1 - model.batch) * 100) + '% off for asynchronous results.']);
    }

    if (state.cachedShare > 0 && model.cacheRead == null) {
      items.push(['warn', '<b>No cached-input rate published for ' + model.name + '.</b> The cached share is ignored here; caching may still help on the provider side.']);
    }

    if (state.tokenizer && model.tokenFactor > 1) {
      items.push(['info', '<b>Tokenizer adjusted.</b> ' + model.name + '\'s tokenizer emits about ' +
        Math.round((model.tokenFactor - 1) * 100) + '% more tokens for the same text, so rates are applied to ' +
        model.tokenFactor.toFixed(2) + '× the tokens you entered.']);
    }

    items.slice(0, 3).forEach(function (it) {
      var d = document.createElement('div');
      d.className = 'notice ' + it[0];
      d.innerHTML = '<span class="ico" aria-hidden="true">' + (it[0] === 'warn' ? '⚠' : 'ⓘ') + '</span><span>' + it[1] + '</span>';
      box.appendChild(d);
    });
  }

  function renderBudget(model, w, opts) {
    var r = Calc.evaluate(model, w, opts);
    var units = r.unitCostWithMargin > 0 ? state.budget / r.unitCostWithMargin : 0;
    var perDay = units / 30.4;
    var word = state.mode === 'agent' ? 'agent tasks' : 'requests';
    el.budgetOut.innerHTML = money(state.budget) + ' buys about <b>' + compact(Math.floor(units)) + '</b> ' + word +
      ' on ' + model.name + ' <span style="color:var(--faint)">(≈ ' + compact(Math.floor(perDay)) + '/day)</span>';
  }

  function renderTable(selected, w, opts) {
    var rows = Calc.evaluateAll(MODELS, w, opts);
    var max = rows[rows.length - 1].monthly || 1;
    var tbody = el.compareTable.querySelector('tbody');
    tbody.innerHTML = '';
    var frag = document.createDocumentFragment();

    rows.forEach(function (r) {
      var m = BY_ID[r.modelId];
      var tr = document.createElement('tr');
      tr.dataset.model = m.id;
      if (m.id === selected.id) tr.className = 'selected';
      tr.tabIndex = 0;
      tr.setAttribute('role', 'button');
      tr.setAttribute('aria-label', 'Load ' + m.name + ' into the calculator');
      var tokTag = (state.tokenizer && m.tokenFactor > 1) ? '<span class="prov" title="Tokenizer factor applied">tok ×' + m.tokenFactor + '</span>' : '';
      tr.innerHTML =
        '<td><div class="m-name"><span class="prov">' + m.provider + '</span><span class="nm">' + m.name + '</span>' + tokTag + '</div></td>' +
        '<td>$' + trim(r.rates.input) + '</td>' +
        '<td>$' + trim(r.rates.output) + '</td>' +
        '<td>' + (r.rates.cacheRead == null ? '—' : '$' + trim(r.rates.cacheRead)) + '</td>' +
        '<td>' + money(r.unitCostWithMargin) + '</td>' +
        '<td class="money">' + money(r.monthly) + '</td>' +
        '<td class="bar-cell"><div class="bar"><i style="width:' + Math.max(2, (r.monthly / max) * 100).toFixed(1) + '%"></i></div></td>';
      frag.appendChild(tr);
    });
    tbody.appendChild(frag);
  }

  /* ---------- share / copy ---------- */
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.toast.classList.remove('show'); }, 2200);
  }

  function shareUrl() {
    var url = location.origin + location.pathname + '?w=' + encodeState(state);
    return url;
  }

  function copyText(text, okMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(okMsg); }, fallback);
    } else fallback();

    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast(okMsg); } catch (e) { toast('Copy failed — select the link manually'); }
      document.body.removeChild(ta);
    }
  }

  function markdown() {
    var w = workload();
    var opts = { tokenizer: state.tokenizer };
    var rows = Calc.evaluateAll(MODELS, w, opts);
    var model = BY_ID[state.model] || MODELS[0];
    var top = rows.slice(0, 5);
    var lines = [];
    lines.push('**LLM cost estimate** — ' + (state.mode === 'agent' ? 'agent' : state.mode) + ' workload, ' +
      compact(state.units) + (state.mode === 'agent' ? ' tasks' : ' requests') + '/mo' +
      (state.mode === 'agent'
        ? ', ' + state.steps + ' steps × (' + compact(state.baseTokens) + ' base + ' + compact(state.stepTokens) + ' new) in, ' + compact(state.stepOutput) + ' out'
        : ', ' + compact(state.inputTokens) + ' in / ' + compact(state.outputTokens) + ' out per request') +
      ', ' + state.cachedShare + '% cached' + (state.margin ? ', +' + state.margin + '% buffer' : ''));
    lines.push('');
    lines.push('| Model | Per month | Per ' + (state.mode === 'agent' ? 'task' : 'request') + ' |');
    lines.push('| --- | --- | --- |');
    top.forEach(function (r) {
      var m = BY_ID[r.modelId];
      lines.push('| ' + m.name + ' | ' + money(r.monthly) + ' | ' + money(r.unitCostWithMargin) + ' |');
    });
    lines.push('');
    lines.push('Selected: ' + model.name + ' → ' + money(Calc.evaluate(model, w, opts).monthly) + '/mo. Estimates from ' + shareUrl());
    return lines.join('\n');
  }

  /* ---------- events ---------- */
  function applyPreset(name) {
    var p = PRESETS[name];
    if (!p) return;
    state = merge(state, p);
    writeForm();
    render();
    document.querySelectorAll('#presets .chip').forEach(function (c) {
      c.setAttribute('aria-pressed', String(c.dataset.preset === name));
    });
  }

  function bind() {
    ['units', 'inputTokens', 'outputTokens', 'steps', 'baseTokens', 'stepTokens', 'stepOutput', 'budget'].forEach(function (id) {
      el[id].addEventListener('input', render);
    });
    el.model.addEventListener('change', render);
    el.tokenizer.addEventListener('change', render);
    el.cachedShare.addEventListener('input', function () {
      $('cachedShareOut').textContent = pct(state.cachedShare = numOr(el.cachedShare.value, 0));
      render();
    });
    el.margin.addEventListener('input', function () {
      $('marginOut').textContent = pct(state.margin = numOr(el.margin.value, 0));
      render();
    });
    function clearPresets() {
      document.querySelectorAll('#presets .chip').forEach(function (c) { c.setAttribute('aria-pressed', 'false'); });
    }
    ['units', 'inputTokens', 'outputTokens', 'steps', 'baseTokens', 'stepTokens', 'stepOutput'].forEach(function (id) {
      el[id].addEventListener('input', clearPresets);
    });
    el.model.addEventListener('change', clearPresets);
    document.querySelectorAll('input[name="mode"]').forEach(function (radio) {
      radio.addEventListener('change', function () { render(); });
    });
    document.querySelectorAll('#presets .chip').forEach(function (chip) {
      chip.addEventListener('click', function () { applyPreset(chip.dataset.preset); });
    });

    var tbody = el.compareTable.querySelector('tbody');
    function loadRow(tr) {
      if (!tr || !tr.dataset.model) return;
      state.model = tr.dataset.model;
      el.model.value = state.model;
      render();
      el.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    tbody.addEventListener('click', function (e) { loadRow(e.target.closest('tr')); });
    tbody.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); loadRow(e.target.closest('tr')); }
    });

    $('copyLink').addEventListener('click', function () { copyText(shareUrl(), 'Share link copied'); });
    $('copyMd').addEventListener('click', function () { copyText(markdown(), 'Markdown copied'); });
    $('resetBtn').addEventListener('click', function () {
      state = merge(DEFAULTS, null);
      writeForm();
      render();
      document.querySelectorAll('#presets .chip').forEach(function (c) { c.setAttribute('aria-pressed', 'false'); });
      history.replaceState(null, '', location.pathname);
      toast('Reset');
    });

    // keyboard: ignore wheel changes on number inputs
    document.querySelectorAll('input[type="number"]').forEach(function (i) {
      i.addEventListener('wheel', function (e) { if (document.activeElement === i) e.preventDefault(); }, { passive: false });
    });
  }

  function init() {
    ['model', 'units', 'inputTokens', 'outputTokens', 'cachedShare', 'cachedShareOut', 'margin', 'marginOut',
      'tokenizer', 'steps', 'baseTokens', 'stepTokens', 'stepOutput', 'budget', 'budgetOut', 'outMonthly', 'outSub',
      'modelBadge', 'statUnit', 'stat1k', 'statAnnual', 'statTokens', 'notices', 'toast', 'compareTable',
      'unitsLabel', 'statUnitKey', 'stat1kKey', 'legendIn', 'legendOut', 'legendCached', 'results', 'stickyMoney', 'stickyModel'].forEach(function (id) { el[id] = $(id); });

    buildModelSelect();
    writeForm();
    bind();
    render();

    if (DATA.verified) $('footDate').textContent = DATA.verified;
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
