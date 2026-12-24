// The presentation layer (PLAN.md Step 13): one palette, one rounding rule,
// one request builder and one set of tip actions for every surface.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = require('../src/index');
const { BUNDLE, targets } = require('../../../scripts/sync-core.js');

const { engine, converters } = core.createDefaultEngine();
const PROMPT = 'Could you please write a detailed essay on the history of the Roman empire? Thank you so much!';

test('one rounding rule: three significant figures, at most three decimals', () => {
  const cases = [
    [0.0523, '0.052'], [0.9996, '1.00'], [1.234, '1.23'], [9.996, '10.0'],
    [16.66, '16.7'], [99.96, '100'], [123.4, '123'], [0, '0.000']
  ];
  for (const [value, text] of cases) assert.strictEqual(core.figure(value), text, `figure(${value})`);
  assert.strictEqual(core.formatWh(999.4), '999 Wh');
  assert.strictEqual(core.formatWh(999.6), '1.00 kWh');
  assert.strictEqual(core.formatWh(1234), '1.23 kWh');
  assert.strictEqual(core.formatMl(0.42), '0.420 mL');
  assert.strictEqual(core.formatMl(1500), '1.50 L');
  assert.strictEqual(core.formatG(0.2314), '0.231 g CO₂e');
  assert.strictEqual(core.formatG(1234), '1.23 kg CO₂e');
  assert.strictEqual(core.formatCif(0.3528), '353 g CO₂e/kWh');
  assert.strictEqual(core.formatCount(12400.4), '12,400');
});

test('relatable figures carry the same technical numbers as the formatters', () => {
  for (const v of [0.0004, 0.052, 0.9, 1.5, 42, 420, 999.7, 4200]) {
    assert.strictEqual(converters.energy(v).secondary, core.formatWh(v), `energy ${v}`);
    assert.strictEqual(converters.water(v).secondary, core.formatMl(v), `water ${v}`);
    assert.strictEqual(converters.carbon(v).secondary, core.formatG(v), `carbon ${v}`);
  }
  assert.strictEqual(converters.energyRange(0.52, 16.7).secondary, '0.520–16.7 Wh');
  assert.strictEqual(converters.energyRange(0.52, null).secondary, '≥ 0.520 Wh');
});

test('the palette covers exactly the grade bands, and a range is a gradient', () => {
  assert.deepStrictEqual(Object.keys(core.GRADE_COLORS).sort(), core.GRADE_BANDS.map((b) => b.grade).sort());
  assert.deepStrictEqual(Object.keys(core.GRADE_DOTS).sort(), Object.keys(core.GRADE_COLORS).sort());
  assert.strictEqual(core.gradeColor('A'), '#10B981');
  assert.strictEqual(core.gradeColor('Z'), null);
  assert.strictEqual(core.gradeDot(null), '⚪');
  assert.strictEqual(core.gradeBackground(null), null);
  assert.strictEqual(core.gradeBackground({ gradeLow: 'B', gradeHigh: 'B' }), core.GRADE_COLORS.B);
  assert.strictEqual(core.gradeBackground({ gradeLow: 'C', gradeHigh: null }), core.GRADE_COLORS.C);
  assert.strictEqual(
    core.gradeBackground({ gradeLow: 'B', gradeHigh: 'E' }),
    `linear-gradient(135deg, ${core.GRADE_COLORS.B}, ${core.GRADE_COLORS.E})`
  );
});

test('an estimate has one chip text: its method and the note', () => {
  for (const m of engine.listModels()) {
    const d = core.describeImpact(core.quickImpact(engine, m.id));
    assert.strictEqual(d.chipText, d.estimated ? `${d.methodChip} · ${d.note.toLowerCase()}` : null, m.id);
    if (d.estimated) {
      assert.match(d.methodChip, /^Estimate · from (similar models|model size)$/, m.id);
      assert.strictEqual(d.note, 'Probably an overestimate', m.id);
      assert.ok(d.noteReason, m.id);
    }
  }
});

test('the likeliest figure and the grades a range covers', () => {
  const sol = engine.estimateImpact({ modelId: 'gpt-6.2-sol', inputTokens: 100, outputTokens: 300, options: { reasoningEffort: 'standard' } });
  const d = core.describeImpact(sol);
  // A range that thinks leads with its geometric centre…
  assert.ok(d.rangeOnly);
  assert.ok(Math.abs(d.likelyWh - Math.sqrt(d.lowWh * d.highWh)) < 1e-12);
  assert.strictEqual(d.likelyText, `most likely about ${core.formatWh(d.likelyWh)}`);
  // …or with the median of the engine's simulated runs, when it has them.
  const dist = engine.estimateDistribution({ modelId: 'gpt-6.2-sol', inputTokens: 100, outputTokens: 300, options: { reasoningEffort: 'standard' } });
  const withDist = core.describeImpact(sol, dist);
  assert.strictEqual(withDist.likelyWh, dist.energy.p50Wh);
  assert.strictEqual(withDist.likelyText, `most likely about ${core.formatWh(dist.energy.p50Wh)}`);
  assert.deepStrictEqual({ ...withDist, likelyWh: 0, likelyText: '' }, { ...d, likelyWh: 0, likelyText: '' });
  // Every grade from the low end's to the high end's.
  const order = ['A', 'B', 'C', 'D', 'E'];
  const span = order.slice(order.indexOf(d.gradeLow), order.indexOf(d.gradeHigh) + 1);
  assert.deepStrictEqual(d.gradeSpan, span);
  assert.strictEqual(d.gradeSpan.length > 1, d.gradeText.includes('–'));
  // A plain estimate leads with the figure it shows; a measured or
  // benchmarked model with its one number.
  const plain = engine.estimateImpact({ modelId: 'gpt-6.2-sol', inputTokens: 100, outputTokens: 300, options: { reasoningEffort: 'none' } });
  assert.strictEqual(core.describeImpact(plain).likelyWh, plain.energy.wh);
  const ref = engine.estimateImpact({ modelId: 'gpt-4o', inputTokens: 100, outputTokens: 300 });
  const refDesc = core.describeImpact(ref);
  assert.strictEqual(refDesc.likelyWh, ref.energy.wh);
  assert.deepStrictEqual(refDesc.gradeSpan, [ref.grade.grade]);
  // A floor has no likeliest value; its grades run to E.
  const floor = engine.estimateImpact({ modelId: 'grok-4.7', inputTokens: 100, outputTokens: 300, options: { multiAgent: true } });
  const floorDesc = core.describeImpact(floor);
  assert.strictEqual(floorDesc.likelyWh, null);
  assert.strictEqual(floorDesc.likelyText, null);
  assert.deepStrictEqual(floorDesc.gradeSpan, order.slice(order.indexOf(floorDesc.gradeLow)));
});

