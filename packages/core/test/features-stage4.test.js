// Tests for PLAN.md Steps 26, 28, 30, 44, and 46:
//   • Step 26: Set-once brevity card after 10 observed answers + before/after median verification
//   • Step 28: Measured-only savings ledger (exact reconciliation, Undo reversal, off-switch stop, weekly goals)
//   • Step 30: Deterministic 512-point Halton QMC distribution (<5% P50 error at benchmark points, <=2ms, 100% attribution)
//   • Step 44 & 46: Non-color grade dot differentiation + WCAG contrast math + drawRecapCard canvas rendering
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { performance } = require('node:perf_hooks');

const core = require('../src/index');

const { engine, converters } = core.createDefaultEngine();

// ---------------------------------------------------------------------------
// Step 26 — Set-once brevity
// ---------------------------------------------------------------------------

test('Step 26: Set-once brevity appears after 10 observed answers and computes before/after median reduction', () => {
  const mkRows = (counts, startTs) => counts.map((tok, i) => ({
    ts: startTs + i * 1000,
    outTokensObs: tok
  }));

  // Fewer than 10 observed answers -> hidden.
  const early = core.compareBrevityBeforeAfter(mkRows([300, 320, 290], 1000));
  assert.strictEqual(early.status, 'hidden');
  assert.strictEqual(early.showSetupCard, false);

  // 10 observed answers without setup -> offers card once (unless dismissed).
  const tenBefore = mkRows([400, 410, 390, 420, 380, 405, 395, 415, 385, 400], 10000);
  const offer = core.compareBrevityBeforeAfter(tenBefore);
  assert.strictEqual(offer.status, 'offer');
  assert.strictEqual(offer.showSetupCard, true);
  assert.strictEqual(core.compareBrevityBeforeAfter(tenBefore, { dismissed: true }).showSetupCard, false);

  // 10 answers after brevitySetAt at ~248 tokens (~38% shorter than 400 median).
  const brevitySetAt = 50000;
  const tenAfter = mkRows([250, 245, 252, 240, 255, 248, 246, 250, 244, 252], 60000);
  const verified = core.compareBrevityBeforeAfter([...tenBefore, ...tenAfter], { brevitySetAt });
  assert.strictEqual(verified.status, 'verified');
  assert.strictEqual(verified.pctShorter, 38);
  assert.match(verified.headline, /Your answers got 38% shorter since you set this/);
});

// ---------------------------------------------------------------------------
// Step 28 — Measured-only savings ledger & weekly goals
// ---------------------------------------------------------------------------

