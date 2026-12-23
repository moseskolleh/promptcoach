// Tests for Milestone M2/M3/M4/M5/M6 features (PLAN.md Steps 21, 22, 24, 27, 31, 39, 41, 42):
//   • Step 21: Self-calibrating EWMA output estimates (< 20% error within 10 turns on 2x site)
//   • Step 22 & 31: Unknown newer generation floors ("≥" grade, highWh === null, never point guess)
//   • Step 24: Budget Dial (adds budget when missing; skips existing budgets, code, slash, translation, 0 Wh)
//   • Step 27: Send-time right-sizing (silent on code/debug/agentic/image; range-honest savingClaim)
//   • Step 39: Static EU-style SVG eco-labels for all 23 current models + successor resolution
//   • Steps 41 & 42: Aggregate-only team file (zero text/URLs, SHA-256 hash, 20-file rollup, <5 privacy gate)
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const core = require('../src/index');
const { LABELS_DIR, buildLabelSvg, resolveLabelModelId } = require('../../../scripts/generate-labels');
require('../../../apps/extension/shared/days');
require('../../../apps/extension/shared/history');
const History = globalThis.EcoPromptHistory;

const { engine, converters } = core.createDefaultEngine();
const catalogIds = core.data.models.models.map((m) => m.model_id);

function memStore(initial = {}) {
  const bag = { ...initial };
  return {
    bag,
    get: async (keys) => {
      if (keys === null) return structuredClone(bag);
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in bag) out[k] = structuredClone(bag[k]);
      return out;
    },
    set: async (items) => {
      for (const [k, v] of Object.entries(items)) bag[k] = structuredClone(v);
    },
    remove: async (keys) => {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete bag[k];
    }
  };
}

// ---------------------------------------------------------------------------
// Step 21 — Self-calibrating output estimates
// ---------------------------------------------------------------------------

test('Step 21: on a site answering 2x longer than prior, calibrated error falls below 20% within 10 turns', () => {
  let state = core.createCalibrationState();
  const baseEst = { estimated: 250, min: 150, max: 400 };
  const observedPerTurn = 500; // 2.0x the uncalibrated prior

  for (let turn = 1; turn <= 10; turn++) {
    // Before 5 samples, calibration stays inactive.
    const pre = core.calibrationFactor(state, { host: 'claude.ai', taskType: 'GENERAL' });
    if (turn <= core.CALIBRATION_MIN_SAMPLES) {
      assert.strictEqual(pre.active, false, `turn ${turn} should wait until 5 samples`);
    } else {
      assert.strictEqual(pre.active, true);
    }
    state = core.recordCalibrationSample(state, {
      host: 'claude.ai',
      taskType: 'GENERAL',
      outTokensEst: baseEst.estimated,
      outTokensObs: observedPerTurn
    });
  }

  const calibrated = core.applyOutputCalibration(baseEst, state, {
    host: 'claude.ai',
    taskType: 'GENERAL',
    explicitBudget: false
  });
  const relErr = Math.abs(calibrated.estimated - observedPerTurn) / observedPerTurn;
  assert.ok(relErr < 0.20, `expected <20% error after 10 turns, got ${(relErr * 100).toFixed(1)}% (${calibrated.estimated} vs ${observedPerTurn})`);
  assert.match(calibrated.calibrated.label, /calibrated to your last 10 answers/);

  // Explicit prompt budgets are never overridden by personal calibration.
  const budgeted = { estimated: 133, min: 100, max: 160 };
  const untouched = core.applyOutputCalibration(budgeted, state, {
    host: 'claude.ai',
    taskType: 'GENERAL',
    explicitBudget: true
  });
  assert.strictEqual(untouched.estimated, 133);
  assert.strictEqual(untouched.calibrated, undefined);

  // Accuracy summary reports median error drop.
  const acc = core.calibrationAccuracy(state);
  assert.strictEqual(acc.active, true);
  assert.ok(acc.maeAfterPct < acc.maeBeforePct, `${acc.maeBeforePct}% -> ${acc.maeAfterPct}%`);
});

