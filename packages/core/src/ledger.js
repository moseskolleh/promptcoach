// EcoPrompt Coach Core — Set-Once Brevity & Measured Savings Ledger
// (PLAN.md Steps 26 & 28)
//
// Counts energy/water/carbon savings STRICTLY from measured user actions:
//   • 'apply'         — one-click coach action applied in composer (minus Undo)
//   • 'budget_dial'   — opt-in Budget Dial cap applied on send
//   • 'instant'       — 0 Wh local instant answer used instead of an LLM call
//   • 'brevity_setup' — measured post-setup drop from Set-Once Brevity
//
// Never credits assumed behavior. Every logged counterfactual reconciles
// identically with `totalWh`.
'use strict';

(function (root) {
  const ALLOWED_ACTION_KINDS = Object.freeze(['apply', 'budget_dial', 'instant', 'brevity_setup']);
  const LEDGER_MAX_EVENTS = 500;

  const BREVITY_INSTRUCTION_LINE =
    'Be concise and direct by default; skip filler and preamble unless asked for detail.';

  const BREVITY_SITES = Object.freeze([
    Object.freeze({
      id: 'chatgpt',
      name: 'ChatGPT Custom Instructions',
      url: 'https://chatgpt.com/#settings/Personalization'
    }),
    Object.freeze({
      id: 'claude',
      name: 'Claude Profile Preferences',
      url: 'https://claude.ai/settings/profile'
    }),
    Object.freeze({
      id: 'gemini',
      name: 'Gemini Saved Info',
      url: 'https://gemini.google.com/saved-info'
    })
  ]);

  const WEEKLY_GOALS = Object.freeze({
    off: Object.freeze({ id: 'off', label: 'No weekly goal', limitWh: null }),
    '5_phones': Object.freeze({ id: '5_phones', label: '≤ 5 phone charges / week (75 Wh)', limitWh: 75 }),
    '1_kettle': Object.freeze({ id: '1_kettle', label: '≤ 1 kettle boil / week (110 Wh)', limitWh: 110 }),
    '10_phones': Object.freeze({ id: '10_phones', label: '≤ 10 phone charges / week (150 Wh)', limitWh: 150 }),
    '2_kettles': Object.freeze({ id: '2_kettles', label: '≤ 2 kettle boils / week (220 Wh)', limitWh: 220 })
  });

  function isPosFinite(x) {
    return typeof x === 'number' && Number.isFinite(x) && x > 0;
  }

  function isNonNegFinite(x) {
    return typeof x === 'number' && Number.isFinite(x) && x >= 0;
  }

  function median(nums) {
    if (!nums.length) return 0;
    const sorted = nums.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /**
   * Step 26: Set-Once Brevity card state & before/after receipt verification.
   * Compares median observed output over `windowSize` (10) answers before
   * `brevitySetAt` vs. `windowSize` answers after.
   */
  function compareBrevityBeforeAfter(rows, { brevitySetAt = null, dismissed = false, windowSize = 10 } = {}) {
    const observed = (Array.isArray(rows) ? rows : [])
      .filter((r) => r && Number.isFinite(r.ts) && isPosFinite(r.outTokensObs))
      .slice()
      .sort((a, b) => a.ts - b.ts);

    if (!brevitySetAt) {
      if (dismissed || observed.length < windowSize) {
        return {
          status: 'hidden',
          observedCount: observed.length,
          showSetupCard: false,
          pctShorter: null,
          headline: null
        };
      }
      return {
        status: 'offer',
        observedCount: observed.length,
        showSetupCard: true,
        pctShorter: null,
        headline: 'Add one line to your chat profile to shorten every future reply automatically.'
      };
    }

    const before = observed.filter((r) => r.ts < brevitySetAt).slice(-windowSize);
    const after = observed.filter((r) => r.ts >= brevitySetAt).slice(0, windowSize);
    if (before.length < windowSize || after.length < windowSize) {
      return {
        status: 'measuring',
        observedCount: observed.length,
        beforeCount: before.length,
        afterCount: after.length,
        showSetupCard: false,
        pctShorter: null,
        headline: `Measuring your brevity rule (${after.length}/${windowSize} post-setup answers observed).`
      };
    }

    const medianBefore = median(before.map((r) => r.outTokensObs));
    const medianAfter = median(after.map((r) => r.outTokensObs));
    const pctShorter = medianBefore > 0
      ? Math.round((1 - medianAfter / medianBefore) * 100)
      : 0;

    return {
      status: 'verified',
      observedCount: observed.length,
      medianBefore: Math.round(medianBefore),
      medianAfter: Math.round(medianAfter),
      pctShorter,
      showSetupCard: false,
      headline: pctShorter > 0
        ? `Your answers got ${pctShorter}% shorter since you set this (${Math.round(medianBefore)} → ${Math.round(medianAfter)} median tokens).`
        : `Post-setup median reply length: ${Math.round(medianAfter)} tokens (was ${Math.round(medianBefore)}).`
    };
  }

  function createSavingsLedger() {
    return {
      v: 1,
      archivedWh: 0,
      archivedByKind: { apply: 0, budget_dial: 0, instant: 0, brevity_setup: 0 },
      events: []
    };
  }

  function sanitizeSavingsLedger(raw) {
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return createSavingsLedger();
    const archivedByKind = { apply: 0, budget_dial: 0, instant: 0, brevity_setup: 0 };
    if (raw.archivedByKind && typeof raw.archivedByKind === 'object') {
      for (const k of ALLOWED_ACTION_KINDS) {
        if (isNonNegFinite(raw.archivedByKind[k])) archivedByKind[k] = raw.archivedByKind[k];
      }
    }
    const archivedWh = Object.values(archivedByKind).reduce((a, b) => a + b, 0);
    const events = Array.isArray(raw.events)
      ? raw.events
          .filter((e) => e && typeof e === 'object' && ALLOWED_ACTION_KINDS.includes(e.kind) && isPosFinite(e.savedWh) && Number.isFinite(e.ts))
          .map((e) => ({
            id: typeof e.id === 'string' && /^[\w-]{1,48}$/.test(e.id) ? e.id : `sv_${Math.round(e.ts)}`,
            ts: Math.round(e.ts),
            kind: e.kind,
            savedWh: e.savedWh
          }))
      : [];
    return { v: 1, archivedWh, archivedByKind, events };
  }

  /**
   * Record one measured counterfactual saving. When `enabled === false`, returns
   * the ledger unchanged so turning recording/actions off stops ledger growth.
   */
  function recordActionSaving(ledger, { id, ts = Date.now(), kind, savedWh, enabled = true } = {}) {
    const clean = sanitizeSavingsLedger(ledger);
    if (!enabled || !ALLOWED_ACTION_KINDS.includes(kind) || !isPosFinite(savedWh)) {
      return clean;
    }
    const entryId = typeof id === 'string' && /^[\w-]{1,48}$/.test(id)
      ? id
      : `sv_${Math.round(ts)}_${clean.events.length + 1}`;
    const allEvents = [...clean.events, { id: entryId, ts: Math.round(ts), kind, savedWh }];
    const archivedByKind = { ...clean.archivedByKind };
    while (allEvents.length > LEDGER_MAX_EVENTS) {
      const oldest = allEvents.shift();
      archivedByKind[oldest.kind] += oldest.savedWh;
    }
    const archivedWh = Object.values(archivedByKind).reduce((a, b) => a + b, 0);
    return {
      v: 1,
      archivedWh,
      archivedByKind,
      events: allEvents
    };
  }

  /** Remove a specific logged action saving (e.g. when the user clicks Undo). */
  function undoActionSaving(ledger, id) {
    const clean = sanitizeSavingsLedger(ledger);
    if (!id) return clean;
    return {
      ...clean,
      events: clean.events.filter((e) => e.id !== id)
    };
  }

  function summarizeSavingsLedger(ledger, { fromMs = null, converters = null, periodLabel = 'all time' } = {}) {
    const clean = sanitizeSavingsLedger(ledger);
    const byKind = {
      apply: fromMs === null ? clean.archivedByKind.apply : 0,
      budget_dial: fromMs === null ? clean.archivedByKind.budget_dial : 0,
      instant: fromMs === null ? clean.archivedByKind.instant : 0,
      brevity_setup: fromMs === null ? clean.archivedByKind.brevity_setup : 0
    };
    let count = 0;
    for (const e of clean.events) {
      if (fromMs !== null && e.ts < fromMs) continue;
      byKind[e.kind] += e.savedWh;
      count += 1;
    }
    const totalWh = Object.values(byKind).reduce((a, b) => a + b, 0);
    const rel = converters && typeof converters.energy === 'function' && totalWh > 0
      ? converters.energy(totalWh)
      : null;
    const headline = totalWh > 0
      ? (rel ? `You've avoided ${rel.primary} (${rel.secondary}) ${periodLabel}.` : `You've avoided ${totalWh.toFixed(2)} Wh ${periodLabel}.`)
      : null;
    return {
      totalWh,
      actionsCount: count,
      byKind,
      headline
    };
  }

  function evaluateWeeklyGoal(weekEnergyWh, goalKey = 'off') {
    const goal = WEEKLY_GOALS[goalKey] || WEEKLY_GOALS.off;
    if (!goal.limitWh) {
      return { active: false, goalKey: 'off', label: goal.label, limitWh: null, usedWh: weekEnergyWh || 0, pct: 0, withinGoal: true, headline: null };
    }
    const usedWh = Math.max(0, Number(weekEnergyWh) || 0);
    const pct = Math.round((usedWh / goal.limitWh) * 100);
    const withinGoal = usedWh <= goal.limitWh;
    return {
      active: true,
      goalKey: goal.id,
      label: goal.label,
      limitWh: goal.limitWh,
      usedWh,
      pct,
      withinGoal,
      headline: withinGoal
        ? `${pct}% of your weekly budget used (${goal.label})`
        : `${pct}% of your weekly budget (${goal.label} exceeded)`
    };
  }

  const LedgerModule = {
    ALLOWED_ACTION_KINDS,
    BREVITY_INSTRUCTION_LINE,
    BREVITY_SITES,
    WEEKLY_GOALS,
    compareBrevityBeforeAfter,
    createSavingsLedger,
    sanitizeSavingsLedger,
    recordActionSaving,
    undoActionSaving,
    summarizeSavingsLedger,
    evaluateWeeklyGoal
  };

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, LedgerModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = LedgerModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
