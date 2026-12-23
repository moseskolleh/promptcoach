// EcoPrompt Coach Core — Relatable Conversions
//
// "0.001 kWh" means nothing to most people. Every impact figure is therefore
// expressed in everyday units first, with the technical number second.
// Conversion factors live in data/equivalents.json with sources; the engine
// picks the unit whose magnitude reads most naturally (target range 0.5–100).

'use strict';

function round(value) {
  if (value >= 100) return Math.round(value);
  if (value >= 1) return Math.round(value * 10) / 10;
  return Math.round(value * 100) / 100;
}

function plural(n, singular, pluralForm) {
  return n === 1 ? singular : pluralForm || `${singular}s`;
}

// Technical figures and ranges follow present.js's one rounding rule.
// Node requires it; in the browser bundle present.js runs after this file,
// so it is looked up when first used.
function presentation() {
  return typeof module !== 'undefined' && module.exports ? require('./present.js') : globalThis.EcoPromptCore;
}

/**
 * Pick the equivalence whose converted value lands closest to a "human"
 * magnitude. Each item: { perUnit, label(n), min?, max? } where perUnit is
 * the amount (same unit as `value`) represented by ONE of the everyday thing.
 */
function pickEquivalent(value, items) {
  let bestItem = null;
  let bestDistance = Infinity;
  for (const item of items) {
    const n = value / item.perUnit;
    if (item.min !== undefined && n < item.min) continue;
    if (item.max !== undefined && n > item.max) continue;
    // Prefer counts near ~3 on a log scale (e.g. "4 minutes", "2 charges").
    const distance = Math.abs(Math.log10(Math.max(n, 1e-9)) - Math.log10(3));
    if (distance < bestDistance) {
      bestDistance = distance;
      bestItem = { item, n };
    }
  }
  return bestItem;
}

/**
 * A range in one everyday unit, "1.9–60 seconds of a microwave", or null
 * when no unit fits. Both ends must count at least one of the thing and stay
 * within the unit's max, so a range never reads "0.4–12 minutes" or
 * "43–1080 seconds"; of the units that fit, the centre nearest ~3 wins.
 */
function pickRangeLabel(low, high, items) {
  const pick = pickRangeItem(low, high, items);
  return pick ? pick.label : null;
}

/** pickRangeLabel's choice with its unit: { item, label }, or null. */
function pickRangeItem(low, high, items) {
  // First, a unit that suits both ends. A range too wide for any unit's
  // comfortable span still reads in one unit, the largest whose low end
  // counts at least one: "12–6,014 seconds of an LED bulb" can be compared
  // end to end, "between 12 seconds of an LED bulb and 2 minutes of laptop
  // use" can't.
  for (const withinMax of [true, false]) {
    let best = null;
    for (const item of items) {
      const nLow = low / item.perUnit;
      const nHigh = high / item.perUnit;
      if (nLow < Math.max(1, item.min ?? 1)) continue;
      if (withinMax && item.max !== undefined && nHigh > item.max) continue;
      const label = rangeLabel(item, nLow, nHigh);
      if (!label) continue;
      const distance = withinMax
        ? Math.abs(Math.log10(Math.sqrt(nLow * nHigh)) - Math.log10(3))
        : Math.log10(nHigh);
      if (!best || distance < best.distance) best = { item, label, distance };
    }
    if (best) return { item: best.item, label: best.label };
  }
  return null;
}

/**
 * An item's label at the high end with its number widened to the range:
 * "100 minutes of an LED bulb" becomes "3.1–100 minutes of an LED bulb".
 * Labels round with round() or Math.round(); the low end follows suit.
 */
function rangeLabel(item, nLow, nHigh) {
  const text = item.label(nHigh);
  for (const fmt of [round, Math.round]) {
    const hi = String(fmt(nHigh));
    const lo = String(fmt(nLow));
    const at = new RegExp(`(^|\\s)${hi.replace('.', '\\.')}(?=[\\s%])`).exec(text);
    if (!at) continue;
    if (lo === hi) return text;
    const start = at.index + at[1].length;
    // Thousands separators past 999 ("6,014"), as every other count reads.
    const sep = (x) => (Number(x) >= 1000 ? presentation().formatCount(Number(x)) : x);
    return `${text.slice(0, start)}${sep(lo)}–${sep(hi)}${text.slice(start + hi.length)}`;
  }
  return null;
}

