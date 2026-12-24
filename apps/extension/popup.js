// EcoPrompt Coach — popup
// Three tabs: Coach (live prompt analysis + one-click tip actions),
// Compare (model comparison), Impact (personal dashboard from recorded history).

'use strict';

(() => {
  const Core = window.EcoPromptCore;
  function setGradeAttrs(el, desc) {
    if (!el) return;
    el.style.background = '';
    if (!desc) {
      delete el.dataset.grade;
      delete el.dataset.gradeHigh;
      delete el.dataset.span;
      return;
    }
    el.dataset.grade = desc.gradeLow || '';
    el.dataset.gradeHigh = desc.gradeHigh || desc.gradeLow || '';
    if (desc.gradeHigh && desc.gradeHigh !== desc.gradeLow) el.dataset.span = 'true';
    else delete el.dataset.span;
  }

  const DEFAULT_SETTINGS = globalThis.EcoPromptDefaults;
  // Effort labels that read as a level ("High effort"); any other label is
  // a provider's named mode and reads alone ("Instant", "Expert").
  const SettingsHelper = globalThis.EcoPromptSettings;
  const Days = globalThis.EcoPromptDays;
  const History = globalThis.EcoPromptHistory;

  const state = {
    engine: null,
    conv: null,
    settings: { ...DEFAULT_SETTINGS },
    models: [],
    modelDescs: {},
    prompt: '',
    analysis: null,
    impact: null,
    undoState: null,
    rightSizeKind: null,
    inputTokens: 100,
    outputTokens: 300,
    compareIds: [],
    // True once the user ticks or unticks a model in Compare; until then
    // the pair follows the coach (defaultComparePair).
    compareEdited: false,
    // The effort level the user wants ('' for each model's default), kept
    // apart from the select: the select shows what the current model makes
    // of it (core effortFor), so a level one model offers only as its
    // default, or not at all, still reaches the next model.
    wantedEffort: ''
  };

  const $ = (id) => document.getElementById(id);

  // --------------------------------------------------------------------------
  // Theme synchronization (system | dark | light via chrome.storage.sync)
  // --------------------------------------------------------------------------

  function resolvedTheme(pref) {
    const isLight = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    return SettingsHelper.resolveTheme(pref, isLight);
  }

  function applyTheme(pref) {
    const mode = resolvedTheme(pref);
    document.documentElement.setAttribute('data-theme', mode);
    const btn = $('theme-toggle-btn');
    if (btn) {
      const label = mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    }
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const next = current === 'dark' ? 'light' : 'dark';
    state.settings = { ...state.settings, theme: next };
    applyTheme(next);
    chrome.storage.sync.get('eco_settings', (data) => {
      chrome.storage.sync.set({ eco_settings: { ...((data && data.eco_settings) || {}), theme: next } });
    });
  }

  // --------------------------------------------------------------------------
  // Bootstrapping: data, settings, session state
  // --------------------------------------------------------------------------

  function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.sync.get('eco_settings', (data) => {
        resolve((data && data.eco_settings) || {});
      });
    });
  }

  function loadSession() {
    return new Promise((resolve) => {
      if (!chrome.storage.session) return resolve({});
      try {
        chrome.storage.session.get('eco_popup_state', (data) => {
          resolve((data && data.eco_popup_state) || {});
        });
      } catch (_e) {
        resolve({});
      }
    });
  }

  function saveSession() {
    if (!chrome.storage.session) return;
    try {
      chrome.storage.session.set({
        eco_popup_state: {
          prompt: state.prompt,
          modelId: $('model-select').value,
          effort: state.wantedEffort,
          compareIds: state.compareIds,
          compareEdited: state.compareEdited
        }
      });
    } catch (_e) {
      /* session storage unavailable */
    }
  }

  function popupInputs(extra = {}) {
    // The select starts from the saved setting (init), so its value is the
    // choice: '' is "Model's default effort", not a gap to fill.
    const effort = $('effort-select').value || undefined;
    return {
      effort,
      // A thinking level chosen for a model with a thinking switch means the
      // switch is on (as in the web coach); no choice leaves it unknown, so
      // the model is priced in its own default state.
      thinkingOn: effort ? effort !== 'none' : undefined,
      region: state.settings.regionKey,
      embodied: state.settings.includeEmbodied,
      // A model switch (a tip) carries the wanted level, so the switched
      // model is priced as picking it leaves it (core greenerModel).
      carriedEffort: state.wantedEffort || null,
      ...extra
    };
  }

  // --------------------------------------------------------------------------
  // Tab switching (with keyboard ArrowLeft/ArrowRight navigation)
  // --------------------------------------------------------------------------

  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((tab) => {
      const active = tab.dataset.tab === name;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.panel').forEach((panel) => {
      const active = panel.id === `panel-${name}`;
      panel.classList.toggle('is-active', active);
      panel.hidden = !active;
    });
    if (name === 'compare') renderCompare();
    if (name === 'impact') renderImpact();
  }

  // --------------------------------------------------------------------------
  // Coach tab
  // --------------------------------------------------------------------------

  // Each model's grade at the effort picking it would leave it on (core
  // quickGrades: the wanted level where offered, else its default), so the
  // list's label is the grade the coach then shows.
  function refreshQuickGrades() {
    state.modelDescs = Core.quickGrades(state.engine, state.models, popupInputs({ effort: state.wantedEffort || undefined }));
  }

  /** Keep a new wanted level; the model list's grades follow it. */
  function setWantedEffort(level) {
    state.wantedEffort = level || '';
    const selected = $('model-select').value;
    refreshQuickGrades();
    populateModelSelect();
    $('model-select').value = selected;
    populateChecklist();
  }

  function populateModelSelect() {
    const select = $('model-select');
    select.textContent = '';
    // Providers A to Z, as every model list orders them.
    for (const [provider, models] of Core.providerGroups(state.models)) {
      const group = document.createElement('optgroup');
      group.label = provider;
      for (const m of models) {
        const desc = state.modelDescs[m.id];
        const opt = document.createElement('option');
        opt.value = m.id;
        // Name and grades only: every current model is estimated, so
        // "· est." said nothing and pushed the grade out of view.
        opt.textContent = `${m.name} · ${desc ? desc.gradeText : '?'}`;
        opt.dataset.grade = desc ? desc.gradeLow : '?';
        group.appendChild(opt);
      }
      select.appendChild(group);
    }
  }

  /**
   * The effort select for a model, in the levels and words the web coach's
   * segments use (core effortOptions). The first option, '' (no pick), is
   * the model's default level ("Instant · default"), or Auto for a model
   * that decides for itself whether to think ("Auto (up to Medium)"): that
   * state is not the same as picking Medium. The other levels follow, in
   * the provider's words. The kept choice goes through core effortFor, so a
   * level the model doesn't offer, or its default, reads as no pick.
   * Returns true when the choice changed.
   */
  function syncEffortOptions(modelId, wanted = state.wantedEffort) {
    const select = $('effort-select');
    const before = select.value;
    const model = state.engine.getModel(modelId);
    const options = model ? Core.effortOptions(model) : [];
    const decides = !!(model && model.thinking === 'optional' && !model.defaultEffort);
    const def = options.find((o) => o.isDefault);
    // "High effort", but a provider's named mode reads alone ("Instant",
    // "Fast", "Expert", "Thinking"), as on the web's segments and in the
    // coach's effort tip (core effortPhrase).
    const text = (o) => Core.effortPhrase(o.label, o.level);
    select.textContent = '';
    const add = (value, label) => {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      select.appendChild(opt);
    };
    if (decides) add('', `Auto (up to ${def ? def.label : 'Medium'})`);
    else add('', def ? `${text(def)} · default` : 'Default effort');
    for (const o of options) if (decides || !o.isDefault) add(o.level, text(o));
    select.title = decides
      ? `Auto: ${model.name} decides whether to think${def ? `, up to ${def.label}` : ''}. Pick a level to price only that level.`
      : 'Reasoning effort';
    select.value = model ? (Core.effortFor(model, wanted) || '') : '';
    return select.value !== before;
  }

  function onModelChange() {
    const id = $('model-select').value;
    // The wanted level where the new model offers it, else its default.
    // The quick grades already price every model that way.
    syncEffortOptions(id);
    const desc = state.modelDescs[id];
    setGradeAttrs($('model-grade-dot'), desc);
    $('model-grade-dot').title = desc ? `${desc.gradeLabel} for a typical short query` : '';
    // A model with one effort (or none) has nothing to choose.
    $('effort-select').classList.toggle('hidden', Core.effortOptions(state.engine.getModel(id)).length < 2);
    renderCoach();
    saveSession();
  }

  /**
   * With an answer from the local solver, the model's estimate is what the
   * prompt would cost if sent anyway: one line ("If you asked Claude Sonnet
   * 5.6 instead: most likely about 4.1 Wh (1.5–17.8 Wh)") over the metrics,
   * folded until opened. Otherwise the metrics show as they are.
   */
  function syncAskFold(instant, impact, desc) {
    const fold = $('popup-ask-fold');
    const metrics = $('coach-metrics');
    if (!instant) {
      fold.classList.add('hidden');
      metrics.classList.remove('hidden');
      return;
    }
    const figure = !desc.estimated
      ? desc.whText
      : desc.floor ? `at least ${Core.formatWh(desc.lowWh)}` : `${desc.likelyText} (${desc.rangeText})`;
    fold.textContent = `If you asked ${impact.model.name} instead: ${figure}`;
    fold.classList.remove('hidden');
    metrics.classList.toggle('hidden', fold.getAttribute('aria-expanded') !== 'true');
  }

  let coachTimer = null;
  function onPromptInput() {
    state.prompt = $('prompt-input').value;
    state.undoState = null;
    clearTimeout(coachTimer);
    coachTimer = setTimeout(() => {
      renderCoach();
      saveSession();
    }, 240);
  }

  function syncUndoBanner() {
    const box = $('popup-undo');
    if (!state.undoState) {
      box.classList.add('hidden');
      return;
    }
    $('popup-undo-text').textContent = state.undoState.message;
    box.classList.remove('hidden');
  }

  function applyPopupPromptEdit(newText, toastPrefix) {
    const prevText = state.prompt;
    const before = state.impact;
    state.prompt = newText;
    $('prompt-input').value = newText;
    renderCoach();
    saveSession();
    state.undoState = {
      prevText,
      message: toastPrefix + Core.changeNote(before, state.impact)
    };
    syncUndoBanner();
  }

  function renderCoach() {
    const text = state.prompt.trim();
    const emptyEl = $('coach-empty');
    const analysisEl = $('coach-analysis');
    $('clear-prompt-btn').classList.toggle('hidden', state.prompt.length === 0);

    if (!text) {
      state.analysis = null;
      state.impact = null;
      $('composer-meta').textContent = '0 tokens';
      emptyEl.classList.remove('hidden');
      analysisEl.classList.add('hidden');
      syncUndoBanner();
      return;
    }
    emptyEl.classList.add('hidden');
    analysisEl.classList.remove('hidden');

    const analysis = Core.analyzePrompt(text);
    state.analysis = analysis;
    state.inputTokens = analysis.tokens;
    state.outputTokens = analysis.outputEstimate.estimated;
    $('composer-meta').textContent = `${analysis.tokens} ${analysis.tokens === 1 ? 'token' : 'tokens'} · ${analysis.taskType}`;

    const instant = Core.solveInstantQuery ? Core.solveInstantQuery(text) : null;
    const instantBox = $('popup-instant');
    if (instant) {
      instantBox.classList.remove('hidden');
      $('popup-instant-head').textContent = instant.answer;
      $('popup-instant-sub').textContent = `${instant.detail} — no AI call needed.`;
      $('popup-instant-copy').dataset.answer = instant.answer;
    } else {
      instantBox.classList.add('hidden');
    }

    const impact = state.engine.estimateImpact(Core.impactRequest(popupInputs({
      modelId: $('model-select').value,
      inTokens: analysis.tokens,
      outTokens: analysis.outputEstimate.estimated,
      taskMultiplier: analysis.energyMultiplier
    })));
    state.impact = impact;
    if (!impact) return;

    const desc = Core.describeImpact(impact);
    const badge = $('grade-badge');
    if (instant) {
      // Answered on this device: the grade is 0 Wh's, and the model's
      // estimate folds under "If you asked … instead", as on the web.
      const zero = state.engine.gradeFor(0).grade;
      badge.textContent = zero;
      setGradeAttrs(badge, { gradeLow: zero, gradeHigh: zero });
      badge.classList.remove('is-span');
      badge.title = `Eco-grade ${zero}: 0 Wh, answered on this device`;
    } else {
      badge.textContent = desc.gradeText;
      setGradeAttrs(badge, desc);
      badge.classList.toggle('is-span', desc.gradeText.length > 1);
      badge.title = desc.estimated ? desc.gradeLabel : `Eco-score ${impact.grade.score}/100`;
    }
    syncAskFold(instant, impact, desc);
    const estChip = $('chip-est');
    estChip.classList.toggle('hidden', !desc.estimated || !!instant);
    estChip.textContent = desc.chipText || '';
    estChip.title = desc.estimated ? desc.noteReason : '';
    $('chip-tokens').textContent = `${analysis.tokens} in`;
    $('chip-task').textContent = analysis.taskType;
    $('chip-output').textContent =
      `~${analysis.outputEstimate.estimated} out (${analysis.outputEstimate.min}–${analysis.outputEstimate.max})`;

    const c = state.conv.forImpact(impact);
    $('energy-primary').textContent = c.energy.primary;
    // A technical figure that is already the primary isn't said twice.
    $('energy-secondary').textContent = Core.technicalBeside(c.energy);
    const conf = impact.energy.confidence;
    const range = $('energy-range');
    if (desc.estimated) {
      range.textContent = desc.methodChip;
      range.title = desc.noteReason;
    } else {
      range.textContent = `± ${Core.formatWhRange(conf.minWh, conf.maxWh)}`;
      range.title = impact.energy.extrapolated
        ? 'Wider range: extrapolated beyond measured benchmark conditions'
        : 'Benchmark uncertainty range';
    }
    $('water-primary').textContent = c.water.primary;
    $('water-secondary').textContent = Core.technicalBeside(c.water);
    $('carbon-primary').textContent = c.carbon.primary;
    $('carbon-secondary').textContent = Core.technicalBeside(c.carbon);

    const rightSize = Core.rightSizeSuggestion
      ? Core.rightSizeSuggestion({
        engine: state.engine,
        ...popupInputs({
          modelId: $('model-select').value,
          inTokens: analysis.tokens,
          outTokens: analysis.outputEstimate.estimated,
          taskTypeRaw: analysis.taskTypeRaw,
          taskMultiplier: analysis.energyMultiplier
        }),
        // Answered on this device, or a job for another app: no advice on
        // which model to ask or how hard it should think.
        noModel: Core.needsNoModel(analysis)
      })
      : null;
    const rsEl = $('coach-rightsize');
    state.rightSizeKind = rightSize ? rightSize.kind : null;
    if (rightSize) {
      rsEl.classList.remove('hidden');
      rsEl.textContent = rightSize.headline;
    } else {
      rsEl.classList.add('hidden');
      rsEl.textContent = '';
    }

    const why = Core.explainImpact ? Core.explainImpact(impact, state.engine) : null;
    if (why) {
      $('coach-why').classList.remove('hidden');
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
      srcList.textContent = '';
      for (const s of why.sources || []) {
        const li = document.createElement('li');
        if (s.url && /^https?:\/\//i.test(s.url)) {
          const a = document.createElement('a');
          a.href = s.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = s.label;
          li.appendChild(a);
        } else {
          li.textContent = s.label;
        }
        srcList.appendChild(li);
      }
    } else {
      $('coach-why').classList.add('hidden');
    }

    const trimBtn = $('trim-btn');
    if (analysis.politeWords.totalTokensSaved > 0) {
      trimBtn.classList.remove('hidden');
      if (!trimBtn.classList.contains('is-copied')) {
        trimBtn.textContent =
          `Trim & copy optimized prompt (−${analysis.politeWords.totalTokensSaved} tokens)`;
      }
    } else {
      trimBtn.classList.add('hidden');
    }

    syncUndoBanner();
    renderTips(analysis);
  }

  function renderTips(analysis) {
    const list = $('tips-list');
    const topList = $('top-tip-list');
    list.textContent = '';
    topList.textContent = '';
    const tipCtx = {
      engine: state.engine,
      modelId: $('model-select').value,
      inTokens: analysis.tokens,
      outTokens: analysis.outputEstimate.estimated,
      taskMultiplier: analysis.energyMultiplier,
      ...popupInputs()
    };
    // Ranked by the saving each would make on this prompt (core coachTips),
    // with the same impact lines and actions as the web coach.
    const rows = Core.coachTips(analysis, tipCtx, state.prompt);
    rows.forEach((row, index) => {
      const tip = row.tip;
      const li = document.createElement('li');
      li.className = `tip tip-${row.priority}`;
      const title = document.createElement('div');
      title.className = 'tip-title';
      title.textContent = tip.title;
      const desc = document.createElement('p');
      desc.className = 'tip-desc';
      desc.textContent = tip.description;
      const impact = document.createElement('span');
      impact.className = 'tip-impact';
      impact.textContent = row.impact ? `→ ${row.impact}` : '';
      li.append(title, desc);
      if (row.impact) li.appendChild(impact);

      // An effort the model doesn't offer is advice only; its default is
      // the select's first option (core effortFor).
      const effortSelect = $('effort-select');
      const tipModel = state.engine.getModel($('model-select').value);
      const canPick = (level) => Core.effortOptions(tipModel).some((o) => o.level === level);
      const action = row.action && (row.action.kind !== 'effort' || canPick(row.action.targetEffort)) ? row.action : null;
      if (action) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-secondary btn-compact tip-action-btn';
        btn.textContent = action.label;
        btn.addEventListener('click', () => {
          if (action.kind === 'model' && action.model) {
            $('model-select').value = action.model.id;
            state.undoState = null;
            onModelChange();
          } else if (action.kind === 'text') {
            applyPopupPromptEdit(action.apply(state.prompt), action.toast);
          } else if (action.kind === 'effort') {
            effortSelect.value = Core.effortFor(tipModel, action.targetEffort) || '';
            effortSelect.dispatchEvent(new Event('change'));
          }
        });
        li.appendChild(btn);
      }
      // The biggest saving sits under the metrics card, before the "Why"
      // drawer; the rest follow under "More tips".
      (index === 0 ? topList : list).appendChild(li);
    });
    topList.classList.toggle('hidden', rows.length === 0);
    $('tips-title').classList.toggle('hidden', rows.length < 2);
    list.classList.toggle('hidden', rows.length < 2);
    // A tip of the banner's kind says what the banner would, wherever it
    // ranks: keep one (the web coach's rule).
    if (state.rightSizeKind && rows.some((r) => r.tip.kind === state.rightSizeKind)) {
      $('coach-rightsize').classList.add('hidden');
    }
  }

  async function onTrimClick() {
    const optimized = Core.generateOptimizedPrompt(state.prompt);
    const btn = $('trim-btn');
    try {
      await navigator.clipboard.writeText(optimized);
      btn.classList.add('is-copied');
      btn.textContent = 'Copied! Paste it into your chat';
    } catch (_e) {
      $('prompt-input').value = optimized;
      state.prompt = optimized;
      btn.classList.add('is-copied');
      btn.textContent = 'Clipboard blocked — prompt replaced above';
      renderCoach();
    }
    setTimeout(() => {
      btn.classList.remove('is-copied');
      renderCoach();
    }, 1800);
  }

  // --------------------------------------------------------------------------
  // Compare tab
  // --------------------------------------------------------------------------

  /**
   * Compare's pair until the user picks models: the coach's model and the
   * model the Coach tab's tip offers for this prompt (core greenerModel,
   * with the Coach tab's own inputs), so the two name the same switch, as
   * the web's Compare does. With no prompt, the greener model at a short
   * query, as on the web. Where no model is clearly greener, the first
   * Small model (Claude Haiku 5.5).
   */
  function defaultComparePair() {
    const currentId = $('model-select').value;
    const text = state.prompt.trim();
    const analysis = text ? Core.analyzePrompt(text) : null;
    const q = Core.QUICK_QUERY;
    const tip = currentId && state.engine.getModel(currentId)
      ? Core.greenerModel(state.engine, {
        modelId: currentId,
        inTokens: analysis ? analysis.tokens : q.inTokens,
        outTokens: analysis ? analysis.outputEstimate.estimated : q.outTokens,
        ...(analysis ? { taskMultiplier: analysis.energyMultiplier } : {}),
        ...popupInputs()
      })
      : null;
    const small = state.models.find((m) => m.sizeClass === 'Small' && m.id !== currentId) || state.models[0];
    return [...new Set([currentId, tip ? tip.model.id : small.id].filter(Boolean))];
  }

  /** Until the user picks models, Compare's pair follows the coach's model, prompt and effort. */
  function followCoachPair() {
    if (state.compareEdited) return;
    const pair = defaultComparePair();
    if (pair.join('|') === state.compareIds.join('|')) return;
    state.compareIds = pair;
    document.querySelectorAll('#model-checklist .check-row input').forEach((box) => {
      box.checked = pair.includes(box.value);
    });
    enforceCheckLimit();
  }

  function populateChecklist() {
    const wrap = $('model-checklist');
    wrap.textContent = '';
    for (const [provider, models] of Core.providerGroups(state.models)) {
      const label = document.createElement('div');
      label.className = 'check-group-label';
      label.textContent = provider;
      wrap.appendChild(label);
      for (const m of models) {
        const row = document.createElement('label');
        row.className = 'check-row';
        row.dataset.find = `${m.name} ${provider}`.toLowerCase();
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.value = m.id;
        box.checked = state.compareIds.includes(m.id);
        box.addEventListener('change', () => onCheckChange(box));
        const name = document.createElement('span');
        name.className = 'check-name';
        name.textContent = m.name + (m.isReasoning ? ' · reasoning' : '');
        const desc = state.modelDescs[m.id];
        const pill = document.createElement('span');
        pill.className = 'check-grade';
        pill.textContent = desc ? desc.gradeText : '?';
        setGradeAttrs(pill, desc);
        row.append(box, name, pill);
        wrap.appendChild(row);
      }
    }
    enforceCheckLimit();
    filterChecklist();
  }

  // The checklist's search: rows whose model or provider matches, and the
  // provider labels that still head one.
  function filterChecklist() {
    const q = $('compare-search').value.trim().toLowerCase();
    let label = null;
    let labelHasRow = false;
    let anyRow = false;
    const closeGroup = () => {
      if (label) label.classList.toggle('hidden', !labelHasRow);
    };
    for (const node of $('model-checklist').children) {
      if (node.classList.contains('check-group-label')) {
        closeGroup();
        label = node;
        labelHasRow = false;
      } else {
        const hit = !q || node.dataset.find.includes(q);
        node.classList.toggle('hidden', !hit);
        if (hit) labelHasRow = true;
        if (hit) anyRow = true;
      }
    }
    closeGroup();
    // Say so when nothing matches, as the web picker does.
    $('compare-no-match').classList.toggle('hidden', anyRow);
    $('model-checklist').classList.toggle('hidden', !anyRow);
  }

  function onCheckChange(box) {
    if (box.checked) {
      if (state.compareIds.length >= 4) {
        box.checked = false;
        return;
      }
      state.compareIds.push(box.value);
    } else {
      state.compareIds = state.compareIds.filter((id) => id !== box.value);
    }
    state.compareEdited = true;
    enforceCheckLimit();
    renderCompare();
    saveSession();
  }

  function enforceCheckLimit() {
    const full = state.compareIds.length >= 4;
    $('compare-count').textContent = `${state.compareIds.length} / 4`;
    document.querySelectorAll('#model-checklist .check-row').forEach((row) => {
      const box = row.querySelector('input');
      const disabled = full && !box.checked;
      box.disabled = disabled;
      row.classList.toggle('is-disabled', disabled);
    });
  }

  function onTokensInput() {
    state.inputTokens = Math.max(1, parseInt($('compare-in').value, 10) || 1);
    state.outputTokens = Math.max(1, parseInt($('compare-out').value, 10) || 1);
    renderCompare();
  }

  function renderCompare() {
    followCoachPair();
    if (document.activeElement !== $('compare-in')) {
      $('compare-in').value = state.inputTokens;
    }
    if (document.activeElement !== $('compare-out')) {
      $('compare-out').value = state.outputTokens;
    }
    // Which effort the rows are priced at, in the web's words: the wanted
    // level where a model offers it, else each model's default; the shared
    // level, with this model's own word where it differs (core
    // sharedEffortPhrase).
    const wanted = state.wantedEffort;
    const effortNote = wanted
      ? `${Core.sharedEffortPhrase(state.engine.getModel($('model-select').value), wanted)} where offered, else each model's default.`
      : "Each model at its default effort.";
    $('compare-context').textContent = state.analysis
      ? `Synced to Coach: ${state.analysis.tokens} in, ~${state.analysis.outputEstimate.estimated} out (${state.analysis.taskType}). ${effortNote}`
      : `Adjust token counts below, or draft a prompt in the Coach tab. ${effortNote}`;

    const banner = $('savings-banner');
    const tableWrap = $('compare-table-wrap');
    const empty = $('compare-empty');

    if (state.compareIds.length < 2) {
      banner.classList.add('hidden');
      tableWrap.classList.add('hidden');
      $('compare-note').classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    // Each model at the effort picking it would leave it on (core
    // compareOptionsFor), as the coach's model tip prices a switch.
    const comparison = state.engine.compareModels({
      modelIds: state.compareIds,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
      optionsFor: Core.compareOptionsFor(popupInputs({
        effort: state.wantedEffort || undefined,
        ...(state.analysis ? { taskMultiplier: state.analysis.energyMultiplier } : {})
      }))
    });

    const { best, worst } = comparison;
    const results = comparison.results;
    // One everyday unit per metric across the rows, each row led by how it
    // stands against the greenest (core forImpacts, versusGreenest).
    const rels = state.conv.forImpacts(results);
    const versus = Core.versusGreenest(results);
    const claim = best && worst && best !== worst ? Core.savingClaim(best, worst) : null;
    if (claim) {
      banner.classList.remove('hidden');
      if (claim.claim === 'percent') {
        const per100 = state.conv.inSharedUnit(results, 'energy', claim.energyWh * 100);
        banner.textContent = `Save ${Core.savingPercent(claim)} of the energy by switching from ${worst.model.name} to ${best.model.name}: ` +
          `${claim.atLeast ? 'at least ' : ''}${per100.primary} (${per100.secondary}) per 100 queries.`;
      } else {
        banner.textContent = `${best.model.name} probably uses less than ${worst.model.name}; estimated ranges overlap`;
      }
    } else {
      banner.classList.add('hidden');
    }

    const table = $('compare-table');
    table.querySelectorAll('tbody').forEach((tb) => tb.remove());
    const coachId = $('model-select').value;
    let anyEstimate = false;
    results.forEach((impact, i) => {
      const desc = Core.describeImpact(impact);
      if (desc.estimated) anyEstimate = true;
      const group = document.createElement('tbody');
      group.className = 'cmp-model' + (i === 0 && versus[0].kind === 'greenest' ? ' is-best' : '');

      const headRow = document.createElement('tr');
      headRow.className = 'cmp-head';
      const head = document.createElement('th');
      head.scope = 'rowgroup';
      head.colSpan = 3;
      const line = document.createElement('span');
      line.className = 'cmp-name-line';
      const name = document.createElement('span');
      name.className = 'cmp-name';
      name.textContent = impact.model.name;
      const pill = document.createElement('span');
      pill.className = 'grade-pill';
      pill.textContent = desc.gradeText;
      pill.title = desc.gradeLabel;
      setGradeAttrs(pill, desc);
      line.append(name, pill);
      if (impact.model.id === coachId) {
        const yours = document.createElement('span');
        yours.className = 'cmp-yours';
        yours.textContent = 'Your model';
        line.appendChild(yours);
      }
      const lead = document.createElement('span');
      lead.className = 'cmp-lead';
      lead.dataset.kind = versus[i].kind;
      lead.textContent = versus[i].text;
      head.append(line, lead);
      headRow.appendChild(head);

      const figures = document.createElement('tr');
      figures.className = 'cmp-figures';
      for (const metric of [rels[i].energy, rels[i].water, rels[i].carbon]) {
        const td = document.createElement('td');
        td.textContent = metric.primary;
        // No everyday unit fits the set: the figure is already technical.
        if (metric.secondary !== metric.primary) {
          const sec = document.createElement('span');
          sec.className = 'cell-secondary';
          sec.textContent = metric.secondary;
          td.appendChild(sec);
        }
        figures.appendChild(td);
      }
      group.append(headRow, figures);
      table.appendChild(group);
    });
    // The estimate caveat once, under the table, not on every row.
    $('compare-note').classList.toggle('hidden', !anyEstimate);
    tableWrap.classList.remove('hidden');
  }

  // --------------------------------------------------------------------------
  // Impact tab
  // --------------------------------------------------------------------------

  let lastImpactRecap = null;

  function loadDailyTotals() {
    return new Promise((resolve) => {
      chrome.storage.local.get([History.AGG_KEY, History.CAL_KEY, History.LEDGER_KEY], (data) => {
        const agg = data && data[History.AGG_KEY];
        const cal = data && data[History.CAL_KEY];
        const ledger = data && data[History.LEDGER_KEY];
        resolve({
          agg: agg && typeof agg === 'object' ? agg : {},
          cal: cal && typeof cal === 'object' ? cal : null,
          ledger: ledger && typeof ledger === 'object' ? ledger : null
        });
      });
    });
  }

  async function renderImpact() {
    const [{ agg, cal, ledger }, rows] = await Promise.all([
      loadDailyTotals(),
      History.allRows(History.chromeStore(chrome.storage.local))
    ]);
    const empty = $('impact-empty');
    const dash = $('impact-dashboard');

    const dates = Object.keys(agg).sort();
    if (!dates.some((d) => agg[d] && agg[d].queries)) {
      empty.classList.remove('hidden');
      dash.classList.add('hidden');
      return;
    }
    empty.classList.add('hidden');
    dash.classList.remove('hidden');

    const week = Days.lastDays(Date.now(), 7).map((d) => ({ ...d, date: History.dateOf(d.start) }));
    const today = week[6].date;
    const todayTotals = History.totalsBetween(agg, today, today);
    const weekTotals = History.totalsBetween(agg, week[0].date, today);
    const allTotals = History.totalsBetween(agg, dates[0], dates[dates.length - 1]);

    const periodSub = (totals) => {
      if (!totals.queries) return 'no queries';
      const r = totals.range;
      return r ? state.conv.energyRange(r.lowWh, r.highWh).secondary : state.conv.energy(totals.energyWh).secondary;
    };
    $('period-today').textContent = String(todayTotals.queries);
    $('period-today-sub').textContent = periodSub(todayTotals);
    $('period-week').textContent = String(weekTotals.queries);
    $('period-week-sub').textContent = periodSub(weekTotals);
    $('period-all').textContent = String(allTotals.queries);
    $('period-all-sub').textContent = periodSub(allTotals);

    const totalsForCards = weekTotals.queries ? weekTotals : allTotals;
    const periodLabel = weekTotals.queries ? 'this week' : 'all time';
    const t = state.conv.forTotals(totalsForCards, periodLabel);
    $('totals-sentence').textContent = t.sentence;
    $('stat-energy').textContent = t.energy.primary;
    $('stat-energy-sub').textContent = Core.technicalBeside(t.energy);
    $('stat-water').textContent = t.water.primary;
    $('stat-water-sub').textContent = Core.technicalBeside(t.water);
    $('stat-carbon').textContent = t.carbon.primary;
    $('stat-carbon-sub').textContent = Core.technicalBeside(t.carbon);

    const savings = renderSavingsAndGoal(ledger, weekTotals.energyWh);
    renderBrevityCard(rows);
    renderObserved(totalsForCards.observed || allTotals.observed || null);
    renderCalibration(cal);
    renderWeekChart(agg, week);
    renderStreak(agg, week[6].start, todayTotals);

    lastImpactRecap = {
      title: `My AI Footprint (${periodLabel})`,
      subtitle: t.sentence,
      queries: totalsForCards.queries,
      energyPrimary: t.energy.primary,
      energySecondary: t.energy.secondary,
      waterPrimary: t.water.primary,
      waterSecondary: t.water.secondary,
      carbonPrimary: t.carbon.primary,
      carbonSecondary: t.carbon.secondary,
      savingsLine: (savings && savings.headline) || ''
    };
  }

  function renderSavingsAndGoal(ledgerRaw, weekEnergyWh) {
    const summary = Core.summarizeSavingsLedger
      ? Core.summarizeSavingsLedger(ledgerRaw, { converters: state.conv, periodLabel: 'overall' })
      : null;
    const sCard = $('savings-card');
    if (summary && summary.totalWh > 0 && summary.headline) {
      sCard.classList.remove('hidden');
      $('savings-headline').textContent = summary.headline;
    } else {
      sCard.classList.add('hidden');
    }

    const goalStatus = Core.evaluateWeeklyGoal
      ? Core.evaluateWeeklyGoal(weekEnergyWh, state.settings.weeklyGoal || 'off')
      : null;
    const gHead = $('goal-headline');
    if (goalStatus && goalStatus.active && goalStatus.headline) {
      gHead.classList.remove('hidden');
      gHead.textContent = goalStatus.headline;
    } else {
      gHead.classList.add('hidden');
    }
    return summary;
  }

  function renderBrevityCard(rows) {
    const card = $('brevity-card');
    if (!Core.compareBrevityBeforeAfter) {
      card.classList.add('hidden');
      return;
    }
    const cmp = Core.compareBrevityBeforeAfter(rows, {
      brevitySetAt: state.settings.brevitySetAt || null,
      dismissed: !!state.settings.brevityDismissed
    });
    if (cmp.status === 'hidden' || !cmp.headline) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    $('brevity-headline').textContent = cmp.headline;
    $('brevity-actions').classList.toggle('hidden', !cmp.showSetupCard);
    const linksWrap = $('brevity-links');
    linksWrap.textContent = '';
    linksWrap.classList.toggle('hidden', !cmp.showSetupCard);
    if (cmp.showSetupCard && Array.isArray(Core.BREVITY_SITES)) {
      for (const site of Core.BREVITY_SITES) {
        const a = document.createElement('a');
        a.className = 'observed-chip';
        a.href = site.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = `${site.name} ↗`;
        linksWrap.appendChild(a);
      }
    }
  }

  function renderCalibration(calRaw) {
    const card = $('calibration-card');
    const acc = Core.calibrationAccuracy ? Core.calibrationAccuracy(calRaw) : null;
    if (!acc || !acc.headline) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    $('calibration-headline').textContent = acc.headline;
    $('reset-calibration-btn').classList.toggle('hidden', !acc.totalSamples);
  }

  function renderObserved(obs) {
    const card = $('observed-card');
    if (!obs || !obs.queries) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const ratio = Core.formatRatio(obs.outTokensObs, obs.outTokensEst);
    $('observed-headline').textContent = ratio
      ? `${Core.formatCount(obs.queries)} ${obs.queries === 1 ? 'answer' : 'answers'} measured · ${ratio} estimated tokens`
      : `${Core.formatCount(obs.queries)} ${obs.queries === 1 ? 'answer' : 'answers'} measured`;
    $('observed-detail').textContent =
      `Output: ${Core.formatCount(obs.outTokensObs)} observed vs ${Core.formatCount(obs.outTokensEst)} est. · ` +
      `Energy: ${Core.formatWh(obs.energyWhObs)} vs ${Core.formatWh(obs.energyWhEst)} est.`;

    const breakdown = $('observed-breakdown');
    breakdown.textContent = '';
    const hosts = Object.entries(obs.byHost || {}).sort((a, b) => b[1].queries - a[1].queries).slice(0, 4);
    for (const [host, h] of hosts) {
      const chip = document.createElement('span');
      chip.className = 'observed-chip';
      const r = Core.formatRatio(h.outTokensObs, h.outTokensEst);
      chip.textContent = `${host.replace(/^www\./, '')}: ${h.queries}${r ? ` (${r})` : ''}`;
      breakdown.appendChild(chip);
    }
  }

  function renderWeekChart(agg, week) {
    const chart = $('week-chart');
    chart.textContent = '';
    const today = week[week.length - 1].date;
    const days = week.map(({ start, date }) => {
      const totals = agg[date];
      return {
        dayStart: start,
        today: date === today,
        energyWh: (totals && totals.energyWh) || 0,
        queries: (totals && totals.queries) || 0
      };
    });
    const maxWh = Math.max(...days.map((d) => d.energyWh), 0.001);
    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (const day of days) {
      const col = document.createElement('div');
      col.className = 'chart-col';
      const bar = document.createElement('div');
      bar.className = 'chart-bar';
      const pct = Math.round((day.energyWh / maxWh) * 100);
      bar.style.height = `${Math.max(4, pct)}%`;
      if (!day.queries) bar.classList.add('is-empty');
      if (day.today) bar.classList.add('is-today');
      bar.title = day.queries
        ? `${day.queries} queries · ${Core.formatWh(day.energyWh)}`
        : 'No queries';
      const label = document.createElement('span');
      label.className = 'chart-day';
      label.textContent = dayNames[new Date(day.dayStart).getDay()];
      col.append(bar, label);
      chart.appendChild(col);
    }
  }

  function renderStreak(agg, today0, todayTotals) {
    let streak = 0;
    let dayStart = todayTotals.queries ? today0 : Days.startOfDay(today0 - 1);
    for (let i = 0; i < 3650; i++) {
      const totals = agg[History.dateOf(dayStart)];
      if (!totals || !totals.queries) break;
      if (state.engine.gradeFor(totals.energyWh / totals.queries).grade !== 'A') break;
      streak += 1;
      dayStart = Days.startOfDay(dayStart - 1);
    }
    $('streak-value').textContent = `${streak}-day streak`;
  }

  function askWorker(type) {
    return chrome.runtime.sendMessage({ type }).then((res) => {
      if (!res || !res.ok) throw new Error((res && res.error) || 'no answer');
      return res.result;
    });
  }

  function onResetClick() {
    if (!confirm('Delete all recorded query history? This cannot be undone.')) return;
    askWorker('eco:clear').then(renderImpact, () => {});
  }

  async function onRescoreClick() {
    const status = $('rescore-status');
    status.textContent = 'Re-scoring…';
    try {
      const { rescored, kept } = await askWorker('eco:rescore');
      status.textContent = `Re-scored ${rescored} ${rescored === 1 ? 'query' : 'queries'} with today's catalog.` +
        (kept ? ` ${kept} older ${kept === 1 ? 'one keeps its' : 'ones keep their'} saved figures.` : '');
      renderImpact();
    } catch (_err) {
      status.textContent = 'Could not re-score: try again after reopening the popup.';
    }
  }

  function csvCell(value) {
    const s = value === undefined || value === null ? '' : String(value);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function historyToCsv(history) {
    const header = ['timestamp_ms', 'datetime_iso', 'host', 'model_id', 'energy_wh', 'water_ml', 'carbon_g', 'grade',
      'low_wh', 'high_wh', 'version', 'model_source', 'effort', 'task_type', 'input_tokens', 'output_tokens_est',
      'region', 'conversation', 'output_tokens_obs', 'energy_wh_est', 'think_seconds'];
    const rows = history.map((e) => [
      e.ts,
      Number.isFinite(e.ts) ? new Date(e.ts).toISOString() : '',
      e.host,
      e.modelId,
      Number(e.energyWh) || 0,
      Number(e.waterMl) || 0,
      Number(e.carbonG) || 0,
      e.grade,
      e.lowWh,
      e.highWh,
      e.v,
      e.modelSource,
      e.effort,
      e.taskType,
      e.inTokens,
      e.outTokensEst,
      e.region,
      e.convKey,
      e.outTokensObs,
      e.energyWhEst,
      e.flags && e.flags.thinkSeconds
    ].map(csvCell).join(','));
    return header.join(',') + '\n' + rows.join('\n') + '\n';
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportHistory(format) {
    const history = await History.allRows(History.chromeStore(chrome.storage.local));
    if (!history.length) return;
    const date = new Date().toISOString().slice(0, 10);
    if (format === 'csv') {
      downloadBlob(new Blob([historyToCsv(history)], { type: 'text/csv' }), `ecoprompt-history-${date}.csv`);
    } else if (format === 'team') {
      const { ledger } = await loadDailyTotals();
      const summary = Core.summarizeSavingsLedger ? Core.summarizeSavingsLedger(ledger) : null;
      const teamFile = Core.buildTeamFile(history, {
        exportedDate: date,
        savingsWh: summary ? summary.totalWh : 0
      });
      downloadBlob(new Blob([JSON.stringify(teamFile, null, 2)], { type: 'application/json' }), `ecoprompt-team-${date}.json`);
    } else {
      const payload = {
        exported_at: new Date().toISOString(),
        source: 'EcoPrompt Coach extension',
        totals: state.engine.aggregate(history),
        queries: history
      };
      downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), `ecoprompt-history-${date}.json`);
    }
  }

  function saveRecapPng() {
    if (!lastImpactRecap || !Core.drawRecapCard) return;
    const canvas = document.createElement('canvas');
    Core.drawRecapCard(canvas, lastImpactRecap);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const date = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `ecoprompt-recap-${date}.png`);
    }, 'image/png');
  }

  // --------------------------------------------------------------------------
  // Site attach status & pause switch
  // --------------------------------------------------------------------------

  function showAttachStatus(tab, host) {
    const Sites = globalThis.EcoPromptSites;
    if (!Sites.forHost(host) && !Core.hostDefault(host).known) return;
    const render = (status) => {
      const line = Sites.statusText(status, host);
      const box = $('attach-status');
      box.dataset.state = line.state;
      $('attach-status-text').textContent = line.text;
      $('attach-status-detail').textContent = line.detail;
      box.hidden = line.state === 'paused';
    };
    if (!tab || tab.id === undefined || !chrome.tabs.sendMessage) {
      render(null);
      return;
    }
    try {
      chrome.tabs.sendMessage(tab.id, { type: 'eco:status' }, (status) => {
        void (chrome.runtime && chrome.runtime.lastError);
        render(status || null);
      });
    } catch (_err) {
      render(null);
    }
  }

  function initSiteSwitch() {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      let host = null;
      try {
        const url = new URL((tabs && tabs[0] && tabs[0].url) || '');
        if (url.protocol === 'https:' || url.protocol === 'http:') host = url.hostname.toLowerCase();
      } catch (_err) {
        /* unreadable tab */
      }
      if (host) showAttachStatus(tabs[0], host);
      if (!host || !Core.hostDefault(host).known) return;
      const box = $('site-switch');
      $('site-switch-host').textContent = host.replace(/^www\./, '');
      $('site-switch-row').hidden = false;
      box.checked = !SettingsHelper.isSitePaused(state.settings, host);
      box.addEventListener('change', () => {
        const paused = (state.settings.pausedSites || []).filter((s) => s !== host && !host.endsWith(`.${s}`));
        if (!box.checked) paused.push(host);
        state.settings = { ...state.settings, pausedSites: paused };
        chrome.storage.sync.get('eco_settings', (data) => {
          chrome.storage.sync.set({ eco_settings: { ...((data && data.eco_settings) || {}), pausedSites: paused } });
        });
      });
    });
  }

  // --------------------------------------------------------------------------
  // Init
  // --------------------------------------------------------------------------

  async function init() {
    const [saved, session] = await Promise.all([loadSettings(), loadSession()]);

    const bundled = Core.createBundledEngine();
    state.engine = bundled.engine;
    const settings = SettingsHelper.resolve(saved, state.engine);
    state.settings = settings;
    applyTheme(settings.theme);
    SettingsHelper.showNotice($('model-notice'));
    state.conv = bundled.converters;
    state.models = state.engine.listModels();

    // A choice made in this browser session wins, '' (the model's default)
    // included; otherwise the saved setting. A level the model doesn't
    // offer reads as '', the model's default (syncEffortOptions).
    const modelSelect = $('model-select');
    const wanted = state.engine.migrateModelId(session.modelId || settings.defaultModel).modelId;
    const startModel = state.models.some((m) => m.id === wanted) ? wanted : state.models[0].id;
    state.wantedEffort = typeof session.effort === 'string' ? session.effort : (settings.reasoningEffort || '');
    syncEffortOptions(startModel);
    refreshQuickGrades();

    populateModelSelect();
    populateChecklist();

    modelSelect.value = startModel;
    if (session.prompt) {
      state.prompt = session.prompt;
      $('prompt-input').value = session.prompt;
    }
    const kept = Array.isArray(session.compareIds)
      ? [...new Set(session.compareIds.map((id) => state.engine.currentSuccessor(id)).filter(Boolean))]
      : [];
    if (kept.length && session.compareEdited) {
      state.compareIds = kept.slice(0, 4);
      state.compareEdited = true;
      populateChecklist();
    } else {
      state.compareIds = defaultComparePair();
      populateChecklist();
    }

    // Header actions
    $('theme-toggle-btn').addEventListener('click', toggleTheme);
    $('header-settings-btn').addEventListener('click', () => chrome.runtime.openOptionsPage());

    // Tabs + Arrow key support
    const tabList = Array.from(document.querySelectorAll('.tab'));
    tabList.forEach((tab, idx) => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
      tab.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const next = tabList[(idx + (e.key === 'ArrowRight' ? 1 : -1) + tabList.length) % tabList.length];
          next.focus();
          switchTab(next.dataset.tab);
        }
      });
    });

    $('prompt-input').addEventListener('input', onPromptInput);
    $('clear-prompt-btn').addEventListener('click', () => {
      state.prompt = '';
      state.undoState = null;
      $('prompt-input').value = '';
      renderCoach();
      saveSession();
      $('prompt-input').focus();
    });
    $('popup-undo-btn').addEventListener('click', () => {
      if (!state.undoState) return;
      const prev = state.undoState.prevText;
      state.undoState = null;
      state.prompt = prev;
      $('prompt-input').value = prev;
      renderCoach();
      saveSession();
    });

    $('model-select').addEventListener('change', onModelChange);
    $('popup-ask-fold').addEventListener('click', () => {
      const fold = $('popup-ask-fold');
      const open = fold.getAttribute('aria-expanded') !== 'true';
      fold.setAttribute('aria-expanded', String(open));
      $('coach-metrics').classList.toggle('hidden', !open);
    });
    $('effort-select').addEventListener('change', () => {
      setWantedEffort($('effort-select').value);
      onModelChange();
    });
    $('trim-btn').addEventListener('click', onTrimClick);
    $('popup-instant-copy').addEventListener('click', async () => {
      const btn = $('popup-instant-copy');
      const ans = btn.dataset.answer || '';
      if (!ans) return;
      try {
        await navigator.clipboard.writeText(ans);
        btn.textContent = 'Copied!';
      } catch (_e) {
        btn.textContent = ans;
      }
      setTimeout(() => { btn.textContent = 'Copy answer'; }, 1500);
    });

    $('compare-search').addEventListener('input', filterChecklist);
    $('compare-in').addEventListener('input', onTokensInput);
    $('compare-out').addEventListener('input', onTokensInput);
    $('compare-reset-btn').addEventListener('click', () => {
      state.compareEdited = false;
      state.compareIds = defaultComparePair();
      populateChecklist();
      renderCompare();
      saveSession();
    });

    $('reset-btn').addEventListener('click', onResetClick);
    $('rescore-btn').addEventListener('click', onRescoreClick);
    $('reset-calibration-btn').addEventListener('click', () => {
      askWorker('eco:resetCalibration').then(renderImpact, () => {});
    });

    const goalSelect = $('goal-select');
    goalSelect.textContent = '';
    for (const g of Object.values(Core.WEEKLY_GOALS || {})) {
      const opt = document.createElement('option');
      opt.value = g.id;
      opt.textContent = g.label;
      goalSelect.appendChild(opt);
    }
    goalSelect.value = settings.weeklyGoal || 'off';
    goalSelect.addEventListener('change', () => {
      const weeklyGoal = goalSelect.value || 'off';
      state.settings = { ...state.settings, weeklyGoal };
      chrome.storage.sync.get('eco_settings', (data) => {
        chrome.storage.sync.set({ eco_settings: { ...((data && data.eco_settings) || {}), weeklyGoal } }, renderImpact);
      });
    });

    $('brevity-copy-btn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(Core.BREVITY_INSTRUCTION_LINE || '');
      } catch (_e) {
        /* clipboard unavailable */
      }
      const brevitySetAt = Date.now();
      state.settings = { ...state.settings, brevitySetAt };
      chrome.storage.sync.get('eco_settings', (data) => {
        chrome.storage.sync.set({ eco_settings: { ...((data && data.eco_settings) || {}), brevitySetAt } }, renderImpact);
      });
    });
    $('brevity-dismiss-btn').addEventListener('click', () => {
      state.settings = { ...state.settings, brevityDismissed: true };
      chrome.storage.sync.get('eco_settings', (data) => {
        chrome.storage.sync.set({ eco_settings: { ...((data && data.eco_settings) || {}), brevityDismissed: true } }, renderImpact);
      });
    });

    initSiteSwitch();
    $('save-recap-png-btn').addEventListener('click', saveRecapPng);
    $('export-team-btn').addEventListener('click', () => exportHistory('team'));
    $('export-csv-btn').addEventListener('click', () => exportHistory('csv'));
    $('export-json-btn').addEventListener('click', () => exportHistory('json'));
    $('settings-link').addEventListener('click', (e) => {
      e.preventDefault();
      chrome.runtime.openOptionsPage();
    });

    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'sync' && changes.eco_settings && changes.eco_settings.newValue) {
          state.settings = SettingsHelper.resolve(changes.eco_settings.newValue, state.engine);
          applyTheme(state.settings.theme);
        }
      });
    }

    onModelChange();
    renderCoach();
  }

  init().catch((err) => {
    console.error('EcoPrompt Coach popup failed to initialize:', err);
  });
})();
