// EcoPrompt Coach Core — Presentation (PLAN.md Step 13)
//
// What every surface shows the same way, so the extension, the web app and
// the mobile app can't drift apart:
//   - the grade palette, as colours and as dots
//   - technical figures, with one rounding rule
//   - how to label an impact, an estimate's range and method (Step 8)
//   - the estimateImpact request built from a surface's inputs
//   - quick per-model grades for a model picker
//   - the coach's one-click tip actions: trim, "≤100 words", a greener model
// No DOM here: each surface draws these its own way.

'use strict';

// The analyzer, for the trim action: required in Node; in a browser the
// core bundle has already put it on EcoPromptCore.
function presentAnalyzer() {
  return typeof module !== 'undefined' && module.exports ? require('./analyzer.js') : globalThis.EcoPromptCore;
}

/** calculator.js (effort levels and vocabularies), the same way. */
function presentCalculator() {
  return typeof module !== 'undefined' && module.exports ? require('./calculator.js') : globalThis.EcoPromptCore;
}

/** measured.js, loaded lazily: it is a sibling module in Node and part of the bundle in a page. */
function presentMeasured() {
  return typeof module !== 'undefined' && module.exports ? require('./measured.js') : globalThis.EcoPromptCore;
}

// ---------------------------------------------------------------------------
// Grade palette
// ---------------------------------------------------------------------------

/** Each grade's colour. The CSS custom properties --grade-a…e must match. */
const GRADE_COLORS = Object.freeze({
  A: '#10B981',
  B: '#84CC16',
  C: '#F59E0B',
  D: '#F97316',
  E: '#EF4444'
});

/** Each grade as a distinct shape/dot, so A and B differ without colour alone (PLAN.md Step 44). */
const GRADE_DOTS = Object.freeze({ A: '🟢', B: '🟩', C: '🟡', D: '🟠', E: '🔴' });

function gradeColor(grade) {
  return GRADE_COLORS[grade] || null;
}

function gradeDot(grade) {
  return GRADE_DOTS[grade] || '⚪';
}

/**
 * A CSS background for a described impact: its grade's colour, or for a
 * grade range ("B–E") a gradient from its low grade to its high one
 * (PLAN.md Step 8). Null without a description.
 */
function gradeBackground(desc) {
  if (!desc) return null;
  const from = GRADE_COLORS[desc.gradeLow];
  return desc.gradeHigh && desc.gradeHigh !== desc.gradeLow
    ? `linear-gradient(135deg, ${from}, ${GRADE_COLORS[desc.gradeHigh]})`
    : from;
}

// ---------------------------------------------------------------------------
// Technical figures
// ---------------------------------------------------------------------------

/**
 * The one rounding rule for every technical figure: three significant
 * figures, never more than three decimals. 0.052, 1.23, 16.7, 412.
 */
function figure(value) {
  const a = Math.abs(value);
  const decimals = a >= 99.95 ? 0 : a >= 9.995 ? 1 : a >= 0.9995 ? 2 : 3;
  return value.toFixed(decimals);
}

// From 1000 of the unit, the next unit up: 1.20 kWh, not 1200 Wh.
function figureIn(value, unit, bigUnit) {
  return Math.abs(value) >= 999.5 ? `${figure(value / 1000)} ${bigUnit}` : `${figure(value)} ${unit}`;
}

/** Wh as a short technical figure: 0.052 Wh, 1.23 Wh, 16.7 Wh, 1.20 kWh. */
function formatWh(wh) {
  return figureIn(wh, 'Wh', 'kWh');
}

/** Water: 0.420 mL, 4.20 mL, 42.0 mL, 1.20 L. */
function formatMl(ml) {
  return figureIn(ml, 'mL', 'L');
}

/** Carbon: 0.231 g CO₂e, 23.1 g CO₂e, 1.20 kg CO₂e. */
function formatG(g) {
  return figureIn(g, 'g CO₂e', 'kg CO₂e');
}

/** A grid's carbon intensity, from kg CO₂e/kWh: "353 g CO₂e/kWh". */
function formatCif(cifKgPerKwh) {
  return `${Math.round(cifKgPerKwh * 1000)} g CO₂e/kWh`;
}

/** A count of things, tokens say: "12,400". */
function formatCount(n) {
  return Math.round(n).toLocaleString('en-US');
}

/**
 * Two formatted ends as one range, sharing the unit when both ends have it:
 * "0.520 Wh" and "16.7 Wh" make "0.520–16.7 Wh". A missing high end is a
 * floor, "≥ 0.520 Wh".
 */
function joinRange(lowText, highText) {
  if (highText === null || highText === undefined) return `≥ ${lowText}`;
  if (lowText === highText) return lowText;
  const lo = /^(\S+) (.+)$/.exec(lowText);
  const hi = /^(\S+) (.+)$/.exec(highText);
  if (lo && hi && lo[2] === hi[2]) return `${lo[1]}–${hi[1]} ${lo[2]}`;
  return `${lowText} – ${highText}`;
}

function formatWhRange(lowWh, highWh) {
  return joinRange(formatWh(lowWh), highWh === null ? null : formatWh(highWh));
}

/**
 * An everyday figure with its technical one, "4 minutes of an LED bulb
 * (0.667 Wh)", or the technical figure alone where no everyday unit held
 * it and the two are the same text.
 */
function withTechnical(rel) {
  return rel.secondary && rel.secondary !== rel.primary ? `${rel.primary} (${rel.secondary})` : rel.primary;
}

/** The technical figure to set beside an everyday one: '' when the primary already is it. */
function technicalBeside(rel) {
  return rel.secondary && rel.secondary !== rel.primary ? rel.secondary : '';
}

/** figure(), and past 999 three significant figures with separators: 2,440, 12,300. */
function wideFigure(value) {
  const a = Math.abs(value);
  if (a < 999.5) return figure(value);
  const step = 10 ** (Math.floor(Math.log10(a)) - 2);
  return formatCount(Math.round(value / step) * step);
}

// Each metric's technical unit and the one a thousand of it makes.
const TECHNICAL_UNITS = Object.freeze({ energy: ['Wh', 'kWh'], water: ['mL', 'L'], carbon: ['g CO₂e', 'kg CO₂e'] });

/**
 * One prefix for technical figures shown together, such as a Compare column
 * no everyday unit fits: the larger unit when every figure reaches a
 * thousand of the smaller ("1.20–2.44 kWh" over "3.10 kWh"), else the
 * smaller one, past 999 in three significant figures ("37.5–563 Wh" over
 * "65.3–2,440 Wh"). So down the column a bigger number is a bigger amount,
 * never "563 Wh" above "2.44 kWh". Returns a formatter for one figure of
 * that metric ('energy', 'water' or 'carbon').
 */
function columnFigureFormat(metric, values) {
  const units = TECHNICAL_UNITS[metric];
  if (!units) throw new Error(`columnFigureFormat: unknown metric ${metric}`);
  const [unit, bigUnit] = units;
  const shown = (values || []).filter((v) => Number.isFinite(v) && v > 0);
  const big = shown.length > 0 && shown.every((v) => v >= 999.5);
  return big ? (v) => `${wideFigure(v / 1000)} ${bigUnit}` : (v) => `${wideFigure(v)} ${unit}`;
}

// ---------------------------------------------------------------------------
// Labelling an impact (PLAN.md Step 8)
// ---------------------------------------------------------------------------

// What each estimator is called on screen, in plain words.
const METHOD_CHIPS = {
  tier: 'Estimate · from similar models',
  'active-params': 'Estimate · from model size'
};

// The note on every estimate: the direction the estimate errs in.
const ESTIMATE_NOTE = 'Probably an overestimate';

// The grades, cheapest first (GRADE_BANDS order).
const GRADE_ORDER = Object.freeze(Object.keys(GRADE_COLORS));

/** The grades from low to high inclusive; a null high (a floor) runs to the last grade. */
function gradesBetween(low, high) {
  const from = GRADE_ORDER.indexOf(low);
  if (from < 0) return [];
  const to = high === null || high === undefined ? GRADE_ORDER.length - 1 : GRADE_ORDER.indexOf(high);
  return GRADE_ORDER.slice(from, Math.max(from, to) + 1);
}

/** "most likely about 2.48 Wh", or null without a figure. */
function likelyPhrase(wh) {
  return Number.isFinite(wh) ? `most likely about ${formatWh(wh)}` : null;
}

/**
 * How to label an impact from ImpactEngine.estimateImpact (PLAN.md Step 8).
 * A measured or benchmarked model keeps its single number and grade. A model
 * nobody has measured shows its range, its method, a grade range whenever the
 * range crosses a band, and "Probably an overestimate": the estimates are
 * built from 2025 models on 2025 hardware, the chosen direction of error
 * (PLAN.md Step 2).
 *
 * whText is the figure to show: the range for a model that thinks, "≥ …" for
 * a floor, the point otherwise (with rangeText beside it). gradeLow and
 * gradeHigh are for colour; gradeHigh is null for a floor; gradeSpan lists
 * every grade the range covers. chipText is the method chip and the note
 * together, for a surface with room for one chip.
 *
 * likelyWh is the one figure to lead with: the median of the engine's
 * simulated runs when `distribution` (engine.estimateDistribution for the
 * same query) is given, else the range's geometric centre for a model that
 * thinks, else the figure itself. Null for a floor, which has no likeliest
 * value. likelyText words it: "most likely about 2.48 Wh".
 */