test('Step 28: savings ledger reconciles identically with logged counterfactuals, reverses Undo, and stops when disabled', () => {
  let ledger = core.createSavingsLedger();
  let expectedSum = 0;

  // Log 520 synthetic measured actions (crossing the 500-event compaction boundary)
  // to prove archived + live totals reconcile identically with expectedSum!
  const kinds = ['apply', 'budget_dial', 'instant', 'brevity_setup'];
  for (let i = 0; i < 520; i++) {
    const wh = 0.15 + (i % 7) * 0.05;
    expectedSum += wh;
    ledger = core.recordActionSaving(ledger, {
      id: `sv_${i}`,
      ts: 100000 + i * 100,
      kind: kinds[i % kinds.length],
      savedWh: wh,
      enabled: true
    });
  }

  let summary = core.summarizeSavingsLedger(ledger, { converters, periodLabel: 'this month' });
  assert.ok(Math.abs(summary.totalWh - expectedSum) < 1e-9, `${summary.totalWh} vs ${expectedSum}`);
  assert.match(summary.headline, /You've avoided .* this month\./);

  // Undo the most recent event -> exact subtraction.
  const lastEvent = ledger.events[ledger.events.length - 1];
  expectedSum -= lastEvent.savedWh;
  ledger = core.undoActionSaving(ledger, lastEvent.id);
  summary = core.summarizeSavingsLedger(ledger, { converters });
  assert.ok(Math.abs(summary.totalWh - expectedSum) < 1e-9);

  // Turning recording/actions off (`enabled: false`) or passing an unknown kind stops growth completely.
  ledger = core.recordActionSaving(ledger, { kind: 'apply', savedWh: 25, enabled: false });
  ledger = core.recordActionSaving(ledger, { kind: 'assumed_habit', savedWh: 25, enabled: true });
  assert.ok(Math.abs(core.summarizeSavingsLedger(ledger).totalWh - expectedSum) < 1e-9);

  // Weekly goals in everyday units.
  const within = core.evaluateWeeklyGoal(88, '2_kettles');
  assert.strictEqual(within.active, true);
  assert.strictEqual(within.withinGoal, true);
  assert.strictEqual(within.pct, 40);

  const exceeded = core.evaluateWeeklyGoal(125, '1_kettle');
  assert.strictEqual(exceeded.withinGoal, false);
});

// ---------------------------------------------------------------------------
// Step 30 — Deterministic Halton QMC Uncertainty Engine
// ---------------------------------------------------------------------------

test('Step 30: estimateDistribution matches benchmark points within 5%, sums attribution to 100%, and runs in <= 2 ms', () => {
  // 1. P50 matches estimateImpact within 5% at benchmark points of measured/benchmarked models.
  const rawModels = core.data.models.models.filter((m) => m.performance && typeof m.performance === 'object');
  assert.ok(rawModels.length >= 10);
  for (const m of rawModels.slice(0, 8)) {
    for (const pt of Object.values(m.performance)) {
      if (!pt || typeof pt.input_tokens !== 'number') continue;
      const pointImpact = engine.estimateImpact({
        modelId: m.model_id,
        inputTokens: pt.input_tokens,
        outputTokens: pt.output_tokens
      });
      const dist = engine.estimateDistribution({
        modelId: m.model_id,
        inputTokens: pt.input_tokens,
        outputTokens: pt.output_tokens,
        options: { exactUsage: true }
      });
      const relDiff = Math.abs(dist.energy.p50Wh - pointImpact.energy.wh) / pointImpact.energy.wh;
      assert.ok(relDiff < 0.05, `${m.model_id} (${pt.input_tokens}/${pt.output_tokens}): P50 ${dist.energy.p50Wh} vs ${pointImpact.energy.wh} (${(relDiff * 100).toFixed(2)}%)`);
    }
  }

  // 2. Every current 2026 model produces ordered P10 <= P50 <= P90 and attribution summing to 100%.
  for (const m of engine.listModels()) {
    const dist = engine.estimateDistribution({
      modelId: m.id,
      inputTokens: 150,
      outputTokens: 400
    });
    assert.ok(dist.energy.p10Wh <= dist.energy.p50Wh && dist.energy.p50Wh <= dist.energy.p90Wh, m.id);
    const fracSum = Object.values(dist.attribution.fractions).reduce((a, b) => a + b, 0);
    const pctSum = Object.values(dist.attribution.percentages).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(fracSum - 1) < 1e-9, `${m.id} fractions sum ${fracSum}`);
    assert.strictEqual(pctSum, 100, `${m.id} percentages sum ${pctSum}`);
    assert.ok(dist.attribution.summary.length > 15);
  }

  // 3. Performance budget: uncached & cached calls average well below 2 ms.
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) {
    engine.estimateDistribution({
      modelId: 'claude-sonnet-5-5',
      inputTokens: 100 + i * 37,
      outputTokens: 250 + i * 19
    });
  }
  const avgMs = (performance.now() - t0) / 20;
  assert.ok(avgMs <= 2.0, `expected <= 2 ms per estimateDistribution call, got ${avgMs.toFixed(3)} ms`);
});

// ---------------------------------------------------------------------------
// Steps 44 & 46 — Accessibility palette & Canvas PNG Recap renderer
// ---------------------------------------------------------------------------

function relLuminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const chans = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * chans[0] + 0.7152 * chans[1] + 0.0722 * chans[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = relLuminance(hexA);
  const l2 = relLuminance(hexB);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('Steps 44 & 46: grade badges meet WCAG AA >= 4.5:1 with #0B1120 ink, GRADE_DOTS distinguish A vs B, and drawRecapCard renders 1200x630', () => {
  assert.notStrictEqual(core.GRADE_DOTS.A, core.GRADE_DOTS.B, 'Grades A and B must have distinct non-color symbols');
  for (const [grade, bgHex] of Object.entries(core.GRADE_COLORS)) {
    const ratio = contrastRatio(bgHex, '#0B1120');
    assert.ok(ratio >= 4.5, `Grade ${grade} (${bgHex}) contrast with #0B1120 is ${ratio.toFixed(2)}:1 (< 4.5:1)`);
  }
  assert.ok(contrastRatio('#047857', '#FFFFFF') >= 4.5, 'Primary button #047857 on #FFFFFF must meet >= 4.5:1');

  // Mock 2D canvas verification for drawRecapCard
  const texts = [];
  const mockCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      fillRect: () => {},
      strokeRect: () => {},
      fillText: (txt) => texts.push(String(txt))
    }),
    toDataURL: (mime) => `data:${mime};base64,MOCK_PNG`
  };
  const dataUrl = core.drawRecapCard(mockCanvas, {
    title: 'Weekly AI Footprint Recap',
    subtitle: '14 queries tracked locally',
    queries: 14,
    energyPrimary: '2 phone charges',
    energySecondary: '30.0 Wh',
    waterPrimary: '3 espresso shots',
    waterSecondary: '90.0 mL',
    carbonPrimary: '65 m by car',
    carbonSecondary: '11.0 g CO₂e',
    savingsLine: "You've avoided 1.5 phone charges"
  });
  assert.strictEqual(mockCanvas.width, 1200);
  assert.strictEqual(mockCanvas.height, 630);
  assert.strictEqual(dataUrl, 'data:image/png;base64,MOCK_PNG');
  assert.ok(texts.some((t) => t.includes('Weekly AI Footprint Recap')));
  assert.ok(texts.some((t) => t.includes("You've avoided 1.5 phone charges")));
});
