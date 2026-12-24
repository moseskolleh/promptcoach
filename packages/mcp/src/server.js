#!/usr/bin/env node
// EcoPrompt Coach — Zero-Dependency MCP Server over stdio (PLAN.md Step 37)
//
// Implements the Model Context Protocol (JSON-RPC 2.0 over stdio, supporting
// both newline-delimited JSON and Content-Length framing) with zero external
// dependencies. Exposes 5 tools so AI agents can check and reduce their own
// environmental footprint. Every call is checked against the tool's input
// schema first: a misnamed, mistyped or unknown argument is an error, never
// a silent default. Tools:
//   - estimate_footprint
//   - coach_prompt
//   - compare_models
//   - instant_answer
//   - explain_number
'use strict';

const core = require('../../core/src/index.js');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'ecoprompt-coach-mcp', version: core.data.models._metadata.version };

const EFFORTS = Object.keys(core.EFFORT_LEVELS);
const REGIONS = Object.keys(core.data.grids.regions);
const effortSpec = (description) => ({ type: 'string', enum: EFFORTS, description });
const regionSpec = (description) => ({ type: 'string', enum: REGIONS, description });

const TOOLS = [
  {
    name: 'estimate_footprint',
    description: 'Estimate the energy (Wh), water (mL), carbon (g CO2e), EU-style eco-grade (A–E), and everyday equivalents for an LLM call or multi-turn message.',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: { type: 'string', description: `Catalog model id (default: ${core.DEFAULT_MODEL_ID})` },
        inputTokens: { type: 'number', description: 'Input prompt tokens' },
        outputTokens: { type: 'number', description: 'Expected or observed output tokens' },
        contextTokens: { type: 'number', description: 'Optional prior multi-turn conversation context tokens' },
        reasoningEffort: effortSpec(`Optional reasoning effort: ${EFFORTS.join(' | ')}`),
        regionKey: regionSpec('Optional electricity grid region key (e.g. europe-north, france, us-west); default is the host provider\'s grid')
      },
      required: ['inputTokens', 'outputTokens'],
      additionalProperties: false
    }
  },
  {
    name: 'coach_prompt',
    description: 'Analyze a prompt draft: estimate tokens, detect task type & courtesy fluff, compute footprint, and return one-click optimized rewrites.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Prompt text to analyze locally' },
        modelId: { type: 'string', description: `Catalog model id (default: ${core.DEFAULT_MODEL_ID})` },
        reasoningEffort: effortSpec('Optional reasoning effort; the model must offer it. A model tip prices the other model at this level where it offers it, else at its own default. A level given here is always carried, even when it is this model\'s default; on the web and in the popup, leaving the default picked carries nothing.'),
        regionKey: regionSpec('Optional grid region key')
      },
      required: ['prompt'],
      additionalProperties: false
    }
  },
  {
    name: 'compare_models',
    description: 'Compare current 2026 models (or a specified subset) on the same token counts, ranked most energy-efficient first, with honest range-aware savings claims.',
    inputSchema: {
      type: 'object',
      properties: {
        inputTokens: { type: 'number', description: 'Input tokens' },
        outputTokens: { type: 'number', description: 'Output tokens' },
        modelIds: { type: 'array', items: { type: 'string' }, description: 'Optional subset of model IDs to compare' },
        reasoningEffort: effortSpec('Optional effort level; each model is priced at it where it offers it, else at its own default'),
        regionKey: regionSpec('Optional grid region key')
      },
      required: ['inputTokens', 'outputTokens'],
      additionalProperties: false
    }
  },
  {
    name: 'instant_answer',
    description: 'Check if a query (arithmetic, percentages, unit conversion, or world time/date) can be answered offline at 0 Wh with zero LLM inference.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Query text (e.g. "15% of 84.50", "26.2 miles in km", "time in Tokyo")' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'explain_number',
    description: 'Return the full scientific provenance chain ("Why this number?") for a model footprint: estimator method, parameters/reference tier, hidden thinking tokens, host PUE/WUE/CIF, proxy status, and verified primary source URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        modelId: { type: 'string', description: `Catalog model id (default: ${core.DEFAULT_MODEL_ID})` },
        inputTokens: { type: 'number', description: 'Input tokens (default: 150)' },
        outputTokens: { type: 'number', description: 'Output tokens (default: 400)' },
        reasoningEffort: effortSpec('Optional effort level'),
        regionKey: regionSpec('Optional grid region key')
      },
      additionalProperties: false
    }
  }
];

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const squash = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** " — did you mean "modelId"?" for a near-miss argument name, or "". */
function suggestion(key, names) {
  const k = squash(key);
  const hit = names.find((n) => squash(n) === k) ||
    names.find((n) => k.length >= 4 && (squash(n).startsWith(k) || k.startsWith(squash(n))));
  return hit ? ` — did you mean "${hit}"?` : '';
}

/**
 * Check a tools/call's arguments against the tool's inputSchema and the
 * catalog. Returns a list of problems; empty means the call may run. An
 * agent that sends `model` for `modelId`, or an effort or region the engine
 * doesn't know, must hear about it instead of getting a confident answer
 * for the defaults.
 */