test('Step 21: outlier replies are clipped to [0.25x, 4x] and writer.observe + resetCalibration round-trip', async () => {
  let state = core.createCalibrationState();
  for (let i = 0; i < 6; i++) {
    state = core.recordCalibrationSample(state, {
      host: 'chatgpt.com',
      taskType: 'SUMMARIZATION',
      outTokensEst: 100,
      outTokensObs: 50000 // extreme 500x spike
    });
  }
  const f = core.calibrationFactor(state, { host: 'chatgpt.com', taskType: 'SUMMARIZATION' });
  assert.ok(f.factor <= 4.0001 && f.factor >= 3.9, `expected factor clipped at 4x, got ${f.factor}`);

  // End-to-end history writer integration
  const store = memStore();
  const writer = History.createWriter(store);
  const baseTs = Date.UTC(2026, 10, 20, 12, 0, 0);
  for (let i = 0; i < 5; i++) {
    const ts = baseTs + i * 1000;
    const inputs = {
      ts,
      host: 'chatgpt.com',
      modelId: 'gpt-6-luna',
      modelSource: 'picker',
      inTokens: 80,
      outTokensEst: 200,
      taskType: 'GENERAL',
      region: 'default',
      embodied: true,
      flags: {}
    };
    const impact = engine.estimateImpact(History.requestFor(inputs));
    const row = History.makeEntry(inputs, impact);
    await writer.record(row, 'https://chatgpt.com/c/abc');
    await writer.observe({ ts, host: 'chatgpt.com', outTokensObs: 400 }, engine);
  }
  const savedCal = store.bag[History.CAL_KEY];
  assert.ok(savedCal && core.calibrationAccuracy(savedCal).active);

  await writer.resetCalibration();
  assert.strictEqual(store.bag[History.CAL_KEY], undefined);
});

// ---------------------------------------------------------------------------
// Step 24 — Budget Dial
// ---------------------------------------------------------------------------

test('Step 24: applyBudgetDial adds cap when off->brief/standard/detailed and skips budgeted, code, slash, translation, and 0 Wh queries', () => {
  assert.deepStrictEqual(core.applyBudgetDial('Explain how transformers work.', 'off'), {
    text: 'Explain how transformers work.',
    applied: false,
    words: null
  });

  const brief = core.applyBudgetDial('Explain how transformers work.', 'brief');
  assert.strictEqual(brief.applied, true);
  assert.strictEqual(brief.words, 100);
  assert.match(brief.text, /≤100 words/);

  // Never double-budgets a prompt that already has a budget.
  const already = core.applyBudgetDial('Explain how transformers work in 3 bullet points.', 'brief');
  assert.strictEqual(already.applied, false);

  // Never touches fenced code, slash commands, translations, or instant 0 Wh queries.
  assert.strictEqual(core.applyBudgetDial('Refactor this:\n```js\nconst x = 1;\n```', 'standard').applied, false);
  assert.strictEqual(core.applyBudgetDial('/summarize', 'brief').applied, false);
  assert.strictEqual(core.applyBudgetDial('Translate "Good morning, how are you?" to Japanese.', 'brief').applied, false);
  assert.strictEqual(core.applyBudgetDial('How many km is 26.2 miles?', 'brief').applied, false);
});

// ---------------------------------------------------------------------------
// Step 27 — Send-time right-sizing
// ---------------------------------------------------------------------------

