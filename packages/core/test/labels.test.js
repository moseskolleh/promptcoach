// EcoPrompt Coach Core — honest labels for estimates (PLAN.md Step 8).
// node --test
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const {
  ImpactEngine, createConverters, describeImpact, savingClaim, versusGreenest, formatWh, formatWhRange, METHOD_CHIPS, aggregateImpacts
} = require('../src/index');
const core = require('../src/index');
const modelsData = require('../src/data/models.json');
const grids = require('../src/data/grids.json');
const equivalents = require('../src/data/equivalents.json');

function current(id, extra) {
  return {
    model_id: id, name: id, provider: 'Test', host: 'AWS', host_key: 'aws',
    status: 'current', released: '2026-09-01', data_source: 'extrapolated',
    sources: [{ url: 'https://example.org/card', status: 'fetched', checked_on: '2026-10-19' }],
    ...extra
  };
}

const data = JSON.parse(JSON.stringify(modelsData));
data.models.push(
  current('always', { thinking: 'always', estimate: { method: 'tier', tier: 'frontier' } }),
  current('adaptive', { thinking: 'adaptive', estimate: { method: 'tier', tier: 'frontier' } }),
  current('plain', { thinking: 'none', estimate: { method: 'tier', tier: 'frontier' } }),
  current('small', { thinking: 'none', estimate: { method: 'tier', tier: 'small' } }),
  current('open', { thinking: 'none', params: { total_b: 120, active_b: 12, precision: 'fp8' }, estimate: { method: 'active-params' } }),
  current('open-thinks', { thinking: 'always', params: { total_b: 320, active_b: 18, precision: 'fp8' }, estimate: { method: 'active-params' } })
);
const engine = new ImpactEngine({ models: data, grids });
const conv = createConverters(equivalents);
const ESTIMATED = ['always', 'adaptive', 'plain', 'small', 'open', 'open-thinks'];
const SHAPES = [[100, 300], [150, 400], [1000, 1000], [10000, 1500]];
const at = (modelId, inputTokens = 150, outputTokens = 400, options = {}) =>
  engine.estimateImpact({ modelId, inputTokens, outputTokens, options });

test('a measured or benchmarked model keeps its single number and grade', () => {
  for (const { id } of engine.listModels({ includeReference: true }).filter((m) => !engine.getModel(m.id).estimate)) {
    const impact = at(id);
    const d = describeImpact(impact);
    assert.strictEqual(d.estimated, false, id);
    assert.strictEqual(d.methodChip, null, id);
    assert.strictEqual(d.note, null, id);
    assert.strictEqual(d.gradeText, impact.grade.grade, id);
    assert.strictEqual(d.whText, formatWh(impact.energy.wh), id);
    // Its relatable text is exactly what it was before ranges existed.
    assert.deepStrictEqual(conv.forImpact(impact), {
      energy: conv.energy(impact.energy.wh),
      water: conv.water(impact.water.ml),
      carbon: conv.carbon(impact.carbon.gCO2e)
    }, id);
  }
});

test('every estimate shows its range, its method and "Probably an overestimate"', () => {
  for (const id of ESTIMATED) {
    for (const [tIn, tOut] of SHAPES) {
      const impact = at(id, tIn, tOut);
      const d = describeImpact(impact);
      const label = `${id} ${tIn}/${tOut}`;
      assert.strictEqual(d.estimated, true, label);
      assert.strictEqual(d.methodChip, METHOD_CHIPS[impact.estimate.method], label);
      assert.strictEqual(d.note, 'Probably an overestimate', label);
      assert.ok(d.noteReason, label);
      assert.strictEqual(d.rangeText, formatWhRange(impact.energy.range.lowWh, impact.energy.range.highWh), label);
      // A model that thinks shows the range as its figure, never a point.
      if (d.rangeOnly) assert.strictEqual(d.whText, d.rangeText, label);
      else assert.strictEqual(d.whText, formatWh(impact.energy.wh), label);
      // The technical figure on every dimension is the range.
      const rel = conv.forImpact(impact);
      assert.strictEqual(rel.energy.secondary,
        conv.energyRange(impact.energy.range.lowWh, impact.energy.range.highWh).secondary, label);
      for (const dim of ['energy', 'water', 'carbon']) {
        if (d.rangeOnly) assert.ok(!/^about /.test(rel[dim].primary), `${label} ${dim}: ${rel[dim].primary}`);
        // "about" leads, or sits by the number where the unit opens with
        // what you do: "driving a car about 2.1 meters".
        else assert.ok(/^about |^[a-z][a-z ]* about \d/.test(rel[dim].primary), `${label} ${dim}: ${rel[dim].primary}`);
      }
    }
  }
  assert.strictEqual(METHOD_CHIPS.tier, 'Estimate · from similar models');
  assert.strictEqual(METHOD_CHIPS['active-params'], 'Estimate · from model size');
});

