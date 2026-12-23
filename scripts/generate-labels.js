#!/usr/bin/env node
// Generates static, zero-tracking EU-energy-label-style SVG badges for every
// `current` model in the catalog (PLAN.md Step 39):
//   apps/web/labels/<model.id>.svg
//
// Each badge displays:
//   • Model name & provider
//   • EU-style A–E scale highlighting the model's full grade span
//   • Grade range badge (e.g. "A–C", never collapsed to a bare letter)
//   • Typical short-query energy span (`QUICK_QUERY`: 100 in / 300 out)
//   • Estimation method (`est. · params` / `est. · tier`) + `data_source` + catalog vintage
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Core = require('../packages/core/src/index');

const LABELS_DIR = path.join(__dirname, '..', 'apps', 'web', 'labels');
const GRADES = ['A', 'B', 'C', 'D', 'E'];

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Resolve any model id to the `current` model whose eco-label represents it.
 * Superseded reference models resolve to their current successor (PLAN.md Step 39);
 * retired lines without a successor return null.
 */
function resolveLabelModelId(engine, modelId) {
  const m = engine.getModel(modelId);
  if (!m) return null;
  if (m.status === 'current') return m.id;
  return engine.currentSuccessor(modelId);
}

function buildLabelSvg(model, desc, vintage) {
  const lowIdx = Math.max(0, GRADES.indexOf(desc.gradeLow));
  const highIdx = Math.max(lowIdx, GRADES.indexOf(desc.gradeHigh || desc.gradeLow));
  const lowColor = Core.gradeColor(desc.gradeLow);
  const highColor = Core.gradeColor(desc.gradeHigh || desc.gradeLow);
  const isSpan = desc.gradeLow !== (desc.gradeHigh || desc.gradeLow);
  const methodText = desc.methodChip || 'measured';
  const sourceShort = String(model.dataSource || 'catalog').slice(0, 28);
  const ariaTitle = `${model.name} (${model.provider}) — EcoPrompt grade ${desc.gradeText}, ${desc.whText} per typical prompt (${methodText}, catalog ${vintage})`;

  const bars = GRADES.map((g, idx) => {
    const active = idx >= lowIdx && idx <= highIdx;
    const y = 48 + idx * 14;
    const w = 44 + idx * 13;
    const fill = Core.GRADE_COLORS[g];
    const opacity = active ? '1' : '0.22';
    return [
      `  <g opacity="${opacity}">`,
      `    <path d="M16,${y} H${16 + w} L${22 + w},${y + 5.5} L${16 + w},${y + 11} H16 Z" fill="${fill}"/>`,
      `    <text x="21" y="${y + 8.5}" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="8.5" font-weight="700" fill="#0B1120">${g}</text>`,
      `  </g>`
    ].join('\n');
  }).join('\n');

  const gradDef = isSpan
    ? [
        '  <defs>',
        '    <linearGradient id="epc-grade-span" x1="0%" y1="0%" x2="100%" y2="0%">',
        `      <stop offset="0%" stop-color="${lowColor}"/>`,
        `      <stop offset="100%" stop-color="${highColor}"/>`,
        '    </linearGradient>',
        '  </defs>'
      ].join('\n')
    : '';
  const badgeFill = isSpan ? 'url(#epc-grade-span)' : lowColor;

  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="348" height="132" viewBox="0 0 348 132" role="img" aria-labelledby="epc-title">',
    `  <title id="epc-title">${escXml(ariaTitle)}</title>`,
    gradDef,
    '  <rect width="348" height="132" rx="10" fill="#0F172A"/>',
    '  <rect x="0.75" y="0.75" width="346.5" height="130.5" rx="9.25" fill="none" stroke="#1E293B" stroke-width="1.5"/>',
    '  <circle cx="19" cy="18" r="4" fill="#10B981"/>',
    '  <text x="28" y="21.5" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9.5" font-weight="700" letter-spacing="0.6" fill="#10B981">ECOPROMPT · AI ENERGY LABEL</text>',
    `  <text x="332" y="21.5" text-anchor="end" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9" fill="#94A3B8">${escXml(vintage)}</text>`,
    `  <text x="16" y="39" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="13" font-weight="700" fill="#F8FAFC">${escXml(model.name)} <tspan font-weight="400" font-size="11" fill="#94A3B8">· ${escXml(model.provider)}</tspan></text>`,
    bars,
    `  <rect x="134" y="48" width="84" height="34" rx="7" fill="${badgeFill}"/>`,
    `  <text x="176" y="70.5" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="17" font-weight="800" fill="#0B1120">${escXml(desc.gradeText)}</text>`,
    '  <text x="228" y="61" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9.5" font-weight="600" fill="#94A3B8">Typical query</text>',
    `  <text x="228" y="76" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="11.5" font-weight="700" fill="#F1F5F9">${escXml(desc.whText)}</text>`,
    // An estimate's method chip already says "Estimate"; its data source
    // ("estimated") would only repeat it and run past the label's edge.
    `  <text x="134" y="100" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9.5" fill="#CBD5E1">Method: ${escXml(methodText)}${desc.estimated ? '' : ` · ${escXml(sourceShort)}`}</text>`,
    '  <text x="134" y="115" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="8.5" fill="#64748B">100 in / 300 out tokens · standard effort · zero tracking</text>',
    '</svg>',
    ''
  ].filter(Boolean).join('\n');
}

function generateAllLabels(outDir = LABELS_DIR) {
  const { engine } = Core.createDefaultEngine();
  const vintage = (Core.data && Core.data.models && Core.data.models._metadata && Core.data.models._metadata.last_updated) || '2026';
  const currentModels = engine.listModels();
  fs.mkdirSync(outDir, { recursive: true });

  const labelFor = (m) => buildLabelSvg(m, Core.describeImpact(Core.quickImpact(engine, m.id)), vintage);

  // A label already published for a model that has since been superseded
  // keeps its URL, so pages that embed it don't break: it is redrawn as its
  // current successor's label (resolveLabelModelId). Anything else that is
  // not a current model's label is removed.
  const expectedNames = new Set(currentModels.map((m) => `${m.id}.svg`));
  const kept = [];
  for (const entry of fs.readdirSync(outDir)) {
    if (!entry.endsWith('.svg') || expectedNames.has(entry)) continue;
    const successor = resolveLabelModelId(engine, entry.slice(0, -'.svg'.length));
    if (successor) {
      fs.writeFileSync(path.join(outDir, entry), labelFor(engine.getModel(successor)), 'utf8');
      kept.push({ id: entry.slice(0, -'.svg'.length), successor });
    } else {
      fs.unlinkSync(path.join(outDir, entry));
    }
  }

  const written = [];
  for (const m of currentModels) {
    const target = path.join(outDir, `${m.id}.svg`);
    const svg = labelFor(m);
    fs.writeFileSync(target, svg, 'utf8');
    written.push({ id: m.id, path: target, gradeText: Core.describeImpact(Core.quickImpact(engine, m.id)).gradeText });
  }
  written.kept = kept;
  return written;
}

if (require.main === module) {
  const written = generateAllLabels();
  console.log(`generated ${written.length} eco-label SVGs -> apps/web/labels/` + (written.kept.length ? ` (kept ${written.kept.map((k) => `${k.id} as ${k.successor}`).join(", ")})` : ""));
}

module.exports = {
  LABELS_DIR,
  resolveLabelModelId,
  buildLabelSvg,
  generateAllLabels
};
