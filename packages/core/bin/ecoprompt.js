#!/usr/bin/env node
// EcoPrompt Coach CLI (PLAN.md Step 35)
//
// Usage:
//   npx ecoprompt "Explain how photosynthesis works" --model gpt-6-luna
//   npx ecoprompt "How many km is 26.2 miles?"
//   npx ecoprompt "Summarize this..." --compare --json
'use strict';

const core = require('../src/index.js');

function parseArgs(argv) {
  const opts = {
    modelId: core.DEFAULT_MODEL_ID,
    effort: null,
    region: 'default',
    outTokens: null,
    contextTokens: 0,
    json: false,
    compare: false,
    explain: false,
    help: false,
    positional: []
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--compare') opts.compare = true;
    else if (a === '--explain') opts.explain = true;
    else if ((a === '-m' || a === '--model') && argv[i + 1]) opts.modelId = argv[++i];
    else if ((a === '-e' || a === '--effort') && argv[i + 1]) opts.effort = argv[++i];
    else if ((a === '-r' || a === '--region') && argv[i + 1]) opts.region = argv[++i];
    else if ((a === '-o' || a === '--out') && argv[i + 1]) opts.outTokens = Number(argv[++i]);
    else if (a === '--context' && argv[i + 1]) opts.contextTokens = Number(argv[++i]);
    else opts.positional.push(a);
  }
  return opts;
}

function usage() {
  return [
    'EcoPrompt Coach CLI — AI energy, water & carbon footprint in everyday units',
    '',
    'Usage:',
    '  ecoprompt "<prompt>" [--model <id>] [--effort <level>] [--region <key>] [--out <tokens>] [--context <tokens>] [--compare] [--explain] [--json]',
    '',
    'Effort:',
    '  --effort <level>  none, low, standard (or medium), high, xhigh or max; --model must offer it.',
    '                    The model tip and --compare price each other model at that level where it',
    '                    offers it, else at its own default. A level given here is always carried,',
    '                    even when it is the model\'s default: a command line has no default already',
    '                    picked. (On the web and in the popup, leaving the default picked prices',
    '                    every other model at its own default.)',
    '',
    'Examples:',
    '  ecoprompt "Explain how photosynthesis works" --model gpt-6-luna',
    '  ecoprompt "How many km is 26.2 miles?"',
    '  ecoprompt "Write an essay on Rome" --compare --explain'
  ].join('\n');
}