test('the grade is a range whenever the energy range crosses a band', () => {
  for (const id of ESTIMATED) {
    for (const [tIn, tOut] of SHAPES) {
      const impact = at(id, tIn, tOut);
      const d = describeImpact(impact);
      const lo = engine.gradeFor(impact.energy.range.lowWh).grade;
      const hi = engine.gradeFor(impact.energy.range.highWh).grade;
      assert.strictEqual(d.gradeLow, lo);
      assert.strictEqual(d.gradeHigh, hi);
      assert.strictEqual(d.gradeText, lo === hi ? lo : `${lo}–${hi}`, `${id} ${tIn}/${tOut}`);
    }
  }
  // At 150/400 a frontier model that may or may not think spans B to E.
  assert.strictEqual(describeImpact(at('adaptive')).gradeText, 'B–E');
  assert.strictEqual(describeImpact(at('adaptive')).gradeLabel, 'Eco-grade B to E');
});

test('a floor reads "at least", with no high end', () => {
  const impact = at('always', 150, 400, { multiAgent: true });
  const d = describeImpact(impact);
  assert.strictEqual(d.floor, true);
  assert.strictEqual(d.highWh, null);
  assert.strictEqual(d.gradeHigh, null);
  assert.strictEqual(d.gradeText, `≥ ${d.gradeLow}`);
  assert.strictEqual(d.gradeLabel, `Eco-grade ${d.gradeLow} or worse`);
  assert.match(d.whText, /^≥ /);
  const rel = conv.forImpact(impact);
  for (const dim of ['energy', 'water', 'carbon']) {
    assert.match(rel[dim].primary, /^at least /, dim);
    assert.match(rel[dim].secondary, /^≥ /, dim);
  }
});

test('ranges read in one everyday unit when one fits, never in a sliver of a thing nor in thousands of it', () => {
  assert.strictEqual(conv.energyRange(8.93, 16.7).primary, '6.9–12.8 minutes of video streaming');
  assert.strictEqual(conv.energyRange(0.05, 0.2).primary, '18–72 seconds of an LED bulb');
  // Too wide for one unit's comfortable span: still one unit, so the two
  // ends can be compared, taken up a thing's ladder until neither end
  // counts 1,000 or more (as a Compare column is): "0.2–200 hours of an
  // LED bulb", not "1.5–1,538 minutes of video streaming".
  assert.strictEqual(conv.energyRange(2, 2000).primary, '0.2–200 hours of an LED bulb');
  // "34.2–1,049 seconds of an LED bulb" reads in minutes.
  assert.strictEqual(conv.energyRange(0.095, 2.91).primary, '0.57–17.5 minutes of an LED bulb');
  // Where no step of any thing holds both ends ("4–1,976 drops of water";
  // teaspoons would start at 0.04), the technical range reads instead, as
  // a Compare column no unit fits does, and isn't repeated beside itself.
  const noLadder = conv.waterRange(0.2, 98.8);
  assert.strictEqual(noLadder.primary, '0.200–98.8 mL');
  assert.strictEqual(noLadder.secondary, noLadder.primary);
  assert.strictEqual(core.withTechnical(noLadder), '0.200–98.8 mL');
  assert.strictEqual(core.technicalBeside(noLadder), '');
  assert.strictEqual(core.withTechnical(conv.energyRange(0.05, 0.2)), '18–72 seconds of an LED bulb (0.050–0.200 Wh)');
  // Nor two things when no one thing counts the low end.
  assert.strictEqual(conv.carbonRange(0.010, 1.18).primary, '0.010–1.18 g CO₂e');
  // Ends that read the same are one figure.
  assert.strictEqual(conv.waterRange(7, 7.01).primary, conv.water(7).primary);
  // No zero, and no low end under 0.1 of a thing ("0.05 minutes"); a
  // fraction of one only on a larger step of a ladder.
  const awkward = /^0(?:\.\d+)?\s(?!(minute|hour|day|teaspoon|glass|km)s?\b)|(^|\s)0(\.0\d*)?[ –]|\b0\.\d+[ –](?!.*(minutes|hours|days|teaspoons|glasses|km)\b)/;
  const counts = (text) => (text.match(/\d[\d.,]*/g) || []).map((x) => Number(x.replace(/,/g, '')));
  for (const id of ESTIMATED) {
    for (const [tIn, tOut] of SHAPES) {
      for (const options of [{}, { multiAgent: true }, { reasoningEffort: 'max' }]) {
        const rel = conv.forImpact(at(id, tIn, tOut, options));
        for (const dim of ['energy', 'water', 'carbon']) {
          assert.ok(!awkward.test(rel[dim].primary), `${id} ${tIn}/${tOut} ${dim}: ${rel[dim].primary}`);
          assert.ok(counts(rel[dim].primary).every((n) => n < 1000), `${id} ${tIn}/${tOut} ${dim}: ${rel[dim].primary}`);
          assert.ok(!/^between /.test(rel[dim].primary), `two units: ${id} ${tIn}/${tOut} ${dim}: ${rel[dim].primary}`);
          assert.ok(!/about (under|less than)/.test(rel[dim].primary), rel[dim].primary);
        }
      }
    }
  }
  // The same for every current model at every effort it offers, down to a
  // two-word prompt: Claude Haiku 5.5 at Max (0.095–42.8 Wh) counted
  // "4–1,975 drops of water", and on "hi" read "between under a second of
  // breathing and sending 4 short emails".
  for (const m of engine.listModels()) {
    for (const effort of [undefined, ...core.effortOptions(engine.getModel(m.id)).map((o) => o.level)]) {
      for (const [tIn, tOut] of [[3, 10], [10, 20], [100, 300], [2000, 1500], [10000, 1500]]) {
        const rel = conv.forImpact(engine.estimateImpact(core.impactRequest({ modelId: m.id, inTokens: tIn, outTokens: tOut, effort })));
        for (const dim of ['energy', 'water', 'carbon']) {
          const label = `${m.id} ${effort || 'default'} ${tIn}/${tOut} ${dim}: ${rel[dim].primary}`;
          assert.ok(counts(rel[dim].primary).every((n) => n < 1000) || rel[dim].primary === rel[dim].secondary, label);
          assert.ok(!/^between /.test(rel[dim].primary), label);
        }
      }
    }
  }
});

