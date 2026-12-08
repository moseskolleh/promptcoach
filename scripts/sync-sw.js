#!/usr/bin/env node
// Keeps the offline PWA's cache name in step with the files it serves.
//
// apps/web/sw.js answers every request from its cache first and only
// refreshes when CACHE_NAME changes. A name bumped by hand goes stale the
// first time someone edits the app and forgets: every visitor then keeps
// the old app until the name changes. (It happened: the name was set once,
// in 731ed2a, and three UI commits later still had not moved.)
//
// So the name is a hash of every file under apps/web except sw.js itself:
// change any file the worker may cache and the name changes with it.
//
// Run after editing apps/web:  node scripts/sync-sw.js   (part of `npm run sync`)
// check-apps.js fails when the name in sw.js is stale.
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const WEB_DIR = path.join(root, 'apps', 'web');
const SW = path.join(WEB_DIR, 'sw.js');
const PREFIX = 'ecoprompt-pwa-';
const NAME_LINE = /const CACHE_NAME = '([^']*)';/;
// Text files are hashed with LF line endings, so a Windows checkout
// (core.autocrlf) computes the same name as CI.
const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt', '.md']);

function webFiles(dir = WEB_DIR, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) webFiles(full, out);
    else if (full !== SW) out.push(full);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function expectedCacheName() {
  const hash = crypto.createHash('sha256');
  for (const file of webFiles()) {
    let bytes = fs.readFileSync(file);
    if (TEXT.has(path.extname(file))) bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
    hash.update(path.relative(WEB_DIR, file).split(path.sep).join('/'));
    hash.update('\0');
    hash.update(bytes);
    hash.update('\0');
  }
  return PREFIX + hash.digest('hex').slice(0, 12);
}

function currentCacheName(text = fs.readFileSync(SW, 'utf8')) {
  const m = NAME_LINE.exec(text);
  return m ? m[1] : null;
}

function sync() {
  const text = fs.readFileSync(SW, 'utf8');
  if (!NAME_LINE.test(text)) throw new Error(`${path.relative(root, SW)}: no "const CACHE_NAME = '…';" line to update`);
  const name = expectedCacheName();
  const next = text.replace(NAME_LINE, `const CACHE_NAME = '${name}';`);
  if (next !== text) fs.writeFileSync(SW, next);
  console.log(`synced sw cache name -> ${name}${next === text ? ' (unchanged)' : ''}`);
}

module.exports = { expectedCacheName, currentCacheName, webFiles };

if (require.main === module) sync();