function describeImpact(impact, distribution = null) {
  const grade = impact.grade;
  const range = impact.energy.range;
  if (!range) {
    const wh = impact.energy.wh;
    return {
      estimated: false,
      method: null,
      methodChip: null,
      chipText: null,
      rangeOnly: false,
      floor: false,
      lowWh: wh,
      highWh: wh,
      likelyWh: wh,
      likelyText: likelyPhrase(wh),
      whText: formatWh(wh),
      rangeText: null,
      gradeText: grade.grade,
      gradeLow: grade.grade,
      gradeHigh: grade.grade,
      gradeSpan: [grade.grade],
      gradeLabel: `Eco-grade ${grade.grade}`,
      note: null,
      noteReason: null
    };
  }
  const low = grade.range.low;
  const high = grade.range.high;
  const method = impact.estimate ? impact.estimate.method : null;
  const methodChip = METHOD_CHIPS[method] || 'Estimate';
  const note = ESTIMATE_NOTE;
  const rangeText = formatWhRange(range.lowWh, range.highWh);
  const median = distribution && distribution.energy && distribution.energy.p50Wh;
  const likelyWh = range.floor
    ? null
    : Number.isFinite(median) && median > 0
      ? median
      : range.rangeOnly
        ? Math.sqrt(range.lowWh * range.highWh)
        : impact.energy.wh;
  const thinks = !!(impact.estimate && impact.estimate.thinkingTokens && impact.estimate.thinkingTokens.highTokens > 0);
  let gradeText;
  let gradeLabel;
  if (range.floor) {
    gradeText = `≥ ${low}`;
    gradeLabel = `Eco-grade ${low} or worse`;
  } else if (low === high) {
    gradeText = low;
    gradeLabel = `Eco-grade ${low}`;
  } else {
    gradeText = `${low}–${high}`;
    gradeLabel = `Eco-grade ${low} to ${high}`;
  }
  return {
    estimated: true,
    method,
    methodChip,
    chipText: `${methodChip} · ${note.charAt(0).toLowerCase()}${note.slice(1)}`,
    rangeOnly: range.rangeOnly,
    floor: range.floor,
    lowWh: range.lowWh,
    highWh: range.highWh,
    likelyWh,
    likelyText: likelyPhrase(likelyWh),
    whText: range.rangeOnly ? rangeText : formatWh(impact.energy.wh),
    rangeText,
    gradeText,
    gradeLow: low,
    gradeHigh: high,
    gradeSpan: gradesBetween(low, high),
    gradeLabel,
    note,
    noteReason: range.floor
      ? 'Several agents answer at once and nobody publishes how many, so this is one agent\'s least.'
      : thinks
        ? 'Hidden thinking is priced from 2025 models on 2025 hardware; newer hardware likely costs less.'
        : 'Built from 2025 models on 2025 hardware; newer hardware likely costs less.'
  };
}

/**
 * What can honestly be said when `better` replaces `worse` on the same
 * query. Two single numbers give a percentage, as compareModels does. With
 * an estimate on either side, a percentage only when better's dearest end
 * is below worse's cheapest, and then "at least" that much; overlapping
 * ranges give "probably less", never a number (PLAN.md Step 27).
 * Returns null when there is no saving to claim.
 *
 * @returns {{claim: 'percent'|'probably', percentage: number|null, atLeast: boolean, energyWh: number|null}|null}
 */
function savingClaim(better, worse) {
  const a = describeImpact(better);
  const b = describeImpact(worse);
  if (!a.estimated && !b.estimated) {
    const aWh = better.energy.wh;
    const bWh = worse.energy.wh;
    if (!(bWh > 0) || aWh >= bWh) return null;
    return {
      claim: 'percent',
      // Never round a real saving up to "100% less energy".
      percentage: Math.min(aWh > 0 ? 99 : 100, Math.round(((bWh - aWh) / bWh) * 100)),
      atLeast: false,
      energyWh: bWh - aWh
    };
  }
  // A floor has no dearest end, so nothing is certain about it.
  if (a.highWh !== null && b.lowWh > 0 && a.highWh < b.lowWh) {
    const percentage = Math.floor(((b.lowWh - a.highWh) / b.lowWh) * 100);
    if (percentage > 0) return { claim: 'percent', percentage, atLeast: true, energyWh: b.lowWh - a.highWh };
  }
  if (!a.floor && better.energy.wh < worse.energy.wh) {
    return { claim: 'probably', percentage: null, atLeast: false, energyWh: null };
  }
  return null;
}

/**
 * Each row of a comparison measured against its greenest row, the first in
 * compareModels order, so a Compare row can lead with one figure.
 *
 *   greenest  the first row: "Greenest", or "Likely greenest" when another
 *             row's range overlaps it
 *   tie       the first row, when no other row is clearly or even probably
 *             above it (the same figure, or identical ranges): no greenest
 *             is named, and the text is empty; each other row says "No
 *             clear difference from …" or "Same as …"
 *   times     clear of the greenest (savingClaim gives a percentage): the
 *             ratio of the two likeliest figures (describeImpact likelyWh),
 *             "≈ 30× Gemini 3.5 Flash-Lite"; two measured figures drop the ≈
 *   atLeast   a floor clear of the greenest's top, from its least:
 *             "at least 12× Gemini 3.5 Flash-Lite"
 *   overlap   the ranges overlap, so no number: "Probably more than … ·
 *             ranges overlap", or "No clear difference from …"
 *   same      the same single figure: "Same as …"
 *
 * ratio is the number behind times and atLeast, else null. Energy only.
 * @returns {Array<{kind: string, ratio: number|null, ratioText: string|null, text: string}>}
 */
function versusGreenest(results) {
  const list = Array.isArray(results) ? results.filter(Boolean) : [];
  if (!list.length) return [];
  const best = list[0];
  const b = describeImpact(best);
  const name = best.model.name;
  let anyAbove = false;
  const rows = list.map((r, i) => {
    if (i === 0) return null;
    const d = describeImpact(r);
    const claim = savingClaim(best, r);
    if (claim) anyAbove = true;
    if (claim && claim.claim === 'percent') {
      const floor = d.floor;
      const ratio = floor ? d.lowWh / b.highWh : d.likelyWh / b.likelyWh;
      const ratioText = formatRatio(floor ? d.lowWh : d.likelyWh, floor ? b.highWh : b.likelyWh);
      if (ratioText) {
        const kind = floor ? 'atLeast' : 'times';
        const lead = floor ? 'at least ' : (b.estimated || d.estimated ? '≈ ' : '');
        return { kind, ratio, ratioText, text: `${lead}${ratioText} ${name}` };
      }
    }
    if (claim && claim.claim === 'probably') {
      return { kind: 'overlap', ratio: null, ratioText: null, text: `Probably more than ${name} · ranges overlap` };
    }
    if (!b.estimated && !d.estimated && r.energy.wh === best.energy.wh) {
      return { kind: 'same', ratio: null, ratioText: null, text: `Same as ${name}` };
    }
    return { kind: 'overlap', ratio: null, ratioText: null, text: `No clear difference from ${name}` };
  });
  // Nothing even probably above the first row: no row is the greenest.
  if (list.length > 1 && !anyAbove) {
    rows[0] = { kind: 'tie', ratio: null, ratioText: null, text: '' };
    return rows;
  }
  const clear = rows.slice(1).every((row) => row.kind === 'times' || row.kind === 'atLeast');
  rows[0] = { kind: 'greenest', ratio: null, ratioText: null, text: clear ? 'Greenest' : 'Likely greenest' };
  return rows;
}

/** A percentage claim's size: "57%", or "at least 54%" from two ranges. */
function savingPercent(claim) {
  return `${claim.atLeast ? 'at least ' : ''}${claim.percentage}%`;
}

/** "57% less energy" or "at least 54% less energy". */
function savingPhrase(claim) {
  return `${savingPercent(claim)} less energy`;
}

// ---------------------------------------------------------------------------
// The estimateImpact request
// ---------------------------------------------------------------------------

/**
 * The one effort rule, for the thinking switch a surface prices: said
 * outright (true or false), it stands; otherwise a picked thinking level
 * means thinking is on and "none" means off. With no effort either it stays
 * unknown, so the engine prices the model's own default state, and picking
 * a model's default level prices exactly like picking nothing. The web
 * coach, popup, pill, CLI, MCP server and SDK all price with it.
 */
function thinkingFor(effort, thinkingOn) {
  if (typeof thinkingOn === 'boolean') return thinkingOn;
  const level = presentCalculator().effortLevel(effort);
  return level ? level !== 'none' : undefined;
}

/**
 * The estimateImpact options for a surface's inputs:
 *   { taskMultiplier, effort, thinkingOn, multiAgent, region, embodied }
 * A missing effort or the 'default' region leaves the engine's own default.
 * thinkingOn follows the one effort rule (thinkingFor): as the surface says
 * when it knows, else from the effort picked, else unknown.
 */
function impactOptions(inputs = {}) {
  const tm = Number(inputs.taskMultiplier);
  const opts = {
    taskMultiplier: Number.isFinite(tm) && tm > 0 ? tm : 1,
    reasoningEffort: inputs.effort || undefined,
    thinkingOn: thinkingFor(inputs.effort, inputs.thinkingOn),
    multiAgent: inputs.multiAgent === true,
    regionKey: inputs.region && inputs.region !== 'default' ? inputs.region : undefined,
    includeEmbodied: inputs.embodied !== false
  };
  if (inputs.floorOnly === true) opts.floorOnly = true;
  return opts;
}

/**
 * The estimateImpact request for a surface's inputs: the options above plus
 * { modelId, inTokens, outTokens }. The coach, a share link, the library,
 * the pill and history re-scoring all price a query with it, so the same
 * inputs give the same number on every surface.
 */
function impactRequest(inputs) {
  return {
    modelId: inputs.modelId,
    inputTokens: inputs.inTokens,
    outputTokens: inputs.outTokens,
    options: impactOptions(inputs)
  };
}

// ---------------------------------------------------------------------------
// Quick per-model grades
// ---------------------------------------------------------------------------

/** Two provider names in the order every model list uses: A to Z, case ignored ("xAI" among the X's). */
function compareProviders(a, b) {
  return String(a).localeCompare(String(b), 'en', { sensitivity: 'base' });
}

/**
 * Models grouped by provider for a picker: [[provider, models], …], the
 * providers A to Z (compareProviders), each group in catalog order. The
 * web's model select, Compare picker and Explorer, and the popup's model
 * select and checklist all list providers this way.
 */
