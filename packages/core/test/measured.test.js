// What the providers measured (measured.js) and the host factors taken from
// OpenAI's December 2026 report (grids.json openai_fleet).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const core = require('../src/index');
const grids = require('../src/data/grids.json');
const models = require('../src/data/models.json');

const { engine } = core.createDefaultEngine();
const openai = core.PROVIDER_MEASUREMENTS.find((m) => m.id === 'openai-2026-07');
const close = (a, b, rel) => Math.abs(a / b - 1) <= rel;

test('the OpenAI measurement is the report\'s Table 1, and every source names its status', () => {
  assert.deepStrictEqual({ ...openai.energyWh }, { median: 0.33, p90: 2.7, mean: 2.9 });
  assert.deepStrictEqual({ ...openai.itEnergyWh }, { median: 0.25, p90: 2.5, mean: 2.5 });
  assert.deepStrictEqual({ ...openai.waterOnsiteMl }, { median: 0.002, p90: 1.0, mean: 0.97 });
  assert.deepStrictEqual({ ...openai.waterGridMl }, { median: 0.91, p90: 11, mean: 11 });
  assert.deepStrictEqual({ ...openai.waterGridNoHydroMl }, { median: 0.55, p90: 4.9, mean: 5.7 });
  assert.deepStrictEqual({ ...openai.carbonG }, { median: 0.15, p90: 1.5, mean: 1.5 });
  for (const m of core.PROVIDER_MEASUREMENTS) {
    assert.ok(m.sources.length && m.sources.every((s) => /^https:\/\//.test(s.url) && ['fetched', 'search-only'].includes(s.status) && /^\d{4}-\d{2}-\d{2}$/.test(s.checked_on)), m.id);
    assert.ok(m.boundary && m.scope && m.period, m.id);
  }
});

test('openai_fleet host factors are the ratios of the report\'s means it says they are', () => {
  const f = grids.providers.openai_fleet;
  const e = openai.energyWh.mean;
  const it = openai.itEnergyWh.mean;
  // Table 1 rounds to two figures, so allow 2%.
  assert.ok(close(f.pue, e / it, 0.02), `PUE ${f.pue} vs ${e / it}`);
  assert.ok(close(f.wue_onsite_l_per_kwh, openai.waterOnsiteMl.mean / it, 0.02), 'on-site WUE');
  assert.ok(close(f.cif_kgco2e_per_kwh, openai.carbonG.mean / e, 0.02), 'CIF');
  const withHydro = openai.waterGridMl.mean / e;
  const noHydro = openai.waterGridNoHydroMl.mean / e;
  assert.ok(close(f.wue_offsite_l_per_kwh, (withHydro + noHydro) / 2, 0.02), 'grid water is the midpoint of the two accountings');
  assert.ok(f.wue_offsite_l_per_kwh > noHydro && f.wue_offsite_l_per_kwh < withHydro);
});

test('current OpenAI models are priced on the measured fleet; 2025 entries keep their benchmark host', () => {
  for (const m of models.models.filter((x) => x.provider === 'OpenAI')) {
    const want = /^gpt-6/.test(m.model_id) ? 'openai_fleet' : 'microsoft_azure';
    assert.strictEqual(m.host_key, want, m.model_id);
  }
  // Energy is unchanged by a host move for a tier model; carbon follows the
  // measured grid intensity.
  const r = engine.estimateImpact({ modelId: 'gpt-6.2-sol', inputTokens: 100, outputTokens: 300, options: { reasoningEffort: 'none', includeEmbodied: false } });
  assert.ok(close(r.carbon.range.lowG, r.energy.range.lowWh * grids.providers.openai_fleet.cif_kgco2e_per_kwh, 1e-9));
});

test('measured context: which models it covers, and where an estimate sits', () => {
  assert.strictEqual(core.providerMeasurementFor({ id: 'gpt-6.2-sol', provider: 'OpenAI' }).id, 'openai-2026-07');
  assert.strictEqual(core.providerMeasurementFor({ model_id: 'gemini-4-argon', provider: 'Google' }).id, 'google-2025');
  assert.strictEqual(core.providerMeasurementFor({ id: 'gemma-4-31b', provider: 'Google' }), null, 'Gemini Apps figures do not cover open Gemma weights');
  assert.strictEqual(core.providerMeasurementFor({ id: 'claude-opus-5-5', provider: 'Anthropic' }), null);
  assert.strictEqual(core.providerMeasurementFor(null), null);

  const at = (modelId, input, output, effort) => core.measuredContext(engine.estimateImpact({ modelId, inputTokens: input, outputTokens: output, options: effort ? { reasoningEffort: effort } : {} }));
  const astra = at('gpt-6-astra', 100, 300);
  assert.strictEqual(astra.position, 'above-p90');
  assert.match(astra.comparison, /unlikely for one chat answer: the hidden-reasoning assumption/);
  // ChatGPT's default for GPT-6.2 Sol is Instant (2026-12-14): typical. At
  // Medium the hidden reasoning puts the top of the range in the upper tail.
  assert.strictEqual(at('gpt-6.2-sol', 100, 300).position, 'typical');
  const sol = at('gpt-6.2-sol', 100, 300, 'standard');
  assert.strictEqual(sol.position, 'upper-tail');
  assert.ok(sol.highOverP90 > 3);
  assert.match(sol.comparison, /read it as a worst case/);
  assert.strictEqual(at('gpt-6.2-sol', 100, 300, 'none').position, 'typical');
  assert.strictEqual(at('gpt-6-luna', 30, 150, 'none').position, 'below-median');
  // A long request without reasoning: no blame on reasoning.
  const long = at('gpt-6.2-sol', 20000, 3000, 'none');
  assert.strictEqual(long.position, 'above-p90');
  assert.doesNotMatch(long.comparison, /reasoning/);
  // A median-only measurement says how far, never "in the range".
  const hydrogen = at('gemini-4-hydrogen', 100, 300);
  assert.strictEqual(hydrogen.position, 'above-median');
  assert.match(hydrogen.comparison, /× the median prompt Google measured in 2025, a fleet older than this model/);
  assert.strictEqual(at('claude-opus-5-5', 100, 300), null);
  // One short verdict for under the grade, in each position.
  assert.strictEqual(sol.verdict, 'OpenAI\'s measured median: 0.33 Wh · this estimate\'s top is likely too high');
  assert.strictEqual(astra.verdict, 'OpenAI\'s measured median: 0.33 Wh · this estimate is likely too high');
  assert.strictEqual(at('gpt-6.2-sol', 100, 300, 'none').verdict, 'OpenAI\'s measured median: 0.33 Wh · this estimate is within what OpenAI measured');
  assert.strictEqual(at('gpt-6-luna', 30, 150, 'none').verdict, 'OpenAI\'s measured median: 0.33 Wh · this estimate is below it');
  assert.strictEqual(long.verdict, 'OpenAI\'s measured median: 0.33 Wh · requests this long are in its largest 10%');
  assert.strictEqual(hydrogen.verdict, 'Google\'s measured median (2025): 0.24 Wh · this estimate is above it');
  for (const c of [sol, astra, long, hydrogen]) {
    assert.ok(c.verdict.length <= 90, c.verdict);
    assert.ok(c.verdict.startsWith(`${c.measurement.shortName}'s measured median`), c.verdict);
  }
  // Published figures are shown as published.
  assert.match(sol.headline, /median 0\.33 Wh · 9 in 10 under 2\.7 Wh · mean 2\.9 Wh/);
  // The context serializes (MCP returns it as JSON).
  assert.strictEqual(JSON.parse(JSON.stringify(sol)).measurement.id, 'openai-2026-07');
  assert.strictEqual(sol.measurement.appliesTo, undefined);
});

test('the explanation carries the measured line and its sources everywhere it is shown', () => {
  const impact = engine.estimateImpact({ modelId: 'gpt-6.2-sol', inputTokens: 100, outputTokens: 300 });
  const why = core.explainImpact(impact, engine);
  assert.match(why.measuredLine, /^OpenAI measured its own ChatGPT and Codex queries \(July 2026\)/);
  assert.ok(why.sources.some((s) => s.url === 'https://cdn.openai.com/pdf/inference-energy-and-water-use.pdf' && s.status === 'fetched'));
  const claude = core.explainImpact(engine.estimateImpact({ modelId: 'claude-sonnet-5-5', inputTokens: 100, outputTokens: 300 }), engine);
  assert.strictEqual(claude.measuredLine, null);
});
