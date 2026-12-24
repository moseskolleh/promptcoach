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
 * Labels round with round() or Math.round(); the low end follows suit, and
 * an item marked whole (drops, emails) is tried with Math.round only.
 */
function rangeLabel(item, nLow, nHigh) {
  const text = item.label(nHigh);
  // A thing that only counts whole (drops, emails) rounds both ends whole:
  // "2–126 drops", never "1.7–126 drops".
  for (const fmt of item.whole ? [Math.round] : [round, Math.round]) {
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
    const glass = { perUnit: f.glassMl, label: (n) => `${round(n)} ${plural(round(n), 'glass', 'glasses')} of drinking water`, min: 1, max: 40 };
    const teaspoon = { perUnit: f.teaspoonMl, label: (n) => `${round(n)} ${plural(round(n), 'teaspoon')} of water`, min: 1, max: 30, larger: glass };
    return [
      // A drop of water counts whole: "9 drops", never "8.6 drops".
      { perUnit: 0.05, label: (n) => (n < 1 ? 'less than a drop of water' : `${Math.round(n)} ${plural(Math.round(n), 'drop')} of water`), max: 100, larger: teaspoon, whole: true },
      teaspoon,
      { perUnit: f.espressoShotMl, label: (n) => `${round(n)} espresso ${plural(round(n), 'shot')} of water`, min: 1, max: 30 },
      glass,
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
      // An email counts whole: "sending 6 short emails".
      { perUnit: f.emailG, label: (n) => `sending ${Math.round(n)} short ${plural(Math.round(n), 'email')}`, min: 2, max: 500, whole: true },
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
    // No everyday unit holds both ends: the technical range, as a Compare
    // column no unit fits reads, never two things ("between under a second
    // of breathing and sending 4 short emails") nor a count past 1,000.
    const oneUnit = singleRangeLabel(low, high, convert.candidates());
    return { primary: oneUnit || secondary, secondary };
  }

  // A range in one everyday unit (pickRangeLabel). One that would count
  // 1,000 or more of it takes a larger step of a thing's ladder instead, as
  // a Compare column does ("34.4–15,403 seconds of an LED bulb" reads
  // "0.57–257 minutes of an LED bulb"); null when no step of any thing
  // holds both ends ("4–1,975 drops of water" has none: teaspoons would
  // start at 0.04).
  function singleRangeLabel(low, high, items) {
    const pick = pickRangeItem(low, high, items);
    if (pick && high / pick.item.perUnit < SHARED_UNIT_MAX_COUNT) return pick.label;
    for (const item of pick ? [pick.item, ...items] : items) {
      const step = columnStep(item, low, high);
      const label = step ? rangeLabel(step.item, low / step.item.perUnit, high / step.item.perUnit) : null;
      if (label) return label;
    }
    return null;
  }

  energy.candidates = energyCandidates;
  water.candidates = waterCandidates;
  carbon.candidates = carbonCandidates;

  // "about 4 minutes", "driving a car about 2.1 meters" (next to the number
  // where the unit opens with what you do), but never "about under a second".
  const about = (text) => {
    if (/^(under|less than) /.test(text)) return text;
    if (/^\d/.test(text) || !/\d/.test(text)) return `about ${text}`;
    return text.replace(/\d/, (d) => `about ${d}`);
  };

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
   * pooled per metric, and one thing is chosen for the pool the way a single
   * range picks its unit. The whole column then takes one step of that
   * thing's ladder (seconds → minutes → hours → days of an LED bulb, drops
   * → teaspoons → glasses of water): the smallest at which every count is
   * under 1,000 and every low end at least 0.1, and a larger one while every
   * figure there still counts one or more and the largest counts 100 or
   * more. So a bigger number always means a bigger footprint. When no step
   * holds every row, another thing's ladder is tried; when none does, every
   * row shows its technical figure instead (the "≈ N×" beside each row
   * carries the comparison), all in one prefix (present.js
   * columnFigureFormat: Wh, or kWh when every figure reaches it), and
   * `everyday` says which. The secondary (technical) text is forImpact's,
   * or in a technical column, in the column's prefix. A null impact gives
   * null.
   * opts.unitFrom: other impacts to take the thing from, instead of the set
   * itself (the coach keeps the thing it showed while only the effort
   * changes); a row that can't be read in it reads technical.
   */
  function forImpacts(impacts, opts = {}) {
    const list = Array.isArray(impacts) ? impacts : [];
    const shown = list.map((impact) => (impact ? shownFigures(impact) : null));
    const singles = list.map((impact) => (impact ? forImpact(impact) : null));
    const out = list.map((impact) => (impact ? {} : null));
    const from = Array.isArray(opts.unitFrom) ? opts.unitFrom.map((x) => (x ? shownFigures(x) : null)) : null;
    for (const [key, convert] of Object.entries(METRICS)) {
      const unit = columnUnit(shown, key, convert, from);
      // A technical column: one prefix for every figure it shows.
      const fmt = unit ? null : presentation().columnFigureFormat(key, list.flatMap((impact) => (impact ? technicalValues(impact, key) : [])));
      shown.forEach((s, i) => {
        if (!s) return;
        if (unit) {
          out[i][key] = { primary: inUnit(unit.item, s[key]), secondary: singles[i][key].secondary, everyday: true };
          return;
        }
        const secondary = technicalSecondary(list[i], key, fmt);
        out[i][key] = { primary: technical(s[key], secondary, fmt), secondary, everyday: false };
      });
    }
    return out;
  }

  // An impact's technical figures for one metric, as forImpact writes its
  // secondary text: the range's ends (a floor's least), else the figure.
  function technicalEnds(impact, key) {
    const range = impact.energy.range;
    if (!range) return { point: TECH_POINT[key](impact) };
    const [low, high] = TECH_RANGE[key](impact);
    return { low, high };
  }

  const TECH_POINT = {
    energy: (i) => i.energy.wh,
    water: (i) => i.water.ml,
    carbon: (i) => i.carbon.gCO2e
  };
  const TECH_RANGE = {
    energy: (i) => [i.energy.range.lowWh, i.energy.range.highWh],
    water: (i) => [i.water.range.lowMl, i.water.range.highMl],
    carbon: (i) => [i.carbon.range.lowG, i.carbon.range.highG]
  };

  // Every technical figure a row may show for one metric: its secondary
  // text's numbers and an estimate's "about" point.
  function technicalValues(impact, key) {
    const ends = technicalEnds(impact, key);
    return ends.point !== undefined ? [ends.point] : [ends.low, ends.high, TECH_POINT[key](impact)].filter((v) => v !== null);
  }

  // forImpact's secondary text for one metric, in a column's prefix.
  function technicalSecondary(impact, key, fmt) {
    const ends = technicalEnds(impact, key);
    if (ends.point !== undefined) return fmt(ends.point);
    return presentation().joinRange(fmt(ends.low), ends.high === null ? null : fmt(ends.high));
  }

  const METRICS = { energy, water, carbon };

  // Every positive figure the rows show for one metric.
  function pooled(shown, key) {
    const pool = [];
    for (const s of shown) {
      if (!s) continue;
      for (const v of s[key].values) if (v > 0) pool.push(v);
    }
    return pool;
  }

  // The unit forImpacts gives one metric across a set, a step of one
  // thing's ladder ({ item, stepped }), or null when the column reads
  // technical. The thing is
  // chosen from `from` (default: the rows themselves) as a single range
  // picks its unit; without `from`, another thing whose ladder holds every
  // row is tried when the first one's can't.
  function columnUnit(shown, key, convert, from = null) {
    const pool = pooled(shown, key);
    if (!pool.length) return null;
    const lo = Math.min(...pool);
    const hi = Math.max(...pool);
    const basis = from ? pooled(from, key) : pool;
    const pick = basis.length ? pickRangeItem(Math.min(...basis), Math.max(...basis), convert.candidates()) : null;
    const first = pick ? columnStep(pick.item, lo, hi) : null;
    if (first || from) return first;
    for (const item of convert.candidates()) {
      const step = columnStep(item, lo, hi);
      if (step) return step;
    }
    return null;
  }

  // Up to this count a figure still reads at a glance.
  const SHARED_UNIT_MAX_COUNT = 1000;
  // A low end may read as a fraction, down to this, once a column steps up
  // ("0.57–17.5 minutes" beside "42–97 minutes").
  const STEPPED_LOW_MIN = 0.1;
  // From this count a time or distance steps up to its next unit, while
  // every figure there still counts at least one: "708 minutes" reads as
  // "11.8 hours", "550,800 seconds of an LED bulb" as "6.4 days".
  const STEP_UP_FROM = 100;
  const LARGER_STEP = { second: [60, 'minute'], minute: [60, 'hour'], hour: [24, 'day'], meter: [1000, 'km'] };

  // The next larger unit of the same thing, as an item with its factor:
  // a time or distance in the label (seconds of an LED bulb → minutes of an
  // LED bulb → hours → days; a car's meters → km), or the item's own
  // `larger` (drops of water → teaspoons → glasses). Null when there is none.
  function largerUnit(item) {
    if (item.larger) return { item: item.larger, factor: item.larger.perUnit / item.perUnit };
    const m = /^(.*?)(\d[\d.]*) (second|minute|hour|meter)s?\b(.*)$/.exec(item.label(STEP_UP_FROM * 2));
    if (!m || !LARGER_STEP[m[3]]) return null;
    const [factor, unit] = LARGER_STEP[m[3]];
    const [, before, , , after] = m;
    return {
      factor,
      item: {
        perUnit: item.perUnit * factor,
        label: (n) => `${before}${round(n)} ${unit === 'km' ? 'km' : plural(round(n), unit)}${after}`
      }
    };
  }

  // The step of an item's ladder that reads figures from lo to hi (in the
  // metric's own unit) at a glance: { item, stepped }, or null. The item
  // itself must count lo as at least lowMin of it (one, or the item's own
  // least, as a single range does); a larger step may count a fraction down
  // to 0.1. The smallest step that keeps every count under 1,000 wins, then
  // it steps further up while the largest counts 100 or more and every
  // figure still counts at least one ("11.5–784 hours", not "0.48–32.7
  // days"; "1.7–9.7 hours", not "101–580 minutes").
  function columnStep(item, lo, hi, lowMin = Math.max(1, item.min ?? 1)) {
    if (lo / item.perUnit < lowMin) return null;
    let cur = item;
    let stepped = false;
    let fits = hi / item.perUnit < SHARED_UNIT_MAX_COUNT;
    for (let next = largerUnit(cur); next; next = largerUnit(cur)) {
      const nLo = lo / next.item.perUnit;
      if (fits && !(hi / cur.perUnit >= STEP_UP_FROM && nLo >= 1)) break;
      if (!fits && nLo < STEPPED_LOW_MIN) return null;
      cur = next.item;
      stepped = true;
      fits = hi / cur.perUnit < SHARED_UNIT_MAX_COUNT;
    }
    return fits ? { item: cur, stepped } : null;
  }

  // A label for one amount in a column's unit, stepped up as a column would
  // be; null when it still counts 1,000 or more, or too little to count.
  function steppedLabel(unit, amount) {
    const step = columnStep(unit.item, amount, amount, unit.stepped ? STEPPED_LOW_MIN : undefined);
    return step ? step.item.label(amount / step.item.perUnit) : null;
  }

  /**
   * An amount of one metric ('energy', 'water' or 'carbon') beside a set of
   * impacts shown with forImpacts, such as Compare's saving per 100 queries,
   * in the same everyday thing the set's column uses for that metric, so it
   * can be read against the rows: "6.4 days of an LED bulb" beside rows in
   * minutes of an LED bulb. From 100 of a time or distance it steps up
   * (seconds, minutes, hours, days; meters, km) while the next unit counts
   * at least one. It must count at least one of the thing (0.1 of a larger
   * step) and under 1,000; when it can't, or the column reads technical, the
   * amount reads in its own everyday unit, as energy/water/carbon pick one.
   * sameUnit says which.
   * @returns {{primary: string, secondary: string, sameUnit: boolean}}
   */
  function inSharedUnit(impacts, metric, amount) {
    const convert = METRICS[metric];
    if (!convert) throw new Error(`inSharedUnit: unknown metric ${metric}`);
    const own = convert(amount);
    const list = Array.isArray(impacts) ? impacts : [];
    const unit = columnUnit(list.map((impact) => (impact ? shownFigures(impact) : null)), metric, convert);
    const label = unit && amount > 0 ? steppedLabel(unit, amount) : null;
    if (label) return { primary: label, secondary: own.secondary, sameUnit: true };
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

  // A shown figure in the column's unit: "1.5–141 seconds of a microwave",
  // "about 3 seconds of a microwave", "at least 2 seconds of a microwave".
  function inUnit(unit, f) {
    const n = f.values.map((v) => v / unit.perUnit);
    if (f.kind === 'range') {
      const lo = n[0];
      const hi = n[n.length - 1];
      const label = lo === hi ? unit.label(hi) : rangeLabel(unit, lo, hi);
      if (label) return label;
      return `between ${unit.label(lo)} and ${unit.label(hi)}`;
    }
    const text = unit.label(n[0]);
    if (f.kind === 'floor') return `at least ${text}`;
    if (f.kind === 'about') return about(text);
    return text;
  }

  // No everyday unit fits the set: the technical figure in the column's
  // prefix, worded as the row's kind.
  function technical(f, secondary, fmt) {
    return f.kind === 'about' ? `about ${fmt(f.values[0])}` : secondary;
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
    const { withTechnical } = presentation();
    return {
      energy: e,
      water: w,
      carbon: c,
      sentence:
        `${opts && opts.team ? 'Your team\'s' : 'Your'} ${presentation().formatCount(totals.queries)} ${plural(totals.queries, 'query', 'queries')}` +
        (periodLabel ? ` ${periodLabel}` : '') +
        ` used the energy of ${withTechnical(e)}, ` +
        `the water of ${withTechnical(w)}, ` +
        `and emitted as much CO₂ as ${withTechnical(c)}.`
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