function createConverters(equivalents) {
  const eq = equivalents && equivalents.factors ? equivalents.factors : {};

  // Defaults are used when equivalents.json doesn't override; all sourced in
  // docs/METHODOLOGY.md.
  const f = {
    phoneChargeWh: eq.phone_charge_wh ?? 15, // full smartphone charge
    ledBulbW: eq.led_bulb_w ?? 10, // modern LED bulb draw
    microwaveW: eq.microwave_w ?? 1000,
    laptopW: eq.laptop_w ?? 50,
    streamingWhPerMin: eq.streaming_wh_per_min ?? 1.3, // TV streaming, device+network
    kettleBoilWh: eq.kettle_boil_wh ?? 110, // boil 1L of water
    ebikeWhPerKm: eq.ebike_wh_per_km ?? 10,
    teaspoonMl: eq.teaspoon_ml ?? 5,
    espressoShotMl: eq.espresso_shot_ml ?? 30,
    glassMl: eq.glass_ml ?? 250,
    bottleMl: eq.bottle_ml ?? 500,
    toiletFlushL: eq.toilet_flush_l ?? 6,
    showerLPerMin: eq.shower_l_per_min ?? 10,
    carGPerKm: eq.car_g_per_km ?? 170, // average EU/US new passenger car
    breathGPerMin: eq.breath_g_per_min ?? 0.7, // human exhaled CO2 at rest
    treeGPerHour: eq.tree_g_per_hour ?? 2.4, // mature tree absorption (~21 kg/yr)
    emailG: eq.email_g ?? 0.3 // short email, network+device share
  };

  // Every candidate has min >= 1 except the smallest unit of each
  // dimension, whose label handles sub-unit values ("under a second"), so
  // the picker never produces "0.5 kettles" or "0.05 minutes".
  function energyCandidates() {
    return [
      { perUnit: f.ledBulbW / 3600, label: (n) => (n < 1 ? 'under a second of an LED bulb' : `${round(n)} ${plural(round(n), 'second')} of an LED bulb`), max: 90 },
      { perUnit: f.ledBulbW / 60, label: (n) => `${round(n)} ${plural(round(n), 'minute')} of an LED bulb`, min: 1, max: 120 },
      { perUnit: f.microwaveW / 3600, label: (n) => `${round(n)} ${plural(round(n), 'second')} of a microwave`, min: 1, max: 90 },
      { perUnit: f.phoneChargeWh / 100, label: (n) => `${round(n)}% of a phone charge`, min: 1, max: 99 },
      { perUnit: f.phoneChargeWh, label: (n) => `${round(n)} full phone ${plural(Math.round(n), 'charge')}`, min: 1 },
      { perUnit: f.streamingWhPerMin, label: (n) => `${round(n)} ${plural(round(n), 'minute')} of video streaming`, min: 1, max: 600 },
      { perUnit: f.kettleBoilWh, label: (n) => `boiling ${round(n)} ${plural(round(n), 'kettle')} of water`, min: 1 },
      { perUnit: f.laptopW / 60, label: (n) => `${round(n)} ${plural(round(n), 'minute')} of laptop use`, min: 1, max: 120 },
      { perUnit: f.laptopW, label: (n) => `${round(n)} ${plural(round(n), 'hour')} of laptop use`, min: 1, max: 100 },
      { perUnit: f.ebikeWhPerKm / 1000, label: (n) => `riding an e-bike ${round(n)} ${plural(round(n), 'meter')}`, min: 50, max: 999 },
      { perUnit: f.ebikeWhPerKm, label: (n) => `riding an e-bike ${round(n)} km`, min: 1 }
    ];
  }

  function energy(wh) {
    const pick = pickEquivalent(wh, energyCandidates());
    const primary = pick ? pick.item.label(pick.n) : presentation().formatWh(wh);
    return { primary, secondary: presentation().formatWh(wh) };
  }

  function waterCandidates() {
    return [
      { perUnit: 0.05, label: (n) => (n < 1 ? 'less than a drop of water' : `${Math.round(n)} ${plural(Math.round(n), 'drop')} of water`), max: 100 },
      { perUnit: f.teaspoonMl, label: (n) => `${round(n)} ${plural(round(n), 'teaspoon')} of water`, min: 1, max: 30 },
      { perUnit: f.espressoShotMl, label: (n) => `${round(n)} espresso ${plural(round(n), 'shot')} of water`, min: 1, max: 30 },
      { perUnit: f.glassMl, label: (n) => `${round(n)} ${plural(round(n), 'glass', 'glasses')} of drinking water`, min: 1, max: 40 },
      { perUnit: f.bottleMl, label: (n) => `${round(n)} water ${plural(round(n), 'bottle')}`, min: 1, max: 60 },
      { perUnit: f.toiletFlushL * 1000, label: (n) => `${round(n)} toilet ${plural(round(n), 'flush', 'flushes')}`, min: 1, max: 100 },
      { perUnit: f.showerLPerMin * 1000, label: (n) => `${round(n)} ${plural(round(n), 'minute')} of showering`, min: 1 }
    ];
  }

  function water(ml) {
    const pick = pickEquivalent(ml, waterCandidates());
    const primary = pick ? pick.item.label(pick.n) : presentation().formatMl(ml);
    return { primary, secondary: presentation().formatMl(ml) };
  }

  function carbonCandidates() {
    const carMPerG = 1000 / f.carGPerKm;
    return [
      { perUnit: f.breathGPerMin / 60, label: (n) => (n < 1 ? 'under a second of breathing' : `${round(n)} ${plural(round(n), 'second')} of breathing`), max: 90 },
      { perUnit: f.breathGPerMin, label: (n) => `${round(n)} ${plural(round(n), 'minute')} of breathing`, min: 1, max: 30 },
      { perUnit: 1 / carMPerG, label: (n) => `driving a car ${round(n)} ${plural(round(n), 'meter')}`, min: 1, max: 999 },
      { perUnit: f.carGPerKm, label: (n) => `driving a car ${round(n)} km`, min: 1 },
      { perUnit: f.emailG, label: (n) => `sending ${Math.round(n)} short ${plural(Math.round(n), 'email')}`, min: 2, max: 500 },
      { perUnit: f.treeGPerHour, label: (n) => `${round(n)} ${plural(round(n), 'hour')} of one tree's CO₂ uptake`, min: 1, max: 48 },
      { perUnit: f.treeGPerHour * 24, label: (n) => `${round(n)} ${plural(round(n), 'day')} of one tree's CO₂ uptake`, min: 1 }
    ];
  }

  function carbon(g) {
    const pick = pickEquivalent(g, carbonCandidates());
    const primary = pick ? pick.item.label(pick.n) : presentation().formatG(g);
    return { primary, secondary: presentation().formatG(g) };
  }

  /**
   * A range in everyday units: "between … and …", or "at least …" when the
   * high end is null. Equal ends read as the single figure.
   */
  function inRange(convert, low, high) {
    const { joinRange } = presentation();
    const lo = convert(low);
    if (high === null) return { primary: `at least ${lo.primary}`, secondary: joinRange(lo.secondary, null) };
    const hi = convert(high);
    const secondary = joinRange(lo.secondary, hi.secondary);
    if (lo.primary === hi.primary) return { primary: lo.primary, secondary };
    const oneUnit = pickRangeLabel(low, high, convert.candidates());
    return { primary: oneUnit || `between ${lo.primary} and ${hi.primary}`, secondary };
  }

  energy.candidates = energyCandidates;
  water.candidates = waterCandidates;
  carbon.candidates = carbonCandidates;

  // "about 4 minutes", but never "about under a second".
  const about = (text) => (/^(under|less than) /.test(text) ? text : `about ${text}`);

  const energyRange = (lowWh, highWh) => inRange(energy, lowWh, highWh);
  const waterRange = (lowMl, highMl) => inRange(water, lowMl, highMl);
  const carbonRange = (lowG, highG) => inRange(carbon, lowG, highG);

  /**
   * All three comparisons for an impact object from ImpactEngine. A model
   * nobody has measured always shows its range: "between … and …" when it
   * thinks, "at least …" for a floor, and "about …" with the range as the
   * technical figure otherwise (PLAN.md Step 8). `times` repeats the same
   * query, for "25 queries a day".
   */
  function forImpact(impact, times = 1) {
    const k = Number.isFinite(times) && times > 0 ? times : 1;
    const range = impact.energy.range;
    if (!range) {
      return {
        energy: energy(impact.energy.wh * k),
        water: water(impact.water.ml * k),
        carbon: carbon(impact.carbon.gCO2e * k)
      };
    }
    const dims = [
      ['energy', energy, impact.energy.wh, range.lowWh, range.highWh],
      ['water', water, impact.water.ml, impact.water.range.lowMl, impact.water.range.highMl],
      ['carbon', carbon, impact.carbon.gCO2e, impact.carbon.range.lowG, impact.carbon.range.highG]
    ];
    const out = {};
    for (const [key, convert, rawPoint, rawLow, rawHigh] of dims) {
      const point = rawPoint * k;
      const low = rawLow * k;
      const high = rawHigh === null ? null : rawHigh * k;
      const r = inRange(convert, low, high);
      out[key] = range.rangeOnly
        ? r
        : { primary: about(convert(point).primary), secondary: r.secondary };
    }
    return out;
  }

  /**
   * forImpact for a set of impacts shown side by side (Compare): one
   * everyday unit per metric across the whole set, so the rows can be read
   * against each other. Every figure a row shows (a range's two ends, an
   * estimate's "about" point, a floor's least, a measured model's number) is
   * pooled per metric, and one unit is chosen for the pool the way a single
   * range picks its unit. When no unit counts every figure as at least one
   * of the thing, every row shows its technical figure instead. The
   * secondary (technical) text is forImpact's. A null impact gives null.
   */
  function forImpacts(impacts) {
    const list = Array.isArray(impacts) ? impacts : [];
    const shown = list.map((impact) => (impact ? shownFigures(impact) : null));
    const singles = list.map((impact) => (impact ? forImpact(impact) : null));
    const out = list.map((impact) => (impact ? {} : null));
    for (const [key, convert] of Object.entries(METRICS)) {
      const pick = sharedPick(shown, key, convert);
      shown.forEach((s, i) => {
        if (!s) return;
        const secondary = singles[i][key].secondary;
        const f = s[key];
        out[i][key] = { primary: pick ? inUnit(pick.item, f) : technical(f, secondary, convert), secondary };
      });
    }
    return out;
  }

  const METRICS = { energy, water, carbon };

  // The unit forImpacts gives one metric across a set: chosen from every
  // figure the rows show, as a single range picks its unit. Null when none
  // counts every figure as at least one of the thing.
  function sharedPick(shown, key, convert) {
    const pool = [];
    for (const s of shown) {
      if (!s) continue;
      for (const v of s[key].values) if (v > 0) pool.push(v);
    }
    return pool.length ? pickRangeItem(Math.min(...pool), Math.max(...pool), convert.candidates()) : null;
  }

  // Up to this count a figure in the shared unit still reads at a glance.
  const SHARED_UNIT_MAX_COUNT = 1000;
  // From this count a time or distance steps up to its next unit, while
  // that still counts at least one: "550,800 seconds of an LED bulb" reads
  // as "6.4 days of an LED bulb", "708 minutes" as "11.8 hours".
  const STEP_UP_FROM = 100;
  const LARGER_STEP = { second: [60, 'minute'], minute: [60, 'hour'], hour: [24, 'day'], meter: [1000, 'km'] };

  // A label in the shared unit, stepped up to a larger unit of the same
  // thing where it has one; null when it still counts 1,000 or more.
  function steppedLabel(item, n) {
    const m = n >= STEP_UP_FROM ? /^(.*?)(\d[\d.]*) (second|minute|hour|meter)s?\b(.*)$/.exec(item.label(n)) : null;
    if (!m) return n < SHARED_UNIT_MAX_COUNT ? item.label(n) : null;
    let [, before, , unit, after] = m;
    let value = n;
    while (LARGER_STEP[unit] && value >= STEP_UP_FROM && value / LARGER_STEP[unit][0] >= 1) {
      value /= LARGER_STEP[unit][0];
      unit = LARGER_STEP[unit][1];
    }
    if (value >= SHARED_UNIT_MAX_COUNT) return null;
    const word = unit === 'km' ? 'km' : plural(round(value), unit);
    return `${before}${round(value)} ${word}${after}`;
  }

  /**
   * An amount of one metric ('energy', 'water' or 'carbon') beside a set of
   * impacts shown with forImpacts, such as Compare's saving per 100 queries,
   * in the same everyday thing the set's rows use for that metric, so it can
   * be read against them: "6.4 days of an LED bulb" beside rows in seconds
   * of an LED bulb. From 100 of a time or distance it steps up (seconds,
   * minutes, hours, days; meters, km) while the next unit counts at least
   * one. It must count at least one of the thing and under 1,000; when it
   * can't, or no unit is shared, the amount reads in its own everyday unit,
   * as energy/water/carbon pick one. sameUnit says which.
   * @returns {{primary: string, secondary: string, sameUnit: boolean}}
   */
  function inSharedUnit(impacts, metric, amount) {
    const convert = METRICS[metric];
    if (!convert) throw new Error(`inSharedUnit: unknown metric ${metric}`);
    const own = convert(amount);
    const list = Array.isArray(impacts) ? impacts : [];
    const pick = sharedPick(list.map((impact) => (impact ? shownFigures(impact) : null)), metric, convert);
    if (pick && amount > 0) {
      const n = amount / pick.item.perUnit;
      const label = n >= Math.max(1, pick.item.min ?? 1) ? steppedLabel(pick.item, n) : null;
      if (label) return { primary: label, secondary: own.secondary, sameUnit: true };
    }
    return { primary: own.primary, secondary: own.secondary, sameUnit: false };
  }

  // What forImpact shows for one metric of an impact: the kind of figure
  // and its numbers.
  function shownFigures(impact) {
    const range = impact.energy.range;
    const dims = {
      energy: [impact.energy.wh, range && range.lowWh, range && range.highWh],
      water: [impact.water.ml, range && impact.water.range.lowMl, range && impact.water.range.highMl],
      carbon: [impact.carbon.gCO2e, range && impact.carbon.range.lowG, range && impact.carbon.range.highG]
    };
    const out = {};
    for (const [key, [point, low, high]] of Object.entries(dims)) {
      if (!range) out[key] = { kind: 'point', values: [point] };
      else if (high === null) out[key] = { kind: 'floor', values: [low] };
      else if (range.rangeOnly) out[key] = { kind: 'range', values: [low, high] };
      else out[key] = { kind: 'about', values: [point] };
    }
    return out;
  }

  // A shown figure in the chosen unit: "1.5–141 seconds of a microwave",
  // "about 3 seconds of a microwave", "at least 2 seconds of a microwave".
  function inUnit(item, f) {
    const n = f.values.map((v) => v / item.perUnit);
    if (f.kind === 'range') {
      const label = n[0] === n[1] ? item.label(n[1]) : rangeLabel(item, n[0], n[1]);
      if (label) return label;
      return `between ${item.label(n[0])} and ${item.label(n[1])}`;
    }
    const text = item.label(n[0]);
    if (f.kind === 'floor') return `at least ${text}`;
    if (f.kind === 'about') return about(text);
    return text;
  }

  // No everyday unit fits the set: the technical figure, worded as the row's kind.
  function technical(f, secondary, convert) {
    return f.kind === 'about' ? `about ${convert(f.values[0]).secondary}` : secondary;
  }

  /**
   * Narrative summary for aggregated totals (dashboard / weekly recap), e.g.
   * "Your 142 queries this week used the energy of boiling 3.1 kettles…".
   * With { team: true }, a team's: "Your team's 480 queries used…".
   */
  function forTotals(totals, periodLabel, opts = {}) {
    // With an estimate among them, the totals are a range too.
    const r = totals.range;
    const e = r ? energyRange(r.lowWh, r.highWh) : energy(totals.energyWh);
    const w = r ? waterRange(r.lowMl, r.highMl) : water(totals.waterMl);
    const c = r ? carbonRange(r.lowG, r.highG) : carbon(totals.carbonG);
    return {
      energy: e,
      water: w,
      carbon: c,
      sentence:
        `${opts && opts.team ? 'Your team\'s' : 'Your'} ${presentation().formatCount(totals.queries)} ${plural(totals.queries, 'query', 'queries')}` +
        (periodLabel ? ` ${periodLabel}` : '') +
        ` used the energy of ${e.primary} (${e.secondary}), ` +
        `the water of ${w.primary} (${w.secondary}), ` +
        `and emitted as much CO₂ as ${c.primary} (${c.secondary}).`
    };
  }

  return { energy, water, carbon, energyRange, waterRange, carbonRange, forImpact, forImpacts, inSharedUnit, forTotals, factors: f };
}

const ConversionsModule = { createConverters };

if (typeof globalThis !== 'undefined') {
  globalThis.EcoPromptCore = globalThis.EcoPromptCore || {};
  Object.assign(globalThis.EcoPromptCore, ConversionsModule);
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = ConversionsModule;
}