function providerGroups(models) {
  const groups = new Map();
  for (const m of Array.isArray(models) ? models : []) {
    if (!groups.has(m.provider)) groups.set(m.provider, []);
    groups.get(m.provider).push(m);
  }
  return [...groups.entries()].sort((a, b) => compareProviders(a[0], b[0]));
}

/** The typical short query a model's quick grade is taken at. */
const QUICK_QUERY = Object.freeze({ inTokens: 100, outTokens: 300 });

/** A model's impact at the quick query, with the surface's other inputs. */
function quickImpact(engine, modelId, inputs = {}) {
  return engine.estimateImpact(impactRequest({ ...inputs, ...QUICK_QUERY, modelId }));
}

/**
 * describeImpact at the quick query for each model, by id; null when a model
 * can't be priced. Each model is priced at the effort picking it would leave
 * it on (effortFor of inputs.effort): the level where it offers it, else its
 * own default. So a model list's grade is the one picking the model gives.
 */
function quickGrades(engine, models, inputs = {}) {
  const out = {};
  for (const m of models) {
    const model = engine.getModel(m.id);
    const impact = model ? quickImpact(engine, m.id, { ...inputs, ...switchedEffort(model, inputs.effort) }) : null;
    out[m.id] = impact ? describeImpact(impact) : null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tip actions
// ---------------------------------------------------------------------------

/** The least saving, in percent, worth offering a model switch for. */
const SWITCH_MIN_PERCENT = 15;

/** A prompt with an output budget: "… Answer in ≤100 words." */
function withWordBudget(text, words = 100) {
  const t = String(text || '').trim();
  const ask = `Answer in ≤${words} words.`;
  if (!t) return ask;
  return `${t}${/[.!?]$/.test(t) ? ' ' : '. '}${ask}`;
}

const BUDGET_WORD_NUMS = Object.freeze({
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  dozen: 12, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100
});
const BUDGET_NUM_TOKEN = new RegExp(`\\b(\\d{1,5}|${Object.keys(BUDGET_WORD_NUMS).join('|')})\\b`, 'i');

/**
 * Halve an explicit long output budget in place ("in 2000 words" → "in 1000 words")
 * outside protected spans (PLAN.md Step 23). Falls back to withWordBudget if no
 * numeric budget phrase can be located.
 */
function halveLengthBudget(text) {
  const full = String(text || '');
  if (!full.trim()) return full;
  const A = presentAnalyzer();
  const ctx = A.createPromptContext(full);
  const budget = A.detectOutputBudget(ctx);
  if (!budget || !budget.phrase) return withWordBudget(full, 100);
  const escaped = budget.phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hit = new RegExp(escaped, 'i').exec(ctx.masked);
  if (!hit) return withWordBudget(full, 100);
  const edge = 6000;
  const offset = ctx.windowed && hit.index >= edge + 2
    ? full.length - edge + (hit.index - edge - 2)
    : hit.index;
  const originalPhrase = full.slice(offset, offset + hit[0].length);
  const numHit = BUDGET_NUM_TOKEN.exec(originalPhrase);
  if (!numHit) return withWordBudget(full, 100);
  const key = numHit[1].toLowerCase();
  const n = BUDGET_WORD_NUMS[key] !== undefined ? BUDGET_WORD_NUMS[key] : Number(key);
  if (!(n > 1)) return full;
  const halved = Math.max(1, Math.round(n / 2));
  let replaced = originalPhrase.slice(0, numHit.index) + String(halved) + originalPhrase.slice(numHit.index + numHit[0].length);
  if (halved === 1) replaced = replaced.replace(/\b(sentence|paragraph|line|bullet|point|item|step|word|token|character|char)s\b/i, '$1');
  return full.slice(0, offset) + replaced + full.slice(offset + hit[0].length);
}

/** A multiplier ratio for receipts and summaries: "3.3×", "0.6×", "12×", "1,149×". */
function formatRatio(numerator, denominator) {
  if (!(numerator > 0) || !(denominator > 0)) return null;
  const r = numerator / denominator;
  return `${r >= 9.95 ? formatCount(r) : r.toFixed(1)}×`;
}

/**
 * A post-reply receipt (PLAN.md Step 19): what the observed answer actually
 * cost, how that compares with the pre-send token estimate, and what a
 * "≤150 words" cap (~200 tokens) would have cost on a long reply.
 */
function describeReceipt({ observed, estimated = null, capped = null, outTokensObs, outTokensEst = null, thinkSeconds = null }) {
  const obsDesc = describeImpact(observed);
  const tokens = Math.max(0, Math.round(Number(outTokensObs) || 0));
  const tokensText = formatCount(tokens);
  const thinkNote = Number.isFinite(thinkSeconds) && thinkSeconds > 0 ? ` · thought ${Math.round(thinkSeconds)}s` : '';
  const estTokens = Number.isFinite(outTokensEst) && outTokensEst > 0
    ? Math.round(outTokensEst)
    : (estimated && estimated.tokens && estimated.tokens.output > 0 ? Math.round(estimated.tokens.output) : null);

  let comparison = null;
  if (estTokens && tokens > 0) {
    const rel = Math.abs(tokens - estTokens) / estTokens;
    if (rel <= 0.15) {
      comparison = `Within ${Math.round(rel * 100)}% of the pre-send estimate (${formatCount(estTokens)} tokens).`;
    } else if (tokens > estTokens) {
      comparison = `That's ${formatRatio(tokens, estTokens)} the pre-send estimate (${formatCount(estTokens)} tokens).`;
    } else {
      comparison = `Shorter than estimated (${formatRatio(tokens, estTokens)} of ${formatCount(estTokens)} tokens).`;
    }
  }

  let capHint = null;
  if (capped && tokens > 240 && capped.energy.wh < observed.energy.wh * 0.85) {
    const capDesc = describeImpact(capped);
    const fig = capDesc.estimated && capDesc.rangeOnly ? capDesc.whText : `about ${capDesc.whText}`;
    capHint = `A "≤150 words" cap would have been ${fig}.`;
  }

  return {
    pillText: `${tokensText} tok · ${obsDesc.whText}`,
    gradeText: obsDesc.gradeText,
    gradeLow: obsDesc.gradeLow,
    gradeHigh: obsDesc.gradeHigh,
    gradeLabel: obsDesc.gradeLabel,
    estimated: obsDesc.estimated,
    whText: obsDesc.whText,
    headline: `This answer: ${tokensText} ${tokens === 1 ? 'token' : 'tokens'} · ${obsDesc.whText} · grade ${obsDesc.gradeText}${thinkNote}`,
    comparison,
    capHint
  };
}

/**
 * A meaningfully greener model for the same query, or null. Nano-class
 * models are left out: "switch to a 1B model" isn't credible advice for
 * general tasks, and Small (Haiku/mini/Flash class) is the floor the tip
 * itself recommends. Thinking models count too: every 2026 model thinks,
 * and only a saving the ranges support is offered, never a percentage
 * between overlapping estimates nor a switch for "probably less".
 *
 * @param inputs the coach's inputs, as for impactRequest
 * @param accept optional test a candidate model must pass (Compare's first
 *   view leaves out models whose range spans three grades)
 * @returns {{model: object, claim: object}|null}
 */
function greenerModel(engine, inputs, minPercent = SWITCH_MIN_PERCENT, accept = null) {
  const ids = engine.listModels()
    .filter((m) => m.sizeClass !== 'Nano' && (!accept || m.id === inputs.modelId || accept(m)))
    .map((m) => m.id);
  if (!ids.includes(inputs.modelId)) ids.push(inputs.modelId);
  // Each model is priced at the effort a switch would leave it on
  // (effortFor): the level picked when it offers that level, else its own
  // default. So the saving claimed is the one the user gets. A pick of the
  // current model's default carries nothing over, as no pick wouldn't,
  // unless the surface keeps a wanted level apart from the model's
  // (inputs.carriedEffort: the web, the popup and the pill keep the level
  // the user picked, or the saved setting, across models).
  const carried = inputs.carriedEffort !== undefined
    ? inputs.carriedEffort
    : effortFor(engine.getModel(inputs.modelId), inputs.effort);
  const results = [];
  for (const id of ids) {
    const at = id === inputs.modelId ? inputs : { ...inputs, modelId: id, ...switchedEffort(engine.getModel(id), carried) };
    const impact = engine.estimateImpact(impactRequest(at));
    if (impact) results.push(impact);
  }
  results.sort((a, b) => a.energy.wh - b.energy.wh);
  const current = results.find((r) => r.model.id === inputs.modelId);
  if (!current) return null;
  // Every model the ranges say is clearly greener, greenest first (compare
  // order). A switch inside the same provider comes first: the user can make
  // it in the app they already use, without moving their work elsewhere.
  const greener = [];
  for (const r of results) {
    if (r.model.id === inputs.modelId) continue;
    const claim = savingClaim(r, current);
    if (claim && claim.claim === 'percent' && claim.percentage >= minPercent) greener.push({ model: r.model, claim });
  }
  if (!greener.length) return null;
  return greener.find((g) => g.model.provider === current.model.provider) || greener[0];
}

// Each effort level's name for a model with no provider vocabulary.
const GENERIC_EFFORT_LABELS = Object.freeze({ none: 'Off', low: 'Low', standard: 'Standard', high: 'High', xhigh: 'Extra high', max: 'Max' });

/** An effort level as the model's provider names it ("Medium" for OpenAI's standard), else its generic name. */
function effortLabel(model, level) {
  const option = model ? effortOptions(model).find((o) => o.level === level) : null;
  return option ? option.label : (GENERIC_EFFORT_LABELS[level] || String(level));
}

// Labels that name an amount of effort, so copy says "High effort". Any
// other label is a provider's named mode ("Instant", "Fast", "Expert",
// "Thinking") and reads alone, as on the web's segments and the popup.
const EFFORT_WORDS = new Set(['Minimal', 'Light', 'Low', 'Medium', 'Standard', 'High', 'Extra high', 'Max']);

/**
 * An effort label (effortLabel, effortOptions) as copy names it: "High
 * effort", a named mode alone ("Fast", "Instant"), and a generic Off as
 * "Thinking off".
 */
function effortPhrase(label, level) {
  if (level === 'none') return label === 'Off' ? 'Thinking off' : label;
  return EFFORT_WORDS.has(label) ? `${label} effort` : label;
}

/**
 * A level picked for one model as Compare names it for all of them: the
 * shared level in generic words ("Low effort", "Max effort", "Thinking
 * off"), then the coach model's own word for it where that differs ("Low
 * effort (Fast on Grok 4.7)"). Compare prices every other row at that
 * model's own Low, not at a mode called Fast, so the line must not read as
 * if only Grok's mode were meant.
 */
function sharedEffortPhrase(model, level) {
  const key = presentCalculator().effortLevel(level) || level;
  const generic = GENERIC_EFFORT_LABELS[key] || String(level);
  const phrase = effortPhrase(generic, key);
  const own = model ? effortLabel(model, key) : generic;
  return own === generic ? phrase : `${phrase} (${own} on ${model.name})`;
}

/**
 * The reasoning-effort choices a model offers, in its provider's own words,
 * cheapest first: [{ level, label, isDefault }]. level is an EFFORT_LEVELS
 * key. A provider vocabulary (EFFORT_VOCABULARIES) gives the labels people
 * see in its app; a model without one gets Low / Standard / High, plus Off
 * when thinking can be switched off and its own default when that is
 * higher. Multi-agent modes (Grok Heavy, Meta Contemplating) are left out:
 * they are a different product, not a setting of the same answer.
 * isDefault marks the level the engine prices when no effort is chosen.
 */
function effortOptions(model) {
  if (!model || !model.isReasoning) return [];
  const C = presentCalculator();
  const levels = C.EFFORT_LEVELS;
  const defaultLevel = model.defaultEffort || 'standard';
  const generic = GENERIC_EFFORT_LABELS;
  const byLevel = new Map();
  const vocab = model.effortVocab && C.EFFORT_VOCABULARIES[model.effortVocab];
  if (vocab) {
    for (const [word, meaning] of Object.entries(vocab.labels)) {
      if (meaning && typeof meaning === 'object') continue; // multi-agent
      if (!byLevel.has(meaning)) byLevel.set(meaning, word.charAt(0).toUpperCase() + word.slice(1));
    }
  } else {
    for (const level of ['low', 'standard', 'high']) byLevel.set(level, generic[level]);
  }
  // Off only where thinking can be switched off; never for a model that always thinks.
  if (model.thinking === 'always') byLevel.delete('none');
  else if (model.thinking === 'optional' && !byLevel.has('none')) byLevel.set('none', generic.none);
  if (!byLevel.has(defaultLevel)) byLevel.set(defaultLevel, generic[defaultLevel]);
  return [...byLevel.entries()]
    .sort((a, b) => levels[a[0]].rank - levels[b[0]].rank)
    .map(([level, label]) => ({ level, label, isDefault: level === defaultLevel }));
}

/**
 * The effort to keep when a level picked for one model (its control, a tip,
 * a setting) carries over to another model: the level when that model
 * offers it (effortOptions), else null, its own default. A level that
 * prices exactly like no pick (the model's default, on a model whose
 * default state is that level) is null too, so picking the default and
 * picking nothing price and compare alike. A model that can switch
 * thinking off but names no default keeps every explicit level: there,
 * picking a level is not the same as leaving it to the model.
 */
function effortFor(model, level) {
  if (!model || !level) return null;
  const key = presentCalculator().effortLevel(level);
  const option = key ? effortOptions(model).find((o) => o.level === key) : null;
  if (!option) return null;
  const decidesItself = model.thinking === 'optional' && !model.defaultEffort;
  return option.isDefault && !decidesItself ? null : key;
}

/**
 * Why a level can't be priced on a model, for a tool that takes one model
 * and one level (the MCP server, the CLI), or null when it can: "Claude
 * Fable 5.2 has no reasoning effort "none"; it offers low (Low), …". A
 * level the model doesn't offer would price neither what the user asked
 * nor what the web and popup show (its default), so it is refused.
 */
function effortProblem(model, level) {
  if (!model || !level) return null;
  const key = presentCalculator().effortLevel(level);
  if (!key) return null; // an unknown word is the caller's own error
  const options = effortOptions(model);
  if (options.some((o) => o.level === key)) return null;
  if (!options.length) return `${model.name} has no reasoning-effort setting; leave the effort out`;
  // A model that can switch thinking off but names no default decides for
  // itself when no level is given (the web's Auto): none of its levels is
  // what leaving the effort out prices, so none is called the default.
  const decidesItself = model.thinking === 'optional' && !model.defaultEffort;
  const offered = options.map((o) => `${o.level} (${o.label}${o.isDefault && !decidesItself ? ', default' : ''})`).join(', ');
  if (decidesItself) {
    const upTo = options.find((o) => o.isDefault);
    return `${model.name} has no reasoning effort "${level}"; it offers ${offered}, or leave the effort out for Auto (it decides whether to think${upTo ? `, up to ${upTo.label}` : ''})`;
  }
  return `${model.name} has no reasoning effort "${level}"; it offers ${offered}`;
}

/** The effort inputs a model gets when a picked level carries over to it (effortFor). */
function switchedEffort(model, picked) {
  const level = effortFor(model, picked);
  return { effort: level || undefined, thinkingOn: level ? level !== 'none' : undefined };
}

/**
 * compareModels' optionsFor for a surface's inputs (as impactOptions takes
 * them): each model priced at the effort picking it would leave it on
 * (effortFor), the picked level where the model offers it, else its own
 * default. So a Compare row prices a model as the coach's model tip does
 * (greenerModel), and as the coach would after a switch to it.
 */
function compareOptionsFor(inputs = {}) {
  return (model) => impactOptions({ ...inputs, ...switchedEffort(model, inputs.effort) });
}

/**
 * How an impact's central figure splits: the fixed, input and visible-output
 * parts the engine fits, and the hidden thinking a model that thinks adds on
 * top (its central figure less the visible parts; estimated). The split the
 * coach's energy bar draws. The shares add up to 1.
 */
function energySplit(impact) {
  const { fixedWh, inputWh, outputWh } = impact.energy.breakdown;
  const visibleWh = fixedWh + inputWh + outputWh;
  const thinks = !!(impact.estimate && impact.estimate.rangeOnly && impact.estimate.thinkingTokens);
  const thinkingWh = thinks ? Math.max(0, impact.energy.wh - visibleWh) : 0;
  const totalWh = Math.max(1e-12, visibleWh + thinkingWh);
  return {
    fixedWh,
    inputWh,
    outputWh,
    thinkingWh,
    visibleWh,
    totalWh,
    share: {
      fixed: fixedWh / totalWh,
      input: inputWh / totalWh,
      output: outputWh / totalWh,
      thinking: thinkingWh / totalWh
    }
  };
}

// The coach offers a lower effort when hidden thinking is at least this
// share of the central estimate, or the lower effort cuts the top of the
// range by at least this much.
const EFFORT_TIP_MIN_SHARE = 0.3;

/** A share as a whole percentage for copy: "18", or "under 1". */
function shareText(share) {
  const pct = Math.round(share * 100);
  return pct >= 1 ? String(pct) : 'under 1';
}

/**
 * The lower reasoning effort worth offering on this query, or null. The
 * coach's effort tip and the right-size banner both use it, so they never
 * disagree.
 *
 * Offered when the model has a lower level than the one priced (its
 * provider's choices, effortOptions) and either hidden thinking is at least
 * 30% of the central estimate or that level cuts the top of the range by at
 * least 30%. The level is the lowest sensible one: thinking off where it
 * can be switched off (ChatGPT's Instant), else the least effort offered.
 * Picking it follows the one effort rule: a thinking level switches
 * thinking on. The claim is worded on the top of the range, which a lower
 * effort always lowers even when the two ranges overlap:
 * "Instant (no thinking) caps this at 0.367 Wh instead of 10.8 Wh."
 *
 * @param inputs   the coach's inputs, as for impactRequest
 * @param current  the impact for those inputs, when already worked out
 */
function effortSuggestion(engine, inputs, current = null) {
  if (!engine || !inputs || !inputs.modelId) return null;
  const model = engine.getModel(inputs.modelId);
  const options = effortOptions(model);
  if (options.length < 2) return null;
  const C = presentCalculator();
  const levels = C.EFFORT_LEVELS;
  const active = C.effortLevel(inputs.effort) || model.defaultEffort || 'standard';
  const target = model.thinking === 'optional' && options.some((o) => o.level === 'none') ? 'none' : options[0].level;
  if (levels[target].rank >= levels[active].rank) return null;
  const before = current || engine.estimateImpact(impactRequest(inputs));
  const after = engine.estimateImpact(impactRequest({ ...inputs, effort: target, thinkingOn: target !== 'none' }));
  if (!before || !after) return null;
  // A floor (several agents) has no top to compare.
  const beforeTopWh = describeImpact(before).highWh;
  const afterTopWh = describeImpact(after).highWh;
  if (beforeTopWh === null || afterTopWh === null || !(beforeTopWh > 0)) return null;
  const cut = 1 - afterTopWh / beforeTopWh;
  if (!(cut > 0)) return null;
  const thinkingShare = energySplit(before).share.thinking;
  if (thinkingShare < EFFORT_TIP_MIN_SHARE && cut < EFFORT_TIP_MIN_SHARE) return null;
  const targetLabel = options.find((o) => o.level === target).label;
  const genericOff = target === 'none' && targetLabel === 'Off';
  const name = target === 'none'
    ? (genericOff ? 'Turning thinking off' : `${targetLabel} (no thinking)`)
    : effortPhrase(targetLabel, target);
  return {
    targetEffort: target,
    targetLabel,
    actionLabel: genericOff ? 'Turn thinking off' : `Use ${targetLabel}`,
    before,
    after,
    beforeTopWh,
    afterTopWh,
    topCutPercent: Math.min(99, Math.round(cut * 100)),
    thinkingShare,
    claim: savingClaim(after, before),
    // A benchmarked model has one figure, not a range with a top.
    sentence: before.energy.range
      ? `${name} caps this at ${formatWh(afterTopWh)} instead of ${formatWh(beforeTopWh)}.`
      : `${name} brings this from ${formatWh(beforeTopWh)} to ${formatWh(afterTopWh)}.`
  };
}

/** The coach's effort row from an effortSuggestion: ranked with the other tips by its saving. */
function effortTipRow(suggestion, order) {
  const pct = suggestion.topCutPercent;
  const share = suggestion.thinkingShare;
  const impact = `The top of the range falls ${pct}% on this prompt`;
  const tip = {
    kind: 'effort',
    priority: priorityFor(pct),
    title: suggestion.targetEffort === 'none' ? 'Answer without hidden thinking' : 'Lower the reasoning effort',
    description: `${share >= 0.01 ? `Hidden thinking is about ${shareText(share)}% of this estimate. ` : ''}${suggestion.sentence}`,
    impact,
    savingsPercent: pct
  };
  return {
    tip,
    action: {
      kind: 'effort',
      label: suggestion.actionLabel,
      toast: `Effort set to ${suggestion.targetLabel}`,
      targetEffort: suggestion.targetEffort,
      targetLabel: suggestion.targetLabel
    },
    savingPercent: pct,
    computed: true,
    impact,
    priority: priorityFor(pct),
    order
  };
}

/**
 * An output-budget tip's description from where this estimate's energy
 * actually goes, when hidden thinking outweighs the visible answer and the
 * analyzer's "output tokens dominate" would be wrong. Null to keep the
 * analyzer's own words.
 */
function outputTipDescription(tip, split, savingPercent, budget) {
  if (!split || !(split.thinkingWh > split.outputWh)) return null;
  const visible = `The visible answer is ${shareText(split.share.output)}% of this estimate`;
  // Hidden thinking is estimated from the answer's length, so a shorter
  // answer saves more than the answer's own share; say why.
  const why = savingPercent > Math.round(split.share.output * 100) + 5
    ? ', since a shorter answer needs less hidden thinking too'
    : '';
  const saves = `${savingPercent >= 1 ? `about ${savingPercent}%` : 'less than 1%'}${why}`;
  if (tip.kind === 'output_budget') {
    return `${visible}; capping it saves ${saves}. Add "answer in ≤100 words" or "bullet points only".`;
  }
  if (tip.kind === 'output_budget_long') {
    const ask = String(tip.description).replace(/\s*Output tokens dominate the energy bill[^.]*\.\s*$/, '');
    return `${ask} ${visible}; halving it saves ${saves}.`;
  }
  if (tip.kind === 'output_budget_ok') {
    const phrase = budget && budget.phrase ? `"${budget.phrase}" already caps the response length. ` : '';
    return `${phrase}${visible}, and hidden thinking about ${shareText(split.share.thinking)}%.`;
  }
  return null;
}

/**
 * The one-click action for a coach tip from analyzePrompt, or null when the
 * tip is advice only. Every surface offers the same actions in the same
 * words:
 *   { kind: 'text', label, toast, apply(text) } — apply gives the new prompt
 *   { kind: 'model', label, toast, model, claim } — switch to `model`
 * The coach's effort row (coachTips) carries a third kind:
 *   { kind: 'effort', label, toast, targetEffort, targetLabel } — pick that effort
 * ctx is the coach's inputs, as for impactRequest, plus the engine.
 */
function tipAction(tip, ctx) {
  if (tip.kind === 'polite_words') {
    return {
      kind: 'text',
      label: '✂️ Trim it for me',
      toast: '✂️ Courtesy phrases trimmed',
      apply: (text) => presentAnalyzer().generateOptimizedPrompt(text)
    };
  }
  if (tip.kind === 'output_budget') {
    return {
      kind: 'text',
      label: '➕ Add "≤100 words"',
      toast: '📏 Output budget added',
      apply: (text) => withWordBudget(text, 100)
    };
  }
  if (tip.kind === 'output_budget_long') {
    return {
      kind: 'text',
      label: '➗ Halve the length',
      toast: '📏 Requested length halved',
      apply: (text) => halveLengthBudget(text)
    };
  }
  if (tip.kind === 'model' && ctx && ctx.engine) {
    const greener = greenerModel(ctx.engine, ctx);
    if (!greener) return null;
    const { model, claim } = greener;
    return {
      kind: 'model',
      label: `🔁 Switch to ${model.name} (${claim.atLeast ? `at least ${claim.percentage}% less` : `−${claim.percentage}%`})`,
      toast: `🔁 Switched to ${model.name} — ${savingPhrase(claim)} on this prompt`,
      impact: `${model.name} uses ${savingPhrase(claim)} on this prompt`,
      model,
      claim
    };
  }
  return null;
}

// A tip's priority follows the saving it would make on this prompt.
const TIP_PRIORITY_BANDS = Object.freeze([
  Object.freeze({ priority: 'high', minPercent: 30 }),
  Object.freeze({ priority: 'medium', minPercent: 10 }),
  Object.freeze({ priority: 'low', minPercent: 0 })
]);

function priorityFor(percent) {
  return TIP_PRIORITY_BANDS.find((b) => percent >= b.minPercent).priority;
}

/**
 * Whether a prompt needs no model at all: the offline solver answers it on
 * this device (analyzePrompt's outputEstimate.instant), or a tip points to
 * a calculator, a maps or weather app, or the clock (special_query). Every
 * surface then leaves out advice on which model to ask and how hard it
 * should think (coachTips, rightSizeSuggestion's noModel).
 */
function needsNoModel(analysis) {
  if (!analysis) return false;
  if (analysis.outputEstimate && analysis.outputEstimate.instant) return true;
  return Array.isArray(analysis.tips) && analysis.tips.some((t) => t.kind === 'special_query');
}

/**
 * The coach's tips as every surface shows them: each with its one-click
 * action (tipAction), the energy it would save on this prompt where that can
 * be worked out, an impact line from that saving, and a priority that
 * follows it — sorted, largest saving first.
 *
 *   text actions   the prompt is rewritten and priced again, with the
 *                  answer length re-estimated unless the user set it
 *   model action   the switch's own claim ("at least N% less")
 *   effort row     a lower reasoning effort (effortSuggestion), its saving
 *                  the cut in the top of the range
 *   advice only    the analyzer's own estimate, kept as it was
 *
 * A model tip with no clearly greener model is dropped: "right-size the
 * model" with nothing to switch to is noise. So is a rewrite that would make
 * this prompt cost more (adding "≤100 words" to "12% of 250" stops this
 * device answering it). A prompt that needs no model (needsNoModel) gets no
 * model or effort advice. When hidden thinking outweighs
 * the visible answer, the output-budget tips say so from the actual split
 * instead of "output tokens dominate". A row that saves under 1% carries
 * minor: true, for a surface to fold away.
 *
 * @param analysis  analyzePrompt(text)
 * @param ctx       the coach's inputs, as for impactRequest, plus engine;
 *                  outputPinned: true when the user set the answer length
 * @param text      the prompt itself
 * @returns {Array<{tip, action, savingPercent, computed, impact, priority, minor}>}
 */
function coachTips(analysis, ctx, text) {
  if (!analysis || !Array.isArray(analysis.tips)) return [];
  const engine = ctx && ctx.engine;
  const before = engine ? engine.estimateImpact(impactRequest(ctx)) : null;
  const split = before ? energySplit(before) : null;
  const rows = [];
  const noModel = needsNoModel(analysis);
  analysis.tips.forEach((tip, order) => {
    if (noModel && tip.kind === 'model') return;
    const action = tipAction(tip, ctx);
    let savingPercent = Number.isFinite(tip.savingsPercent) ? tip.savingsPercent : 0;
    let computed = false;
    let impact = tip.impact || null;
    if (tip.kind === 'model') {
      if (!action) return;
      savingPercent = action.claim.percentage;
      computed = true;
      impact = action.impact;
    } else if (action && action.kind === 'text' && before && typeof text === 'string') {
      const rewritten = presentAnalyzer().analyzePrompt(action.apply(text));
      if (rewritten) {
        const after = engine.estimateImpact(impactRequest({
          ...ctx,
          inTokens: rewritten.tokens,
          outTokens: ctx.outputPinned ? ctx.outTokens : rewritten.outputEstimate.estimated,
          taskMultiplier: rewritten.energyMultiplier
        }));
        // A rewrite that prices higher is no tip, whatever it tidies.
        if (after && after.energy.wh > before.energy.wh * (1 + 1e-9)) return;
        if (after && before.energy.wh > 0) {
          savingPercent = Math.max(0, Math.round((1 - after.energy.wh / before.energy.wh) * 100));
          computed = true;
          impact = savingPercent >= 1
            ? `About ${savingPercent}% less energy on this prompt`
            : 'Less than 1% less energy on this prompt — tidier, not greener';
        }
      }
    }
    const description = outputTipDescription(tip, split, savingPercent, analysis.outputBudget);
    const shown = description ? { ...tip, description } : tip;
    rows.push({ tip: shown, action, savingPercent, computed, impact, priority: priorityFor(savingPercent), order });
  });
  // A query that shouldn't go to a model at all gets no advice on how hard
  // the model should think.
  const effort = before && !noModel ? effortSuggestion(engine, ctx, before) : null;
  if (effort) rows.push(effortTipRow(effort, analysis.tips.length));
  // Largest saving first; the analyzer's order breaks ties.
  rows.sort((a, b) => (b.savingPercent - a.savingPercent) || (a.order - b.order));
  return rows.map(({ order, ...row }) => ({ ...row, minor: row.savingPercent < 1 }));
}

/**
 * coachTips rows as plain data, for JSON (the MCP server, the CLI's
 * --json): each tip's kind, words, saving on this prompt and priority, and
 * its action as what it would do: the rewritten prompt for a text action,
 * the model for a switch, the level for an effort change.
 *
 * @param rows  coachTips(analysis, ctx, text)
 * @param text  the prompt the rows were made for
 */
function coachTipsData(rows, text) {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const a = row.action;
    let action = null;
    if (a && a.kind === 'text') {
      action = { kind: 'text', label: a.label, rewrittenPrompt: typeof text === 'string' ? a.apply(text) : null };
    } else if (a && a.kind === 'model') {
      action = { kind: 'model', label: a.label, modelId: a.model.id, modelName: a.model.name };
    } else if (a && a.kind === 'effort') {
      action = { kind: 'effort', label: a.label, effort: a.targetEffort, effortLabel: a.targetLabel };
    }
    return {
      kind: row.tip.kind,
      title: row.tip.title,
      description: row.tip.description,
      savingPercent: row.savingPercent,
      computed: row.computed,
      impact: row.impact,
      priority: row.priority,
      minor: row.minor,
      action
    };
  });
}