function argumentProblems(tool, args, engine) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return ['arguments must be an object'];
  const props = tool.inputSchema.properties;
  const names = Object.keys(props);
  const problems = [];
  for (const key of Object.keys(args)) {
    if (hasOwn(props, key)) continue;
    const hint = key === 'prompt' ? ' — to start from prompt text, call coach_prompt' : suggestion(key, names);
    problems.push(`unknown argument "${key}"${hint}`);
  }
  for (const key of tool.inputSchema.required || []) {
    if (args[key] === undefined || args[key] === null) problems.push(`missing required argument "${key}"`);
  }
  for (const key of names) {
    const value = args[key];
    if (value === undefined || value === null) continue;
    const spec = props[key];
    if (spec.type === 'number' && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
      problems.push(`"${key}" must be a non-negative number (got ${JSON.stringify(value)})`);
    } else if (spec.type === 'string' && typeof value !== 'string') {
      problems.push(`"${key}" must be a string (got ${JSON.stringify(value)})`);
    } else if (spec.type === 'array' && !(Array.isArray(value) && value.every((v) => typeof v === 'string'))) {
      problems.push(`"${key}" must be an array of strings`);
    }
  }
  if (typeof args.modelId === 'string' && !engine.getModel(args.modelId)) {
    problems.push(`unknown modelId "${args.modelId}" (current models: ${engine.listModels().map((m) => m.id).join(', ')})`);
  }
  if (Array.isArray(args.modelIds)) {
    for (const id of args.modelIds) {
      if (typeof id === 'string' && !engine.getModel(id)) problems.push(`unknown model id "${id}" in modelIds`);
    }
  }
  if (typeof args.reasoningEffort === 'string' && !core.effortLevel(args.reasoningEffort)) {
    problems.push(`unknown reasoningEffort "${args.reasoningEffort}" (one of: ${EFFORTS.join(', ')})`);
  } else if (typeof args.reasoningEffort === 'string' && tool.name !== 'compare_models') {
    // One model, one level: a level the model doesn't offer is refused, not
    // priced raw (compare_models prices each model at the level where it
    // offers it, else at its default).
    const model = engine.getModel(typeof args.modelId === 'string' ? args.modelId : core.DEFAULT_MODEL_ID);
    const problem = model ? core.effortProblem(model, args.reasoningEffort) : null;
    if (problem) problems.push(problem);
  }
  if (typeof args.regionKey === 'string' && !REGIONS.includes(args.regionKey)) {
    problems.push(`unknown regionKey "${args.regionKey}" (one of: ${REGIONS.join(', ')})`);
  }
  return problems;
}

