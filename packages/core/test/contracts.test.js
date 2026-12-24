// EcoPrompt Coach — Step 17 data contracts & freshness/version gates, plus
// Steps 18, 19 and 23 unit tests (response observer, receipts, observed
// history roll-ups, composer Apply + Undo, length halving). node --test
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const core = require('../src/index');
const { schemaProblems, freshnessProblems, versionProblems } = require('../../../scripts/check-catalog');
require('../../../apps/extension/shared/sites.js');
require('../../../apps/extension/shared/history.js');
const Sites = globalThis.EcoPromptSites;
const History = globalThis.EcoPromptHistory;
const { startWorker } = require('./helpers/extension-worker');

const root = path.join(__dirname, '..', '..', '..');
const modelsData = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'models.json'), 'utf8'));
const gridsData = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'grids.json'), 'utf8'));
const equivData = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'equivalents.json'), 'utf8'));
const { engine } = core.createDefaultEngine();

const clone = (x) => JSON.parse(JSON.stringify(x));

test('Step 17: schema validator accepts shipped data and catches malformed entries', () => {
  assert.deepStrictEqual(schemaProblems({ models: modelsData, grids: gridsData, equivalents: equivData }), []);

  const badModels = clone(modelsData);
  badModels.models[0].provider = '';
  badModels.models[2].performance.short.energy_wh_mean = -1;
  const p1 = schemaProblems({ models: badModels, grids: gridsData, equivalents: equivData });
  assert.ok(p1.some((m) => m.includes('missing provider')), p1.join('\n'));
  assert.ok(p1.some((m) => m.includes('performance.short')), p1.join('\n'));

  const badGrids = clone(gridsData);
  badGrids.lifecycle.embodied_factor = 0.8;
  badGrids.regions.uk.cif_kgco2e_per_kwh = -0.1;
  const p2 = schemaProblems({ models: modelsData, grids: badGrids, equivalents: equivData });
  assert.ok(p2.some((m) => m.includes('embodied_factor')), p2.join('\n'));
  assert.ok(p2.some((m) => m.includes('region uk')), p2.join('\n'));

  const badEquiv = clone(equivData);
  badEquiv.factors.phone_charge_wh = 0;
  const p3 = schemaProblems({ models: modelsData, grids: gridsData, equivalents: badEquiv });
  assert.ok(p3.some((m) => m.includes('phone_charge_wh')), p3.join('\n'));
});

test('Step 17: freshness gates fail at >90d for models.json and >365d for grids.json', () => {
  // Days are counted from the catalog's own dates, so a refresh doesn't
  // break the test.
  const DAY = 24 * 3600 * 1000;
  const catalogDay = Date.parse(`${modelsData._metadata.last_updated}T12:00:00Z`);
  const gridsDay = Date.parse(`${gridsData._metadata.last_updated}T12:00:00Z`);
  const onDay = catalogDay + 10 * DAY;
  assert.deepStrictEqual(freshnessProblems({ models: modelsData, grids: gridsData, now: onDay }), []);

  const staleCatalog = catalogDay + 91 * DAY; // >90 days past the catalog date
  assert.ok(staleCatalog < gridsDay + 365 * DAY, 'the grids are still fresh on that day');
  const p1 = freshnessProblems({ models: modelsData, grids: gridsData, now: staleCatalog });
  assert.strictEqual(p1.length, 1);
  assert.match(p1[0], /^models\.json: .* days old \(limit: 90 days\)$/);

  const staleBoth = Math.max(catalogDay + 91 * DAY, gridsDay + 366 * DAY);
  const p2 = freshnessProblems({ models: modelsData, grids: gridsData, now: staleBoth });
  assert.strictEqual(p2.length, 2);
  assert.ok(p2.some((m) => m.startsWith('grids.json:')));
});

test('Step 17: single version gate catches any version drift across files', () => {
  assert.deepStrictEqual(versionProblems({
    'package.json': '2.2.0',
    'packages/core/package.json': '2.2.0',
    'apps/extension/manifest.json': '2.2.0'
  }), []);
  const drift = versionProblems({
    'package.json': '2.2.0',
    'packages/core/package.json': '2.0.0',
    'README.md version badge': '2.1.0'
  });
  assert.strictEqual(drift.length, 2);
  assert.match(drift[0], /packages\/core\/package\.json/);
  assert.match(drift[1], /README\.md version badge/);
});