test('Step 27: rightSizeSuggestion is silent on code/debug/agentic/image and matches compareModels without false percentages', () => {
  for (const skipTask of ['CODE_GENERATION', 'DEBUGGING', 'AGENTIC_TASK', 'AGENTIC_WORKFLOW', 'IMAGE_GENERATION']) {
    const res = core.rightSizeSuggestion({
      engine,
      modelId: 'claude-opus-5-5',
      inTokens: 60,
      outTokens: 250,
      taskTypeRaw: skipTask
    });
    assert.strictEqual(res, null, `${skipTask} must stay silent`);
  }

  // At its default effort an always-thinking frontier model is first offered
  // its lowest effort, as the coach's effort tip offers it.
  const sumCtx = { engine, modelId: 'claude-opus-5-5', inTokens: 120, outTokens: 180, taskTypeRaw: 'TEXT_SUMMARIZATION' };
  const atDefault = core.rightSizeSuggestion(sumCtx);
  assert.ok(atDefault && atDefault.kind === 'effort' && atDefault.targetEffort === 'low', 'expected an effort suggestion first');
  assert.strictEqual(atDefault.headline, core.effortSuggestion(engine, sumCtx).sentence);

  // Already at its lowest effort, summarization -> recommends a Small model with verified savingClaim.
  const sumRec = core.rightSizeSuggestion({ ...sumCtx, effort: 'low' });
  assert.ok(sumRec && sumRec.kind === 'model', 'expected model right-size suggestion');
  const currentImp = engine.estimateImpact({ modelId: 'claude-opus-5-5', inputTokens: 120, outputTokens: 180, options: { reasoningEffort: 'low' } });
  const suggestedImp = engine.estimateImpact({ modelId: sumRec.model.id, inputTokens: 120, outputTokens: 180, options: { reasoningEffort: 'low' } });
  const directClaim = core.savingClaim(suggestedImp, currentImp);
  assert.deepStrictEqual(sumRec.claim, directClaim);
  if (directClaim.claim !== 'percent') {
    assert.ok(!/\d+%/.test(sumRec.headline), 'overlapping ranges must never claim a percentage');
  }

  // Thinking switched on at high effort -> suggests the model's own
  // no-thinking mode, by its provider's name for it, worded on the top of
  // the range: the same rule and words as the coach's effort tip.
  const luna = { engine, modelId: 'gpt-6-luna', inTokens: 25, outTokens: 80, effort: 'high', thinkingOn: true, taskTypeRaw: 'GENERAL' };
  const effortRec = core.rightSizeSuggestion(luna);
  assert.ok(effortRec && effortRec.kind === 'effort');
  assert.strictEqual(effortRec.targetEffort, 'none');
  assert.strictEqual(effortRec.targetLabel, 'Instant');
  assert.strictEqual(effortRec.actionLabel, 'Use Instant');
  assert.match(effortRec.headline, /^Instant \(no thinking\) caps this at [\d.]+ Wh instead of [\d.]+ Wh\.$/);
  const top = (opts) => core.describeImpact(engine.estimateImpact(core.impactRequest(opts))).highWh;
  assert.strictEqual(effortRec.headline,
    `Instant (no thinking) caps this at ${core.formatWh(top({ ...luna, effort: 'none', thinkingOn: false }))} instead of ${core.formatWh(top(luna))}.`);
  // Ranges that overlap still have tops: with no thinking signal, and for a
  // long answer, the top still falls, so the banner says so.
  for (const ctx of [{ ...luna, thinkingOn: undefined }, { ...luna, outTokens: 2600 }]) {
    const rec = core.rightSizeSuggestion(ctx);
    assert.ok(rec && rec.kind === 'effort' && rec.targetEffort === 'none', JSON.stringify({ effort: ctx.effort, out: ctx.outTokens }));
  }
  // Already without thinking: nothing lower to offer.
  const none = core.rightSizeSuggestion({ ...luna, effort: 'none', thinkingOn: false });
  assert.ok(!none || none.kind !== 'effort');
});

// ---------------------------------------------------------------------------
// Step 31 — Floors, not guesses, for unknown newer generations
// ---------------------------------------------------------------------------

