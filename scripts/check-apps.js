#!/usr/bin/env node
// Dependency-free static checks for the browser apps, which have no unit
// tests of their own (they are plain scripts wired to HTML). Catches the
// classes of bug that slip through a JS-only test suite:
//
//   1. syntax errors in any app/script file        (node --check)
//   2. malformed JSON data / manifests             (JSON.parse)
//   3. extension manifest pointing at missing files
//   4. HTML <script src>/<link href> pointing at missing files
//   5. JS looking up element ids that the paired HTML doesn't define
//      ($('foo') / getElementById('foo') -> id="foo")
//   6. two classic scripts sharing one global scope (a page's <script> tags,
//      or a worker and its importScripts) declaring the same top-level name
//   7. a model id written into an app or core that models.json doesn't have
//   8. an app defining a default model of its own instead of core's
//   9. an app script calling fetch(): the core bundle carries the data
//  10. an app defining grade colours or rounding figures of its own instead
//      of core's present.js, or CSS grade colours that differ from core's
//  11. version drift across packages, data and manifests; missing privacy files
//  12. a PWA cache name that no longer matches the files it serves
//  13. UI copy claiming "telemetry" or "peer-reviewed" data
//
// Run:  node scripts/check-apps.js      (also part of `npm test`)
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const problems = [];
let checks = 0;

function rel(p) {
  return path.relative(root, p);
}

function fail(msg) {
  problems.push(msg);
}

function walk(dir, predicate, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, predicate, out);
    else if (predicate(full)) out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Syntax: every .js under apps/, packages/, scripts/ must parse.
// ---------------------------------------------------------------------------
const jsFiles = ['apps', 'packages', 'scripts'].flatMap((d) =>
  walk(path.join(root, d), (f) => f.endsWith('.js'))
);
for (const file of jsFiles) {
  checks++;
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    fail(`syntax error in ${rel(file)}:\n${String(err.stderr || err.message).trim()}`);
  }
}

