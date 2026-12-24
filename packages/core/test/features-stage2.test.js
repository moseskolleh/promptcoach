'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const core = require('../src/index.js');
const { runCli } = require('../bin/ecoprompt.js');
const { createMcpHandler } = require('../../mcp/src/server.js');

const extDir = path.join(__dirname, '..', '..', '..', 'apps', 'extension');

function loadExtensionSandbox() {
  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    URL,
    TextEncoder,
    Uint8Array,
    structuredClone,
    crypto: require('node:crypto').webcrypto
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const rel of ['vendor/core.bundle.js', 'shared/defaults.js', 'shared/days.js', 'shared/history.js', 'sites/adapters.js', 'shared/sites.js']) {
    vm.runInContext(fs.readFileSync(path.join(extDir, rel), 'utf8'), ctx, { filename: rel });
  }
  return ctx;
}

test('Step 20: estimateTurn bounds, 40-turn rising curve, and 50k input clamp', () => {
  const { engine } = core.createDefaultEngine();
  // Use a measured reference model with positive prefill slope AND a current 2026 model.
  for (const modelId of ['llama-3.3-70b', 'claude-sonnet-5-5', 'kimi-k3']) {
    let prevUncached = 0;
    for (let turn = 1; turn <= 40; turn++) {
      const contextTokens = (turn - 1) * 600;
      const t = engine.estimateTurn({
        modelId,
        newInputTokens: 120,
        contextTokens,
        outputTokens: 300,
        priorTurns: turn - 1
      });
      assert.ok(t);
      assert.equal(t.turnNumber, turn);
      assert.ok(t.cached.energy.wh <= t.uncached.energy.wh + 1e-12);
      assert.ok(t.uncached.energy.wh >= t.turnOne.energy.wh - 1e-12);
      assert.ok(t.uncached.energy.wh >= prevUncached - 1e-12, `turn ${turn} monotonic on ${modelId}`);
      prevUncached = t.uncached.energy.wh;
    }

    const desc = core.describeConversationTurn(
      engine.estimateTurn({ modelId, newInputTokens: 120, contextTokens: 12000, outputTokens: 300, priorTurns: 15 })
    );
    assert.ok(desc);
    assert.equal(desc.needsFreshStart, true);
    assert.match(desc.headline, /^Turn 16:/);
    assert.match(desc.detail, /Cached KV:/);

    const clamped = engine.estimateTurn({
      modelId,
      newInputTokens: 500,
      contextTokens: 250000,
      outputTokens: 300,
      priorTurns: 40
    });
    assert.equal(clamped.clamped, true);
  }
  assert.match(core.CARRY_OVER_SUMMARY_PROMPT, /150 words/);
});

test('Step 20: History.conversationSummary aggregates turns and observed tokens by salted convKey', async () => {
  const ctx = loadExtensionSandbox();
  const { engine } = ctx.EcoPromptCore.createBundledEngine();
  const backing = {};
  const store = {
    get: async (keys) => {
      if (keys === null) return { ...backing };
      const out = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        if (k in backing) out[k] = structuredClone(backing[k]);
      }
      return out;
    },
    set: async (items) => {
      for (const [k, v] of Object.entries(items)) backing[k] = structuredClone(v);
    },
    remove: async (keys) => {
      for (const k of keys) delete backing[k];
    }
  };
  const writer = ctx.EcoPromptHistory.createWriter(store);
  const urlA = 'https://chatgpt.com/c/thread-alpha?ref=1';
  const urlB = 'https://chatgpt.com/c/thread-beta';

  const impact = engine.estimateImpact({ modelId: 'gpt-6-sol', inputTokens: 100, outputTokens: 300 });
  const e1 = ctx.EcoPromptHistory.makeEntry({
    ts: 1761500000000,
    host: 'chatgpt.com',
    modelId: 'gpt-6-sol',
    inTokens: 100,
    outTokensEst: 300
  }, impact);
  const e2 = ctx.EcoPromptHistory.makeEntry({
    ts: 1761500010000,
    host: 'chatgpt.com',
    modelId: 'gpt-6-sol',
    inTokens: 150,
    outTokensEst: 250
  }, impact);
  const eOther = ctx.EcoPromptHistory.makeEntry({
    ts: 1761500020000,
    host: 'chatgpt.com',
    modelId: 'gpt-6-sol',
    inTokens: 900,
    outTokensEst: 900
  }, impact);

  await writer.record(e1, urlA);
  await writer.record(e2, urlA);
  await writer.record(eOther, urlB);
  await writer.observe({ ts: 1761500000000, host: 'chatgpt.com', outTokensObs: 420 }, engine);

  // Query string ignored in conversationUrl -> matches both turns of thread-alpha (100+420 + 150+250 = 920).
  const sumA = await writer.conversationSummary('https://chatgpt.com/c/thread-alpha');
  assert.deepEqual({ turns: sumA.turns, contextTokens: sumA.contextTokens }, { turns: 2, contextTokens: 920 });
  // Raw URL is never persisted in storage.
  assert.ok(!JSON.stringify(backing).includes('thread-alpha'));
});