/**
 * What a text action did, for its toast: " — 12% less energy (C → B)", or
 * '' when the prompt got no cheaper. Both impacts are the same model's, so
 * the two points compare directly.
 */
function changeNote(before, after) {
  if (!before || !after) return '';
  const beforeWh = before.energy.wh;
  const afterWh = after.energy.wh;
  if (!(beforeWh > 0) || !(afterWh < beforeWh)) return '';
  const pct = Math.round((1 - afterWh / beforeWh) * 100);
  let note = pct > 0 ? ` — ${pct}% less energy` : '';
  const from = describeImpact(before).gradeText;
  const to = describeImpact(after).gradeText;
  if (from !== to) note += ` (${from} → ${to})`;
  return note;
}

/** Prompt inserted by one-click "Summarize & start fresh" (PLAN.md Step 20). */
const CARRY_OVER_SUMMARY_PROMPT =
  'Summarize our conversation so far in ≤150 words so I can continue in a new chat.';

/**
 * Human-readable line for a multi-turn conversation cost estimate (PLAN.md Step 20).
 */
function describeConversationTurn(turnEst, turnNumber) {
  if (!turnEst || !(turnEst.contextTokens > 0)) return null;
  const n = Math.max(2, Math.round(turnNumber !== undefined ? turnNumber : (turnEst.turnNumber || 2)));
  const ctxText = formatCount(turnEst.contextTokens);
  const mult = formatRatio(turnEst.uncached.energy.wh, turnEst.turnOne.energy.wh);
  const clamped = !!(turnEst.uncached.energy && turnEst.uncached.energy.clamped);
  const headline = mult && turnEst.multiplierMax >= 1.15
    ? `Turn ${n}: resending ~${ctxText} context tokens costs ${clamped ? 'at least ' : 'up to '}${mult} Turn 1 (less if cached).`
    : `Turn ${n}: ~${ctxText} context tokens in thread (decode still dominates).`;
  const detail =
    `Cached KV: ${describeImpact(turnEst.cached).whText} · Uncached prefill: ${describeImpact(turnEst.uncached).whText} ` +
    `(vs ${describeImpact(turnEst.turnOne).whText} fresh).`;
  return {
    turn: n,
    turnNumber: n,
    contextTokens: turnEst.contextTokens,
    multiplierMax: turnEst.multiplierMax,
    needsFreshStart: turnEst.needsFreshStart,
    headline,
    detail,
    actionLabel: '🌱 Summarize & start fresh',
    summaryPrompt: CARRY_OVER_SUMMARY_PROMPT
  };
}

