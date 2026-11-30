#!/usr/bin/env node
// Catalog gates (PLAN.md Steps 1 and 9). Every way models.json can break the
// rules, as readable messages:
//
//   1. schema v3: status, thinking mode, release date, source format
//   2. a current model was released on or after 2026-01-01
//   3. every source has a status and names the facts it supports
//   4. no current model's estimate rests only on search-only facts
//   5. no current model cites an arXiv id from the RESEARCH-2026 §3.1
//      deny-list
//   6. every superseded_by chain ends at a current model, or at an explicit
//      null for a history-only entry
//   7. every grid entry cites a source, or is a proxy that says why
//   8. the one default model (core's DEFAULT_MODEL_ID) is a current entry
//
// catalog.test.js runs these rules against models.json and against
// synthetic catalogs that break each one, so a rule with nothing to check
// today still provably bites. Hard-coded model ids in the apps are checked
// by check-apps.js.
//
// Run:  node scripts/check-catalog.js      (also part of `npm test`)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MODEL_STATUSES, THINKING_MODES, DEFAULT_MODEL_ID } = require('../packages/core/src/calculator');

const root = path.join(__dirname, '..');

const CURRENT_FROM = '2026-01-01';
const SOURCE_STATUSES = ['fetched', 'search-only'];
const ISO_DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

// What a source can vouch for. A source's `fact` lists these, comma
// separated: "params, precision, released".
const FACTS = ['name', 'released', 'params', 'precision', 'thinking', 'effort', 'tier', 'open_weight', 'status', 'pricing'];

// The facts each estimator's numbers rest on. A current entry needs a
// fetched source for every one, or it waits (PLAN.md Step 9): active
// parameters, thinking mode and tier. Weight precision also moves the
// active-parameter estimate (its GPU count), so a stated precision needs a
// fetched source too. A lab that publishes none is estimated at 16 bits,
// the larger figure, so the error runs high (METHODOLOGY §2.5.1) — but only
// within the range EcoLogits' constants were fitted on. Past it, assuming 16
// bits for a trillion-parameter model is no longer an estimate, so an
// unpublished precision means the entry waits.
const FITTED_MAX_TOTAL_B = 200;

const ESTIMATE_FACTS = {
  'active-params': ['params', 'thinking'],
  tier: ['tier', 'thinking']
};

function estimateFacts(m) {
  const facts = ESTIMATE_FACTS[m.estimate.method].slice();
  if (m.estimate.method === 'active-params' && m.params &&
      (m.params.precision !== undefined || m.params.total_b > FITTED_MAX_TOTAL_B)) facts.push('precision');
  return facts;
}

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

function factsOf(source) {
  return String(source.fact || '').split(',').map((f) => f.trim()).filter(Boolean);
}

/**
 * The arXiv ids in RESEARCH-2026 §3.1, read from the document itself so the
 * list has one home. Throws if the section or its id block is missing,
 * rather than silently checking against nothing.
 */
function readDenyList(markdown) {
  const start = markdown.indexOf('### 3.1 Do NOT add these citations');
  if (start < 0) throw new Error('RESEARCH-2026.md: section 3.1 "Do NOT add these citations" not found');
  const block = /```\n([\s\S]*?)```/.exec(markdown.slice(start));
  const ids = block ? block[1].match(/\b\d{4}\.\d{4,5}\b/g) : null;
  if (!ids || !ids.length) throw new Error('RESEARCH-2026.md §3.1: no arXiv ids found in its code block');
  return ids;
}

function loadDenyList() {
  return readDenyList(fs.readFileSync(path.join(root, 'docs', 'RESEARCH-2026.md'), 'utf8'));
}