test('Attachment detection: Sites.countAttachments dedupes nested chips and ignores .epc-*', () => {
  const ctx = loadExtensionSandbox();
  const childRemove = {
    closest: () => null,
    contains: () => false
  };
  const cardChip = {
    closest: () => null,
    contains: (other) => other === childRemove
  };
  const epcInside = {
    closest: (sel) => (sel.includes('.epc-card') ? {} : null),
    contains: () => false
  };
  const scope = {
    querySelectorAll(sel) {
      if (sel.includes('data-demo-attachment')) return [cardChip, childRemove, epcInside];
      return [];
    }
  };
  assert.equal(ctx.EcoPromptSites.countAttachments(scope), 1);
  assert.equal(ctx.EcoPromptSites.ATTACHMENT_TOKENS_FLOOR, 750);
});

test('Step 29: explainImpact covers active_params, tier, reference, proxy host, and clamped inputs', () => {
  const { engine } = core.createDefaultEngine();

  // Open-weight active_params + proxy host (Kimi K3 on Moonshot -> proxy of DeepSeek)
  const kimi = engine.estimateImpact({ modelId: 'kimi-k3', inputTokens: 150, outputTokens: 400 });
  const whyKimi = core.explainImpact(kimi, engine);
  assert.match(whyKimi.methodLine, /Active-parameter estimator/);
  assert.match(whyKimi.infraLine, /proxy: borrowed from/);
  assert.ok(whyKimi.thinkingLine);
  assert.ok(whyKimi.sources.length >= 1);
  assert.ok(whyKimi.sources[0].label.length > 3);

  // Closed tier model
  const sonnet = engine.estimateImpact({ modelId: 'claude-sonnet-5-5', inputTokens: 150, outputTokens: 400 });
  const whySonnet = core.explainImpact(sonnet, engine);
  assert.match(whySonnet.methodLine, /Tier estimator \(frontier tier\)/);
  assert.ok(whySonnet.sources.some((s) => /^https:\/\//.test(s.url)));

  // Reference model + clamped input (>50k tokens)
  const clamped = engine.estimateImpact({ modelId: 'llama-3.3-70b', inputTokens: 80000, outputTokens: 200 });
  const whyClamped = core.explainImpact(clamped, engine);
  assert.match(whyClamped.methodLine, /Fitted linear model/);
  assert.ok(whyClamped.clampLine);
  assert.match(whyClamped.clampLine, /50,000/);
  assert.ok(whyClamped.sources.length >= 1);
});

test('the "Why this number?" lines use the provider\'s words, explain the second range, and name each host once', () => {
  const { engine } = core.createDefaultEngine();
  // The effort the coach shows ("Medium" in ChatGPT's words), never the internal key.
  // Effort picked without the thinking switch: thinking may or may not run.
  const sol = engine.estimateImpact({ modelId: 'gpt-6.2-sol', inputTokens: 40, outputTokens: 300, options: { reasoningEffort: 'standard' } });
  const why = core.explainImpact(sol, engine);
  assert.match(why.thinkingLine, /^Reasoning effort Medium: adds 0–[\d,]+ hidden thinking tokens, priced like output tokens \(thinking may be off, so the low end is 0\)\.$/);
  assert.doesNotMatch(why.thinkingLine, /standard|chain-of-thought|decode/);
  const solHigh = core.explainImpact(engine.estimateImpact({ modelId: 'gpt-6.2-sol', inputTokens: 40, outputTokens: 300, options: { reasoningEffort: 'xhigh', thinkingOn: true } }), engine);
  assert.match(solHigh.thinkingLine, /^Reasoning effort Extra high: adds [1-9][\d,]*–[\d,]+ hidden thinking tokens, priced like output tokens \(thinking switched on\)\.$/);
  const opus = core.explainImpact(engine.estimateImpact({ modelId: 'claude-opus-5-5', inputTokens: 40, outputTokens: 300 }), engine);
  assert.match(opus.thinkingLine, /^Reasoning effort Medium: .*\(this model always thinks\)\.$/);
  // The simulated runs' spread, in plain words, saying why it can differ.
  assert.match(why.distributionLine, /^Spread across simulated runs \(10th–90th percentile\): [\d.]+–[\d.]+ Wh \(median [\d.]+ Wh, grade [A-E](–[A-E])?\)\. The runs also vary answer length, server load and data-center overheads, so their spread can reach past the headline range\. /);
  assert.doesNotMatch(why.distributionLine, /QMC|P10|P90/);
  // The runs price the query the headline prices: thinking state and task included.
  for (const [modelId, options] of [['deepseek-v4.1-flash', {}], ['gpt-6.2-sol', { reasoningEffort: 'high', thinkingOn: true, taskMultiplier: 2 }]]) {
    const impact = engine.estimateImpact({ modelId, inputTokens: 40, outputTokens: 300, options });
    const dist = engine.estimateDistribution({ modelId, inputTokens: 40, outputTokens: 300, options });
    assert.ok(core.explainImpact(impact, engine).distributionLine.includes(`median ${core.formatWh(dist.energy.p50Wh)}`), modelId);
  }
  // Sources: each host once, every link kept, the model's facts first.
  for (const id of ['gpt-6.2-sol', 'claude-sonnet-5-5', 'kimi-k3.1-pro', 'deepseek-v4.1-flash']) {
    const w = core.explainImpact(engine.estimateImpact({ modelId: id, inputTokens: 40, outputTokens: 300 }), engine);
    const hosts = w.sources.map((s) => s.host);
    assert.strictEqual(new Set(hosts).size, hosts.length, `${id}: ${hosts.join(', ')}`);
    const urls = w.sources.flatMap((s) => s.links.map((l) => l.url));
    for (const src of engine.getModel(id).sources) assert.ok(urls.includes(src.url), `${id} keeps ${src.url}`);
    for (const s of w.sources) {
      assert.ok(s.label.startsWith(`${s.host} — `), s.label);
      assert.strictEqual(s.url, s.links[0].url);
      for (const fact of s.facts) assert.ok(s.label.includes(fact), `${s.label} names ${fact}`);
    }
  }
  const openai = why.sources.find((s) => s.host === 'openai.com');
  assert.match(openai.label, /; OpenAI measured, July 2026 \(fetched, checked \d{4}-\d{2}-\d{2}( to \d{4}-\d{2}-\d{2})?\)$/);
});

test('Step 35: ESM wrapper exports match CJS entry and CLI runCli covers text + JSON modes', async () => {
  const esm = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'index.mjs')).href);
  for (const key of Object.keys(core)) {
    assert.ok(key in esm, `ESM missing export: ${key}`);
  }

  const instantRes = runCli(['How many km is 26.2 miles?']);
  assert.equal(instantRes.code, 0);
  assert.match(instantRes.output, /Instant answer \(0 Wh/);
  assert.match(instantRes.output, /42\.16 km/);

  const jsonRes = runCli(['Summarize this report in 100 words', '--model', 'claude-sonnet-5-5', '--context', '4000', '--explain', '--compare', '--json']);
  assert.equal(jsonRes.code, 0);
  const parsed = JSON.parse(jsonRes.output);
  assert.equal(parsed.impact.model.id, 'claude-sonnet-5-5');
  assert.ok(parsed.turn);
  assert.ok(parsed.explanation);
  assert.ok(parsed.comparison.results.length >= 10);

  const badModel = runCli(['Hello', '--model', 'unknown-99']);
  assert.equal(badModel.code, 1);

  // The CLI's tips are the coach's (coachTips): ranked by saving, with the
  // effort tip where hidden thinking is most of the estimate.
  const tipsRes = runCli(['Can you help me plan a 5 day trip to Lisbon?', '--model', 'gpt-6.2-sol', '--effort', 'high']);
  assert.match(tipsRes.output, /Coaching tips:\n  • Answer without hidden thinking: .*Instant \(no thinking\) caps this at/);
  assert.doesNotMatch(tipsRes.output, /Output tokens dominate/);
});

