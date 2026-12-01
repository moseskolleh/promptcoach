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
    'output-slider': [5, 20000],
    'compare-input-slider': [10, 100000],
    'compare-output-slider': [5, 20000]
  };

  function sliderToTokens(id, position) {
    const [lo, hi] = TOKEN_SCALES[id];
    const tokens = Math.round(lo * Math.pow(hi / lo, Number(position) / 1000));
    $(id).setAttribute('aria-valuetext', `${tokens} tokens`);
    return tokens;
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
    node.classList.toggle('is-span', desc.gradeText.length > 1);
    if (desc.gradeHigh && desc.gradeHigh !== desc.gradeLow) {
      node.style.setProperty('--grade-from', `var(--grade-${desc.gradeLow.toLowerCase()})`);
      node.style.setProperty('--grade-to', `var(--grade-${desc.gradeHigh.toLowerCase()})`);
      node.dataset.span = 'true';
    } else {
      node.style.removeProperty('--grade-from');
      node.style.removeProperty('--grade-to');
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

  /* ============================ 2. State ============================ */

  const state = {
    engine: null,
    conv: null,
    modelsRaw: null,

    modelId: EcoPromptCore.DEFAULT_MODEL_ID,
    regionKey: 'default',
    reasoningEffort: 'standard',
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
    clearChildren(dotsEl);

    let i = 0;
    const show = (idx) => {
      i = idx;
      const fact = facts[idx];
      emojiEl.textContent = fact.badge;
      textEl.textContent = fact.text;
      Array.from(dotsEl.children).forEach((d, j) => {
        d.classList.toggle('active', j === idx);
        d.setAttribute('aria-pressed', String(j === idx));
      });
      const wrap = $('demo-fact');
      wrap.classList.remove('fact-swap');
      void wrap.offsetWidth;
      wrap.classList.add('fact-swap');
    };

    const restartTimer = () => {
      clearInterval(state.demoTimer);
      state.demoTimer = setInterval(() => {
        show((i + 1) % facts.length);
      }, 5500);
    };

    facts.forEach((f, idx) => {
      const dot = el('button');
      dot.type = 'button';
      dot.setAttribute('aria-label', `Show fact ${idx + 1}: ${f.badge}`);
      dot.addEventListener('click', () => {
        show(idx);
        restartTimer();
      });
      dotsEl.appendChild(dot);
    });

    show(0);
    restartTimer();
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
    const option = (m) => {
      const impact = shortQueryImpact(m.id);
      const desc = impact ? describeImpact(impact) : null;
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${EcoPromptCore.gradeDot(desc && impact.grade.grade)} ${m.name} — grade ${desc ? desc.gradeText : '?'}` +
        `${m.isReasoning ? ' · reasoning' : ''}${desc && desc.estimated ? ' · estimated' : ''}`;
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

  function syncReasoningControl() {
    const model = state.engine.getModel(state.modelId);
    const field = $('reasoning-field');
    field.classList.toggle('hidden', !(model && model.isReasoning));
    $('reasoning-control').querySelectorAll('button').forEach((btn) => {
      btn.setAttribute('aria-checked', String(btn.dataset.effort === state.reasoningEffort));
    });
  }

  function setSegmentWidths(impact) {
    const { fixedWh, inputWh, outputWh } = impact.energy.breakdown;
    const total = Math.max(1e-9, fixedWh + inputWh + outputWh);
    const pct = (x) => `${Math.max(0, (x / total) * 100)}%`;
    const label = impact.estimate
      ? (x) => `${Math.round(Math.max(0, (x / total) * 100))}%`
      : formatWh;
    $('bar-fixed').style.width = pct(fixedWh);
    $('bar-input').style.width = pct(inputWh);
    $('bar-output').style.width = pct(outputWh);
    $('legend-fixed').textContent = label(fixedWh);
    $('legend-input').textContent = label(inputWh);
    $('legend-output').textContent = label(outputWh);
    const thinking = impact.estimate && impact.estimate.rangeOnly ? impact.estimate.thinkingTokens : null;
    const n = EcoPromptCore.formatCount;
    $('breakdown-note').textContent = thinking
      ? `visible answer only · thinking adds ${thinking.lowTokens > 0 ? `${n(thinking.lowTokens)}–` : 'up to '}${n(thinking.highTokens)} hidden tokens`
      : 'output tokens dominate';
    $('energy-breakdown-bar').setAttribute(
      'aria-label',
      `Energy breakdown${thinking ? ' of the visible answer' : ''}: fixed ${label(fixedWh)}, input ${label(inputWh)}, output ${label(outputWh)}`
    );
  }

  function applyPromptChange(newText, toastPrefix) {
    const prevText = $('prompt-input').value;
    const before = state.impact;

    $('prompt-input').value = newText;
    state.outputTouched = false;
    updateCoach();

    showToast(toastPrefix + EcoPromptCore.changeNote(before, state.impact), {
      label: 'Undo',
      onClick: () => {
        $('prompt-input').value = prevText;
        state.outputTouched = false;
        updateCoach();
        showToast('Original prompt restored');
      }
    });
  }

  function switchModelAction(model, toast) {
    state.modelId = model.id;
    $('model-select').value = model.id;
    syncReasoningControl();
    syncSuccessorBanner();
    updateCoach();
    showToast(toast);
  }

  let lastTipAction = { key: null, action: null };

  function tipButton(tip, analysis) {
    const inputs = coachInputs(analysis);
    const key = tip.kind === 'model' ? JSON.stringify(inputs) : null;
    const action = key !== null && key === lastTipAction.key
      ? lastTipAction.action
      : EcoPromptCore.tipAction(tip, { engine: state.engine, ...inputs });
    if (key !== null) lastTipAction = { key, action };
    if (!action) return null;
    return {
      label: action.label,
      onClick: action.kind === 'model'
        ? () => switchModelAction(action.model, action.toast)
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

  function renderTips(analysis) {
    const seen = {};
    const items = analysis.tips.map((tip) => {
      seen[tip.kind] = (seen[tip.kind] || 0) + 1;
      const key = `${tip.kind}#${seen[tip.kind]}`;
      if (!tipNodes.has(key)) tipNodes.set(key, tipNode());
      const node = tipNodes.get(key);
      node.item.dataset.priority = tip.priority || 'low';
      setText(node.title, tip.title);
      setText(node.priority, tip.priority || '');
      setText(node.desc, tip.description);
      setText(node.impact, tip.impact ? `→ ${tip.impact}` : '');
      const action = tipButton(tip, analysis);
      if (action) setText(node.btn, action.label);
      node.onClick = action ? action.onClick : null;
      syncChildren(node.body, [node.head, node.desc, ...(tip.impact ? [node.impact] : []), ...(action ? [node.btn] : [])]);
      return node.item;
    });
    syncChildren($('tips-list'), items);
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
      state.outputTouched = false;
      emptyEl.classList.remove('hidden');
      bodyEl.classList.add('hidden');
      $('prompt-token-count').textContent = '0 tokens';
      $('prompt-task-type').textContent = '';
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
      $('output-slider-value').textContent = String(state.outputTokens);
    }

    const impact = coachImpact(analysis, {
      modelId: state.modelId,
      region: state.regionKey,
      effort: state.reasoningEffort,
      outTokens: state.outputTokens
    });
    state.impact = impact;
    if (!impact) return;

    emptyEl.classList.add('hidden');
    bodyEl.classList.remove('hidden');

    const instant = EcoPromptCore.solveInstantQuery ? EcoPromptCore.solveInstantQuery(text) : null;
    if (instant) {
      $('instant-banner').classList.remove('hidden');
      $('instant-answer').textContent = `${instant.answer}`;
      $('instant-detail').textContent = `${instant.detail} — no AI model call needed.`;
      $('instant-copy-btn').dataset.answer = instant.answer;
    } else {
      $('instant-banner').classList.add('hidden');
    }

    const desc = describeImpact(impact);
    paintGrade($('grade-badge'), desc, $('grade-letter'));
    $('grade-summary').textContent =
      `${impact.model.name} · ${analysis.taskType} · ${impact.category} query`;
    $('grade-detail').textContent = desc.estimated
      ? (desc.rangeOnly ? `${desc.whText} per query` : `about ${desc.whText} per query (${desc.rangeText})`)
      : `${formatWh(impact.energy.wh)} per query · eco-score ${impact.grade.score}/100` +
        (impact.energy.extrapolated ? ' · extrapolated beyond benchmark range' : '');
    const chipRow = $('grade-chips');
    clearChildren(chipRow);
    for (const chip of estimateChips(desc)) chipRow.appendChild(chip);
    chipRow.classList.toggle('hidden', !desc.estimated);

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
    const cifLabel = state.regionKey === 'default'
      ? `${impact.model.host} grid`
      : 'your selected grid';
    const proxy = impact.factors.hostProxyOf && state.engine.grids.providers[impact.factors.hostProxyOf];
    $('carbon-detail').textContent =
      `${EcoPromptCore.formatCif(impact.factors.cif)} · ${cifLabel} · incl. 15% embodied` +
      (proxy ? ` · borrowed from ${proxy.name} until ${impact.model.provider}'s own figures are read` : '');

    setSegmentWidths(impact);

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

    renderTips(analysis);
    updateStickyPill();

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

  function updateStickyPill() {
    const pill = $('sticky-pill');
    if (!state.impact) {
      pill.classList.add('hidden');
      return;
    }
    paintGrade($('sticky-grade'), describeImpact(state.impact));
    const range = state.impact.energy.range;
    $('sticky-text').textContent = range
      ? state.conv.energyRange(range.lowWh, range.highWh).primary
      : state.conv.energy(state.impact.energy.wh).primary;
    pill.classList.toggle('hidden', state.coachInView);
  }

  function initStickyPill() {
    $('sticky-pill').addEventListener('click', () => {
      $('coach').scrollIntoView({ behavior: 'smooth' });
      $('prompt-input').focus({ preventScroll: true });
    });
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver((entries) => {
      state.coachInView = entries[0].isIntersecting;
      updateStickyPill();
    }, { rootMargin: '-64px 0px 0px 0px' });
    observer.observe($('coach'));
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
    if (state.reasoningEffort !== 'standard') params.set('e', state.reasoningEffort);
    if (state.outputTouched) params.set('o', String(state.outputTokens));
    return `${location.origin}${location.pathname}#share?${params.toString()}`;
  }

  function coachImpact(analysis, { modelId, region, effort, outTokens }) {
    return state.engine.estimateImpact(EcoPromptCore.impactRequest({
      modelId,
      inTokens: analysis.tokens,
      outTokens,
      taskMultiplier: analysis.energyMultiplier,
      effort,
      region
    }));
  }

  function coachInputs(analysis) {
    return {
      modelId: state.modelId,
      inTokens: analysis.tokens,
      outTokens: state.outputTokens,
      taskMultiplier: analysis.energyMultiplier,
      effort: state.reasoningEffort,
      region: state.regionKey
    };
  }

  function cleanCoachInputs({ modelId, region, effort, outTokens }) {
    return {
      modelId: typeof modelId === 'string' && state.engine.getModel(modelId) ? modelId : null,
      region: typeof region === 'string' && state.engine.getRegionCif(region) !== null ? region : 'default',
      effort: effort === 'low' || effort === 'high' ? effort : 'standard',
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
      $('output-slider-value').textContent = String(clean.outTokens);
    }
    syncReasoningControl();
    updateCoach();
    renderCompare();
    requestAnimationFrame(() => $('coach').scrollIntoView({ behavior: 'smooth' }));
  }

  function applySharedLink() {
    if (!location.hash.startsWith('#share?')) return false;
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
      syncReasoningControl();
      syncSuccessorBanner();
      updateCoach();
    });
    $('successor-compare-btn').addEventListener('click', compareWithSuccessor);

    $('region-select').addEventListener('change', (e) => {
      state.regionKey = e.target.value;
      updateCoach();
      syncCompareContextBar();
      renderCompare();
    });

    $('reasoning-control').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-effort]');
      if (!btn) return;
      state.reasoningEffort = btn.dataset.effort;
      syncReasoningControl();
      updateCoach();
      syncCompareContextBar();
      renderCompare();
    });

    const slider = $('output-slider');
    slider.addEventListener('input', () => {
      state.outputTouched = true;
      state.outputTokens = sliderToTokens('output-slider', slider.value);
      $('output-slider-value').textContent = String(state.outputTokens);
      paintSlider(slider);
      updateCoachDebounced();
    });

    $('output-ticks').addEventListener('click', (e) => {
      const tick = e.target.closest('button[data-tokens]');
      if (!tick) return;
      state.outputTouched = true;
      state.outputTokens = Number(tick.dataset.tokens);
      setTokenSlider('output-slider', state.outputTokens);
      $('output-slider-value').textContent = String(state.outputTokens);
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
    envEl.textContent = `${regionName} · ${state.reasoningEffort} effort`;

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
      const nonAlways = modelsByShortQuery((m) => m.thinking !== 'always').slice(0, 2);
      const thinkers = modelsByShortQuery((m) => m.thinking === 'always' || m.isReasoning).slice(-2);
      ids = [...new Set([...nonAlways, ...thinkers].map((m) => m.id))].slice(0, 4);
    } else if (preset === 'measured') {
      const measured = modelsByShortQuery((m) => m.dataSource === 'measured').slice(0, 4);
      ids = measured.map((m) => m.id);
    }
    if (ids.length < 2) ids = defaultCompareIds();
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
    syncCompareChipStates();
    renderCompare();
    return true;
  }

  function syncCompareChipStates() {
    $('compare-selection-count').textContent = `${state.compareIds.length} / 4 selected`;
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
        if (impact) dot.style.background = EcoPromptCore.gradeColor(impact.grade.grade);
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
        effort: state.reasoningEffort,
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

  function renderCompareChart(results) {
    const wrap = $('compare-chart');
    clearChildren(wrap);
    if (!results.length) return;

    const NS = 'http://www.w3.org/2000/svg';
    const rowH = 54;
    const labelH = 19;
    const barH = 16;
    const width = 620;
    const height = results.length * rowH + 6;
    const descs = results.map(describeImpact);
    const reserve = descs.some((d) => d.estimated) ? 130 : 95;
    const span = width - reserve;
    const topWh = (r, d) => (d.estimated ? (d.highWh === null ? d.lowWh : d.highWh) : r.energy.wh);
    const maxWh = Math.max(...results.map((r, i) => topWh(r, descs[i])), 1e-9);
    const valueText = (r, d) => (d.estimated ? d.rangeText : formatWh(r.energy.wh));

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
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
        rangeBar.setAttribute('class', 'chart-span');
        rangeBar.setAttribute('fill', EcoPromptCore.gradeColor(d.gradeHigh || d.gradeLow));
        svg.appendChild(rangeBar);
      }
      const bar = document.createElementNS(NS, 'rect');
      bar.setAttribute('x', '0');
      bar.setAttribute('y', String(y + labelH));
      bar.setAttribute('width', String(chartBarWidths.get(r.model.id) || 8));
      bar.setAttribute('height', String(barH));
      bar.setAttribute('rx', '4');
      bar.setAttribute('class', 'chart-bar');
      bar.setAttribute('fill', EcoPromptCore.gradeColor(d.gradeLow));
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
    if (state.explorerKind === 'reasoning' && !meta.isReasoning) return false;
    if (state.explorerKind === 'standard' && meta.isReasoning) return false;
    if (state.explorerSource) {
      const short = shortQueryImpact(meta.id);
      const isEst = Boolean(short && describeImpact(short).estimated);
      if (state.explorerSource === 'estimated' && !isEst) return false;
      if (state.explorerSource === 'measured' && (isEst || meta.dataSource !== 'measured')) return false;
      if (state.explorerSource === 'anchored' && meta.dataSource !== 'anchored' && !providerAnchor(meta.id)) return false;
    }
    return true;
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

      actions.append(coachBtn, cmpBtn);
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
      ? coachImpact(analysis, { ...inputs, outTokens: inputs.outTokens || analysis.outputEstimate.estimated })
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
    showToast('Saved to your library');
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
    if (inputs.region !== 'default') meta.appendChild(el('span', null, `grid: ${inputs.region}`));
    if (impact && impact.model.isReasoning && inputs.effort !== 'standard') {
      meta.appendChild(el('span', null, `${inputs.effort} effort`));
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
      writeLibrary(readLibrary().filter((x) => x.id !== it.id));
      renderLibrary();
      showToast('Prompt deleted');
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
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), action ? 5200 : 2800);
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
      if (e.key === 'Escape' && !$('save-modal').classList.contains('hidden')) closeSaveModal();
    });
  }

  /* ============================ 10. Nav + scroll-spy + init ============================ */

  function initNav() {
    const burger = $('nav-burger');
    const links = $('nav-links');
    burger.addEventListener('click', () => {
      const open = links.classList.toggle('open');
      burger.setAttribute('aria-expanded', String(open));
      burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    });
    links.addEventListener('click', (e) => {
      if (e.target.closest('a')) {
        links.classList.remove('open');
        burger.setAttribute('aria-expanded', 'false');
      }
    });

    if (!('IntersectionObserver' in window)) return;
    const navItems = new Map();
    links.querySelectorAll('a[data-nav-section]').forEach((a) => {
      navItems.set(a.dataset.navSection, a);
    });
    const visible = new Set();
    const sectionIds = ['coach', 'compare', 'models', 'library', 'methodology'];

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
    if (!applySharedLink()) updateCoach();
  }

  function init() {
    initNav();
    initModal();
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