/** Every way a catalog breaks the rules, as readable strings. */
function catalogProblems(data, { denyList = [], defaultModelId = null } = {}) {
  const problems = [];
  const byId = new Map(data.models.map((m) => [m.model_id, m]));
  const anyCurrent = data.models.some((m) => m.status === 'current');
  // Every surface starts from the default model, so a refresh that retires
  // it must name a new one in core (PLAN.md Step 7).
  if (defaultModelId && anyCurrent && !(byId.has(defaultModelId) && byId.get(defaultModelId).status === 'current')) {
    problems.push(`${defaultModelId}: the default model (DEFAULT_MODEL_ID in calculator.js) must be a current entry`);
  }

  for (const m of data.models) {
    const id = m.model_id;
    if (!MODEL_STATUSES.includes(m.status)) problems.push(`${id}: status must be one of ${MODEL_STATUSES}`);
    if (!THINKING_MODES.includes(m.thinking)) problems.push(`${id}: thinking must be one of ${THINKING_MODES}`);
    if ('is_reasoning' in m || 'retired' in m) problems.push(`${id}: is_reasoning/retired are replaced by thinking/status`);
    if (m.released !== undefined && !ISO_DATE.test(m.released)) problems.push(`${id}: released must be an ISO date`);
    for (const s of m.sources || []) {
      if (!s.url || !SOURCE_STATUSES.includes(s.status) || !ISO_DATE.test(s.checked_on || '')) {
        problems.push(`${id}: every source needs a url, a status (${SOURCE_STATUSES}) and checked_on`);
      }
      const facts = factsOf(s);
      if (!facts.length) problems.push(`${id}: source ${s.url} must name the facts it supports (fact: one or more of ${FACTS})`);
      for (const f of facts) {
        if (!FACTS.includes(f)) problems.push(`${id}: source ${s.url} names unknown fact "${f}" (known: ${FACTS})`);
      }
    }
    if (m.open_weight && !(m.params && m.params.active_b > 0 && m.params.total_b >= m.params.active_b)) {
      problems.push(`${id}: an open-weight entry needs params.total_b >= params.active_b > 0`);
    }

    // superseded_by: an explicit null, or an id whose chain ends at a
    // current model or at an explicit null. Once current models exist,
    // every reference entry must say which.
    if (hasOwn(m, 'superseded_by')) {
      if (m.status === 'current' && m.superseded_by !== null) {
        problems.push(`${id}: a current model is not superseded; make it reference first`);
      } else if (m.superseded_by !== null) {
        const seen = new Set([id]);
        let next = m.superseded_by;
        while (next !== null) {
          if (typeof next !== 'string' || !byId.has(next)) {
            problems.push(`${id}: superseded_by chain reaches "${next}", which is not in the catalog`);
            break;
          }
          if (seen.has(next)) {
            problems.push(`${id}: superseded_by chain loops back to "${next}"`);
            break;
          }
          seen.add(next);
          const n = byId.get(next);
          if (n.status === 'current') break;
          if (!hasOwn(n, 'superseded_by')) {
            problems.push(`${id}: superseded_by chain stops at reference "${next}", which has no superseded_by of its own`);
            break;
          }
          next = n.superseded_by;
        }
      }
    } else if (m.status === 'reference' && anyCurrent) {
      problems.push(`${id}: a reference entry needs superseded_by: a successor's id, or null when it is history-only`);
    }

    if (m.status !== 'current') continue;
    if (!m.released || m.released < CURRENT_FROM) problems.push(`${id}: a current model must be released on or after ${CURRENT_FROM}`);
    if (!(m.sources || []).length) problems.push(`${id}: a current model needs sources`);
    // Benchmark points on a current entry must say which benchmark measured
    // them; otherwise they are invented numbers in fields that mean "measured".
    if (m.performance) {
      const src = m.performance_source;
      if (!src || !src.url || src.status !== 'fetched') {
        problems.push(`${id}: a current model's performance points must cite a fetched benchmark (performance_source)`);
      }
    } else if (!m.estimate) {
      problems.push(`${id}: a current model needs performance points or an estimate block`);
    }
    // An estimate rests on a few facts; each needs a page someone opened.
    if (m.estimate && hasOwn(ESTIMATE_FACTS, m.estimate.method)) {
      const fetched = new Set((m.sources || []).filter((s) => s.status === 'fetched').flatMap(factsOf));
      const missing = estimateFacts(m).filter((f) => !fetched.has(f));
      if (missing.length) {
        problems.push(`${id}: its ${m.estimate.method} estimate rests on facts no fetched source supports (${missing.join(', ')}). Fetch the primary page, or the entry waits`);
      }
    }
    // Never ship a citation nobody resolved to a document.
    const text = JSON.stringify(m);
    for (const arxiv of denyList) {
      if (text.includes(arxiv)) {
        problems.push(`${id}: cites arXiv ${arxiv}, on the RESEARCH-2026 §3.1 deny-list (never resolved to a document)`);
      }
    }
  }
  return problems;
}