test('impactRequest: the default region, a missing effort and embodied mean the engine defaults', () => {
  const req = core.impactRequest({ modelId: 'claude-opus-5-5', inTokens: 120, outTokens: 400, region: 'default', effort: '' });
  assert.deepStrictEqual(req, {
    modelId: 'claude-opus-5-5',
    inputTokens: 120,
    outputTokens: 400,
    options: {
      taskMultiplier: 1,
      reasoningEffort: undefined,
      // Unknown stays unknown: the engine prices the model's default state.
      thinkingOn: undefined,
      multiAgent: false,
      regionKey: undefined,
      includeEmbodied: true
    }
  });
  const bare = engine.estimateImpact({ modelId: 'claude-opus-5-5', inputTokens: 120, outputTokens: 400 });
  assert.deepStrictEqual(engine.estimateImpact(req), bare);
  // Every input reaches the engine.
  const full = core.impactRequest({
    modelId: 'gpt-6-astra', inTokens: 50, outTokens: 900, taskMultiplier: 1.4,
    effort: 'high', thinkingOn: true, multiAgent: true, region: 'eu-france', embodied: false
  });
  assert.deepStrictEqual(full.options, {
    taskMultiplier: 1.4,
    reasoningEffort: 'high',
    thinkingOn: true,
    multiAgent: true,
    regionKey: 'eu-france',
    includeEmbodied: false
  });
  assert.strictEqual(core.impactOptions({ taskMultiplier: 'x' }).taskMultiplier, 1);
  // thinkingOn passes through as true, false or unknown; never coerced.
  assert.strictEqual(core.impactOptions({ thinkingOn: true }).thinkingOn, true);
  assert.strictEqual(core.impactOptions({ thinkingOn: false }).thinkingOn, false);
  assert.strictEqual(core.impactOptions({}).thinkingOn, undefined);
  assert.strictEqual(core.impactOptions({ thinkingOn: 'yes' }).thinkingOn, undefined);
  // Unsaid, it follows the one effort rule: a picked thinking level means
  // on, "none" (or an alias for it) means off, a said switch stands.
  assert.strictEqual(core.impactOptions({ effort: 'high' }).thinkingOn, true);
  assert.strictEqual(core.impactOptions({ effort: 'medium' }).thinkingOn, true);
  assert.strictEqual(core.impactOptions({ effort: 'none' }).thinkingOn, false);
  assert.strictEqual(core.impactOptions({ effort: 'high', thinkingOn: false }).thinkingOn, false);
  assert.strictEqual(core.impactOptions({ effort: 'banana' }).thinkingOn, undefined);
  assert.strictEqual(core.thinkingFor('xhigh'), true);
  assert.strictEqual(core.thinkingFor(undefined), undefined);
});

test("one effort rule on every path: picking a model's default level prices like picking nothing", () => {
  // The CLI, the MCP server and the pill pass an effort and no switch; the
  // web coach and popup pass both. Either way the default level and no pick agree.
  const cli = require('../bin/ecoprompt.js');
  const { createMcpHandler } = require('../../mcp/src/server.js');
  const mcp = createMcpHandler();
  let checked = 0;
  for (const m of engine.listModels()) {
    const model = engine.getModel(m.id);
    if (model.thinking !== 'optional' || !model.defaultEffort) continue;
    const at = (effort) => engine.estimateImpact(core.impactRequest({ modelId: m.id, inTokens: 100, outTokens: 300, effort }));
    assert.deepStrictEqual(at(model.defaultEffort).energy, at(undefined).energy, m.id);
    const fp = (effort) => mcp.callTool('estimate_footprint', { modelId: m.id, inputTokens: 100, outputTokens: 300, ...(effort ? { reasoningEffort: effort } : {}) }).energy;
    assert.deepStrictEqual(fp(model.defaultEffort), fp(undefined), `mcp ${m.id}`);
    const run = (extra) => JSON.parse(cli.runCli(['Plan a 5 day trip to Lisbon', '--model', m.id, '--json', ...extra]).output).impact.energy;
    assert.deepStrictEqual(run(['--effort', model.defaultEffort]), run([]), `cli ${m.id}`);
    checked += 1;
  }
  assert.ok(checked >= 3, `${checked} optional models with a default`);
});

