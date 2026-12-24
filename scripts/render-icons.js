#!/usr/bin/env node
// Renders the PWA's PNG icons from apps/web/favicon.svg (the only source):
//
//   apps/web/icons/icon-192.png, icon-512.png    purpose "any": the favicon as drawn
//   apps/web/icons/icon-maskable-512.png         purpose "maskable": full-bleed square,
//                                                the mark inside the 80% safe circle
//   apps/web/icons/apple-touch-icon.png          180px full-bleed square (iOS rounds it)
//
// Needs Playwright with Chromium, which is not a dependency of this repo:
//   npm i -g playwright && npx playwright install chromium
//   node scripts/render-icons.js
// Re-run after changing favicon.svg, then `npm run sync` (the PWA cache name).
'use strict';

const fs = require('node:fs');
const path = require('node:path');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch (_err) {
  console.error('render-icons: Playwright is not installed (npm i -g playwright && npx playwright install chromium).');
  process.exit(1);
}

const webDir = path.join(__dirname, '..', 'apps', 'web');
const outDir = path.join(webDir, 'icons');
const svg = fs.readFileSync(path.join(webDir, 'favicon.svg'), 'utf8');

// The same drawing on a square, unrounded background, so a mask or iOS's
// own corner rounding never shows a transparent corner. The outer ring is
// 36% of the width from the centre, inside the maskable safe zone (40%).
const fullBleed = svg.replace(/<rect width="40" height="40" rx="9"/, '<rect width="40" height="40"');
if (fullBleed === svg) throw new Error('favicon.svg: no rounded background rect to square off');

const ICONS = [
  { file: 'icon-192.png', size: 192, svg },
  { file: 'icon-512.png', size: 512, svg },
  { file: 'icon-maskable-512.png', size: 512, svg: fullBleed },
  { file: 'apple-touch-icon.png', size: 180, svg: fullBleed }
];

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  for (const icon of ICONS) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size }, deviceScaleFactor: 1 });
    const sized = icon.svg.replace('<svg ', `<svg width="${icon.size}" height="${icon.size}" `);
    await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:transparent">${sized}</body></html>`);
    await page.screenshot({ path: path.join(outDir, icon.file), omitBackground: true, clip: { x: 0, y: 0, width: icon.size, height: icon.size } });
    await page.close();
    console.log(`render-icons: ${path.relative(path.join(__dirname, '..'), path.join(outDir, icon.file))} (${icon.size}px)`);
  }
  await browser.close();
})();