// A quoted string that looks like a model id: a model family's name, a
// hyphen, then the rest ("gpt-6-sol", "muse-spark-open"), or OpenAI's
// o-series ("o3", "o4-mini"). Hostnames ("claude.ai") and DOM ids don't
// match. Add a family here when a new one joins the catalog.
const MODEL_FAMILIES = [
  'gpt', 'claude', 'gemini', 'gemma', 'llama', 'mistral', 'magistral', 'codestral', 'deepseek',
  'grok', 'muse', 'qwen', 'kimi', 'glm', 'phi', 'sonar', 'command', 'nova'
];
const MODEL_ID_LITERAL = new RegExp(
  `(['"\`])((?:${MODEL_FAMILIES.join('|')})-[a-z0-9][a-z0-9.-]*|o[0-9](?:-[a-z]+)?)\\1`, 'g');

/** Every model-id-looking string literal in a source file, with its line. */
function modelIdsIn(text) {
  const found = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(MODEL_ID_LITERAL)) found.push({ id: m[2], line: i + 1 });
  });
  return found;
}

/**
 * Every grid entry cites the source of its figures, or borrows another
 * host's and says why (PLAN.md Step 4). The engine checks that a proxy
 * resolves; this checks that it is visible.
 */
function gridProblems(grids) {
  const problems = [];
  const providers = (grids && grids.providers) || {};
  for (const [key, p] of Object.entries(providers)) {
    if (p.proxy_of !== undefined) {
      if (!p.notes) problems.push(`grids.json ${key}: a proxy must say why in its notes`);
      if (typeof p.proxy_of !== 'string' || !hasOwn(providers, p.proxy_of)) {
        problems.push(`grids.json ${key}: proxy_of "${p.proxy_of}" is not in grids.json`);
      } else if (providers[p.proxy_of].proxy_of !== undefined) {
        problems.push(`grids.json ${key}: proxy_of "${p.proxy_of}" points at another proxy`);
      }
      for (const f of ['pue', 'wue_onsite_l_per_kwh', 'wue_offsite_l_per_kwh', 'cif_kgco2e_per_kwh']) {
        if (p[f] !== undefined) problems.push(`grids.json ${key}: a proxy carries no ${f} of its own`);
      }
    } else {
      if (!p.source) problems.push(`grids.json ${key}: needs a source, or proxy_of naming the host it borrows from`);
      if (!(Number.isFinite(p.pue) && p.pue >= 1)) problems.push(`grids.json ${key}: pue must be >= 1`);
      for (const f of ['wue_onsite_l_per_kwh', 'wue_offsite_l_per_kwh', 'cif_kgco2e_per_kwh']) {
        if (!(Number.isFinite(p[f]) && p[f] >= 0)) problems.push(`grids.json ${key}: ${f} must be >= 0`);
      }
    }
  }
  return problems;
}

/** Schema validation for models.json, grids.json and equivalents.json (PLAN.md Step 17). */
function schemaProblems({ models, grids, equivalents }) {
  const problems = [];
  if (!models || !Array.isArray(models.models) || !models.models.length) {
    problems.push('models.json: models must be a non-empty array');
  } else {
    const seen = new Set();
    for (const m of models.models) {
      const id = m && m.model_id;
      if (typeof id !== 'string' || !id) {
        problems.push('models.json: every entry needs a string model_id');
        continue;
      }
      if (seen.has(id)) problems.push(`${id}: duplicate model_id`);
      seen.add(id);
      for (const f of ['name', 'provider', 'host']) {
        if (typeof m[f] !== 'string' || !m[f].trim()) problems.push(`${id}: missing ${f}`);
      }
      if (m.performance) {
        for (const bucket of ['short', 'medium', 'long']) {
          const b = m.performance[bucket];
          if (!b || !(b.input_tokens > 0) || !(b.output_tokens > 0) || !(b.energy_wh_mean > 0)) {
            problems.push(`${id}: performance.${bucket} needs positive input_tokens, output_tokens, energy_wh_mean`);
          } else if (b.energy_wh_std !== undefined && !(Number.isFinite(b.energy_wh_std) && b.energy_wh_std >= 0)) {
            problems.push(`${id}: performance.${bucket}.energy_wh_std must be >= 0`);
          }
        }
      }
    }
  }

  if (!grids || !grids.lifecycle || !(Number.isFinite(grids.lifecycle.embodied_factor) && grids.lifecycle.embodied_factor >= 1)) {
    problems.push('grids.json: lifecycle.embodied_factor must be a number >= 1');
  }
  if (!grids || !grids.regions || !Object.keys(grids.regions).length) {
    problems.push('grids.json: regions must be non-empty');
  } else {
    for (const [key, r] of Object.entries(grids.regions)) {
      if (!r || typeof r.name !== 'string' || !r.name.trim() || !(Number.isFinite(r.cif_kgco2e_per_kwh) && r.cif_kgco2e_per_kwh >= 0)) {
        problems.push(`grids.json region ${key}: needs a name and cif_kgco2e_per_kwh >= 0`);
      }
    }
  }

  if (!equivalents || !equivalents.factors || !Object.keys(equivalents.factors).length) {
    problems.push('equivalents.json: factors must be non-empty');
  } else {
    for (const [key, v] of Object.entries(equivalents.factors)) {
      if (!(Number.isFinite(v) && v > 0)) problems.push(`equivalents.json ${key}: factor must be a positive number`);
    }
  }
  return problems;
}