test('MCP coach_prompt and the CLI --json give the coach\'s tips, with the savings every surface shows', () => {
  const cli = require('../bin/ecoprompt.js');
  const { createMcpHandler } = require('../../mcp/src/server.js');
  const mcp = createMcpHandler();
  const prompt = 'Please could you kindly explain what a black hole is? Thank you so much!';
  const analysis = core.analyzePrompt(prompt);
  const rows = core.coachTips(analysis, {
    engine, modelId: 'claude-opus-5-6', inTokens: analysis.tokens, outTokens: analysis.outputEstimate.estimated,
    taskMultiplier: analysis.energyMultiplier
  }, prompt);
  const want = core.coachTipsData(rows, prompt);
  assert.ok(want.length >= 3);
  assert.deepStrictEqual(mcp.callTool('coach_prompt', { prompt, modelId: 'claude-opus-5-6' }).tips, want);
  const json = JSON.parse(cli.runCli([prompt, '--model', 'claude-opus-5-6', '--json']).output);
  assert.deepStrictEqual(json.tips, want);
  assert.strictEqual(json.analysis.tips, undefined, "the analyzer's fixed priors are left out");
  // The text output lists the same tips, in the same order.
  const text = cli.runCli([prompt, '--model', 'claude-opus-5-6']).output;
  const listed = [...text.matchAll(/^  • ([^:]+):/gm)].map((m) => m[1]).filter((t) => want.some((w) => w.title === t));
  assert.deepStrictEqual(listed, want.slice(0, 3).map((w) => w.title));
  // Each action says what it would do.
  for (const w of want) {
    if (!w.action) continue;
    if (w.action.kind === 'text') assert.ok(w.action.rewrittenPrompt && w.action.rewrittenPrompt !== prompt, w.title);
    if (w.action.kind === 'model') assert.ok(engine.getModel(w.action.modelId), w.title);
    if (w.action.kind === 'effort') assert.ok(core.effortLevel(w.action.effort), w.title);
  }
});

test('MCP and the CLI refuse an effort the model does not offer, naming the ones it does', () => {
  const cli = require('../bin/ecoprompt.js');
  const { createMcpHandler } = require('../../mcp/src/server.js');
  const mcp = createMcpHandler();
  const fable = engine.getModel('claude-fable-5-2');
  // Claude Fable 5.2 can't switch thinking off: "none" is refused, not
  // priced as thinking-off (which neither the web nor the popup shows).
  const problem = core.effortProblem(fable, 'none');
  assert.match(problem, /^Claude Fable 5\.2 has no reasoning effort "none"; it offers .*high \(High, default\)/);
  assert.throws(() => mcp.callTool('estimate_footprint', { modelId: fable.id, inputTokens: 100, outputTokens: 300, reasoningEffort: 'none' }), /has no reasoning effort "none"/);
  assert.throws(() => mcp.callTool('coach_prompt', { prompt: 'Explain tides', modelId: fable.id, reasoningEffort: 'none' }), /has no reasoning effort "none"/);
  assert.throws(() => mcp.callTool('explain_number', { modelId: fable.id, reasoningEffort: 'none' }), /has no reasoning effort "none"/);
  const res = cli.runCli(['Explain tides', '--model', fable.id, '--effort', 'none']);
  assert.strictEqual(res.code, 1);
  assert.match(res.output, /has no reasoning effort "none"/);
  assert.strictEqual(cli.runCli(['Explain tides', '--effort', 'turbo']).code, 1);
  // Every level a model offers is priced as asked, aliases included.
  for (const m of engine.listModels()) {
    const model = engine.getModel(m.id);
    for (const o of core.effortOptions(model)) assert.strictEqual(core.effortProblem(model, o.level), null, `${m.id} ${o.level}`);
  }
  assert.strictEqual(core.effortProblem(engine.getModel('gpt-6.2-sol'), 'medium'), null);
  assert.strictEqual(core.effortProblem(fable, null), null);
  // A model that decides for itself (no catalog default) prices Auto when
  // the effort is left out, so no level is called its default.
  const gemma = engine.getModel('gemma-4-31b');
  assert.strictEqual(core.effortProblem(gemma, 'max'),
    'Gemma 4 31B has no reasoning effort "max"; it offers none (Off), low (Low), standard (Standard), high (High), or leave the effort out for Auto (it decides whether to think, up to Standard)');
  for (const m of engine.listModels()) {
    const model = engine.getModel(m.id);
    if (model.thinking !== 'optional' || model.defaultEffort) continue;
    const text = core.effortProblem(model, 'bogus-level') || core.effortProblem(model, core.effortOptions(model).some((o) => o.level === 'max') ? 'none' : 'max');
    if (text) assert.doesNotMatch(text, /, default\)/, m.id);
  }
  // compare_models takes any level: each model at it where offered, else its default.
  const cmp = mcp.callTool('compare_models', { inputTokens: 100, outputTokens: 300, modelIds: [fable.id, 'gpt-6.2-sol'], reasoningEffort: 'none' });
  const fableRow = cmp.results.find((r) => r.modelId === fable.id);
  assert.strictEqual(fableRow.whText, core.describeImpact(engine.estimateImpact(core.impactRequest({ modelId: fable.id, inTokens: 100, outTokens: 300 }))).whText);
});