/** A link's host for display: "platform.claude.com", without "www.". */
function hostOf(url) {
  const m = /^https?:\/\/(?:www\.)?([^/]+)/i.exec(String(url || ''));
  return m ? m[1] : '';
}

/**
 * Source links grouped so each host appears once, with every fact it
 * vouches for: "platform.claude.com — name, thinking, effort, tier,
 * pricing, released (fetched, checked 2026-12-08)". url is the host's
 * first link; links keeps each one. A status of "cited" (the estimators'
 * papers) isn't shown; mixed statuses and check dates are.
 */
function sourcesByHost(links) {
  const groups = new Map();
  for (const link of links) {
    const host = hostOf(link.url);
    const key = host || link.url || link.facts.join(', ');
    if (!groups.has(key)) groups.set(key, { host, links: [] });
    groups.get(key).links.push(link);
  }
  const unique = (xs) => [...new Set(xs.filter(Boolean))];
  return [...groups.values()].map(({ host, links: items }) => {
    const facts = unique(items.flatMap((l) => l.facts));
    // Each link's facts not already named, one link's set per clause:
    // "name, released, tier; OpenAI measured, July 2026".
    const named = new Set();
    const clauses = items.map((l) => {
      const fresh = unique(l.facts).filter((x) => !named.has(x));
      fresh.forEach((x) => named.add(x));
      return fresh.join(', ');
    }).filter(Boolean);
    const statuses = unique(items.map((l) => l.status));
    const dates = unique(items.map((l) => l.checkedOn)).sort();
    const shownStatuses = statuses.filter((st) => st !== 'cited');
    const checked = dates.length
      ? `checked ${dates.length > 1 ? `${dates[0]} to ${dates[dates.length - 1]}` : dates[0]}`
      : '';
    const paren = [shownStatuses.join(' and '), checked].filter(Boolean).join(', ');
    return {
      host,
      fact: facts.join(', '),
      facts,
      url: items[0].url,
      status: statuses.join(' and '),
      checkedOn: dates.length ? dates[dates.length - 1] : '',
      label: `${host ? `${host} — ` : ''}${clauses.join('; ')}${paren ? ` (${paren})` : ''}`,
      links: items.map((l) => ({ fact: l.facts.join(', '), url: l.url, status: l.status, checkedOn: l.checkedOn }))
    };
  });
}