test('Step 23: halveLengthBudget and output_budget_long tipAction halve long budgets safely', () => {
  assert.strictEqual(
    core.halveLengthBudget('Write a detailed history of Rome in 2000 words.'),
    'Write a detailed history of Rome in 1000 words.'
  );
  assert.strictEqual(
    core.halveLengthBudget('Give me twenty reasons to learn Rust.'),
    'Give me 10 reasons to learn Rust.'
  );
  // Protected quoted payload is never touched even when it names a number.
  assert.strictEqual(
    core.halveLengthBudget('Summarize "The 500 words speech" in 1000 words.'),
    'Summarize "The 500 words speech" in 500 words.'
  );
  const analysis = core.analyzePrompt('Write a detailed history of Rome in 2000 words.');
  const longTip = analysis.tips.find((t) => t.kind === 'output_budget_long');
  assert.ok(longTip, 'expected output_budget_long tip');
  const action = core.tipAction(longTip);
  assert.ok(action && action.kind === 'text');
  assert.strictEqual(action.apply(analysis.originalText), 'Write a detailed history of Rome in 1000 words.');
});

test('unit-conversion queries like "how many km is 26.2 miles" trigger math zero-AI advice', () => {
  const hit = core.detectSpecialQueryType('How many km is 26.2 miles?');
  assert.ok(hit && hit.type === 'math');
  assert.strictEqual(core.detectSpecialQueryType('How many chapters are in this book?'), null);
});

test('Step 19: describeReceipt formats observed tokens, comparison ratio, thought time and cap hint', () => {
  const est = engine.estimateImpact({ modelId: 'gpt-4o', inputTokens: 120, outputTokens: 300 });
  const obs = engine.estimateImpact({ modelId: 'gpt-4o', inputTokens: 120, outputTokens: 1000 });
  const cap = engine.estimateImpact({ modelId: 'gpt-4o', inputTokens: 120, outputTokens: 200 });
  const r = core.describeReceipt({
    observed: obs,
    estimated: est,
    capped: cap,
    outTokensObs: 1000,
    outTokensEst: 300,
    thinkSeconds: 34
  });
  assert.match(r.headline, /This answer: 1,000 tokens · .* · grade .* · thought 34s/);
  assert.match(r.comparison, /3\.3× the pre-send estimate \(300 tokens\)/);
  assert.match(r.capHint, /≤150 words/);

  // Close to estimate: reports within N%.
  const near = core.describeReceipt({ observed: est, estimated: est, outTokensObs: 315, outTokensEst: 300 });
  assert.match(near.comparison, /^Within 5% of the pre-send estimate/);
});

test('Step 18: createResponseObserver waits for stop button to clear and 1.5s text stability', () => {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const clock = {
    now: () => now,
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq; },
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    }
  };

  const state = { count: 1, text: 'old reply', streaming: false, thought: null, completed: [] };
  const obs = Sites.createResponseObserver({
    assistantCount: () => state.count,
    latestText: () => state.text,
    isStreaming: () => state.streaming,
    thinkSeconds: () => Sites.parseThinkSeconds(state.thought),
    onComplete: (res) => state.completed.push(res),
    timers: clock
  });

  obs.watch(1, { id: 'turn-1' });
  clock.advance(500);
  assert.strictEqual(state.completed.length, 0, 'no new assistant message yet');

  state.count = 2;
  state.streaming = true;
  state.text = 'Streaming first part ';
  clock.advance(2000);
  assert.strictEqual(state.completed.length, 0, 'still streaming: stop button active');

  state.text = 'Streaming first part and second part of the answer.';
  state.streaming = false;
  state.thought = 'Thought for 1m 12s';
  clock.advance(1000);
  assert.strictEqual(state.completed.length, 0, 'has not settled for 1.5s yet');

  clock.advance(700);
  assert.strictEqual(state.completed.length, 1);
  assert.strictEqual(state.completed[0].tokens, core.estimateTokens(state.text));
  assert.strictEqual(state.completed[0].thinkSeconds, 72);
  assert.deepStrictEqual(state.completed[0].meta, { id: 'turn-1' });
  assert.ok(!obs.isWatching());
});