test('Step 36: SDK withFootprint & impactFromUsage handle OpenAI + Anthropic exact usage and session rollup', async () => {
  const events = [];
  const mockOpenAI = {
    chat: {
      completions: {
        async create() {
          return {
            id: 'chatcmpl-1',
            model: 'gpt-6.1-sol-2026-09-29',
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 600,
              prompt_tokens_details: { cached_tokens: 800 },
              completion_tokens_details: { reasoning_tokens: 400 }
            }
          };
        }
      }
    }
  };

  const wrappedOpenAI = core.withFootprint(mockOpenAI, {
    onFootprint: (fp) => events.push(fp)
  });

  const res1 = await wrappedOpenAI.chat.completions.create({ messages: [] });
  assert.ok(res1.ecoprompt);
  assert.equal(res1.ecoprompt.modelId, 'gpt-6.1-sol');
  assert.equal(res1.ecoprompt.usage.cachedInputTokens, 800);
  assert.equal(res1.ecoprompt.usage.uncachedInputTokens, 200);
  assert.equal(res1.ecoprompt.usage.outputTokens, 200);
  assert.equal(res1.ecoprompt.usage.reasoningTokens, 400);
  assert.equal(res1.ecoprompt.usage.totalDecodeTokens, 600);
  assert.equal(events.length, 1);

  const mockAnthropic = {
    messages: {
      async create() {
        return {
          id: 'msg-1',
          model: 'claude-sonnet-5-5-20260928',
          usage: {
            input_tokens: 300,
            cache_read_input_tokens: 400,
            output_tokens: 250
          }
        };
      }
    }
  };
  const wrappedAnthropic = core.withFootprint(mockAnthropic);
  const res2 = await wrappedAnthropic.messages.create({});
  assert.equal(res2.ecoprompt.modelId, 'claude-sonnet-5-5');
  assert.equal(res2.ecoprompt.usage.cachedInputTokens, 400);
  assert.equal(res2.ecoprompt.usage.uncachedInputTokens, 300);

  assert.equal(wrappedAnthropic.ecopromptSession.calls(), 1);
  assert.equal(wrappedAnthropic.ecopromptSession.totals().queries, 1);
  wrappedAnthropic.ecopromptSession.reset();
  assert.equal(wrappedAnthropic.ecopromptSession.calls(), 0);
});