/**
 * Structured "Why this number?" provenance chain for any Impact (PLAN.md Step 29):
 * estimator / benchmark origin -> coefficients & hidden thinking -> serving host
 * PUE/WUE/CIF & proxy status -> verified primary sources.
 */
function explainImpact(impact, engine = null) {
  if (!impact) return null;
  const record = engine && typeof engine.getModel === 'function' ? engine.getModel(impact.model.id) : null;
  const desc = describeImpact(impact);
  const f = impact.factors;

  const modelLine = `${impact.model.name} (${impact.model.provider}) · ${impact.model.status} · ${impact.model.dataSource}`;

  let methodLine;
  if (impact.estimate) {
    if (impact.estimate.method === 'active-params') {
      const inp = impact.estimate.inputs;
      methodLine = `Active-parameter estimator: ${inp.totalB}B total / ${inp.activeB}B active/token at ${inp.bits}-bit on ${inp.gpus}× H100 80GB (EcoLogits ${String(inp.ecologitsCommit).slice(0, 7)}, calibrated on ${inp.calibratedOn.join(' & ')}).`;
    } else {
      const inp = impact.estimate.inputs;
      const names = inp.members.map((id) => (engine && engine.getModel(id) ? engine.getModel(id).name : id));
      methodLine = `Tier estimator (${inp.tier} tier): median & spread across ${names.length} reference models (${names.join(', ')}).`;
    }
  } else if (record && record.coefficients) {
    const c = record.coefficients;
    methodLine = `Fitted linear model from 3 Jegham et al. v6 benchmark points: E_fixed = ${formatWh(c.eFixed)}, e_in = ${figure(c.eIn * 1000)} mWh/tok, e_out = ${figure(c.eOut * 1000)} mWh/tok.`;
  } else {
    methodLine = `Fitted linear model (${figure(impact.energy.perTokenOutMwh)} mWh per output token).`;
  }

  // The effort in the provider's own word, as the effort control shows it:
  // "Medium", never the internal "standard".
  let thinkingLine = null;
  const effortName = f.reasoningEffort ? effortLabel(record, f.reasoningEffort) : null;
  if (impact.estimate && impact.estimate.thinkingTokens && impact.estimate.thinkingTokens.highTokens > 0) {
    const t = impact.estimate.thinkingTokens;
    const span = t.lowTokens > 0 ? `${formatCount(t.lowTokens)}–${formatCount(t.highTokens)}` : `0–${formatCount(t.highTokens)}`;
    const mode = {
      optional: t.lowTokens > 0 ? 'thinking switched on' : 'thinking may be off, so the low end is 0',
      always: 'this model always thinks',
      adaptive: 'the model decides how much to think, so possibly none'
    }[impact.model.thinking];
    thinkingLine = `Reasoning effort ${effortName || GENERIC_EFFORT_LABELS.standard}: adds ${span} hidden thinking tokens, priced like output tokens${mode ? ` (${mode})` : ''}.`;
  } else if (impact.model.isReasoning && effortName) {
    thinkingLine = `Reasoning effort ${effortName} scales the fixed and output energy.`;
  }

  const proxyProvider = f.hostProxyOf && engine && engine.grids && engine.grids.providers
    ? engine.grids.providers[f.hostProxyOf]
    : null;
  const proxyNote = f.hostProxyOf
    ? ` (proxy: borrowed from ${proxyProvider ? proxyProvider.name : f.hostProxyOf} until primary report is fetched)`
    : '';
  const cifNote = f.cifSource && f.cifSource.startsWith('region:') ? ` (region override: ${f.cifSource.slice(7)})` : '';
  const infraLine =
    `Host: ${impact.model.host}${proxyNote} · PUE ${figure(f.pue)} · WUE ${figure(f.wueOnsite)} L/kWh on-site + ` +
    `${figure(f.wueOffsite)} L/kWh off-site · Grid ${formatCif(f.cif)}${cifNote} · Embodied ×${figure(f.embodiedFactor)}.`;

  const clampLine = impact.energy.clamped
    ? `Input clamped at ${formatCount(impact.energy.clamped.atTokens)} tokens (requested ${formatCount(impact.energy.clamped.requestedTokens)}; linear fit supported to ${formatCount(impact.energy.clamped.fittedMaxTokens)}): shown as a lower bound.`
    : null;

  // Every link behind the figure, as { facts, url, status, checkedOn }:
  // the model's own sources, the estimator's basis, then what the provider
  // measured. Grouped by host below.
  const links = [];
  if (record && Array.isArray(record.sources) && record.sources.length) {
    for (const s of record.sources) {
      links.push({ facts: String(s.fact || 'model').split(/\s*,\s*/), url: s.url, status: s.status, checkedOn: s.checked_on || '' });
    }
    // The estimator's own basis, after the model's facts.
    if (impact.estimate && impact.estimate.method === 'tier') {
      links.push({
        facts: ['the tier estimator\'s reference benchmarks (Jegham et al. 2025, v6)'],
        url: 'https://arxiv.org/abs/2505.09598',
        status: 'cited',
        checkedOn: ''
      });
    } else if (impact.estimate && impact.estimate.method === 'active-params') {
      links.push({
        facts: [`EcoLogits, the active-parameter energy model (commit ${String(impact.estimate.inputs.ecologitsCommit).slice(0, 7)})`],
        url: `https://github.com/genai-impact/ecologits/tree/${impact.estimate.inputs.ecologitsCommit}`,
        status: 'cited',
        checkedOn: ''
      });
    }
  } else if (record && record.performanceSource) {
    links.push({
      facts: [`benchmark source: ${record.performanceSource}`],
      url: 'https://arxiv.org/abs/2505.09598',
      status: 'fetched',
      checkedOn: ''
    });
  }

  // The spread of the engine's simulated runs, for the same query the
  // headline prices (effort, thinking switch, task and floor included).
  let distributionLine = null;
  if (engine && typeof engine.estimateDistribution === 'function' && impact.tokens) {
    const floor = !!(impact.energy.range && impact.energy.range.floor);
    const dist = engine.estimateDistribution({
      modelId: impact.model.id,
      inputTokens: impact.tokens.input,
      outputTokens: impact.tokens.output,
      options: {
        reasoningEffort: f.reasoningEffort || undefined,
        thinkingOn: typeof f.thinkingOn === 'boolean' ? f.thinkingOn : undefined,
        taskMultiplier: f.taskMultiplier,
        multiAgent: floor,
        includeEmbodied: f.embodiedFactor > 1
      }
    });
    if (dist) {
      distributionLine =
        `Spread across simulated runs (10th–90th percentile): ${formatWhRange(dist.energy.p10Wh, dist.energy.p90Wh)} ` +
        `(median ${formatWh(dist.energy.p50Wh)}, grade ${dist.gradeSpan}). ` +
        'The runs also vary answer length, server load and data-center overheads, so their spread can reach past the headline range. ' +
        dist.attribution.summary;
    }
  }

  // What the provider measured on its own fleet, beside the estimate
  // (measured.js). Context only: it never changes the figure above.
  const measured = presentMeasured().measuredContext(impact);
  const measuredLine = measured ? measured.line : null;
  if (measured) {
    for (const s of measured.measurement.sources) {
      links.push({
        facts: [`${measured.measurement.shortName} measured, ${measured.measurement.period}`],
        url: s.url,
        status: s.status,
        checkedOn: s.checked_on || ''
      });
    }
  }
  const sources = sourcesByHost(links);

  return {
    figureText: desc.whText,
    gradeText: desc.gradeText,
    modelLine,
    methodLine,
    thinkingLine,
    infraLine,
    clampLine,
    distributionLine,
    measuredLine,
    measured,
    noteReason: desc.noteReason,
    sources
  };
}