const FULL_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Freshness gates: models.json <= 90 days, grids.json <= 365 days (PLAN.md Step 17). */
function freshnessProblems({ models, grids, now = Date.now(), maxCatalogDays = 90, maxGridDays = 365 }) {
  const problems = [];
  const checkDate = (label, raw, limitDays) => {
    if (typeof raw !== 'string' || !FULL_ISO_DATE.test(raw)) {
      problems.push(`${label}: _metadata.last_updated must be YYYY-MM-DD (got ${JSON.stringify(raw)})`);
      return;
    }
    const ts = Date.parse(`${raw}T00:00:00Z`);
    if (!Number.isFinite(ts)) {
      problems.push(`${label}: _metadata.last_updated "${raw}" is not a valid date`);
      return;
    }
    const days = Math.floor((now - ts) / 86400000);
    if (days < -1) problems.push(`${label}: _metadata.last_updated "${raw}" is in the future`);
    else if (days > limitDays) {
      problems.push(`${label}: _metadata.last_updated "${raw}" is ${days} days old (limit: ${limitDays} days)`);
    }
  };
  checkDate('models.json', models && models._metadata && models._metadata.last_updated, maxCatalogDays);
  checkDate('grids.json', grids && grids._metadata && grids._metadata.last_updated, maxGridDays);
  return problems;
}

/** Single version source across packages, data metadata, manifests and README (PLAN.md Step 17). */
function versionProblems(sources) {
  const problems = [];
  const canonical = sources && sources['package.json'];
  if (typeof canonical !== 'string' || !/^\d+\.\d+\.\d+$/.test(canonical)) {
    problems.push(`package.json: version must be semver X.Y.Z (got ${JSON.stringify(canonical)})`);
    return problems;
  }
  for (const [where, value] of Object.entries(sources)) {
    if (where === 'package.json') continue;
    if (value !== canonical) {
      problems.push(`version mismatch: ${where} has ${JSON.stringify(value)}, expected ${canonical} (from package.json)`);
    }
  }
  return problems;
}

module.exports = {
  CURRENT_FROM, SOURCE_STATUSES, FACTS, ESTIMATE_FACTS, FITTED_MAX_TOTAL_B, MODEL_FAMILIES,
  catalogProblems, gridProblems, schemaProblems, freshnessProblems, versionProblems,
  readDenyList, loadDenyList, factsOf, modelIdsIn
};

if (require.main === module) {
  const data = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'models.json'), 'utf8'));
  const grids = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'grids.json'), 'utf8'));
  const equivalents = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'equivalents.json'), 'utf8'));
  const problems = [
    ...schemaProblems({ models: data, grids, equivalents }),
    ...freshnessProblems({ models: data, grids }),
    ...catalogProblems(data, { denyList: loadDenyList(), defaultModelId: DEFAULT_MODEL_ID }),
    ...gridProblems(grids)
  ];
  if (problems.length) {
    console.error(`check-catalog: ${problems.length} problem(s) in catalog/data\n`);
    for (const p of problems) console.error(`  ✗ ${p}`);
    process.exit(1);
  }
  const current = data.models.filter((m) => m.status === 'current').length;
  console.log(`check-catalog: ok (${data.models.length} entries, ${current} current)`);
}