test('SDK impactFromUsage prices a reasoningEffort the model does not offer at its default, as the web does', () => {
  const { engine } = core.createDefaultEngine();
  // No reasoning tokens reported: the effort given is priced, where offered.
  const response = (model) => ({ id: 'msg-2', model, usage: { input_tokens: 100, output_tokens: 300 } });
  const at = (modelId, reasoningEffort) => core.impactFromUsage(engine, response(modelId), { options: reasoningEffort ? { reasoningEffort } : {} }).impact.energy;
  let unoffered = 0;
  for (const m of engine.listModels()) {
    const model = engine.getModel(m.id);
    const offered = new Set(core.effortOptions(model).map((o) => o.level));
    for (const level of Object.keys(core.EFFORT_LEVELS)) {
      const kept = core.effortFor(model, level);
      const want = engine.estimateImpact(core.impactRequest({ modelId: m.id, inTokens: 100, outTokens: 300, effort: kept || undefined })).energy;
      assert.deepStrictEqual(at(m.id, level), want, `${m.id} at ${level}`);
      if (!offered.has(level)) unoffered += 1;
    }
  }
  assert.ok(unoffered > 50, `${unoffered} unoffered pairs checked`);
  // Claude Fable 5.2 has no "none": it is priced at its default, not with thinking off.
  assert.deepStrictEqual(at('claude-fable-5-2', 'none'), at('claude-fable-5-2', null));
  // A level the model offers is still priced as asked.
  assert.notDeepStrictEqual(at('claude-fable-5-2', 'low'), at('claude-fable-5-2', null));
});