test("the CLI's and MCP's model tip prices the switch as their Compare prices that model, at the level asked", () => {
  // --effort high on Claude Fable 5.2 (its default): --compare lists Claude
  // Haiku 5.5 at High, so the tip's saving is Haiku at High too, not Haiku
  // at its own default.
  const cli = require('../bin/ecoprompt.js');
  const { createMcpHandler } = require('../../mcp/src/server.js');
  const mcp = createMcpHandler();
  const prompt = 'What is the capital of France and why is it historically important?';
  const analysis = core.analyzePrompt(prompt);
  const modelTip = (tips) => tips.find((t) => t.action && t.action.kind === 'model') || null;
  let checked = 0;
  for (const modelId of ['claude-fable-5-2', 'claude-opus-5-6', 'gpt-6.2-sol', 'gpt-6.3-astra', 'grok-4.7']) {
    for (const effort of [null, ...core.effortOptions(engine.getModel(modelId)).map((o) => o.level)]) {
      const label = `${modelId} at ${effort || 'no level'}`;
      const json = JSON.parse(cli.runCli([prompt, '--model', modelId, '--compare', '--json', ...(effort ? ['--effort', effort] : [])]).output);
      const tip = modelTip(json.tips);
      const viaMcp = modelTip(mcp.callTool('coach_prompt', { prompt, modelId, ...(effort ? { reasoningEffort: effort } : {}) }).tips);
      assert.deepStrictEqual(viaMcp, tip, label);
      if (!tip) continue;
      // The pair as --compare prices it (and compare_models, which takes
      // the same level): each model at the level where it offers it.
      const cmp = engine.compareModels({
        modelIds: [modelId, tip.action.modelId],
        inputTokens: analysis.tokens,
        outputTokens: analysis.outputEstimate.estimated,
        optionsFor: core.compareOptionsFor({ taskMultiplier: analysis.energyMultiplier, effort })
      });
      const row = (id) => cmp.results.find((r) => r.model.id === id);
      assert.strictEqual(tip.savingPercent, core.savingClaim(row(tip.action.modelId), row(modelId)).percentage, label);
      const listed = json.comparison.results.find((r) => r.id === tip.action.modelId);
      assert.strictEqual(listed.whText, core.describeImpact(row(tip.action.modelId)).whText, label);
      checked += 1;
    }
  }
  assert.ok(checked >= 10, `${checked} tips checked`);
  const fableAt = (extra) => modelTip(JSON.parse(cli.runCli([prompt, '--model', 'claude-fable-5-2', '--json', ...extra]).output).tips);
  const atHigh = fableAt(['--effort', 'high']);
  const atDefault = fableAt([]);
  assert.strictEqual(atHigh.action.modelId, 'claude-haiku-5-5');
  assert.strictEqual(atDefault.action.modelId, 'claude-haiku-5-5');
  assert.ok(atHigh.savingPercent < atDefault.savingPercent, `Haiku kept at High saves less (${atHigh.savingPercent}% vs ${atDefault.savingPercent}%)`);
  assert.match(cli.runCli([prompt, '--model', 'claude-fable-5-2', '--effort', 'high']).output, new RegExp(`Claude Haiku 5\\.5 uses at least ${atHigh.savingPercent}% less`));
});