function createMcpHandler() {
  const { engine, converters } = core.createDefaultEngine();

  function callTool(name, args = {}) {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw new Error(`Unknown tool "${name}" (tools: ${TOOLS.map((t) => t.name).join(', ')})`);
    const problems = argumentProblems(tool, args, engine);
    if (problems.length) throw new Error(`${name}: ${problems.join('; ')}`);

    if (name === 'estimate_footprint') {
      const modelId = args.modelId || core.DEFAULT_MODEL_ID;
      // The page's effort rule (impactOptions): a picked thinking level
      // means thinking is on, so the same inputs give the page's figure.
      const options = core.impactOptions({ effort: args.reasoningEffort, region: args.regionKey });
      const impact = engine.estimateImpact({
        modelId,
        inputTokens: Number(args.inputTokens) || 0,
        outputTokens: Number(args.outputTokens) || 0,
        options
      });
      const turn = Number(args.contextTokens) > 0
        ? engine.estimateTurn({
            modelId,
            newInputTokens: Number(args.inputTokens) || 0,
            contextTokens: Number(args.contextTokens),
            outputTokens: Number(args.outputTokens) || 0,
            options
          })
        : null;
      return {
        model: impact.model,
        grade: core.describeImpact(impact),
        relatable: converters.forImpact(impact),
        energy: impact.energy,
        water: impact.water,
        carbon: impact.carbon,
        multiTurn: turn ? core.describeConversationTurn(turn, 2) : null,
        // What the provider measured on its own fleet, beside the estimate.
        measured: core.measuredContext(impact)
      };
    }

    if (name === 'coach_prompt') {
      const prompt = String(args.prompt || '');
      const analysis = core.analyzePrompt(prompt);
      if (!analysis) throw new Error('prompt must be non-empty');
      const instant = core.solveInstantQuery(prompt);
      const modelId = args.modelId || core.DEFAULT_MODEL_ID;
      const req = core.impactRequest({
        modelId,
        inTokens: analysis.tokens,
        outTokens: analysis.outputEstimate.estimated,
        taskMultiplier: analysis.energyMultiplier,
        effort: args.reasoningEffort,
        region: args.regionKey
      });
      const impact = engine.estimateImpact(req);
      // The coach's tips (coachTips), as the web, popup, pill and CLI show
      // them: each with its saving worked out on this prompt. A model tip
      // prices the switch as compare_models prices that model: at the level
      // asked where the model offers it, else its own default (the carry
      // rule), even when the level asked is this model's default.
      const tips = core.coachTips(analysis, {
        engine,
        modelId,
        inTokens: analysis.tokens,
        outTokens: analysis.outputEstimate.estimated,
        taskMultiplier: analysis.energyMultiplier,
        effort: args.reasoningEffort,
        carriedEffort: args.reasoningEffort || null,
        region: args.regionKey
      }, prompt);
      return {
        instantZeroWh: instant,
        tokens: analysis.tokens,
        taskType: analysis.taskType,
        estimatedOutputTokens: analysis.outputEstimate.estimated,
        optimizedPrompt: core.generateOptimizedPrompt(prompt),
        grade: core.describeImpact(impact),
        relatable: converters.forImpact(impact),
        measured: core.measuredContext(impact),
        tips: core.coachTipsData(tips, prompt)
      };
    }

    if (name === 'compare_models') {
      // Each model at the effort it offers: the level asked where offered,
      // else its own default (compareOptionsFor), as the web's Compare.
      const cmp = engine.compareModels({
        modelIds: Array.isArray(args.modelIds) && args.modelIds.length ? args.modelIds : undefined,
        inputTokens: args.inputTokens,
        outputTokens: args.outputTokens,
        optionsFor: core.compareOptionsFor({ effort: args.reasoningEffort, region: args.regionKey })
      });
      return {
        recommendation: cmp.recommendation,
        savingClaim: cmp.best && cmp.worst ? core.savingClaim(cmp.best, cmp.worst) : null,
        results: cmp.results.map((r) => ({
          modelId: r.model.id,
          name: r.model.name,
          provider: r.model.provider,
          grade: core.describeImpact(r).gradeText,
          whText: core.describeImpact(r).whText,
          relatableEnergy: converters.forImpact(r).energy.primary
        }))
      };
    }

    if (name === 'instant_answer') {
      const solved = core.solveInstantQuery(String(args.query || ''));
      return solved || { solved: false, note: 'Not a local arithmetic, unit-conversion, or clock query.' };
    }

    if (name === 'explain_number') {
      const modelId = args.modelId || core.DEFAULT_MODEL_ID;
      const impact = engine.estimateImpact({
        modelId,
        inputTokens: Number(args.inputTokens) || 150,
        outputTokens: Number(args.outputTokens) || 400,
        options: core.impactOptions({ effort: args.reasoningEffort, region: args.regionKey })
      });
      return core.explainImpact(impact, engine);
    }

    throw new Error(`Unknown tool "${name}"`);
  }

  function handleRpc(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: expected a JSON-RPC 2.0 object' } };
    }
    // Notifications have no id and expect no response.
    if (msg.id === undefined || msg.id === null) return null;
    if (msg.jsonrpc !== '2.0') {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request: jsonrpc must be "2.0"' } };
    }

    try {
      if (msg.method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO
          }
        };
      }
      if (msg.method === 'ping') {
        return { jsonrpc: '2.0', id: msg.id, result: {} };
      }
      if (msg.method === 'tools/list') {
        return { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } };
      }
      if (msg.method === 'tools/call') {
        const params = msg.params || {};
        try {
          const payload = callTool(params.name, params.arguments || {});
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
              isError: false
            }
          };
        } catch (toolErr) {
          return {
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              content: [{ type: 'text', text: String(toolErr.message || toolErr) }],
              isError: true
            }
          };
        }
      }
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: `Method not found: ${msg.method}` }
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32603, message: String(err.message || err) }
      };
    }
  }

  /** A raw message body: a parse error is answered, not thrown, so one bad line can't stop the server. */
  function handleText(text) {
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (err) {
      return { jsonrpc: '2.0', id: null, error: { code: -32700, message: `Parse error: ${err.message}` } };
    }
    return handleRpc(msg);
  }

  return { TOOLS, callTool, handleRpc, handleText };
}

function startStdioServer() {
  const { handleText } = createMcpHandler();
  let buf = Buffer.alloc(0);
  let useContentLength = false;

  function writeMessage(res) {
    if (!res) return;
    const json = JSON.stringify(res);
    if (useContentLength) {
      const bytes = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
    } else {
      process.stdout.write(json + '\n');
    }
  }

  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const str = buf.toString('utf8');
      if (/^Content-Length:/i.test(str)) {
        useContentLength = true;
        const headerEnd = buf.indexOf('\r\n\r\n');
        if (headerEnd < 0) return;
        const header = buf.subarray(0, headerEnd).toString('utf8');
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) return;
        const len = Number(m[1]);
        const bodyStart = headerEnd + 4;
        if (buf.length < bodyStart + len) return;
        const body = buf.subarray(bodyStart, bodyStart + len).toString('utf8');
        buf = buf.subarray(bodyStart + len);
        writeMessage(handleText(body));
      } else {
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const line = buf.subarray(0, nl).toString('utf8').trim();
        buf = buf.subarray(nl + 1);
        if (!line) continue;
        writeMessage(handleText(line));
      }
    }
  });
}

module.exports = { PROTOCOL_VERSION, SERVER_INFO, TOOLS, argumentProblems, createMcpHandler, startStdioServer };

if (require.main === module) {
  startStdioServer();
}