function runCli(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const prompt = opts.positional.join(' ').trim();
  if (opts.help || !prompt) {
    return { code: opts.help ? 0 : 1, output: usage() };
  }

  const { engine, converters } = core.createDefaultEngine();
  if (!engine.getModel(opts.modelId)) {
    return { code: 1, output: `Unknown model "${opts.modelId}". Run with a valid catalog id (default: ${core.DEFAULT_MODEL_ID}).` };
  }
  if (opts.effort && !core.effortLevel(opts.effort)) {
    return { code: 1, output: `Unknown effort "${opts.effort}" (one of: ${Object.keys(core.EFFORT_LEVELS).join(', ')}).` };
  }
  // A level the model doesn't offer is refused, not priced raw: it would
  // match neither what was asked nor what the web and popup show.
  const effortProblem = core.effortProblem(engine.getModel(opts.modelId), opts.effort);
  if (effortProblem) return { code: 1, output: `${effortProblem}.` };

  const analysis = core.analyzePrompt(prompt);
  const instant = core.solveInstantQuery(prompt);
  const outTokens = Number.isFinite(opts.outTokens) && opts.outTokens > 0
    ? Math.round(opts.outTokens)
    : analysis.outputEstimate.estimated;
  const req = core.impactRequest({
    modelId: opts.modelId,
    inTokens: analysis.tokens,
    outTokens,
    taskMultiplier: analysis.energyMultiplier,
    effort: opts.effort,
    region: opts.region
  });
  const impact = engine.estimateImpact(req);
  const desc = core.describeImpact(impact);
  const rel = converters.forImpact(impact);
  const turn = opts.contextTokens > 0
    ? engine.estimateTurn({
        modelId: opts.modelId,
        newInputTokens: analysis.tokens,
        contextTokens: opts.contextTokens,
        outputTokens: outTokens,
        options: req.options
      })
    : null;
  const explanation = opts.explain ? core.explainImpact(impact, engine) : null;
  // Each model at the effort it offers (compareOptionsFor), as the web's Compare.
  const comparison = opts.compare
    ? engine.compareModels({
        inputTokens: analysis.tokens,
        outputTokens: outTokens,
        optionsFor: core.compareOptionsFor({ taskMultiplier: analysis.energyMultiplier, effort: opts.effort, region: opts.region })
      })
    : null;

  // Ranked by the saving each makes on this prompt, as every surface ranks them.
  // A model tip prices the switch as --compare prices that model: at the
  // level asked where the model offers it, else its own default (the carry
  // rule), even when the level asked is this model's default.
  const tips = core.coachTips(analysis, {
    engine,
    modelId: opts.modelId,
    inTokens: analysis.tokens,
    outTokens,
    taskMultiplier: analysis.energyMultiplier,
    effort: opts.effort,
    carriedEffort: opts.effort || null,
    region: opts.region,
    outputPinned: Number.isFinite(opts.outTokens) && opts.outTokens > 0
  }, prompt);

  if (opts.json) {
    // The tips are the coach's (coachTips), with the saving worked out on
    // this prompt, as the text output lists them; the analyzer's own tips
    // (fixed priors) are left out of the analysis.
    const { tips: _priors, ...analysisOut } = analysis;
    return {
      code: 0,
      output: JSON.stringify({
        instant,
        analysis: analysisOut,
        tips: core.coachTipsData(tips, prompt),
        impact,
        description: desc,
        relatable: rel,
        turn,
        explanation,
        comparison: comparison
          ? {
              best: comparison.best && comparison.best.model.id,
              worst: comparison.worst && comparison.worst.model.id,
              results: comparison.results.map((r) => ({
                id: r.model.id,
                name: r.model.name,
                grade: core.describeImpact(r).gradeText,
                whText: core.describeImpact(r).whText
              }))
            }
          : null
      }, null, 2)
    };
  }

  const lines = [];
  if (instant) {
    lines.push(`⚡ Instant answer (0 Wh — no LLM needed): ${instant.answer}${instant.detail ? `  [${instant.detail}]` : ''}`, '');
  }
  lines.push(
    `🌱 ${impact.model.name} · Grade ${desc.gradeText}${desc.chipText ? ` (${desc.chipText})` : ''}`,
    `   Tokens: ${analysis.tokens} in / ~${outTokens} out · Task: ${analysis.taskType}`,
    `   ⚡ Energy: ${core.withTechnical(rel.energy)}`,
    `   💧 Water:  ${core.withTechnical(rel.water)}`,
    `   🌍 Carbon: ${core.withTechnical(rel.carbon)}`
  );

  if (turn) {
    const tDesc = core.describeConversationTurn(turn, 2);
    if (tDesc) lines.push(`   🔁 ${tDesc.headline}`);
  }

  if (explanation) {
    lines.push(
      '',
      'Why this number:',
      `  • ${explanation.methodLine}`,
      ...(explanation.thinkingLine ? [`  • ${explanation.thinkingLine}`] : []),
      `  • ${explanation.infraLine}`,
      ...(explanation.clampLine ? [`  • ${explanation.clampLine}`] : []),
      ...(explanation.distributionLine ? [`  • ${explanation.distributionLine}`] : []),
      ...(explanation.measuredLine ? [`  • ${explanation.measuredLine}`] : [])
    );
  }

  if (comparison && comparison.best && comparison.worst) {
    lines.push('', 'Top efficient models for this prompt:');
    for (const r of comparison.results.slice(0, 4)) {
      const d = core.describeImpact(r);
      lines.push(`  • [${d.gradeText}] ${r.model.name}: ${d.whText}`);
    }
  }

  if (tips.length) {
    lines.push('', 'Coaching tips:');
    for (const row of tips.slice(0, 3)) {
      lines.push(`  • ${row.tip.title}: ${row.tip.description}${row.impact ? ` (${row.impact})` : ''}`);
    }
  }

  return { code: 0, output: lines.join('\n') };
}

module.exports = { parseArgs, runCli };

if (require.main === module) {
  const { code, output } = runCli();
  if (code === 0) console.log(output);
  else console.error(output);
  process.exit(code);
}
