// Reasoning-token study harness (docs/REASONING-TOKEN-STUDY.md): planning,
// the provider adapters against fake clients, resume, and the summary that
// sets observations beside the engine's assumed range. No network.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const study = require('../../../scripts/reasoning-token-study.js');
const core = require('../src/index');

const { engine } = core.createDefaultEngine();

test('the prompt set: eight strata of five self-contained prompts, unique ids', () => {
  const prompts = study.loadPrompts();
  assert.strictEqual(prompts.length, 40);
  assert.strictEqual(new Set(prompts.map((p) => p.id)).size, 40);
  const strata = new Map();
  for (const p of prompts) strata.set(p.stratum, (strata.get(p.stratum) || 0) + 1);
  assert.strictEqual(strata.size, 8);
  for (const [s, n] of strata) assert.strictEqual(n, 5, s);
  assert.throws(() => study.loadPrompts(['nope']), /unknown stratum "nope"/);
});

test('planning: models × efforts × prompts × repeats, with each provider\'s effort words', () => {
  const opts = study.parseArgs(['plan', '--models', 'claude-opus-5-5,gpt-6.1-sol', '--efforts', 'default,standard', '--strata', 'instant', '--repeats', '2']);
  const calls = study.planCalls(opts, engine);
  assert.strictEqual(calls.length, 2 * 2 * 5 * 2);
  const opus = calls.find((c) => c.modelId === 'claude-opus-5-5' && c.effort === 'standard');
  assert.strictEqual(opus.apiEffort, 'medium');
  assert.strictEqual(calls.find((c) => c.effort === 'default').apiEffort, null);
  // Unknown or unsupported choices are refused before anything is sent.
  assert.throws(() => study.parseArgs(['plan', '--efforts', 'turbo']), /unknown effort "turbo"/);
  assert.throws(() => study.planCalls(study.parseArgs(['plan', '--models', 'gemini-3.8-flash', '--efforts', 'max']), engine), /Google has no "max" effort/);
  assert.throws(() => study.planCalls(study.parseArgs(['plan', '--models', 'kimi-k3']), engine), /no adapter for provider Moonshot AI/);
  assert.throws(() => study.planCalls(study.parseArgs(['plan', '--models', 'gpt-9']), engine), /unknown model id "gpt-9"/);
  // --api-id maps a catalog id to the provider's own id.
  const mapped = study.planCalls(study.parseArgs(['plan', '--models', 'gemini-4-argon', '--strata', 'instant', '--api-id', 'gemini-4-argon=gemini-4-argon-preview']), engine);
  assert.strictEqual(mapped[0].apiId, 'gemini-4-argon-preview');
  assert.ok(study.expectedOutputTokens(calls, engine) > 0);
});

test('adapters send the documented request shape and read the documented usage fields', async () => {
  const seen = {};
  const clients = {
    Anthropic: { messages: { create: async (p) => { seen.Anthropic = p; return { stop_reason: 'end_turn', usage: { input_tokens: 20, output_tokens: 900, output_tokens_details: { thinking_tokens: 840 } } }; } } },
    OpenAI: { responses: { create: async (p) => { seen.OpenAI = p; return { status: 'completed', incomplete_details: null, usage: { input_tokens: 18, output_tokens: 500, output_tokens_details: { reasoning_tokens: 448 } } }; } } },
    Google: { models: { generateContent: async (p) => { seen.Google = p; return { candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 19, candidatesTokenCount: 40 } }; } } }
  };
  const a = await study.PROVIDERS.Anthropic.call(clients.Anthropic, { apiId: 'claude-opus-5-5', prompt: 'hi', effort: 'medium', maxTokens: 1000 });
  assert.deepStrictEqual(seen.Anthropic.thinking, { type: 'adaptive' });
  assert.deepStrictEqual(seen.Anthropic.output_config, { effort: 'medium' });
  assert.strictEqual(seen.Anthropic.fallbacks, undefined, 'a fallback would measure another model');
  assert.deepStrictEqual(a, { inputTokens: 20, outputTokens: 900, thinkingTokens: 840, stopReason: 'end_turn' });

  const o = await study.PROVIDERS.OpenAI.call(clients.OpenAI, { apiId: 'gpt-6.1-sol', prompt: 'hi', effort: 'high', maxTokens: 1000 });
  assert.deepStrictEqual(seen.OpenAI.reasoning, { effort: 'high' });
  assert.strictEqual(seen.OpenAI.max_output_tokens, 1000);
  assert.strictEqual(o.thinkingTokens, 448);

  // Gemini leaves a zero thoughtsTokenCount out: that is 0, not unknown.
  const g = await study.PROVIDERS.Google.call(clients.Google, { apiId: 'gemini-3.8-flash', prompt: 'hi', effort: 'LOW', maxTokens: 1000 });
  assert.deepStrictEqual(seen.Google.config.thinkingConfig, { thinkingLevel: 'LOW' });
  assert.deepStrictEqual(g, { inputTokens: 19, outputTokens: 40, thinkingTokens: 0, stopReason: 'STOP' });

  // An Anthropic or OpenAI response without the breakdown is "missing", never 0.
  const bare = await study.PROVIDERS.Anthropic.call({ messages: { create: async () => ({ stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 50 } }) } }, { apiId: 'x', prompt: 'hi', effort: null, maxTokens: 10 });
  assert.strictEqual(bare.thinkingTokens, undefined);
});

