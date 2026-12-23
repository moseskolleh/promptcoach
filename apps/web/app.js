/* ==========================================================================
   EcoPrompt Coach — app.js
   Single-page app wiring the shared EcoPromptCore engine (vendor/) to the UI.
   Wrapped in an IIFE so top-level identifiers never collide with core.bundle.js.
   ========================================================================== */

'use strict';

(() => {
  /* ============================ 1. Helpers ============================ */

  const $ = (id) => document.getElementById(id);

  /** createElement shorthand — text is always set via textContent (XSS-safe). */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  /**
   * Make parent's children exactly `nodes`, in order, moving only what is out
   * of place: a node that stays keeps its focus (PLAN.md Steps 14 and 44).
   */
  function syncChildren(parent, nodes) {
    const want = new Set(nodes);
    for (const child of [...parent.children]) {
      if (!want.has(child)) parent.removeChild(child);
    }
    nodes.forEach((node, i) => {
      if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] || null);
    });
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function debounce(fn, ms) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  const {
    formatWh,
    formatMl,
    formatG,
    describeImpact,
    savingClaim,
    savingPhrase
  } = window.EcoPromptCore;

  /**
   * Go to a section the way a link to it goes: the page's CSS smooth scroll,
   * which reduced motion turns off, and the focus start point moves there.
   */
  function followFragment(id) {
    const link = el('a');
    link.href = `#${id}`;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  /** Visual fill for range inputs (webkit gradient track). */
  function paintSlider(input) {
    const min = Number(input.min) || 0;
    const max = Number(input.max) || 100;
    const pct = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--fill', `${pct}%`);
  }

  const TOKEN_SCALES = {
    // 10–10,000 spreads the presets (80, 300, 1,200) to 30%, 49% and 69% of
    // the track and still reaches a 5,000-word essay.
    'output-slider': [10, 10000],
    'compare-input-slider': [10, 100000],
    'compare-output-slider': [5, 20000]
  };

  function sliderToTokens(id, position) {
    const [lo, hi] = TOKEN_SCALES[id];
    const tokens = Math.round(lo * Math.pow(hi / lo, Number(position) / 1000));
    $(id).setAttribute('aria-valuetext', `${tokens} tokens`);
    return tokens;
  }

  /** The answer-length readout and the preset that matches it, if any. */
  function showOutputTokens(tokens) {
    $('output-slider-value').textContent = EcoPromptCore.formatCount(tokens);
    $('output-ticks').querySelectorAll('button[data-tokens]').forEach((b) => {
      b.setAttribute('aria-pressed', String(Number(b.dataset.tokens) === tokens));
    });
  }

  /** Each preset sits where its value is on the slider's log scale. */
  function placeOutputTicks() {
    const [lo, hi] = TOKEN_SCALES['output-slider'];
    $('output-ticks').querySelectorAll('button[data-tokens]').forEach((b) => {
      const pct = (100 * Math.log(Number(b.dataset.tokens) / lo)) / Math.log(hi / lo);
      b.style.left = `${pct}%`;
    });
  }

  function setTokenSlider(id, tokens) {
    const [lo, hi] = TOKEN_SCALES[id];
    const slider = $(id);
    slider.value = Math.round((1000 * Math.log(clamp(tokens, lo, hi) / lo)) / Math.log(hi / lo));
    slider.setAttribute('aria-valuetext', `${tokens} tokens`);
    paintSlider(slider);
  }

  function paintGrade(node, desc, textNode = node) {
    textNode.textContent = desc.gradeText;
    node.dataset.grade = desc.gradeLow;
    node.dataset.gradeHigh = desc.gradeHigh || desc.gradeLow;
    node.classList.toggle('is-span', desc.gradeText.length > 1);
    if (desc.gradeHigh && desc.gradeHigh !== desc.gradeLow) {
      node.dataset.span = 'true';
    } else {
      delete node.dataset.span;
    }
    node.setAttribute('aria-label', desc.gradeLabel);
  }

  function estimateChips(desc) {
    const chips = [];
    if (!desc.estimated) return chips;
    const method = el('span', 'info-chip', desc.methodChip);
    method.dataset.kind = 'estimated';
    chips.push(method);
    const note = el('span', 'info-chip', desc.note);
    note.dataset.kind = 'likely-high';
    note.title = desc.noteReason;
    chips.push(note);
    return chips;
  }

  /** A sentence's first letter in capitals: "most likely…" leads a line. */
  function capitalize(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  /* ============================ 2. State ============================ */

  const state = {
    engine: null,
    conv: null,
    modelsRaw: null,

    modelId: EcoPromptCore.DEFAULT_MODEL_ID,
    regionKey: 'default',
    // null = price each model at its own default effort (the rule every
    // view uses); a level key once the user picks one.
    reasoningEffort: null,
    outputTokens: 300,
    outputTouched: false,
    analysis: null,
    impact: null,

    compareIds: [],
    compareTouched: false,
    compareInput: 100,
    compareOutput: 300,
    compareTaskMultiplier: 1,

    librarySearch: '',
    librarySort: 'date-desc',

    explorerSearch: '',
    explorerProvider: '',
    explorerKind: '',
    explorerSource: '',
    explorerSort: 'short-asc',

    teamFiles: [],

    // The offline solver's answer to the current prompt, when it has one.
    instant: null,
    coachInView: true,
    demoTimer: null
  };

  const EXAMPLE_PROMPTS = [
    {
      label: 'Over-polite email',
      text: 'Hi! I was wondering if you could please help me write a short email to my landlord about a broken heater? Thank you so much in advance for your help!'
    },
    {
      label: 'Budgeted summary',
      text: 'Summarize the key findings of the attached report. Answer in 100 words or less, bullet points only.'
    },
    {
      label: 'Weather question',
      text: "What's the weather forecast for Amsterdam tomorrow?"
    },
    {
      label: 'Instant 0 Wh math',
      text: 'How many km is 26.2 miles?'
    },
    {
      label: 'Deep research',
      text: 'Do deep research across multiple sources on the environmental impact of data centers and compile a report.'
    }
  ];

  /* ============================ 3. Data loading ============================ */

  async function loadData() {
    if (!EcoPromptCore.createBundledEngine) throw new Error('vendor/core.bundle.js did not load');
    const { engine, converters } = EcoPromptCore.createBundledEngine();
    state.modelsRaw = EcoPromptCore.data.models;
    referenceImpactCache.clear();
    state.engine = engine;
    state.conv = converters;
  }

  function providerAnchor(modelId) {
    const m = state.engine.getModel(modelId);
    return m ? m.anchor : null;
  }

  const referenceImpactCache = new Map();

  function referenceImpact(modelId, inputTokens, outputTokens) {
    const key = `${modelId}|${inputTokens}|${outputTokens}`;
    if (!referenceImpactCache.has(key)) {
      referenceImpactCache.set(key, state.engine.estimateImpact({ modelId, inputTokens, outputTokens }));
    }
    return referenceImpactCache.get(key);
  }

  function shortQueryImpact(modelId) {
    const q = EcoPromptCore.QUICK_QUERY;
    return referenceImpact(modelId, q.inTokens, q.outTokens);
  }

  /* ============================ 4. Hero live demo ============================ */

  function modelsByShortQuery(filter) {
    return state.engine.listModels()
      .filter(filter)
      .sort((a, b) => shortQueryImpact(a.id).energy.wh - shortQueryImpact(b.id).energy.wh);
  }

  function firstThinker(models) {
    return models.find((m) => m.thinking === 'always') || models.find((m) => m.isReasoning) || null;
  }

  function defaultCompareIds() {
    const models = state.engine.listModels();
    const small = modelsByShortQuery((m) => m.sizeClass === 'Small')[0];
    const large = models.find((m) => m.sizeClass === 'Large' && m.thinking !== 'always');
    const ids = [...new Set([small, large, firstThinker(models)].filter(Boolean).map((m) => m.id))];
    for (const m of models) {
      if (ids.length >= 3) break;
      if (!ids.includes(m.id)) ids.push(m.id);
    }
    return ids;
  }

  // ---------------------------------------------------------------------------
  // What the provider measured (core measured.js): the provider's own fleet
  // figures beside the estimate, on one log scale.
  // ---------------------------------------------------------------------------
  const MEASURED_SCALE = { minLog: -2, maxLog: 2 }; // 0.01 Wh … 100 Wh

  function scalePct(wh) {
    const lg = Math.log10(Math.max(wh, 10 ** MEASURED_SCALE.minLog));
    const pct = ((lg - MEASURED_SCALE.minLog) / (MEASURED_SCALE.maxLog - MEASURED_SCALE.minLog)) * 100;
    return Math.min(100, Math.max(0, pct));
  }

  /** Whose measured factors price this estimate's water and carbon, if a provider's own. */
  function hostMeasuredBy(impact) {
    const record = state.engine.getModel(impact.model.id);
    return record && record.hostKey === 'openai_fleet' ? 'OpenAI' : null;
  }

  function renderMeasured(impact, ctx) {
    const card = $('measured-card');
    const verdict = $('grade-verdict');
    if (!ctx) {
      card.classList.add('hidden');
      verdict.classList.add('hidden');
      return;
    }
    // The verdict under the grade row, linking to the card below it.
    const link = $('grade-verdict-link');
    clearChildren(link);
    link.append(ctx.verdict, el('span', 'grade-verdict-arrow', ' ↓'));
    link.lastChild.setAttribute('aria-hidden', 'true');
    verdict.classList.remove('hidden');
    const m = ctx.measurement;
    card.classList.remove('hidden');
    $('measured-period').textContent = `${m.shortName} · ${m.period}`;
    $('measured-legend-who').textContent = m.shortName;
    $('measured-headline').textContent = ctx.headline;
    $('measured-comparison').textContent = ctx.comparison;
    $('measured-scope').textContent = `Fleet-wide: ${m.scope} ${m.boundary.split('. ').slice(-2).join('. ')}`;
    const src = m.sources.find((s) => s.status === 'fetched') || m.sources[0];
    $('measured-link').href = src.url;

    const band = $('measured-band');
    const lowPct = scalePct(ctx.lowWh);
    const highPct = ctx.highWh === null ? 100 : scalePct(ctx.highWh);
    band.style.left = `${lowPct}%`;
    band.style.width = `${Math.max(1.5, highPct - lowPct)}%`;
    band.classList.toggle('open-ended', ctx.highWh === null);
    $('measured-tick-median').style.left = `${scalePct(m.energyWh.median)}%`;
    const p90 = $('measured-tick-p90');
    if (Number.isFinite(m.energyWh.p90)) {
      p90.style.left = `${scalePct(m.energyWh.p90)}%`;
      p90.classList.remove('hidden');
    } else {
      p90.classList.add('hidden');
    }
    const estText = ctx.highWh === null
      ? `at least ${EcoPromptCore.formatWh(ctx.lowWh)}`
      : EcoPromptCore.formatWhRange(ctx.lowWh, ctx.highWh);
    $('measured-scale').setAttribute('aria-label',
      `This estimate, ${estText}, against ${m.shortName}'s measured median of ${m.energyWh.median} Wh` +
      (Number.isFinite(m.energyWh.p90) ? ` and 90th percentile of ${m.energyWh.p90} Wh` : '') + '.');
  }

  function buildDemoFacts() {
    const engine = state.engine;
    const conv = state.conv;
    const facts = [];
    const short = { inputTokens: EcoPromptCore.QUICK_QUERY.inTokens, outputTokens: EcoPromptCore.QUICK_QUERY.outTokens };
    const tag = (impact) => (impact.estimate ? ', estimated' : '');

    const thinker = firstThinker(engine.listModels());
    const thinking = thinker && engine.estimateImpact({ modelId: thinker.id, ...short });
    if (thinking) {
      const e = conv.forImpact(thinking).energy;
      facts.push({
        badge: 'REASONING',
        text: `One ${thinking.model.name} answer ≈ ${e.primary} (${e.secondary}${tag(thinking)}).`
      });
    }

    const cmp = engine.compareModels({ ...short });
    const claim = cmp.best && cmp.worst && cmp.best !== cmp.worst ? savingClaim(cmp.best, cmp.worst) : null;
    if (claim) {
      facts.push({
        badge: 'SPREAD',
        text: `Same question, different model: ${cmp.best.model.name} ` +
          `${claim.claim === 'probably' ? 'probably uses less energy' : `uses ${savingPhrase(claim)}`} than ${cmp.worst.model.name}.`
      });
    }

    const everyday = modelsByShortQuery((m) => m.sizeClass !== 'Nano')[0];
    const daily = everyday && engine.estimateImpact({ modelId: everyday.id, ...short });
    if (daily) {
      const rel = conv.forImpact(daily, 25);
      facts.push({
        badge: 'DAILY · 25×',
        text: `25 ${daily.model.name} queries a day: ${rel.energy.primary}, and ${rel.water.primary}.`
      });
    }

    return facts;
  }

  function initDemoStrip() {
    const facts = buildDemoFacts();
    if (!facts.length) return;
    const textEl = $('demo-fact-text');
    const emojiEl = $('demo-fact-emoji');
    const dotsEl = $('demo-dots');
    const pauseBtn = $('demo-pause-btn');
    clearChildren(dotsEl);

    let i = 0;
    const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    let paused = reducedMotion;

    const show = (idx) => {
      i = idx;
      const fact = facts[idx];
      emojiEl.textContent = fact.badge;
      textEl.textContent = fact.text;
      Array.from(dotsEl.children).forEach((d, j) => {
        d.classList.toggle('active', j === idx);
        d.setAttribute('aria-pressed', String(j === idx));
      });
      if (!reducedMotion) {
        const wrap = $('demo-fact');
        wrap.classList.remove('fact-swap');
        void wrap.offsetWidth;
        wrap.classList.add('fact-swap');
      }
    };

    const syncTimer = () => {
      clearInterval(state.demoTimer);
      state.demoTimer = null;
      if (!paused) {
        state.demoTimer = setInterval(() => {
          show((i + 1) % facts.length);
        }, 5500);
      }
      pauseBtn.setAttribute('aria-pressed', String(paused));
      pauseBtn.setAttribute('aria-label', paused ? 'Resume example rotation' : 'Pause example rotation');
      pauseBtn.title = paused ? 'Resume rotation' : 'Pause rotation';
      pauseBtn.textContent = paused ? '▶' : '⏸';
    };

    if (!pauseBtn.dataset.bound) {
      pauseBtn.dataset.bound = 'true';
      pauseBtn.addEventListener('click', () => {
        paused = !paused;
        syncTimer();
      });
    }

    facts.forEach((f, idx) => {
      const dot = el('button');
      dot.type = 'button';
      dot.setAttribute('aria-label', `Show fact ${idx + 1}: ${f.badge}`);
      dot.addEventListener('click', () => {
        show(idx);
        syncTimer();
      });
      dotsEl.appendChild(dot);
    });

    show(0);
    syncTimer();
  }

  /* ============================ 5. Coach ============================ */

  function populateModelSelect() {
    const select = $('model-select');
    clearChildren(select);
    const models = state.engine.listModels();

    const groups = new Map();
    for (const m of models) {
      if (!groups.has(m.provider)) groups.set(m.provider, []);
      groups.get(m.provider).push(m);
    }
    // The grade a short query most likely gets, and how high it can go:
    // "Grade D · up to E" says more than "Grade B–E", and fits the select.
    const gradeText = (desc) => {
      if (!desc) return 'Grade ?';
      if (desc.gradeSpan.length < 2 || desc.likelyWh === null) return `Grade ${desc.gradeText}`;
      const likely = state.engine.gradeFor(desc.likelyWh).grade;
      return likely === desc.gradeHigh ? `Grade ${likely}` : `Grade ${likely} · up to ${desc.gradeHigh}`;
    };
    const option = (m) => {
      const impact = shortQueryImpact(m.id);
      const desc = impact ? describeImpact(impact) : null;
      const opt = document.createElement('option');
      opt.value = m.id;
      // Name and grade only: every current model reasons and is estimated,
      // so those words carried nothing and pushed the grade out of view.
      opt.textContent = `${m.name} — ${gradeText(desc)}`;
      return opt;
    };
    for (const [provider, list] of groups) {
      const og = document.createElement('optgroup');
      og.label = provider;
      for (const m of list) og.appendChild(option(m));
      select.appendChild(og);
    }
    if (!state.engine.getModel(state.modelId)) state.modelId = models[0].id;
    const active = state.engine.getModel(state.modelId);
    if (active.status !== 'current') {
      const og = document.createElement('optgroup');
      og.label = 'Older model, from a shared link';
      og.appendChild(option(active));
      select.appendChild(og);
    }
    select.value = state.modelId;
    syncSuccessorBanner();
  }

  function syncSuccessorBanner() {
    const banner = $('successor-banner');
    const model = state.engine.getModel(state.modelId);
    if (!model || model.status === 'current') {
      banner.classList.add('hidden');
      return;
    }
    const successorId = state.engine.currentSuccessor(model.id);
    const successor = successorId && state.engine.getModel(successorId);
    $('successor-text').textContent = successor
      ? `${model.name} is an older model, kept so this shared number reproduces. Its current successor is ${successor.name}.`
      : `${model.name} is an older model, kept so this shared number reproduces. The catalog has no current successor for it.`;
    const btn = $('successor-compare-btn');
    btn.classList.toggle('hidden', !successor);
    if (successor) {
      btn.textContent = `Compare with ${successor.name}`;
      btn.dataset.successorId = successor.id;
    }
    banner.classList.remove('hidden');
  }

  function compareWithSuccessor() {
    const successorId = $('successor-compare-btn').dataset.successorId;
    if (!successorId) return;
    state.compareIds = [state.modelId, successorId];
    renderCompareChips();
    renderCompare();
    $('compare').scrollIntoView({ behavior: 'smooth' });
  }

  function populateRegionSelect() {
    const select = $('region-select');
    clearChildren(select);
    const def = document.createElement('option');
    def.value = 'default';
    def.textContent = 'Provider default grid';
    select.appendChild(def);
    const regions = state.engine.listRegions()
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const r of regions) {
      const opt = document.createElement('option');
      opt.value = r.key;
      opt.textContent = `${r.name} (${EcoPromptCore.formatCif(r.cif)})`;
      select.appendChild(opt);
    }
    select.value = state.regionKey;
  }

  /**
   * The one effort rule: no pick means the model's own default, thinking
   * switch included (left unknown, so the engine prices the catalog's
   * default state); picking a thinking level on a model with a thinking
   * switch means the switch is on, so the low end includes thinking. Used for
   * the coach, Compare and saved prompts alike.
   */
  function effortFlags(e) {
    return { effort: e || undefined, thinkingOn: e ? e !== 'none' : undefined };
  }

  function effortInputs() {
    return effortFlags(state.reasoningEffort);
  }

  // The segment for "no effort picked" on a model whose default state is
  // neither thinking nor not thinking (see effortChoices).
  const AUTO_EFFORT = 'auto';

  /**
   * The effort segments for a model: its provider's choices (core
   * effortOptions), cheapest first, the default marked. A segment always
   * prices what it says, so tapping the default changes nothing. One case
   * needs its own segment: a model that can switch thinking off but whose
   * catalog names no default is priced, until a level is picked, as "may or
   * may not think, up to its standard level" — not the same as picking that
   * level, which switches thinking on. That state is Auto.
   */
  function effortChoices(model) {
    const options = EcoPromptCore.effortOptions(model);
    if (options.length < 2 || model.thinking !== 'optional' || model.defaultEffort) return options;
    const upTo = options.find((o) => o.isDefault);
    return [
      { level: AUTO_EFFORT, label: 'Auto', isDefault: true, upTo: upTo ? upTo.label : null },
      ...options.map((o) => ({ ...o, isDefault: false }))
    ];
  }

  /** The segment the coach's model is priced at: the user's pick, else its default state. */
  function activeEffortLevel() {
    if (state.reasoningEffort) return state.reasoningEffort;
    const def = effortChoices(state.engine.getModel(state.modelId)).find((o) => o.isDefault);
    return def ? def.level : 'standard';
  }

  /** A segment's level as the state stores it: Auto is "none picked". */
  function effortFromSegment(level) {
    return level === AUTO_EFFORT ? null : level;
  }

  function syncReasoningControl() {
    const model = state.engine.getModel(state.modelId);
    const options = effortChoices(model);
    const field = $('reasoning-field');
    field.classList.toggle('hidden', options.length < 2);
    const control = $('reasoning-control');
    const active = activeEffortLevel();
    clearChildren(control);
    for (const o of options) {
      const btn = el('button', '', o.label);
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.dataset.effort = o.level;
      if (o.isDefault) {
        // "Instant · default": the default is said on the segment itself.
        const mark = el('span', 'seg-default', ' · default');
        mark.setAttribute('aria-hidden', 'true');
        btn.appendChild(mark);
        btn.appendChild(el('span', 'visually-hidden', ', default'));
        btn.dataset.default = 'true';
        btn.title = o.level === AUTO_EFFORT
          ? `${model.name} decides whether to think${o.upTo ? `, up to ${o.upTo}` : ''}`
          : `${o.label} is ${model.name}'s default`;
      }
      const checked = o.level === active;
      btn.setAttribute('aria-checked', String(checked));
      btn.tabIndex = checked ? 0 : -1;
      control.appendChild(btn);
    }
    const auto = options.find((o) => o.level === AUTO_EFFORT);
    $('reasoning-default-note').textContent = auto
      ? `Auto: ${model.name} decides whether to think${auto.upTo ? ` (up to ${auto.upTo})` : ''}, so the range starts at no thinking. Pick a level to price only that level.`
      : '';
  }

  function setSegmentWidths(impact) {
    const { fixedWh, inputWh, outputWh } = impact.energy.breakdown;
    const visible = fixedWh + inputWh + outputWh;
    // Hidden thinking: what the engine's central figure adds beyond the
    // visible answer. For a thinking model it is usually most of the energy,
    // and the least certain part of the estimate.
    const thinking = impact.estimate && impact.estimate.rangeOnly ? impact.estimate.thinkingTokens : null;
    const thinkingWh = thinking ? Math.max(0, impact.energy.wh - visible) : 0;
    const total = Math.max(1e-9, visible + thinkingWh);
    const pct = (x) => `${Math.max(0, (x / total) * 100)}%`;
    const label = impact.estimate
      ? (x) => `${Math.round(Math.max(0, (x / total) * 100))}%`
      : formatWh;
    $('bar-fixed').style.width = pct(fixedWh);
    $('bar-input').style.width = pct(inputWh);
    $('bar-output').style.width = pct(outputWh);
    $('bar-thinking').style.width = pct(thinkingWh);
    $('legend-fixed').textContent = label(fixedWh);
    $('legend-input').textContent = label(inputWh);
    $('legend-output').textContent = label(outputWh);
    $('legend-thinking').textContent = thinkingWh > 0 ? `${label(thinkingWh)} (estimated)` : '';
    $('legend-thinking-item').classList.toggle('hidden', !(thinkingWh > 0));
    const n = EcoPromptCore.formatCount;
    const hidden = thinking
      ? `${thinking.lowTokens > 0 ? `${n(thinking.lowTokens)}–` : 'up to '}${n(thinking.highTokens)} hidden tokens`
      : '';
    $('breakdown-note').textContent = !thinking
      ? 'output tokens dominate'
      : thinkingWh > visible
        ? `hidden thinking dominates · ${hidden}`
        : `thinking adds ${hidden}`;
    $('energy-breakdown-bar').setAttribute(
      'aria-label',
      `Energy breakdown: fixed ${label(fixedWh)}, input ${label(inputWh)}, output ${label(outputWh)}` +
      (thinkingWh > 0 ? `, hidden thinking ${label(thinkingWh)} (estimated)` : '')
    );
  }

  /**
   * Replace the prompt through the browser's editing commands where it has
   * them, so Ctrl+Z / Cmd+Z undoes a one-click edit; a plain value write
   * would wipe the textarea's undo history. Focus returns where it was.
   */
  function replacePromptText(newText) {
    const ta = $('prompt-input');
    const prev = document.activeElement;
    ta.focus({ preventScroll: true });
    ta.select();
    let done = false;
    try {
      done = typeof document.execCommand === 'function' && document.execCommand('insertText', false, newText);
    } catch (_e) {
      done = false;
    }
    if (!done || ta.value !== newText) ta.value = newText;
    if (prev && prev !== ta && typeof prev.focus === 'function') prev.focus({ preventScroll: true });
  }

  function applyPromptChange(newText, toastPrefix) {
    const prevText = $('prompt-input').value;
    const before = state.impact;

    replacePromptText(newText);
    state.outputTouched = false;
    updateCoach();

    showToast(toastPrefix + EcoPromptCore.changeNote(before, state.impact), {
      label: 'Undo',
      onClick: () => {
        replacePromptText(prevText);
        state.outputTouched = false;
        updateCoach();
        showToast('Original prompt restored');
      }
    });
  }

  function selectModel(modelId, effort) {
    state.modelId = modelId;
    state.reasoningEffort = effort;
    $('model-select').value = modelId;
    syncReasoningControl();
    syncSuccessorBanner();
    updateCoach();
  }

  /** Switch model from a tip or the right-size banner, with Undo. */
  function switchModelAction(model, toast) {
    const prev = { modelId: state.modelId, effort: state.reasoningEffort };
    const prevName = state.engine.getModel(prev.modelId).name;
    // A model's own default effort, as when it is picked from the list.
    selectModel(model.id, null);
    showToast(toast, {
      label: 'Undo',
      onClick: () => {
        selectModel(prev.modelId, prev.effort);
        showToast(`Back to ${prevName}`);
      }
    });
  }

  function applyEffort(level) {
    state.reasoningEffort = level;
    syncReasoningControl();
    updateCoach();
    syncCompareContextBar();
    renderCompare();
  }

  /** The effort the coach prices, in the provider's word: "Medium", or "the default (Instant)". */
  function effortName(level) {
    const choices = effortChoices(state.engine.getModel(state.modelId));
    const picked = level && choices.find((o) => o.level === level);
    if (picked) return picked.label;
    const def = choices.find((o) => o.isDefault);
    return def ? `the default (${def.label})` : 'the default';
  }

  /** Pick a reasoning effort from a tip or the right-size banner, everywhere it is priced, with Undo. */
  function setEffortAction(level, toast) {
    if (!level) return;
    const before = state.impact;
    const prev = state.reasoningEffort;
    applyEffort(level);
    showToast(toast + EcoPromptCore.changeNote(before, state.impact), {
      label: 'Undo',
      onClick: () => {
        applyEffort(prev);
        showToast(`Effort back to ${effortName(prev)}`);
      }
    });
  }

  // The coach's tips (core coachTips): each with its action, the saving it
  // would make on this prompt, and a priority from that saving, largest
  // first. Cached per prompt and inputs: the model tip compares every model.
  let lastTips = { key: null, rows: [] };

  function rankedTips(analysis) {
    const text = $('prompt-input').value;
    const inputs = { ...coachInputs(analysis), outputPinned: state.outputTouched };
    const key = JSON.stringify([text, inputs]);
    if (key !== lastTips.key) {
      lastTips = { key, rows: EcoPromptCore.coachTips(analysis, { engine: state.engine, ...inputs }, text) };
    }
    return lastTips.rows;
  }

  function tipButton(action) {
    if (!action) return null;
    return {
      label: action.label,
      onClick: action.kind === 'model'
        ? () => switchModelAction(action.model, action.toast)
        : action.kind === 'effort'
          ? () => setEffortAction(action.targetEffort, action.toast)
          : () => applyPromptChange(action.apply($('prompt-input').value), action.toast)
    };
  }

  const tipNodes = new Map();

  function tipNode() {
    const node = {
      item: el('div', 'tip'),
      body: el('div', 'tip-body'),
      head: el('p', 'tip-title'),
      title: el('span'),
      priority: el('span', 'tip-priority'),
      desc: el('p', 'tip-desc'),
      impact: el('p', 'tip-impact'),
      btn: el('button', 'btn btn-secondary tip-action'),
      onClick: null
    };
    node.btn.type = 'button';
    node.btn.addEventListener('click', () => node.onClick && node.onClick());
    node.head.append(node.title, node.priority);
    node.item.appendChild(node.body);
    return node;
  }

  // Tips that save under 1% (core marks them minor) fold into one line.
  const tidy = { node: null, buttons: new Map() };

  function tidyNode(rows) {
    if (!tidy.node) {
      tidy.node = tipNode();
      tidy.node.item.classList.add('tip-tidy');
      tidy.node.item.dataset.kind = 'tidy';
      tidy.node.item.dataset.priority = 'low';
      tidy.node.title.textContent = 'Tidy-ups';
      tidy.node.priority.textContent = 'under 1% each';
      tidy.node.actions = el('div', 'tip-tidy-actions');
    }
    const node = tidy.node;
    setText(node.desc, `Tidier, not greener: ${rows.map((r) => r.tip.title).join(' · ')}.`);
    const buttons = [];
    for (const row of rows) {
      const action = tipButton(row.action);
      if (!action) continue;
      if (!tidy.buttons.has(row.tip.kind)) {
        const btn = el('button', 'btn btn-ghost btn-sm tip-action');
        btn.type = 'button';
        btn.addEventListener('click', () => btn.onAction && btn.onAction());
        tidy.buttons.set(row.tip.kind, btn);
      }
      const btn = tidy.buttons.get(row.tip.kind);
      setText(btn, action.label);
      btn.onAction = action.onClick;
      buttons.push(btn);
    }
    syncChildren(node.actions, buttons);
    syncChildren(node.body, [node.head, node.desc, ...(buttons.length ? [node.actions] : [])]);
    return node.item;
  }

  function renderTips(analysis) {
    const seen = {};
    const rows = rankedTips(analysis);
    const minor = rows.filter((row) => row.minor);
    const items = rows.filter((row) => !row.minor).map((row) => {
      const tip = row.tip;
      seen[tip.kind] = (seen[tip.kind] || 0) + 1;
      const key = `${tip.kind}#${seen[tip.kind]}`;
      if (!tipNodes.has(key)) tipNodes.set(key, tipNode());
      const node = tipNodes.get(key);
      node.item.dataset.priority = row.priority;
      node.item.dataset.kind = tip.kind;
      setText(node.title, tip.title);
      setText(node.priority, row.priority);
      setText(node.desc, tip.description);
      setText(node.impact, row.impact ? `→ ${row.impact}` : '');
      const action = tipButton(row.action);
      if (action) setText(node.btn, action.label);
      node.onClick = action ? action.onClick : null;
      syncChildren(node.body, [node.head, node.desc, ...(row.impact ? [node.impact] : []), ...(action ? [node.btn] : [])]);
      return node.item;
    });
    if (minor.length) items.push(tidyNode(minor));
    syncChildren($('tips-list'), items);
  }

  /**
   * The right-size banner (core rightSizeSuggestion), kept in agreement
   * with the tips: it shows only advice the tips don't already give, and
   * none for a query that needs no model at all (answered on this device,
   * or a tip pointing to a calculator, a maps or weather app, or the clock).
   */
  let rightSizeAction = null;

  function renderRightSize(analysis, rows, answeredHere) {
    const rsEl = $('web-rightsize');
    const noModel = answeredHere || rows.some((r) => r.tip.kind === 'special_query');
    const rs = !noModel && EcoPromptCore.rightSizeSuggestion
      ? EcoPromptCore.rightSizeSuggestion({
          engine: state.engine,
          ...coachInputs(analysis),
          taskTypeRaw: analysis.taskTypeRaw
        })
      : null;
    const shown = rs && (rs.kind === 'effort' || rs.kind === 'model') && !rows.some((r) => r.tip.kind === rs.kind);
    rsEl.classList.toggle('hidden', !shown);
    if (!shown) {
      $('web-rightsize-text').textContent = '';
      rightSizeAction = null;
      return;
    }
    $('web-rightsize-text').textContent = `💡 ${rs.headline}`;
    const btn = $('web-rightsize-btn');
    if (rs.kind === 'effort') {
      btn.textContent = rs.actionLabel || `Use ${rs.targetLabel}`;
      rightSizeAction = () => setEffortAction(rs.targetEffort, `Effort set to ${rs.targetLabel}`);
    } else {
      btn.textContent = `Switch to ${rs.model.name}`;
      rightSizeAction = () => switchModelAction(rs.model, `🔁 Switched to ${rs.model.name} — ${savingPhrase(rs.claim)} on this prompt`);
    }
  }

  /**
   * The engine's simulated runs for the query an impact prices, asked the
   * way core's explainImpact asks (the drawer), so both read one cached run.
   */
  function coachDistribution(impact) {
    if (typeof state.engine.estimateDistribution !== 'function' || !impact.tokens) return null;
    const f = impact.factors;
    return state.engine.estimateDistribution({
      modelId: impact.model.id,
      inputTokens: impact.tokens.input,
      outputTokens: impact.tokens.output,
      options: {
        reasoningEffort: f.reasoningEffort || undefined,
        thinkingOn: typeof f.thinkingOn === 'boolean' ? f.thinkingOn : undefined,
        taskMultiplier: f.taskMultiplier,
        multiAgent: !!(impact.energy.range && impact.energy.range.floor),
        includeEmbodied: f.embodiedFactor > 1
      }
    });
  }

  /**
   * The grade row: the badge, the A–E strip under it (the grades the
   * estimate spans filled, the provider's measured median marked), the
   * likeliest figure as the headline and the full range under it.
   */
  /** What a query answered on this device costs: 0 Wh, as a grade description. */
  function zeroGrade() {
    const g = state.engine.gradeFor(0).grade;
    return { gradeText: g, gradeLow: g, gradeHigh: g, gradeSpan: [g], gradeLabel: `Eco-grade ${g}` };
  }

  /** A model estimate in one phrase: "most likely about 0.31 Wh (0.25–0.40 Wh)". */
  function estimatePhrase(impact, desc) {
    if (!desc.estimated) return formatWh(impact.energy.wh);
    if (desc.floor) return `at least ${formatWh(desc.lowWh)}`;
    return `${desc.likelyText} (${desc.rangeText})`;
  }

  function renderGrade(impact, desc, measured, instant = null) {
    const shown = instant ? zeroGrade() : desc;
    paintGrade($('grade-badge'), shown, $('grade-letter'));
    // Named by its visible text ("B–E grade") and what it opens.
    $('grade-badge').removeAttribute('aria-label');
    setText($('grade-caption'), instant ? '0 Wh' : 'grade');
    $('grade-badge-sr').textContent = ` (${shown.gradeLabel}): what the grades mean`;

    // An answer from the offline solver leads with its 0 Wh; the model's
    // estimate folds into one line under it.
    $('grade-detail').classList.toggle('hidden', !!instant);
    $('instant-fold').classList.toggle('hidden', !instant);
    $('instant-fold-text').textContent = instant
      ? `If you asked ${impact.model.name} instead: ${estimatePhrase(impact, desc)}.`
      : '';
    if (instant) {
      measured = null;
      desc = shown;
    }

    let headline;
    let detail = '';
    if (instant) {
      headline = '0 Wh: answered on this device';
    } else if (!desc.estimated) {
      headline = `${formatWh(impact.energy.wh)} per query`;
      detail = `eco-score ${impact.grade.score}/100` +
        (impact.energy.extrapolated ? ' · extrapolated beyond benchmark range' : '');
    } else if (desc.floor) {
      headline = `At least ${formatWh(desc.lowWh)} per query`;
      detail = 'No upper end: several agents answer at once';
    } else {
      headline = `${capitalize(desc.likelyText)} per query`;
      detail = `Full range: ${desc.rangeText}`;
    }
    $('grade-headline').textContent = headline;
    $('grade-detail').textContent = detail;

    const median = measured ? measured.measurement.energyWh.median : null;
    const medianGrade = Number.isFinite(median) ? state.engine.gradeFor(median).grade : null;
    $('grade-strip').querySelectorAll('.grade-cell').forEach((cell) => {
      cell.classList.toggle('is-spanned', desc.gradeSpan.includes(cell.dataset.cell));
      cell.classList.toggle('is-median', cell.dataset.cell === medianGrade);
    });
    const note = $('grade-strip-note');
    note.textContent = medianGrade ? `▲ ${measured.measurement.shortName}'s median` : '';
    note.classList.toggle('hidden', !medianGrade);

    $('grade-bands').querySelectorAll('li[data-band]').forEach((li) => {
      li.classList.toggle('is-spanned', desc.gradeSpan.includes(li.dataset.band));
    });
    const span = instant
      ? `Answered on this device with no model call: 0 Wh, grade ${desc.gradeSpan[0]}`
      : desc.gradeSpan.length > 1
        ? `This estimate spans grades ${desc.gradeSpan[0]} to ${desc.gradeSpan[desc.gradeSpan.length - 1]}`
        : `This estimate is grade ${desc.gradeSpan[0]}`;
    $('grade-explain-span').textContent = medianGrade
      ? `${span}; ${measured.measurement.shortName}'s measured median (${median} Wh) is grade ${medianGrade}.`
      : `${span}.`;
  }

  // The coach's two estimate chips as toggletips: buttons that open a short
  // note on why, with a link to the methodology. A hover title reached
  // neither touch nor keyboard users. Made once, so an open note and a
  // focused chip survive a re-render.
  const coachChips = { method: null, note: null, open: null };

  /** Why a model is estimated, and from what, in plain words. */
  function estimateMethodNote(impact) {
    const est = impact.estimate;
    if (!est) return '';
    const inp = est.inputs || {};
    const lead = 'No lab publishes this model\'s own energy per query, so it is priced';
    if (est.method === 'active-params') {
      return `${lead} from its size${inp.activeB ? ` (${inp.activeB} billion parameters at work per token)` : ''}, scaled from open models that published research measured.`;
    }
    const n = Array.isArray(inp.members) ? inp.members.length : 0;
    return `${lead} from published measurements of ${n ? `${n} ` : ''}similar ${inp.tier === 'small' ? 'small' : 'frontier'} models: their middle figure and their spread.`;
  }

  function estimateChip(kind) {
    const btn = el('button', 'info-chip');
    btn.type = 'button';
    btn.dataset.kind = kind;
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'estimate-tip');
    btn.addEventListener('click', () => toggleEstimateTip(btn));
    return btn;
  }

  function toggleEstimateTip(chip) {
    const opening = coachChips.open !== chip;
    for (const c of [coachChips.method, coachChips.note]) c.setAttribute('aria-expanded', String(opening && c === chip));
    coachChips.open = opening ? chip : null;
    $('estimate-tip-text').textContent = opening ? chip.dataset.tip : '';
    $('estimate-tip').classList.toggle('hidden', !opening);
  }

  function closeEstimateTip({ focusChip = false } = {}) {
    const chip = coachChips.open;
    if (!chip) return;
    toggleEstimateTip(chip);
    if (focusChip) chip.focus();
  }

  function renderEstimateChips(impact, desc) {
    const row = $('grade-chips');
    if (!coachChips.method) {
      coachChips.method = estimateChip('estimated');
      coachChips.note = estimateChip('likely-high');
      row.append(coachChips.method, coachChips.note);
      // Escape or a tap elsewhere closes the note.
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && coachChips.open) closeEstimateTip({ focusChip: true });
      });
      document.addEventListener('click', (e) => {
        if (coachChips.open && !row.contains(e.target) && !$('estimate-tip').contains(e.target)) closeEstimateTip();
      });
    }
    row.classList.toggle('hidden', !desc.estimated);
    if (!desc.estimated) {
      closeEstimateTip();
      return;
    }
    setText(coachChips.method, desc.methodChip);
    coachChips.method.dataset.tip = estimateMethodNote(impact);
    setText(coachChips.note, desc.note);
    coachChips.note.dataset.tip = desc.noteReason || '';
    if (coachChips.open) setText($('estimate-tip-text'), coachChips.open.dataset.tip);
  }

  function setInstantFold(open) {
    $('results-body').classList.toggle('is-instant-open', open);
    $('instant-fold-btn').setAttribute('aria-expanded', String(open));
    $('instant-fold-btn').textContent = open ? 'Hide details' : 'Show details';
  }

  function toggleGradeExplain() {
    const badge = $('grade-badge');
    const open = badge.getAttribute('aria-expanded') !== 'true';
    badge.setAttribute('aria-expanded', String(open));
    $('grade-explain').classList.toggle('hidden', !open);
  }

  function updateCoach() {
    const text = $('prompt-input').value;
    $('clear-prompt-btn').classList.toggle('hidden', text.length === 0);

    const analysis = EcoPromptCore.analyzePrompt(text);
    state.analysis = analysis;

    const emptyEl = $('results-empty');
    const bodyEl = $('results-body');

    if (!analysis) {
      state.impact = null;
      state.instant = null;
      state.outputTouched = false;
      emptyEl.classList.remove('hidden');
      bodyEl.classList.add('hidden');
      $('prompt-token-count').textContent = '0 tokens';
      $('prompt-task-type').textContent = '';
      $('coach-live-summary').textContent = '';
      $('web-rightsize').classList.add('hidden');
      $('web-rightsize-text').textContent = '';
      updateStickyPill();
      syncCompareContextBar();
      return;
    }

    $('prompt-token-count').textContent =
      `${analysis.tokens} ${analysis.tokens === 1 ? 'token' : 'tokens'}`;
    $('prompt-task-type').textContent =
      analysis.taskTypeRaw !== 'GENERAL' ? `Detected: ${analysis.taskType}` : '';

    if (!state.outputTouched) {
      state.outputTokens = Math.max(1, Math.round(analysis.outputEstimate.estimated));
      setTokenSlider('output-slider', state.outputTokens);
      showOutputTokens(state.outputTokens);
    }

    const impact = coachImpact(analysis, {
      modelId: state.modelId,
      region: state.regionKey,
      ...effortInputs(),
      outTokens: state.outputTokens
    });
    state.impact = impact;
    if (!impact) return;

    emptyEl.classList.add('hidden');
    bodyEl.classList.remove('hidden');

    const instant = EcoPromptCore.solveInstantQuery ? EcoPromptCore.solveInstantQuery(text) : null;
    state.instant = instant;
    bodyEl.classList.toggle('is-instant', !!instant);
    if (!instant) setInstantFold(false);
    if (instant) {
      $('instant-banner').classList.remove('hidden');
      $('instant-answer').textContent = `${instant.answer}`;
      $('instant-detail').textContent = `${instant.detail} — no AI model call needed.`;
      $('instant-copy-btn').dataset.answer = instant.answer;
    } else {
      $('instant-banner').classList.add('hidden');
    }

    // The likeliest figure is the median of the simulated runs the "Why
    // this number?" drawer reports, so the two agree.
    const desc = describeImpact(impact, coachDistribution(impact));
    const measured = EcoPromptCore.measuredContext ? EcoPromptCore.measuredContext(impact) : null;
    renderGrade(impact, desc, measured, instant);
    $('grade-summary').textContent =
      `${impact.model.name} · ${analysis.taskType} · ${impact.category} query`;
    renderEstimateChips(impact, instant ? { estimated: false } : desc);

    const rel = state.conv.forImpact(impact);
    $('energy-primary').textContent = rel.energy.primary;
    $('energy-secondary').textContent = rel.energy.secondary;
    $('energy-range').textContent = desc.estimated
      ? desc.chipText
      : `range ${EcoPromptCore.formatWhRange(impact.energy.confidence.minWh, impact.energy.confidence.maxWh)}`;

    $('water-primary').textContent = rel.water.primary;
    $('water-secondary').textContent = rel.water.secondary;
    $('water-detail').textContent =
      `incl. ${formatMl(impact.water.breakdown.offsiteMl)} off-site (power generation)`;

    $('carbon-primary').textContent = rel.carbon.primary;
    $('carbon-secondary').textContent = rel.carbon.secondary;
    const measuredHost = state.regionKey === 'default' && hostMeasuredBy(impact);
    const cifLabel = state.regionKey !== 'default'
      ? 'your selected grid'
      : measuredHost
        ? `grid ${measuredHost} measured for its own fleet`
        : `${impact.model.host} grid`;
    const proxy = impact.factors.hostProxyOf && state.engine.grids.providers[impact.factors.hostProxyOf];
    $('carbon-detail').textContent =
      `${EcoPromptCore.formatCif(impact.factors.cif)} · ${cifLabel} · incl. 15% embodied` +
      (proxy ? ` · borrowed from ${proxy.name} until ${impact.model.provider}'s own figures are read` : '');

    setSegmentWidths(impact);

    renderRightSize(analysis, rankedTips(analysis), !!instant);

    const why = EcoPromptCore.explainImpact ? EcoPromptCore.explainImpact(impact, state.engine) : null;
    if (why) {
      $('why-drawer').classList.remove('hidden');
      $('why-model').textContent = why.modelLine;
      $('why-method').textContent = why.methodLine;
      $('why-thinking').textContent = why.thinkingLine || '';
      $('why-thinking').classList.toggle('hidden', !why.thinkingLine);
      $('why-infra').textContent = why.infraLine;
      $('why-clamp').textContent = why.clampLine || '';
      $('why-clamp').classList.toggle('hidden', !why.clampLine);
      $('why-distribution').textContent = why.distributionLine || '';
      $('why-distribution').classList.toggle('hidden', !why.distributionLine);
      $('why-measured').textContent = why.measuredLine || '';
      $('why-measured').classList.toggle('hidden', !why.measuredLine);
      const srcList = $('why-sources');
      clearChildren(srcList);
      for (const s of why.sources || []) {
        const li = document.createElement('li');
        if (s.url && /^https?:\/\//i.test(s.url)) {
          const a = el('a', '', s.label);
          a.href = s.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          li.appendChild(a);
        } else {
          li.textContent = s.label;
        }
        srcList.appendChild(li);
      }
    } else {
      $('why-drawer').classList.add('hidden');
    }

    renderMeasured(impact, measured);
    renderTips(analysis);
    updateStickyPill();
    $('coach-live-summary').textContent = instant
      ? `Answered on this device: ${instant.answer}, 0 Wh. ${$('instant-fold-text').textContent}`
      : `${impact.model.name}, grade ${desc.gradeText}. ${$('grade-headline').textContent}, ${rel.energy.primary}.`;

    $('copy-trimmed-btn').classList.toggle(
      'hidden', analysis.politeWords.totalTokensSaved === 0
    );

    state.compareTaskMultiplier = analysis.energyMultiplier;
    if (!state.compareTouched) {
      const nextInput = analysis.tokens;
      const nextOutput = state.outputTokens;
      if (nextInput !== state.compareInput || nextOutput !== state.compareOutput) {
        state.compareInput = nextInput;
        state.compareOutput = nextOutput;
        syncCompareSliders();
      }
    }
    syncCompareContextBar();
    renderCompare();
  }

  const updateCoachDebounced = debounce(updateCoach, 220);

  // A select, a slider or the prompt being edited: the sticky grade stays out
  // of the way (on a phone it would sit over the controls being changed).
  const EDITING_FIELDS = 'select, input[type="range"], textarea';
  let editingField = false;

  function showStickyPill(show) {
    $('sticky-pill').classList.toggle('hidden', !show);
    document.documentElement.classList.toggle('has-sticky-pill', show);
  }

  function updateStickyPill() {
    const pill = $('sticky-pill');
    if (!state.impact) {
      showStickyPill(false);
      return;
    }
    if (state.instant) {
      paintGrade($('sticky-grade'), zeroGrade());
      $('sticky-text').textContent = '0 Wh · answered on this device';
    } else {
      paintGrade($('sticky-grade'), describeImpact(state.impact));
      const range = state.impact.energy.range;
      $('sticky-text').textContent = range
        ? state.conv.energyRange(range.lowWh, range.highWh).primary
        : state.conv.energy(state.impact.energy.wh).primary;
    }
    showStickyPill(!state.coachInView && !editingField);
  }

  function initStickyPill() {
    document.addEventListener('focusin', (e) => {
      const editing = !!(e.target.matches && e.target.matches(EDITING_FIELDS));
      if (editing !== editingField) {
        editingField = editing;
        updateStickyPill();
      }
    });
    document.addEventListener('focusout', () => {
      // Focus moving to another field arrives as focusin; leaving the page's
      // fields altogether doesn't, so look once focus has settled.
      setTimeout(() => {
        const active = document.activeElement;
        const editing = !!(active && active.matches && active.matches(EDITING_FIELDS));
        if (editing !== editingField) {
          editingField = editing;
          updateStickyPill();
        }
      }, 0);
    });
    // The hero's "Coach a prompt" lands on the prompt, ready to type, once
    // the page has scrolled there.
    document.querySelectorAll('.hero-ctas a[href="#coach"]').forEach((a) => {
      a.addEventListener('click', focusPromptAfterScroll);
    });
    $('sticky-pill').addEventListener('click', () => {
      $('coach-results').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    if (!('IntersectionObserver' in window)) return;
    // The pill appears whenever the footprint itself is off screen, except
    // while a field is being edited (EDITING_FIELDS).
    // Which way the result is, for the bar's arrow on a phone: kept on
    // scroll, since a jump can pass the result without crossing it.
    let arrowFrame = 0;
    const pointArrow = () => {
      arrowFrame = 0;
      $('sticky-pill').classList.toggle('result-below', $('coach-results').getBoundingClientRect().top > 0);
    };
    window.addEventListener('scroll', () => {
      if (!arrowFrame && !$('sticky-pill').classList.contains('hidden')) arrowFrame = requestAnimationFrame(pointArrow);
    }, { passive: true });
    const observer = new IntersectionObserver((entries) => {
      state.coachInView = entries[entries.length - 1].isIntersecting;
      pointArrow();
      updateStickyPill();
    }, { rootMargin: '-64px 0px 0px 0px' });
    observer.observe($('coach-results'));
  }

  function focusPromptAfterScroll() {
    let done = false;
    const focus = () => {
      if (done) return;
      done = true;
      window.removeEventListener('scrollend', focus);
      $('prompt-input').focus({ preventScroll: true });
    };
    if ('onscrollend' in window) window.addEventListener('scrollend', focus);
    // No scroll at all (already there), or no scrollend event: a fallback.
    setTimeout(focus, 1000);
  }

  function loadExamplePrompt(index) {
    const ex = EXAMPLE_PROMPTS[index];
    if (!ex) return;
    $('prompt-input').value = ex.text;
    state.outputTouched = false;
    updateCoach();
    $('prompt-input').focus();
  }

  function initExampleChips() {
    const wrap = $('example-chips');
    clearChildren(wrap);
    EXAMPLE_PROMPTS.forEach((ex, idx) => {
      const chip = el('button', 'example-chip', ex.label);
      chip.type = 'button';
      chip.title = ex.text;
      chip.addEventListener('click', () => loadExamplePrompt(idx));
      wrap.appendChild(chip);
    });

    $('quick-starters').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-starter]');
      if (!btn) return;
      loadExamplePrompt(Number(btn.dataset.starter));
    });
  }

  function buildShareLink() {
    const text = $('prompt-input').value.trim();
    const params = new URLSearchParams();
    params.set('p', text.slice(0, 6000));
    params.set('m', state.modelId);
    if (state.regionKey !== 'default') params.set('r', state.regionKey);
    if (state.reasoningEffort) params.set('e', state.reasoningEffort);
    if (state.outputTouched) params.set('o', String(state.outputTokens));
    return `${location.origin}${location.pathname}#share?${params.toString()}`;
  }

  function coachImpact(analysis, { modelId, region, effort, thinkingOn, outTokens }) {
    return state.engine.estimateImpact(EcoPromptCore.impactRequest({
      modelId,
      inTokens: analysis.tokens,
      outTokens,
      taskMultiplier: analysis.energyMultiplier,
      effort,
      thinkingOn,
      region
    }));
  }

  function coachInputs(analysis) {
    return {
      modelId: state.modelId,
      inTokens: analysis.tokens,
      outTokens: state.outputTokens,
      taskMultiplier: analysis.energyMultiplier,
      ...effortInputs(),
      region: state.regionKey
    };
  }

  function cleanCoachInputs({ modelId, region, effort, outTokens }) {
    return {
      modelId: typeof modelId === 'string' && state.engine.getModel(modelId) ? modelId : null,
      region: typeof region === 'string' && state.engine.getRegionCif(region) !== null ? region : 'default',
      effort: typeof effort === 'string' && Object.prototype.hasOwnProperty.call(EcoPromptCore.EFFORT_LEVELS, effort) ? effort : null,
      outTokens: Number.isInteger(outTokens) && outTokens > 0 && outTokens <= 200000 ? outTokens : null
    };
  }

  function openInCoach(text, inputs) {
    const clean = cleanCoachInputs(inputs);
    $('prompt-input').value = text;
    if (clean.modelId) {
      state.modelId = clean.modelId;
      populateModelSelect();
    }
    state.regionKey = clean.region;
    $('region-select').value = state.regionKey;
    state.reasoningEffort = clean.effort;
    state.outputTouched = clean.outTokens !== null;
    if (state.outputTouched) {
      state.outputTokens = clean.outTokens;
      setTokenSlider('output-slider', clean.outTokens);
      showOutputTokens(clean.outTokens);
    }
    syncReasoningControl();
    updateCoach();
    renderCompare();
    requestAnimationFrame(() => $('coach').scrollIntoView({ behavior: 'smooth' }));
  }

  function applySharedLink() {
    if (location.hash.startsWith('#share?')) {
      const params = new URLSearchParams(location.hash.slice('#share?'.length));
      const p = params.get('p');
      if (!p) return false;
      openInCoach(p, {
        modelId: params.get('m'),
        region: params.get('r'),
        effort: params.get('e'),
        outTokens: Number(params.get('o'))
      });
      return true;
    }
    // PWA Web Share Target intake (PLAN.md Step 38): ?text=…&title=…&url=…
    if (location.search) {
      const q = new URLSearchParams(location.search);
      const sharedParts = [q.get('text'), q.get('url')].map((s) => (s || '').trim()).filter(Boolean);
      const fallbackTitle = (q.get('title') || '').trim();
      const sharedText = sharedParts.length ? sharedParts.join('\n') : fallbackTitle;
      if (sharedText) {
        openInCoach(sharedText.slice(0, 20000), {});
        if (window.history && typeof window.history.replaceState === 'function') {
          window.history.replaceState(null, '', location.pathname + (location.hash || '#coach'));
        }
        return true;
      }
    }
    return false;
  }

  function initCoach() {
    populateModelSelect();
    populateRegionSelect();
    syncReasoningControl();
    setTokenSlider('output-slider', state.outputTokens);

    $('prompt-input').addEventListener('input', updateCoachDebounced);

    $('clear-prompt-btn').addEventListener('click', () => {
      $('prompt-input').value = '';
      state.outputTouched = false;
      updateCoach();
      $('prompt-input').focus();
    });

    $('model-select').addEventListener('change', (e) => {
      state.modelId = e.target.value;
      // A new model starts at its own default effort, as every other view
      // prices it.
      state.reasoningEffort = null;
      syncReasoningControl();
      syncSuccessorBanner();
      updateCoach();
    });
    $('successor-compare-btn').addEventListener('click', compareWithSuccessor);
    $('grade-badge').addEventListener('click', toggleGradeExplain);
    $('instant-fold-btn').addEventListener('click', () => {
      setInstantFold(!$('results-body').classList.contains('is-instant-open'));
    });

    $('region-select').addEventListener('change', (e) => {
      state.regionKey = e.target.value;
      updateCoach();
      syncCompareContextBar();
      renderCompare();
    });

    $('web-rightsize-btn').addEventListener('click', () => {
      if (rightSizeAction) rightSizeAction();
    });

    $('reasoning-control').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-effort]');
      if (!btn) return;
      state.reasoningEffort = effortFromSegment(btn.dataset.effort);
      syncReasoningControl();
      updateCoach();
      syncCompareContextBar();
      renderCompare();
    });
    $('reasoning-control').addEventListener('keydown', (e) => {
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];
      if (!keys.includes(e.key)) return;
      e.preventDefault();
      const btns = Array.from($('reasoning-control').querySelectorAll('button[data-effort]'));
      const idx = btns.findIndex((b) => b.dataset.effort === activeEffortLevel());
      if (idx < 0 || !btns.length) return;
      const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
      const next = btns[(idx + step + btns.length) % btns.length];
      state.reasoningEffort = effortFromSegment(next.dataset.effort);
      syncReasoningControl();
      const focusBtn = $('reasoning-control').querySelector(`button[data-effort="${next.dataset.effort}"]`);
      if (focusBtn) focusBtn.focus();
      updateCoach();
      syncCompareContextBar();
      renderCompare();
    });

    const slider = $('output-slider');
    placeOutputTicks();
    slider.addEventListener('input', () => {
      state.outputTouched = true;
      state.outputTokens = sliderToTokens('output-slider', slider.value);
      showOutputTokens(state.outputTokens);
      paintSlider(slider);
      updateCoachDebounced();
    });

    $('output-ticks').addEventListener('click', (e) => {
      const tick = e.target.closest('button[data-tokens]');
      if (!tick) return;
      state.outputTouched = true;
      state.outputTokens = Number(tick.dataset.tokens);
      setTokenSlider('output-slider', state.outputTokens);
      showOutputTokens(state.outputTokens);
      updateCoach();
    });

    $('copy-trimmed-btn').addEventListener('click', async () => {
      const text = $('prompt-input').value;
      const trimmed = EcoPromptCore.generateOptimizedPrompt(text);
      const ok = await copyToClipboard(trimmed);
      const saved = state.analysis ? state.analysis.politeWords.totalTokensSaved : 0;
      showToast(ok ? `Trimmed prompt copied — ~${saved} tokens lighter` : 'Copy failed — clipboard unavailable');
    });

    $('instant-copy-btn').addEventListener('click', async () => {
      const ans = $('instant-copy-btn').dataset.answer || '';
      if (!ans) return;
      const ok = await copyToClipboard(ans);
      showToast(ok ? `Copied "${ans}" — 0 Wh used` : `Instant answer: ${ans}`);
    });

    $('share-link-btn').addEventListener('click', async () => {
      if (!$('prompt-input').value.trim()) {
        showToast('Type a prompt first, then share it');
        return;
      }
      const ok = await copyToClipboard(buildShareLink());
      showToast(ok
        ? 'Link copied — opens with this prompt and settings'
        : 'Copy failed — clipboard unavailable');
    });

    initExampleChips();
    initStickyPill();

    // Compare opens on this prompt: the same sync as Compare's own
    // "Sync to Coach" button, then the link moves the page there.
    $('compare-prompt-btn').addEventListener('click', () => {
      $('compare-sync-reset').click();
    });

    $('save-library-btn').addEventListener('click', () => {
      if (!state.analysis || !state.impact) {
        showToast('Type a prompt first, then save it');
        return;
      }
      openSaveModal();
    });
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_err) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      } catch (_err2) {
        return false;
      }
    }
  }

  /* ============================ 6. Compare ============================ */

  function syncCompareSliders() {
    setTokenSlider('compare-input-slider', state.compareInput);
    setTokenSlider('compare-output-slider', state.compareOutput);
    $('compare-input-value').textContent = String(state.compareInput);
    $('compare-output-value').textContent = String(state.compareOutput);
  }

  function syncCompareContextBar() {
    const syncStatus = $('compare-sync-status');
    const envEl = $('compare-context-env');
    const resetBtn = $('compare-sync-reset');
    const regionObj = state.regionKey === 'default'
      ? null
      : state.engine.listRegions().find((r) => r.key === state.regionKey);
    const regionName = regionObj ? regionObj.name : 'Provider default grid';
    const effortOpt = state.reasoningEffort
      ? EcoPromptCore.effortOptions(state.engine.getModel(state.modelId)).find((o) => o.level === state.reasoningEffort)
      : null;
    envEl.textContent = state.reasoningEffort
      ? `${regionName} · ${effortOpt ? effortOpt.label : state.reasoningEffort} effort for every model`
      : `${regionName} · each model at its default effort`;

    if (state.compareTouched) {
      syncStatus.textContent = 'Custom token lengths';
      resetBtn.classList.toggle('hidden', !state.analysis);
    } else {
      syncStatus.textContent = state.analysis
        ? 'Synced with Coach prompt'
        : 'Standard reference query (100 in / 300 out)';
      resetBtn.classList.add('hidden');
    }
  }

  function applyComparePreset(preset) {
    const models = state.engine.listModels();
    let ids = [];
    if (preset === 'default') {
      ids = defaultCompareIds();
    } else if (preset === 'small-vs-large') {
      const smalls = modelsByShortQuery((m) => m.sizeClass === 'Small' || m.sizeClass === 'Nano').slice(0, 2);
      const larges = modelsByShortQuery((m) => m.sizeClass === 'Large').slice(-2);
      ids = [...new Set([...smalls, ...larges].map((m) => m.id))].slice(0, 4);
    } else if (preset === 'thinking') {
      // Two models with a thinking switch against two that always think.
      const switchable = modelsByShortQuery((m) => m.thinking === 'optional').slice(0, 2);
      const always = modelsByShortQuery((m) => m.thinking === 'always').slice(0, 2);
      ids = [...switchable, ...always].map((m) => m.id);
    } else if (preset === 'open') {
      const open = new Set((state.modelsRaw.models || []).filter((m) => m.open_weight).map((m) => m.model_id));
      ids = modelsByShortQuery((m) => open.has(m.id)).slice(0, 4).map((m) => m.id);
    }
    if (ids.length < 2) {
      ids = defaultCompareIds();
      preset = 'default';
      showToast('Not enough models for that preset — showing the balanced trio');
    }
    $('compare-presets').querySelectorAll('button[data-compare-preset]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.comparePreset === preset));
    });
    state.compareIds = ids;
    renderCompareChips();
    syncCompareChipStates();
    renderCompare();
  }

  function toggleCompareModel(modelId) {
    const i = state.compareIds.indexOf(modelId);
    if (i >= 0) {
      if (state.compareIds.length <= 2) {
        showToast('Keep at least 2 models to compare');
        return false;
      }
      state.compareIds.splice(i, 1);
    } else {
      if (state.compareIds.length >= 4) {
        showToast('Pick at most 4 models — remove one first');
        return false;
      }
      state.compareIds.push(modelId);
    }
    // A hand-picked set is no longer the preset.
    $('compare-presets').querySelectorAll('button[data-compare-preset]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    syncCompareChipStates();
    renderCompare();
    return true;
  }

  function syncCompareChipStates() {
    $('compare-selection-count').textContent = `${state.compareIds.length} / 4 selected`;
    $('compare-picker-names').textContent = state.compareIds
      .map((id) => (state.engine.getModel(id) || { name: id }).name)
      .join(' · ');
    $('compare-chips').querySelectorAll('.chip').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(state.compareIds.includes(chip.dataset.modelId)));
    });
    document.querySelectorAll('.explorer-compare-btn').forEach((btn) => {
      const active = state.compareIds.includes(btn.dataset.modelId);
      btn.setAttribute('aria-pressed', String(active));
      btn.textContent = active ? 'In compare' : 'Compare';
    });
  }

  function renderCompareChips() {
    const wrap = $('compare-chips');
    clearChildren(wrap);

    const older = state.compareIds
      .map((id) => state.engine.getModel(id))
      .filter((m) => m && m.status !== 'current');
    const all = [...state.engine.listModels(), ...older];

    const groups = new Map();
    for (const m of all) {
      const groupName = m.status === 'current' ? m.provider : 'Older';
      if (!groups.has(groupName)) groups.set(groupName, []);
      groups.get(groupName).push(m);
    }

    for (const [provider, list] of groups) {
      const row = el('div', 'compare-provider-row');
      row.appendChild(el('span', 'compare-provider-label', provider));
      const chipsWrap = el('div', 'compare-provider-chips');
      for (const m of list) {
        const chip = el('button', 'chip');
        chip.type = 'button';
        chip.dataset.modelId = m.id;
        chip.setAttribute('aria-pressed', String(state.compareIds.includes(m.id)));
        const impact = shortQueryImpact(m.id);
        const dot = el('span', 'chip-grade-dot');
        if (impact) dot.dataset.grade = impact.grade.grade;
        chip.append(dot, document.createTextNode(m.status === 'current' ? m.name : `${m.name} (older)`));
        chip.addEventListener('click', () => toggleCompareModel(m.id));
        chipsWrap.appendChild(chip);
      }
      row.appendChild(chipsWrap);
      wrap.appendChild(row);
    }
    syncCompareChipStates();
  }

  function compareMetricRow(label, primary, tech) {
    const row = el('div', 'compare-metric');
    row.appendChild(el('span', 'cm-label', label));
    const val = el('span', 'cm-value');
    val.appendChild(el('span', null, primary));
    val.appendChild(el('span', 'cm-tech', tech));
    row.appendChild(val);
    return row;
  }

  let compareDrawnKey = null;
  let compareInView = typeof IntersectionObserver !== 'function';

  function compareKey() {
    return JSON.stringify([
      state.compareIds, state.compareInput, state.compareOutput,
      state.compareTaskMultiplier, state.reasoningEffort, state.regionKey
    ]);
  }

  function renderCompare() {
    if (!compareInView) return;
    const key = compareKey();
    if (key === compareDrawnKey) return;
    compareDrawnKey = key;
    drawCompare();
  }

  function drawCompare() {
    const cmp = state.engine.compareModels({
      modelIds: state.compareIds,
      inputTokens: state.compareInput,
      outputTokens: state.compareOutput,
      options: EcoPromptCore.impactOptions({
        taskMultiplier: state.compareTaskMultiplier,
        ...effortInputs(),
        region: state.regionKey
      })
    });

    const banner = $('savings-banner');
    const claim = cmp.best && cmp.worst && cmp.best !== cmp.worst ? savingClaim(cmp.best, cmp.worst) : null;
    if (claim && claim.claim === 'percent') {
      const per100 = state.conv.energy(claim.energyWh * 100);
      $('savings-text').textContent =
        `Switching from ${cmp.worst.model.name} to ${cmp.best.model.name} saves ` +
        (claim.atLeast
          ? `at least ${claim.percentage}% — at least ${per100.primary} per 100 queries.`
          : `${claim.percentage}% — that's ${per100.primary} per 100 queries.`);
      banner.classList.remove('hidden');
    } else if (claim) {
      $('savings-text').textContent =
        `${cmp.best.model.name} probably uses less energy than ${cmp.worst.model.name}, ` +
        'but their estimated ranges overlap, so no saving is claimed.';
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
    $('compare-live-summary').textContent = cmp.best
      ? `Compared ${cmp.results.length} models: ${cmp.best.model.name} is lowest energy.`
      : '';

    const wrap = $('compare-results');
    clearChildren(wrap);
    const greenest = cmp.results.some((r) => r.energy.range) ? 'Likely greenest' : 'Greenest';

    // Mobile cards
    const cards = el('div', 'compare-cards');
    cmp.results.forEach((r, idx) => {
      const rel = state.conv.forImpact(r);
      const card = el('div', 'compare-card' + (idx === 0 ? ' is-best' : ''));
      const head = el('div', 'compare-card-head');
      const nameWrap = el('div');
      nameWrap.appendChild(el('div', 'compare-card-name', r.model.name));
      nameWrap.appendChild(el('div', 'compare-card-provider', r.model.provider));
      head.appendChild(nameWrap);
      const desc = describeImpact(r);
      const headRight = el('div');
      if (idx === 0) headRight.appendChild(el('span', 'best-tag', greenest));
      const pill = el('span', 'grade-pill');
      paintGrade(pill, desc);
      pill.style.marginLeft = '0.5em';
      headRight.appendChild(pill);
      head.appendChild(headRight);
      card.appendChild(head);
      if (desc.estimated) {
        const chips = el('div', 'grade-chips');
        for (const chip of estimateChips(desc)) chips.appendChild(chip);
        card.appendChild(chips);
      }
      card.appendChild(compareMetricRow('Energy', rel.energy.primary, rel.energy.secondary));
      card.appendChild(compareMetricRow('Water', rel.water.primary, rel.water.secondary));
      card.appendChild(compareMetricRow('Carbon', rel.carbon.primary, rel.carbon.secondary));
      cards.appendChild(card);
    });
    wrap.appendChild(cards);

    // Desktop ledger table
    const table = el('table', 'compare-table');
    table.appendChild(el('caption', 'visually-hidden',
      'Model comparison: eco-grade, energy, water and carbon per query'));
    const thead = el('thead');
    const headRow = el('tr');
    for (const h of ['Model', 'Grade', 'Energy', 'Water', 'Carbon']) {
      const th = el('th', null, h);
      th.scope = 'col';
      headRow.appendChild(th);
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = el('tbody');
    cmp.results.forEach((r, idx) => {
      const rel = state.conv.forImpact(r);
      const tr = el('tr', idx === 0 ? 'is-best' : '');
      const tdModel = el('td');
      tdModel.appendChild(el('span', 'cell-model', r.model.name));
      const desc = describeImpact(r);
      if (idx === 0) {
        const tag = el('span', 'best-tag', greenest);
        tag.style.marginLeft = '0.5em';
        tdModel.appendChild(tag);
      }
      tdModel.appendChild(el('span', 'cell-provider', r.model.provider));
      if (desc.estimated) {
        const chips = el('div', 'grade-chips');
        for (const chip of estimateChips(desc)) chips.appendChild(chip);
        tdModel.appendChild(chips);
      }
      tr.appendChild(tdModel);

      const tdGrade = el('td');
      const pill = el('span', 'grade-pill');
      paintGrade(pill, desc);
      tdGrade.appendChild(pill);
      tr.appendChild(tdGrade);

      const cell = (primary, tech) => {
        const td = el('td');
        td.appendChild(el('span', null, primary));
        td.appendChild(el('span', 'cm-tech', tech));
        return td;
      };
      tr.appendChild(cell(rel.energy.primary, rel.energy.secondary));
      tr.appendChild(cell(rel.water.primary, rel.water.secondary));
      tr.appendChild(cell(rel.carbon.primary, rel.carbon.secondary));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);

    renderCompareChart(cmp.results);
  }

  const chartBarWidths = new Map();
  let chartResults = [];
  let chartDrawnWidth = 0;

  // The chart is drawn at its container's real width, one SVG unit per CSS
  // pixel, so its text renders at the size the stylesheet gives it. A fixed
  // 620-unit viewBox shrank labels to ~6.5px on a phone and blew them up to
  // ~22px on a wide screen.
  window.addEventListener('resize', debounce(() => {
    const wrap = $('compare-chart');
    if (chartResults.length && wrap && Math.round(wrap.clientWidth) !== chartDrawnWidth) renderCompareChart(chartResults);
  }, 150));

  function renderCompareChart(results) {
    const wrap = $('compare-chart');
    clearChildren(wrap);
    chartResults = results;
    if (!results.length) return;

    const NS = 'http://www.w3.org/2000/svg';
    const rowH = 54;
    const labelH = 19;
    const barH = 16;
    const width = Math.max(280, Math.round(wrap.clientWidth || 620));
    chartDrawnWidth = Math.round(wrap.clientWidth || 620);
    const height = results.length * rowH + 6;
    const descs = results.map(describeImpact);
    const reserve = descs.some((d) => d.estimated) ? 130 : 95;
    const span = width - reserve;
    const topWh = (r, d) => (d.estimated ? (d.highWh === null ? d.lowWh : d.highWh) : r.energy.wh);
    const maxWh = Math.max(...results.map((r, i) => topWh(r, descs[i])), 1e-9);
    const valueText = (r, d) => (d.estimated ? d.rangeText : formatWh(r.energy.wh));

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(height));
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label',
      'Bar chart of energy per query: ' +
      results.map((r, i) => `${r.model.name} ${valueText(r, descs[i])}`).join(', '));

    const bars = [];
    results.forEach((r, i) => {
      const y = i * rowH;
      const label = document.createElementNS(NS, 'text');
      label.setAttribute('x', '0');
      label.setAttribute('y', String(y + labelH - 5));
      label.setAttribute('class', 'chart-label');
      label.textContent = r.model.name;
      svg.appendChild(label);

      const track = document.createElementNS(NS, 'rect');
      track.setAttribute('x', '0');
      track.setAttribute('y', String(y + labelH));
      track.setAttribute('width', String(width));
      track.setAttribute('height', String(barH));
      track.setAttribute('rx', '4');
      track.setAttribute('class', 'chart-track');
      svg.appendChild(track);

      const d = descs[i];
      const solidWh = d.estimated ? d.lowWh : r.energy.wh;
      const targetW = Math.max(8, (solidWh / maxWh) * span);
      let endW = targetW;
      if (d.estimated) {
        endW = d.highWh === null ? span : Math.max(targetW, (d.highWh / maxWh) * span);
        const rangeBar = document.createElementNS(NS, 'rect');
        rangeBar.setAttribute('x', '0');
        rangeBar.setAttribute('y', String(y + labelH));
        rangeBar.setAttribute('width', String(endW));
        rangeBar.setAttribute('height', String(barH));
        rangeBar.setAttribute('rx', '4');
        rangeBar.setAttribute('class', i === 0 ? 'chart-span is-best' : 'chart-span');
        svg.appendChild(rangeBar);
      }
      const bar = document.createElementNS(NS, 'rect');
      bar.setAttribute('x', '0');
      bar.setAttribute('y', String(y + labelH));
      bar.setAttribute('width', String(chartBarWidths.get(r.model.id) || 8));
      bar.setAttribute('height', String(barH));
      bar.setAttribute('rx', '4');
      bar.setAttribute('class', i === 0 ? 'chart-bar is-best' : 'chart-bar');
      svg.appendChild(bar);
      bars.push({ bar, targetW });
      chartBarWidths.set(r.model.id, targetW);

      const value = document.createElementNS(NS, 'text');
      value.setAttribute('x', String(endW + 8));
      value.setAttribute('y', String(y + labelH + barH - 3));
      value.setAttribute('class', 'chart-value');
      value.textContent = valueText(r, d);
      svg.appendChild(value);
    });

    wrap.appendChild(svg);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        bars.forEach(({ bar, targetW }) => bar.setAttribute('width', String(targetW)));
      });
    });
  }

  function initCompare() {
    $('compare-picker').open = !(window.matchMedia && window.matchMedia('(max-width: 760px)').matches);
    renderCompareChips();
    syncCompareSliders();
    syncCompareContextBar();
    if (!compareInView) {
      new IntersectionObserver((entries) => {
        compareInView = entries[entries.length - 1].isIntersecting;
        renderCompare();
      }, { rootMargin: '300px 0px' }).observe($('compare'));
    }

    $('compare-presets').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-compare-preset]');
      if (!btn) return;
      applyComparePreset(btn.dataset.comparePreset);
    });

    $('compare-sync-reset').addEventListener('click', () => {
      state.compareTouched = false;
      if (state.analysis) {
        state.compareInput = state.analysis.tokens;
        state.compareOutput = state.outputTokens;
        syncCompareSliders();
      }
      syncCompareContextBar();
      renderCompare();
    });

    const inSlider = $('compare-input-slider');
    const outSlider = $('compare-output-slider');
    const onSlide = debounce(renderCompare, 150);
    inSlider.addEventListener('input', () => {
      state.compareTouched = true;
      state.compareInput = sliderToTokens('compare-input-slider', inSlider.value);
      $('compare-input-value').textContent = String(state.compareInput);
      paintSlider(inSlider);
      syncCompareContextBar();
      onSlide();
    });
    outSlider.addEventListener('input', () => {
      state.compareTouched = true;
      state.compareOutput = sliderToTokens('compare-output-slider', outSlider.value);
      $('compare-output-value').textContent = String(state.compareOutput);
      paintSlider(outSlider);
      syncCompareContextBar();
      onSlide();
    });

    renderCompare();
  }

  /* ============================ 7. Model explorer ============================ */

  function explorerMatches(meta) {
    const q = state.explorerSearch.trim().toLowerCase();
    if (q && !`${meta.name} ${meta.provider} ${meta.host}`.toLowerCase().includes(q)) return false;
    if (state.explorerProvider && meta.provider !== state.explorerProvider) return false;
    if (state.explorerKind && explorerKindOf(meta) !== state.explorerKind) return false;
    if (state.explorerSource && !explorerSourcesOf(meta).includes(state.explorerSource)) return false;
    return true;
  }

  // Filters built from the catalog, with counts, so no option matches
  // nothing: every current model thinks and every one is estimated, so the
  // old Standard/Reasoning and Measured/Anchored options were empty.
  const EXPLORER_KINDS = [
    ['always', 'Always thinks'],
    ['adaptive', 'Thinks when needed'],
    ['optional', 'Thinking switch'],
    ['none', 'No thinking']
  ];
  const EXPLORER_SOURCES = [
    ['tier', 'Tier estimate (closed)'],
    ['active-params', 'Parameter estimate (open weights)'],
    ['measured-context', 'Provider measured its fleet'],
    ['benchmarked', 'Benchmarked']
  ];

  function explorerKindOf(meta) {
    return meta.isReasoning ? meta.thinking : 'none';
  }

  function explorerSourcesOf(meta) {
    const record = state.engine.getModel(meta.id);
    const out = [];
    if (record && record.estimate) out.push(record.estimate.method);
    else out.push('benchmarked');
    if (EcoPromptCore.providerMeasurementFor(meta)) out.push('measured-context');
    return out;
  }

  function fillExplorerFilter(select, entries, valuesOf) {
    const models = state.engine.listModels();
    for (const [value, label] of entries) {
      const n = models.filter((m) => valuesOf(m).includes(value)).length;
      if (!n) continue;
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = `${label} (${n})`;
      select.appendChild(opt);
    }
  }

  function initExplorerToolbar() {
    const providerSelect = $('explorer-provider');
    const providers = [...new Set(state.engine.listModels().map((m) => m.provider))].sort();
    for (const p of providers) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = p;
      providerSelect.appendChild(opt);
    }
    fillExplorerFilter($('explorer-kind'), EXPLORER_KINDS, (m) => [explorerKindOf(m)]);
    fillExplorerFilter($('explorer-source'), EXPLORER_SOURCES, explorerSourcesOf);
    $('explorer-search').addEventListener('input', debounce((e) => {
      state.explorerSearch = e.target.value;
      renderExplorer();
    }, 120));
    providerSelect.addEventListener('change', (e) => {
      state.explorerProvider = e.target.value;
      renderExplorer();
    });
    $('explorer-kind').addEventListener('change', (e) => {
      state.explorerKind = e.target.value;
      renderExplorer();
    });
    $('explorer-source').addEventListener('change', (e) => {
      state.explorerSource = e.target.value;
      renderExplorer();
    });
    $('explorer-sort').addEventListener('change', (e) => {
      state.explorerSort = e.target.value;
      renderExplorer();
    });
  }

  function renderExplorer() {
    const grid = $('explorer-grid');
    clearChildren(grid);

    const allModels = state.engine.listModels();
    const models = allModels
      .filter(explorerMatches)
      .map((m) => ({
        meta: m,
        short: shortQueryImpact(m.id),
        long: referenceImpact(m.id, 10000, 1500)
      }))
      .filter((x) => x.short);

    if (state.explorerSort === 'long-asc') {
      models.sort((a, b) => (a.long ? a.long.energy.wh : Infinity) - (b.long ? b.long.energy.wh : Infinity));
    } else if (state.explorerSort === 'name-asc') {
      models.sort((a, b) => a.meta.name.localeCompare(b.meta.name));
    } else {
      models.sort((a, b) => a.short.energy.wh - b.short.energy.wh);
    }

    $('explorer-count').textContent = `Showing ${models.length} of ${allModels.length} current models`;
    $('explorer-no-match').classList.toggle('hidden', models.length > 0);

    for (const { meta, short, long } of models) {
      const card = el('article', 'explorer-card');

      const head = el('div', 'explorer-head');
      const names = el('div');
      names.appendChild(el('div', 'explorer-name', meta.name));
      names.appendChild(el('div', 'explorer-provider', `${meta.provider} · ${meta.host} · ${meta.sizeClass}`));
      head.appendChild(names);
      const desc = describeImpact(short);
      const pill = el('span', 'grade-pill');
      paintGrade(pill, desc);
      pill.setAttribute('aria-label', `${desc.gradeLabel} at a short query`);
      head.appendChild(pill);
      card.appendChild(head);

      const stats = el('div', 'explorer-stats');
      const mkStat = (label, value) => {
        const s = el('div', 'explorer-stat');
        s.appendChild(el('span', 'stat-label', label));
        s.appendChild(el('span', 'stat-value', value));
        return s;
      };
      const whOf = (impact) => (impact.energy.range ? describeImpact(impact).rangeText : formatWh(impact.energy.wh));
      stats.appendChild(mkStat('Short query', whOf(short)));
      if (long) stats.appendChild(mkStat('Long query', whOf(long)));
      card.appendChild(stats);

      const chips = el('div', 'explorer-chips');
      if (desc.estimated) {
        for (const chip of estimateChips(desc)) chips.appendChild(chip);
      } else {
        const src = el('span', 'info-chip', meta.dataSource);
        src.dataset.kind = meta.dataSource;
        chips.appendChild(src);
      }
      if (meta.isReasoning) {
        const rc = el('span', 'info-chip', 'reasoning');
        rc.dataset.kind = 'reasoning';
        chips.appendChild(rc);
      }
      const anchor = providerAnchor(meta.id);
      if (anchor && typeof anchor.energy_wh === 'number') {
        const ac = el('span', 'info-chip', `${meta.provider}-reported: ${anchor.energy_wh} Wh`);
        ac.dataset.kind = 'anchor';
        if (anchor.label) ac.title = anchor.label;
        chips.appendChild(ac);
      }
      card.appendChild(chips);

      const actions = el('div', 'explorer-actions');
      const coachBtn = el('button', 'icon-btn', 'Coach');
      coachBtn.type = 'button';
      coachBtn.addEventListener('click', () => {
        state.modelId = meta.id;
        $('model-select').value = meta.id;
        syncReasoningControl();
        syncSuccessorBanner();
        updateCoach();
        $('coach').scrollIntoView({ behavior: 'smooth' });
        showToast(`Coach switched to ${meta.name}`);
      });

      const inCompare = state.compareIds.includes(meta.id);
      const cmpBtn = el('button', 'icon-btn explorer-compare-btn',
        inCompare ? 'In compare' : 'Compare');
      cmpBtn.type = 'button';
      cmpBtn.dataset.modelId = meta.id;
      cmpBtn.setAttribute('aria-pressed', String(inCompare));
      cmpBtn.addEventListener('click', () => {
        const changed = toggleCompareModel(meta.id);
        if (changed && state.compareIds.includes(meta.id)) {
          showToast(`${meta.name} added to Compare`, {
            label: 'View',
            onClick: () => $('compare').scrollIntoView({ behavior: 'smooth' })
          });
        }
      });

      const badgeBtn = el('button', 'icon-btn explorer-badge-btn', 'Copy badge');
      badgeBtn.type = 'button';
      badgeBtn.title = 'Copy static Markdown eco-label badge snippet';
      badgeBtn.addEventListener('click', async () => {
        const svgUrl = `https://moseskolleh.github.io/promptcoach/labels/${meta.id}.svg`;
        const md = `[![${meta.name} EcoPrompt grade](${svgUrl})](https://moseskolleh.github.io/promptcoach/#models)`;
        const ok = await copyToClipboard(md);
        showToast(ok ? `${meta.name} eco-label Markdown copied` : svgUrl, {
          label: 'Open SVG',
          onClick: () => window.open(`labels/${meta.id}.svg`, '_blank', 'noopener')
        });
      });

      actions.append(coachBtn, cmpBtn, badgeBtn);
      card.appendChild(actions);
      grid.appendChild(card);
    }
  }

  /* ============================ 8. Library ============================ */

  const LIBRARY_KEY = 'epc_library';
  let libraryParsed = { raw: null, items: [] };

  function readLibrary() {
    try {
      const raw = localStorage.getItem(LIBRARY_KEY);
      if (raw !== libraryParsed.raw) {
        const parsed = raw ? JSON.parse(raw) : [];
        libraryParsed = { raw, items: Array.isArray(parsed) ? parsed : [] };
      }
      return libraryParsed.items.slice();
    } catch (_err) {
      return [];
    }
  }

  function writeLibrary(items) {
    try {
      localStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
    } catch (_err) {
      showToast('Could not save — browser storage unavailable');
    }
  }

  function libraryInputs(it) {
    const legacyOut = it.tokens && typeof it.tokens === 'object' ? Number(it.tokens.output) : NaN;
    return cleanCoachInputs({
      modelId: it.modelId,
      region: it.region,
      effort: it.effort,
      outTokens: it.v === 2 ? it.outTokens : Math.round(legacyOut)
    });
  }

  function libraryEstimate(it) {
    const inputs = libraryInputs(it);
    const analysis = typeof it.text === 'string' ? EcoPromptCore.analyzePrompt(it.text) : null;
    const impact = inputs.modelId && analysis
      ? coachImpact(analysis, {
        ...inputs,
        ...effortFlags(inputs.effort),
        outTokens: inputs.outTokens || analysis.outputEstimate.estimated
      })
      : null;
    return { inputs, impact };
  }

  function saveLibraryEntry(title) {
    const items = readLibrary();
    items.push({
      v: 2,
      id: `epc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      title: title || 'Untitled prompt',
      text: $('prompt-input').value,
      modelId: state.modelId,
      region: state.regionKey,
      effort: state.reasoningEffort,
      outTokens: state.outputTouched ? state.outputTokens : null,
      ts: Date.now()
    });
    writeLibrary(items);
    renderLibrary();
    showToast('Saved to your library', { label: 'View', onClick: () => followFragment('library') });
  }

  const libraryCards = new Map();

  function buildLibraryCard(it, inputs, impact) {
    const card = el('article', 'library-item');
    const desc = impact ? describeImpact(impact) : null;

    const head = el('div', 'library-item-head');
    head.appendChild(el('span', 'library-item-title', it.title || 'Untitled prompt'));
    const pill = el('span', 'grade-pill', desc ? desc.gradeText : '?');
    if (desc) paintGrade(pill, desc);
    else pill.setAttribute('aria-label', 'Eco-grade unknown');
    head.appendChild(pill);
    card.appendChild(head);

    card.appendChild(el('p', 'library-item-text', it.text || ''));

    const model = state.engine.getModel(it.modelId);
    const meta = el('div', 'library-item-meta');
    const modelLabel = model
      ? (model.status === 'current' ? model.name : `${model.name} (older model)`)
      : (it.modelId ? `${it.modelId} (not in catalog)` : 'no model');
    meta.appendChild(el('span', null, modelLabel));
    if (desc) {
      const span = el('span', null, desc.estimated ? `${desc.rangeText} · ${desc.methodChip}` : formatWh(impact.energy.wh));
      span.title = "Re-estimated with today's model catalog";
      meta.appendChild(span);
    }
    if (inputs.region !== 'default') {
      const region = state.engine.listRegions().find((r) => r.key === inputs.region);
      meta.appendChild(el('span', null, `grid: ${region ? region.name : inputs.region}`));
    }
    if (impact && impact.model.isReasoning && inputs.effort) {
      const opt = EcoPromptCore.effortOptions(state.engine.getModel(impact.model.id)).find((o) => o.level === inputs.effort);
      meta.appendChild(el('span', null, `${opt ? opt.label : inputs.effort} effort`));
    }
    if (impact) {
      meta.appendChild(el('span', null, `${impact.tokens.input} in / ${impact.tokens.output} out tok`));
    }
    if (it.ts) {
      meta.appendChild(el('span', null, new Date(it.ts).toLocaleDateString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric'
      })));
    }
    card.appendChild(meta);

    const actions = el('div', 'library-item-actions');
    const openBtn = el('button', 'icon-btn', 'Open in coach');
    openBtn.type = 'button';
    openBtn.addEventListener('click', () => {
      openInCoach(it.text || '', inputs);
      showToast('Opened in the coach');
    });
    const copyBtn = el('button', 'icon-btn', 'Copy');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', async () => {
      const ok = await copyToClipboard(it.text || '');
      showToast(ok ? 'Prompt copied' : 'Copy failed — clipboard unavailable');
    });
    const delBtn = el('button', 'icon-btn danger', 'Delete');
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => {
      const before = readLibrary();
      writeLibrary(before.filter((x) => x.id !== it.id));
      renderLibrary();
      showToast('Prompt deleted', {
        label: 'Undo',
        onClick: () => {
          writeLibrary(before);
          renderLibrary();
          showToast('Prompt restored');
        }
      });
    });
    actions.append(openBtn, copyBtn, delBtn);
    card.appendChild(actions);

    return card;
  }

  function libraryCard(it, key) {
    const sig = JSON.stringify(it);
    let entry = libraryCards.get(key);
    if (!entry || entry.sig !== sig) {
      const { inputs, impact } = libraryEstimate(it);
      entry = { it, sig, impact, node: buildLibraryCard(it, inputs, impact) };
      libraryCards.set(key, entry);
    }
    return entry;
  }

  let libraryNoMatch = null;

  function renderLibrary() {
    const listEl = $('library-list');
    const emptyEl = $('library-empty');
    const navCount = $('nav-library-count');

    const all = readLibrary();
    navCount.textContent = String(all.length);
    navCount.classList.toggle('hidden', all.length === 0);
    emptyEl.classList.toggle('hidden', all.length > 0);

    const seen = new Map();
    const cards = all.map((it) => {
      const base = typeof it.id === 'string' ? it.id : JSON.stringify(it);
      seen.set(base, (seen.get(base) || 0) + 1);
      return libraryCard(it, `${base}#${seen.get(base)}`);
    });
    const live = new Set(cards);
    for (const [key, entry] of libraryCards) {
      if (!live.has(entry)) libraryCards.delete(key);
    }

    const q = state.librarySearch.trim().toLowerCase();
    const items = cards.filter(({ it }) => !q ||
      String(it.title || '').toLowerCase().includes(q) ||
      String(it.text || '').toLowerCase().includes(q));

    const wh = (x) => (x.impact ? x.impact.energy.wh : Infinity);
    const sorters = {
      'date-desc': (a, b) => (b.it.ts || 0) - (a.it.ts || 0),
      'date-asc': (a, b) => (a.it.ts || 0) - (b.it.ts || 0),
      'energy-asc': (a, b) => wh(a) - wh(b),
      'energy-desc': (a, b) => wh(b) - wh(a)
    };
    items.sort(sorters[state.librarySort] || sorters['date-desc']);

    if (!items.length && all.length > 0) {
      if (!libraryNoMatch) libraryNoMatch = el('p', 'explorer-note', 'No saved prompts match your search.');
      syncChildren(listEl, [libraryNoMatch]);
      return;
    }
    syncChildren(listEl, items.map((x) => x.node));
  }

  function exportLibrary() {
    const items = readLibrary();
    if (!items.length) {
      showToast('Nothing to export yet');
      return;
    }
    const blob = new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ecoprompt-library-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast('Library exported');
  }

  function importLibrary(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const incoming = JSON.parse(String(reader.result));
        if (!Array.isArray(incoming)) throw new Error('not an array');
        const existing = readLibrary();
        const seen = new Set(existing.map((x) => x.id));
        let added = 0;
        for (const it of incoming) {
          if (!it || typeof it !== 'object' || typeof it.text !== 'string') continue;
          const inputs = libraryInputs(it);
          const entry = {
            v: 2,
            id: typeof it.id === 'string' && !seen.has(it.id)
              ? it.id
              : `epc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            title: typeof it.title === 'string' ? it.title.slice(0, 80) : 'Imported prompt',
            text: it.text,
            modelId: inputs.modelId || (typeof it.modelId === 'string' ? it.modelId.slice(0, 80) : ''),
            region: inputs.region,
            effort: inputs.effort,
            outTokens: inputs.outTokens,
            ts: Number(it.ts) || Date.now()
          };
          seen.add(entry.id);
          existing.push(entry);
          added++;
        }
        writeLibrary(existing);
        renderLibrary();
        showToast(added ? `Imported ${added} prompt${added === 1 ? '' : 's'}` : 'No valid prompts in that file');
      } catch (_err) {
        showToast('Import failed — not a valid library JSON file');
      }
    };
    reader.readAsText(file);
  }

  function initLibrary() {
    renderLibrary();

    $('library-search').addEventListener('input', debounce((e) => {
      state.librarySearch = e.target.value;
      renderLibrary();
    }, 150));

    $('library-sort').addEventListener('change', (e) => {
      state.librarySort = e.target.value;
      renderLibrary();
    });

    $('library-export').addEventListener('click', exportLibrary);
    $('library-import').addEventListener('click', () => $('library-import-file').click());
    $('library-import-file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importLibrary(file);
      e.target.value = '';
    });
  }

  /* ==================== 8b. Teams & Personal History Rollup ==================== */

  function renderTeamRollup() {
    const emptyEl = $('team-empty');
    const dashEl = $('team-dashboard');
    const clearBtn = $('team-clear-btn');
    const csvBtn = $('team-export-csv-btn');
    const pngBtn = $('team-export-png-btn');

    if (!state.teamFiles.length) {
      emptyEl.classList.remove('hidden');
      dashEl.classList.add('hidden');
      clearBtn.classList.add('hidden');
      csvBtn.classList.add('hidden');
      pngBtn.classList.add('hidden');
      return;
    }

    const merged = EcoPromptCore.mergeTeamFiles(state.teamFiles);
    emptyEl.classList.add('hidden');
    dashEl.classList.remove('hidden');
    clearBtn.classList.remove('hidden');
    csvBtn.classList.remove('hidden');
    pngBtn.classList.remove('hidden');

    const spanText = merged.fromDate && merged.toDate
      ? (merged.fromDate === merged.toDate ? merged.fromDate : `${merged.fromDate} → ${merged.toDate}`)
      : 'all dates';
    const modeLabel = merged.contributors === 1
      ? `Personal history mode (1 file · ${spanText})`
      : `Team rollup (${merged.contributors} contributors · ${spanText})`;
    const invalidHashes = state.teamFiles.filter((f) => f.hashValid === false).length;
    const hashNote = invalidHashes
      ? ` · ⚠️ ${invalidHashes} file(s) had a modified content hash`
      : ' · ✓ SHA-256 content hashes verified';
    const narrative = teamNarrative(merged);
    const savingsNote = merged.savingsWh > 0
      ? ` · 🌱 Avoided ${state.conv.energy(merged.savingsWh).primary}`
      : '';

    $('team-summary-text').textContent = `${modeLabel}${hashNote}${savingsNote} — ${narrative.sentence}`;
    $('team-stat-queries').textContent = EcoPromptCore.formatCount(merged.totals.queries);
    $('team-stat-queries-sub').textContent = `${merged.activeDays} active ${merged.activeDays === 1 ? 'day' : 'days'}`;
    $('team-stat-energy').textContent = narrative.energy.primary;
    $('team-stat-energy-sub').textContent = narrative.energy.secondary;
    $('team-stat-water').textContent = narrative.water.primary;
    $('team-stat-water-sub').textContent = narrative.water.secondary;
    $('team-stat-carbon').textContent = narrative.carbon.primary;
    $('team-stat-carbon-sub').textContent = narrative.carbon.secondary;

    const gradeWrap = $('team-grade-bars');
    clearChildren(gradeWrap);
    const totalGraded = Math.max(1, Object.values(merged.byGrade).reduce((a, b) => a + b, 0));
    for (const g of ['A', 'B', 'C', 'D', 'E']) {
      const count = merged.byGrade[g] || 0;
      const pct = Math.round((count / totalGraded) * 100);
      const row = el('div', 'team-grade-row');
      const pill = el('span', 'grade-pill', g);
      pill.dataset.grade = g;
      const track = el('div', 'team-bar-track');
      const fill = el('div', 'team-bar-fill');
      fill.style.width = `${count ? Math.max(4, pct) : 0}%`;
      fill.dataset.grade = g;
      track.appendChild(fill);
      const val = el('span', 'team-grade-val', `${EcoPromptCore.formatCount(count)} (${pct}%)`);
      row.append(pill, track, val);
      gradeWrap.appendChild(row);
    }

    const famList = $('team-family-list');
    clearChildren(famList);
    const families = Object.entries(merged.byFamily).sort((a, b) => b[1].energyWh - a[1].energyWh);
    if (!families.length) {
      famList.appendChild(el('li', 'explorer-note', 'No family breakdown recorded.'));
    } else {
      for (const [fam, v] of families) {
        const li = el('li', 'team-family-item');
        li.append(
          el('strong', null, fam),
          el('span', 'team-family-meta',
            `${EcoPromptCore.formatCount(v.queries)} queries · ${formatWh(v.energyWh)} · ${formatMl(v.waterMl)} · ${formatG(v.carbonG)}`)
        );
        famList.appendChild(li);
      }
    }

    const noteEl = $('team-contributors-note');
    const tableWrap = $('team-contributors-wrap');
    const tbody = $('team-contributors-tbody');
    clearChildren(tbody);

    if (!merged.perContributor) {
      tableWrap.classList.add('hidden');
      noteEl.textContent =
        `Per-member rows are hidden below ${EcoPromptCore.TEAM_MIN_CONTRIBUTORS} contributors ` +
        `(${merged.contributors}/${EcoPromptCore.TEAM_MIN_CONTRIBUTORS} loaded) so small teams never single anyone out.`;
    } else {
      noteEl.textContent =
        `${merged.contributors} anonymous contributor summaries merged (calendar-day granularity, zero prompt text).`;
      for (const m of merged.perContributor) {
        const tr = document.createElement('tr');
        tr.append(
          el('td', null, m.label),
          el('td', null, EcoPromptCore.formatCount(m.queries)),
          el('td', null, String(m.activeDays)),
          el('td', null, formatWh(m.energyWh)),
          el('td', null, formatMl(m.waterMl)),
          el('td', null, formatG(m.carbonG))
        );
        tbody.appendChild(tr);
      }
      tableWrap.classList.remove('hidden');
    }
  }

  async function loadTeamJsonFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let added = 0;
    for (const file of files) {
      try {
        const text = await file.text();
        const raw = JSON.parse(text);
        const parsed = EcoPromptCore.parseTeamOrHistoryFile(raw);
        if (parsed) {
          state.teamFiles.push(parsed);
          added += 1;
        }
      } catch (_err) {
        /* skip invalid file */
      }
    }
    renderTeamRollup();
    showToast(added
      ? `Loaded ${added} summary ${added === 1 ? 'file' : 'files'}`
      : 'No valid EcoPrompt team or history JSON found');
  }
  window.loadTeamJsonFiles = loadTeamJsonFiles;

  function exportTeamCsv() {
    if (!state.teamFiles.length) return;
    const merged = EcoPromptCore.mergeTeamFiles(state.teamFiles);
    const csv = EcoPromptCore.teamReportToCsv(merged);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ecoprompt-rollup-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('Rollup CSV exported');
  }

  /** "Your team's 480 queries used …", or "Your 120 queries across your history used …" for one file. */
  function teamNarrative(merged) {
    return merged.contributors === 1
      ? state.conv.forTotals(merged.totals, 'across your history')
      : state.conv.forTotals(merged.totals, null, { team: true });
  }

  function exportTeamPng() {
    if (!state.teamFiles.length || !EcoPromptCore.drawRecapCard) return;
    const merged = EcoPromptCore.mergeTeamFiles(state.teamFiles);
    const narrative = teamNarrative(merged);
    const canvas = document.createElement('canvas');
    EcoPromptCore.drawRecapCard(canvas, {
      title: merged.contributors === 1 ? 'Personal AI Footprint Recap' : `Team AI Footprint (${merged.contributors} members)`,
      subtitle: narrative.sentence,
      fromDate: merged.fromDate,
      toDate: merged.toDate,
      contributors: merged.contributors,
      queries: merged.totals.queries,
      energyPrimary: narrative.energy.primary,
      energySecondary: narrative.energy.secondary,
      waterPrimary: narrative.water.primary,
      waterSecondary: narrative.water.secondary,
      carbonPrimary: narrative.carbon.primary,
      carbonSecondary: narrative.carbon.secondary,
      savingsLine: merged.savingsWh > 0 ? `Avoided ${state.conv.energy(merged.savingsWh).primary} (${formatWh(merged.savingsWh)})` : ''
    });
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ecoprompt-recap-${new Date().toISOString().slice(0, 10)}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Recap PNG saved');
    }, 'image/png');
  }

  function initTeams() {
    const dropzone = $('team-dropzone');
    const input = $('team-files-input');
    $('team-drop-btn').addEventListener('click', () => input.click());
    input.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length) loadTeamJsonFiles(e.target.files);
      e.target.value = '';
    });
    $('team-clear-btn').addEventListener('click', () => {
      state.teamFiles = [];
      renderTeamRollup();
    });
    $('team-export-csv-btn').addEventListener('click', exportTeamCsv);
    $('team-export-png-btn').addEventListener('click', exportTeamPng);

    for (const ev of ['dragenter', 'dragover']) {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
    }
    for (const ev of ['dragleave', 'drop']) {
      dropzone.addEventListener(ev, (e) => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
      });
    }
    dropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        loadTeamJsonFiles(e.dataTransfer.files);
      }
    });
    renderTeamRollup();
  }

  /* ============================ 9. Modal + toast ============================ */

  let toastTimer = null;
  function showToast(message, action) {
    const toast = $('toast');
    clearChildren(toast);
    toast.appendChild(document.createTextNode(message));
    if (action) {
      const btn = el('button', 'toast-action', action.label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        toast.classList.remove('show');
        action.onClick();
      });
      toast.appendChild(btn);
    }
    toast.classList.add('show');
    toastDuration = action ? 8000 : 3000;
    armToastTimer();
  }

  let toastDuration = 3000;

  function armToastTimer() {
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), toastDuration);
  }

  /** A toast with an action stays while the pointer or focus is on it. */
  function initToastHold() {
    const toast = $('toast');
    const hold = () => clearTimeout(toastTimer);
    const release = () => {
      if (toast.classList.contains('show') && !toast.matches(':hover') && !toast.contains(document.activeElement)) armToastTimer();
    };
    toast.addEventListener('mouseenter', hold);
    toast.addEventListener('focusin', hold);
    toast.addEventListener('mouseleave', release);
    toast.addEventListener('focusout', () => setTimeout(release, 0));
  }

  function openSaveModal() {
    const text = $('prompt-input').value.trim();
    const auto = text.slice(0, 40) + (text.length > 40 ? '…' : '');
    $('save-title-input').value = auto;
    $('save-modal').classList.remove('hidden');
    $('save-title-input').focus();
    $('save-title-input').select();
  }

  function closeSaveModal() {
    $('save-modal').classList.add('hidden');
    $('save-library-btn').focus();
  }

  function initModal() {
    $('save-modal-cancel').addEventListener('click', closeSaveModal);
    $('save-modal-confirm').addEventListener('click', () => {
      saveLibraryEntry($('save-title-input').value.trim());
      closeSaveModal();
    });
    $('save-title-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveLibraryEntry($('save-title-input').value.trim());
        closeSaveModal();
      }
    });
    $('save-modal').addEventListener('click', (e) => {
      if (e.target === $('save-modal')) closeSaveModal();
    });
    document.addEventListener('keydown', (e) => {
      const modal = $('save-modal');
      if (modal.classList.contains('hidden')) return;
      if (e.key === 'Escape') {
        closeSaveModal();
        return;
      }
      if (e.key === 'Tab') {
        const focusable = Array.from(modal.querySelectorAll('input, button:not([disabled])'));
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  /* ============================ 10. Nav + scroll-spy + init ============================ */

  function initNav() {
    const burger = $('nav-burger');
    const links = $('nav-links');
    const setMenu = (open, { focusBurger = false } = {}) => {
      links.classList.toggle('open', open);
      burger.setAttribute('aria-expanded', String(open));
      burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
      if (open) {
        // The links come before the burger in the page, so Tab from the
        // burger would skip them: move focus into the menu.
        const first = links.querySelector('a, button');
        if (first) first.focus();
      } else if (focusBurger) {
        burger.focus();
      }
    };
    burger.addEventListener('click', () => setMenu(!links.classList.contains('open')));
    links.addEventListener('click', (e) => {
      if (e.target.closest('a')) setMenu(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && links.classList.contains('open')) setMenu(false, { focusBurger: true });
    });
    document.addEventListener('click', (e) => {
      if (links.classList.contains('open') && !links.contains(e.target) && !burger.contains(e.target)) setMenu(false);
    });

    if (!('IntersectionObserver' in window)) return;
    const navItems = new Map();
    links.querySelectorAll('a[data-nav-section]').forEach((a) => {
      navItems.set(a.dataset.navSection, a);
    });
    const visible = new Set();
    const sectionIds = ['coach', 'compare', 'models', 'library', 'teams', 'methodology'];

    const spy = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target.id);
        else visible.delete(entry.target.id);
      }
      const activeId = sectionIds.find((id) => visible.has(id)) || null;
      for (const [id, link] of navItems) {
        if (id === activeId) link.setAttribute('aria-current', 'true');
        else link.removeAttribute('aria-current');
      }
    }, { rootMargin: '-20% 0px -60% 0px' });

    for (const id of sectionIds) {
      const sec = document.getElementById(id);
      if (sec) spy.observe(sec);
    }
  }

  async function boot() {
    $('app-loading').classList.remove('hidden');
    $('app-error').classList.add('hidden');
    $('app-main').classList.add('hidden');
    try {
      await loadData();
    } catch (err) {
      $('app-loading').classList.add('hidden');
      $('app-error').classList.remove('hidden');
      $('app-error-detail').textContent =
        `The bundled engine could not initialize (${err && err.message ? err.message : 'unknown error'}).`;
      return;
    }
    $('app-loading').classList.add('hidden');
    $('app-main').classList.remove('hidden');

    if (!state.compareIds.length || state.compareIds.some((id) => !state.engine.getModel(id))) {
      state.compareIds = defaultCompareIds();
    }
    initDemoStrip();
    initCoach();
    initCompare();
    initExplorerToolbar();
    renderExplorer();
    initLibrary();
    initTeams();
    if (!applySharedLink()) updateCoach();
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* non-fatal in restricted contexts */
    });
  }

  function init() {
    initNav();
    initToastHold();
    initModal();
    registerServiceWorker();
    $('retry-load').addEventListener('click', boot);
    window.addEventListener('hashchange', () => {
      if (state.engine) applySharedLink();
    });
    boot();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
