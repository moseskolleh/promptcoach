#!/usr/bin/env node
// EcoPrompt Coach — Zero-Dependency MCP Server over stdio (PLAN.md Step 37)
//
// Implements the Model Context Protocol (JSON-RPC 2.0 over stdio, supporting
// both newline-delimited JSON and Content-Length framing) with zero external
// dependencies. Exposes 5 tools so AI agents can check and reduce their own
// environmental footprint:
//   - estimate_footprint
//   - coach_prompt
//   - compare_models
//   - instant_answer
//   - explain_number
'use strict';

const core = require('../../core/src/index.js');

const PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'ecoprompt-coach-mcp', version: core.data.models._metadata.version };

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
        reasoningEffort: { type: 'string', description: 'none | low | standard | high | xhigh | max' },
        regionKey: { type: 'string', description: 'Optional electricity grid region key (e.g. europe-north, france, us-west)' }
      },
      required: ['inputTokens', 'outputTokens']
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
        reasoningEffort: { type: 'string', description: 'Optional reasoning effort' },
        regionKey: { type: 'string', description: 'Optional grid region key' }
      },
      required: ['prompt']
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
        reasoningEffort: { type: 'string', description: 'Optional effort level' },
        regionKey: { type: 'string', description: 'Optional grid region key' }
      },
      required: ['inputTokens', 'outputTokens']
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
      required: ['query']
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
        reasoningEffort: { type: 'string', description: 'Optional effort level' },
        regionKey: { type: 'string', description: 'Optional grid region key' }
      }
    }
  }
];

function createMcpHandler() {
  const { engine, converters } = core.createDefaultEngine();

  function callTool(name, args = {}) {
    if (name === 'estimate_footprint') {
      const modelId = args.modelId || core.DEFAULT_MODEL_ID;
      if (!engine.getModel(modelId)) throw new Error(`Unknown modelId "${modelId}"`);
      const options = {
        reasoningEffort: args.reasoningEffort,
        regionKey: args.regionKey
      };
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
        multiTurn: turn ? core.describeConversationTurn(turn, 2) : null
      };
    }

    if (name === 'coach_prompt') {
      const prompt = String(args.prompt || '');
      const analysis = core.analyzePrompt(prompt);
      if (!analysis) throw new Error('prompt must be non-empty');
      const instant = core.solveInstantQuery(prompt);
      const modelId = args.modelId || core.DEFAULT_MODEL_ID;
      if (!engine.getModel(modelId)) throw new Error(`Unknown modelId "${modelId}"`);
      const req = core.impactRequest({
        modelId,
        inTokens: analysis.tokens,
        outTokens: analysis.outputEstimate.estimated,
        taskMultiplier: analysis.energyMultiplier,
        effort: args.reasoningEffort,
        region: args.regionKey
      });
      const impact = engine.estimateImpact(req);
      return {
        instantZeroWh: instant,
        tokens: analysis.tokens,
        taskType: analysis.taskType,
        estimatedOutputTokens: analysis.outputEstimate.estimated,
        optimizedPrompt: core.generateOptimizedPrompt(prompt),
        grade: core.describeImpact(impact),
        relatable: converters.forImpact(impact),
        tips: analysis.tips
      };
    }

    if (name === 'compare_models') {
      const cmp = engine.compareModels({
        modelIds: Array.isArray(args.modelIds) && args.modelIds.length ? args.modelIds : undefined,
        inputTokens: Number(args.inputTokens) || 100,
        outputTokens: Number(args.outputTokens) || 300,
        options: { reasoningEffort: args.reasoningEffort, regionKey: args.regionKey }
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
      if (!engine.getModel(modelId)) throw new Error(`Unknown modelId "${modelId}"`);
      const impact = engine.estimateImpact({
        modelId,
        inputTokens: Number(args.inputTokens) || 150,
        outputTokens: Number(args.outputTokens) || 400,
        options: { reasoningEffort: args.reasoningEffort, regionKey: args.regionKey }
      });
      return core.explainImpact(impact, engine);
    }

    throw new Error(`Unknown tool "${name}"`);
  }

  function handleRpc(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return null;
    // Notifications have no id and expect no response.
    if (msg.id === undefined || msg.id === null) return null;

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

  return { TOOLS, callTool, handleRpc };
}

function startStdioServer() {
  const { handleRpc } = createMcpHandler();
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
        writeMessage(handleRpc(JSON.parse(body)));
      } else {
        const nl = buf.indexOf('\n');
        if (nl < 0) return;
        const line = buf.subarray(0, nl).toString('utf8').trim();
        buf = buf.subarray(nl + 1);
        if (!line) continue;
        writeMessage(handleRpc(JSON.parse(line)));
      }
    }
  });
}

module.exports = { PROTOCOL_VERSION, SERVER_INFO, createMcpHandler, startStdioServer };

if (require.main === module) {
  startStdioServer();
}