test('forImpact can repeat the same query', () => {
  const ref = at('gpt-4o');
  assert.deepStrictEqual(conv.forImpact(ref, 25).energy, conv.energy(ref.energy.wh * 25));
  const est = at('adaptive');
  assert.deepStrictEqual(conv.forImpact(est, 25).energy,
    conv.energyRange(est.energy.range.lowWh * 25, est.energy.range.highWh * 25));
  const floor = at('always', 150, 400, { multiAgent: true });
  assert.match(conv.forImpact(floor, 25).water.secondary, /^≥ /);
  assert.deepStrictEqual(conv.forImpact(est, 0), conv.forImpact(est));
});

test('Wh ranges share their unit', () => {
  assert.strictEqual(formatWhRange(0.522, 16.7), '0.522–16.7 Wh');
  assert.strictEqual(formatWhRange(8.93, null), '≥ 8.93 Wh');
  assert.strictEqual(formatWhRange(1.234, 1.2341), '1.23 Wh');
  assert.strictEqual(formatWhRange(850, 1200), '850 Wh – 1.20 kWh');
});

test('a saving is a percentage only when the ranges do not overlap', () => {
  // Two benchmarked models: the same percentage compareModels gives.
  const cmp = engine.compareModels({ modelIds: ['gpt-4o-mini', 'gpt-4o'], inputTokens: 150, outputTokens: 400 });
  assert.deepStrictEqual(savingClaim(cmp.best, cmp.worst),
    { claim: 'percent', percentage: cmp.potentialSavings.percentage, atLeast: false, energyWh: cmp.potentialSavings.energyWh });
  assert.strictEqual(savingClaim(cmp.worst, cmp.best), null);

  // Disjoint ranges: at least the gap between the near ends.
  const plain = at('plain');
  const always = at('always');
  const claim = savingClaim(plain, always);
  assert.strictEqual(claim.claim, 'percent');
  assert.strictEqual(claim.atLeast, true);
  assert.ok(claim.percentage > 0 && claim.percentage <= Math.round((1 - plain.energy.range.highWh / always.energy.range.lowWh) * 100));

  // Overlapping ranges: "probably", never a number.
  const overlap = savingClaim(plain, at('adaptive'));
  assert.deepStrictEqual(overlap, { claim: 'probably', percentage: null, atLeast: false, energyWh: null });

  // A floor has no high end, so it never claims to be less.
  assert.strictEqual(savingClaim(at('always', 150, 400, { multiAgent: true }), at('adaptive', 150, 400, { reasoningEffort: 'max' })), null);
  // Against a floor, a model can be certainly less.
  assert.strictEqual(savingClaim(plain, at('always', 150, 400, { multiAgent: true })).atLeast, true);
});

