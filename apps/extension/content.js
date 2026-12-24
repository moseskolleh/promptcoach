// EcoPrompt Coach — content script
// Runs on supported AI chat sites. Shows a small floating eco-pill near the
// prompt input with a live grade + relatable energy line, an expandable
// detail card, and records each sent query into chrome.storage.local.
//
// Safety: every node is built with createElement/textContent — user data is
// never passed to innerHTML. All classes are namespaced with .epc-.

'use strict';

(() => {
  if (window.__epcContentLoaded) return;
  window.__epcContentLoaded = true;

  const Core = window.EcoPromptCore;
  if (!Core || !Core.ImpactEngine) return;

  const DEFAULT_SETTINGS = globalThis.EcoPromptDefaults;
  const History = globalThis.EcoPromptHistory;
  const Watch = globalThis.EcoPromptWatch;
  const Sites = globalThis.EcoPromptSites;
  // Where this site keeps its composer, send button, turns and picker
  // (sites/*.json, PLAN.md Step 15); null on a site without one.
  const adapter = Sites.forHost(location.hostname);

  /** False on a site the user paused EcoPrompt on: no pill, nothing recorded. */
  function siteOn() {
    return !globalThis.EcoPromptSettings.isSitePaused(settings, location.hostname);
  }

  let engine = null;
  let conv = null;
  let settings = { ...DEFAULT_SETTINGS };
  // Null when the site's current models are not in the catalog yet: then no
  // estimate is shown, rather than another lab's model.
  let modelId = DEFAULT_SETTINGS.defaultModel;
  // 'picker' | 'mode' | 'host' | 'routed' | 'newer' | 'missing' | 'meta' | 'settings' | 'default'
  let modelSource = 'default';
  let detectedEffort = null; // an effort or mode read off the page
  let lastInputs = null; // what the current draft is priced from
  let detectedMultiAgent = false; // several agents at once (Grok Heavy)
  let detectedFloorOnly = false; // Step 31: newer generation past catalog -> lower-bound floor
  let newerLabel = null;
  let catalogIds = []; // every catalog id, for detection's fail-closed check
  let calibrationState = Core.createCalibrationState ? Core.createCalibrationState() : { v: 1, buckets: {} };
  let lastCalibrationLabel = null;

  let inputEl = null; // the chat prompt input we're attached to
  let inputVia = null; // 'adapter' | 'generic': how it was found
  let turnsMissing = 0; // sends dropped because the adapter found no user turns
  let pill = null;
  let pillGrade = null;
  let pillText = null;
  let pillEst = null; // "est." marker on a model nobody has measured
  let card = null;
  let cardOpen = false;
  let lastAnalysis = null;
  let lastImpact = null;
  let lastInstant = null; // Step 25: 0 Wh local answer when query needs no LLM
  let lastTurnEstimate = null; // Step 20: multi-turn cached/uncached context estimate
  let attachmentCount = 0; // staged file / image / PDF chips in composer region
  let conversationState = { turns: 0, contextTokens: 0 };
  let lastRecordTs = 0;
  let lastSent = null; // { inputs, impact, ts } of the last confirmed send, for Regenerate
  let lastReceipt = null; // Step 19 receipt from the latest observed reply
  let receiptActive = false; // pill currently displays the receipt
  let receiptTimer = null;
  let undoState = null; // { text, message } from the last Step 23 Apply
  let applyingPrompt = false;
  let pickerEl = null; // the element the picker's label was read from

  // --------------------------------------------------------------------------
  // Setup: data + settings
  // --------------------------------------------------------------------------

  /** The saved settings as stored; EcoPromptSettings.resolve applies them. */
  function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.sync.get('eco_settings', (data) => {
        resolve((data && data.eco_settings) || {});
      });
    });
  }

  function loadCalibration() {
    return new Promise((resolve) => {
      chrome.storage.local.get(History.CAL_KEY, (data) => {
        const raw = data && data[History.CAL_KEY];
        resolve(Core.sanitizeCalibrationState ? Core.sanitizeCalibrationState(raw) : { v: 1, buckets: {} });
      });
    });
  }

  /** Read prior turns + context tokens for this thread's salted convKey. */
  function refreshConversation() {
    if (!chrome.runtime || !chrome.runtime.sendMessage || !siteOn()) return;
    try {
      chrome.runtime.sendMessage({ type: 'eco:conversation' }).then((res) => {
        if (!res || !res.ok || !res.result) return;
        conversationState = {
          turns: Number(res.result.turns) || 0,
          contextTokens: Number(res.result.contextTokens) || 0
        };
        if (inputEl) analyzeDraft();
      }, () => {});
    } catch (err) {
      /* extension reloaded */
    }
  }

  // --------------------------------------------------------------------------
  // Which model is this page using?
  //
  // Priority: the model and effort the page's switcher shows (read from its
  // label — ChatGPT's "Extra High" is many times its "Instant"), then the
  // host's default model, shown as assumed, then a demo page's
  // <meta name="ecoprompt-model"> hint, then the user's settings. A label
  // from a generation newer than the catalog shows a lower-bound floor from
  // the newest catalog sibling in that line (PLAN.md Step 31).
  // --------------------------------------------------------------------------

  // Tried in order: elements that *say* they are the model picker first,
  // generic dropdowns and toggles only if those yield nothing — so an
  // unrelated menu button can't mislabel the model.
  const PICKER_SELECTOR_GROUPS = [
    [
      '[data-testid*="model" i]',
      '[aria-label*="model" i]',
      '[id*="model-switch" i]',
      '[class*="model-switch" i]',
      '[class*="model-select" i]',
      '[class*="mode-switch" i]'
    ].join(', '),
    [
      'button[aria-haspopup="menu"]',
      'button[aria-haspopup="listbox"]',
      '[role="combobox"]',
      'button[aria-pressed="true"]',
      '[role="switch"][aria-checked="true"]',
      'button[aria-selected="true"]'
    ].join(', ')
  ];
  // The site adapter's picker and effort toggle are tried before either.
  const PICKER_GROUPS = [
    adapter ? [adapter.picker, adapter.effortToggle].filter(Boolean).join(', ') : '',
    ...PICKER_SELECTOR_GROUPS
  ].filter(Boolean);

  function collectModelLabels(selectors) {
    const labels = [];
    let nodes;
    try {
      nodes = document.querySelectorAll(selectors);
    } catch (err) {
      return labels;
    }
    for (const el of nodes) {
      if (labels.length >= 60) break;
      if (el === pill || el === card || (card && card.contains(el))) continue;
      const active =
        el.getAttribute('aria-pressed') === 'true' ||
        el.getAttribute('aria-checked') === 'true' ||
        el.getAttribute('aria-selected') === 'true' ||
        /(?:^|\s)(?:active|selected|checked|is-active|is-selected)(?:\s|$)/.test(String(el.className || ''));
      const aria = el.getAttribute('aria-label');
      if (aria) labels.push({ text: aria, active, el });
      // Only a short label is read: a large matched subtree is never
      // serialized just to be thrown away (PLAN.md Step 14).
      const text = Watch.boundedText(el, 80);
      if (text && text.trim()) labels.push({ text, active, el });
    }
    return labels;
  }

  /** The element a detected label came from, for watching the picker. */
  function labelElement(labels, matchedText) {
    const hit = labels.find((l) => l.text.replace(/\s+/g, ' ').trim() === matchedText);
    return hit ? hit.el : null;
  }

  function pageModelFamily() {
    // Real chat hosts are recognized by hostname; demo pages declare the
    // provider they mimic via <meta name="ecoprompt-family" content="openai">.
    const known = Core.familyForHost(location.hostname);
    if (known) return known;
    const meta = document.querySelector('meta[name="ecoprompt-family"]');
    return meta && meta.content ? meta.content.trim() : null;
  }

  /** The model and effort the page's picker shows, or null. */
  function pickerDetection() {
    const family = pageModelFamily();
    pickerEl = null;
    if (!family) return null;
    for (const selectors of PICKER_GROUPS) {
      const labels = collectModelLabels(selectors);
      const hit = Core.detectModelFromLabels(location.hostname, labels, { family, modelIds: catalogIds });
      // A newer generation stops here: the looser group below could read an
      // unrelated label as an older model (PLAN.md Step 10).
      if (hit && (hit.unknownGeneration || hit.effort || (hit.modelId && engine.getModel(hit.modelId)))) {
        pickerEl = labelElement(labels, hit.matchedText);
        return hit;
      }
    }
    return null;
  }

  /** Re-resolve the model and effort; returns true when either changed. */
  function resolveModel() {
    const hit = pickerDetection();
    const site = Core.hostDefault(location.hostname);
    let candidate = hit && hit.modelId && engine.getModel(hit.modelId) ? hit.modelId : null;
    let source = candidate ? (hit.source === 'mode' ? 'mode' : 'picker') : null;
    let floorOnly = false;
    let nextNewerLabel = null;

    if (hit && hit.unknownGeneration) {
      const floorCandidate = hit.floorModelId && engine.getModel(hit.floorModelId) ? hit.floorModelId : site.modelId;
      if (floorCandidate && engine.getModel(floorCandidate)) {
        candidate = floorCandidate;
        source = 'newer';
        floorOnly = true;
        nextNewerLabel = hit.matchedText || null;
      }
    }

    if (!candidate && site.known) {
      // A supported site: its documented default, shown as an assumption.
      // Its models may not be in the catalog yet (DeepSeek V4): then nothing.
      candidate = site.modelId;
      source = candidate ? (site.routed ? 'routed' : 'host') : 'missing';
    }
    if (!candidate && source !== 'missing') {
      candidate = metaModelHint();
      source = 'meta';
      if (!candidate) {
        candidate = settings.defaultModel;
        source = 'settings';
      }
      if (!candidate || !engine.getModel(candidate)) {
        candidate = DEFAULT_SETTINGS.defaultModel;
        source = 'default';
      }
    }
    const effort = hit ? hit.effort : null;
    const multiAgent = hit ? hit.multiAgent : false;
    const changed = candidate !== modelId || source !== modelSource ||
      effort !== detectedEffort || multiAgent !== detectedMultiAgent ||
      floorOnly !== detectedFloorOnly || nextNewerLabel !== newerLabel;
    modelId = candidate;
    modelSource = source;
    detectedEffort = effort;
    detectedMultiAgent = multiAgent;
    detectedFloorOnly = floorOnly;
    newerLabel = nextNewerLabel;
    return changed;
  }

  // How the card says where the model came from (PLAN.md Step 6).
  const SOURCE_NOTES = {
    picker: ' (detected on page)',
    mode: ' (mode detected on page)',
    host: ' (assumed: site default)',
    routed: ' (router: model not visible, showing site default)',
    newer: ' (newer model on page, not in catalog yet: showing lower-bound floor)'
  };

  // How the card names an effort read off the page.
  const EFFORT_NOTES = {
    none: 'no thinking',
    low: 'low effort',
    standard: 'standard effort',
    high: 'high effort',
    xhigh: 'extra-high effort',
    max: 'max effort'
  };

  function metaModelHint() {
    const meta = document.querySelector('meta[name="ecoprompt-model"]');
    const hint = meta && meta.content && meta.content.trim();
    return hint && engine.getModel(hint) ? hint : null;
  }

  /**
   * The saved effort setting as a model takes it (core effortFor): the
   * level where the model offers it, else its own default, as the popup
   * prices it. An effort read off the page is used as read instead.
   */
  function settingEffort(modelId) {
    const model = engine && modelId ? engine.getModel(modelId) : null;
    return (model && Core.effortFor(model, settings.reasoningEffort)) || undefined;
  }

  /**
   * An effort read off the page as the model takes it (core effortFor), as
   * the saved setting is: the level where the model offers it, else its own
   * default. So the pill never prices a level the web and the popup don't
   * offer for that model (meta.ai's Instant on Muse Spark 1.3, which the
   * catalog estimates with thinking always on).
   */
  function pageEffort(modelId) {
    const model = engine && modelId ? engine.getModel(modelId) : null;
    return (model && Core.effortFor(model, detectedEffort)) || undefined;
  }

  /** The effort a query is priced at: the page's (pageEffort), else the saved setting's. */
  function pricedEffort(modelId) {
    return detectedEffort ? pageEffort(modelId) : settingEffort(modelId);
  }

  /** Thinking as the page shows it: on for a thinking level it priced, off for none; else unknown. */
  function pageThinkingOn(modelId) {
    const level = detectedEffort ? pageEffort(modelId) : undefined;
    return level ? level !== 'none' : undefined;
  }

  /**
   * How the card names an effort read off the page. A level the model
   * isn't estimated at says what is priced instead: "Instant read on
   * page, priced with thinking (errs high)".
   */
  function pageEffortNote(modelId) {
    if (!detectedEffort) return '';
    const model = engine && modelId ? engine.getModel(modelId) : null;
    const offered = model && Core.effortOptions(model).some((o) => o.level === detectedEffort);
    const agents = detectedMultiAgent ? ', several agents' : '';
    if (offered || !model || !model.isReasoning) return ` · ${EFFORT_NOTES[detectedEffort] || detectedEffort}${agents}`;
    const vocab = model.effortVocab && Core.EFFORT_VOCABULARIES[model.effortVocab];
    const word = vocab && Object.keys(vocab.labels).find((w) => vocab.labels[w] === detectedEffort);
    const read = word ? `${word.charAt(0).toUpperCase()}${word.slice(1)} read on page` : `${EFFORT_NOTES[detectedEffort] || detectedEffort} read on page`;
    if (detectedEffort === 'none') return ` · ${read}, priced with thinking (errs high)${agents}`;
    const def = Core.effortOptions(model).find((o) => o.isDefault);
    return ` · ${read}, priced at its default${def ? ` (${Core.effortPhrase(def.label, def.level)})` : ''}${agents}`;
  }

  /**
   * What a send is priced from: the history row keeps these, never the
   * text, so it can be re-scored later (PLAN.md Step 11).
   */
  function sendInputs(analysis, attachments = 0) {
    const attachTokens = Math.max(0, attachments) * Sites.ATTACHMENT_TOKENS_FLOOR;
    const outEst = Core.applyOutputCalibration
      ? Core.applyOutputCalibration(analysis.outputEstimate, calibrationState, {
          host: location.hostname,
          family: pageModelFamily(),
          taskType: analysis.taskTypeRaw,
          explicitBudget: !!analysis.outputBudget
        })
      : analysis.outputEstimate;
    lastCalibrationLabel = outEst && outEst.calibrated ? outEst.calibrated.label : null;
    const flags = {
      multiAgent: detectedMultiAgent,
      // A thinking mode read off the page means thinking is on; none read
      // leaves it unknown (the model's default state).
      thinkingOn: pageThinkingOn(modelId)
    };
    if (detectedFloorOnly) flags.floorOnly = true;
    if (outEst && outEst.uncalibrated) flags.outTokensRawEst = outEst.uncalibrated;
    return {
      host: location.hostname,
      modelId,
      modelSource,
      // An effort read off the page beats the saved setting; neither means
      // the model's own default.
      effort: pricedEffort(modelId),
      taskType: analysis.taskTypeRaw,
      inTokens: analysis.tokens + attachTokens,
      outTokensEst: outEst.estimated,
      flags,
      region: settings.regionKey,
      embodied: settings.includeEmbodied !== false
    };
  }

  // --------------------------------------------------------------------------
  // Prompt input detection
  // --------------------------------------------------------------------------

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 80 || rect.height < 16) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  const GENERIC_SEND = [
    'button[type="submit"]',
    'button[aria-label*="send" i]',
    'button[aria-label*="submit" i]',
    'button[data-testid*="send" i]',
    '[role="button"][aria-label*="send" i]'
  ].join(', ');

  function findSendButton(root) {
    return (adapter && Sites.queryAll(root, adapter.sendButton)[0]) || root.querySelector(GENERIC_SEND);
  }

  // Every editable element: textareas and contenteditable, "plaintext-only"
  // included (PLAN.md Step 15).
  const EDITABLE = 'textarea, [contenteditable]:not([contenteditable="false"])';

  /** The composer the site's adapter names, when it is on the page and visible. */
  function adapterComposer() {
    return adapter ? bestComposer(Sites.queryAll(document, adapter.composer).filter(isVisible)) : null;
  }

  /**
   * The composer to attach to and how it was found: the adapter's first,
   * else the generic guess, which a site redesign can't break.
   */
  function findPromptInput() {
    const own = adapterComposer();
    if (own) return { el: own, via: 'adapter' };
    const guess = bestComposer(Array.from(document.querySelectorAll(EDITABLE)).filter(isVisible));
    return { el: guess, via: guess ? 'generic' : null };
  }

  function bestComposer(candidates) {
    if (!candidates.length) return null;

    // Prefer the editable nearest (by ancestor distance) to a send button.
    let best = null;
    let bestScore = -Infinity;
    for (const el of candidates) {
      let score = 0;
      let node = el;
      for (let depth = 0; depth < 8 && node; depth++, node = node.parentElement) {
        if (findSendButton(node)) {
          score += 100 - depth * 10;
          break;
        }
      }
      const rect = el.getBoundingClientRect();
      score += Math.min(40, rect.width / 20); // wider inputs more likely the composer
      if (rect.top > window.innerHeight * 0.4) score += 20; // composers sit low
      if (el === document.activeElement) score += 30;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    // Fallback: the focused editable, else the largest candidate.
    if (!best) {
      best = candidates.find((el) => el === document.activeElement) || candidates[0];
    }
    return best;
  }

  function getDraftText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA') return el.value || '';
    return el.innerText || el.textContent || '';
  }

  // --------------------------------------------------------------------------
  // Floating pill + detail card (all textContent, .epc- namespaced)
  // --------------------------------------------------------------------------

  let savingSeq = 0;

  function sendSaving(saving) {
    if (settings.recordHistory === false || !siteOn()) return;
    try {
      chrome.runtime.sendMessage({ type: 'eco:saving', saving }).catch(() => {});
    } catch (err) {
      /* service worker unavailable */
    }
  }

  function sendUndoSaving(id) {
    if (!id) return;
    try {
      chrome.runtime.sendMessage({ type: 'eco:undoSaving', id }).catch(() => {});
    } catch (err) {
      /* service worker unavailable */
    }
  }

  function detectHostTheme() {
    const root = document.documentElement;
    const body = document.body;
    const nodes = [root, body].filter(Boolean);
    for (const node of nodes) {
      const attr = (node.getAttribute('data-theme') || node.getAttribute('data-color-scheme') || '').toLowerCase();
      if (attr === 'light' || attr === 'dark') return attr;
      if (node.classList) {
        if (node.classList.contains('dark') || node.classList.contains('dark-mode') ||
          node.classList.contains('skin-chatgpt') || node.classList.contains('skin-grok')) return 'dark';
        if (node.classList.contains('light') || node.classList.contains('light-mode') ||
          node.classList.contains('skin-claude') || node.classList.contains('skin-gemini') ||
          node.classList.contains('skin-meta')) return 'light';
      }
    }
    for (const node of [body, root].filter(Boolean)) {
      const bg = getComputedStyle(node).backgroundColor;
      const m = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)$/.exec(bg || '');
      if (m && (m[4] === undefined || Number(m[4]) > 0.1)) {
        const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        return lum < 128 ? 'dark' : 'light';
      }
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }

  let localThemeOverride = null;

  function syncWidgetTheme() {
    if (!pill || !card) return;
    const pref = localThemeOverride || (settings && settings.theme) || 'system';
    const mode = pref === 'dark' || pref === 'light' ? pref : detectHostTheme();
    pill.setAttribute('data-epc-theme', mode);
    card.setAttribute('data-epc-theme', mode);
  }

  function makeCardActions() {
    const actions = document.createElement('div');
    actions.className = 'epc-card-actions';

    const themeBtn = document.createElement('button');
    themeBtn.type = 'button';
    themeBtn.className = 'epc-card-icon-btn epc-card-theme';
    const isLight = card && card.getAttribute('data-epc-theme') === 'light';
    themeBtn.textContent = isLight ? '☾' : '☀';
    themeBtn.title = isLight ? 'Switch widget to dark mode' : 'Switch widget to light mode';
    themeBtn.setAttribute('aria-label', themeBtn.title);
    themeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cur = card.getAttribute('data-epc-theme') === 'light' ? 'light' : 'dark';
      localThemeOverride = cur === 'dark' ? 'light' : 'dark';
      syncWidgetTheme();
      if (cardOpen) renderCard();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'epc-card-icon-btn epc-card-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close EcoPrompt details';
    closeBtn.setAttribute('aria-label', 'Close EcoPrompt details');
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      cardOpen = false;
      card.hidden = true;
      pill.setAttribute('aria-expanded', 'false');
    });

    actions.append(themeBtn, closeBtn);
    return actions;
  }

  /**
   * The pill's accessible name: what it shows (the grade, the figure,
   * "est."), then whose it is, "…streaming est., EcoPrompt Coach". It is
   * set as a label because a name taken from the content joins the pill's
   * parts (flex items) with spaces, which put one before the comma. It
   * starts with the shown text, so a voice command can name the button by
   * what a sighted user reads. With nothing to show yet, the name is plain:
   * "EcoPrompt Coach, no estimate yet", not a bare dash and the brand twice.
   */
  function syncPillName() {
    if (!pill) return;
    const idle = pillGrade.classList.contains('is-idle');
    if (idle && pillText.textContent === 'EcoPrompt') {
      pill.setAttribute('aria-label', 'EcoPrompt Coach, no estimate yet');
      return;
    }
    // The dash that stands for "no grade" isn't read.
    const grade = idle && pillGrade.textContent === '–' ? '' : pillGrade.textContent;
    const shown = [grade, pillText.textContent, pillEst.hidden ? '' : pillEst.textContent].filter(Boolean).join(' ');
    pill.setAttribute('aria-label', `${shown}, EcoPrompt Coach`);
  }

  function buildUi() {
    pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'epc-pill';
    // Named by syncPillName: what it shows, then whose it is.
    pill.setAttribute('aria-expanded', 'false');
    pillGrade = document.createElement('span');
    pillGrade.className = 'epc-pill-grade is-idle';
    pillGrade.textContent = 'A';
    pillText = document.createElement('span');
    pillText.className = 'epc-pill-text';
    pillText.setAttribute('aria-live', 'polite');
    pillText.setAttribute('aria-atomic', 'true');
    pillText.textContent = 'EcoPrompt';
    pillEst = document.createElement('span');
    pillEst.className = 'epc-pill-est';
    pillEst.textContent = 'est.';
    pillEst.hidden = true;
    const chev = document.createElement('span');
    chev.className = 'epc-pill-chevron';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '▾';
    // Spaces between the parts, as the name has them (a flex container
    // doesn't render them), so a check that reads the text as one string
    // finds the label's words in it.
    pill.append(pillGrade, ' ', pillText, ' ', pillEst, chev);
    syncPillName();
    pill.addEventListener('click', toggleCard);

    card = document.createElement('div');
    card.className = 'epc-card';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'EcoPrompt Coach details');
    card.hidden = true;

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && cardOpen) {
        cardOpen = false;
        card.hidden = true;
        pill.setAttribute('aria-expanded', 'false');
        pill.focus();
      }
    });

    document.documentElement.appendChild(pill);
    document.documentElement.appendChild(card);
    syncWidgetTheme();
  }

  function metricRow(label, primary, secondary) {
    const row = document.createElement('div');
    row.className = 'epc-metric';
    row.setAttribute('data-metric', String(label || '').toLowerCase());
    const lab = document.createElement('span');
    lab.className = 'epc-metric-label';
    lab.textContent = label;
    const text = document.createElement('span');
    text.className = 'epc-metric-text';
    text.textContent = primary;
    row.append(lab, text);
    // A technical figure that is already the primary isn't said twice.
    if (secondary && secondary !== primary) {
      const sub = document.createElement('span');
      sub.className = 'epc-metric-sub';
      sub.textContent = secondary;
      row.appendChild(sub);
    }
    return row;
  }

  function renderReceiptBlock(receipt) {
    const box = document.createElement('div');
    box.className = 'epc-receipt';
    const head = document.createElement('p');
    head.className = 'epc-receipt-head';
    head.textContent = receipt.headline;
    box.appendChild(head);
    if (receipt.comparison) {
      const cmp = document.createElement('p');
      cmp.className = 'epc-receipt-sub';
      cmp.textContent = receipt.comparison;
      box.appendChild(cmp);
    }
    if (receipt.capHint) {
      const cap = document.createElement('p');
      cap.className = 'epc-receipt-cap';
      cap.textContent = receipt.capHint;
      box.appendChild(cap);
    }
    return box;
  }

  function applyCoachText(newText, toastPrefix, savingKind = 'apply') {
    if (!inputEl) return;
    const before = lastImpact;
    applyingPrompt = true;
    const res = Sites.writeComposer(inputEl, newText, adapter ? adapter.insertStrategy : 'insertText');
    applyingPrompt = false;
    if (!res.ok) return;
    scheduleAnalyze.cancel();
    analyzeDraft();
    let savingId = null;
    const savedWh = savingKind === 'instant'
      ? (before && before.energy ? before.energy.wh : 0)
      : (before && lastImpact ? before.energy.wh - lastImpact.energy.wh : 0);
    if (savedWh > 0) {
      savingId = `sv_${Date.now()}_${++savingSeq}`;
      sendSaving({ id: savingId, ts: Date.now(), kind: savingKind, savedWh });
    }
    undoState = {
      text: res.previous,
      savingId,
      message: toastPrefix + Core.changeNote(before, lastImpact)
    };
    if (cardOpen) {
      renderCard();
      positionUi();
    }
  }

  function undoCoachText() {
    if (!undoState || !inputEl) return;
    const prev = undoState.text;
    const savingId = undoState.savingId;
    undoState = null;
    if (savingId) sendUndoSaving(savingId);
    applyingPrompt = true;
    Sites.writeComposer(inputEl, prev, adapter ? adapter.insertStrategy : 'insertText');
    applyingPrompt = false;
    scheduleAnalyze.cancel();
    analyzeDraft();
    if (cardOpen) {
      renderCard();
      positionUi();
    }
  }

  function renderInstantBlock(instant) {
    const box = document.createElement('div');
    box.className = 'epc-instant';
    const head = document.createElement('p');
    head.className = 'epc-instant-head';
    head.textContent = `⚡ Instant local answer · 0 Wh: ${instant.answer}`;
    const sub = document.createElement('p');
    sub.className = 'epc-instant-sub';
    sub.textContent = instant.detail;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'epc-tip-btn';
    btn.textContent = '📋 Copy answer & clear prompt';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(instant.answer).catch(() => {});
      }
      applyCoachText('', `⚡ Copied "${instant.answer}" — saved 100%`, 'instant');
    });
    box.append(head, sub, btn);
    return box;
  }

  function renderTurnBlock(turnDesc) {
    const box = document.createElement('div');
    box.className = 'epc-turn';
    const head = document.createElement('p');
    head.className = 'epc-turn-head';
    head.textContent = turnDesc.headline;
    const sub = document.createElement('p');
    sub.className = 'epc-turn-sub';
    sub.textContent = turnDesc.detail;
    box.append(head, sub);
    if (conversationState.turns >= 2) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'epc-tip-btn';
      btn.textContent = '🌱 Summarize & start fresh';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        applyCoachText(Core.CARRY_OVER_SUMMARY_PROMPT, '🌱 Carry-over summary inserted');
      });
      box.appendChild(btn);
    }
    return box;
  }

  function renderWhyDrawer(impact) {
    const why = Core.explainImpact(impact, engine);
    if (!why) return null;
    const details = document.createElement('details');
    details.className = 'epc-why';
    const summary = document.createElement('summary');
    summary.textContent = 'Why this number?';
    details.appendChild(summary);
    for (const line of [why.modelLine, why.methodLine, why.thinkingLine, why.infraLine, why.clampLine, why.distributionLine, why.measuredLine]) {
      if (!line) continue;
      const p = document.createElement('p');
      p.className = 'epc-why-line';
      p.textContent = line;
      details.appendChild(p);
    }
    if (why.sources && why.sources.length) {
      const ul = document.createElement('ul');
      ul.className = 'epc-why-sources';
      for (const s of why.sources) {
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
        ul.appendChild(li);
      }
      details.appendChild(ul);
    }
    details.addEventListener('toggle', () => positionOnFrame());
    return details;
  }

  function setSiteBudgetDial(mode) {
    const host = location.hostname.toLowerCase().replace(/^www\./, '');
    const nextDials = { ...(settings.budgetDials || {}), [host]: mode };
    settings = { ...settings, budgetDials: nextDials };
    try {
      chrome.storage.sync.get('eco_settings', (data) => {
        chrome.storage.sync.set({
          eco_settings: { ...((data && data.eco_settings) || {}), budgetDials: nextDials }
        });
      });
    } catch (err) {
      /* storage unavailable */
    }
    if (cardOpen) {
      renderCard();
      positionUi();
    }
  }

  function renderBudgetDialRow() {
    if (!Core.BUDGET_DIAL_MODES) return null;
    const active = globalThis.EcoPromptSettings.budgetDialFor(settings, location.hostname);
    const wrap = document.createElement('div');
    wrap.className = 'epc-dial';
    const label = document.createElement('span');
    label.className = 'epc-dial-label';
    label.textContent = 'Budget Dial';
    label.title = 'Automatically append a visible word cap on send when the prompt has none';
    const group = document.createElement('div');
    group.className = 'epc-dial-btns';
    for (const [id, meta] of Object.entries(Core.BUDGET_DIAL_MODES)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'epc-dial-btn' + (active === id ? ' is-active' : '');
      btn.dataset.dial = id;
      btn.textContent = id === 'off' ? 'Off' : `≤${meta.words}w`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setSiteBudgetDial(id);
      });
      group.appendChild(btn);
    }
    wrap.append(label, group);
    return wrap;
  }

  function renderCard() {
    syncWidgetTheme();
    card.textContent = '';
    if (!modelId && lastAnalysis) {
      const head = document.createElement('div');
      head.className = 'epc-card-head';
      const title = document.createElement('span');
      title.className = 'epc-card-title';
      title.textContent = 'EcoPrompt Coach';
      head.append(title, makeCardActions());
      card.appendChild(head);
      if (lastInstant) card.appendChild(renderInstantBlock(lastInstant));
      const p = document.createElement('p');
      p.className = 'epc-card-empty';
      p.textContent =
        "This site's current models aren't in EcoPrompt's catalog yet, so no estimate is shown rather than another model's.";
      card.appendChild(p);
      return;
    }
    if (!lastImpact || !lastAnalysis) {
      const head = document.createElement('div');
      head.className = 'epc-card-head';
      const title = document.createElement('span');
      title.className = 'epc-card-title';
      title.textContent = 'EcoPrompt Coach';
      head.append(title, makeCardActions());
      card.appendChild(head);
      if (attachmentCount > 0) {
        const att = document.createElement('p');
        att.className = 'epc-attach';
        att.textContent =
          `📎 ${attachmentCount} ${attachmentCount === 1 ? 'attachment' : 'attachments'} staged ` +
          `(+~${Core.formatCount(attachmentCount * Sites.ATTACHMENT_TOKENS_FLOOR)} prefill tokens floor).`;
        card.appendChild(att);
      }
      if (lastReceipt) {
        card.appendChild(renderReceiptBlock(lastReceipt));
      }
      const p = document.createElement('p');
      p.className = 'epc-card-empty';
      p.textContent = 'Start typing a prompt to see its footprint.';
      card.appendChild(p);
      const dialEmpty = renderBudgetDialRow();
      if (dialEmpty) card.appendChild(dialEmpty);
      return;
    }

    const head = document.createElement('div');
    head.className = 'epc-card-head';
    const desc = Core.describeImpact(lastImpact);
    const grade = document.createElement('span');
    grade.className = 'epc-card-grade';
    if (lastInstant) {
      // Answered on this device: the grade is 0 Wh's; the model's estimate
      // folds under "If you asked … instead" below.
      const zero = engine.gradeFor(0).grade;
      grade.textContent = zero;
      grade.dataset.grade = zero;
      grade.dataset.gradeHigh = zero;
      grade.title = `Eco-grade ${zero}: 0 Wh, answered on this device`;
    } else {
      grade.textContent = desc.gradeText;
      grade.dataset.grade = desc.gradeLow || '';
      grade.dataset.gradeHigh = desc.gradeHigh || desc.gradeLow || '';
      if (desc.gradeHigh && desc.gradeHigh !== desc.gradeLow) grade.dataset.span = 'true';
      grade.title = desc.gradeLabel;
    }
    const title = document.createElement('span');
    title.className = 'epc-card-title';
    const effortNote = pageEffortNote(modelId);
    const totalTokens = lastInputs ? lastInputs.inTokens : lastAnalysis.tokens;
    const srcNote = modelSource === 'newer'
      ? ` (${newerLabel || 'newer model'} isn't in catalog yet: showing at least ${lastImpact.model.name}'s low end)`
      : (SOURCE_NOTES[modelSource] || '');
    title.textContent =
      `${lastImpact.model.name}${srcNote}${effortNote} · ${Core.formatCount(totalTokens)} tokens`;
    head.append(grade, title, makeCardActions());
    card.appendChild(head);

    if (lastInstant) {
      card.appendChild(renderInstantBlock(lastInstant));
    }

    if (desc.estimated && !lastInstant) {
      const est = document.createElement('p');
      est.className = 'epc-card-est';
      est.textContent = desc.chipText;
      est.title = desc.noteReason;
      card.appendChild(est);
    }

    if (lastCalibrationLabel) {
      const cal = document.createElement('p');
      cal.className = 'epc-cal-note';
      cal.textContent = `🎯 Expected answer length ${lastCalibrationLabel}`;
      card.appendChild(cal);
    }

    if (attachmentCount > 0) {
      const att = document.createElement('p');
      att.className = 'epc-attach';
      att.textContent =
        `📎 ${attachmentCount} ${attachmentCount === 1 ? 'attachment' : 'attachments'} staged ` +
        `(+~${Core.formatCount(attachmentCount * Sites.ATTACHMENT_TOKENS_FLOOR)} prefill tokens floor; vision/PDF tiles vary by page count).`;
      card.appendChild(att);
    }

    if (undoState) {
      const bar = document.createElement('div');
      bar.className = 'epc-undo';
      const msg = document.createElement('span');
      msg.className = 'epc-undo-text';
      msg.textContent = undoState.message;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'epc-undo-btn';
      btn.textContent = 'Undo';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        undoCoachText();
      });
      bar.append(msg, btn);
      card.appendChild(bar);
    }

    const c = conv.forImpact(lastImpact);
    const metricsWrap = document.createElement('div');
    metricsWrap.className = 'epc-metrics';
    metricsWrap.append(
      metricRow('Energy', c.energy.primary, c.energy.secondary),
      metricRow('Water', c.water.primary, c.water.secondary),
      metricRow('Carbon', c.carbon.primary, c.carbon.secondary)
    );
    if (lastInstant) {
      // What sending it anyway would cost, folded: one line, as on the web.
      const ask = document.createElement('details');
      ask.className = 'epc-ask';
      const summary = document.createElement('summary');
      const figure = !desc.estimated
        ? desc.whText
        : desc.floor ? `at least ${Core.formatWh(desc.lowWh)}` : `${desc.likelyText} (${desc.rangeText})`;
      summary.textContent = `If you asked ${lastImpact.model.name} instead: ${figure}`;
      ask.append(summary, metricsWrap);
      card.appendChild(ask);
    } else {
      card.appendChild(metricsWrap);
    }

    if (lastTurnEstimate && conversationState.turns >= 1) {
      const turnDesc = Core.describeConversationTurn(lastTurnEstimate);
      if (turnDesc) card.appendChild(renderTurnBlock(turnDesc));
    }

    const tipCtx = {
      engine,
      modelId,
      inTokens: totalTokens,
      outTokens: lastInputs ? lastInputs.outTokensEst : lastAnalysis.outputEstimate.estimated,
      taskTypeRaw: lastAnalysis.taskTypeRaw,
      taskMultiplier: lastAnalysis.energyMultiplier,
      effort: pricedEffort(modelId),
      thinkingOn: pageThinkingOn(modelId),
      // After a switch on the site, the pill prices the new model at the
      // saved setting where it offers it (settingEffort), so a model tip
      // prices the switch that way too (core greenerModel), as the popup
      // carries its level. A mode read off the page is the site's own.
      carriedEffort: detectedEffort ? undefined : (settings.reasoningEffort || null),
      multiAgent: detectedMultiAgent,
      floorOnly: detectedFloorOnly,
      region: settings.regionKey,
      embodied: settings.includeEmbodied !== false,
      // Answered on this device, or a job for another app: no advice on
      // which model to ask or how hard it should think.
      noModel: Core.needsNoModel(lastAnalysis)
    };

    // The three largest savings, then any other one-click rewrite in a
    // compact row: the pill's job is fixes you can apply here, and a small
    // one (trimming courtesy phrases) shouldn't vanish behind advice like
    // lowering the effort, which only the site's own picker can change.
    const rows = Core.coachTips(lastAnalysis, tipCtx, getDraftText(inputEl));
    const top = rows.slice(0, 3);
    const extraFixes = rows.slice(3).filter((r) => r.action && r.action.kind === 'text');
    const shownRows = [...top, ...extraFixes];

    // The right-size banner only when no tip shown says the same thing (the
    // web coach's rule): an effort tip ends with the banner's own sentence.
    const rightSize = Core.rightSizeSuggestion ? Core.rightSizeSuggestion(tipCtx) : null;
    if (rightSize && !shownRows.some((r) => r.tip.kind === rightSize.kind)) {
      const rs = document.createElement('p');
      rs.className = 'epc-rightsize';
      rs.textContent = `⚖️ ${rightSize.headline}`;
      card.appendChild(rs);
    }

    const saved = lastAnalysis.politeWords.totalTokensSaved;
    if (saved > 0) {
      const trim = document.createElement('p');
      trim.className = 'epc-card-trim';
      trim.textContent =
        `Trimming courtesy phrases would save ~${saved} tokens ` +
        `(${lastAnalysis.politeWords.found.length} found).`;
      card.appendChild(trim);
    }

    // The three largest savings on this prompt (core coachTips), as the
    // popup and the web coach rank them, then the extra one-click fixes.
    for (const row of shownRows) {
      const tip = row.tip;
      const compact = !top.includes(row);
      const tipEl = document.createElement('div');
      tipEl.className = compact ? 'epc-tip epc-tip-compact' : 'epc-tip';
      tipEl.setAttribute('data-priority', row.priority);
      const t = document.createElement('span');
      t.className = 'epc-tip-title';
      t.textContent = tip.title;
      const d = document.createElement('span');
      d.className = 'epc-tip-desc';
      d.textContent = tip.description;
      if (compact) tipEl.append(t);
      else tipEl.append(t, d);
      const action = row.action;
      if (action && action.kind === 'text') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'epc-tip-btn';
        btn.textContent = action.label;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          applyCoachText(action.apply(getDraftText(inputEl)), action.toast);
        });
        tipEl.appendChild(btn);
      }
      card.appendChild(tipEl);
    }

    const dialRow = renderBudgetDialRow();
    if (dialRow) card.appendChild(dialRow);

    if (lastReceipt) {
      card.appendChild(renderReceiptBlock(lastReceipt));
    }

    const whyDrawer = renderWhyDrawer(lastImpact);
    if (whyDrawer) card.appendChild(whyDrawer);
  }

  function toggleCard() {
    cardOpen = !cardOpen;
    card.hidden = !cardOpen;
    pill.setAttribute('aria-expanded', String(cardOpen));
    if (cardOpen) {
      renderCard();
      positionUi();
    }
  }

  // One reposition per frame at most, and only when something moved or
  // resized: no layout is read on scroll (PLAN.md Step 14).
  let positionQueued = false;
  function positionOnFrame() {
    if (positionQueued) return;
    positionQueued = true;
    requestAnimationFrame(() => {
      positionQueued = false;
      positionUi();
    });
  }

  function positionUi() {
    if (!pill || !inputEl || !inputEl.isConnected) return;
    const rect = inputEl.getBoundingClientRect();
    const pillRect = pill.getBoundingClientRect();
    let left = rect.right - pillRect.width;
    let top = rect.bottom + 8;
    if (top + pillRect.height > window.innerHeight - 8) {
      top = rect.top - pillRect.height - 8; // flip above when input hugs the bottom
    }
    left = Math.max(8, Math.min(left, window.innerWidth - pillRect.width - 8));
    top = Math.max(8, top);
    pill.style.left = `${left}px`;
    pill.style.top = `${top}px`;

    if (!card.hidden) {
      const cardRect = card.getBoundingClientRect();
      let cardLeft = Math.max(8, Math.min(left + pillRect.width - cardRect.width,
        window.innerWidth - cardRect.width - 8));
      let cardTop = top - cardRect.height - 8;
      if (cardTop < 8) cardTop = top + pillRect.height + 8;
      card.style.left = `${cardLeft}px`;
      card.style.top = `${cardTop}px`;
    }
  }

  // --------------------------------------------------------------------------
  // Live analysis + Receipts (PLAN.md Steps 18–19)
  // --------------------------------------------------------------------------

  const RECEIPT_PILL_MS = 8000;

  function setGradeAttrs(el, desc) {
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

  /**
   * The pill for a prompt this device answers: the grade 0 Wh gets (A), as
   * the card's badge and the web's grade bar show it, with the answer.
   */
  function paintInstantPill(instant) {
    const zero = engine ? engine.gradeFor(0).grade : 'A';
    pillGrade.classList.remove('is-idle');
    pillGrade.textContent = zero;
    setGradeAttrs(pillGrade, { gradeLow: zero });
    pillGrade.title = `Eco-grade ${zero}: 0 Wh, answered on this device (no AI call needed)`;
    pillText.textContent = instant.pillLabel;
    pillEst.hidden = true;
    syncPillName();
  }

  function paintReceiptPill(receipt) {
    pill.classList.add('epc-pill-receipt');
    pillGrade.classList.remove('is-idle');
    pillGrade.textContent = receipt.gradeText;
    setGradeAttrs(pillGrade, receipt);
    pillGrade.title = receipt.gradeLabel;
    pillText.textContent = `Receipt · ${receipt.pillText}`;
    pillEst.hidden = !receipt.estimated;
    pillEst.title = receipt.headline;
    syncPillName();
  }

  function clearReceiptPill() {
    receiptActive = false;
    if (receiptTimer) {
      clearTimeout(receiptTimer);
      receiptTimer = null;
    }
    if (pill) pill.classList.remove('epc-pill-receipt');
  }

  function showReceipt(receipt) {
    lastReceipt = receipt;
    if (!pill) return;
    if (!getDraftText(inputEl).trim()) {
      clearReceiptPill();
      receiptActive = true;
      paintReceiptPill(receipt);
      positionUi();
      receiptTimer = setTimeout(() => {
        clearReceiptPill();
        if (!getDraftText(inputEl).trim()) analyzeDraft();
      }, RECEIPT_PILL_MS);
    }
    if (cardOpen) {
      renderCard();
      positionUi();
    }
  }

  // Re-priced in idle time once typing pauses, and at least every 1.2 s of
  // continuous typing (PLAN.md Step 14).
  const scheduleAnalyze = Watch.idleDebounce(() => analyzeDraft(), { delay: 300, maxWait: 1200 });

  function onComposerInput() {
    if (!applyingPrompt) undoState = null;
    if (receiptActive && getDraftText(inputEl).trim()) clearReceiptPill();
    scheduleAnalyze();
  }

  function analyzeDraft() {
    syncWidgetTheme();
    const scope = composerRegion || (inputEl && composerRegionOf(inputEl)) || document.body;
    attachmentCount = Sites.countAttachments(scope);
    const text = getDraftText(inputEl).trim();
    if (!text) {
      lastAnalysis = null;
      lastImpact = null;
      lastInstant = null;
      lastTurnEstimate = null;
      if (receiptActive && lastReceipt && attachmentCount === 0) {
        paintReceiptPill(lastReceipt);
      } else if (attachmentCount > 0) {
        pill.classList.remove('epc-pill-receipt');
        pillGrade.classList.add('is-idle');
        pillGrade.textContent = '📎';
        setGradeAttrs(pillGrade, null);
        pillGrade.title = 'Attachments add prefill tokens';
        pillText.textContent = `${attachmentCount} attached · ~${Core.formatCount(attachmentCount * Sites.ATTACHMENT_TOKENS_FLOOR)}+ tok`;
        pillEst.hidden = true;
      } else {
        pill.classList.remove('epc-pill-receipt');
        pillGrade.classList.add('is-idle');
        pillGrade.textContent = '–';
        setGradeAttrs(pillGrade, null);
        pillGrade.title = '';
        pillText.textContent = 'EcoPrompt';
        pillEst.hidden = true;
      }
      syncPillName();
      if (cardOpen) renderCard();
      positionUi();
      return;
    }
    if (receiptActive) clearReceiptPill();
    lastInstant = attachmentCount === 0 && Core.solveInstantQuery ? Core.solveInstantQuery(text) : null;
    lastAnalysis = Core.analyzePrompt(text);
    if (!modelId) {
      lastImpact = null;
      lastTurnEstimate = null;
      if (lastInstant) {
        paintInstantPill(lastInstant);
      } else {
        pillGrade.classList.add('is-idle');
        pillGrade.textContent = '–';
        setGradeAttrs(pillGrade, null);
        pillGrade.title = '';
        pillText.textContent = 'model not in catalog yet';
        pillEst.hidden = true;
      }
      syncPillName();
      if (cardOpen) renderCard();
      positionUi();
      return;
    }
    lastInputs = sendInputs(lastAnalysis, attachmentCount);
    const req = History.requestFor(lastInputs);
    lastImpact = engine.estimateImpact(req);
    if (!lastImpact) return;
    lastTurnEstimate = conversationState.turns >= 1 && engine.estimateTurn
      ? engine.estimateTurn({
        ...req,
        priorTurns: conversationState.turns,
        contextTokens: conversationState.contextTokens
      })
      : null;

    if (lastInstant) {
      paintInstantPill(lastInstant);
    } else {
      // An estimate shows its range, in everyday units, and says it is one.
      const desc = Core.describeImpact(lastImpact);
      const range = lastImpact.energy.range;
      pillGrade.classList.remove('is-idle');
      pillGrade.textContent = desc.gradeText;
      setGradeAttrs(pillGrade, desc);
      pillGrade.title = desc.gradeLabel;
      const baseText = range
        ? conv.energyRange(range.lowWh, range.highWh).primary
        : conv.energy(lastImpact.energy.wh).primary;
      const attachPrefix = attachmentCount > 0 ? `📎${attachmentCount} · ` : '';
      const turnDesc = lastTurnEstimate ? Core.describeConversationTurn(lastTurnEstimate) : null;
      const turnPrefix = turnDesc && turnDesc.needsFreshStart ? `Turn ${turnDesc.turnNumber} · ` : '';
      pillText.textContent = `${attachPrefix}${turnPrefix}${baseText}`;
      pillEst.hidden = !desc.estimated;
      pillEst.title = desc.chipText || '';
    }
    syncPillName();
    if (cardOpen) renderCard();
    positionUi();
  }

  // --------------------------------------------------------------------------
  // Send detection, response observation + history recording
  // --------------------------------------------------------------------------

  /** The composer is empty, or gone: a site may re-render it on send. */
  function draftEmpty() {
    return !inputEl || !inputEl.isConnected || !getDraftText(inputEl).trim();
  }

  /** The page's user turns, or null when this site's can't be counted. */
  function userTurns() {
    return adapter && adapter.userMessage ? Sites.queryAll(document, adapter.userMessage).length : null;
  }

  function assistantNodes() {
    if (adapter && adapter.assistantMessage) {
      const own = Sites.queryAll(document, adapter.assistantMessage);
      if (own.length) return own;
    }
    return Array.from(document.querySelectorAll('[data-message-author-role="assistant"], .demo-msg-assistant .demo-bubble, .demo-msg-assistant'));
  }

  function isReplyStreaming() {
    if (adapter && adapter.stopButton && Sites.queryAll(document, adapter.stopButton).some(isVisible)) {
      return true;
    }
    return !!document.querySelector('.demo-streaming');
  }

  function latestAssistantText() {
    const nodes = assistantNodes();
    if (!nodes.length) return '';
    const last = nodes[nodes.length - 1];
    const bubble = last.querySelector && last.querySelector('.demo-bubble');
    const target = bubble || last;
    return target.innerText || target.textContent || '';
  }

  function latestThinkSeconds() {
    const candidates = document.querySelectorAll('[data-demo-thought], [aria-label*="Thought for" i], [class*="thought" i]');
    for (let i = candidates.length - 1; i >= 0; i--) {
      const secs = Sites.parseThinkSeconds(candidates[i].getAttribute('aria-label') || candidates[i].textContent || '');
      if (secs) return secs;
    }
    return null;
  }

  const responseObserver = Sites.createResponseObserver({
    assistantCount: () => assistantNodes().length,
    latestText: latestAssistantText,
    isStreaming: isReplyStreaming,
    thinkSeconds: latestThinkSeconds,
    onComplete: ({ tokens, thinkSeconds, meta }) => {
      if (!meta || !meta.inputs) return;
      conversationState.contextTokens = Math.max(
        0,
        conversationState.contextTokens + tokens - (meta.estOutAdded || 0)
      );
      if (settings.recordHistory !== false && siteOn()) {
        try {
          chrome.runtime.sendMessage({
            type: 'eco:observe',
            observation: { ts: meta.ts, host: location.hostname, outTokensObs: tokens, thinkSeconds }
          }).catch(() => {});
        } catch (err) {
          /* extension reloaded */
        }
      }
      if (!meta.inputs.modelId) return;
      const obsInputs = { ...meta.inputs, outTokensObs: tokens };
      const observedImpact = engine.estimateImpact(History.requestFor(obsInputs));
      if (!observedImpact) return;
      const cappedImpact = tokens > 240
        ? engine.estimateImpact(History.requestFor({ ...meta.inputs, outTokensObs: 200 }))
        : null;
      showReceipt(Core.describeReceipt({
        observed: observedImpact,
        estimated: meta.impact,
        capped: cappedImpact,
        outTokensObs: tokens,
        outTokensEst: meta.inputs.outTokensEst,
        thinkSeconds
      }));
    }
  });

  // A send is recorded only once it happened: the composer cleared and a
  // new user turn appeared (PLAN.md Step 15). Enter in a slash menu, a send
  // the page blocked while a reply streams and "Send feedback" do neither.
  const sends = Sites.createSendConfirmer({
    draftEmpty,
    userTurns,
    trusted: !!(adapter && adapter.lastVerified),
    onConfirm: recordSend,
    onDrop: (reason, snapshot, turns) => {
      if (reason === 'no-new-turn' && turns === 0) turnsMissing++;
    }
  });

  /** Enter or a send button: apply opt-in Budget Dial visibly, price the draft, and record once confirmed. */
  function sendCandidate() {
    if (!siteOn()) return;
    let dialApplied = null;
    let preDialWh = null;
    if (inputEl && Core.applyBudgetDial && !isReplyStreaming()) {
      const dialMode = globalThis.EcoPromptSettings.budgetDialFor(settings, location.hostname);
      if (dialMode !== 'off') {
        scheduleAnalyze.cancel();
        analyzeDraft();
        preDialWh = lastImpact ? lastImpact.energy.wh : null;
        const dialed = Core.applyBudgetDial(getDraftText(inputEl), dialMode);
        if (dialed.applied) {
          applyingPrompt = true;
          Sites.writeComposer(inputEl, dialed.text, adapter ? adapter.insertStrategy : 'insertText');
          applyingPrompt = false;
          dialApplied = dialMode;
        }
      }
    }
    // Recompute synchronously so we record the final draft, not a stale one.
    scheduleAnalyze.cancel();
    analyzeDraft();
    if (!lastImpact || !lastInputs) return;
    const dialSavedWh = dialApplied && preDialWh !== null && preDialWh > lastImpact.energy.wh
      ? preDialWh - lastImpact.energy.wh
      : 0;
    const inputs = dialApplied
      ? { ...lastInputs, flags: { ...(lastInputs.flags || {}), budgetDial: dialApplied } }
      : lastInputs;
    sends.candidate({
      inputs,
      impact: lastImpact,
      ts: Date.now(),
      dialSavedWh,
      assistantBaseline: assistantNodes().length
    });
  }

  function recordSend({ inputs, impact, ts, dialSavedWh = 0, assistantBaseline, allowSameNode = false }) {
    if (ts - lastRecordTs < 1000) return; // Enter + click double-fire guard
    lastRecordTs = ts;
    undoState = null;
    lastSent = { inputs, impact, ts };
    const estOutAdded = inputs.outTokensEst || 0;
    conversationState.turns += 1;
    conversationState.contextTokens += (inputs.inTokens || 0) + estOutAdded;
    if (settings.recordHistory !== false && siteOn()) {
      // The service worker is the only writer (PLAN.md Step 11). The row holds
      // the send's inputs and figures, never its text.
      const entry = History.makeEntry({ ...inputs, ts }, impact);
      try {
        chrome.runtime.sendMessage({ type: 'eco:record', entry }).catch(() => {});
      } catch (err) {
        /* the extension was reloaded: this page's script can't reach it */
      }
      if (dialSavedWh > 0) {
        sendSaving({ id: `sv_dial_${ts}`, ts, kind: 'budget_dial', savedWh: dialSavedWh });
      }
    }
    const baseline = Number.isFinite(assistantBaseline) ? assistantBaseline : Math.max(0, assistantNodes().length - 1);
    responseObserver.watch(baseline, { inputs, impact, ts, estOutAdded }, { allowSameNode });
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      sendCandidate();
    }
  }

  function onDocumentClick(event) {
    const button = event.target && event.target.closest
      ? event.target.closest('button, [role="button"]')
      : null;
    if (!button) return;
    if (Sites.isSendButton(button, adapter) && getDraftText(inputEl).trim()) {
      sendCandidate();
      return;
    }
    // Regenerate / Try again creates a real second inference turn (PLAN.md Step 18).
    if (Sites.isRegenerateButton(button) && lastSent && siteOn() && !isReplyStreaming()) {
      const ts = Date.now();
      recordSend({
        inputs: { ...lastSent.inputs },
        impact: lastSent.impact,
        ts,
        assistantBaseline: assistantNodes().length,
        allowSameNode: true
      });
    }
  }

  /** What the popup shows: attached or not, how, and the adapter's age (PLAN.md Step 15). */
  function attachStatus() {
    return {
      host: location.hostname,
      adapter: adapter ? { site: adapter.site, lastVerified: adapter.lastVerified } : null,
      via: inputEl ? inputVia : null,
      paused: !siteOn(),
      turnsMissing
    };
  }

  // --------------------------------------------------------------------------
  // Attachment + SPA survival
  // --------------------------------------------------------------------------

  let stopMoveWatch = null;

  function attachTo(el, via) {
    if (inputEl === el) {
      inputVia = el ? via : null;
      return;
    }
    if (inputEl) {
      inputEl.removeEventListener('input', onComposerInput);
      // Removed with the flag it was added with, or it stays attached and a
      // detached composer keeps recording sends (PLAN.md Step 10).
      inputEl.removeEventListener('keydown', onKeyDown, true);
    }
    if (stopMoveWatch) stopMoveWatch();
    stopMoveWatch = null;
    inputEl = el;
    inputVia = el ? via : null;
    applyPillVisibility();
    observeRegions();
    if (!inputEl) return;
    inputEl.addEventListener('input', onComposerInput);
    inputEl.addEventListener('keydown', onKeyDown, true);
    stopMoveWatch = Watch.watchMove(inputEl, positionOnFrame);
    analyzeDraft();
    positionUi();
  }

  /** Find the composer if ours is gone or hidden, and re-read the picker. */
  function scan() {
    if (!inputEl || !inputEl.isConnected || !isVisible(inputEl)) {
      const found = findPromptInput();
      attachTo(found.el, found.via);
    } else if (adapter && inputVia !== 'adapter') {
      // On a generic guess: the adapter's composer may have rendered since.
      const own = adapterComposer();
      if (own) attachTo(own, 'adapter');
    }
    // The model switcher lives in the page chrome and re-renders on SPA
    // navigation; re-read it whenever the DOM settles.
    if (resolveModel() && inputEl) analyzeDraft();
    observeRegions();
    positionUi();
  }

  // In idle time, 500 ms after the page settles, and at least every 2 s
  // while it doesn't: a streaming reply can no longer put a scan off for
  // as long as it streams.
  const scheduleScan = Watch.idleDebounce(scan, { delay: 500, maxWait: 2000 });
  const scheduleResolve = Watch.idleDebounce(() => {
    if (resolveModel() && inputEl) analyzeDraft();
    observeRegions();
  }, { delay: 300, maxWait: 1500 });

  // --------------------------------------------------------------------------
  // What is observed (PLAN.md Step 14)
  //
  // While a composer is attached, only its region and the model picker's are
  // observed, so a reply streaming into the transcript costs nothing. The
  // whole body is observed only while no composer is attached (page load, a
  // view without one), and a heartbeat in idle time notices a composer that
  // left with its region, a hidden one, and SPA navigation.
  // --------------------------------------------------------------------------

  let pageObserver = null;
  let composerObserver = null;
  let pickerObserver = null;
  let composerRegion = null;
  let pickerRegion = null;

  /** el's nth ancestor, stopping below <body>: a region is never the page. */
  function ancestor(el, n) {
    let node = el;
    for (let i = 0; i < n; i++) {
      const up = node.parentElement;
      if (!up || up === document.body || up === document.documentElement) break;
      node = up;
    }
    return node;
  }

  /** The composer's surroundings: its form, else the nearest ancestor with the send button. */
  function composerRegionOf(el) {
    const form = el.closest('form');
    if (form && form !== document.body) return form;
    let node = el.parentElement;
    for (let depth = 0; depth < 8 && node && node !== document.body; depth++, node = node.parentElement) {
      if (findSendButton(node)) return node;
    }
    return ancestor(el, 3);
  }

  function pickerRegionOf(el) {
    const bar = el.closest('header, nav, form, [role="toolbar"], [role="menubar"], [role="banner"]');
    return bar && bar !== document.body ? bar : ancestor(el, 2);
  }

  // Typing changes the composer's own nodes; that is not a re-render.
  const outsideDraft = (records) => records.some((r) => !inputEl || !inputEl.contains(r.target));

  function observeRegions() {
    const nextComposer = inputEl ? composerRegionOf(inputEl) : null;
    if (nextComposer !== composerRegion) {
      if (composerObserver) composerObserver.disconnect();
      composerObserver = null;
      composerRegion = nextComposer;
      if (composerRegion) {
        composerObserver = new MutationObserver((records) => {
          if (outsideDraft(records)) {
            scheduleScan();
            scheduleAnalyze();
          }
        });
        composerObserver.observe(composerRegion, { childList: true, subtree: true });
      }
    }
    const nextPicker = pickerEl && pickerEl.isConnected ? pickerRegionOf(pickerEl) : null;
    if (nextPicker !== pickerRegion) {
      if (pickerObserver) pickerObserver.disconnect();
      pickerObserver = null;
      pickerRegion = nextPicker;
      if (pickerRegion) {
        pickerObserver = new MutationObserver((records) => { if (outsideDraft(records)) scheduleResolve(); });
        pickerObserver.observe(pickerRegion, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['aria-pressed', 'aria-checked', 'aria-selected', 'aria-label', 'class']
        });
      }
    }
    if (inputEl && pageObserver) {
      pageObserver.disconnect();
      pageObserver = null;
    } else if (!inputEl && !pageObserver && document.body) {
      pageObserver = new MutationObserver(scheduleScan);
      pageObserver.observe(document.body, { childList: true, subtree: true });
    }
  }

  const HEARTBEAT_MS = 2000;
  let lastHref = location.href;
  const whenIdle = (fn) =>
    (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 1000 }) : fn());

  function heartbeat() {
    whenIdle(() => {
      const navigated = location.href !== lastHref;
      lastHref = location.href;
      if (navigated) {
        conversationState = { turns: 0, contextTokens: 0 };
        lastReceipt = null;
        clearReceiptPill();
        refreshConversation();
      }
      if (navigated || !inputEl || !inputEl.isConnected || !isVisible(inputEl) || (pickerEl && !pickerEl.isConnected)) {
        scheduleScan();
      } else if (adapter && inputVia !== 'adapter') {
        // On a generic guess: the adapter's composer may have rendered since.
        const own = adapterComposer();
        if (own) attachTo(own, 'adapter');
      } else if (!pickerEl) {
        scheduleResolve(); // a picker that renders after the composer
      }
      setTimeout(heartbeat, HEARTBEAT_MS);
    });
  }

  function applyPillVisibility() {
    if (!pill) return;
    // No composer, no pill: a grade with nothing to grade misleads.
    const show = settings.showPill !== false && siteOn() && !!inputEl;
    pill.style.display = show ? '' : 'none';
    if (!show) {
      cardOpen = false;
      card.hidden = true;
    }
  }

  // --------------------------------------------------------------------------
  // Boot
  // --------------------------------------------------------------------------

  async function init() {
    // The bundle carries the data and its precomputed coefficients: no
    // fetch, no fitting at start-up (PLAN.md Step 13).
    ({ engine, converters: conv } = Core.createBundledEngine());
    const [saved, cal] = await Promise.all([loadSettings(), loadCalibration()]);
    settings = globalThis.EcoPromptSettings.resolve(saved, engine);
    calibrationState = cal;
    catalogIds = engine.listModels({ includeReference: true }).map((m) => m.id);
    resolveModel();
    refreshConversation();

    buildUi();
    applyPillVisibility();
    const found = findPromptInput();
    attachTo(found.el, found.via);

    // The popup asks whether EcoPrompt is attached on this page.
    if (chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
        if (!msg || msg.type !== 'eco:status') return false;
        sendResponse(attachStatus());
        return false;
      });
    }

    // Live settings + calibration updates.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.eco_settings) {
        settings = globalThis.EcoPromptSettings.resolve(changes.eco_settings.newValue, engine);
        localThemeOverride = null;
        syncWidgetTheme();
        resolveModel();
        applyPillVisibility();
        analyzeDraft();
      }
      if (area === 'local' && changes[History.CAL_KEY] && Core.sanitizeCalibrationState) {
        calibrationState = Core.sanitizeCalibrationState(changes[History.CAL_KEY].newValue);
        if (inputEl) analyzeDraft();
      }
    });

    // SPA navigation and re-rendered composers: the regions above, and the
    // heartbeat. The pill and card reposition when they resize, and when
    // the composer moves (watchMove, set in attachTo).
    observeRegions();
    setTimeout(heartbeat, HEARTBEAT_MS);
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(positionOnFrame);
      ro.observe(pill);
      ro.observe(card);
    }
    window.addEventListener('resize', positionOnFrame);
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('focusin', () => scheduleScan());
  }

  init().catch((err) => {
    console.error('EcoPrompt Coach content script failed to initialize:', err);
  });
})();