const DETECTION_LINES = [
  { host: 'chatgpt.com', label: (v) => `GPT-${v}`, id: /^gpt-(\d+(?:\.\d+)?)(?=-|$)/ },
  { host: 'claude.ai', label: (v) => `Claude ${v}`, id: /^claude-(?:opus|sonnet|haiku|fable)-(\d+(?:-\d+)?)$/ },
  { host: 'claude.ai', label: (v) => `Opus ${v}`, id: /^claude-opus-(\d+(?:-\d+)?)$/ },
  { host: 'claude.ai', label: (v) => `Sonnet ${v}`, id: /^claude-sonnet-(\d+(?:-\d+)?)$/ },
  { host: 'claude.ai', label: (v) => `Haiku ${v}`, id: /^claude-haiku-(\d+(?:-\d+)?)$/ },
  { host: 'claude.ai', label: (v) => `Fable ${v}`, id: /^claude-fable-(\d+(?:-\d+)?)$/ },
  { host: 'gemini.google.com', label: (v) => `Gemini ${v}`, id: /^gemini-(\d+(?:\.\d+)?)(?=-)/ },
  { host: 'grok.com', label: (v) => `Grok ${v}`, id: /^grok-(\d+(?:\.\d+)?)$/ },
  { host: 'chat.deepseek.com', label: (v) => `DeepSeek V${v}`, id: /^deepseek-v(\d+(?:\.\d+)?)(?=-|$)/ },
  { host: 'www.meta.ai', label: (v) => `Muse ${v}`, id: /^muse-spark-(\d+(?:\.\d+)?)$/ },
  { host: 'chat.mistral.ai', label: (v) => `Medium ${v}`, id: /^mistral-medium-(\d+(?:\.\d+)?)$/ },
  { host: 'chat.mistral.ai', label: (v) => `Small ${v}`, id: /^mistral-small-(\d+(?:\.\d+)?)$/ },
  { host: 'chat.mistral.ai', label: (v) => `Large ${v}`, id: /^mistral-large-(\d+(?:\.\d+)?)$/ }
];

function newestVer(re) {
  let best = null;
  for (const id of catalogIds) {
    const m = re.exec(id);
    if (!m) continue;
    const v = m[1].replace('-', '.').split('.').map(Number);
    if (!best || v[0] > best[0] || (v[0] === best[0] && (v[1] || 0) > (best[1] || 0))) best = v;
  }
  return best;
}

test('Step 31: every unknown-generation label in the detection table produces a floor with "≥" grading and never a point estimate', () => {
  for (const line of DETECTION_LINES) {
    const [major, minor = 0] = newestVer(line.id);
    for (const next of [`${major}.${minor + 1}`, `${major + 1}`]) {
      const label = line.label(next);
      const det = core.detectModelFromLabels(line.host, [label], { modelIds: catalogIds });
      assert.ok(det && det.unknownGeneration === true && det.modelId === null, `${line.host} "${label}"`);
      assert.ok(det.floorModelId && engine.getModel(det.floorModelId), `${line.host} "${label}" missing valid floorModelId: ${det && det.floorModelId}`);

      const floorImpact = engine.estimateImpact(core.impactRequest({
        modelId: det.floorModelId,
        inTokens: 120,
        outTokens: 300,
        floorOnly: true
      }));
      assert.ok(floorImpact, `floorImpact for ${det.floorModelId}`);
      assert.strictEqual(floorImpact.energy.range.highWh, null, `${label} must have open highWh (floor, never point estimate)`);
      const desc = core.describeImpact(floorImpact);
      assert.match(desc.gradeText, /^≥ [A-E]$/, `${label} expected "≥" grade, got "${desc.gradeText}"`);
      assert.match(desc.whText, /^≥ /, `${label} expected "≥ …" whText, got "${desc.whText}"`);
      assert.match(converters.forImpact(floorImpact).energy.primary, /^at least /i, `${label} expected "at least …" primary`);
    }
  }
});

// ---------------------------------------------------------------------------
// Step 39 — Static EU-style SVG eco-labels
// ---------------------------------------------------------------------------

