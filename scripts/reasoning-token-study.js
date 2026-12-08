#!/usr/bin/env node
// Reasoning-token study (docs/REASONING-TOKEN-STUDY.md).
//
// For a model that thinks, the engine's estimate is dominated by how many
// hidden reasoning tokens it assumes (METHODOLOGY §2.5.3). Those come from
// two 2025 evidence pairs. This script measures them instead, from the
// providers' own usage counts, across a stratified prompt set, and compares
// what it sees with the range the engine assumes.
//
//   node scripts/reasoning-token-study.js plan [options]            what a run would send; no network
//   node scripts/reasoning-token-study.js run --out FILE [options]  call the APIs; append JSONL
//   node scripts/reasoning-token-study.js summarize FILE [--json]   observed vs assumed
//
// Options:
//   --models a,b      catalog ids (default: every current closed model with a provider adapter)
//   --efforts e,f     default | none | low | standard | high | xhigh | max   (default: default)
//                     "default" sends no effort, so the provider's own default applies
//   --strata s,t      prompt strata (default: all; see scripts/reasoning-study-prompts.json)
//   --repeats N       calls per prompt, per model and effort (default 1)
//   --max-tokens N    output cap per call (default 16000)
//   --concurrency N   calls in flight (default 2)
//   --api-id cat=api  the provider's model id where it differs from the catalog id (repeatable)
//
// `run` needs each provider's official SDK, installed without touching
// package.json (the repo stays zero-dependency):
//   npm install --no-save @anthropic-ai/sdk openai @google/genai
// and credentials: ANTHROPIC_API_KEY (or an `ant auth login` profile),
// OPENAI_API_KEY, GEMINI_API_KEY.
//
// Only token counts are written. The study's prompts are its own, and no
// reply text is stored.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const core = require(path.join(__dirname, '..', 'packages', 'core', 'src', 'index.js'));

const PROMPTS_FILE = path.join(__dirname, 'reasoning-study-prompts.json');
// Open-weight models can be metered on our own GPUs (PLAN.md Step 33), so
// the default run covers the closed models only the APIs can show. Name an
// open-weight model in --models to include it anyway.
const OPEN_WEIGHT = new Set(core.data.models.models.filter((m) => m.open_weight).map((m) => m.model_id));
const STUDY_EFFORTS = ['default', ...Object.keys(core.EFFORT_LEVELS)];

