// EcoPrompt Coach Core — what the providers measured
//
// Per-query figures the providers themselves published from their own
// fleets, with the boundary of each, and where an estimate sits against
// them. They do not feed the estimate: a fleet figure mixes every model,
// plan and query size the provider served that month, so it cannot price
// one prompt to one model. What it can do is keep the estimate honest. When
// an estimate for a short chat query lands far above what 9 in 10 of a
// provider's real queries used, the estimate, not the provider, is the
// likelier outlier, and the user should see that.
//
// Where the same report also yields host factors (PUE, water, grid carbon),
// those go into grids.json and do feed the estimate (openai_fleet).
'use strict';

(function (root) {
  // status follows models.json: fetched = the primary document was opened
  // on checked_on; search-only = only seen quoted elsewhere.
  const PROVIDER_MEASUREMENTS = Object.freeze([
    Object.freeze({
      id: 'openai-2026-07',
      provider: 'OpenAI',
      appliesTo: /^(?:gpt-|o\d)/,
      title: 'OpenAI, Inference Water and Energy Use (December 9, 2026)',
      shortName: 'OpenAI',
      period: 'July 2026',
      published: '2026-12-09',
      kind: 'measured',
      scope: 'ChatGPT and Codex queries, all models and plans: a 0.1% sample, text, image and audio, at sites covering 27% of inference capacity (Google Cloud, Azure, CoreWeave).',
      boundary: 'All metered site IT energy, idle and spare capacity included, allocated to queries by active tokens, times each site\'s PUE. A query is one user interaction and every inference request made to answer it. Excludes training, API traffic, construction and hardware manufacturing. Water from the grid and emissions cover U.S. sites only; emissions are location-based, hourly.',
      energyWh: Object.freeze({ median: 0.33, p90: 2.7, mean: 2.9 }),
      itEnergyWh: Object.freeze({ median: 0.25, p90: 2.5, mean: 2.5 }),
      waterOnsiteMl: Object.freeze({ median: 0.002, p90: 1.0, mean: 0.97 }),
      waterGridMl: Object.freeze({ median: 0.91, p90: 11, mean: 11 }),
      waterGridNoHydroMl: Object.freeze({ median: 0.55, p90: 4.9, mean: 5.7 }),
      carbonG: Object.freeze({ median: 0.15, p90: 1.5, mean: 1.5 }),
      trend: 'Mean energy per query fell 27% from March to July 2026, while tokens per query rose.',
      pretrainingNote: 'One recent flagship model\'s pretraining works out to 2.43 Wh per query so far (October 7, 2026); OpenAI advises against adding this unfinished amortization to inference.',
      sources: Object.freeze([
        Object.freeze({ url: 'https://cdn.openai.com/pdf/inference-energy-and-water-use.pdf', status: 'fetched', checked_on: '2026-12-23' }),
        Object.freeze({ url: 'https://openai.com/index/how-much-water-and-electricity-does-ai-use/', status: 'fetched', checked_on: '2026-12-23' })
      ])
    }),
    Object.freeze({
      id: 'google-2025',
      provider: 'Google',
      appliesTo: /^gemini-/,
      title: 'Elsworth et al. (Google), Measuring the environmental impact of delivering AI at Google Scale (arXiv:2508.15734, August 2025)',
      shortName: 'Google',
      period: '2025',
      published: '2025-08',
      kind: 'measured',
      scope: 'Gemini Apps text prompts.',
      boundary: 'Active accelerators, host systems, provisioned idle machines and facility overhead. Median only. A 2025 fleet: no Gemini 4 model existed yet.',
      energyWh: Object.freeze({ median: 0.24 }),
      waterOnsiteMl: Object.freeze({ median: 0.26 }),
      sources: Object.freeze([
        Object.freeze({ url: 'https://arxiv.org/abs/2508.15734', status: 'search-only', checked_on: '2026-12-23', note: 'figures as quoted in OpenAI\'s fetched report (section 2); arxiv.org could not be opened from the build environment' })
      ])
    })
  ]);

  // Input plus output tokens up to which a request counts as one ordinary
  // chat exchange, for the wording of the comparison only.
  const CHAT_SIZED_TOKENS = 4000;

  /** The provider measurement that covers a model (an engine model or catalog entry), or null. */
  function providerMeasurementFor(model) {
    if (!model) return null;
    const id = model.id || model.model_id;
    const provider = model.provider;
    if (typeof id !== 'string') return null;
    return PROVIDER_MEASUREMENTS.find((m) => m.provider === provider && m.appliesTo.test(id)) || null;
  }

  const roundTo = (x) => (x >= 10 ? Math.round(x) : x >= 1 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100);
  // A provider's figure is shown as published: re-rounding 0.33 to "0.330"
  // would claim a precision the report doesn't.
  const wh = (x) => `${x} Wh`;

  /**
   * Where an estimate sits against the provider's measured fleet, or null
   * when no measurement covers the model. Compares energy only: the one
   * figure every disclosure reports on a boundary close to the engine's.
   *
   * position: 'below-median' | 'typical' | 'upper-tail' | 'above-p90' | 'above-median'
   *   typical     the range overlaps median–P90 (or the median, when no P90 was published)
   *   above-median  only a median was published, and the low end is above it
   *   upper-tail  the low end is above the median and the high end above P90
   *   above-p90   even the low end is above the measured P90
   *
   * verdict is one short line for under the grade: "OpenAI's measured
   * median: 0.33 Wh · this estimate's top is likely too high".
   */
  function measuredContext(impact) {
    if (!impact || !impact.model || !impact.energy) return null;
    const m = providerMeasurementFor(impact.model);
    if (!m) return null;
    const range = impact.energy.range || {};
    const low = Number.isFinite(range.lowWh) ? range.lowWh : impact.energy.wh;
    const high = Number.isFinite(range.highWh) ? range.highWh : (range.floor ? null : impact.energy.wh);
    const med = m.energyWh.median;
    const p90 = Number.isFinite(m.energyWh.p90) ? m.energyWh.p90 : null;

    let position;
    if (p90 !== null && low > p90) position = 'above-p90';
    else if (high !== null && high < med) position = 'below-median';
    else if (p90 !== null && low > med && high !== null && high > p90) position = 'upper-tail';
    else if (p90 === null && low > med) position = 'above-median';
    else position = 'typical';

    const highOverP90 = p90 !== null && high !== null ? high / p90 : null;
    const pieces = [`median ${wh(med)}`];
    if (p90 !== null) pieces.push(`9 in 10 under ${wh(p90)}`);
    if (Number.isFinite(m.energyWh.mean)) pieces.push(`mean ${wh(m.energyWh.mean)}`);
    const headline = `${m.shortName} measured its own ${m.provider === 'OpenAI' ? 'ChatGPT and Codex' : 'Gemini Apps'} queries (${m.period}): ${pieces.join(' · ')}.`;

    // Only blame hidden reasoning when the estimate has some, and only call a
    // request unlikely to sit in the measured top decile when it is a single
    // chat-sized exchange: long agentic jobs (Codex) are what fill that decile.
    const thinks = !!(impact.estimate && impact.estimate.thinkingTokens && impact.estimate.thinkingTokens.highTokens > 0);
    const tokens = impact.tokens ? (impact.tokens.input || 0) + (impact.tokens.output || 0) : Infinity;
    const chatSized = tokens <= CHAT_SIZED_TOKENS;
    const because = thinks ? ': the hidden-reasoning assumption behind it is probably high' : '';

    let comparison;
    if (p90 === null) {
      // A median alone: say how far from it the estimate sits, no more.
      const span = low > med ? `${roundTo(low / med)}–${roundTo((high || low) / med)}× the median` : (high !== null && high < med ? 'below the median' : 'around the median');
      comparison = `This estimate is ${span} prompt ${m.shortName} measured in ${m.period}, a fleet older than this model; ${m.shortName} published no upper percentile to compare with.`;
    } else if (position === 'above-p90') {
      comparison = chatSized
        ? `Even the low end of this estimate is above 9 in 10 of the queries ${m.shortName} measured, which is unlikely for one chat answer${because}.`
        : `Even the low end of this estimate is above 9 in 10 of the queries ${m.shortName} measured; long requests do land there${because ? `, though ${because.slice(2)}` : ''}.`;
    } else if (highOverP90 !== null && highOverP90 >= 3) {
      comparison = `The upper end of this estimate is ${roundTo(highOverP90)}× the 90th percentile ${m.shortName} measured, so read it as a worst case${because}.`;
    } else if (position === 'below-median') {
      comparison = `This estimate is below the median query ${m.shortName} measured.`;
    } else {
      comparison = `This estimate is in the range ${m.shortName} measured for real queries.`;
    }
    // One short line for under the grade: the measured median, then which
    // way the estimate sits against what was measured.
    const anchor = `${m.shortName}'s measured median${p90 === null ? ` (${m.period})` : ''}: ${wh(med)}`;
    let verdict;
    if (p90 === null) {
      verdict = position === 'above-median'
        ? `${anchor} · this estimate is above it`
        : high !== null && high < med
          ? `${anchor} · this estimate is below it`
          : `${anchor} · this estimate spans it`;
    } else if (position === 'above-p90') {
      verdict = chatSized
        ? `${anchor} · this estimate is likely too high`
        : `${anchor} · requests this long are in its largest 10%`;
    } else if (highOverP90 !== null && highOverP90 >= 3) {
      verdict = `${anchor} · this estimate's top is likely too high`;
    } else if (position === 'below-median') {
      verdict = `${anchor} · this estimate is below it`;
    } else {
      verdict = `${anchor} · this estimate is within what ${m.shortName} measured`;
    }
    // A plain copy, so the context serializes (the MCP server returns JSON).
    const { appliesTo, ...measurement } = m;
    return {
      measurement,
      position,
      lowWh: low,
      highWh: high,
      highOverP90,
      headline,
      comparison,
      verdict,
      line: `${headline} ${comparison}`
    };
  }

  const MeasuredModule = { PROVIDER_MEASUREMENTS, providerMeasurementFor, measuredContext };

  if (root) {
    root.EcoPromptCore = root.EcoPromptCore || {};
    Object.assign(root.EcoPromptCore, MeasuredModule);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = MeasuredModule;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