test('Step 39: every current catalog model has a byte-identical static SVG eco-label showing its grade span', () => {
  const vintage = core.data.models._metadata.last_updated;
  const current = engine.listModels();
  assert.strictEqual(current.length, core.data.models.models.filter((m) => m.status === 'current').length);

  for (const m of current) {
    const impact = core.quickImpact(engine, m.id);
    const desc = core.describeImpact(impact);
    const expectedSvg = buildLabelSvg(m, desc, vintage);
    const filePath = path.join(LABELS_DIR, `${m.id}.svg`);
    assert.ok(fs.existsSync(filePath), `missing ${filePath}`);
    const diskSvg = fs.readFileSync(filePath, 'utf8');
    assert.strictEqual(diskSvg, expectedSvg, `${m.id}.svg drifted from buildLabelSvg — run npm run sync:labels`);
    assert.ok(diskSvg.includes(`>${desc.gradeText}</text>`), `${m.id}.svg must display grade span "${desc.gradeText}"`);
    assert.ok(!/<script|http:\/\/|https:\/\//i.test(diskSvg.replace('http://www.w3.org/2000/svg', '')), `${m.id}.svg must be zero-tracking`);
  }

  // A label published for a model since superseded keeps its URL, so embeds
  // don't break, and shows its current successor's label byte for byte.
  const currentNames = new Set(current.map((m) => `${m.id}.svg`));
  for (const file of fs.readdirSync(LABELS_DIR).filter((f) => f.endsWith('.svg') && !currentNames.has(f))) {
    const successor = resolveLabelModelId(engine, file.slice(0, -4));
    assert.ok(successor, `${file} has no current successor and should have been removed`);
    assert.strictEqual(fs.readFileSync(path.join(LABELS_DIR, file), 'utf8'), fs.readFileSync(path.join(LABELS_DIR, `${successor}.svg`), 'utf8'), file);
  }
  assert.ok(fs.existsSync(path.join(LABELS_DIR, 'gpt-6.1-sol.svg')), 'the first published labels stay published');

  // Superseded reference models resolve to their current successor; retired lines return null.
  assert.strictEqual(resolveLabelModelId(engine, 'gpt-4o'), 'gpt-6.2-sol');
  assert.strictEqual(resolveLabelModelId(engine, 'claude-4.5-sonnet'), 'claude-sonnet-5-6');
  assert.strictEqual(resolveLabelModelId(engine, 'llama-3.2-1b'), null);
});

// ---------------------------------------------------------------------------
// Steps 41 & 42 — Aggregate-only team file & zero-backend rollup
// ---------------------------------------------------------------------------

test('Steps 41 & 42: buildTeamFile strips all text/URLs/sub-day timestamps, verifies SHA-256, merges 20 files, and hides per-person rows below 5', () => {
  const secretPrompt = 'CONFIDENTIAL_PROMPT_TEXT_NEVER_EXPORT_99182';
  const secretUrl = 'https://chatgpt.com/c/secret-thread-id-4421';
  const poisonedRows = [
    {
      v: 2,
      ts: Date.UTC(2026, 10, 18, 14, 33, 29),
      host: 'chatgpt.com',
      modelId: 'gpt-6-luna',
      energyWh: 0.25,
      waterMl: 0.6,
      carbonG: 0.1,
      grade: 'A',
      prompt: secretPrompt,
      text: secretPrompt,
      url: secretUrl,
      convKey: 'deadbeefcafebabe'
    }
  ];

  const teamFile = core.buildTeamFile(poisonedRows, { exportedDate: '2026-11-30' });
  const serialized = JSON.stringify(teamFile);
  assert.strictEqual(teamFile.schema, 'ecoprompt-team-v1');
  assert.match(teamFile.contentHash, /^[0-9a-f]{64}$/);
  assert.ok(!serialized.includes(secretPrompt), 'prompt text leaked into team file');
  assert.ok(!serialized.includes(secretUrl), 'URL leaked into team file');
  assert.ok(!serialized.includes('deadbeefcafebabe'), 'convKey leaked into team file');
  assert.ok(!serialized.includes('14:33'), 'sub-day timestamp leaked into team file');

  // Tampering flips hashValid to false.
  const parsedClean = core.parseTeamOrHistoryFile(teamFile);
  assert.strictEqual(parsedClean.hashValid, true);
  const parsedTampered = core.parseTeamOrHistoryFile({
    ...teamFile,
    totals: { ...teamFile.totals, queries: 999 }
  });
  assert.strictEqual(parsedTampered.hashValid, false);

  // Personal mode: accepts raw extension history export `{ queries: [...] }`.
  const fromPersonalExport = core.parseTeamOrHistoryFile({ queries: poisonedRows });
  assert.strictEqual(fromPersonalExport.totals.queries, 1);

  // Below 5 contributors -> perContributor MUST be null.
  const fourFiles = Array.from({ length: 4 }, (_, i) => core.buildTeamFile([{
    ts: Date.UTC(2026, 10, 10 + i, 9, 0, 0),
    host: 'claude.ai',
    modelId: 'claude-haiku-5-5',
    energyWh: 0.4,
    waterMl: 0.9,
    carbonG: 0.15,
    grade: 'A'
  }], { exportedDate: '2026-11-30' }));
  const smallMerge = core.mergeTeamFiles(fourFiles);
  assert.strictEqual(smallMerge.contributors, 4);
  assert.strictEqual(smallMerge.perContributor, null, 'perContributor must be null for <5 members');

  // 20 synthetic team files -> exact rollup + perContributor populated + valid CSV.
  const twentyFiles = Array.from({ length: 20 }, (_, i) => core.buildTeamFile([
    {
      ts: Date.UTC(2026, 10, (i % 7) + 1, 10, 0, 0),
      host: i % 2 === 0 ? 'chatgpt.com' : 'claude.ai',
      modelId: i % 2 === 0 ? 'gpt-6-luna' : 'claude-sonnet-5-5',
      energyWh: 0.5,
      waterMl: 1.2,
      carbonG: 0.2,
      grade: 'B'
    },
    {
      ts: Date.UTC(2026, 10, (i % 7) + 2, 15, 0, 0),
      host: 'gemini.google.com',
      modelId: 'gemini-3.5-flash-lite',
      energyWh: 0.2,
      waterMl: 0.4,
      carbonG: 0.08,
      grade: 'A'
    }
  ], { exportedDate: '2026-11-30' }));

  const merged20 = core.mergeTeamFiles(twentyFiles);
  assert.strictEqual(merged20.contributors, 20);
  assert.strictEqual(merged20.totals.queries, 40);
  assert.ok(Math.abs(merged20.totals.energyWh - 14.0) < 1e-9);
  assert.strictEqual(merged20.byGrade.A, 20);
  assert.strictEqual(merged20.byGrade.B, 20);
  assert.strictEqual(merged20.perContributor.length, 20);

  const csv = core.teamReportToCsv(merged20);
  assert.match(csv, /summary,20 contributor\(s\),40,/);
  assert.match(csv, /family,google,20,/);
});

test('familyName: every family a team file can group by has a display name', () => {
  const { engine } = core.createBundledEngine ? core.createBundledEngine() : { engine: null };
  const ids = engine
    ? engine.listModels({ includeReference: true }).map((m) => m.id)
    : JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'data', 'models.json'), 'utf8')).models.map((m) => m.model_id);
  const rows = ids.map((modelId, i) => ({ ts: Date.UTC(2026, 10, 1 + (i % 20), 12), modelId, energyWh: 0.3, waterMl: 0.7, carbonG: 0.1, grade: 'A' }));
  for (const host of ['copilot.microsoft.com', 'chatgpt.com', 'example.com']) {
    rows.push({ ts: Date.UTC(2026, 10, 2, 12), host, modelId: 'unknown-model', energyWh: 0.3, waterMl: 0.7, carbonG: 0.1, grade: 'A' });
  }
  const file = core.buildTeamFile(rows, { exportedDate: '2026-11-30' });
  const keys = Object.keys(file.byFamily);
  assert.ok(keys.length >= 8, keys.join(','));
  for (const key of keys) {
    assert.ok(Object.prototype.hasOwnProperty.call(core.FAMILY_NAMES, key), `no display name for family "${key}"`);
  }
  assert.strictEqual(core.familyName('openai'), 'OpenAI');
  assert.strictEqual(core.familyName('zai'), 'Z.ai');
  assert.strictEqual(core.familyName('something-new'), 'something-new');
});
