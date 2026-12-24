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

  /**
   * Scroll an element into view, smoothly unless the reader asked for
   * reduced motion: CSS scroll-behavior does not reach scrollIntoView's
   * own behavior option, so every scroll the app starts goes through here.
   */
  function scrollToEl(node, opts = {}) {
    if (!node) return;
    const reduce = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    node.scrollIntoView({ ...opts, behavior: reduce ? 'auto' : 'smooth' });
  }

  function debounce(fn, ms) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  // Core's figure helpers. Bound again once the bundle has run (loadData),
  // so "Try again" after a failed load brings them in too.
  let {
    formatWh,
    formatMl,
    formatG,
    describeImpact,
    savingClaim,
    savingPhrase
  } = window.EcoPromptCore || {};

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

  /** A sentence's first letter in capitals: "most likely…" leads a line. */
  function capitalize(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
  }

  /* ============================ 2. State ============================ */

  const state = {
    engine: null,
    conv: null,
    modelsRaw: null,

    // Read from core once loaded; a missing bundle is reported by boot().
    modelId: window.EcoPromptCore ? window.EcoPromptCore.DEFAULT_MODEL_ID : null,
    regionKey: 'default',
    // The effort the coach's model is priced at: null = its own default
    // (the rule every view uses), else a level it offers (storedEffort).
    reasoningEffort: null,
    // The level the user picked (a segment, a tip, a link), null for none.
    // It outlives a model that doesn't offer it: a model switch, from the
    // select, a tip or the Explorer, keeps it where the new model offers it,
    // else prices the new model at its default (core effortFor), and
    // Compare and the model list price every model that way.
    wantedEffort: null,
    outputTokens: 300,
    outputTouched: false,
    analysis: null,
    impact: null,
    // The coach's everyday figures for state.impact (coachRelatable).
    coachRel: null,

    compareIds: [],
    // True once the user picks Compare's models (chips, a preset, the
    // explorer); until then Compare follows the coach's model.
    compareEdited: false,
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
    explorerShowAll: false,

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
    if (!window.EcoPromptCore || !EcoPromptCore.createBundledEngine) throw new Error('vendor/core.bundle.js did not load');
    ({ formatWh, formatMl, formatG, describeImpact, savingClaim, savingPhrase } = EcoPromptCore);
    const { engine, converters } = EcoPromptCore.createBundledEngine();
    state.modelsRaw = EcoPromptCore.data.models;
    referenceImpactCache.clear();
    selectGradeCache.clear();
    state.engine = engine;
    state.conv = converters;
    // A load that failed first and worked on "Try again" read no default
    // model when the page started (the bundle was missing then): start on
    // the same model a normal load does, not on the first in the list.
    if (!state.modelId || !engine.getModel(state.modelId)) state.modelId = EcoPromptCore.DEFAULT_MODEL_ID;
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

  // The coach tip's model when Compare's first view leaves it out (set by
  // defaultCompareIds): { model, wide }, else null.
  let compareTipLeftOut = null;

  /**
   * Compare's own set while it follows the coach: the coach's model; the
   * greener model the coach's tip would offer for this prompt (core
   * greenerModel), or else the lowest-energy model likely below it; and one
   * frontier peer, a large model from another provider. The peer is a
   * well-known frontier model (priced by tier, as the big closed labs' are)
   * where one fits, and never one whose range spans three grades or more at
   * a short query: it would overlap everything, let the first banner claim
   * nothing, and stretch a column past every everyday unit. Of those, the
   * peer is the one that leaves the most columns in everyday units beside
   * the other two, the closest to the coach model's estimate among equals.
   * The greener model is the tip's own unless a narrower one (under three
   * grades, as its row will show it) keeps more columns in everyday units;
   * then the tip's model is left out and Compare says so
   * (compareTipLeftOut, syncCompareTipNote).
   */
  function defaultCompareIds() {
    compareTipLeftOut = null;
    const coachId = state.modelId;
    const coach = state.engine.getModel(coachId);
    if (!coach) return balancedTrioIds();
    const q = EcoPromptCore.QUICK_QUERY;
    const inputs = state.analysis
      ? coachInputs(state.analysis)
      // With no prompt, a short query, priced as coachInputs prices one:
      // the greener model at the picked level where it offers it.
      : { modelId: coachId, inTokens: q.inTokens, outTokens: q.outTokens, ...effortInputs(), carriedEffort: state.wantedEffort, region: state.regionKey };
    const likely = (id) => describeImpact(shortQueryImpact(id)).likelyWh || shortQueryImpact(id).energy.wh;
    // A model's grade span as Compare's row will show it: at these inputs,
    // at the effort picking it would leave it on.
    const optionsFor = EcoPromptCore.compareOptionsFor({ ...inputs, ...effortFlags(state.wantedEffort) });
    const narrow = (m) => {
      const impact = state.engine.estimateImpact({
        modelId: m.id, inputTokens: inputs.inTokens, outputTokens: inputs.outTokens, options: optionsFor(state.engine.getModel(m.id))
      });
      return !!impact && describeImpact(impact).gradeSpan.length < 3;
    };
    const coachWh = likely(coachId);
    // The frontier peers a set with `alt` may take, closest to the coach
    // model's short-query estimate first.
    const peersFor = (alt) => {
      const peers = state.engine.listModels()
        .filter((m) => m.sizeClass === 'Large' && m.id !== coachId && m.provider !== coach.provider && (!alt || m.id !== alt.id))
        .filter((m) => describeImpact(shortQueryImpact(m.id)).gradeSpan.length < 3);
      const byTier = peers.filter((m) => {
        const record = state.engine.getModel(m.id);
        return !record.estimate || record.estimate.method === 'tier';
      });
      return (byTier.length ? byTier : peers)
        .map((m) => ({ m, gap: Math.abs(Math.log(likely(m.id) / coachWh)) }))
        .sort((a, b) => a.gap - b.gap || (alt && a.m.provider === alt.provider) - (alt && b.m.provider === alt.provider))
        .map((x) => x.m);
    };
    const filled = (ids) => {
      for (const id of balancedTrioIds()) {
        if (ids.length >= 3) break;
        if (!ids.includes(id)) ids.push(id);
      }
      return ids;
    };
    // How many of a set's columns, as Compare will price it, read in
    // everyday units (0 to 3).
    const everydayColumns = (ids) => {
      const cmp = state.engine.compareModels({ modelIds: ids, inputTokens: inputs.inTokens, outputTokens: inputs.outTokens, optionsFor });
      const rels = state.conv.forImpacts(cmp.results);
      return ['energy', 'water', 'carbon'].filter((k) => rels.every((r) => r && r[k].everyday)).length;
    };
    // The set for a greener model `alt`, with the peer that keeps the most
    // columns in everyday units: { ids, everyday }.
    const setFor = (alt) => {
      let best = null;
      for (const peer of peersFor(alt)) {
        const ids = filled([...new Set([coachId, alt && alt.id, peer.id].filter(Boolean))]);
        const everyday = everydayColumns(ids);
        if (!best || everyday > best.everyday) best = { ids, everyday };
        if (everyday === 3) break;
      }
      if (best) return best;
      const ids = filled([...new Set([coachId, alt && alt.id].filter(Boolean))]);
      return { ids, everyday: everydayColumns(ids) };
    };
    // The tip's model (greenerModel, as the tip and the right-size banner
    // call it), so the tip and Compare name the same switch.
    const tip = EcoPromptCore.greenerModel(state.engine, inputs);
    const tipSet = tip ? setFor(tip.model) : null;
    if (tipSet && tipSet.everyday === 3) return tipSet.ids;
    // The narrow pick: the greener model the tip would offer among models
    // under three grades, else, when no model is clearly greener (the
    // ranges overlap), the lowest-energy narrow one likely below the
    // coach's, so the set still shows the low end. One whose set reads in
    // Wh, mL and g in every column gives way to the next, a few times at
    // most; if none keeps an everyday unit, the first stands.
    const rejected = new Set();
    let pick = null;
    for (let tries = 0; tries < 3; tries++) {
      const accept = (m) => !rejected.has(m.id) && narrow(m);
      const greener = EcoPromptCore.greenerModel(state.engine, inputs, undefined, accept);
      const alt = greener
        ? greener.model
        : modelsByShortQuery((m) => m.sizeClass !== 'Nano' && m.id !== coachId && accept(m)).find((m) => likely(m.id) < coachWh);
      if (!alt) break;
      const next = tip && alt.id === tip.model.id ? tipSet : setFor(alt);
      if (!pick || next.everyday > 0) pick = next;
      if (next.everyday > 0) break;
      rejected.add(alt.id);
    }
    // The tip's model stays unless the narrow pick keeps more columns in
    // everyday units; then Compare names the tip it leaves out.
    if (tipSet && (!pick || tipSet.everyday >= pick.everyday)) return tipSet.ids;
    if (tip && pick) {
      compareTipLeftOut = { model: tip.model, wide: !narrow(tip.model), sameProvider: tip.model.provider === coach.provider };
      return pick.ids;
    }
    return (pick || setFor(null)).ids;
  }

  function balancedTrioIds() {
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

  /**
   * The hero's rotating facts: what providers measured for questions people
   * know (ChatGPT, Gemini), next to one estimate for a long answer from a
   * model that always thinks first, each in an everyday unit.
   */
  function buildDemoFacts() {
    const engine = state.engine;
    const conv = state.conv;
    const facts = [];
    const measured = EcoPromptCore.PROVIDER_MEASUREMENTS || [];
    const openai = measured.find((m) => m.provider === 'OpenAI');
    const google = measured.find((m) => m.provider === 'Google');
    const everyday = (wh) => conv.energy(wh).primary;

    // Measured figures read as their reports give them ("0.33 Wh").
    if (openai) {
      const med = openai.energyWh.median;
      facts.push({
        badge: 'MEASURED',
        text: `A typical ChatGPT question: ${med} Wh (OpenAI's measured median, ${openai.period}) ≈ ${everyday(med)}.`
      });
    }

    // A long answer (1,200 tokens, about 900 words) from a large model that
    // always thinks first; a familiar one where the catalog has it.
    const thinkers = engine.listModels().filter((m) => m.thinking === 'always' && m.sizeClass === 'Large');
    const thinker = thinkers.find((m) => /\bOpus\b/.test(m.name)) || thinkers[0] || firstThinker(engine.listModels());
    const long = thinker && engine.estimateImpact(EcoPromptCore.impactRequest({ modelId: thinker.id, inTokens: 200, outTokens: 1200 }));
    if (long) {
      const r = long.energy.range;
      const wh = r && r.highWh !== null && r.highWh !== undefined
        ? EcoPromptCore.formatWhRange(r.lowWh, r.highWh)
        : formatWh(long.energy.wh);
      const unit = r && r.highWh !== null && r.highWh !== undefined
        ? conv.energyRange(r.lowWh, r.highWh).primary
        : everyday(long.energy.wh);
      facts.push({
        badge: 'ESTIMATE',
        text: `A long answer (about 900 words) from ${long.model.name}, which always thinks first: ${wh} ≈ ${unit}.`
      });
    }

    if (google) {
      const med = google.energyWh.median;
      facts.push({
        badge: 'MEASURED',
        text: `A typical Gemini prompt: ${med} Wh (Google's measured median, ${google.period}) ≈ ${everyday(med)}.`
      });
    }

    // A day of use adds up at the average, not the median: long,
    // reasoning-heavy jobs pull the total up (the hero says so above).
    if (openai && Number.isFinite(openai.energyWh.mean)) {
      const mean = openai.energyWh.mean;
      const day = mean * 25;
      facts.push({
        badge: '25 A DAY',
        text: `25 ChatGPT questions a day at OpenAI's measured average (${mean} Wh): ${formatWh(day)} ≈ ${everyday(day)}.`
      });
    }

    return facts;
  }

  function initDemoStrip() {
    const facts = buildDemoFacts();
    if (!facts.length) return;
    const textEl = $('demo-fact-text');
    const emojiEl = $('demo-fact-emoji');
    const factEl = $('demo-fact');
    const dotsEl = $('demo-dots');
    const pauseBtn = $('demo-pause-btn');
    clearChildren(dotsEl);

    let i = 0;
    const reducedMotion = Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    let paused = reducedMotion;

    const fill = (fact) => {
      emojiEl.textContent = fact.badge;
      textEl.textContent = fact.text;
    };

    // Hold the card at its tallest fact, so the rotation never moves the
    // page below it; measured again whenever the card's width changes.
    const reserveHeight = () => {
      factEl.style.minHeight = '';
      let tallest = 0;
      for (const fact of facts) {
        fill(fact);
        tallest = Math.max(tallest, factEl.getBoundingClientRect().height);
      }
      fill(facts[i]);
      if (tallest > 0) factEl.style.minHeight = `${Math.ceil(tallest)}px`;
    };

    const show = (idx) => {
      i = idx;
      fill(facts[idx]);
      Array.from(dotsEl.children).forEach((d, j) => {
        d.classList.toggle('active', j === idx);
        d.setAttribute('aria-pressed', String(j === idx));
      });
      if (!reducedMotion) {
        factEl.classList.remove('fact-swap');
        void factEl.offsetWidth;
        factEl.classList.add('fact-swap');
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
      $('demo-pause-icon').setAttribute('href', paused ? '#i-play' : '#i-pause');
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
      dot.setAttribute('aria-label', `Show fact ${idx + 1}: ${f.badge.toLowerCase()}`);
      dot.addEventListener('click', () => {
        show(idx);
        syncTimer();
      });
      dotsEl.appendChild(dot);
    });

    reserveHeight();
    if ('ResizeObserver' in window && !factEl.dataset.observed) {
      factEl.dataset.observed = 'true';
      let lastWidth = factEl.getBoundingClientRect().width;
      new ResizeObserver(debounce(() => {
        const w = factEl.getBoundingClientRect().width;
        if (Math.abs(w - lastWidth) < 1) return;
        lastWidth = w;
        reserveHeight();
      }, 120)).observe(factEl);
    }
    show(0);
    syncTimer();
  }

  /* ============================ 5. Coach ============================ */

  // A model's grade at a short query as the model select shows it: at the
  // effort picking it would leave it on (core quickGrades: the picked level
  // where it offers it, else its default), so the label is the grade the
  // coach then shows. Kept per picked level.
  const selectGradeCache = new Map();

  function selectGrade(modelId) {
    const key = `${state.wantedEffort || ''}|${modelId}`;
    if (!selectGradeCache.has(key)) {
      const grades = EcoPromptCore.quickGrades(state.engine, [{ id: modelId }], { effort: state.wantedEffort || undefined });
      selectGradeCache.set(key, grades[modelId]);
    }
    return selectGradeCache.get(key);
  }

  /** The select's labels and the note under it, after the picked level changes. */
  function syncModelSelectGrades() {
    for (const opt of $('model-select').options) {
      const m = state.engine.getModel(opt.value);
      const desc = m && selectGrade(m.id);
      if (m) opt.textContent = `${m.name} · ${desc ? desc.gradeText : '?'}`;
    }
    syncModelGradeNote();
  }

  /**
   * Under the model select, the selected model's grade at a short query:
   * the grade it most likely gets and the other end of its range ("Most
   * likely E at a short query, from D"), so a range never reads as one grade.
   */
  function syncModelGradeNote() {
    const desc = selectGrade(state.modelId);
    const note = $('model-grade-note');
    if (!desc) {
      note.classList.add('hidden');
      return;
    }
    paintGrade($('model-grade-pill'), desc);
    let text = 'at a short query';
    if (desc.gradeSpan.length >= 2 && desc.likelyWh !== null) {
      const likely = state.engine.gradeFor(desc.likelyWh).grade;
      text = likely === desc.gradeHigh
        ? `most likely ${likely} at a short query, from ${desc.gradeLow}`
        : `most likely ${likely} at a short query, up to ${desc.gradeHigh}`;
    }
    $('model-grade-text').textContent = capitalize(text);
    note.classList.remove('hidden');
  }

  function populateModelSelect() {
    const select = $('model-select');
    clearChildren(select);
    const models = state.engine.listModels();
    const groups = EcoPromptCore.providerGroups(models);
    // Name and the grades a short query spans, "Claude Opus 5.6 · D–E":
    // short enough that the closed select shows the grade at every width.
    // The selected model's likeliest grade is said under the select
    // (syncModelGradeNote).
    const option = (m) => {
      const desc = selectGrade(m.id);
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.name} · ${desc ? desc.gradeText : '?'}`;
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

  // Everything under the model select that follows the model: its grade
  // note, and the banner for an older model.
  function syncSuccessorBanner() {
    syncModelGradeNote();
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
    state.compareEdited = true;
    state.compareIds = [state.modelId, successorId];
    renderCompareChips();
    // A hand-picked pair: Compare no longer follows the coach, and says so.
    syncCompareContextBar();
    if (isPhoneLayout()) showCompareFindings();
    else {
      renderCompare();
      scrollToEl($('compare'));
    }
  }

  function isPhoneLayout() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 760px)').matches);
  }

  /**
   * On a phone, Compare's controls (its context bar, presets, picker and
   * sliders) fill the first screen, so an entry point that opens Compare on
   * something ("Compare this prompt", "Compare with <successor>") lands on
   * what it found: the savings line, else the rows, as the picker's Done
   * does. Compare is drawn first, so the page doesn't move under it.
   */
  function showCompareFindings() {
    compareInView = true;
    renderCompare();
    const banner = $('savings-banner');
    requestAnimationFrame(() => scrollToEl(banner.classList.contains('hidden') ? $('compare-results') : banner, { block: 'start' }));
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

  /**
   * A level as the state stores it for a model (core effortFor): Auto, the
   * model's default, or a level the model doesn't offer is "none picked".
   * So tapping the default segment prices and compares like no pick, and a
   * level carried over from another model never leaves the control with no
   * segment checked.
   */
  function storedEffort(model, level) {
    return level === AUTO_EFFORT ? null : EcoPromptCore.effortFor(model, level);
  }

  /**
   * The segment the control checks: the priced level, or the default
   * segment standing in if the priced level isn't offered, so one segment
   * is always checked and reachable with Tab.
   */
  function checkedEffortSegment(options) {
    return options.some((o) => o.level === activeEffortLevel())
      ? activeEffortLevel()
      : (options.find((o) => o.isDefault) || options[0] || {}).level;
  }

  function syncReasoningControl() {
    const model = state.engine.getModel(state.modelId);
    const options = effortChoices(model);
    const field = $('reasoning-field');
    field.classList.toggle('hidden', options.length < 2);
    const control = $('reasoning-control');
    const active = checkedEffortSegment(options);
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

  /**
   * Keep a picked level (state.wantedEffort) and price the coach's model at
   * what it makes of it (storedEffort). The model list's grades follow it.
   */
  function setWantedEffort(level) {
    state.wantedEffort = level || null;
    state.reasoningEffort = storedEffort(state.engine.getModel(state.modelId), state.wantedEffort);
    syncModelSelectGrades();
  }

  /**
   * Put the coach on a model: the select, a tip, the Explorer's Coach
   * button. The picked level carries over where the new model offers it,
   * else the new model is priced at its default (the carry rule; a tip's
   * saving is worked out the same way, core greenerModel).
   */
  function selectModel(modelId) {
    state.modelId = modelId;
    state.reasoningEffort = storedEffort(state.engine.getModel(modelId), state.wantedEffort);
    $('model-select').value = modelId;
    syncReasoningControl();
    syncSuccessorBanner();
    updateCoach();
  }

  /** Switch model from a tip or the right-size banner, with Undo. */
  function switchModelAction(model, toast) {
    const prev = { modelId: state.modelId, wanted: state.wantedEffort };
    const prevName = state.engine.getModel(prev.modelId).name;
    selectModel(model.id);
    showToast(toast, {
      label: 'Undo',
      onClick: () => {
        setWantedEffort(prev.wanted);
        selectModel(prev.modelId);
        showToast(`Back to ${prevName}`);
      }
    });
  }

  /**
   * A level picked for the coach's model (a segment, a tip). Its default,
   * or Auto, is no pick: it prices like no pick, and a later model switch
   * leaves the new model at its own default, as the popup's select does.
   * Tapping the carried level itself, where this model offers it, is no
   * new pick: it keeps that level for the next model (as re-choosing the
   * popup's selected option does), rather than dropping it. A default
   * segment checked only because this model lacks the carried level
   * (Expert standing in for Max on Grok 4.7) clears the pick as any
   * default does.
   */
  function applyEffort(level) {
    const model = state.engine.getModel(state.modelId);
    const carried = state.wantedEffort;
    if (carried && level === carried && effortChoices(model).some((o) => o.level === carried)) return;
    setWantedEffort(storedEffort(model, level));
    syncReasoningControl();
    // updateCoach ends with the Compare context bar and Compare.
    updateCoach();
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
    const prevWanted = state.wantedEffort;
    applyEffort(level);
    showToast(toast + EcoPromptCore.changeNote(before, state.impact), {
      label: 'Undo',
      onClick: () => {
        setWantedEffort(prevWanted);
        syncReasoningControl();
        updateCoach();
        showToast(`Effort back to ${effortName(state.reasoningEffort)}`);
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
    // No tips: one line says why, rather than a heading over nothing.
    const empty = $('tips-empty');
    empty.classList.toggle('hidden', items.length > 0);
    if (!items.length) {
      empty.textContent = state.instant
        ? 'Nothing to shrink: this was answered on your device, at 0 Wh.'
        : 'Nothing to shrink: this prompt is already lean for this model.';
    }
  }

  /**
   * The right-size banner (core rightSizeSuggestion), kept in agreement
   * with the tips: it shows only advice the tips don't already give, and
   * none for a query that needs no model at all (answered on this device,
   * or a tip pointing to a calculator, a maps or weather app, or the clock).
   */
  let rightSizeAction = null;
  // The model the right-size banner offers while it shows one, else null.
  let rightSizeModelId = null;

  function renderRightSize(analysis, rows, answeredHere) {
    const rsEl = $('web-rightsize');
    const noModel = answeredHere || EcoPromptCore.needsNoModel(analysis);
    const rs = EcoPromptCore.rightSizeSuggestion
      ? EcoPromptCore.rightSizeSuggestion({
          engine: state.engine,
          ...coachInputs(analysis),
          taskTypeRaw: analysis.taskTypeRaw,
          noModel
        })
      : null;
    const shown = rs && (rs.kind === 'effort' || rs.kind === 'model') && !rows.some((r) => r.tip.kind === rs.kind);
    rightSizeModelId = shown && rs.kind === 'model' ? rs.model.id : null;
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

  // The impact the coach's everyday things were last chosen for: the first
  // for this prompt, model and grid. While only the effort or the answer
  // length changes, the metric cards keep the thing they show where it
  // still fits (core forImpacts, unitFrom), so a change reads as a new
  // number, not a new thing to picture ("minutes of an LED bulb" stays,
  // rather than turning into "seconds of a microwave").
  let unitAnchor = null;

  function coachRelatable(impact, text) {
    const key = JSON.stringify([text, impact.model.id, state.regionKey]);
    if (!unitAnchor || unitAnchor.key !== key) unitAnchor = { key, impact };
    const single = state.conv.forImpact(impact);
    if (unitAnchor.impact === impact) return single;
    const shared = state.conv.forImpacts([impact], { unitFrom: [unitAnchor.impact] })[0];
    const out = {};
    for (const m of ['energy', 'water', 'carbon']) out[m] = shared[m].everyday ? shared[m] : single[m];
    return out;
  }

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

  /**
   * The grade row: the badge, the A–E strip under it (the grades the
   * estimate spans filled, the provider's measured median marked), the
   * likeliest figure as the headline and the full range under it. An
   * answer from the offline solver (instant) shows its 0 Wh instead.
   */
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
    leaveEditedSharedLink();
    const text = $('prompt-input').value;
    $('clear-prompt-btn').classList.toggle('hidden', text.length === 0);

    const analysis = EcoPromptCore.analyzePrompt(text);
    state.analysis = analysis;

    const emptyEl = $('results-empty');
    const bodyEl = $('results-body');

    if (!analysis) {
      state.impact = null;
      state.coachRel = null;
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
      renderCompare();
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

    // The likeliest figure is the range's geometric centre, as Compare's
    // multipliers, the model list and the Explorer take it, so one model
    // has one "most likely" everywhere. The "Why this number?" drawer
    // reports the simulated runs' spread and median on their own line.
    const desc = describeImpact(impact);
    const measured = EcoPromptCore.measuredContext ? EcoPromptCore.measuredContext(impact) : null;
    renderGrade(impact, desc, measured, instant);
    $('grade-summary').textContent =
      `${impact.model.name} · ${analysis.taskType} · ${impact.category} query`;
    renderEstimateChips(impact, instant ? { estimated: false } : desc);

    const rel = coachRelatable(impact, text);
    // The floating grade bar says the energy as this card does.
    state.coachRel = rel;
    $('energy-primary').textContent = rel.energy.primary;
    // A technical figure that is already the primary isn't said twice.
    $('energy-secondary').textContent = EcoPromptCore.technicalBeside(rel.energy);
    $('energy-range').textContent = desc.estimated
      ? desc.chipText
      : `range ${EcoPromptCore.formatWhRange(impact.energy.confidence.minWh, impact.energy.confidence.maxWh)}`;

    $('water-primary').textContent = rel.water.primary;
    $('water-secondary').textContent = EcoPromptCore.technicalBeside(rel.water);
    $('water-detail').textContent =
      `incl. ${formatMl(impact.water.breakdown.offsiteMl)} off-site (power generation)`;

    $('carbon-primary').textContent = rel.carbon.primary;
    $('carbon-secondary').textContent = EcoPromptCore.technicalBeside(rel.carbon);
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

  // Which way the result is, for the bar's arrow on a phone.
  function pointStickyArrow() {
    $('sticky-pill').classList.toggle('result-below', $('coach-results').getBoundingClientRect().top > 0);
  }

  function showStickyPill(show) {
    if (show) pointStickyArrow();
    $('sticky-pill').classList.toggle('hidden', !show);
    document.documentElement.classList.toggle('has-sticky-pill', show);
    syncStickyClear();
  }

  /**
   * On a desktop the floating grade sits over the page's bottom right
   * corner. While Compare's chart passes under it, it steps aside (hidden,
   * the page's room under it kept), so it never covers the chart's last bar
   * or its axis labels. A phone's bar is docked, with the page padded for
   * it, and stays.
   */
  function syncStickyClear() {
    const pill = $('sticky-pill');
    const chart = $('compare-chart');
    let over = false;
    if (!pill.classList.contains('hidden') && chart && !isPhoneLayout()) {
      const p = pill.getBoundingClientRect();
      const c = chart.getBoundingClientRect();
      over = c.width > 0 && c.left < p.right && c.right > p.left && c.top < p.bottom && c.bottom > p.top;
    }
    pill.classList.toggle('is-clear', over);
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
      // The energy card's own words, so the bar and the card name the
      // same everyday thing for the same estimate.
      const range = state.impact.energy.range;
      $('sticky-text').textContent = state.coachRel
        ? state.coachRel.energy.primary
        : range
          ? state.conv.energyRange(range.lowWh, range.highWh).primary
          : state.conv.energy(state.impact.energy.wh).primary;
    }
    showStickyPill(!state.coachInView && !editingField);
  }

  function initStickyPill() {
    const syncEditing = () => {
      const active = document.activeElement;
      const editing = !!(active && active.matches && active.matches(EDITING_FIELDS));
      if (editing !== editingField) {
        editingField = editing;
        updateStickyPill();
      }
    };
    document.addEventListener('focusin', syncEditing);
    // Leaving the page's fields altogether fires no focusin: look again
    // once focus has settled.
    document.addEventListener('focusout', () => setTimeout(syncEditing, 0));
    // The hero's prompt field: a prompt goes to the coach, which grades it;
    // an empty one lands on the coach's prompt, ready to type.
    $('hero-try').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = $('hero-prompt').value.trim();
      if (!text) {
        scrollToEl($('coach'), { block: 'start' });
        focusPromptAfterScroll();
        return;
      }
      $('prompt-input').value = text;
      state.outputTouched = false;
      updateCoach();
      $('hero-prompt').value = '';
      $('hero-prompt').blur();
      // On a phone the result sits under the inputs, so go straight to it;
      // elsewhere the coach shows both side by side.
      const phone = !!(window.matchMedia && window.matchMedia('(max-width: 760px)').matches);
      scrollToEl(phone ? $('coach-results') : $('coach'), { block: 'start' });
    });
    $('sticky-pill').addEventListener('click', () => {
      scrollToEl($('coach-results'), { block: 'start' });
    });
    if (!('IntersectionObserver' in window)) return;
    // The pill appears whenever the footprint itself is off screen, except
    // while a field is being edited (EDITING_FIELDS).
    // The bar's arrow is kept on scroll: a jump can pass the result
    // without the observer below seeing it cross.
    let arrowFrame = 0;
    const onMove = () => {
      if (arrowFrame || $('sticky-pill').classList.contains('hidden')) return;
      arrowFrame = requestAnimationFrame(() => {
        arrowFrame = 0;
        pointStickyArrow();
        syncStickyClear();
      });
    };
    window.addEventListener('scroll', onMove, { passive: true });
    window.addEventListener('resize', onMove);
    const observer = new IntersectionObserver((entries) => {
      state.coachInView = entries[entries.length - 1].isIntersecting;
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
    // On a phone the result is below the fold: focusing the prompt would
    // open the keyboard and hide the grade bar, so nothing on screen would
    // show what the example costs. Focus stays on the chip there, and the
    // bar shows the grade with an arrow down to the result.
    if (!(window.matchMedia && window.matchMedia('(max-width: 760px)').matches)) $('prompt-input').focus();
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
    // A level carried from another model that this one prices as its
    // default (High picked on Claude Opus 5.6, then Claude Fable 5.2) or
    // doesn't offer: e can't say it, so c does, and the receiver's Compare,
    // model tip and saving are the sender's. A link without c opens as it
    // always has.
    if (state.wantedEffort && state.wantedEffort !== state.reasoningEffort) params.set('c', state.wantedEffort);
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
      // A model tip prices the switch as selectModel will make it: the
      // picked level where the new model offers it (core greenerModel).
      carriedEffort: state.wantedEffort,
      region: state.regionKey
    };
  }

  function cleanCoachInputs({ modelId, region, effort, carried, outTokens }) {
    const level = (x) => (typeof x === 'string' && Object.prototype.hasOwnProperty.call(EcoPromptCore.EFFORT_LEVELS, x) ? x : null);
    return {
      modelId: typeof modelId === 'string' && state.engine.getModel(modelId) ? modelId : null,
      region: typeof region === 'string' && state.engine.getRegionCif(region) !== null ? region : 'default',
      effort: level(effort),
      carried: level(carried),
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
    // A link's or a saved prompt's effort is a pick, as a tapped segment;
    // a level a link carries from another model (c) is the pick itself.
    setWantedEffort(clean.carried || storedEffort(state.engine.getModel(state.modelId), clean.effort));
    state.outputTouched = clean.outTokens !== null;
    if (state.outputTouched) {
      state.outputTokens = clean.outTokens;
      setTokenSlider('output-slider', clean.outTokens);
      showOutputTokens(clean.outTokens);
    }
    syncReasoningControl();
    updateCoach();
    renderCompare();
    requestAnimationFrame(() => scrollToEl($('coach')));
  }

  /**
   * What a #share? link sets, as one string: the prompt, model, grid,
   * picked level and a set answer length. The history entry a link was
   * opened in keeps it, so a change to any of them is told apart from the
   * link.
   */
  function sharedLinkSignature() {
    return JSON.stringify([
      $('prompt-input').value, state.modelId, state.regionKey, state.wantedEffort,
      state.outputTouched ? state.outputTokens : null
    ]);
  }

  // Whether boot has opened the link in the address bar (or found none):
  // until then the coach shows its defaults, not what the link sets.
  let sharedLinkSettled = false;

  /**
   * Once the coach no longer shows what an opened #share? link set (its
   * prompt, model, effort, grid or length changed), the address bar says
   * #coach instead, so copying the address never shares the link's
   * original as if it were the edit, and pasting the same link again is a
   * new address, which opens it. The entry keeps the link (history.state),
   * so a reload, or a phone restoring the tab, still opens it.
   */
  function leaveEditedSharedLink() {
    if (!sharedLinkSettled || !location.hash.startsWith('#share?')) return;
    const marked = window.history && window.history.state;
    if (!marked || marked.openedShare !== location.hash || marked.openedSig === sharedLinkSignature()) return;
    if (typeof window.history.replaceState !== 'function') return;
    window.history.replaceState(marked, '', `${location.pathname}${location.search}#coach`);
  }

  /**
   * Open a #share? link in the coach. Until the user changes what it set,
   * the link stays in the address bar, so a reload (or a phone restoring a
   * discarded tab) opens it again and it can still be copied; after a
   * change the address says #coach (leaveEditedSharedLink), and a reload
   * of that entry still opens the link, which the entry keeps. The entry
   * is marked with the link: coming Back to it (after the save toast's
   * View, or a nav link) is not a new link, so the user's edits stay.
   * Opening a link anew makes a new entry, which opens it.
   */
  function applySharedLink({ fromHashChange = false } = {}) {
    const marked = window.history && window.history.state;
    const kept = !fromHashChange && marked && typeof marked.openedShare === 'string' && marked.openedShare.startsWith('#share?')
      ? marked.openedShare
      : null;
    const link = location.hash.startsWith('#share?') ? location.hash : kept;
    if (link) {
      if (fromHashChange && marked && marked.openedShare === link) {
        leaveEditedSharedLink();
        return false;
      }
      const params = new URLSearchParams(link.slice('#share?'.length));
      const p = params.get('p');
      if (!p) return false;
      openInCoach(p, {
        modelId: params.get('m'),
        region: params.get('r'),
        effort: params.get('e'),
        carried: params.get('c'),
        outTokens: Number(params.get('o'))
      });
      if (window.history && typeof window.history.replaceState === 'function') {
        const mark = { ...(marked || {}), openedShare: link, openedSig: sharedLinkSignature() };
        // A reload of an entry the user had edited puts the link back in the address bar.
        if (location.hash === link) window.history.replaceState(mark, '');
        else window.history.replaceState(mark, '', `${location.pathname}${location.search}${link}`);
      }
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

    $('model-select').addEventListener('change', (e) => selectModel(e.target.value));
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
      const hadFocus = document.activeElement === btn;
      applyEffort(btn.dataset.effort);
      // applyEffort can rebuild the segments, taking the focused one with
      // it: Space or Enter on the checked segment (the one Tab reaches in
      // this radio group) would leave a keyboard or screen-reader user on
      // the page. Focus moves to the segment now checked, as the arrow
      // keys do.
      const control = $('reasoning-control');
      if (hadFocus && !control.contains(document.activeElement)) {
        const checked = control.querySelector('button[aria-checked="true"]');
        if (checked) checked.focus();
      }
    });
    $('reasoning-control').addEventListener('keydown', (e) => {
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'];
      if (!keys.includes(e.key)) return;
      e.preventDefault();
      const btns = Array.from($('reasoning-control').querySelectorAll('button[data-effort]'));
      if (!btns.length) return;
      // From the checked segment (syncReasoningControl always checks one).
      const idx = Math.max(0, btns.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
      const step = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : -1;
      const next = btns[(idx + step + btns.length) % btns.length].dataset.effort;
      applyEffort(next);
      const focusBtn = $('reasoning-control').querySelector(`button[data-effort="${next}"]`);
      if (focusBtn) focusBtn.focus();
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
    // "Sync to Coach" button, then the link moves the page there (#compare
    // in the address), and on a phone on to what Compare found.
    $('compare-prompt-btn').addEventListener('click', () => {
      $('compare-sync-reset').click();
      if (isPhoneLayout()) showCompareFindings();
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

  // While the user hasn't picked models in Compare, it follows the coach:
  // its model, a greener one and a frontier peer (defaultCompareIds), kept
  // in step whenever the coach's model, prompt, effort or grid changes.
  let compareSeedKey = null;

  function followCoach() {
    if (state.compareEdited || !state.engine) return;
    const a = state.analysis;
    const key = JSON.stringify([
      state.modelId, a ? a.tokens : null, a ? state.outputTokens : null, a ? a.energyMultiplier : null,
      state.reasoningEffort, state.wantedEffort, state.regionKey
    ]);
    if (key === compareSeedKey) return;
    compareSeedKey = key;
    const ids = defaultCompareIds();
    if (JSON.stringify(ids) === JSON.stringify(state.compareIds)) return;
    state.compareIds = ids;
    $('compare-presets').querySelectorAll('button[data-compare-preset]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    renderCompareChips();
    renderCompare();
  }

  /**
   * Point Compare back at the coach: the coach prompt's token lengths, and
   * the coach's model with a greener model and a frontier peer, in place of
   * any models or lengths the user picked. For a "Compare this prompt"
   * action in the coach.
   */
  function syncCompareToCoach() {
    state.compareEdited = false;
    state.compareTouched = false;
    compareSeedKey = null;
    if (state.analysis) {
      state.compareInput = state.analysis.tokens;
      state.compareOutput = state.outputTokens;
      syncCompareSliders();
    }
    syncCompareContextBar();
    renderCompare();
  }

  /** The model the coach's tips or right-size banner offer a switch to now, else null. */
  function coachModelTipId() {
    if (!state.analysis || !state.impact) return null;
    const row = rankedTips(state.analysis).find((r) => r.action && r.action.kind === 'model');
    return row ? row.action.model.id : rightSizeModelId;
  }

  /**
   * One line under Compare's results when its first view leaves out the
   * model the coach's tip offers (defaultCompareIds), so the two don't name
   * different switches without a word: why it isn't there, and a button to
   * add it. It sits below the table, so showing it moves nothing above.
   */
  function syncCompareTipNote() {
    const left = compareTipLeftOut;
    const shown = !!left && !state.compareEdited && !state.compareIds.includes(left.model.id) &&
      coachModelTipId() === left.model.id;
    $('compare-tip-note').classList.toggle('hidden', !shown);
    if (!shown) return;
    // Compare's banner can then name a bigger "at least" saving than the
    // tip's, so the line also says why the coach offers its model (core
    // greenerModel): a switch inside the same provider first, else the
    // lowest estimate.
    const why = left.sameProvider
      ? `The coach offers it because you can switch without leaving ${left.model.provider}.`
      : 'The coach offers it because its estimate is the lowest.';
    setText($('compare-tip-note-text'), left.wide
      ? `${left.model.name}, the coach's tip, isn't shown: its range is too wide to read beside these in everyday units. ${why}`
      : `${left.model.name}, the coach's tip, isn't shown: with it, fewer of these columns would read in everyday units. ${why}`);
  }

  function addLeftOutTip() {
    const left = compareTipLeftOut;
    if (!left || state.compareIds.includes(left.model.id)) return;
    // What sits below the line stays where it is on screen: the new row
    // (often above, off a phone's screen) grows the results upward, not
    // the page under the user's finger.
    const below = $('compare-chart');
    const top = below.getBoundingClientRect().top;
    if (!toggleCompareModel(left.model.id)) return;
    const shift = below.getBoundingClientRect().top - top;
    if (shift) window.scrollBy({ top: shift, behavior: 'instant' });
    // The button has gone with the line: focus stays where it was, on the
    // results just above it, without scrolling the page; the toast says
    // what changed.
    $('compare-results').focus({ preventScroll: true });
    showToast(`Added ${left.model.name} to Compare`);
  }

  function syncCompareContextBar() {
    followCoach();
    syncCompareTipNote();
    const syncStatus = $('compare-sync-status');
    const envEl = $('compare-context-env');
    const resetBtn = $('compare-sync-reset');
    const regionObj = state.regionKey === 'default'
      ? null
      : state.engine.listRegions().find((r) => r.key === state.regionKey);
    const regionName = regionObj ? regionObj.name : 'Provider default grid';
    // Compare prices each model as picking it would leave it (the picked
    // level where offered), so it names the shared level, with the coach
    // model's own word for it where that differs (core sharedEffortPhrase):
    // "Low effort (Fast on Grok 4.7)", as the other rows are at their Low.
    const wanted = state.wantedEffort;
    envEl.textContent = wanted
      ? `${regionName} · ${EcoPromptCore.sharedEffortPhrase(state.engine.getModel(state.modelId), wanted)} where offered, else each model's default`
      : `${regionName} · each model at its default effort`;

    if (state.compareTouched) {
      syncStatus.textContent = state.compareEdited ? 'Your models · custom token lengths' : 'Custom token lengths';
    } else if (state.analysis) {
      syncStatus.textContent = state.compareEdited ? 'Your models · Coach prompt lengths' : 'Synced with Coach prompt';
    } else {
      syncStatus.textContent = state.compareEdited
        ? 'Your models · standard query (100 in / 300 out)'
        : 'Coach model · standard query (100 in / 300 out)';
    }
    resetBtn.classList.toggle('hidden', !(state.compareEdited || (state.compareTouched && state.analysis)));
  }

  function applyComparePreset(preset) {
    const models = state.engine.listModels();
    let ids = [];
    if (preset === 'default') {
      ids = balancedTrioIds();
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
      ids = balancedTrioIds();
      preset = 'default';
      showToast('Not enough models for that preset — showing the balanced trio');
    }
    $('compare-presets').querySelectorAll('button[data-compare-preset]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.comparePreset === preset));
    });
    state.compareEdited = true;
    state.compareIds = ids;
    syncCompareContextBar();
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
    state.compareEdited = true;
    syncCompareContextBar();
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
    renderCompareSelected();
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

    // Providers A to Z, as every model list orders them; older models last.
    const groups = EcoPromptCore.providerGroups(all.filter((m) => m.status === 'current'));
    if (older.length) groups.push(['Older', older]);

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
    filterCompareChips();
  }

  // The chosen models at the top of the open picker, each a tap to remove,
  // so they needn't be found among every provider's.
  function renderCompareSelected() {
    const wrap = $('compare-selected');
    const focusedId = wrap.contains(document.activeElement) ? document.activeElement.dataset.modelId : null;
    clearChildren(wrap);
    wrap.appendChild(el('span', 'compare-selected-label', 'Chosen'));
    for (const id of state.compareIds) {
      const m = state.engine.getModel(id) || { name: id };
      const chip = el('button', 'chip');
      chip.type = 'button';
      chip.dataset.modelId = id;
      chip.setAttribute('aria-label', `Remove ${m.name}`);
      const impact = shortQueryImpact(id);
      const dot = el('span', 'chip-grade-dot');
      if (impact) dot.dataset.grade = impact.grade.grade;
      const x = el('span', 'chip-remove', '×');
      x.setAttribute('aria-hidden', 'true');
      chip.append(dot, document.createTextNode(m.name), x);
      chip.addEventListener('click', () => {
        if (!toggleCompareModel(id)) return;
        // Focus stays in the row after the chip it was on goes.
        const next = wrap.querySelector('button');
        if (next) next.focus();
      });
      wrap.appendChild(chip);
    }
    if (focusedId) {
      const again = wrap.querySelector(`button[data-model-id="${CSS.escape(focusedId)}"]`);
      if (again) again.focus();
    }
  }

  // "Done": fold the picker and bring the results into view, with focus on
  // the picker's summary so the keyboard stays where the user was.
  function closeComparePicker() {
    const picker = $('compare-picker');
    picker.open = false;
    picker.querySelector('summary').focus({ preventScroll: true });
    scrollToEl($('compare-results'), { block: 'start' });
  }

  // The picker's search: chips whose model or provider matches, and the
  // provider rows that still have one.
  function filterCompareChips() {
    const q = $('compare-search').value.trim().toLowerCase();
    let shown = 0;
    $('compare-chips').querySelectorAll('.compare-provider-row').forEach((row) => {
      const provider = row.querySelector('.compare-provider-label').textContent.toLowerCase();
      let any = false;
      row.querySelectorAll('.chip').forEach((chip) => {
        const hit = !q || provider.includes(q) || chip.textContent.toLowerCase().includes(q);
        chip.classList.toggle('hidden', !hit);
        if (hit) any = true;
      });
      row.classList.toggle('hidden', !any);
      if (any) shown++;
    });
    $('compare-no-match').classList.toggle('hidden', shown > 0);
  }

  // A figure and, when it says something more, its technical second line
  // (forImpacts shows the technical figure itself when no unit fits a set).
  function compareFigure(node, primary, tech) {
    node.appendChild(el('span', null, primary));
    if (tech && tech !== primary) node.appendChild(el('span', 'cm-tech', tech));
    return node;
  }

  function compareMetricRow(label, primary, tech) {
    const row = el('div', 'compare-metric');
    row.appendChild(el('span', 'cm-label', label));
    row.appendChild(compareFigure(el('span', 'cm-value'), primary, tech));
    return row;
  }

  // A row's lead: how it stands against the greenest row (core
  // versusGreenest), "≈ 30× Gemini 3.5 Flash-Lite", or the greenest's tag.
  function compareLead(vs) {
    if (vs.kind === 'greenest') return el('span', 'best-tag', vs.text);
    if (!vs.text) return document.createDocumentFragment();
    const lead = el('span', 'compare-vs', vs.text);
    lead.dataset.kind = vs.kind;
    return lead;
  }

  let compareDrawnKey = null;
  let compareInView = typeof IntersectionObserver !== 'function';

  function compareKey() {
    return JSON.stringify([
      state.compareIds, state.compareInput, state.compareOutput,
      state.compareTaskMultiplier, state.reasoningEffort, state.wantedEffort, state.regionKey, state.modelId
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
    // Each model at the effort picking it would leave it on (core
    // compareOptionsFor): the picked level where offered, else its own
    // default, as the coach's model tip prices a switch.
    const cmp = state.engine.compareModels({
      modelIds: state.compareIds,
      inputTokens: state.compareInput,
      outputTokens: state.compareOutput,
      optionsFor: EcoPromptCore.compareOptionsFor({
        taskMultiplier: state.compareTaskMultiplier,
        ...effortFlags(state.wantedEffort),
        region: state.regionKey
      })
    });
    const results = cmp.results;
    // One everyday unit per metric across the rows, so they read against
    // each other; each row led by how it stands against the greenest.
    const rels = state.conv.forImpacts(results);
    const versus = EcoPromptCore.versusGreenest(results);
    const descs = results.map((r) => describeImpact(r));

    const banner = $('savings-banner');
    // From the most energy-hungry row; the coach's own model when it ties
    // for that place, since that is the switch the user would make.
    const coachRow = results.find((r) => r.model.id === state.modelId);
    const from = coachRow && cmp.worst && coachRow !== cmp.best && coachRow.energy.wh >= cmp.worst.energy.wh
      ? coachRow
      : cmp.worst;
    const claim = cmp.best && from && cmp.best !== from ? savingClaim(cmp.best, from) : null;
    if (claim && claim.claim === 'percent') {
      // The saving in the same everyday thing as the Energy column.
      const per100 = state.conv.inSharedUnit(results, 'energy', claim.energyWh * 100);
      const amount = `${claim.atLeast ? 'at least ' : ''}${per100.primary} (${per100.secondary})`;
      $('savings-text').textContent =
        `Switching from ${from.model.name} to ${cmp.best.model.name} saves ` +
        `${EcoPromptCore.savingPercent(claim)} of the energy: ${amount} per 100 queries.`;
      banner.classList.remove('hidden');
    } else if (claim) {
      $('savings-text').textContent =
        `${cmp.best.model.name} probably uses less energy than ${from.model.name}, ` +
        'but their estimated ranges overlap, so no saving is claimed.';
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
    $('compare-live-summary').textContent = !cmp.best
      ? ''
      : versus[0].kind === 'tie'
        ? `Compared ${results.length} models: no clear difference in energy.`
        : `Compared ${results.length} models: ${cmp.best.model.name} is lowest energy.`;

    const wrap = $('compare-results');
    clearChildren(wrap);
    const metrics = (rel) => [['Energy', rel.energy], ['Water', rel.water], ['Carbon', rel.carbon]];
    const yourTag = () => el('span', 'your-tag', 'Your model');

    // Mobile cards
    const cards = el('div', 'compare-cards');
    results.forEach((r, idx) => {
      const desc = descs[idx];
      const card = el('div', 'compare-card' + (idx === 0 && versus[0].kind === 'greenest' ? ' is-best' : ''));
      const head = el('div', 'compare-card-head');
      const nameWrap = el('div');
      const nameRow = el('div', 'compare-card-name', r.model.name);
      nameWrap.appendChild(nameRow);
      nameWrap.appendChild(el('div', 'compare-card-provider', r.model.provider));
      head.appendChild(nameWrap);
      const pill = el('span', 'grade-pill');
      paintGrade(pill, desc);
      head.appendChild(pill);
      card.appendChild(head);
      const leadRow = el('div', 'compare-lead');
      leadRow.appendChild(compareLead(versus[idx]));
      if (r.model.id === state.modelId) leadRow.appendChild(yourTag());
      card.appendChild(leadRow);
      for (const [label, rel] of metrics(rels[idx])) card.appendChild(compareMetricRow(label, rel.primary, rel.secondary));
      cards.appendChild(card);
    });
    wrap.appendChild(cards);

    // Desktop ledger table
    const table = el('table', 'compare-table');
    table.appendChild(el('caption', 'visually-hidden',
      'Model comparison: each model against the greenest, eco-grade, energy, water and carbon per query'));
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
    results.forEach((r, idx) => {
      const tr = el('tr', idx === 0 && versus[0].kind === 'greenest' ? 'is-best' : '');
      const tdModel = el('th');
      tdModel.scope = 'row';
      const nameLine = el('span', 'cell-model-line');
      nameLine.appendChild(el('span', 'cell-model', r.model.name));
      if (r.model.id === state.modelId) nameLine.appendChild(yourTag());
      tdModel.appendChild(nameLine);
      const lead = el('span', 'cell-lead');
      lead.appendChild(compareLead(versus[idx]));
      tdModel.appendChild(lead);
      tdModel.appendChild(el('span', 'cell-provider', r.model.provider));
      tr.appendChild(tdModel);

      const tdGrade = el('td');
      const pill = el('span', 'grade-pill');
      paintGrade(pill, descs[idx]);
      tdGrade.appendChild(pill);
      tr.appendChild(tdGrade);

      for (const [, rel] of metrics(rels[idx])) tr.appendChild(compareFigure(el('td'), rel.primary, rel.secondary));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);

    // The caveat once, not on every row.
    $('compare-note').classList.toggle('hidden', !descs.some((d) => d.estimated));

    renderCompareChart(results, descs);
  }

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

  // A decade's tick label on the chart's Wh axis: "0.01", "1", "100 Wh", "1 kWh".
  function decadeLabel(k, withUnit) {
    if (k >= 3) return `1${'0'.repeat(k - 3)} kWh`;
    const n = k < 0 ? `0.${'0'.repeat(-k - 1)}1` : `1${'0'.repeat(k)}`;
    return withUnit ? `${n} Wh` : n;
  }

  /**
   * Energy per query on a log axis: each model's estimated range as a bar
   * floating from its low end to its high end (a single figure as a dot),
   * and, where the provider has measured its own fleet (core
   * measuredContext), that median as a tick on the model's row. The axis
   * covers 0.01–100 Wh, as the measured card's does, widened a decade at a
   * time when a figure falls outside it.
   */
  function renderCompareChart(results, descs = results.map((r) => describeImpact(r))) {
    const wrap = $('compare-chart');
    clearChildren(wrap);
    chartResults = results;
    const legend = $('compare-chart-legend');
    if (!results.length) {
      legend.classList.add('hidden');
      return;
    }

    const NS = 'http://www.w3.org/2000/svg';
    const svgEl = (tag, attrs, cls) => {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      if (cls) node.setAttribute('class', cls);
      return node;
    };
    const rowH = 48;
    const labelH = 18;
    const barH = 12;
    const axisH = 24;
    const width = Math.max(260, Math.round(wrap.clientWidth || 620));
    chartDrawnWidth = Math.round(wrap.clientWidth || 620);
    const padX = 6;
    const plotW = width - padX * 2;

    // The figures beside the bars read down as a column: one prefix for
    // all of them (core columnFigureFormat), never "442 Wh" above "1.92 kWh".
    const whFigure = EcoPromptCore.columnFigureFormat('energy', results.flatMap((r, i) => (
      descs[i].estimated ? [descs[i].lowWh, descs[i].highWh] : [r.energy.wh]
    )).filter((v) => Number.isFinite(v)));
    const rows = results.map((r, i) => {
      const d = descs[i];
      const ctx = EcoPromptCore.measuredContext ? EcoPromptCore.measuredContext(r) : null;
      return {
        r,
        d,
        low: d.lowWh,
        high: d.highWh, // null: a floor, open to the right
        point: d.estimated && d.rangeOnly ? null : r.energy.wh,
        median: ctx ? ctx.measurement.energyWh.median : null,
        medianBy: ctx ? ctx.measurement.shortName : null,
        valueText: d.estimated
          ? EcoPromptCore.joinRange(whFigure(d.lowWh), d.floor ? null : whFigure(d.highWh))
          : whFigure(r.energy.wh)
      };
    });
    const figures = rows.flatMap((row) => [row.low, row.high, row.point, row.median]).filter((v) => Number.isFinite(v) && v > 0);
    const minLog = Math.min(-2, Math.floor(Math.log10(Math.min(...figures))));
    const maxLog = Math.max(2, Math.ceil(Math.log10(Math.max(...figures))));
    const x = (wh) => padX + ((Math.log10(Math.max(wh, 10 ** minLog)) - minLog) / (maxLog - minLog)) * plotW;

    const height = rows.length * rowH + axisH;
    const svg = svgEl('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img' });
    const medians = rows.filter((row) => row.median !== null);
    svg.setAttribute('aria-label',
      'Energy per query on a log scale: ' +
      rows.map((row) => `${row.r.model.name} ${row.valueText}` +
        (row.median !== null ? ` (${row.medianBy}'s measured median ${row.median} Wh)` : '')).join(', '));

    // Decade gridlines and their labels, behind the bars. On a narrow
    // chart with many decades, every second or third label is left out so
    // none overlap; the first and last always show.
    const plotBottom = rows.length * rowH;
    const decades = maxLog - minLog;
    const widest = Math.max(...Array.from({ length: decades + 1 }, (_, i) => decadeLabel(minLog + i, true).length));
    const every = Math.max(1, Math.ceil(((widest * 7 + 10) * decades) / plotW));
    const labelled = (k) => k === maxLog || ((k - minLog) % every === 0 && maxLog - k >= every);
    // "Wh" on the largest Wh label; kWh labels carry their own unit.
    let whUnitAt = null;
    for (let k = minLog; k <= Math.min(maxLog, 2); k++) if (labelled(k)) whUnitAt = k;
    for (let k = minLog; k <= maxLog; k++) {
      const gx = x(10 ** k);
      svg.appendChild(svgEl('line', { x1: gx, x2: gx, y1: labelH - 2, y2: plotBottom }, 'chart-grid'));
      if (!labelled(k)) continue;
      const anchor = k === minLog ? 'start' : k === maxLog ? 'end' : 'middle';
      const tick = svgEl('text', { x: k === minLog ? 0 : k === maxLog ? width : gx, y: plotBottom + 16, 'text-anchor': anchor }, 'chart-tick');
      tick.textContent = decadeLabel(k, k === whUnitAt);
      svg.appendChild(tick);
    }

    // No row is marked greenest when none is even probably lower (core versusGreenest).
    const named = EcoPromptCore.versusGreenest(results)[0];
    rows.forEach((row, i) => {
      const y = i * rowH;
      const best = i === 0 && named && named.kind === 'greenest' ? ' is-best' : '';
      const label = svgEl('text', { x: 0, y: y + labelH - 5 }, 'chart-label');
      label.textContent = row.r.model.name;
      svg.appendChild(label);
      const value = svgEl('text', { x: width, y: y + labelH - 5, 'text-anchor': 'end' }, 'chart-value');
      value.textContent = row.valueText;
      svg.appendChild(value);

      const barY = y + labelH + 4;
      svg.appendChild(svgEl('line', { x1: padX, x2: width - padX, y1: barY + barH / 2, y2: barY + barH / 2 }, 'chart-track'));
      if (row.d.estimated) {
        const x0 = x(row.low);
        const x1 = row.high === null ? width - padX : x(row.high);
        svg.appendChild(svgEl('rect', { x: x0, y: barY, width: Math.max(4, x1 - x0), height: barH, rx: barH / 2 },
          `chart-range${best}${row.high === null ? ' is-open' : ''}`));
      }
      if (row.point !== null) {
        svg.appendChild(svgEl('circle', { cx: x(row.point), cy: barY + barH / 2, r: row.d.estimated ? 3 : 5 }, `chart-point${best}`));
      }
      if (row.median !== null) {
        const mx = x(row.median);
        svg.appendChild(svgEl('line', { x1: mx, x2: mx, y1: barY - 4, y2: barY + barH + 4 }, 'chart-median'));
      }
    });

    wrap.appendChild(svg);

    // The legend names only the marks this chart draws.
    const keys = [];
    if (rows.some((row) => row.d.estimated)) keys.push(['range', 'Estimated range, low to high']);
    if (rows.some((row) => row.point !== null)) keys.push(['point', rows.some((row) => row.d.estimated && row.point !== null) ? 'Central estimate' : 'Single figure']);
    if (medians.length) {
      const who = [...new Set(medians.map((row) => row.medianBy))];
      keys.push(['median', who.length === 1
        ? `${who[0]}'s measured median query`
        : `${who.map((w) => `${w}'s`).join(' and ')} measured median queries`]);
    }
    clearChildren(legend);
    for (const [kind, text] of keys) {
      const item = el('span', 'chart-key');
      const swatch = el('span', `chart-swatch chart-swatch-${kind}`);
      swatch.setAttribute('aria-hidden', 'true');
      item.append(swatch, document.createTextNode(text));
      legend.appendChild(item);
    }
    legend.classList.toggle('hidden', !keys.length);
  }

  function initCompare() {
    // Folded at every width once two models are chosen: the presets and the
    // summary of names are enough to change them, and the results stay in view.
    $('compare-picker').open = state.compareIds.length < 2;
    $('compare-search').addEventListener('input', debounce(filterCompareChips, 100));
    $('compare-picker-done').addEventListener('click', closeComparePicker);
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

    $('compare-sync-reset').addEventListener('click', syncCompareToCoach);
    $('compare-tip-add').addEventListener('click', addLeftOutTip);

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
    const listed = state.engine.listModels();
    const providers = [...new Set(listed.map((m) => m.provider))].sort(EcoPromptCore.compareProviders);
    for (const p of providers) {
      const opt = document.createElement('option');
      opt.value = p;
      opt.textContent = `${p} (${listed.filter((m) => m.provider === p).length})`;
      providerSelect.appendChild(opt);
    }
    $('explorer-more-btn').addEventListener('click', () => {
      state.explorerShowAll = !state.explorerShowAll;
      renderExplorer();
      // "Show fewer" shortens the list by thousands of pixels: bring the
      // button, which keeps focus, back into view at the list's new end,
      // rather than leave the reader in the sections below.
      if (!state.explorerShowAll) $('explorer-more-btn').scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    if (window.matchMedia) {
      const mq = window.matchMedia(EXPLORER_COMPACT);
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', renderExplorer);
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

  // At phone width the explorer is a list of one-line rows that open on tap;
  // it shows the first few models until the user asks for all of them.
  const EXPLORER_COMPACT = '(max-width: 760px)';
  const EXPLORER_FIRST = { compact: 8, grid: 12 };
  const EXPLORER_SORT_WORDS = {
    'short-asc': 'energy at a short query, lowest first',
    'long-asc': 'energy at a long query (10,000 in / 1,500 out), lowest first',
    'name-asc': 'name, A to Z',
    provider: 'provider, then lowest energy'
  };
  const explorerOpen = new Set();

  function explorerCompact() {
    return !!(window.matchMedia && window.matchMedia(EXPLORER_COMPACT).matches);
  }

  function explorerFiltered() {
    return !!(state.explorerSearch.trim() || state.explorerProvider || state.explorerKind || state.explorerSource);
  }

  /**
   * The log axis every Explorer row shares: 0.01–100 Wh, as the measured
   * card's, widened a decade at a time until it holds every current model's
   * short-query range, so no bar is cut off at an end. Taken from the whole
   * catalog, not the filtered rows, so a filter never moves the bars.
   */
  const explorerScaleMemo = {};
  function explorerScale(query = 'short') {
    if (explorerScaleMemo[query]) return explorerScaleMemo[query];
    const figures = [];
    for (const m of state.engine.listModels()) {
      const impact = explorerImpact(m.id, query);
      if (!impact) continue;
      const d = describeImpact(impact);
      figures.push(d.lowWh, d.highWh, impact.energy.wh);
    }
    const shown = figures.filter((v) => Number.isFinite(v) && v > 0);
    explorerScaleMemo[query] = {
      minLog: Math.min(MEASURED_SCALE.minLog, Math.floor(Math.log10(Math.min(...shown)))),
      maxLog: Math.max(MEASURED_SCALE.maxLog, Math.ceil(Math.log10(Math.max(...shown))))
    };
    return explorerScaleMemo[query];
  }

  /** A model's Explorer figure: at the short query, or the long one (10,000 in / 1,500 out). */
  function explorerImpact(modelId, query) {
    return query === 'long' ? referenceImpact(modelId, 10000, 1500) : shortQueryImpact(modelId);
  }

  /** The Explorer note's words for its axis: "0.01 Wh to 10 kWh". */
  function explorerScaleText(query = 'short') {
    const { minLog, maxLog } = explorerScale(query);
    return `${decadeLabel(minLog, true)} to ${decadeLabel(maxLog, true)}`;
  }

  /**
   * A short-query range drawn on one log axis that every Explorer row
   * shares (explorerScale), so ranges compare by eye: where a range sits
   * and how wide it is. Its colours run between the grades it spans.
   * Decorative: the figures are in the text beside it.
   */
  function explorerRangeBar(desc, query = 'short') {
    const { minLog, maxLog } = explorerScale(query);
    const pos = (wh) => Math.min(100, Math.max(0, ((Math.log10(wh) - minLog) / (maxLog - minLog)) * 100));
    const bar = el('span', 'explorer-range');
    bar.setAttribute('aria-hidden', 'true');
    for (let d = minLog + 1; d < maxLog; d += 1) {
      const tick = el('span', 'explorer-range-tick');
      tick.style.left = `${pos(10 ** d)}%`;
      bar.appendChild(tick);
    }
    const fill = el('span', 'explorer-range-fill');
    const low = pos(desc.lowWh);
    // A floor runs to the end of the axis; a single figure is a short mark.
    const high = desc.highWh === null ? 100 : pos(desc.highWh);
    fill.style.left = `${Math.min(low, 98.5)}%`;
    fill.style.width = `${Math.max(1.5, high - low)}%`;
    fill.dataset.grade = desc.gradeLow;
    fill.dataset.gradeHigh = desc.gradeHigh || desc.gradeLow;
    bar.appendChild(fill);
    return bar;
  }

  function renderExplorer() {
    const grid = $('explorer-grid');
    clearChildren(grid);
    const compact = explorerCompact();
    grid.classList.toggle('is-compact', compact);

    const allModels = state.engine.listModels();
    const models = allModels
      .filter(explorerMatches)
      .map((m) => ({
        meta: m,
        short: shortQueryImpact(m.id),
        long: referenceImpact(m.id, 10000, 1500)
      }))
      .filter((x) => x.short);

    const byShort = (a, b) => a.short.energy.wh - b.short.energy.wh;
    if (state.explorerSort === 'long-asc') {
      models.sort((a, b) => (a.long ? a.long.energy.wh : Infinity) - (b.long ? b.long.energy.wh : Infinity));
    } else if (state.explorerSort === 'name-asc') {
      models.sort((a, b) => a.meta.name.localeCompare(b.meta.name));
    } else if (state.explorerSort === 'provider') {
      models.sort((a, b) => EcoPromptCore.compareProviders(a.meta.provider, b.meta.provider) || byShort(a, b));
    } else {
      models.sort(byShort);
    }

    // The first few, unless the user filtered or asked for all.
    const first = EXPLORER_FIRST[compact ? 'compact' : 'grid'];
    const capped = !state.explorerShowAll && !explorerFiltered() && models.length > first + 2;
    const shown = capped ? models.slice(0, first) : models;
    $('explorer-count').textContent = `Showing ${shown.length} of ${allModels.length} current models`;
    // The bars and a phone row's figure follow the sort: the long query's
    // when sorted by it, else the short query's.
    const query = state.explorerSort === 'long-asc' ? 'long' : 'short';
    $('explorer-scale-query').textContent = query === 'long' ? 'long-query' : 'short-query';
    $('explorer-scale').textContent = explorerScaleText(query);
    $('explorer-sorted').textContent = `Sorted by ${EXPLORER_SORT_WORDS[state.explorerSort] || EXPLORER_SORT_WORDS['short-asc']}`;
    $('explorer-no-match').classList.toggle('hidden', models.length > 0);
    const moreBtn = $('explorer-more-btn');
    const canFold = state.explorerShowAll && !explorerFiltered() && models.length > first + 2;
    moreBtn.classList.toggle('hidden', !capped && !canFold);
    moreBtn.textContent = capped ? `Show all ${models.length} models` : 'Show fewer';
    moreBtn.setAttribute('aria-expanded', String(!capped));

    let group = null;
    for (const { meta, short, long } of shown) {
      if (state.explorerSort === 'provider' && meta.provider !== group) {
        group = meta.provider;
        const n = models.filter((x) => x.meta.provider === group).length;
        const heading = el('h3', 'explorer-group', group);
        heading.appendChild(el('span', 'explorer-group-count', ` · ${n} ${n === 1 ? 'model' : 'models'}`));
        grid.appendChild(heading);
      }
      const card = el('article', compact ? 'explorer-card is-compact' : 'explorer-card');
      const sorted = query === 'long' && long ? long : short;
      // The grade, the bar and a phone row's figure are all the sorted
      // query's, so a long range never sits beside a short query's grade.
      const desc = describeImpact(sorted);
      const bar = explorerRangeBar(desc, sorted === long ? 'long' : 'short');
      const whOf = (impact) => (impact.energy.range ? describeImpact(impact).rangeText : formatWh(impact.energy.wh));
      const kind = (EXPLORER_KINDS.find(([k]) => k === explorerKindOf(meta)) || [null, null])[1];
      const metaLine = [meta.host, meta.sizeClass, kind].filter(Boolean).join(' · ');
      const pill = el('span', 'grade-pill');
      paintGrade(pill, desc);
      pill.setAttribute('aria-label', `${desc.gradeLabel} at a ${sorted === long ? 'long' : 'short'} query`);

      // On a phone, one row (grade, name and range at the sorted query)
      // that opens to the rest; elsewhere, the whole card.
      let body = card;
      if (compact) {
        const moreId = `explorer-more-${meta.id.replace(/[^a-z0-9-]/gi, '-')}`;
        const open = explorerOpen.has(meta.id);
        const row = el('button', 'explorer-row');
        row.type = 'button';
        row.setAttribute('aria-expanded', String(open));
        row.setAttribute('aria-controls', moreId);
        const main = el('span', 'explorer-row-main');
        main.appendChild(el('span', 'explorer-name', meta.name));
        if (state.explorerSort !== 'provider') main.appendChild(el('span', 'explorer-provider', meta.provider));
        row.append(pill, main, el('span', 'explorer-row-range', whOf(sorted)));
        const chevron = el('span', 'explorer-row-chevron');
        chevron.setAttribute('aria-hidden', 'true');
        row.append(chevron, bar);
        card.appendChild(row);
        body = el('div', 'explorer-more');
        body.id = moreId;
        body.hidden = !open;
        body.appendChild(el('p', 'explorer-provider', metaLine));
        row.addEventListener('click', () => {
          const next = row.getAttribute('aria-expanded') !== 'true';
          row.setAttribute('aria-expanded', String(next));
          body.hidden = !next;
          if (next) explorerOpen.add(meta.id);
          else explorerOpen.delete(meta.id);
        });
      } else {
        const head = el('div', 'explorer-head');
        const names = el('div');
        names.appendChild(el('div', 'explorer-name', meta.name));
        names.appendChild(el('div', 'explorer-provider', `${meta.provider} · ${metaLine}`));
        head.appendChild(names);
        head.appendChild(pill);
        card.appendChild(head);
      }

      const stats = el('div', 'explorer-stats');
      const mkStat = (label, value) => {
        const s = el('div', 'explorer-stat');
        s.appendChild(el('span', 'stat-label', label));
        s.appendChild(el('span', 'stat-value', value));
        return s;
      };
      const shortStat = mkStat('Short query', whOf(short));
      const longStat = long ? mkStat('Long query', whOf(long)) : null;
      if (!compact) (sorted === long && longStat ? longStat : shortStat).appendChild(bar);
      stats.appendChild(shortStat);
      if (longStat) stats.appendChild(longStat);
      body.appendChild(stats);

      // The estimate caveat is said once, in the section note; a card
      // keeps only what is its own: a figure its provider reported.
      const anchor = providerAnchor(meta.id);
      if (anchor && typeof anchor.energy_wh === 'number') {
        const chips = el('div', 'explorer-chips');
        const ac = el('span', 'info-chip', `${meta.provider}-reported: ${anchor.energy_wh} Wh`);
        ac.dataset.kind = 'anchor';
        if (anchor.label) ac.title = anchor.label;
        chips.appendChild(ac);
        body.appendChild(chips);
      }

      const actions = el('div', 'explorer-actions');
      const coachBtn = el('button', 'icon-btn', 'Coach');
      coachBtn.type = 'button';
      coachBtn.addEventListener('click', () => {
        selectModel(meta.id);
        scrollToEl($('coach'));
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
            onClick: () => scrollToEl($('compare'))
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
      body.appendChild(actions);
      if (body !== card) card.appendChild(body);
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
      carried: it.carried,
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
      // A level carried from another model, as a shared link's c: the
      // saved prompt reopens with the Compare and model tip it was saved with.
      carried: state.wantedEffort && state.wantedEffort !== state.reasoningEffort ? state.wantedEffort : null,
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

    // The box keeps the padding; the text inside it is clamped to three
    // lines, so no part of a fourth line shows in the padding.
    const preview = el('div', 'library-item-text');
    preview.appendChild(el('p', 'library-item-clamp', it.text || ''));
    card.appendChild(preview);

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
      meta.appendChild(el('span', null, EcoPromptCore.effortPhrase(opt ? opt.label : EcoPromptCore.effortLabel(null, inputs.effort), inputs.effort)));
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
            carried: inputs.carried,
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

    const sample = teamIsSample();
    $('team-sample-btn').classList.toggle('hidden', state.teamFiles.length > 0);
    $('team-sample-note').classList.toggle('hidden', !sample);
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

    $('team-summary-text').textContent = `${sample ? 'Sample data · ' : ''}${modeLabel}${hashNote}${savingsNote} — ${narrative.sentence}`;
    $('team-stat-queries').textContent = EcoPromptCore.formatCount(merged.totals.queries);
    $('team-stat-queries-sub').textContent = `${merged.activeDays} active ${merged.activeDays === 1 ? 'day' : 'days'}`;
    $('team-stat-energy').textContent = narrative.energy.primary;
    $('team-stat-energy-sub').textContent = EcoPromptCore.technicalBeside(narrative.energy);
    $('team-stat-water').textContent = narrative.water.primary;
    $('team-stat-water-sub').textContent = EcoPromptCore.technicalBeside(narrative.water);
    $('team-stat-carbon').textContent = narrative.carbon.primary;
    $('team-stat-carbon-sub').textContent = EcoPromptCore.technicalBeside(narrative.carbon);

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
          el('strong', null, EcoPromptCore.familyName ? EcoPromptCore.familyName(fam) : fam),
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

  function teamIsSample() {
    return state.teamFiles.length > 0 && state.teamFiles.every((f) => f.sample);
  }

  /**
   * Six made-up contributors, so the dashboard can be seen before anyone
   * has exported a real file. Each is a team file built with core's own
   * buildTeamFile from this catalog's estimates for the models the
   * extension assumes on each chat site, over the last three weeks.
   * Seeded, so it is the same sample every time; marked `sample` and
   * labelled "Sample data" wherever it shows.
   */
  function sampleTeamFiles() {
    const engine = state.engine;
    let seed = 20261223;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const sites = ['chatgpt.com', 'claude.ai', 'gemini.google.com', 'chat.mistral.ai', 'chat.deepseek.com', 'grok.com'];
    const picks = sites
      .map((host) => ({ host, modelId: (EcoPromptCore.hostDefault(host) || {}).modelId }))
      .filter((p) => p.modelId && engine.getModel(p.modelId));
    if (!picks.length) return [];
    // Mostly short chat questions, some longer jobs.
    const sizes = [[60, 200, 0.35], [150, 350, 0.35], [400, 700, 0.2], [1200, 1000, 0.1]];
    const pickSize = () => {
      let r = rand();
      for (const sz of sizes) {
        if ((r -= sz[2]) <= 0) return sz;
      }
      return sizes[0];
    };
    const priced = new Map();
    const figures = (modelId, inTokens, outTokens) => {
      const key = `${modelId}|${inTokens}|${outTokens}`;
      if (!priced.has(key)) {
        const impact = engine.estimateImpact(EcoPromptCore.impactRequest({ modelId, inTokens, outTokens }));
        const range = impact.energy.range;
        priced.set(key, {
          energyWh: impact.energy.wh,
          waterMl: impact.water.ml,
          carbonG: impact.carbon.gCO2e,
          grade: impact.grade.grade,
          ...(range ? { lowWh: range.lowWh, highWh: range.highWh } : {})
        });
      }
      return priced.get(key);
    };
    const today = new Date();
    today.setHours(12, 0, 0, 0);
    const DAY = 86400000;
    const files = [];
    for (let c = 0; c < 6; c++) {
      const favourite = picks[c % Math.min(3, picks.length)];
      const queries = 25 + Math.floor(rand() * 50);
      const rows = [];
      for (let q = 0; q < queries; q++) {
        const site = rand() < 0.7 ? favourite : picks[Math.floor(rand() * picks.length)];
        const [inTokens, outTokens] = pickSize();
        rows.push({
          ts: today.getTime() - (1 + Math.floor(rand() * 21)) * DAY + Math.floor(rand() * 6) * 3600000,
          host: site.host,
          modelId: site.modelId,
          ...figures(site.modelId, inTokens, outTokens)
        });
      }
      const file = EcoPromptCore.parseTeamOrHistoryFile(
        EcoPromptCore.buildTeamFile(rows, { savingsWh: Math.round(rand() * 40) / 10 })
      );
      if (file) files.push({ ...file, sample: true });
    }
    return files;
  }

  function loadSampleTeam() {
    state.teamFiles = sampleTeamFiles();
    renderTeamRollup();
    showToast(state.teamFiles.length
      ? 'Sample data loaded: six made-up contributors'
      : 'No sample could be built from this catalog');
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
          // Real files replace the sample rather than mixing with it.
          if (teamIsSample()) state.teamFiles = [];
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
    a.download = `ecoprompt-${teamIsSample() ? 'sample-' : ''}rollup-${new Date().toISOString().slice(0, 10)}.csv`;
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
      title: merged.contributors === 1
        ? 'Personal AI Footprint Recap'
        : `Team AI Footprint (${merged.contributors} members${teamIsSample() ? ', sample data' : ''})`,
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
      a.download = `ecoprompt-${teamIsSample() ? 'sample-' : ''}recap-${new Date().toISOString().slice(0, 10)}.png`;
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
    $('team-sample-btn').addEventListener('click', loadSampleTeam);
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

  /** A default title: the prompt's start, cut at a word boundary. */
  function defaultSaveTitle(text, max = 60) {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    const head = flat.slice(0, max + 1);
    const space = head.lastIndexOf(' ');
    const cut = space >= max / 2 ? head.slice(0, space) : flat.slice(0, max);
    return `${cut.replace(/[\s,;:.!?\u2013\u2014-]+$/, '')}…`;
  }

  function openSaveModal() {
    const dialog = $('save-modal');
    $('save-title-input').value = defaultSaveTitle($('prompt-input').value);
    if (typeof dialog.showModal === 'function') {
      dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    $('save-title-input').focus();
    $('save-title-input').select();
  }

  function closeSaveModal() {
    const dialog = $('save-modal');
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    $('save-library-btn').focus();
  }

  function initModal() {
    const dialog = $('save-modal');
    $('save-modal-cancel').addEventListener('click', closeSaveModal);
    // Save (or Enter in the title) submits the form; saving happens here,
    // before the dialog closes, so the library shows it at once.
    $('save-modal-form').addEventListener('submit', (e) => {
      e.preventDefault();
      saveLibraryEntry($('save-title-input').value.trim());
      closeSaveModal();
    });
    // A click on the backdrop lands on the <dialog> itself (the form fills it).
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) closeSaveModal();
    });
    // However it closed (Save, Cancel, Escape, backdrop), focus goes back
    // to the button that opened it.
    dialog.addEventListener('close', () => {
      $('save-library-btn').focus();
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
    const sectionIds = ['coach', 'compare', 'get-it', 'library', 'models', 'teams', 'methodology'];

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

  /** Copy buttons beside the install snippets ("Use it where you work"). */
  function initCopyButtons() {
    document.querySelectorAll('button[data-copy-target]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const target = document.getElementById(btn.dataset.copyTarget);
        if (!target) return;
        const ok = await copyToClipboard(target.textContent);
        showToast(ok ? 'Copied' : 'Copy failed — select the text and copy it instead');
      });
    });
  }

  /**
   * Long reference blocks (the Methodology cards, the install steps) are
   * <details>, open in the HTML. On a phone they start folded to their
   * headings: Methodology alone was 3,500px tall there. #methodology still
   * lands on its section, and the browser opens a folded block itself when
   * a link or find-in-page points inside it.
   */
  function initPhoneFolds() {
    if (!(window.matchMedia && window.matchMedia('(max-width: 760px)').matches)) return;
    document.querySelectorAll('details[data-phone-fold]').forEach((block) => {
      block.open = false;
    });
  }

  // "Try again" after the core bundle failed to load: a page never asks
  // for a failed script again by itself, so this does, with a fresh
  // address past any cached failure, and starts once it has run (or
  // failed again, which shows the card again).
  let bundleRetries = 0;
  function retryLoad() {
    if (window.EcoPromptCore && EcoPromptCore.createBundledEngine) {
      boot();
      return;
    }
    $('app-error').classList.add('hidden');
    $('app-loading').classList.remove('hidden');
    const script = document.createElement('script');
    bundleRetries += 1;
    script.src = `vendor/core.bundle.js?retry=${bundleRetries}`;
    script.addEventListener('load', boot, { once: true });
    script.addEventListener('error', boot, { once: true });
    document.head.appendChild(script);
  }

  async function boot() {
    // The page's own text is already on screen (the scripts are deferred);
    // only the figures wait for the engine.
    $('app-loading').classList.remove('hidden');
    $('app-error').classList.add('hidden');
    document.documentElement.classList.remove('engine-missing');
    $('app-main').classList.remove('hidden');
    $('app-main').setAttribute('aria-busy', 'true');
    try {
      await loadData();
    } catch (err) {
      // The page's own text (the hero, Get it, Methodology) needs no
      // engine and stays; only the parts that do are set aside.
      $('app-loading').classList.add('hidden');
      document.documentElement.classList.add('engine-missing');
      $('app-main').removeAttribute('aria-busy');
      $('app-error').classList.remove('hidden');
      $('app-error-detail').textContent =
        `What stopped them: ${err && err.message ? err.message : 'an unknown error'}.`;
      return;
    }
    $('app-loading').classList.add('hidden');
    $('app-main').removeAttribute('aria-busy');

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
    sharedLinkSettled = true;
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return;
    // A new version takes over at once (skipWaiting + clients.claim), but
    // this page still runs the old files: say so, with a Reload. The very
    // first install also changes controller, so only a page that already
    // had one is told.
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      showToast('EcoPrompt Coach was updated', {
        label: 'Reload',
        onClick: () => {
          reloading = true;
          location.reload();
        }
      });
    });
    navigator.serviceWorker.register('sw.js').catch(() => {
      /* non-fatal in restricted contexts */
    });
  }

  function init() {
    initNav();
    initPhoneFolds();
    initCopyButtons();
    initToastHold();
    initModal();
    registerServiceWorker();
    $('retry-load').addEventListener('click', retryLoad);
    window.addEventListener('hashchange', () => {
      if (state.engine) applySharedLink({ fromHashChange: true });
    });
    boot();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