test('a run appends counts only, resumes where it stopped, and retries errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reasoning-study-'));
  const out = path.join(dir, 'results.jsonl');
  const calls = study.planCalls(study.parseArgs(['run', '--models', 'claude-haiku-5-5', '--strata', 'instant']), engine);
  let n = 0;
  const flaky = { messages: { create: async () => {
    n++;
    if (n === 2) throw new Error('overloaded');
    if (n === 3) return { stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 30 } };
    return { stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 130, output_tokens_details: { thinking_tokens: 100 } } };
  } } };
  await study.runCalls({ calls, clients: { Anthropic: flaky }, out, concurrency: 1 });
  let lines = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines.length, 5);
  assert.ok(lines.every((r) => !('prompt' in r) && !('text' in r)), 'no prompt or reply text is written');
  assert.strictEqual(lines.filter((r) => r.error).length, 1);
  const missing = lines.find((r) => r.thinkingFieldMissing);
  assert.strictEqual(missing.thinkingTokens, null);
  assert.strictEqual(missing.visibleTokens, null);
  assert.strictEqual(lines.find((r) => r.thinkingTokens === 100).visibleTokens, 30);

  // Resume: only the errored call is sent again.
  const again = await study.runCalls({ calls, clients: { Anthropic: flaky }, out, concurrency: 1 });
  assert.strictEqual(again.sent, 1);
  lines = fs.readFileSync(out, 'utf8').trim().split('\n');
  assert.strictEqual(lines.length, 6);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the summary sets observed quantiles beside the engine range and says which way it errs', () => {
  const rec = (thinking, stratum = 'instant') => ({ modelId: 'gpt-6.1-sol', effort: 'default', stratum, inputTokens: 10, outputTokens: thinking + 30, thinkingTokens: thinking, visibleTokens: 30, stopReason: 'completed' });
  const records = [rec(0), rec(40), rec(80), rec(120), rec(200), { ...rec(0), thinkingTokens: null, thinkingFieldMissing: true }, { modelId: 'gpt-6.1-sol', effort: 'default', stratum: 'instant', error: 'boom' }];
  const rows = study.summarize(records, engine);
  const row = rows.find((r) => r.stratum === 'instant');
  assert.strictEqual(row.n, 5);
  assert.strictEqual(row.errors, 1);
  assert.strictEqual(row.missing, 1);
  assert.strictEqual(row.thinking.p50, 80);
  assert.strictEqual(row.zeroThinkingShare, 0.2);
  assert.ok(row.engine.lowTokens > row.thinking.p90, 'the engine assumes hundreds of hidden tokens at least for an always-thinking frontier model');
  assert.match(row.verdict, /overstates/);
  assert.ok(rows.some((r) => r.stratum === '(all)'));
  assert.match(study.formatSummary(rows), /gpt-6\.1-sol \| default \| instant \| 5 \| 16 \/ 80 \/ 168/);

  assert.strictEqual(study.quantile([], 0.5), null);
  assert.strictEqual(study.verdict({ p10: 10, p50: 500, p90: 900 }, { lowTokens: 0, highTokens: 300 }), 'engine high end below the median (understates)');
  assert.strictEqual(study.verdict({ p10: 10, p50: 100, p90: 900 }, { lowTokens: 0, highTokens: 300 }), 'engine high end below P90 (understates the tail)');
  assert.strictEqual(study.verdict({ p10: 10, p50: 100, p90: 200 }, { lowTokens: 0, highTokens: 300 }), 'observed within the engine range');
});