test('Step 37: MCP server handles JSON-RPC tools in-memory and over spawned stdio (newline & Content-Length)', async () => {
  const mcp = createMcpHandler();
  const init = mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'ecoprompt-coach-mcp');

  const list = mcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, 5);

  for (const [name, args] of [
    ['estimate_footprint', { inputTokens: 120, outputTokens: 350, contextTokens: 2000 }],
    ['coach_prompt', { prompt: 'Hi! Could you please summarize this report? Thank you!' }],
    ['compare_models', { inputTokens: 100, outputTokens: 300 }],
    ['instant_answer', { query: 'How many km is 26.2 miles?' }],
    ['explain_number', { modelId: 'claude-sonnet-5-5', inputTokens: 150, outputTokens: 400 }]
  ]) {
    const resp = mcp.handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } });
    assert.equal(resp.result.isError, false, `tool ${name} failed`);
    const parsed = JSON.parse(resp.result.content[0].text);
    assert.ok(parsed && typeof parsed === 'object');
  }

  // Spawn real stdio server and test Content-Length framing round-trip.
  const serverPath = path.join(__dirname, '..', '..', 'mcp', 'src', 'server.js');
  const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    const reqJson = JSON.stringify({
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'instant_answer', arguments: { query: '15% of €84.50' } }
    });
    const framed = `Content-Length: ${Buffer.byteLength(reqJson, 'utf8')}\r\n\r\n${reqJson}`;

    const replyPromise = new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`MCP stdio timeout: ${out}`)), 5000);
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
        const sep = out.indexOf('\r\n\r\n');
        if (sep !== -1) {
          const body = out.slice(sep + 4);
          try {
            const parsed = JSON.parse(body);
            clearTimeout(timer);
            resolve(parsed);
          } catch (e) {
            /* wait for full body */
          }
        }
      });
    });

    child.stdin.write(framed);
    const reply = await replyPromise;
    assert.equal(reply.id, 42);
    const instant = JSON.parse(reply.result.content[0].text);
    assert.equal(instant.answer, '€12.68');
  } finally {
    child.kill();
  }
});

test('MCP server: arguments are checked against each tool\'s schema, and bad input is answered, never fatal', async () => {
  const mcp = createMcpHandler();
  const call = (name, args) => mcp.handleRpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }).result;

  for (const tool of mcp.TOOLS) {
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} rejects unknown arguments in its schema`);
  }

  // A misnamed argument is an error with a pointer, not a silent default model.
  const misnamed = call('estimate_footprint', { prompt: 'Explain entanglement', model: 'claude-haiku-5-5' });
  assert.equal(misnamed.isError, true);
  const text = misnamed.content[0].text;
  assert.match(text, /unknown argument "model" — did you mean "modelId"\?/);
  assert.match(text, /unknown argument "prompt" — to start from prompt text, call coach_prompt/);
  assert.match(text, /missing required argument "inputTokens"/);
  assert.match(text, /missing required argument "outputTokens"/);

  // Values the engine would otherwise ignore are refused.
  const unknownValues = call('estimate_footprint', { inputTokens: 10, outputTokens: 10, reasoningEffort: 'bogus', regionKey: 'mars', modelId: 'gpt-7' });
  assert.equal(unknownValues.isError, true);
  assert.match(unknownValues.content[0].text, /unknown reasoningEffort "bogus"/);
  assert.match(unknownValues.content[0].text, /unknown regionKey "mars"/);
  assert.match(unknownValues.content[0].text, /unknown modelId "gpt-7"/);
  assert.match(call('compare_models', { inputTokens: 10, outputTokens: 10, modelIds: ['nope'] }).content[0].text, /unknown model id "nope"/);
  assert.match(call('estimate_footprint', { inputTokens: '120', outputTokens: -1 }).content[0].text, /"inputTokens" must be a non-negative number.*"outputTokens" must be a non-negative number/);
  assert.match(call('compare_models', {}).content[0].text, /missing required argument "inputTokens"/);
  assert.match(call('no_such_tool', {}).content[0].text, /Unknown tool "no_such_tool"/);

  // Effort aliases the engine accepts stay accepted.
  assert.equal(call('estimate_footprint', { inputTokens: 20, outputTokens: 300, reasoningEffort: 'Medium', regionKey: 'france' }).isError, false);

  // Protocol errors are JSON-RPC errors.
  assert.equal(mcp.handleText('not json').error.code, -32700);
  assert.equal(mcp.handleRpc({ jsonrpc: '1.0', id: 9, method: 'ping' }).error.code, -32600);
  assert.equal(mcp.handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);

  // Over real stdio, a malformed line gets a parse error and the server keeps answering.
  const serverPath = path.join(__dirname, '..', '..', 'mcp', 'src', 'server.js');
  const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    const replies = new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`MCP stdio timeout: ${out}`)), 5000);
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
        const lines = out.split('\n').filter(Boolean);
        if (lines.length >= 2) {
          clearTimeout(timer);
          resolve(lines.map((l) => JSON.parse(l)));
        }
      });
    });
    child.stdin.write('not json\n' + JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
    const [parseError, pong] = await replies;
    assert.equal(parseError.error.code, -32700);
    assert.equal(pong.id, 1);
    assert.deepEqual(pong.result, {});
  } finally {
    child.kill();
  }
});
