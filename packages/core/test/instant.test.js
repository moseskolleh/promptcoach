'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/index.js');

test('instant arithmetic and percentages evaluate accurately without eval', () => {
  const tip = core.solveInstantQuery('What is 15% of 84.50?');
  assert.ok(tip);
  assert.equal(tip.kind, 'math');
  assert.equal(tip.answer, '12.675');
  assert.match(tip.pillLabel, /^= 12\.675 · no AI needed · 0 Wh$/);

  const euroTip = core.solveInstantQuery('What is 15% of €84.50?');
  assert.ok(euroTip);
  assert.equal(euroTip.answer, '€12.68');

  const expr = core.solveInstantQuery('Calculate (12 + 8) * 3 - 4^2 / 2');
  assert.ok(expr);
  assert.equal(expr.answer, '52');

  // Division by zero or lone numbers never produce bogus answers.
  assert.equal(core.solveInstantQuery('42 / 0'), null);
  assert.equal(core.solveInstantQuery('42'), null);
  assert.equal(core.solveInstantQuery('2 ^ 9999999'), null);
});

test('instant unit conversions handle length, mass, volume, data, speed, and temperature', () => {
  const marathon = core.solveInstantQuery('How many km is 26.2 miles?');
  assert.ok(marathon);
  assert.equal(marathon.kind, 'unit');
  assert.equal(marathon.answer, '42.16 km');
  assert.equal(marathon.pillLabel, '= 42.16 km · no AI needed · 0 Wh');

  const tempC = core.solveInstantQuery('Convert 98.6 F to C');
  assert.ok(tempC);
  assert.equal(tempC.answer, '37 °C');

  const tempF = core.solveInstantQuery('0 celsius in fahrenheit');
  assert.ok(tempF);
  assert.equal(tempF.answer, '32 °F');

  const mass = core.solveInstantQuery('10 kg to lbs');
  assert.ok(mass);
  assert.equal(mass.answer, '22.05 lb');

  const dataSi = core.solveInstantQuery('2.5 gb in mb');
  assert.ok(dataSi);
  assert.equal(dataSi.answer, '2,500 MB');

  const dataIec = core.solveInstantQuery('2.5 gib in mib');
  assert.ok(dataIec);
  assert.equal(dataIec.answer, '2,560 MiB');

  // Incompatible dimensions return null rather than nonsense.
  assert.equal(core.solveInstantQuery('Convert 10 km to kg'), null);
});

test('instant world clock resolves bundled city timezones offline', () => {
  const fixedNow = new Date('2026-10-20T12:00:00Z');
  const tokyo = core.resolveWorldTime('What time is it in Tokyo?', fixedNow);
  assert.ok(tokyo);
  assert.equal(tokyo.kind, 'time');
  assert.match(tokyo.detail, /Asia\/Tokyo/);

  const nyc = core.solveInstantQuery('Current time in New York?');
  assert.ok(nyc);
  assert.equal(nyc.kind, 'time');

  assert.equal(core.resolveWorldTime('What time is it on Mars?', fixedNow), null);
});

test('instant solver ignores real LLM tasks, weather, and code prompts', () => {
  const nonInstant = [
    'Write a Python function that converts miles to km and handles unit tests.',
    "What's the weather forecast in Amsterdam tomorrow?",
    'Summarize the key differences between TypeScript and JavaScript in 3 bullets.',
    'Explain why 2 + 2 equals 4 from Peano axioms in a 500 word essay.'
  ];
  for (const prompt of nonInstant) {
    assert.equal(core.solveInstantQuery(prompt), null, `should not intercept: ${prompt}`);
  }
});

test('fuzz: solveInstantQuery never throws or executes code across 500 adversarial inputs', () => {
  let seed = 0x5eed2026;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };

  globalThis.__epcFuzzCanary = false;
  const adversarial = [
    'globalThis.__epcFuzzCanary = true',
    '(() => { globalThis.__epcFuzzCanary = true; return 1+1; })()',
    'process.exit(1)',
    'require("child_process").execSync("id")',
    'constructor.constructor("globalThis.__epcFuzzCanary=true")()',
    '('.repeat(200) + '1+1' + ')'.repeat(200),
    '9'.repeat(400) + ' + 1',
    '1e308 * 10',
    'NaN + Infinity',
    '__proto__ in km'
  ];

  const alphabet = '0123456789+-*/%^().% abcdefghijklmnopqrstuvwxyz?!=[]{}<>;:\'"`\\';
  for (let i = 0; i < 500; i++) {
    let s;
    if (i < adversarial.length) {
      s = adversarial[i];
    } else {
      const len = Math.floor(rand() * 140);
      let buf = '';
      for (let j = 0; j < len; j++) {
        buf += alphabet[Math.floor(rand() * alphabet.length)];
      }
      s = buf;
    }
    const res = core.solveInstantQuery(s);
    assert.equal(globalThis.__epcFuzzCanary, false, 'parser must never evaluate JS');
    if (res !== null) {
      assert.equal(res.energyWh, 0);
      assert.equal(typeof res.answer, 'string');
      assert.ok(res.answer.length > 0);
      assert.equal(typeof res.pillLabel, 'string');
    }
  }
  delete globalThis.__epcFuzzCanary;
});

test('a query the offline solver answers is priced as a one-line answer if asked of a model', () => {
  const { engine } = core.createDefaultEngine();
  for (const q of ['How many km is 26.2 miles?', 'What is 15% of 84.50?', 'Convert 5 kg to pounds', 'Calculate (12 + 8) * 3']) {
    assert.ok(core.solveInstantQuery(q), q);
    const a = core.analyzePrompt(q);
    assert.equal(a.outputEstimate.estimated, core.INSTANT_ANSWER_TOKENS, q);
    assert.equal(a.outputEstimate.instant, true, q);
    assert.ok(a.outputEstimate.min <= a.outputEstimate.estimated && a.outputEstimate.estimated <= a.outputEstimate.max, q);
  }
  assert.equal(core.INSTANT_ANSWER_TOKENS, 20);
  // The counterfactual shrinks with it: far less than a task-sized answer.
  const conv = core.analyzePrompt('How many km is 26.2 miles?');
  const taskSized = core.estimateOutputTokens(conv.taskTypeRaw, conv.tokens);
  assert.ok(taskSized.estimated > 5 * conv.outputEstimate.estimated);
  const price = (out) => engine.estimateImpact(core.impactRequest({ modelId: 'gpt-6.2-sol', inTokens: conv.tokens, outTokens: out }));
  assert.ok(price(conv.outputEstimate.estimated).energy.wh < price(taskSized.estimated).energy.wh);
  // Anything the solver doesn't answer keeps its task's estimate.
  for (const q of ['Explain why 26.2 miles became the marathon distance', 'Write a poem about 26.2 miles']) {
    assert.equal(core.solveInstantQuery(q), null, q);
    const a = core.analyzePrompt(q);
    assert.equal(a.outputEstimate.instant, undefined, q);
    assert.deepEqual(a.outputEstimate, core.estimateOutputTokens(a.taskTypeRaw, a.tokens, a.outputBudget), q);
  }
});