// ---------------------------------------------------------------------------
// Budget Dial (PLAN.md Step 24) + Send-Time Right-Sizing (PLAN.md Step 27)
// ---------------------------------------------------------------------------

const BUDGET_DIAL_MODES = Object.freeze({
  off: Object.freeze({ id: 'off', label: 'Off', words: null }),
  brief: Object.freeze({ id: 'brief', label: 'Brief (≤100w)', words: 100 }),
  standard: Object.freeze({ id: 'standard', label: 'Standard (≤250w)', words: 250 }),
  detailed: Object.freeze({ id: 'detailed', label: 'Detailed (≤500w)', words: 500 })
});

/**
 * Apply the opt-in Budget Dial to a prompt before send (PLAN.md Step 24).
 * Never double-budgets a prompt that already carries a length instruction,
 * never modifies fenced code or translations, and skips instant 0 Wh queries.
 */
function applyBudgetDial(text, mode = 'off') {
  const full = String(text || '');
  const entry = BUDGET_DIAL_MODES[mode];
  if (!entry || !entry.words || !full.trim() || /^\/\w*$/.test(full.trim())) {
    return { text: full, applied: false, words: null };
  }
  if (/```/.test(full)) {
    return { text: full, applied: false, words: null };
  }
  const A = presentAnalyzer();
  const ctx = A.createPromptContext(full);
  if (A.detectOutputBudget(ctx)) {
    return { text: full, applied: false, words: null };
  }
  const taskInfo = A.detectTaskType(ctx);
  if ((taskInfo && taskInfo.type) === 'TRANSLATION' || taskInfo === 'TRANSLATION') {
    return { text: full, applied: false, words: null };
  }
  const rootCore = typeof globalThis !== 'undefined' && globalThis.EcoPromptCore ? globalThis.EcoPromptCore : null;
  const instantSolver = (rootCore && rootCore.solveInstantQuery)
    || (typeof require === 'function' ? require('./instant').solveInstantQuery : null);
  if (typeof instantSolver === 'function' && instantSolver(full)) {
    return { text: full, applied: false, words: null };
  }
  return {
    text: withWordBudget(full, entry.words),
    applied: true,
    words: entry.words
  };
}

const RIGHT_SIZE_SKIP_TASKS = new Set([
  'CODE_GENERATION',
  'DEBUGGING',
  'AGENTIC_TASK',
  'AGENTIC_WORKFLOW',
  'IMAGE_GENERATION'
]);
const SMALL_MODEL_TASKS = new Set([
  'TEXT_SUMMARIZATION',
  'SUMMARIZATION',
  'TRANSLATION',
  'QUESTION_ANSWERING'
]);

/**
 * Send-time right-size advice (PLAN.md Step 27):
 * - Silent for code, debugging, image, and agentic workflows, and when
 *   ctx.noModel is true: the prompt needs no model (needsNoModel).
 * - Suggests a lower effort by the coach's effort-tip rule (effortSuggestion).
 * - Suggests a smaller model on summarization / translation / Q&A (or short
 *   general prompts) using range-honest `savingClaim` (never claiming a
 *   percentage when estimated ranges overlap).
 */
function rightSizeSuggestion(ctx) {
  if (!ctx || !ctx.engine || !ctx.modelId) return null;
  // Answered on this device, or not a job for a model (needsNoModel).
  if (ctx.noModel === true) return null;
  const task = ctx.taskTypeRaw || 'GENERAL';
  if (RIGHT_SIZE_SKIP_TASKS.has(task)) return null;

  const model = ctx.engine.getModel(ctx.modelId);
  if (!model) return null;
  const current = ctx.engine.estimateImpact(impactRequest(ctx));
  if (!current) return null;

  // "Short" is the whole query, input and output: a one-line request for a
  // 2,000-word essay is not short.
  const isShort = current.category === 'short';

  // 1. A lower reasoning effort, by the same rule and in the same words as
  // the coach's effort tip (effortSuggestion), so the two never disagree.
  const effort = effortSuggestion(ctx.engine, ctx, current);
  if (effort) {
    return {
      kind: 'effort',
      targetEffort: effort.targetEffort,
      targetLabel: effort.targetLabel,
      actionLabel: effort.actionLabel,
      claim: effort.claim,
      topCutPercent: effort.topCutPercent,
      headline: effort.sentence
    };
  }

  // 2. Model right-sizing on small-model tasks (or short general queries):
  // the same model the coach's tip offers (greenerModel), so the two never
  // disagree.
  const isSmallTask = SMALL_MODEL_TASKS.has(task) || (task === 'GENERAL' && isShort);
  if (!isSmallTask || (model.sizeClass === 'Small' && model.thinking !== 'always')) return null;
  const greener = greenerModel(ctx.engine, ctx);
  if (!greener) return null;
  const taskLabel = task.toLowerCase().replace(/^text_/, '').replace(/_/g, ' ');
  return {
    kind: 'model',
    model: greener.model,
    claim: greener.claim,
    headline: `${greener.model.name} handles ${taskLabel} for ${savingPhrase(greener.claim)}.`
  };
}

// ---------------------------------------------------------------------------
// The recap share card (PLAN.md Step 46)
// ---------------------------------------------------------------------------

const RECAP_FONT = 'system-ui, -apple-system, Segoe UI, sans-serif';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A date as UTC calendar parts, from "2026-11-20", a Date or a timestamp; null otherwise. */
function calendarDay(value) {
  if (value === null || value === undefined || value === '') return null;
  const d = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T00:00:00Z`)
    : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return { day: d.getUTCDate(), month: d.getUTCMonth(), year: d.getUTCFullYear() };
}

/**
 * A period as people write it: "20 Nov 2026", "1–20 Nov 2026",
 * "28 Oct – 3 Nov 2026", "28 Dec 2026 – 3 Jan 2027". Either end alone is
 * that day; neither is ''.
 */
function formatDateSpan(from, to) {
  const a = calendarDay(from);
  const b = calendarDay(to);
  const day = (x) => `${x.day} ${MONTHS[x.month]} ${x.year}`;
  if (!a || !b) return a ? day(a) : b ? day(b) : '';
  if (a.year === b.year && a.month === b.month) {
    return a.day === b.day ? day(a) : `${a.day}–${b.day} ${MONTHS[a.month]} ${a.year}`;
  }
  if (a.year === b.year) return `${a.day} ${MONTHS[a.month]} – ${day(b)}`;
  return `${day(a)} – ${day(b)}`;
}