// ---------------------------------------------------------------------------
// 2. JSON: every .json under apps/ and packages/ must parse.
// ---------------------------------------------------------------------------
const jsonFiles = ['apps', 'packages'].flatMap((d) =>
  walk(path.join(root, d), (f) => f.endsWith('.json') || f.endsWith('.webmanifest'))
);
jsonFiles.push(path.join(root, 'package.json'));
const parsed = new Map();
for (const file of jsonFiles) {
  checks++;
  try {
    parsed.set(file, JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (err) {
    fail(`invalid JSON in ${rel(file)}: ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// 3. Extension manifest: every referenced file must exist.
// ---------------------------------------------------------------------------
const extDir = path.join(root, 'apps', 'extension');
const manifestPath = path.join(extDir, 'manifest.json');
const manifest = parsed.get(manifestPath);
if (manifest) {
  const refs = [];
  for (const cs of manifest.content_scripts || []) {
    refs.push(...(cs.js || []), ...(cs.css || []));
  }
  if (manifest.background && manifest.background.service_worker) {
    refs.push(manifest.background.service_worker);
  }
  if (manifest.action && manifest.action.default_popup) refs.push(manifest.action.default_popup);
  if (manifest.options_page) refs.push(manifest.options_page);
  for (const icons of [manifest.icons, manifest.action && manifest.action.default_icon]) {
    if (icons) refs.push(...Object.values(icons));
  }
  for (const ref of refs) {
    checks++;
    if (!fs.existsSync(path.join(extDir, ref))) {
      fail(`apps/extension/manifest.json references missing file: ${ref}`);
    }
  }
  if (manifest.manifest_version !== 3) fail('apps/extension/manifest.json is not MV3');
}

// ---------------------------------------------------------------------------
// 4 + 5. HTML pages: local script/style references resolve, and every
// element id the page's scripts look up exists in the page.
// ---------------------------------------------------------------------------
const htmlFiles = walk(path.join(root, 'apps'), (f) => f.endsWith('.html'));

function idsDefinedIn(html) {
  const ids = new Set();
  for (const m of html.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)) ids.add(m[1]);
  return ids;
}

function idsLookedUpIn(js) {
  const ids = new Set();
  // $('id') — every app aliases document.getElementById as $ — and direct calls.
  for (const m of js.matchAll(/\$\(\s*['"]([^'"]+)['"]\s*\)/g)) ids.add(m[1]);
  for (const m of js.matchAll(/getElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) ids.add(m[1]);
  return ids;
}

for (const htmlPath of htmlFiles) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const dir = path.dirname(htmlPath);
  const defined = idsDefinedIn(html);

  const localRefs = [];
  for (const m of html.matchAll(/<script[^>]+src\s*=\s*["']([^"']+)["']/g)) localRefs.push(m[1]);
  for (const m of html.matchAll(/<link[^>]+href\s*=\s*["']([^"']+)["']/g)) localRefs.push(m[1]);
  for (const m of html.matchAll(/<img[^>]+src\s*=\s*["']([^"']+)["']/g)) localRefs.push(m[1]);

  for (const ref of localRefs) {
    if (/^(https?:)?\/\//.test(ref) || ref.startsWith('data:') || ref.startsWith('#')) continue;
    checks++;
    const target = path.join(dir, ref.split('?')[0]);
    if (!fs.existsSync(target)) fail(`${rel(htmlPath)} references missing file: ${ref}`);
  }

  // Scripts that belong to this page: local, non-vendor <script src> files.
  const pageScripts = localRefs
    .filter((r) => r.endsWith('.js') && !r.includes('vendor/') && !/^(https?:)?\/\//.test(r))
    .map((r) => path.join(dir, r))
    .filter((p) => fs.existsSync(p));
  for (const script of pageScripts) {
    const js = fs.readFileSync(script, 'utf8');
    for (const id of idsLookedUpIn(js)) {
      checks++;
      if (!defined.has(id)) {
        fail(`${rel(script)} looks up #${id} but ${rel(htmlPath)} defines no element with that id`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Shared global scope. Classic scripts loaded on the same page, and a
// service worker plus everything it importScripts(), share ONE global
// lexical scope: a top-level const/let/class/function declared in two of
// them throws "Identifier has already been declared" and silently aborts the
// second script at load time. (The extension's badge worker shipped broken
// this way: `const { GRADE_BANDS } = …` collided with core's GRADE_BANDS.)
// ---------------------------------------------------------------------------
const IDENT = /^[A-Za-z_$][\w$]*$/;

function topLevelNames(js) {
  const names = new Set();
  const add = (n) => { if (IDENT.test(n)) names.add(n); };
  for (const line of js.split('\n')) {
    let m;
    if ((m = line.match(/^(?:const|let|var)\s+\{([^}]*)\}/))) {
      for (const part of m[1].split(',')) add(part.split(':').pop().split('=')[0].trim());
    } else if ((m = line.match(/^(?:const|let|var)\s+\[([^\]]*)\]/))) {
      for (const part of m[1].split(',')) add(part.split('=')[0].trim());
    } else if ((m = line.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/))) {
      add(m[1]);
    } else if ((m = line.match(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/))) {
      add(m[1]);
    } else if ((m = line.match(/^class\s+([A-Za-z_$][\w$]*)/))) {
      add(m[1]);
    }
  }
  return names;
}

function checkSharedScope(label, files) {
  const seen = new Map();
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    for (const name of topLevelNames(fs.readFileSync(file, 'utf8'))) {
      checks++;
      if (seen.has(name)) {
        fail(`${label}: top-level "${name}" is declared in both ${rel(seen.get(name))} and ${rel(file)} — they share one global scope, so the second script fails to load`);
      } else {
        seen.set(name, file);
      }
    }
  }
}

for (const htmlPath of htmlFiles) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const dir = path.dirname(htmlPath);
  const scripts = [];
  for (const m of html.matchAll(/<script(?![^>]*type\s*=\s*["']module["'])[^>]+src\s*=\s*["']([^"']+)["']/g)) {
    if (!/^(https?:)?\/\//.test(m[1])) scripts.push(path.join(dir, m[1].split('?')[0]));
  }
  checkSharedScope(rel(htmlPath), scripts);
}
if (manifest && manifest.background && manifest.background.service_worker && manifest.background.type !== 'module') {
  const worker = path.join(extDir, manifest.background.service_worker);
  const imports = [];
  if (fs.existsSync(worker)) {
    for (const m of fs.readFileSync(worker, 'utf8').matchAll(/importScripts\(([^)]*)\)/g)) {
      for (const arg of m[1].matchAll(/["']([^"']+)["']/g)) imports.push(path.join(extDir, arg[1]));
    }
  }
  checkSharedScope(rel(worker) + ' (service worker + importScripts)', [...imports, worker]);
}
for (const cs of (manifest && manifest.content_scripts) || []) {
  checkSharedScope('apps/extension/manifest.json content_scripts', (cs.js || []).map((f) => path.join(extDir, f)));
}

// ---------------------------------------------------------------------------
// 7. Hard-coded model ids (PLAN.md Step 9). Every model id written into an
// app or the core's own code must exist in models.json, so a catalog
// refresh can't leave a default, a detection map or a demo page pointing at
// nothing. Vendored copies are the core's code, checked once at the source.
// ---------------------------------------------------------------------------
const { modelIdsIn } = require('./check-catalog');
const catalogIds = new Set(
  JSON.parse(fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'models.json'), 'utf8'))
    .models.map((m) => m.model_id)
);
const idSources = [
  ...walk(path.join(root, 'apps'), (f) => /\.(js|ts|tsx|html)$/.test(f) && !f.split(path.sep).includes('vendor')),
  ...walk(path.join(root, 'packages', 'core', 'src'), (f) => f.endsWith('.js'))
];
for (const file of idSources) {
  for (const { id, line } of modelIdsIn(fs.readFileSync(file, 'utf8'))) {
    checks++;
    if (!catalogIds.has(id)) {
      fail(`${rel(file)}:${line}: model id "${id}" is not in models.json — use a catalog id, or add the entry`);
    }
  }
}

// ---------------------------------------------------------------------------
// 8. One default model (PLAN.md Step 7): core's DEFAULT_MODEL_ID. No app
//    defines one of its own, or repeats core's id where it would read it.
// ---------------------------------------------------------------------------
const { DEFAULT_MODEL_ID } = require('../packages/core/src/calculator');
const OWN_DEFAULT = /\bdefault\w*Model\w*\s*[:=]\s*['"`]/i;
const appSources = idSources.filter((f) => f.startsWith(path.join(root, 'apps') + path.sep));
for (const file of appSources) {
  checks++;
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((text, i) => {
    if (OWN_DEFAULT.test(text) || modelIdsIn(text).some((m) => m.id === DEFAULT_MODEL_ID)) {
      fail(`${rel(file)}:${i + 1}: the default model is defined once, in core — read EcoPromptCore.DEFAULT_MODEL_ID`);
    }
  });
}

// ---------------------------------------------------------------------------
// 9. No fetch at start-up (PLAN.md Step 13): vendor/core.bundle.js carries the
//    catalog and its precomputed coefficients, so no app script fetches.
//    Exception: apps/web/sw.js is the offline PWA service worker (Step 38),
//    which may only forward `fetch(event.request)` on cache miss.
// ---------------------------------------------------------------------------
for (const file of appSources.filter((f) => /\.(js|ts|tsx)$/.test(f))) {
  checks++;
  const isSw = rel(file) === path.join('apps', 'web', 'sw.js');
  fs.readFileSync(file, 'utf8').split('\n').forEach((text, i) => {
    const code = text.replace(/\/\/.*$/, '');
    if (!/(?<!\w)fetch\s*\(/.test(code)) return;
    if (isSw && /\bfetch\s*\(\s*event\.request\s*\)/.test(code)) return;
    fail(`${rel(file)}:${i + 1}: the core bundle carries the data; no app script fetches at start-up`);
  });
}

// ---------------------------------------------------------------------------
// 10. One presentation layer (PLAN.md Step 13): grade colours and technical
//     figures come from core's present.js. An app script may not map a grade
//     to a colour or round with toFixed(); a CSS --grade-a…e property must
//     equal core's GRADE_COLORS, since CSS can't read them.
// ---------------------------------------------------------------------------
const { GRADE_COLORS } = require(path.join(root, 'packages', 'core', 'src', 'present.js'));
const OWN_PALETTE = /(^|[\s{,])['"]?[A-E]['"]?\s*:\s*['"]#[0-9a-f]{3,8}['"]/i;
for (const file of appSources.filter((f) => /\.(js|ts|tsx)$/.test(f))) {
  checks++;
  fs.readFileSync(file, 'utf8').split('\n').forEach((text, i) => {
    const code = text.replace(/\/\/.*$/, '');
    if (OWN_PALETTE.test(code)) {
      fail(`${rel(file)}:${i + 1}: grade colours are defined once, in core — use EcoPromptCore.GRADE_COLORS or gradeColor()`);
    }
    if (/\.toFixed\s*\(/.test(code)) {
      fail(`${rel(file)}:${i + 1}: figures follow core's one rounding rule — use formatWh/formatMl/formatG or figure()`);
    }
  });
}
for (const file of walk(path.join(root, 'apps'), (f) => f.endsWith('.css'))) {
  fs.readFileSync(file, 'utf8').split('\n').forEach((text, i) => {
    const m = /--grade-([a-e])\s*:\s*([^;]+);/i.exec(text);
    if (!m) return;
    checks++;
    const want = GRADE_COLORS[m[1].toUpperCase()];
    if (m[2].trim().toLowerCase() !== want.toLowerCase()) {
      fail(`${rel(file)}:${i + 1}: --grade-${m[1]} is ${m[2].trim()}, but core's GRADE_COLORS.${m[1].toUpperCase()} is ${want}`);
    }
  });
}

// ---------------------------------------------------------------------------
// 11. Single version source + store privacy policy (PLAN.md Step 17, ROADMAP 0.3 & 2.1).
// ---------------------------------------------------------------------------
const { versionProblems } = require('./check-catalog');
const readmeText = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const badgeHit = /img\.shields\.io\/badge\/version-([0-9.]+)-/.exec(readmeText);
const versionMap = {
  'package.json': (parsed.get(path.join(root, 'package.json')) || {}).version,
  'packages/core/package.json': (parsed.get(path.join(root, 'packages', 'core', 'package.json')) || {}).version,
  'packages/mcp/package.json': (parsed.get(path.join(root, 'packages', 'mcp', 'package.json')) || {}).version,
  'models.json _metadata.version': ((parsed.get(path.join(root, 'packages', 'core', 'src', 'data', 'models.json')) || {})._metadata || {}).version,
  'grids.json _metadata.version': ((parsed.get(path.join(root, 'packages', 'core', 'src', 'data', 'grids.json')) || {})._metadata || {}).version,
  'equivalents.json _metadata.version': ((parsed.get(path.join(root, 'packages', 'core', 'src', 'data', 'equivalents.json')) || {})._metadata || {}).version,
  'apps/extension/manifest.json': (manifest || {}).version,
  'apps/extension/manifest.dev.json': (parsed.get(path.join(extDir, 'manifest.dev.json')) || {}).version,
  'README.md version badge': badgeHit ? badgeHit[1] : null
};
checks += Object.keys(versionMap).length;
for (const p of versionProblems(versionMap)) fail(p);

for (const reqFile of [
  'PRIVACY.md',
  path.join('apps', 'web', 'privacy.html'),
  path.join('apps', 'web', 'manifest.webmanifest'),
  path.join('apps', 'web', 'sw.js')
]) {
  checks++;
  if (!fs.existsSync(path.join(root, reqFile))) {
    fail(`missing ${reqFile}`);
  }
}

const currentModels = JSON.parse(
  fs.readFileSync(path.join(root, 'packages', 'core', 'src', 'data', 'models.json'), 'utf8')
).models.filter((m) => m.status === 'current');
for (const m of currentModels) {
  checks++;
  const svgRel = path.join('apps', 'web', 'labels', `${m.model_id}.svg`);
  if (!fs.existsSync(path.join(root, svgRel))) {
    fail(`missing eco-label SVG ${svgRel} — run: node scripts/generate-labels.js`);
  }
}

// ---------------------------------------------------------------------------
// 12. The PWA cache name tracks the files it serves. sw.js answers from its
//     cache first, so an edit that leaves CACHE_NAME unchanged never reaches
//     a returning visitor. scripts/sync-sw.js writes the name from a hash.
// ---------------------------------------------------------------------------
{
  const { expectedCacheName, currentCacheName } = require('./sync-sw');
  checks++;
  const want = expectedCacheName();
  const have = currentCacheName();
  if (have !== want) {
    fail(`apps/web/sw.js: CACHE_NAME is ${JSON.stringify(have)} but apps/web has changed (expected "${want}") — run: npm run sync`);
  }
}

// ---------------------------------------------------------------------------
// 13. Say what the numbers are. They are estimates from published research
//     (preprints, provider reports, a few peer-reviewed studies), not
//     telemetry and not uniformly peer-reviewed: README "Status" and
//     docs/RESEARCH-2026.md. "Telemetry" may appear only where the copy
//     says there is none ("zero telemetry", "no analytics or telemetry").
// ---------------------------------------------------------------------------
const NEGATED_TELEMETRY = /\b(zero|no|without|never|nor)\b.{0,40}telemetry/i;
for (const file of walk(path.join(root, 'apps'), (f) => /\.(html|js)$/.test(f) && !f.includes(`${path.sep}vendor${path.sep}`))) {
  checks++;
  fs.readFileSync(file, 'utf8').split('\n').forEach((text, i) => {
    if (/telemetry/i.test(text) && !NEGATED_TELEMETRY.test(text)) {
      fail(`${rel(file)}:${i + 1}: the figures are estimates, not telemetry — say "estimate"`);
    }
    if (/peer[\s-]reviewed/i.test(text)) {
      fail(`${rel(file)}:${i + 1}: most sources are preprints or provider reports — say "published research", and name a peer-reviewed source in docs/METHODOLOGY.md if one matters`);
    }
  });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
if (problems.length) {
  console.error(`check-apps: ${problems.length} problem(s) after ${checks} checks\n`);
  for (const p of problems) console.error(`  ✗ ${p}\n`);
  process.exit(1);
}
console.log(`check-apps: ok (${checks} checks, ${jsFiles.length} scripts, ${jsonFiles.length} JSON files, ${htmlFiles.length} pages)`);