test('the CLI help and the MCP coach_prompt schema say a level given is carried even when it is the model default', () => {
  // Unlike the web's and the popup's default segment or option, an
  // explicit --effort / reasoningEffort is a pick: Fable at High (its
  // default) prices Haiku at High in the tip. The help says so.
  const cli = require('../bin/ecoprompt.js');
  const { createMcpHandler } = require('../../mcp/src/server.js');
  const help = cli.runCli(['--help']);
  assert.strictEqual(help.code, 0);
  assert.match(help.output, /--effort <level>/);
  assert.match(help.output, /always carried,\s+even when it is the model's default/);
  assert.match(help.output, /On the web and in the popup, leaving the default picked prices\s+every other model at its own default/);
  const tool = createMcpHandler().TOOLS.find((t) => t.name === 'coach_prompt');
  assert.match(tool.inputSchema.properties.reasoningEffort.description, /always carried, even when it is this model's default/);
});

test('every model list orders providers A to Z, case ignored, each in catalog order', () => {
  const models = engine.listModels();
  const groups = core.providerGroups(models);
  const names = groups.map(([p]) => p);
  assert.deepStrictEqual(names, [...new Set(models.map((m) => m.provider))].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
  // "xAI" sits among the X's, not after "Z.ai".
  assert.ok(names.indexOf('xAI') < names.indexOf('Z.ai'), names.join(', '));
  for (const [provider, list] of groups) {
    assert.deepStrictEqual(list.map((m) => m.id), models.filter((m) => m.provider === provider).map((m) => m.id));
  }
  assert.deepStrictEqual(core.providerGroups([]), []);
});

test('effortFor: a level carries over only where the model offers it, and its default reads as no pick', () => {
  for (const m of engine.listModels({ includeReference: true })) {
    const model = engine.getModel(m.id);
    for (const o of core.effortOptions(model)) {
      const kept = core.effortFor(model, o.level);
      const at = (effort) => engine.estimateImpact(core.impactRequest({ modelId: m.id, inTokens: 100, outTokens: 300, effort }));
      if (kept === null) assert.deepStrictEqual(at(o.level).energy, at(undefined).energy, `${m.id} ${o.level}`);
      else assert.strictEqual(kept, o.level, `${m.id} ${o.level}`);
    }
  }
  const gemma = engine.getModel('gemma-4-26b-a4b');
  assert.strictEqual(core.effortFor(gemma, 'xhigh'), null, 'not offered');
  assert.strictEqual(core.effortFor(engine.getModel('gpt-6.2-sol'), 'none'), null, "Sol's default");
  assert.strictEqual(core.effortFor(engine.getModel('gpt-6.2-sol'), 'high'), 'high');
  assert.strictEqual(core.effortFor(null, 'high'), null);
  assert.strictEqual(core.effortFor(gemma, null), null);
});

test('a model switch is priced at the effort it leaves the new model on', () => {
  // Claude Opus 5.6 at Extra high: a model without that level is priced at
  // its own default, as the coach leaves it after the switch.
  const analysis = core.analyzePrompt(PROMPT);
  const ctx = {
    engine, modelId: 'claude-opus-5-6', inTokens: analysis.tokens, outTokens: analysis.outputEstimate.estimated,
    taskMultiplier: analysis.energyMultiplier, effort: 'xhigh'
  };
  const greener = core.greenerModel(engine, ctx);
  assert.ok(greener, 'a greener model');
  const kept = core.effortFor(engine.getModel(greener.model.id), 'xhigh');
  const after = engine.estimateImpact(core.impactRequest({ ...ctx, modelId: greener.model.id, effort: kept || undefined }));
  const before = engine.estimateImpact(core.impactRequest(ctx));
  assert.deepStrictEqual(greener.claim, core.savingClaim(after, before));
  // Tapping the default and picking nothing offer the same switch.
  const sol = { ...ctx, modelId: 'gpt-6.2-sol', effort: undefined };
  assert.deepStrictEqual(core.greenerModel(engine, { ...sol, effort: 'none' }), core.greenerModel(engine, sol));
});

test('a kept level (carriedEffort) prices a switch as the surface will price the new model', () => {
  // The pill prices every model at the saved setting where it offers it;
  // the popup and the web keep the picked level the same way. Claude Fable
  // 5.2's default is High, so a setting of High prices it as no pick, but
  // after a switch to Claude Haiku 5.5 the setting puts Haiku at High too.
  const analysis = core.analyzePrompt('Write a detailed essay about the French revolution');
  const base = { engine, inTokens: analysis.tokens, outTokens: analysis.outputEstimate.estimated, taskMultiplier: analysis.energyMultiplier };
  let checked = 0;
  for (const setting of ['none', 'low', 'standard', 'high', 'xhigh', 'max']) {
    const kept = (id) => core.effortFor(engine.getModel(id), setting) || undefined;
    for (const modelId of ['claude-fable-5-2', 'claude-opus-5-6', 'gpt-6.2-sol', 'gpt-6.3-astra', 'grok-4.7', 'gemini-helium']) {
      const ctx = { ...base, modelId, effort: kept(modelId), carriedEffort: setting };
      const greener = core.greenerModel(engine, ctx);
      if (!greener) continue;
      const before = engine.estimateImpact(core.impactRequest(ctx));
      const after = engine.estimateImpact(core.impactRequest({ ...ctx, modelId: greener.model.id, effort: kept(greener.model.id) }));
      assert.deepStrictEqual(greener.claim, core.savingClaim(after, before), `${modelId} at ${setting} → ${greener.model.id}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 10, `${checked} switches checked`);
  const fable = { ...base, modelId: 'claude-fable-5-2', effort: core.effortFor(engine.getModel('claude-fable-5-2'), 'high') || undefined };
  const kept = core.greenerModel(engine, { ...fable, carriedEffort: 'high' });
  const dropped = core.greenerModel(engine, fable);
  assert.strictEqual(kept.model.id, 'claude-haiku-5-5');
  assert.strictEqual(dropped.model.id, 'claude-haiku-5-5');
  assert.ok(kept.claim.percentage < dropped.claim.percentage, 'Haiku kept at High saves less than Haiku at its default');
});

test("Compare prices each model at the effort it offers, as the coach's model tip does", () => {
  // Opus 5.6 at Max with the Roman Empire essay: the tip's suggested model
  // and the Compare row for it are the same estimate, so their saving agrees.
  const analysis = core.analyzePrompt(PROMPT);
  let checked = 0;
  for (const modelId of ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6', 'gpt-6.3-astra']) {
    for (const effort of core.effortOptions(engine.getModel(modelId)).map((o) => o.level)) {
      const inputs = {
        modelId, inTokens: analysis.tokens, outTokens: analysis.outputEstimate.estimated,
        taskMultiplier: analysis.energyMultiplier, ...{ effort: core.effortFor(engine.getModel(modelId), effort) || undefined }
      };
      inputs.thinkingOn = inputs.effort ? inputs.effort !== 'none' : undefined;
      const greener = core.greenerModel(engine, inputs);
      if (!greener) continue;
      const cmp = engine.compareModels({
        modelIds: [modelId, greener.model.id],
        inputTokens: inputs.inTokens,
        outputTokens: inputs.outTokens,
        optionsFor: core.compareOptionsFor(inputs)
      });
      const row = (id) => cmp.results.find((r) => r.model.id === id);
      assert.deepStrictEqual(core.savingClaim(row(greener.model.id), row(modelId)), greener.claim, `${modelId} ${effort} → ${greener.model.id}`);
      // The coach's own row is the coach's own estimate.
      assert.deepStrictEqual(row(modelId).energy, engine.estimateImpact(core.impactRequest(inputs)).energy, `${modelId} ${effort}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 8, `${checked} tips checked`);
  // A level a model doesn't offer prices it at its own default.
  const gemma = engine.getModel('gemma-4-26b-a4b');
  const atMax = core.compareOptionsFor({ effort: 'max' })(gemma);
  assert.strictEqual(atMax.reasoningEffort, core.effortFor(gemma, 'max') || undefined);
  assert.deepStrictEqual(
    engine.estimateImpact({ modelId: gemma.id, inputTokens: 100, outputTokens: 300, options: atMax }).energy,
    engine.estimateImpact(core.impactRequest({ modelId: gemma.id, inTokens: 100, outTokens: 300 })).energy
  );
});

test('quick grades are each model at the quick query, at the effort picking it would leave it on', () => {
  const models = engine.listModels();
  for (const level of ['none', 'low', 'xhigh', 'max']) {
    const grades = core.quickGrades(engine, models, { effort: level });
    assert.deepStrictEqual(Object.keys(grades), models.map((m) => m.id));
    for (const m of models) {
      // The level where the model offers it (a picked thinking level
      // switches thinking on), else the model's own default: what the
      // popup leaves the model on when it is picked.
      const kept = core.effortFor(engine.getModel(m.id), level);
      const impact = engine.estimateImpact(kept
        ? { modelId: m.id, inputTokens: 100, outputTokens: 300, options: { reasoningEffort: kept, thinkingOn: kept !== 'none' } }
        : { modelId: m.id, inputTokens: 100, outputTokens: 300 });
      assert.deepStrictEqual(grades[m.id], core.describeImpact(impact), `${m.id} ${level}`);
    }
  }
  assert.strictEqual(core.quickGrades(engine, [{ id: 'no-such-model' }])['no-such-model'], null);
});

test('tip actions: trim, an output budget, and a greener model the ranges support', () => {
  const analysis = core.analyzePrompt(PROMPT);
  const ctx = {
    engine,
    modelId: 'claude-opus-5-5',
    inTokens: analysis.tokens,
    outTokens: analysis.outputEstimate.estimated,
    taskMultiplier: analysis.energyMultiplier
  };
  const byKind = Object.fromEntries(analysis.tips.map((t) => [t.kind, core.tipAction(t, ctx)]));

  assert.strictEqual(byKind.polite_words.kind, 'text');
  assert.strictEqual(byKind.polite_words.apply(PROMPT), core.generateOptimizedPrompt(PROMPT));

  assert.strictEqual(byKind.output_budget.kind, 'text');
  assert.strictEqual(byKind.output_budget.apply('Explain tides'), 'Explain tides. Answer in ≤100 words.');
  assert.strictEqual(core.withWordBudget('Explain tides? '), 'Explain tides? Answer in ≤100 words.');
  assert.strictEqual(core.withWordBudget(''), 'Answer in ≤100 words.');

  const sw = byKind.model;
  assert.strictEqual(sw.kind, 'model');
  assert.notStrictEqual(sw.model.sizeClass, 'Nano');
  assert.notStrictEqual(sw.model.id, ctx.modelId);
  assert.strictEqual(sw.claim.claim, 'percent');
  assert.ok(sw.claim.percentage >= core.SWITCH_MIN_PERCENT);
  assert.match(sw.label, new RegExp(`^🔁 Switch to ${sw.model.name} \\((at least \\d+% less|−\\d+%)\\)$`));
  assert.strictEqual(sw.toast, `🔁 Switched to ${sw.model.name} — ${core.savingPhrase(sw.claim)} on this prompt`);

  // The greenest model is offered nothing; advice-only tips have no action.
  const best = core.greenerModel(engine, ctx).model.id;
  assert.strictEqual(core.tipAction({ kind: 'model' }, { ...ctx, modelId: best }), null);
  assert.strictEqual(core.tipAction({ kind: 'model' }), null);
  assert.strictEqual(core.tipAction({ kind: 'something_else' }, ctx), null);
});

const LISBON = 'Can you help me plan a 5 day trip to Lisbon? I like food, history and walking.';
function tipsFor(text, modelId, extra = {}) {
  const analysis = core.analyzePrompt(text);
  const ctx = {
    engine, modelId, inTokens: analysis.tokens, outTokens: analysis.outputEstimate.estimated,
    taskMultiplier: analysis.energyMultiplier, taskTypeRaw: analysis.taskTypeRaw, ...extra
  };
  return { ctx, rows: core.coachTips(analysis, ctx, text) };
}

test('the effort tip: offered when hidden thinking is most of the estimate, worded on the top of the range', () => {
  const { ctx, rows } = tipsFor(LISBON, 'gpt-6.2-sol', { effort: 'standard', thinkingOn: true });
  const row = rows.find((r) => r.tip.kind === 'effort');
  assert.ok(row, 'an effort row');
  // ChatGPT's Instant: thinking off, in the provider's own word.
  assert.deepStrictEqual(
    { kind: row.action.kind, targetEffort: row.action.targetEffort, label: row.action.label },
    { kind: 'effort', targetEffort: 'none', label: 'Use Instant' }
  );
  const before = engine.estimateImpact(core.impactRequest(ctx));
  const after = engine.estimateImpact(core.impactRequest({ ...ctx, effort: 'none', thinkingOn: false }));
  const beforeTop = core.describeImpact(before).highWh;
  const afterTop = core.describeImpact(after).highWh;
  const share = core.energySplit(before).share.thinking;
  assert.ok(share >= core.EFFORT_TIP_MIN_SHARE);
  assert.strictEqual(row.tip.description,
    `Hidden thinking is about ${Math.round(share * 100)}% of this estimate. ` +
    `Instant (no thinking) caps this at ${core.formatWh(afterTop)} instead of ${core.formatWh(beforeTop)}.`);
  // Its saving is the cut in the top of the range, and it ranks by it.
  assert.strictEqual(row.savingPercent, Math.round((1 - afterTop / beforeTop) * 100));
  assert.strictEqual(row.computed, true);
  assert.strictEqual(row.impact, `The top of the range falls ${row.savingPercent}% on this prompt`);
  assert.strictEqual(row.priority, 'high');
  assert.strictEqual(rows[0], row, 'the largest saving leads');
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i - 1].savingPercent >= rows[i].savingPercent);
  // The banner says the same thing.
  const banner = core.rightSizeSuggestion(ctx);
  assert.strictEqual(banner.kind, 'effort');
  assert.strictEqual(banner.targetEffort, row.action.targetEffort);
  assert.ok(row.tip.description.endsWith(banner.headline));

  // A model that always thinks is offered its least effort, by its provider's name.
  const opus = tipsFor(LISBON, 'claude-opus-5-5').rows.find((r) => r.tip.kind === 'effort');
  assert.strictEqual(opus.action.targetEffort, 'low');
  assert.strictEqual(opus.action.label, 'Use Low');
  assert.strictEqual(opus.tip.title, 'Lower the reasoning effort');
  assert.match(opus.tip.description, /Low effort caps this at [\d.]+ Wh instead of [\d.]+ Wh\.$/);
  // An optional model with no provider vocabulary: "Off", worded plainly.
  const flash = tipsFor(LISBON, 'deepseek-v4.1-flash').rows.find((r) => r.tip.kind === 'effort');
  if (flash && core.effortOptions(engine.getModel('deepseek-v4.1-flash')).find((o) => o.level === 'none').label === 'Off') {
    assert.strictEqual(flash.action.label, 'Turn thinking off');
    assert.match(flash.tip.description, /Turning thinking off caps this at/);
  }

  // Nothing lower to offer, nothing to think, a floor, or no model needed: no effort row.
  for (const [modelId, extra, text] of [
    ['gpt-6.2-sol', { effort: 'none', thinkingOn: false }, LISBON],
    ['gpt-4o', {}, LISBON],
    ['claude-opus-5-5', { effort: 'low' }, LISBON],
    ['grok-4.7', { effort: 'high', multiAgent: true }, LISBON],
    ['gpt-6.2-sol', {}, 'How many km is 26.2 miles?']
  ]) {
    assert.ok(!tipsFor(text, modelId, extra).rows.some((r) => r.tip.kind === 'effort'), `${modelId} ${JSON.stringify(extra)} ${text}`);
  }
});

test('the effort rule both ways: offered exactly when thinking is >= 30% or the top falls >= 30%', () => {
  const C = core;
  let offered = 0;
  for (const m of engine.listModels()) {
    const model = engine.getModel(m.id);
    const options = C.effortOptions(model);
    for (const effort of [undefined, ...options.map((o) => o.level)]) {
      for (const [inTokens, outTokens] of [[40, 300], [600, 1200]]) {
        const inputs = { modelId: m.id, inTokens, outTokens, effort, thinkingOn: effort ? effort !== 'none' : undefined };
        const s = C.effortSuggestion(engine, inputs);
        const label = `${m.id} ${effort} ${inTokens}/${outTokens}`;
        const active = C.effortLevel(effort) || model.defaultEffort || 'standard';
        const target = model.thinking === 'optional' ? 'none' : (options[0] && options[0].level);
        const lower = options.length > 1 && C.EFFORT_LEVELS[target].rank < C.EFFORT_LEVELS[active].rank;
        if (!lower) {
          assert.strictEqual(s, null, label);
          continue;
        }
        const before = engine.estimateImpact(C.impactRequest(inputs));
        const after = engine.estimateImpact(C.impactRequest({ ...inputs, effort: target, thinkingOn: target !== 'none' }));
        const cut = 1 - C.describeImpact(after).highWh / C.describeImpact(before).highWh;
        const share = C.energySplit(before).share.thinking;
        const want = cut > 0 && (share >= 0.3 || cut >= 0.3);
        assert.strictEqual(!!s, want, `${label}: share ${share.toFixed(2)} cut ${cut.toFixed(2)}`);
        if (s) {
          offered += 1;
          assert.strictEqual(s.targetEffort, target, label);
          assert.strictEqual(s.topCutPercent, Math.min(99, Math.round(cut * 100)), label);
        }
      }
    }
  }
  assert.ok(offered > 10, `offered on ${offered} cases`);
});

test("the effort tip names a level as the effort control does: \"Low effort\", but a named mode alone (\"Fast\")", () => {
  const analysis = core.analyzePrompt('Write a detailed essay about the French revolution');
  const tip = (modelId, effort) => core.effortSuggestion(engine, {
    modelId, inTokens: analysis.tokens, outTokens: analysis.outputEstimate.estimated, taskMultiplier: analysis.energyMultiplier, effort
  });
  // Grok's levels are its app's modes: "Fast", never "Fast effort".
  assert.match(tip('grok-4.7', 'high').sentence, /^Fast caps this at /);
  assert.strictEqual(tip('grok-4.7', 'high').actionLabel, 'Use Fast');
  assert.match(tip('claude-opus-5-6', 'max').sentence, /^Low effort caps this at /);
  assert.match(tip('gpt-6.2-sol', 'max').sentence, /^Instant \(no thinking\) caps this at /);
  assert.strictEqual(core.effortPhrase('High', 'high'), 'High effort');
  assert.strictEqual(core.effortPhrase('Expert', 'high'), 'Expert');
  assert.strictEqual(core.effortPhrase('Thinking', 'standard'), 'Thinking');
  assert.strictEqual(core.effortPhrase('Off', 'none'), 'Thinking off');
  assert.strictEqual(core.effortPhrase('Instant', 'none'), 'Instant');
  // Compare names a carried level for every model: the shared level, and
  // the coach model's own word for it where that differs.
  assert.strictEqual(core.sharedEffortPhrase(engine.getModel('grok-4.7'), 'low'), 'Low effort (Fast on Grok 4.7)');
  assert.strictEqual(core.sharedEffortPhrase(engine.getModel('gpt-6.2-sol'), 'low'), 'Low effort (Light on GPT-6.2 Sol)');
  assert.strictEqual(core.sharedEffortPhrase(engine.getModel('claude-opus-5-6'), 'max'), 'Max effort');
  assert.strictEqual(core.sharedEffortPhrase(engine.getModel('gemma-4-26b-a4b'), 'none'), 'Thinking off');
  assert.strictEqual(core.sharedEffortPhrase(null, 'high'), 'High effort');
  for (const m of engine.listModels()) {
    for (const o of core.effortOptions(engine.getModel(m.id))) {
      assert.match(core.sharedEffortPhrase(engine.getModel(m.id), o.level), /^(Thinking off|(Low|Standard|High|Extra high|Max) effort)( \(.+ on .+\))?$/, `${m.id} ${o.level}`);
    }
  }
  // Every level any model offers reads either way, never "Fast effort".
  for (const m of engine.listModels()) {
    for (const o of core.effortOptions(engine.getModel(m.id))) {
      assert.doesNotMatch(core.effortPhrase(o.label, o.level), /^(Fast|Expert|Thinking|Instant|Non-think|Deepthink) effort$/i, `${m.id} ${o.level}`);
    }
  }
});

test('the output-budget tip says where the energy goes when thinking outweighs the answer; minor rows are marked', () => {
  // An explicit effort, so a catalog default can't move the split.
  const { ctx, rows } = tipsFor(LISBON, 'gpt-6.2-sol', { effort: 'standard' });
  const before = engine.estimateImpact(core.impactRequest(ctx));
  const split = core.energySplit(before);
  assert.ok(split.thinkingWh > split.outputWh);
  const shares = Object.values(split.share).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(shares - 1) < 1e-9);
  const budget = rows.find((r) => r.tip.kind === 'output_budget');
  assert.match(budget.tip.description,
    new RegExp(`^The visible answer is ${Math.round(split.share.output * 100)}% of this estimate; capping it saves about ${budget.savingPercent}%`));
  assert.doesNotMatch(budget.tip.description, /dominate/);
  // A long-answer request and an answer already capped say the same.
  for (const [text, kind] of [['Explain the history of Lisbon in 2000 words.', 'output_budget_long'], ['Explain the history of Lisbon in 50 words.', 'output_budget_ok']]) {
    const r = tipsFor(text, 'gpt-6.2-sol', { effort: 'high', thinkingOn: true }).rows.find((x) => x.tip.kind === kind);
    assert.ok(r, kind);
    assert.match(r.tip.description, /The visible answer is \d+% of this estimate/, kind);
    assert.doesNotMatch(r.tip.description, /dominate/, kind);
  }
  // Without hidden thinking the analyzer's own words stand.
  const plain = tipsFor(LISBON, 'gpt-4o').rows.find((r) => r.tip.kind === 'output_budget');
  assert.strictEqual(plain.tip.description, core.analyzePrompt(LISBON).tips.find((t) => t.kind === 'output_budget').description);
  // Under 1% is minor; everything else is not.
  for (const r of rows) assert.strictEqual(r.minor, r.savingPercent < 1, r.tip.kind);
  assert.ok(rows.some((r) => r.minor), 'the courtesy trim saves under 1% here');
});

test('no tip makes a prompt cost more; a prompt this device answers gets no model, effort or length advice', () => {
  const answered = ['12% of 250', 'Convert 100 F to C', '3 feet in cm'];
  for (const text of answered) {
    const analysis = core.analyzePrompt(text);
    assert.strictEqual(analysis.outputEstimate.instant, true, text);
    assert.strictEqual(core.needsNoModel(analysis), true, text);
    // "Answer in ≤100 words" would stop the solver answering it.
    assert.ok(!analysis.tips.some((t) => /^output_budget|^model$/.test(t.kind)), `${text}: ${analysis.tips.map((t) => t.kind)}`);
  }
  assert.strictEqual(core.needsNoModel(core.analyzePrompt('How many km is 26.2 miles?')), true, 'special query');
  assert.strictEqual(core.needsNoModel(core.analyzePrompt(LISBON)), false);
  assert.strictEqual(core.needsNoModel(null), false);

  for (const modelId of ['claude-sonnet-5-6', 'gpt-6.2-sol', 'gemini-3.5-flash-lite', 'deepseek-v4.1-flash', 'claude-fable-5-2']) {
    for (const effort of [undefined, 'high']) {
      for (const text of [...answered, 'Please convert 100 F to C, thanks!', LISBON, PROMPT]) {
        const extra = effort ? { effort } : {};
        const { ctx, rows } = tipsFor(text, modelId, extra);
        const label = `${modelId} ${effort} ${text}`;
        const before = engine.estimateImpact(core.impactRequest(ctx));
        for (const row of rows) {
          if (!row.action || row.action.kind !== 'text') continue;
          const rewritten = core.analyzePrompt(row.action.apply(text));
          const after = engine.estimateImpact(core.impactRequest({
            ...ctx, inTokens: rewritten.tokens, outTokens: rewritten.outputEstimate.estimated, taskMultiplier: rewritten.energyMultiplier
          }));
          assert.ok(after.energy.wh <= before.energy.wh * (1 + 1e-9), `${label}: ${row.tip.kind} raises the estimate`);
        }
        if (answered.includes(text)) {
          assert.ok(!rows.some((r) => r.tip.kind === 'model' || r.tip.kind === 'effort'), label);
          assert.strictEqual(core.rightSizeSuggestion({ ...ctx, noModel: true }), null, label);
        }
      }
    }
  }
});

test('saving phrases and the change note', () => {
  assert.strictEqual(core.savingPercent({ percentage: 57, atLeast: false }), '57%');
  assert.strictEqual(core.savingPhrase({ percentage: 54, atLeast: true }), 'at least 54% less energy');
  const long = core.analyzePrompt(PROMPT);
  const short = core.analyzePrompt(core.generateOptimizedPrompt(PROMPT));
  const price = (a) => engine.estimateImpact(core.impactRequest({
    modelId: 'claude-haiku-5-5', inTokens: a.tokens, outTokens: 300, taskMultiplier: a.energyMultiplier
  }));
  const before = price(long);
  const after = price(short);
  assert.ok(after.energy.wh < before.energy.wh);
  const pct = Math.round((1 - after.energy.wh / before.energy.wh) * 100);
  assert.ok(core.changeNote(before, after).startsWith(pct > 0 ? ` — ${pct}% less energy` : ''));
  assert.strictEqual(core.changeNote(after, before), '');
  assert.strictEqual(core.changeNote(null, after), '');
});

test('the bundle carries the presentation layer, and its figures work without require', () => {
  const context = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(targets[0], BUNDLE), 'utf8'), context);
  const Core = context.EcoPromptCore;
  const { converters: conv } = Core.createBundledEngine();
  assert.strictEqual(Core.gradeColor('E'), core.GRADE_COLORS.E);
  assert.strictEqual(conv.energy(16.66).secondary, '16.7 Wh');
  assert.strictEqual(conv.energyRange(0.52, null).secondary, '≥ 0.520 Wh');
  // Compare's one-unit labelling ships on the bundled converters too.
  const { engine: bundled } = Core.createBundledEngine();
  const pair = ['gpt-4o', 'gpt-4o-mini'].map((id) => bundled.estimateImpact({ modelId: id, inputTokens: 100, outputTokens: 300 }));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(conv.forImpacts(pair))), converters.forImpacts(pair.map((p) => engine.estimateImpact({ modelId: p.model.id, inputTokens: 100, outputTokens: 300 }))));
  const tip = Core.tipAction({ kind: 'polite_words' }, null);
  assert.strictEqual(tip.apply(PROMPT), core.generateOptimizedPrompt(PROMPT));
});