// One adapter per provider. Each field read below was checked against the
// provider's own docs or official SDK source on 2026-12-08:
//   Anthropic  usage.output_tokens_details.thinking_tokens — the raw
//              reasoning, a part of usage.output_tokens
//              (platform.claude.com/docs/en/build-with-claude/adaptive-thinking)
//   OpenAI     usage.output_tokens_details.reasoning_tokens — a breakdown of
//              usage.output_tokens (openai-node src/resources/responses/responses.ts)
//   Google     usageMetadata.thoughtsTokenCount, counted apart from
//              candidatesTokenCount (js-genai src/types.ts)
const PROVIDERS = {
  Anthropic: {
    sdk: '@anthropic-ai/sdk',
    env: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    efforts: { low: 'low', standard: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    makeClient(mod) {
      const Anthropic = mod.default || mod.Anthropic || mod;
      return new Anthropic();
    },
    async call(client, { apiId, prompt, effort, maxTokens }) {
      // No `fallbacks` parameter, on purpose: here a refusal is a data
      // point, and a fallback would quietly measure a different model.
      const params = {
        model: apiId,
        max_tokens: maxTokens,
        thinking: { type: 'adaptive' },
        messages: [{ role: 'user', content: prompt }]
      };
      if (effort) params.output_config = { effort };
      const r = await client.messages.create(params);
      const u = r.usage || {};
      return {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        thinkingTokens: u.output_tokens_details ? u.output_tokens_details.thinking_tokens : undefined,
        stopReason: r.stop_reason
      };
    }
  },
  OpenAI: {
    sdk: 'openai',
    env: ['OPENAI_API_KEY'],
    efforts: { none: 'none', low: 'low', standard: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
    makeClient(mod) {
      const OpenAI = mod.default || mod.OpenAI || mod;
      return new OpenAI();
    },
    async call(client, { apiId, prompt, effort, maxTokens }) {
      const params = { model: apiId, input: prompt, max_output_tokens: maxTokens };
      if (effort) params.reasoning = { effort };
      const r = await client.responses.create(params);
      const u = r.usage || {};
      const incomplete = r.incomplete_details && r.incomplete_details.reason;
      return {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        thinkingTokens: u.output_tokens_details ? u.output_tokens_details.reasoning_tokens : undefined,
        stopReason: incomplete ? `incomplete:${incomplete}` : r.status
      };
    }
  },
  Google: {
    sdk: '@google/genai',
    env: ['GEMINI_API_KEY'],
    efforts: { low: 'LOW', standard: 'MEDIUM', high: 'HIGH', xhigh: 'XHIGH' },
    makeClient(mod) {
      return new mod.GoogleGenAI({});
    },
    async call(client, { apiId, prompt, effort, maxTokens }) {
      const config = { maxOutputTokens: maxTokens };
      if (effort) config.thinkingConfig = { thinkingLevel: effort };
      const r = await client.models.generateContent({ model: apiId, contents: prompt, config });
      const u = r.usageMetadata || {};
      const answer = u.candidatesTokenCount;
      // The API leaves zero-valued counts out of its JSON, so an answer with
      // no thoughtsTokenCount had no thoughts: 0, not unknown.
      const thoughts = u.thoughtsTokenCount !== undefined ? u.thoughtsTokenCount : (answer !== undefined ? 0 : undefined);
      const candidate = (r.candidates || [])[0] || {};
      return {
        inputTokens: u.promptTokenCount,
        outputTokens: answer !== undefined && thoughts !== undefined ? answer + thoughts : undefined,
        thinkingTokens: thoughts,
        stopReason: candidate.finishReason
      };
    }
  }
};

function parseArgs(argv) {
  const opts = {
    command: argv[0],
    file: null,
    models: null,
    efforts: ['default'],
    strata: null,
    repeats: 1,
    maxTokens: 16000,
    concurrency: 2,
    apiIds: {},
    out: null,
    json: false
  };
  const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
  const int = (flag, v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} needs a positive integer (got ${JSON.stringify(v)})`);
    return n;
  };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--models') opts.models = list(next());
    else if (a === '--efforts') opts.efforts = list(next());
    else if (a === '--strata') opts.strata = list(next());
    else if (a === '--repeats') opts.repeats = int(a, next());
    else if (a === '--max-tokens') opts.maxTokens = int(a, next());
    else if (a === '--concurrency') opts.concurrency = int(a, next());
    else if (a === '--out') opts.out = next();
    else if (a === '--json') opts.json = true;
    else if (a === '--api-id') {
      const [cat, api] = next().split('=');
      if (!cat || !api) throw new Error('--api-id takes catalogId=apiId');
      opts.apiIds[cat] = api;
    } else if (!a.startsWith('--') && opts.file === null) opts.file = a;
    else throw new Error(`unknown option ${a}`);
  }
  for (const e of opts.efforts) {
    if (!STUDY_EFFORTS.includes(e)) throw new Error(`unknown effort "${e}" (one of: ${STUDY_EFFORTS.join(', ')})`);
  }
  return opts;
}

function loadPrompts(strata = null, file = PROMPTS_FILE) {
  const { prompts } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const known = new Set(prompts.map((p) => p.stratum));
  for (const s of strata || []) {
    if (!known.has(s)) throw new Error(`unknown stratum "${s}" (one of: ${[...known].join(', ')})`);
  }
  return strata ? prompts.filter((p) => strata.includes(p.stratum)) : prompts;
}

/** Every (model, effort, prompt, repeat) a run would send, or an error naming what can't be sent. */
function planCalls(opts, engine = core.createDefaultEngine().engine) {
  const prompts = loadPrompts(opts.strata);
  const candidates = opts.models
    ? opts.models.map((id) => {
        const m = engine.getModel(id);
        if (!m) throw new Error(`unknown model id "${id}"`);
        return m;
      })
    : engine.listModels().filter((m) => PROVIDERS[m.provider] && !OPEN_WEIGHT.has(m.id));
  const calls = [];
  for (const m of candidates) {
    const provider = PROVIDERS[m.provider];
    if (!provider) throw new Error(`${m.id}: no adapter for provider ${m.provider} (have: ${Object.keys(PROVIDERS).join(', ')})`);
    for (const effort of opts.efforts) {
      let apiEffort = null;
      if (effort !== 'default') {
        apiEffort = provider.efforts[effort];
        if (!apiEffort) throw new Error(`${m.id}: ${m.provider} has no "${effort}" effort (has: ${Object.keys(provider.efforts).join(', ')})`);
      }
      for (const p of prompts) {
        for (let repeat = 1; repeat <= opts.repeats; repeat++) {
          calls.push({
            modelId: m.id,
            provider: m.provider,
            apiId: opts.apiIds[m.id] || m.id,
            effort,
            apiEffort,
            promptId: p.id,
            stratum: p.stratum,
            prompt: p.prompt,
            repeat
          });
        }
      }
    }
  }
  return calls;
}

const callKey = (c) => [c.modelId, c.effort, c.promptId, c.repeat].join('|');

/** What the engine itself expects a run to spend: its high thinking-token assumption plus the analyzer's answer estimate. */
function expectedOutputTokens(calls, engine) {
  let total = 0;
  for (const c of calls) {
    const a = core.analyzePrompt(c.prompt);
    const impact = engine.estimateImpact({
      modelId: c.modelId,
      inputTokens: a.tokens,
      outputTokens: a.outputEstimate.estimated,
      options: engineOptions(c.effort)
    });
    const t = impact.estimate && impact.estimate.thinkingTokens;
    total += a.outputEstimate.estimated + (t ? t.highTokens : 0);
  }
  return Math.round(total);
}

function engineOptions(effort) {
  if (effort === 'default') return {};
  // The study asked for this effort, so a model with a thinking switch thinks
  // unless the effort is none.
  return { reasoningEffort: effort, thinkingOn: effort !== 'none' };
}

function loadSdk(name) {
  try {
    return require(require.resolve(name, { paths: [process.cwd(), path.join(__dirname, '..')] }));
  } catch {
    throw new Error(`${name} is not installed. Run: npm install --no-save @anthropic-ai/sdk openai @google/genai`);
  }
}

/** Run calls with at most `concurrency` in flight, appending one JSON line per finished call. */
async function runCalls({ calls, clients, out, concurrency = 2, maxTokens = 16000, log = () => {} }) {
  const done = new Set();
  if (fs.existsSync(out)) {
    for (const line of fs.readFileSync(out, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      if (!r.error) done.add(callKey(r));
    }
  }
  const todo = calls.filter((c) => !done.has(callKey(c)));
  log(`${calls.length - todo.length} already in ${out}; ${todo.length} to send`);
  let next = 0;
  let finished = 0;
  async function worker() {
    while (next < todo.length) {
      const c = todo[next++];
      const started = Date.now();
      const record = {
        ts: new Date().toISOString(),
        modelId: c.modelId,
        provider: c.provider,
        apiId: c.apiId,
        effort: c.effort,
        apiEffort: c.apiEffort,
        promptId: c.promptId,
        stratum: c.stratum,
        repeat: c.repeat,
        maxTokens
      };
      try {
        const r = await PROVIDERS[c.provider].call(clients[c.provider], { apiId: c.apiId, prompt: c.prompt, effort: c.apiEffort, maxTokens });
        const thinking = r.thinkingTokens === undefined ? null : r.thinkingTokens;
        Object.assign(record, {
          inputTokens: r.inputTokens === undefined ? null : r.inputTokens,
          outputTokens: r.outputTokens === undefined ? null : r.outputTokens,
          thinkingTokens: thinking,
          visibleTokens: thinking !== null && typeof r.outputTokens === 'number' ? r.outputTokens - thinking : null,
          // A missing count is recorded as missing, never as 0.
          thinkingFieldMissing: thinking === null,
          stopReason: r.stopReason === undefined ? null : r.stopReason
        });
      } catch (err) {
        record.error = String((err && err.message) || err).slice(0, 500);
      }
      record.latencyMs = Date.now() - started;
      fs.appendFileSync(out, JSON.stringify(record) + '\n');
      finished++;
      log(`[${finished}/${todo.length}] ${c.modelId} ${c.effort} ${c.promptId}#${c.repeat}: ${record.error ? `error: ${record.error}` : `${record.thinkingTokens} thinking / ${record.visibleTokens} visible`}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  return { sent: todo.length };
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const median = (xs) => quantile([...xs].sort((a, b) => a - b), 0.5);

/**
 * Observed hidden-token quantiles per model, effort and stratum, beside the
 * engine's assumed range at the same request size (the medians observed).
 */
function summarize(records, engine = core.createDefaultEngine().engine) {
  const groups = new Map();
  const add = (key, r) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  };
  for (const r of records) {
    add([r.modelId, r.effort, r.stratum].join('|'), r);
    add([r.modelId, r.effort, '(all)'].join('|'), r);
  }
  const rows = [];
  for (const [key, rs] of groups) {
    const [modelId, effort, stratum] = key.split('|');
    const ok = rs.filter((r) => !r.error && r.thinkingTokens !== null);
    const thinking = ok.map((r) => r.thinkingTokens).sort((a, b) => a - b);
    const row = {
      modelId,
      effort,
      stratum,
      n: ok.length,
      errors: rs.filter((r) => r.error).length,
      missing: rs.filter((r) => !r.error && r.thinkingTokens === null).length,
      truncated: ok.filter((r) => /max_tokens|MAX_TOKENS|incomplete:max_output_tokens/.test(String(r.stopReason))).length,
      zeroThinkingShare: ok.length ? ok.filter((r) => r.thinkingTokens === 0).length / ok.length : null,
      thinking: { p10: quantile(thinking, 0.1), p50: quantile(thinking, 0.5), p90: quantile(thinking, 0.9) },
      visibleP50: median(ok.map((r) => r.visibleTokens)),
      inputP50: median(ok.map((r) => r.inputTokens)),
      engine: null,
      verdict: 'no data'
    };
    if (ok.length && engine.getModel(modelId)) {
      const impact = engine.estimateImpact({
        modelId,
        inputTokens: Math.max(1, Math.round(row.inputP50)),
        outputTokens: Math.max(1, Math.round(row.visibleP50)),
        options: engineOptions(effort)
      });
      const t = (impact.estimate && impact.estimate.thinkingTokens) || { lowTokens: 0, highTokens: 0 };
      row.engine = { lowTokens: Math.round(t.lowTokens), highTokens: Math.round(t.highTokens) };
      row.verdict = verdict(row.thinking, row.engine);
    }
    rows.push(row);
  }
  rows.sort((a, b) => (a.modelId + a.effort + (a.stratum === '(all)' ? '' : a.stratum)).localeCompare(b.modelId + b.effort + (b.stratum === '(all)' ? '' : b.stratum)));
  return rows;
}

function verdict(obs, eng) {
  if (eng.lowTokens > obs.p90) return 'engine low end above every observation (overstates)';
  if (eng.lowTokens > obs.p50) return 'engine low end above the median (overstates typical)';
  if (eng.highTokens < obs.p50) return 'engine high end below the median (understates)';
  if (eng.highTokens < obs.p90) return 'engine high end below P90 (understates the tail)';
  return 'observed within the engine range';
}

function readRecords(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function formatSummary(rows) {
  const n = (x) => (x === null || x === undefined ? '—' : String(Math.round(x)));
  const lines = ['model | effort | stratum | n | thinking P10 / P50 / P90 | visible P50 | engine assumes | verdict', '---|---|---|---|---|---|---|---'];
  for (const r of rows) {
    const flags = [r.errors && `${r.errors} errors`, r.missing && `${r.missing} missing counts`, r.truncated && `${r.truncated} truncated`].filter(Boolean).join(', ');
    lines.push([
      r.modelId,
      r.effort,
      r.stratum,
      r.n,
      `${n(r.thinking.p10)} / ${n(r.thinking.p50)} / ${n(r.thinking.p90)}`,
      n(r.visibleP50),
      r.engine ? `${r.engine.lowTokens}–${r.engine.highTokens}` : '—',
      r.verdict + (flags ? ` (${flags})` : '')
    ].join(' | '));
  }
  return lines.join('\n');
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.command === 'plan' || opts.command === 'run') {
    const { engine } = core.createDefaultEngine();
    const calls = planCalls(opts, engine);
    const models = [...new Set(calls.map((c) => c.modelId))];
    const providers = [...new Set(calls.map((c) => c.provider))];
    if (opts.command === 'plan') {
      console.log(`${calls.length} calls: ${models.length} models × ${opts.efforts.length} effort(s) × ${calls.length / Math.max(1, models.length * opts.efforts.length)} prompt-repeats`);
      for (const p of providers) {
        const spec = PROVIDERS[p];
        let installed = true;
        try { require.resolve(spec.sdk, { paths: [process.cwd(), path.join(__dirname, '..')] }); } catch { installed = false; }
        const cred = spec.env.some((k) => process.env[k]);
        const ids = [...new Set(calls.filter((c) => c.provider === p).map((c) => c.apiId))];
        console.log(`  ${p}: ${ids.join(', ')} · SDK ${spec.sdk} ${installed ? 'installed' : 'NOT installed'} · ${spec.env.join(' or ')} ${cred ? 'set' : 'not set'}`);
      }
      console.log(`Output tokens if the engine's own high assumption holds: ~${expectedOutputTokens(calls, engine).toLocaleString('en-US')}`);
      console.log(`Hard ceiling (every call at --max-tokens ${opts.maxTokens}): ${(calls.length * opts.maxTokens).toLocaleString('en-US')}`);
      return 0;
    }
    if (!opts.out) throw new Error('run needs --out FILE (JSONL; an existing file is resumed)');
    const clients = {};
    for (const p of providers) clients[p] = PROVIDERS[p].makeClient(loadSdk(PROVIDERS[p].sdk));
    await runCalls({ calls, clients, out: opts.out, concurrency: opts.concurrency, maxTokens: opts.maxTokens, log: (m) => console.log(m) });
    return 0;
  }
  if (opts.command === 'summarize') {
    if (!opts.file) throw new Error('summarize needs a results file');
    const rows = summarize(readRecords(opts.file));
    console.log(opts.json ? JSON.stringify(rows, null, 2) : formatSummary(rows));
    return 0;
  }
  console.error('usage: reasoning-token-study.js plan|run|summarize [options] — see the header of this file');
  return 2;
}

module.exports = { PROVIDERS, STUDY_EFFORTS, parseArgs, loadPrompts, planCalls, runCalls, summarize, formatSummary, quantile, verdict, expectedOutputTokens };

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => {
    console.error(`reasoning-token-study: ${err.message}`);
    process.exit(1);
  });
}