/**
 * The recap's period-and-scope line, "1–20 Nov 2026 · 6 contributors ·
 * estimates", or '' when the data has neither a date range nor more than
 * one contributor.
 */
function recapScopeLine({ fromDate = null, toDate = null, contributors = null } = {}) {
  const parts = [];
  const period = formatDateSpan(fromDate, toDate);
  if (period) parts.push(period);
  if (Number.isFinite(contributors) && contributors > 1) parts.push(`${formatCount(contributors)} contributors`);
  if (!parts.length) return '';
  parts.push('estimates');
  return parts.join(' · ');
}

/** Text width in the canvas's current font; an estimate from the font size where measureText is missing. */
function textWidth(ctx, text) {
  if (typeof ctx.measureText === 'function') {
    const m = ctx.measureText(text);
    if (m && Number.isFinite(m.width)) return m.width;
  }
  const px = Number((/(\d+(?:\.\d+)?)px/.exec(String(ctx.font)) || [])[1]) || 16;
  return String(text).length * px * 0.56;
}

/** A line cut to fit with "…": after the last whole word that fits, or mid-word for one word too long. */
function withEllipsis(ctx, line, maxWidth) {
  const words = line.split(' ');
  while (words.length > 1 && textWidth(ctx, `${words.join(' ')}…`) > maxWidth) words.pop();
  let out = words.join(' ');
  while (out.length > 1 && textWidth(ctx, `${out}…`) > maxWidth) out = out.slice(0, -1);
  // No dangling "(", "·", comma or full stop before the ellipsis.
  return `${out.replace(/[\s,;:.·–—(]+$/, '')}…`;
}

/**
 * Text broken at word boundaries into at most maxLines lines no wider than
 * maxWidth; what doesn't fit ends the last line with "…" at a word boundary.
 */
function fitLines(ctx, text, maxWidth, maxLines = 1) {
  const raw = String(text === null || text === undefined ? '' : text).trim().split(/\s+/).filter(Boolean);
  // A figure keeps its short unit on the same line: "5.4 km", "(2.52 kWh),".
  const words = [];
  for (const w of raw) {
    if (words.length && /\d$/.test(words[words.length - 1]) && /^[A-Za-z%°₂]{1,4}[),.;:]*$/.test(w)) words[words.length - 1] += ` ${w}`;
    else words.push(w);
  }
  const lines = [];
  let line = '';
  let i = 0;
  while (i < words.length && lines.length < maxLines) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (textWidth(ctx, next) <= maxWidth) {
      line = next;
      i += 1;
      continue;
    }
    if (!line) {
      // One word wider than a whole line.
      line = words[i];
      i += 1;
    }
    lines.push(textWidth(ctx, line) > maxWidth ? withEllipsis(ctx, line, maxWidth) : line);
    line = '';
  }
  if (line && lines.length < maxLines) lines.push(line);
  if (i < words.length && lines.length) {
    const last = lines.length - 1;
    if (!lines[last].endsWith('…')) lines[last] = withEllipsis(ctx, `${lines[last]} ${words[i]}`, maxWidth);
  }
  return lines;
}

/** Draw fitLines' lines from baseline y, one line-height apart; returns how many were drawn. */
function drawLines(ctx, text, x, y, maxWidth, maxLines, lineHeight) {
  const lines = fitLines(ctx, text, maxWidth, maxLines);
  lines.forEach((l, k) => ctx.fillText(l, x, y + k * lineHeight));
  return lines.length;
}

/**
 * Render a 1200x630 recap share card onto a 2D `<canvas>` and return its PNG
 * data URL (PLAN.md Step 46). Zero network requests, zero external fonts.
 * Text is measured and wrapped (at most two lines where there is room) and
 * cut at a word boundary with "…", never mid-word. With fromDate / toDate
 * (mergeTeamFiles' range) or more than one contributor, a period-and-scope
 * line ("1–20 Nov 2026 · 6 contributors · estimates") says what it covers.
 */
function drawRecapCard(canvas, {
  title = 'Weekly AI Footprint Recap',
  subtitle = '',
  queries = 0,
  energyPrimary = '',
  energySecondary = '',
  waterPrimary = '',
  waterSecondary = '',
  carbonPrimary = '',
  carbonSecondary = '',
  savingsLine = '',
  fromDate = null,
  toDate = null,
  contributors = null
} = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const font = (weight, px) => `${weight} ${px}px ${RECAP_FONT}`;

  ctx.fillStyle = '#0B1120';
  ctx.fillRect(0, 0, 1200, 630);

  ctx.strokeStyle = '#1E293B';
  ctx.lineWidth = 4;
  ctx.strokeRect(24, 24, 1152, 582);

  ctx.fillStyle = '#10B981';
  ctx.fillRect(56, 56, 14, 14);
  ctx.font = font(700, 20);
  const brand = 'ECOPROMPT COACH · LOCAL IMPACT RECAP';
  ctx.fillText(brand, 82, 70);
  const brandEnd = 82 + textWidth(ctx, brand);

  // What the recap covers, right-aligned on the brand row.
  const scope = recapScopeLine({ fromDate, toDate, contributors });
  if (scope) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = font(500, 18);
    const [line] = fitLines(ctx, scope, Math.max(200, 1144 - brandEnd - 32), 1);
    ctx.textAlign = 'right';
    ctx.fillText(line, 1144, 70);
    ctx.textAlign = 'left';
  }

  ctx.fillStyle = '#F8FAFC';
  ctx.font = font(800, 40);
  drawLines(ctx, title, 56, 128, 1088, 1, 44);

  if (subtitle) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = font(500, 22);
    drawLines(ctx, subtitle, 56, 166, 1088, 2, 28);
  }

  const cards = [
    { label: 'QUERIES', p: formatCount(queries), s: 'tracked locally', accent: '#10B981' },
    // A technical figure already shown as the primary isn't repeated.
    { label: 'ENERGY', p: energyPrimary || '0 Wh', s: technicalBeside({ primary: energyPrimary, secondary: energySecondary }), accent: '#F59E0B' },
    { label: 'WATER', p: waterPrimary || '0 mL', s: technicalBeside({ primary: waterPrimary, secondary: waterSecondary }), accent: '#38BDF8' },
    { label: 'CARBON', p: carbonPrimary || '0 g CO₂e', s: technicalBeside({ primary: carbonPrimary, secondary: carbonSecondary }), accent: '#A78BFA' }
  ];

  // The everyday figure takes up to three lines; the technical figures sit
  // on one baseline under the tallest, two lines where the tiles have room.
  ctx.font = font(800, 24);
  const tallest = Math.max(1, ...cards.map((c) => fitLines(ctx, c.p, 218, 3).length));
  cards.forEach((c, idx) => {
    const x = 56 + idx * 276;
    const y = 222;
    const w = 258;
    const h = 226;
    const inner = w - 40;
    ctx.fillStyle = '#111C33';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = c.accent;
    ctx.fillRect(x, y, w, 6);
    ctx.font = font(700, 16);
    ctx.fillText(c.label, x + 20, y + 38);
    ctx.fillStyle = '#F8FAFC';
    ctx.font = font(800, 24);
    drawLines(ctx, c.p, x + 20, y + 82, inner, 3, 30);
    const sy = y + 82 + tallest * 30 + 16;
    ctx.fillStyle = '#94A3B8';
    ctx.font = font(500, 18);
    drawLines(ctx, c.s, x + 20, sy, inner, sy + 24 <= y + h - 12 ? 2 : 1, 24);
  });

  if (savingsLine) {
    ctx.fillStyle = '#064E3B';
    ctx.fillRect(56, 474, 1088, 54);
    ctx.fillStyle = '#A7F3D0';
    ctx.font = font(700, 21);
    drawLines(ctx, `🌱 ${savingsLine}`, 76, 509, 1048, 1, 26);
  }

  ctx.fillStyle = '#64748B';
  ctx.font = font(500, 17);
  ctx.fillText('100% client-side · zero prompt text stored · moseskolleh.github.io/promptcoach', 56, 574);

  return typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : null;
}

const PresentModule = {
  GRADE_COLORS,
  GRADE_DOTS,
  gradeColor,
  gradeDot,
  gradeBackground,
  figure,
  formatWh,
  formatMl,
  formatG,
  formatCif,
  formatCount,
  formatRatio,
  joinRange,
  formatWhRange,
  withTechnical,
  technicalBeside,
  wideFigure,
  columnFigureFormat,
  METHOD_CHIPS,
  describeImpact,
  describeReceipt,
  describeConversationTurn,
  explainImpact,
  CARRY_OVER_SUMMARY_PROMPT,
  BUDGET_DIAL_MODES,
  applyBudgetDial,
  rightSizeSuggestion,
  needsNoModel,
  drawRecapCard,
  formatDateSpan,
  recapScopeLine,
  fitLines,
  savingClaim,
  versusGreenest,
  savingPercent,
  savingPhrase,
  thinkingFor,
  impactOptions,
  impactRequest,
  QUICK_QUERY,
  quickImpact,
  quickGrades,
  SWITCH_MIN_PERCENT,
  withWordBudget,
  halveLengthBudget,
  greenerModel,
  effortOptions,
  effortLabel,
  effortPhrase,
  sharedEffortPhrase,
  effortFor,
  compareOptionsFor,
  compareProviders,
  providerGroups,
  effortProblem,
  coachTipsData,
  energySplit,
  EFFORT_TIP_MIN_SHARE,
  effortSuggestion,
  tipAction,
  coachTips,
  TIP_PRIORITY_BANDS,
  changeNote
};

if (typeof globalThis !== 'undefined') {
  globalThis.EcoPromptCore = globalThis.EcoPromptCore || {};
  Object.assign(globalThis.EcoPromptCore, PresentModule);
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = PresentModule;
}