test('totals that include an estimate are a range; one floor makes them a floor', () => {
  const ref = at('gpt-4o');
  const est = at('adaptive');
  // Measured only: no range, the same shape as before.
  assert.strictEqual(engine.aggregate([ref, ref]).range, undefined);

  const totals = engine.aggregate([ref, est]);
  assert.strictEqual(totals.energyWh, ref.energy.wh + est.energy.wh);
  assert.ok(Math.abs(totals.range.lowWh - (ref.energy.wh + est.energy.range.lowWh)) < 1e-12);
  assert.ok(Math.abs(totals.range.highWh - (ref.energy.wh + est.energy.range.highWh)) < 1e-12);
  assert.ok(Math.abs(totals.range.highMl - (ref.water.ml + est.water.range.highMl)) < 1e-9);
  assert.ok(Math.abs(totals.range.lowG - (ref.carbon.gCO2e + est.carbon.range.lowG)) < 1e-9);

  // Stored history records carry lowWh/highWh and sum the same way.
  const record = (i) => ({
    energyWh: i.energy.wh, waterMl: i.water.ml, carbonG: i.carbon.gCO2e,
    ...(i.energy.range ? { lowWh: i.energy.range.lowWh, highWh: i.energy.range.highWh } : {})
  });
  const fromHistory = engine.aggregate([record(ref), record(est)]);
  for (const key of Object.keys(totals.range)) {
    assert.ok(Math.abs(fromHistory.range[key] - totals.range[key]) < 1e-9, key);
  }

  const withFloor = engine.aggregate([ref, est, at('always', 150, 400, { multiAgent: true })]);
  assert.strictEqual(withFloor.range.highWh, null);
  assert.strictEqual(withFloor.range.highMl, null);
  assert.strictEqual(withFloor.range.highG, null);
  const summary = conv.forTotals(withFloor, 'this week');
  assert.match(summary.energy.primary, /^at least /);
  assert.match(summary.sentence, /3 queries this week used the energy of at least /);

  const ranged = conv.forTotals(totals, 'today');
  assert.strictEqual(ranged.energy.secondary, conv.energyRange(totals.range.lowWh, totals.range.highWh).secondary);
});