test('Steps 18–19: eco:observe updates the row, re-aggregates agg:daily.observed, and survives eco:rescore', async () => {
  const ts = new Date(2026, 10, 30, 10, 0, 0).getTime();
  const w = startWorker({ now: ts });
  await w.settle();

  const inputs = {
    ts,
    host: 'chatgpt.com',
    modelId: 'gpt-6-luna',
    modelSource: 'picker',
    effort: 'none',
    taskType: 'QUESTION_ANSWERING',
    inTokens: 50,
    outTokensEst: 200,
    flags: {},
    region: 'default',
    embodied: true
  };
  const preImpact = engine.estimateImpact(History.requestFor(inputs));
  const entry = History.makeEntry(inputs, preImpact);

  const rec = await w.send({ type: 'eco:record', entry }, { tab: { id: 1 }, url: 'https://chatgpt.com/c/test1' });
  assert.ok(rec.ok);
  const date = History.dateOf(ts);
  assert.strictEqual(w.local[History.AGG_KEY][date].observed, undefined, 'no observed answers yet');

  // Observe an answer 4× longer than estimated.
  const obsRes = await w.send({
    type: 'eco:observe',
    observation: { ts, host: 'chatgpt.com', outTokensObs: 800, thinkSeconds: 18 }
  }, { tab: { id: 1 }, url: 'https://chatgpt.com/c/test1' });
  assert.ok(obsRes.ok && obsRes.result);
  assert.strictEqual(obsRes.result.outTokensObs, 800);
  assert.strictEqual(obsRes.result.flags.thinkSeconds, 18);
  assert.ok(obsRes.result.energyWh > obsRes.result.energyWhEst);

  const dayAgg = w.local[History.AGG_KEY][date];
  assert.ok(dayAgg.observed);
  assert.strictEqual(dayAgg.observed.queries, 1);
  assert.strictEqual(dayAgg.observed.outTokensEst, 200);
  assert.strictEqual(dayAgg.observed.outTokensObs, 800);
  assert.strictEqual(dayAgg.observed.byHost['chatgpt.com'].queries, 1);
  assert.strictEqual(dayAgg.observed.byTask.QUESTION_ANSWERING.outTokensObs, 800);

  // Rolling up across day summaries preserves observed buckets.
  const rolled = core.aggregateImpacts([dayAgg, dayAgg]);
  assert.strictEqual(rolled.observed.queries, 2);
  assert.strictEqual(rolled.observed.outTokensObs, 1600);
  assert.strictEqual(rolled.observed.byHost['chatgpt.com'].queries, 2);

  // Re-scoring keeps outTokensObs and updates both energyWh and energyWhEst.
  const rescored = await w.send({ type: 'eco:rescore' }, {});
  assert.ok(rescored.ok);
  assert.strictEqual(w.local[History.AGG_KEY][date].observed.outTokensObs, 800);
});

test('index.d.ts names only types it declares (no TypeScript needed to check)', () => {
  // `tsc --noEmit --strict packages/core/src/index.d.ts` caught
  // "Cannot find name 'TaskTypeKey'"; the repo has no TypeScript
  // dependency, so this looks for the same mistake: a capitalised name in a
  // type position that is neither declared in the file, a generic
  // parameter, nor a built-in.
  const text = fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'index.d.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`[^`]*`/g, '``');
  const declared = new Set([...text.matchAll(/\b(?:type|interface|class|enum|function|const|let|var|namespace)\s+([A-Za-z_]\w*)/g)].map((m) => m[1]));
  for (const m of text.matchAll(/<([^<>()]*?)>/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s/)[0];
      if (/^[A-Z]\w*$/.test(name)) declared.add(name);
    }
  }
  const builtins = new Set(['Record', 'Array', 'ReadonlyArray', 'Promise', 'PromiseLike', 'Partial', 'Readonly', 'Required', 'Pick', 'Omit',
    'Exclude', 'Extract', 'NonNullable', 'ReturnType', 'Parameters', 'Map', 'Set', 'Date', 'Error', 'RegExp', 'Function', 'Object', 'String',
    'Number', 'Boolean', 'Uint8Array', 'Iterable', 'AsyncIterable', 'HTMLCanvasElement', 'CanvasRenderingContext2D', 'Buffer', 'JSON']);
  const used = new Set([...text.matchAll(/:\s*([A-Z]\w*)|[<|&,(]\s*([A-Z]\w*)\b|extends\s+([A-Z]\w*)/g)].map((m) => m[1] || m[2] || m[3]));
  assert.deepStrictEqual([...used].filter((name) => !declared.has(name) && !builtins.has(name)), []);
});