test('day totals add up to what their rows add up to', () => {
  const ref = at('gpt-4o');
  const est = at('adaptive');
  const plain = at('plain', 100, 300);
  const floor = at('always', 150, 400, { multiAgent: true });
  const close = (a, b, key) => {
    if (a === null || b === null) return assert.strictEqual(a, b, key);
    assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${key}: ${a} vs ${b}`);
  };
  const same = (got, want) => {
    for (const k of ['queries', 'energyWh', 'waterMl', 'carbonG']) close(got[k], want[k], k);
    assert.strictEqual(!!got.range, !!want.range);
    if (want.range) for (const k of Object.keys(want.range)) close(got.range[k], want.range[k], k);
  };
  for (const [monday, tuesday] of [[[ref, ref], [ref]], [[ref, est], [plain]], [[est], [floor, ref]], [[floor], []]]) {
    const days = [engine.aggregate(monday), engine.aggregate(tuesday)];
    same(engine.aggregate(days), engine.aggregate([...monday, ...tuesday]));
    // A day's total and one more row: how the extension adds a send.
    same(engine.aggregate([days[0], ...tuesday]), engine.aggregate([...monday, ...tuesday]));
  }
  // It needs no catalog.
  assert.deepStrictEqual(aggregateImpacts([ref, est]), engine.aggregate([ref, est]));
  assert.deepStrictEqual(aggregateImpacts([]), { queries: 0, energyWh: 0, waterMl: 0, carbonG: 0 });
});

test('a set of impacts reads in one everyday thing per metric, so the rows compare', () => {
  // Numbers out and plurals folded: what is left is the thing and its
  // scale. "minutes of an LED bulb" and "hours of an LED bulb" are two
  // units, so a column that mixed them would fail here: there, a bigger
  // number could mean a smaller footprint.
  const unitOf = (text) => text
    .replace(/^(about|at least) /, '')
    .replace(/ about (?=\d)/, ' ')
    .replace(/\d[\d.,]*(–\d[\d.,]*)?/g, '#')
    .replace(/(glass|flush)es\b/g, '$1')
    .replace(/(\w)s\b/g, '$1');
  // Every count a row shows reads at a glance: under 1,000.
  const counts = (text) => (text.match(/\d[\d.,]*/g) || []).map((x) => Number(x.replace(/,/g, '')));
  const sets = [
    // Estimates that think, a plain estimate, a floor and two benchmarked models.
    [at('small', 100, 300), at('adaptive', 100, 300), at('always', 100, 300), at('gpt-4o', 100, 300), at('plain', 100, 300)],
    [at('always', 150, 400, { multiAgent: true }), at('small', 150, 400), at('gpt-4o-mini', 150, 400)],
    [at('gpt-4o', 1000, 1000), at('gpt-4o-mini', 1000, 1000)]
  ];
  for (const impacts of sets) {
    const rows = conv.forImpacts(impacts);
    assert.strictEqual(rows.length, impacts.length);
    for (const key of ['energy', 'water', 'carbon']) {
      const units = new Set(rows.map((r) => unitOf(r[key].primary)));
      assert.strictEqual(units.size, 1, `${key}: ${rows.map((r) => r[key].primary).join(' / ')}`);
      for (const r of rows) {
        if (r[key].primary !== r[key].secondary) assert.ok(counts(r[key].primary).every((n) => n < 1000), r[key].primary);
      }
      // Every row keeps the technical figure forImpact gives it.
      impacts.forEach((impact, i) => {
        assert.strictEqual(rows[i][key].secondary, conv.forImpact(impact)[key].secondary, `${key} ${i}`);
      });
    }
    // Each row says what kind of figure it is, as forImpact does.
    impacts.forEach((impact, i) => {
      const d = describeImpact(impact);
      const primary = rows[i].energy.primary;
      if (d.floor) assert.match(primary, /^at least /);
      else if (d.estimated && !d.rangeOnly) assert.match(primary, /^about /);
      else if (d.rangeOnly) assert.match(primary, /\d–\d/);
    });
  }
  // The rows' numbers are the impacts' own, in the shared thing: the tops,
  // in seconds of it, stand in the same ratio as the impacts' tops.
  const pair = [at('always', 100, 300), at('open-thinks', 100, 300)];
  const SECONDS = { second: 1, minute: 60, hour: 3600, day: 86400 };
  const tops = conv.forImpacts(pair).map((r) => {
    const m = /–([\d.,]+) (second|minute|hour|day)s? /.exec(r.energy.primary);
    return Number(m[1].replace(/,/g, '')) * SECONDS[m[2]];
  });
  const ratio = (tops[0] / tops[1]) / (pair[0].energy.range.highWh / pair[1].energy.range.highWh);
  assert.ok(Math.abs(ratio - 1) < 0.05, `ratio ${ratio}`);
  // Too wide for any unit to count both ends: every row falls back to its
  // technical figure rather than mixing units.
  const huge = at('open-thinks', 100, 300, { reasoningEffort: 'max' });
  const tiny = at('llama-3.2-1b', 10, 5);
  const wide = conv.forImpacts([huge, tiny]);
  const fellBack = ['energy', 'water', 'carbon'].filter((k) => wide.every((r) => r[k].primary === r[k].secondary));
  for (const k of ['energy', 'water', 'carbon']) {
    if (!fellBack.includes(k)) assert.strictEqual(new Set(wide.map((r) => unitOf(r[k].primary))).size, 1, k);
  }
  assert.ok(fellBack.length > 0, 'a span this wide leaves at least one metric technical');
  // A heavy row beside a light one takes the whole column up its ladder
  // rather than count thousands, or reads technical: seconds to minutes or
  // hours of an LED bulb, drops to teaspoons or glasses of water, and the
  // light row in that unit too.
  const heavy = conv.forImpacts([at('small', 100, 300), at('always', 2000, 1500, { reasoningEffort: 'max' })]);
  assert.match(heavy[1].energy.primary, /(minutes|hours) of an LED bulb$|Wh$/, heavy[1].energy.primary);
  for (const k of ['energy', 'water', 'carbon']) {
    assert.strictEqual(heavy[0][k].everyday, heavy[1][k].everyday, k);
    if (!heavy[0][k].everyday) continue;
    assert.strictEqual(unitOf(heavy[0][k].primary), unitOf(heavy[1][k].primary), `${k}: ${heavy[0][k].primary} | ${heavy[1][k].primary}`);
    for (const r of heavy) assert.ok(counts(r[k].primary).every((n) => n < 1000 && n >= 0.1), r[k].primary);
  }
  // Across the catalog, every pair of models at a short and a long query
  // gives one unit per column, every count under 1,000 and every low end
  // at least 0.1: in each column, the bigger number is the bigger footprint.
  const catalogIds = engine.listModels().map((m) => m.id);
  let technicalColumns = 0;
  for (const [tIn, tOut] of [[100, 300], [2000, 1500]]) {
    for (let a = 0; a < catalogIds.length; a++) {
      for (let b = a + 1; b < catalogIds.length; b++) {
        const pairRows = conv.forImpacts([at(catalogIds[a], tIn, tOut), at(catalogIds[b], tIn, tOut)]);
        for (const k of ['energy', 'water', 'carbon']) {
          const cells = pairRows.map((r) => r[k].primary);
          const label = `${catalogIds[a]} | ${catalogIds[b]} ${k}: ${cells.join(' | ')}`;
          // A column is everyday or technical (Wh, mL, g) as a whole, and a
          // technical one keeps one prefix (never Wh above kWh).
          assert.strictEqual(pairRows[0][k].everyday, pairRows[1][k].everyday, label);
          if (!pairRows[0][k].everyday) {
            const prefixes = new Set(pairRows.flatMap((r) => [r[k].primary, r[k].secondary]).flatMap((t) => t.match(/\b(k?Wh|mL|L|k?g CO₂e)\b/g) || []));
            assert.strictEqual(prefixes.size, 1, label);
            technicalColumns += 1;
            continue;
          }
          assert.strictEqual(new Set(cells.map(unitOf)).size, 1, label);
          for (const c of cells) assert.ok(counts(c).every((n) => n < 1000 && n >= 0.1), c);
        }
      }
    }
  }
  assert.ok(technicalColumns > 0, 'some pairs read technical');
  // Drops and emails count whole at both ends.
  for (const r of conv.forImpacts([at('small', 100, 300), at('adaptive', 100, 300)])) {
    if (/drops? of water$/.test(r.water.primary)) assert.doesNotMatch(r.water.primary, /\d\.\d/, r.water.primary);
  }
  // The thing can come from other impacts (the coach keeps the one it
  // showed while only the effort changes); a row under one of it reads
  // technical instead.
  const plainOne = at('plain', 100, 300);
  const thinksHard = at('always', 100, 300, { reasoningEffort: 'high' });
  const kept = conv.forImpacts([thinksHard], { unitFrom: [plainOne] })[0];
  const alone = conv.forImpacts([plainOne])[0];
  // The thing stays; its scale may step up as a column's would (minutes
  // of an LED bulb to hours of an LED bulb).
  const thingOf = (text) => unitOf(text)
    .replace(/# (second|minute|hour|day) of /, '# [time] of ')
    .replace(/# (meter|km)$/, '# [distance]')
    .replace(/# (drop|teaspoon|glass) of (drinking )?water$/, '# [water]');
  for (const k of ['energy', 'water', 'carbon']) {
    if (kept[k].everyday) assert.strictEqual(thingOf(kept[k].primary), thingOf(alone[k].primary), `${k}: ${kept[k].primary} vs ${alone[k].primary}`);
    else assert.strictEqual(kept[k].primary, kept[k].secondary, k);
  }
  assert.ok(['energy', 'water', 'carbon'].some((k) => kept[k].everyday), 'at least one metric keeps its thing');
  const under = conv.forImpacts([at('llama-3.2-1b', 10, 5)], { unitFrom: [thinksHard] })[0];
  for (const k of ['energy', 'water', 'carbon']) {
    if (!under[k].everyday) assert.ok(!/LED|drops|breathing/.test(under[k].primary) || under[k].primary === under[k].secondary, under[k].primary);
  }
  // Empty and missing entries.
  assert.deepStrictEqual(conv.forImpacts([]), []);
  assert.deepStrictEqual(conv.forImpacts([null, at('gpt-4o')])[0], null);
});

test('an amount beside a set reads in the same everyday thing as its rows', () => {
  const set = engine.compareModels({ modelIds: ['small', 'always'], inputTokens: 100, outputTokens: 300 }).results;
  const rows = conv.forImpacts(set);
  // The thing the rows count, without the numbers: "seconds of an LED bulb" -> "an LED bulb".
  const thingOf = (text) => text.replace(/^(about|at least) /, '').replace(/^.*?\d[\d.,–]* (seconds?|minutes?|hours?|days?) of /, '');
  const thing = thingOf(rows[0].energy.primary);
  const small = describeImpact(set[0]).lowWh;
  // An amount a row could show reads exactly as the rows would.
  const same = conv.inSharedUnit(set, 'energy', small);
  assert.strictEqual(same.sameUnit, true);
  assert.strictEqual(same.secondary, formatWh(small));
  assert.strictEqual(thingOf(same.primary), thing);
  // A hundred times the largest figure steps up to a larger unit of the same
  // thing rather than a count no one can read.
  const big = describeImpact(set[1]).highWh * 100;
  const stepped = conv.inSharedUnit(set, 'energy', big);
  assert.strictEqual(stepped.sameUnit, true, stepped.primary);
  assert.strictEqual(thingOf(stepped.primary), thing, stepped.primary);
  assert.ok(Number(/([\d.]+) /.exec(stepped.primary)[1]) < 1000, stepped.primary);
  assert.notStrictEqual(stepped.primary.replace(/[\d.,]+/g, '#'), same.primary.replace(/[\d.,]+/g, '#'), 'a larger unit');
  assert.strictEqual(stepped.secondary, formatWh(big));
  // Exact steps: 36,000 seconds of a 10 W LED bulb (100 Wh) is 10 hours;
  // 4.32 MWh-worth of seconds is 18 days.
  const led = [at('small', 100, 300), at('always', 100, 300)];
  // The rows count an LED bulb's time; one row past 1,000 seconds takes
  // the whole column to minutes, the lighter row's fraction of one included.
  assert.match(conv.forImpacts(led)[0].energy.primary, /^about 0\.\d+ minutes of an LED bulb$/);
  assert.match(conv.forImpacts(led)[1].energy.primary, /^[\d.]+–[\d.]+ minutes of an LED bulb$/);
  assert.strictEqual(conv.inSharedUnit(led, 'energy', 100).primary, '10 hours of an LED bulb');
  assert.strictEqual(conv.inSharedUnit(led, 'energy', 4320).primary, '18 days of an LED bulb');
  assert.strictEqual(conv.inSharedUnit(led, 'energy', 0.2).primary, '1.2 minutes of an LED bulb');
  // A column that reads technical gives the amount its own everyday unit,
  // and says it isn't the column's.
  const apart = [at('open-thinks', 100, 300, { reasoningEffort: 'max' }), at('llama-3.2-1b', 10, 5)];
  const apartRows = conv.forImpacts(apart);
  assert.strictEqual(apartRows[0].energy.everyday, false, apartRows[0].energy.primary);
  const beside = conv.inSharedUnit(apart, 'energy', 50);
  assert.strictEqual(beside.sameUnit, false);
  assert.strictEqual(beside.primary, conv.energy(50).primary);
  // No shared unit, or an amount below one of the thing: its own unit.
  const alone = conv.inSharedUnit([], 'energy', 42);
  assert.deepStrictEqual(alone, { ...conv.energy(42), sameUnit: false });
  const tiny = conv.inSharedUnit(set, 'energy', 1e-6);
  assert.strictEqual(tiny.sameUnit, false);
  assert.throws(() => conv.inSharedUnit(set, 'noise', 1), /unknown metric/);
});

test('each Compare row against the greenest: a multiplier only where the ranges part', () => {
  const name = (id) => engine.getModel(id).name;
  // Two measured figures: an exact ratio, no "≈".
  const measured = engine.compareModels({ modelIds: ['gpt-4o', 'gpt-4o-mini'], inputTokens: 150, outputTokens: 400 }).results;
  const m = versusGreenest(measured);
  assert.strictEqual(m[0].kind, 'greenest');
  assert.strictEqual(m[0].text, 'Greenest');
  assert.strictEqual(m[1].kind, 'times');
  assert.ok(Math.abs(m[1].ratio - measured[1].energy.wh / measured[0].energy.wh) < 1e-9);
  assert.strictEqual(m[1].text, `${m[1].ratioText} ${name('gpt-4o-mini')}`);
  // Estimates whose ranges part: the likeliest figures' ratio, with "≈".
  const parted = engine.compareModels({ modelIds: ['small', 'open-thinks'], inputTokens: 100, outputTokens: 300 }).results;
  assert.strictEqual(savingClaim(parted[0], parted[1]).claim, 'percent');
  const p = versusGreenest(parted);
  assert.strictEqual(p[0].text, 'Greenest');
  assert.strictEqual(p[1].kind, 'times');
  const d0 = describeImpact(parted[0]);
  const d1 = describeImpact(parted[1]);
  assert.ok(Math.abs(p[1].ratio - d1.likelyWh / d0.likelyWh) < 1e-9);
  assert.match(p[1].text, new RegExp(`^≈ \\d[\\d.]*× ${parted[0].model.name}$`));
  // Overlapping ranges: no number, and the greenest is only likely.
  const overlapping = engine.compareModels({ modelIds: ['adaptive', 'plain'], inputTokens: 100, outputTokens: 300 }).results;
  assert.strictEqual(overlapping[0].model.id, 'plain');
  assert.strictEqual(savingClaim(overlapping[0], overlapping[1]).claim, 'probably');
  const o = versusGreenest(overlapping);
  assert.strictEqual(o[0].text, 'Likely greenest');
  assert.strictEqual(o[1].kind, 'overlap');
  assert.strictEqual(o[1].ratio, null);
  assert.doesNotMatch(o[1].text, /\d×/);
  // A floor clear of the greenest's top: "at least", from its least.
  const floors = [at('small', 150, 400), at('always', 150, 400, { multiAgent: true })];
  assert.strictEqual(describeImpact(floors[1]).floor, true);
  assert.strictEqual(savingClaim(floors[0], floors[1]).claim, 'percent');
  const f = versusGreenest(floors);
  assert.strictEqual(f[1].kind, 'atLeast');
  assert.ok(Math.abs(f[1].ratio - describeImpact(floors[1]).lowWh / describeImpact(floors[0]).highWh) < 1e-9);
  assert.match(f[1].text, /^at least \d[\d.]*× small$/);
  assert.deepStrictEqual(versusGreenest([]), []);
  // The same estimate twice (a model and its successor with one range):
  // no row is the greenest, and the other says there is no difference.
  const twins = [at('always', 100, 300), at('always', 100, 300)];
  const t = versusGreenest(twins);
  assert.deepStrictEqual(t[0], { kind: 'tie', ratio: null, ratioText: null, text: '' });
  assert.strictEqual(t[1].text, 'No clear difference from always');
  // One row on its own is still the greenest.
  assert.strictEqual(versusGreenest([twins[0]])[0].kind, 'greenest');
});

test('technical figures shown together keep one prefix', () => {
  const { columnFigureFormat, wideFigure } = require('../src/index');
  // A column from 37.5 Wh to 2.44 kWh reads all in Wh, past 999 in three
  // significant figures; one where every figure reaches a kWh reads in kWh.
  const wh = columnFigureFormat('energy', [37.5, 563, 65.3, 2437]);
  assert.deepStrictEqual([37.5, 563, 65.3, 2437].map(wh), ['37.5 Wh', '563 Wh', '65.3 Wh', '2,440 Wh']);
  const kwh = columnFigureFormat('energy', [1200, 2437]);
  assert.deepStrictEqual([1200, 2437].map(kwh), ['1.20 kWh', '2.44 kWh']);
  assert.strictEqual(columnFigureFormat('water', [86.6, 17000])(17000), '17,000 mL');
  assert.strictEqual(columnFigureFormat('carbon', [16.6, 1620])(1620), '1,620 g CO₂e');
  assert.strictEqual(columnFigureFormat('water', [1300, 17000])(1300), '1.30 L');
  assert.strictEqual(wideFigure(0.0523), '0.052');
  assert.strictEqual(wideFigure(12345), '12,300');
  assert.throws(() => columnFigureFormat('noise', [1]));
  // forImpacts: a technical column, rows and their secondary text alike.
  const wide = conv.forImpacts([at('open-thinks', 2000, 1500, { reasoningEffort: 'max' }), at('llama-3.2-1b', 10, 5)]);
  assert.ok(['energy', 'water', 'carbon'].some((k) => !wide[0][k].everyday), 'a technical column to check');
  for (const k of ['energy', 'water', 'carbon']) {
    if (wide.every((r) => r[k].everyday)) continue;
    const prefixes = new Set(wide.flatMap((r) => [r[k].primary, r[k].secondary]).flatMap((t) => t.match(/\b(k?Wh|mL|L|k?g CO₂e)\b/g) || []));
    assert.strictEqual(prefixes.size, 1, `${k}: ${wide.map((r) => r[k].primary).join(' | ')}`);
  }
});
