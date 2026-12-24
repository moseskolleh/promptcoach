#!/usr/bin/env node
// Zero-dependency headless Chrome E2E test suite over Chrome DevTools Protocol
// (PLAN.md Steps 16, 18, 19, 23). Works on Node 20 and Node 22 with no npm
// packages installed: serves apps/demo and apps/web locally, launches headless
// Chromium, injects the real extension scripts + background writer bridge, and
// exercises live DOM interactions end to end.
'use strict';

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const extDir = path.join(root, 'apps', 'extension');
const core = require(path.join(root, 'packages', 'core', 'src', 'index.js'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

// In-page: the WCAG contrast of each shown element a selector matches,
// its text colour against the first solid background behind it.
const CONTRAST_OF = `((selector) => {
  const rgb = (c) => (c.match(/[\\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  return [...document.querySelectorAll(selector)].filter((el) => el.getClientRects().length).map((el) => {
    let bg = null;
    for (let n = el; n && !bg; n = n.parentElement) {
      const c = rgb(getComputedStyle(n).backgroundColor);
      if (c.length === 3 || (c.length === 4 && c[3] === 1)) bg = c.slice(0, 3);
    }
    const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(bg || [255, 255, 255])];
    return { selector, text: el.textContent.trim().slice(0, 30), ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
  });
})`;

function findChrome() {
  for (const bin of [process.env.CHROME_BIN, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean)) {
    try {
      execFileSync('which', [bin], { stdio: 'pipe' });
      return bin;
    } catch (err) {
      /* try next */
    }
  }
  return null;
}

/** Minimal RFC 6455 WebSocket client over node:net (works on Node 20 + 22). */
function connectWs(wsUrl) {
  return new Promise((resolve, reject) => {
    const u = new URL(wsUrl);
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({ host: u.hostname, port: Number(u.port) || 80 });
    let handshakeDone = false;
    let buf = Buffer.alloc(0);
    const listeners = [];

    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r\n` +
        `Host: ${u.host}\r\n` +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Key: ${key}\r\n` +
        'Sec-WebSocket-Version: 13\r\n\r\n'
      );
    });

    function readFrames() {
      while (buf.length >= 2) {
        const b1 = buf[1];
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;
        const opcode = buf[0] & 0x0f;
        let payload = buf.subarray(offset + maskLen, offset + maskLen + len);
        if (masked) {
          const mask = buf.subarray(offset, offset + 4);
          payload = Buffer.from(payload);
          for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        }
        buf = buf.subarray(offset + maskLen + len);
        if (opcode === 0x01) {
          const text = payload.toString('utf8');
          for (const fn of listeners) fn(text);
        } else if (opcode === 0x09) {
          sendFrame(0x0a, payload);
        }
      }
    }

    function sendFrame(opcode, data) {
      const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
      const mask = crypto.randomBytes(4);
      let head;
      if (payload.length < 126) {
        head = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
      } else if (payload.length < 65536) {
        head = Buffer.alloc(4);
        head[0] = 0x80 | opcode;
        head[1] = 0x80 | 126;
        head.writeUInt16BE(payload.length, 2);
      } else {
        head = Buffer.alloc(10);
        head[0] = 0x80 | opcode;
        head[1] = 0x80 | 127;
        head.writeBigUInt64BE(BigInt(payload.length), 2);
      }
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
      socket.write(Buffer.concat([head, mask, masked]));
    }

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshakeDone) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) return;
        const header = buf.subarray(0, idx).toString('utf8');
        if (!header.startsWith('HTTP/1.1 101')) {
          reject(new Error(`WebSocket handshake failed: ${header.split('\r\n')[0]}`));
          return;
        }
        handshakeDone = true;
        buf = buf.subarray(idx + 4);
        resolve({
          send: (text) => sendFrame(0x01, text),
          onMessage: (fn) => listeners.push(fn),
          close: () => socket.end()
        });
      }
      readFrames();
    });
  });
}

// While true, the server drops every /demo/ request, as if the network
// were gone, so the PWA's offline playground page can be tested.
let demoOffline = false;
// The core bundle answers 404 while this is set (the page's error state).
let bundleMissing = false;

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      let rel = decodeURIComponent(u.pathname);
      let base = path.join(root, 'apps', 'web');
      if (demoOffline && (rel === '/demo' || rel.startsWith('/demo/'))) {
        req.socket.destroy();
        return;
      }
      if (bundleMissing && rel === '/vendor/core.bundle.js') {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      if (rel === '/demo' || rel.startsWith('/demo/')) {
        base = path.join(root, 'apps', 'demo');
        rel = rel.slice('/demo'.length) || '/';
      } else if (rel.startsWith('/ext/')) {
        // The extension's own pages (the popup), opened with a chrome.* stub.
        base = extDir;
        rel = rel.slice('/ext'.length);
      }
      if (rel.endsWith('/')) rel += 'index.html';
      const target = path.normalize(path.join(base, rel));
      if (!target.startsWith(base) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
      res.end(fs.readFileSync(target));
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// A cold Chrome on a shared CI runner can take well over 10 s to open its
// DevTools port (seen on GitHub's Node 22 runner, 2026-12-23, with nothing on
// stderr). Wait 30 s, and start a fresh Chrome once before giving up.
const CHROME_START_MS = 30000;
const CHROME_START_TRIES = 2;

async function startChrome(chromeBin) {
  let lastError;
  for (let attempt = 1; attempt <= CHROME_START_TRIES; attempt++) {
    try {
      return await startChromeOnce(chromeBin);
    } catch (e) {
      lastError = e;
      if (attempt < CHROME_START_TRIES) console.warn(`Chrome did not start (attempt ${attempt}); retrying: ${e.message.split('\n')[0]}`);
    }
  }
  throw lastError;
}

async function startChromeOnce(chromeBin) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ecoprompt-cdp-'));
  const proc = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-first-run',
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
    'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => {
      proc.once('exit', () => fs.rmSync(userDataDir, { recursive: true, force: true }));
      proc.kill('SIGKILL');
      reject(new Error(`Timed out after ${CHROME_START_MS / 1000} s waiting for Chrome DevTools:\n${stderr}`));
    }, CHROME_START_MS);
    proc.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });
  return { proc, wsUrl, userDataDir };
}

async function launchChrome(chromeBin) {
  const { proc, wsUrl, userDataDir } = await startChrome(chromeBin);
  const ws = await connectWs(wsUrl);
  let nextId = 1;
  const pending = new Map();
  const events = new Map();

  ws.onMessage((raw) => {
    const msg = JSON.parse(raw);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
      else res(msg.result);
    } else if (msg.method) {
      const key = `${msg.sessionId || ''}:${msg.method}`;
      for (const fn of events.get(key) || []) fn(msg.params);
    }
  });

  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  function once(method, sessionId = '') {
    const key = `${sessionId}:${method}`;
    return new Promise((resolve) => {
      const list = events.get(key) || [];
      const handler = (params) => {
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
        resolve(params);
      };
      list.push(handler);
      events.set(key, list);
    });
  }

  async function newPage(url, { init = null } = {}) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    // A script that runs before the page's own (a chrome.* stub for the popup).
    if (init) await send('Page.addScriptToEvaluateOnNewDocument', { source: init }, sessionId);
    const loaded = once('Page.loadEventFired', sessionId);
    await send('Page.navigate', { url }, sessionId);
    await loaded;

    async function evalJs(expression) {
      const res = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true
      }, sessionId);
      if (res.exceptionDetails) {
        throw new Error(`Page JS error: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception || {})}`);
      }
      return res.result ? res.result.value : undefined;
    }

    async function waitFor(predicateExpr, timeoutMs = 8000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const val = await evalJs(predicateExpr);
        if (val) return val;
        await new Promise((r) => setTimeout(r, 60));
      }
      throw new Error(`Timed out waiting for: ${predicateExpr}`);
    }

    async function close() {
      await send('Target.closeTarget', { targetId }).catch(() => {});
    }

    /** Emulate a viewport, e.g. a 390 px phone; mobile turns on touch-style metrics. */
    async function viewport(width, height, mobile = false) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, sessionId);
    }

    /** Render at a phone's size (or another viewport), with mobile metrics on by default. */
    async function emulate(width, height, mobile = true) {
      await viewport(width, height, mobile);
    }

    /** Reload the page, as the browser's own Reload does, and wait for it to load. */
    async function reload() {
      const reloaded = once('Page.loadEventFired', sessionId);
      await send('Page.reload', {}, sessionId);
      await reloaded;
    }

    /** Chrome's computed accessible name for the first element a selector matches. */
    async function axName(selector) {
      const { root } = await send('DOM.getDocument', { depth: 0 }, sessionId);
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector }, sessionId);
      const { nodes } = await send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false }, sessionId);
      return nodes[0] && nodes[0].name ? nodes[0].name.value : null;
    }

    return { evalJs, waitFor, close, emulate, viewport, reload, axName };
  }

  async function close() {
    ws.close();
    if (proc.exitCode === null) {
      const exited = new Promise((r) => proc.once('exit', r));
      proc.kill('SIGKILL');
      await exited;
    }
    await new Promise((r) => setTimeout(r, 100));
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch (err) {
      /* child helper still releasing tmpdir */
    }
  }

  return { newPage, close };
}

/**
 * A chrome.* stub for opening the popup as a page: storage areas seeded
 * from `sync` and `session`, no tabs, no messages.
 */
function popupChromeStub({ sync = {}, session = {} } = {}) {
  return `(() => {
    const area = (data) => ({
      get(keys, cb) {
        let out = {};
        if (keys === null || keys === undefined) out = { ...data };
        else if (typeof keys === 'string') { if (keys in data) out[keys] = data[keys]; }
        else if (Array.isArray(keys)) { for (const k of keys) if (k in data) out[k] = data[k]; }
        else out = { ...keys, ...data };
        if (cb) setTimeout(() => cb(JSON.parse(JSON.stringify(out))), 0);
        return Promise.resolve(JSON.parse(JSON.stringify(out)));
      },
      set(items, cb) { Object.assign(data, JSON.parse(JSON.stringify(items))); if (cb) setTimeout(cb, 0); return Promise.resolve(); },
      remove(keys, cb) { for (const k of [].concat(keys)) delete data[k]; if (cb) setTimeout(cb, 0); return Promise.resolve(); }
    });
    const ev = { addListener() {}, removeListener() {} };
    window.chrome = {
      storage: { sync: area(${JSON.stringify(sync)}), local: area({}), session: area(${JSON.stringify(session)}), onChanged: ev },
      runtime: { sendMessage(m, cb) { if (cb) cb({}); }, onMessage: ev, lastError: null, getURL: (x) => x, openOptionsPage() {} },
      tabs: { query(q, cb) { if (cb) cb([]); return Promise.resolve([]); }, create() {}, sendMessage() {} }
    };
  })();`;
}

/** Build the extension injection payload (CSS + in-page chrome stub + real extension scripts). */
function buildExtensionPayload() {
  const css = fs.readFileSync(path.join(extDir, 'content.css'), 'utf8');
  const scripts = [
    'vendor/core.bundle.js',
    'shared/defaults.js',
    'shared/days.js',
    'shared/history.js',
    'shared/watch.js',
    'sites/adapters.js',
    'shared/sites.js'
  ].map((f) => fs.readFileSync(path.join(extDir, f), 'utf8')).join('\n;\n');
  const contentJs = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');

  return `
    (() => {
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(css)};
      document.head.appendChild(style);

      const localStore = {};
      const syncStore = {};
      const storageListeners = [];
      const messageListeners = [];

      function makeArea(backing, areaName) {
        return {
          get(keys, cb) {
            let out = {};
            if (keys === null || keys === undefined) out = { ...backing };
            else if (typeof keys === 'string') { if (keys in backing) out[keys] = backing[keys]; }
            else if (Array.isArray(keys)) { for (const k of keys) if (k in backing) out[k] = backing[k]; }
            const p = Promise.resolve(structuredClone(out));
            if (cb) p.then(cb);
            return p;
          },
          set(items, cb) {
            const changes = {};
            for (const [k, v] of Object.entries(items)) {
              changes[k] = { oldValue: backing[k], newValue: structuredClone(v) };
              backing[k] = structuredClone(v);
            }
            for (const fn of storageListeners) fn(changes, areaName);
            const p = Promise.resolve();
            if (cb) p.then(cb);
            return p;
          },
          remove(keys, cb) {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete backing[k];
            const p = Promise.resolve();
            if (cb) p.then(cb);
            return p;
          }
        };
      }

      globalThis.chrome = {
        storage: {
          local: makeArea(localStore, 'local'),
          sync: makeArea(syncStore, 'sync'),
          onChanged: { addListener: (fn) => storageListeners.push(fn) }
        },
        runtime: {
          onMessage: { addListener: (fn) => messageListeners.push(fn) },
          sendMessage(msg) {
            return globalThis.__epcTestBridge.handleMessage(msg);
          }
        }
      };

      ${scripts}

      const bundled = globalThis.EcoPromptCore.createBundledEngine();
      const writer = globalThis.EcoPromptHistory.createWriter(
        globalThis.EcoPromptHistory.chromeStore(globalThis.chrome.storage.local)
      );

      globalThis.__epcTestBridge = {
        localStore,
        syncStore,
        askContentStatus() {
          let reply = null;
          for (const fn of messageListeners) fn({ type: 'eco:status' }, {}, (r) => { reply = r; });
          return reply;
        },
        async handleMessage(msg) {
          if (msg.type === 'eco:record') {
            const result = await writer.record(msg.entry, location.href);
            return { ok: true, result };
          }
          if (msg.type === 'eco:observe') {
            const result = await writer.observe(msg.observation, bundled.engine);
            return { ok: true, result };
          }
          if (msg.type === 'eco:conversation') {
            const result = await writer.conversationSummary(location.href);
            return { ok: true, result };
          }
          if (msg.type === 'eco:rescore') {
            const result = await writer.rescore(bundled.engine);
            return { ok: true, result };
          }
          if (msg.type === 'eco:resetCalibration') {
            const result = await writer.resetCalibration();
            return { ok: true, result };
          }
          if (msg.type === 'eco:saving') {
            const result = await writer.recordSaving(msg.saving);
            return { ok: true, result };
          }
          if (msg.type === 'eco:undoSaving') {
            const result = await writer.undoSaving(msg.id);
            return { ok: true, result };
          }
          return { ok: false };
        },
        rows() {
          return Object.entries(localStore)
            .filter(([k]) => k.startsWith('h:'))
            .flatMap(([, v]) => v);
        }
      };

      ${contentJs}
    })();
  `;
}

async function main() {
  const chromeBin = findChrome();
  if (!chromeBin) {
    console.log('test-browser: skipped (no Chrome/Chromium binary on PATH)');
    return;
  }

  const { server, port } = await startStaticServer();
  const browser = await launchChrome(chromeBin);
  const payload = buildExtensionPayload();
  let passed = 0;

  async function run(name, fn) {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  }

  try {
    await run('pill stays hidden on a page with no composer', async () => {
      const page = await browser.newPage(`http://127.0.0.1:${port}/demo/index.html`);
      try {
        await page.evalJs(payload);
        await page.waitFor('document.querySelector(".epc-pill") !== null');
        const state = await page.evalJs(`({
          display: getComputedStyle(document.querySelector('.epc-pill')).display,
          status: window.__epcTestBridge.askContentStatus()
        })`);
        assert.strictEqual(state.display, 'none');
        assert.strictEqual(state.status.via, null);
      } finally {
        await page.close();
      }
    });

    await run('ChatGPT demo (contenteditable): slash/feedback non-sends, Apply + Undo, send, observed receipt, Regenerate, and multi-turn Summarize & start fresh', async () => {
      const page = await browser.newPage(`http://127.0.0.1:${port}/demo/chatgpt.html`);
      try {
        await page.evalJs(payload);
        await page.waitFor('document.querySelector(".epc-pill") && getComputedStyle(document.querySelector(".epc-pill")).display !== "none"');

        // 1. Attached via verified demo adapter.
        const attach = await page.evalJs('window.__epcTestBridge.askContentStatus()');
        assert.strictEqual(attach.via, 'adapter');

        // 2. Slash menu (/image empties composer with no new turn) records 0 sends.
        await page.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = '/image';
          c.dispatchEvent(new Event('input', { bubbles: true }));
          c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        })()`);
        await new Promise((r) => setTimeout(r, 300));
        assert.strictEqual(await page.evalJs('window.__epcTestBridge.rows().length'), 0);

        // 3. Step 23: One-click Apply + Undo in [contenteditable] composer.
        const politePrompt = 'Hi! Could you please explain how photosynthesis works? Thank you so much in advance for your help!';
        await page.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = ${JSON.stringify(politePrompt)};
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('document.querySelector(".epc-pill-grade").textContent !== "–"');

        // Open card and click "✂️ Trim it for me".
        await page.evalJs('document.querySelector(".epc-pill").click()');
        await page.waitFor('document.querySelector(".epc-tip-btn") !== null');
        const trimmedDraft = await page.evalJs(`(() => {
          const btn = Array.from(document.querySelectorAll('.epc-tip-btn')).find((b) => b.textContent.includes('Trim'));
          btn.click();
          return document.querySelector('[data-demo-composer]').innerText.trim();
        })()`);
        assert.ok(!/thank you|please/i.test(trimmedDraft), `expected trimmed draft, got: ${trimmedDraft}`);
        assert.ok(await page.evalJs('document.querySelector(".epc-undo-btn") !== null'));

        // Click Undo -> exact round-trip back to original text.
        const restoredDraft = await page.evalJs(`(() => {
          document.querySelector('.epc-undo-btn').click();
          return document.querySelector('[data-demo-composer]').innerText.trim();
        })()`);
        assert.strictEqual(restoredDraft, politePrompt);

        // Apply "≤100 words" budget and send!
        await page.evalJs(`(() => {
          const btn = Array.from(document.querySelectorAll('.epc-tip-btn')).find((b) => b.textContent.includes('100 words'));
          if (btn) btn.click();
          document.querySelector('[data-demo-send]').click();
        })()`);

        // Confirm 1 row recorded immediately after send.
        await page.waitFor('window.__epcTestBridge.rows().length === 1');

        // Clicking "Send feedback" (with text in composer) records nothing.
        await page.waitFor('document.querySelector(".demo-feedback") !== null');
        await page.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = 'Draft while clicking feedback';
          c.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('.demo-feedback').click();
          c.textContent = '';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);

        // Wait for streaming reply to finish + 1.5s settle -> Step 19 Receipt on pill & observed tokens stored!
        await page.waitFor('document.querySelector(".epc-pill").classList.contains("epc-pill-receipt")', 10000);
        const afterObs = await page.evalJs(`({
          pillText: document.querySelector('.epc-pill-text').textContent,
          replyText: document.querySelector('.demo-msg-assistant .demo-bubble').innerText,
          rows: window.__epcTestBridge.rows(),
          agg: window.__epcTestBridge.localStore['agg:daily']
        })`);
        assert.match(afterObs.pillText, /^Receipt · [\d,]+ tok · /);
        assert.strictEqual(afterObs.rows.length, 1);
        const expectedTokens = core.estimateTokens(afterObs.replyText);
        const obsTokens = afterObs.rows[0].outTokensObs;
        assert.ok(Number.isFinite(obsTokens) && Math.abs(obsTokens - expectedTokens) <= Math.max(2, expectedTokens * 0.15),
          `observed ${obsTokens} vs expected ${expectedTokens}`);
        const todayAgg = Object.values(afterObs.agg)[0];
        assert.strictEqual(todayAgg.observed.queries, 1);

        // Step 18: Clicking Regenerate creates a second observed turn!
        await new Promise((r) => setTimeout(r, 1100)); // past 1s double-fire guard
        await page.evalJs('document.querySelector("[data-demo-regenerate]").click()');
        await page.waitFor('window.__epcTestBridge.rows().length === 2 && window.__epcTestBridge.rows()[1].outTokensObs !== null', 10000);
        assert.strictEqual(await page.evalJs('Object.values(window.__epcTestBridge.localStore["agg:daily"])[0].observed.queries'), 2);

        // Step 20 & 29: Type a follow-up turn -> verify Turn 3 context block, Summarize & start fresh button, and Why this number? drawer!
        await page.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = 'Can you give me one concrete example of the Calvin cycle?';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('document.querySelector(".epc-turn") !== null');
        const turnCheck = await page.evalJs(`({
          turnHead: document.querySelector('.epc-turn-head').textContent,
          hasWhy: document.querySelector('.epc-why summary') !== null
        })`);
        assert.match(turnCheck.turnHead, /^Turn 3:.*context tokens/);
        assert.strictEqual(turnCheck.hasWhy, true);

        const carryOverDraft = await page.evalJs(`(() => {
          const btn = Array.from(document.querySelectorAll('.epc-turn .epc-tip-btn')).find((b) => b.textContent.includes('Summarize'));
          btn.click();
          return document.querySelector('[data-demo-composer]').innerText.trim();
        })()`);
        assert.match(carryOverDraft, /Summarize our conversation so far in ≤150 words/);
      } finally {
        await page.close();
      }
    });

    await run('Gemini textarea & Claude contenteditable demos: Instant 0 Wh answer, Attachment detection, and Apply + Undo', async () => {
      const gemini = await browser.newPage(`http://127.0.0.1:${port}/demo/gemini.html`);
      try {
        await gemini.evalJs(payload);
        await gemini.waitFor('document.querySelector(".epc-pill") && getComputedStyle(document.querySelector(".epc-pill")).display !== "none"');
        // The mode switch's name says what it shows ("Auto"), as each skin's does.
        const modeSwitch = await gemini.evalJs(`(() => {
          const b = document.querySelector('.demo-model-switcher');
          return { name: b.getAttribute('aria-label'), text: b.textContent.trim() };
        })()`);
        assert.ok(modeSwitch.name.includes(modeSwitch.text), `${modeSwitch.name} / ${modeSwitch.text}`);

        // Step 25: Instant 0 Wh local answer in the pill + Copy & clear!
        await gemini.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.value = 'How many km is 26.2 miles?';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await gemini.waitFor('document.querySelector(".epc-pill-text").textContent.includes("no AI needed")');
        const instantPill = await gemini.evalJs('document.querySelector(".epc-pill-text").textContent');
        assert.strictEqual(instantPill, '= 42.16 km · no AI needed · 0 Wh');
        // The pill's disc shows the grade 0 Wh gets, as the card's badge does.
        const instantDisc = await gemini.evalJs(`(() => {
          const g = document.querySelector('.epc-pill-grade');
          return { text: g.textContent, grade: g.dataset.grade };
        })()`);
        assert.deepStrictEqual(instantDisc, { text: 'A', grade: 'A' });

        await gemini.evalJs('document.querySelector(".epc-pill").click()');
        await gemini.waitFor('document.querySelector(".epc-instant") !== null');
        // The card's grade is the 0 Wh answer's; the model's estimate folds
        // under "If you asked … instead".
        const answeredCard = await gemini.evalJs(`(() => ({
          grade: document.querySelector('.epc-card-grade').textContent,
          ask: document.querySelector('.epc-ask > summary') ? document.querySelector('.epc-ask > summary').textContent : null,
          folded: document.querySelector('.epc-ask') ? !document.querySelector('.epc-ask').open : null,
          metricsInFold: !!document.querySelector('.epc-ask .epc-metrics')
        }))()`);
        assert.strictEqual(answeredCard.grade, 'A');
        assert.match(answeredCard.ask, /^If you asked .+ instead: /);
        assert.strictEqual(answeredCard.folded, true);
        assert.strictEqual(answeredCard.metricsInFold, true);
        const cleared = await gemini.evalJs(`(() => {
          document.querySelector('.epc-instant .epc-tip-btn').click();
          return document.querySelector('[data-demo-composer]').value;
        })()`);
        assert.strictEqual(cleared, '');

        // Feature 1: Click 📎 attach button -> pill shows attachment badge and card shows +~750 prefill tokens!
        await gemini.evalJs(`(() => {
          document.querySelector('[data-demo-attach]').click();
          const c = document.querySelector('[data-demo-composer]');
          c.value = 'Summarize this attached report briefly.';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await gemini.waitFor('document.querySelector(".epc-pill-text").textContent.startsWith("📎1 · ")');
        assert.ok(await gemini.evalJs('document.querySelector(".epc-attach") !== null'));
        // Remove attachment chip -> badge clears!
        await gemini.evalJs('document.querySelector(".demo-attachment-remove").click()');
        await gemini.waitFor('!document.querySelector(".epc-pill-text").textContent.startsWith("📎")');

        const original = 'Hello! Would you kindly summarize this paragraph? Thanks a lot!';
        await gemini.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.value = ${JSON.stringify(original)};
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await gemini.waitFor('document.querySelector(".epc-tip-btn") !== null');
        const trimmed = await gemini.evalJs(`(() => {
          const btn = Array.from(document.querySelectorAll('.epc-tip-btn')).find((b) => b.textContent.includes('Trim'));
          btn.click();
          return document.querySelector('[data-demo-composer]').value;
        })()`);
        assert.ok(!/kindly|thanks/i.test(trimmed), `not trimmed on textarea: ${trimmed}`);

        const undone = await gemini.evalJs(`(() => {
          document.querySelector('.epc-undo-btn').click();
          return document.querySelector('[data-demo-composer]').value;
        })()`);
        assert.strictEqual(undone, original);

        // On a 320 px phone the pill stays 8 px inside the screen (the
        // figure wraps), and its name is what it shows, then the brand, with
        // no space before the comma. With nothing typed, its name is plain.
        await gemini.viewport(320, 640, true);
        await gemini.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.value = '';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await gemini.waitFor('document.querySelector(".epc-pill-text").textContent === "EcoPrompt"');
        assert.strictEqual(await gemini.axName('.epc-pill'), 'EcoPrompt Coach, no estimate yet');
        await gemini.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.value = 'Explain how a heat pump works in detail';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await gemini.waitFor('/minutes|seconds|hours|%/.test(document.querySelector(".epc-pill-text").textContent)');
        await new Promise((r) => setTimeout(r, 300));
        const narrowPill = await gemini.evalJs(`(() => {
          const pill = document.querySelector('.epc-pill');
          const r = pill.getBoundingClientRect();
          return {
            left: r.left, right: r.right, vw: innerWidth,
            shown: [...pill.children].filter((c) => c.getAttribute('aria-hidden') !== 'true' && !c.hidden).map((c) => c.textContent).join(' ')
          };
        })()`);
        const pillName = await gemini.axName('.epc-pill');
        assert.ok(narrowPill.left >= 8 && narrowPill.right <= narrowPill.vw - 8, `pill at ${narrowPill.left}–${narrowPill.right} of ${narrowPill.vw}`);
        assert.match(narrowPill.shown, /^[A-E](–[A-E])? .+ est\.$/);
        assert.strictEqual(pillName, `${narrowPill.shown}, EcoPrompt Coach`);
        assert.doesNotMatch(pillName, / ,/);
      } finally {
        await gemini.close();
      }

      // Each skin's own text reads at 4.5:1 or more at desktop width, where
      // the skin switcher shows: the muted grey, the current skin's link
      // (on the accent) and the active "Eco-pill" badge (the accent as ink).
      for (const skin of ['chatgpt', 'claude', 'gemini', 'grok', 'meta']) {
        const skinPage = await browser.newPage(`http://127.0.0.1:${port}/demo/${skin}.html`);
        try {
          await skinPage.viewport(1280, 900);
          await skinPage.evalJs(payload);
          await skinPage.waitFor('document.querySelector(".demo-ext-pill[data-active=\\"true\\"]") !== null');
          const ink = await skinPage.evalJs(`['.demo-model-tag', '.demo-greeting p', '.demo-disclaimer', '.demo-skin-link', '.demo-ext-pill', '.demo-drawer-sub', '.demo-topbar a']
            .flatMap((sel) => ${CONTRAST_OF}(sel))`);
          assert.ok(ink.some((c) => c.selector === '.demo-skin-link'), `${skin}: the skin switcher shows`);
          for (const c of ink) assert.ok(c.ratio >= 4.5, `${skin}: ${c.selector} "${c.text}" at ${c.ratio.toFixed(2)}:1`);
          // The page keeps its one h1 after the greeting goes with the
          // first message.
          await skinPage.evalJs(`(() => {
            const c = document.querySelector('[data-demo-composer]');
            if (c.tagName === 'TEXTAREA') c.value = 'Hello there'; else c.textContent = 'Hello there';
            c.dispatchEvent(new Event('input', { bubbles: true }));
            document.querySelector('[data-demo-send]').click();
          })()`);
          await skinPage.waitFor('document.querySelector("[data-demo-greeting]") === null && document.querySelector(".demo-msg") !== null');
          const h1s = await skinPage.evalJs(`[...document.querySelectorAll('h1')].map((h) => h.textContent)`);
          const brandName = await skinPage.evalJs(`document.querySelector('.demo-brand').textContent`);
          assert.deepStrictEqual(h1s, [`${brandName} mock chat`], `${skin}: one h1 after a reply`);
        } finally {
          await skinPage.close();
        }
      }

      const claude = await browser.newPage(`http://127.0.0.1:${port}/demo/claude.html`);
      try {
        await claude.evalJs(payload);
        await claude.waitFor('document.querySelector(".epc-pill") && getComputedStyle(document.querySelector(".epc-pill")).display !== "none"');
        await claude.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = 'Write an essay about Rome in 2000 words.';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await claude.waitFor('document.querySelector(".epc-pill-grade").textContent !== "–"');
        await claude.evalJs('document.querySelector(".epc-pill").click()');
        await claude.waitFor('document.querySelector(".epc-tip-btn") !== null');
        const halved = await claude.evalJs(`(() => {
          const btn = Array.from(document.querySelectorAll('.epc-tip-btn')).find((b) => b.textContent.includes('Halve'));
          btn.click();
          return document.querySelector('[data-demo-composer]').innerText.trim();
        })()`);
        assert.strictEqual(halved, 'Write an essay about Rome in 1000 words.');

        // Step 24: Enable Budget Dial (≤100w) -> visibly appends budget on send when unbudgeted!
        await claude.evalJs(`(() => {
          const dialBtn = Array.from(document.querySelectorAll('.epc-dial-btn')).find((b) => b.textContent.includes('100w'));
          dialBtn.click();
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = 'Explain how ocean tides work.';
          c.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('[data-demo-send]').click();
        })()`);
        await claude.waitFor('window.__epcTestBridge.rows().length === 1');
        const dialSent = await claude.evalJs(`({
          userBubble: Array.from(document.querySelectorAll('.demo-msg-user .demo-bubble')).pop().innerText.trim(),
          row: window.__epcTestBridge.rows()[0]
        })`);
        assert.match(dialSent.userBubble, /≤100 words/);
        assert.strictEqual(dialSent.row.flags && dialSent.row.flags.budgetDial, 'brief');

        // Step 31: Unknown newer generation in model picker ("Opus 5.7"; the catalog's newest Opus is 5.6) -> shows "≥" floor grade!
        await claude.evalJs(`(() => {
          const picker = document.querySelector('[data-testid="model-selector-dropdown"]');
          picker.textContent = 'Opus 5.7';
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = 'Summarize the Industrial Revolution.';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await claude.waitFor('document.querySelector(".epc-pill-grade").textContent.startsWith("≥ ")');
        const floorInfo = await claude.evalJs(`(() => {
          if (getComputedStyle(document.querySelector('.epc-card')).display === 'none') {
            document.querySelector('.epc-pill').click();
          }
          return {
            grade: document.querySelector('.epc-pill-grade').textContent,
            title: document.querySelector('.epc-card-title').textContent
          };
        })()`);
        assert.match(floorInfo.grade, /^≥ [A-E]$/);
        assert.match(floorInfo.title, /isn't in catalog yet: showing at least/);

        // Step 28 + Step 44: Savings ledger recorded budget_dial action & Escape dismisses card with aria-expanded="false"!
        const extA11yAndLedger = await claude.evalJs(`(() => {
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const ledger = window.__epcTestBridge.localStore['ledger:savings'];
          return {
            cardHidden: document.querySelector('.epc-card').hidden,
            expanded: document.querySelector('.epc-pill').getAttribute('aria-expanded'),
            ledgerEvents: ledger ? ledger.events : []
          };
        })()`);
        assert.strictEqual(extA11yAndLedger.cardHidden, true);
        assert.strictEqual(extA11yAndLedger.expanded, 'false');
        assert.ok(extA11yAndLedger.ledgerEvents.some((e) => e.kind === 'budget_dial' && e.savedWh > 0));
      } finally {
        await claude.close();
      }

      // meta.ai's Instant on Muse Spark 1.3, a model the catalog estimates
      // with thinking always on: the pill prices its default, as the web
      // and popup would, and the card says what it priced.
      const meta = await browser.newPage(`http://127.0.0.1:${port}/demo/meta.html`);
      try {
        await meta.evalJs(payload);
        await meta.waitFor('document.querySelector(".epc-pill") && getComputedStyle(document.querySelector(".epc-pill")).display !== "none"');
        await meta.evalJs(`(() => {
          const c = document.querySelector('[data-demo-composer]');
          c.textContent = 'Explain how a heat pump works';
          c.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await meta.waitFor('document.querySelector(".epc-pill-grade").textContent !== "–"');
        await meta.evalJs('document.querySelector(".epc-pill").click()');
        await meta.waitFor('document.querySelector(".epc-card-title") !== null');
        const read = `(() => ({ title: document.querySelector('.epc-card-title').textContent, grade: document.querySelector('.epc-card-grade').textContent, pill: document.querySelector('.epc-pill-text').textContent }))()`;
        const instant = await meta.evalJs(read);
        await meta.evalJs('document.querySelector("[data-testid=model-mode-picker]").click()');
        await meta.waitFor('/Thinking/.test(document.querySelector("[data-testid=model-mode-picker]").textContent) && !/Instant read/.test(document.querySelector(".epc-card-title").textContent)');
        const thinking = await meta.evalJs(read);
        assert.match(instant.title, /^Muse Spark 1\.3 \(mode detected on page\) · Instant read on page, priced with thinking \(errs high\) · /);
        assert.strictEqual(instant.grade, thinking.grade, 'Instant prices as Muse Spark 1.3 is estimated: with thinking');
        assert.strictEqual(instant.pill, thinking.pill);
      } finally {
        await meta.close();
      }
    });

    await run('Web app: Coach + PWA Share Target + A11y + Simulated-run spread + PNG Recap + SVG Eco-Labels + Team Rollup', async () => {
      // The estimates didn't load: the error card, the page's own text in
      // one column, and "Try again" fetching the bundle afresh once it's back.
      bundleMissing = true;
      try {
        const broken = await browser.newPage(`http://127.0.0.1:${port}/index.html#get-it`);
        try {
          await broken.viewport(1280, 900);
          await broken.waitFor('!document.getElementById("app-error").classList.contains("hidden")');
          const down = await broken.evalJs(`(() => ({
            missing: document.documentElement.classList.contains('engine-missing'),
            heroColumns: getComputedStyle(document.querySelector('.hero-inner')).gridTemplateColumns.split(' ').length
          }))()`);
          assert.deepStrictEqual(down, { missing: true, heroColumns: 1 });
          bundleMissing = false;
          await broken.evalJs('document.getElementById("retry-load").click()');
          await broken.waitFor('document.getElementById("model-select").options.length > 10 && !document.documentElement.classList.contains("engine-missing")');
          assert.strictEqual(await broken.evalJs('document.getElementById("app-error").classList.contains("hidden")'), true);
          // It starts where a normal load does: on the default model.
          assert.strictEqual(await broken.evalJs('document.getElementById("model-select").value'), core.DEFAULT_MODEL_ID);
        } finally {
          await broken.close();
        }
      } finally {
        bundleMissing = false;
      }

      // A shared link survives a reload (or a phone restoring the tab): it
      // stays in the address bar and opens again.
      const sharedHash = '#share?p=' + encodeURIComponent('Explain black holes') + '&m=claude-opus-5-6&e=high';
      const shared = await browser.newPage(`http://127.0.0.1:${port}/index.html${sharedHash}`);
      try {
        const opened = `(() => ({
          prompt: document.getElementById('prompt-input').value,
          model: document.getElementById('model-select').value,
          effort: (document.querySelector('#reasoning-control [aria-checked="true"]') || {}).dataset.effort,
          hash: location.hash
        }))()`;
        const ready = 'document.getElementById("prompt-input").value === "Explain black holes"';
        await shared.waitFor(ready);
        const want = { prompt: 'Explain black holes', model: 'claude-opus-5-6', effort: 'high', hash: sharedHash };
        assert.deepStrictEqual(await shared.evalJs(opened), want);
        await shared.reload();
        await shared.waitFor(ready);
        assert.deepStrictEqual(await shared.evalJs(opened), want, 'a reload opens the link again');
        // Once the prompt is edited the address says #coach, so copying it
        // never shares the link's original as the edit; the entry keeps the
        // link, so a reload still opens it.
        const edited = await shared.evalJs(`new Promise((resolve) => {
          const input = document.getElementById('prompt-input');
          input.value = 'My edited prompt';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => resolve({ hash: location.hash, kept: history.state && history.state.openedShare }), 500);
        })`);
        assert.deepStrictEqual(edited, { hash: '#coach', kept: sharedHash });
        await shared.reload();
        await shared.waitFor(ready);
        assert.deepStrictEqual(await shared.evalJs(opened), want, 'a reload of the edited entry opens the link again');
        // A new effort counts as an edit too; pasting the same link again
        // then opens it.
        const pasted = await shared.evalJs(`new Promise((resolve) => {
          document.querySelector('#reasoning-control button[data-effort="low"]').click();
          setTimeout(() => {
            const before = location.hash;
            location.href = ${JSON.stringify(sharedHash)};
            setTimeout(() => resolve({
              before,
              prompt: document.getElementById('prompt-input').value,
              effort: (document.querySelector('#reasoning-control [aria-checked="true"]') || {}).dataset.effort,
              hash: location.hash
            }), 400);
          }, 300);
        })`);
        assert.deepStrictEqual(pasted, { before: '#coach', prompt: 'Explain black holes', effort: 'high', hash: sharedHash });
      } finally {
        await shared.close();
      }

      // A level carried from another model travels with the link: High
      // tapped on Claude Opus 5.6, then Claude Fable 5.2 (where High is the
      // default) and a prompt. The receiver's Compare effort line, model
      // tip and its saving are the sender's.
      const readCarry = `(() => ({
        model: document.getElementById('model-select').value,
        effort: (document.querySelector('#reasoning-control [aria-checked="true"]') || {}).dataset.effort,
        context: document.getElementById('compare-context-env').textContent,
        tip: [...document.querySelectorAll('#tips-list .tip-action')].map((b) => b.textContent).find((t) => /Switch to /.test(t)) || null
      }))()`;
      const sender = await browser.newPage(`http://127.0.0.1:${port}/index.html#coach`);
      let carryLink;
      let sent;
      try {
        await sender.waitFor('document.getElementById("model-select").options.length > 5');
        carryLink = await sender.evalJs(`new Promise((resolve) => {
          Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } });
          const sel = document.getElementById('model-select');
          const pick = (id) => { sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true })); };
          pick('claude-opus-5-6');
          document.querySelector('#reasoning-control button[data-effort="high"]').click();
          pick('claude-fable-5-2');
          const input = document.getElementById('prompt-input');
          input.value = 'What is the capital of France and why is it historically important?';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => {
            document.getElementById('share-link-btn').click();
            setTimeout(() => resolve(window.__copied), 200);
          }, 400);
        })`);
        sent = await sender.evalJs(readCarry);
        // A saved prompt keeps the carried level too: saved, then the coach
        // moved elsewhere, then opened from the library, it reads as saved.
        const reopened = await sender.evalJs(`new Promise((resolve) => {
          document.getElementById('save-library-btn').click();
          document.getElementById('save-title-input').value = 'Carried High';
          document.getElementById('save-modal-confirm').click();
          const sel = document.getElementById('model-select');
          sel.value = 'gpt-6.2-sol';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          document.querySelector('#reasoning-control button[data-default="true"]').click();
          const card = [...document.querySelectorAll('.library-item')].find((c) => c.querySelector('.library-item-title').textContent === 'Carried High');
          [...card.querySelectorAll('button')].find((b) => b.textContent === 'Open in coach').click();
          setTimeout(() => resolve(${readCarry}), 400);
        })`);
        assert.deepStrictEqual(reopened, sent, 'a saved prompt reopens with the Compare and tip it was saved with');
      } finally {
        await sender.close();
      }
      assert.match(sent.context, /High effort where offered, else each model's default$/);
      assert.match(sent.tip || '', /^🔁 Switch to .+ \(at least \d+% less\)$/);
      assert.match(carryLink, /#share\?.*&c=high/);
      assert.doesNotMatch(carryLink, /[?&]e=/, "High is Fable's default: e stays out, as before");
      const receiver = await browser.newPage(carryLink);
      try {
        await receiver.waitFor('document.getElementById("prompt-input").value.startsWith("What is the capital")');
        await new Promise((r) => setTimeout(r, 300));
        assert.deepStrictEqual(await receiver.evalJs(readCarry), sent, 'the receiver sees what the sender saw');
      } finally {
        await receiver.close();
      }
      // A link with only e opens as it always has: High on Fable is its
      // default, so nothing is carried.
      const oldLink = await browser.newPage(`http://127.0.0.1:${port}/index.html#share?p=${encodeURIComponent('Explain black holes')}&m=claude-fable-5-2&e=high`);
      try {
        await oldLink.waitFor('document.getElementById("prompt-input").value === "Explain black holes"');
        const old = await oldLink.evalJs(readCarry);
        assert.strictEqual(old.effort, 'high');
        assert.match(old.context, /each model at its default effort$/);
      } finally {
        await oldLink.close();
      }

      // Step 38: PWA Share Target GET query params pre-fill Coach!
      const page = await browser.newPage(`http://127.0.0.1:${port}/index.html?text=How+many+km+is+26.2+miles%3F`);
      try {
        await page.waitFor('!document.getElementById("instant-banner").classList.contains("hidden")');
        const sharedVal = await page.evalJs('document.getElementById("prompt-input").value');
        assert.strictEqual(sharedVal, 'How many km is 26.2 miles?');
        const instantAns = await page.evalJs('document.getElementById("instant-answer").textContent');
        assert.match(instantAns, /42\.16 km/);
        // An answer from the offline solver: the badge and the pill say
        // 0 Wh, and the model's estimate folds into one line that opens the
        // details.
        const instantView = await page.evalJs(`(() => {
          const shown = (id) => !!document.getElementById(id).offsetParent;
          const metricsShown = () => !!document.querySelector('.metric-cards').offsetParent;
          const out = {
            grade: document.getElementById('grade-letter').textContent,
            caption: document.getElementById('grade-caption').textContent,
            headline: document.getElementById('grade-headline').textContent,
            fold: document.getElementById('instant-fold-text').textContent,
            pill: document.getElementById('sticky-text').textContent,
            chipsShown: shown('grade-chips'),
            metricsFolded: !metricsShown()
          };
          document.getElementById('instant-fold-btn').click();
          out.metricsOpened = metricsShown();
          out.expanded = document.getElementById('instant-fold-btn').getAttribute('aria-expanded');
          document.getElementById('instant-fold-btn').click();
          return out;
        })()`);
        assert.strictEqual(instantView.grade, 'A');
        assert.strictEqual(instantView.caption, '0 Wh');
        assert.strictEqual(instantView.headline, '0 Wh: answered on this device');
        assert.match(instantView.fold, /^If you asked GPT-6\.2 Sol instead: most likely about [\d.]+ Wh \(.+Wh\)\.$/);
        assert.match(instantView.pill, /^0 Wh/);
        assert.strictEqual(instantView.chipsShown, false);
        assert.strictEqual(instantView.metricsFolded, true);
        assert.strictEqual(instantView.metricsOpened, true);
        assert.strictEqual(instantView.expanded, 'true');
        // An answer with no tips says why, under the tips heading.
        await page.evalJs(`(() => {
          const input = document.getElementById('prompt-input');
          input.value = '12% of 250';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('!document.getElementById("tips-empty").classList.contains("hidden")');
        assert.strictEqual(await page.evalJs('document.querySelectorAll("#tips-list .tip").length'), 0);
        assert.match(await page.evalJs('document.getElementById("tips-empty").textContent'), /^Nothing to shrink: this was answered on your device/);
        await page.evalJs(`(() => {
          const input = document.getElementById('prompt-input');
          input.value = 'How many km is 26.2 miles?';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('document.getElementById("tips-empty").classList.contains("hidden")');
        const whyDist = await page.evalJs('document.getElementById("why-distribution").textContent');
        assert.match(whyDist, /^Spread across simulated runs \(10th–90th percentile\): .*headline range/);
        assert.doesNotMatch(whyDist, /QMC/);

        // Step 44 + Step 46: Skip link, carousel pause toggle, arrow-key radiogroup, and <canvas> PNG recap card!
        const a11yAndPng = await page.evalJs(`(() => {
          const skipHref = document.querySelector('.skip-link').getAttribute('href');
          const pauseBtn = document.getElementById('demo-pause-btn');
          const beforePaused = pauseBtn.getAttribute('aria-pressed');
          pauseBtn.click();
          const afterPaused = pauseBtn.getAttribute('aria-pressed');
          const rg = document.getElementById('reasoning-control');
          const order = [...rg.querySelectorAll('[data-effort]')].map((b) => b.dataset.effort);
          const before = rg.querySelector('[aria-checked="true"]').dataset.effort;
          rg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
          const activeEffort = rg.querySelector('[aria-checked="true"]').dataset.effort;
          const expectedEffort = order[(order.indexOf(before) + 1) % order.length];
          const canvas = document.createElement('canvas');
          const pngUrl = window.EcoPromptCore.drawRecapCard(canvas, {
            title: 'E2E Recap Test',
            queries: 12,
            energyPrimary: '1 phone charge',
            energySecondary: '15.0 Wh'
          });
          return { skipHref, beforePaused, afterPaused, activeEffort, expectedEffort, pngPrefix: pngUrl.slice(0, 22) };
        })()`);
        // The hero's facts open with a measured anchor in familiar names, and
        // the card holds its tallest fact's height so rotating never moves
        // the page below it.
        const heroFacts = await page.evalJs(`(() => {
          const dots = [...document.querySelectorAll('#demo-dots button')];
          const card = document.getElementById('demo-strip');
          const texts = [];
          const heights = new Set();
          for (const d of dots) {
            d.click();
            texts.push(document.getElementById('demo-fact-text').textContent);
            heights.add(Math.round(card.getBoundingClientRect().height));
          }
          return { texts, heights: heights.size, title: document.title, h1: document.querySelector('h1').textContent };
        })()`);
        assert.match(heroFacts.texts[0], /^A typical ChatGPT question: [\d.]+ Wh \(OpenAI's measured median, /);
        assert.ok(heroFacts.texts.some((t) => /^A typical Gemini prompt: /.test(t)), heroFacts.texts.join(' | '));
        assert.strictEqual(heroFacts.heights, 1, 'every fact leaves the card the same height');
        assert.strictEqual(heroFacts.h1, 'See the energy, water and carbon behind every AI prompt.');
        assert.ok(heroFacts.title.endsWith(heroFacts.h1.replace(/\.$/, '')), heroFacts.title);

        // Library (personal, actionable) comes before the long Models list,
        // in the page, the nav and the scroll-spy alike.
        const order = await page.evalJs(`(() => ({
          sections: [...document.querySelectorAll('main > section')].map((s) => s.id),
          nav: [...document.querySelectorAll('#nav-links a[data-nav-section]')].map((a) => a.dataset.navSection)
        }))()`);
        assert.deepStrictEqual(order.nav, order.sections.filter((id) => id !== 'hero'));
        assert.ok(order.sections.indexOf('library') < order.sections.indexOf('models'), order.sections.join(','));

        // "Use it where you work": the hero's second button leads there, the
        // MCP snippet is valid JSON that starts the repo's real server, and
        // all five MCP tools are named.
        const getIt = await page.evalJs(`(() => ({
          heroCta: document.querySelector('.hero-ctas .btn-secondary').getAttribute('href'),
          config: document.getElementById('get-mcp-config').textContent,
          text: document.getElementById('get-it').textContent,
          copyButtons: document.querySelectorAll('#get-it button[data-copy-target]').length
        }))()`);
        assert.strictEqual(getIt.heroCta, '#get-it');
        const mcp = JSON.parse(getIt.config).mcpServers.ecoprompt;
        assert.strictEqual(mcp.command, 'node');
        assert.match(mcp.args[0], /\/packages\/mcp\/src\/server\.js$/);
        assert.ok(fs.existsSync(path.join(root, 'packages', 'mcp', 'src', 'server.js')));
        const { TOOLS: mcpTools } = require(path.join(root, 'packages', 'mcp', 'src', 'server.js'));
        assert.strictEqual(mcpTools.length, 5);
        for (const { name } of mcpTools) {
          assert.ok(getIt.text.includes(name), `Get it names the MCP tool ${name}`);
        }
        assert.strictEqual(getIt.copyButtons, 4);

        assert.strictEqual(a11yAndPng.skipHref, '#coach');
        assert.notStrictEqual(a11yAndPng.beforePaused, a11yAndPng.afterPaused);
        // ArrowRight moves to the next effort after the default, in the provider's order.
        assert.strictEqual(a11yAndPng.activeEffort, a11yAndPng.expectedEffort);
        assert.notStrictEqual(a11yAndPng.expectedEffort, undefined);
        assert.strictEqual(a11yAndPng.pngPrefix, 'data:image/png;base64,');

        await page.evalJs(`(() => {
          const input = document.getElementById('prompt-input');
          input.value = 'Generate image of a mountain lake at dawn in watercolor style.';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('document.getElementById("instant-banner").classList.contains("hidden")');
        const taskLabel = await page.evalJs('document.getElementById("prompt-task-type").textContent');
        assert.match(taskLabel, /Image generation/);

        // One effort rule, shown: before any pick the segment marked default
        // is the checked one, and tapping it changes neither the grade nor
        // the range. A model that can switch thinking off but has no
        // catalog default starts at Auto; a level then prices that level.
        const effortDefault = await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          const pick = (id) => { sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true })); };
          const read = () => document.getElementById('grade-letter').textContent + ' | ' + document.getElementById('grade-detail').textContent;
          const checked = () => document.querySelector('#reasoning-control [aria-checked="true"]');
          // A level picked earlier carries across models (the carry rule):
          // tapping the default clears it, so the next model starts unpicked.
          document.querySelector('#reasoning-control button[data-default="true"]').click();
          pick(window.EcoPromptCore.DEFAULT_MODEL_ID);
          const def = document.querySelector('#reasoning-control button[data-default="true"]');
          const out = { label: def.textContent, defaultChecked: checked() === def, before: read() };
          def.click();
          out.after = read();
          out.stillChecked = checked().dataset.effort === def.dataset.effort;
          const auto = [...sel.options].map((o) => o.value).find((id) => {
            pick(id);
            return !!document.querySelector('#reasoning-control button[data-effort="auto"]');
          });
          if (auto) {
            out.autoChecked = checked().dataset.effort;
            out.autoBefore = read();
            const level = [...document.querySelectorAll('#reasoning-control button[data-effort]')].find((b) => b.dataset.effort !== 'auto' && b.dataset.effort !== 'none');
            level.click();
            out.levelPriced = read();
            document.querySelector('#reasoning-control button[data-effort="auto"]').click();
            out.autoAgain = read();
          }
          pick(window.EcoPromptCore.DEFAULT_MODEL_ID);
          return out;
        })()`);
        // The model list: name and the grades a short query spans, short
        // enough to show in the closed select; under it, the selected
        // model's likeliest grade and the other end of its range.
        const optionText = await page.evalJs(`[...document.querySelectorAll('#model-select option')].map((o) => o.textContent)`);
        assert.ok(optionText.every((t) => / · [A-E](–[A-E])?$/.test(t)), optionText.join(' | '));
        const gradeNote = await page.evalJs(`(() => {
          const s = document.getElementById('model-select');
          const cs = getComputedStyle(s);
          const c = document.createElement('canvas').getContext('2d');
          c.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          const room = s.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 22;
          return {
            note: document.getElementById('model-grade-note').textContent.trim(),
            hidden: document.getElementById('model-grade-note').classList.contains('hidden'),
            clipped: [...s.options].map((o) => o.textContent).filter((t) => c.measureText(t).width > room)
          };
        })()`);
        assert.strictEqual(gradeNote.hidden, false);
        assert.match(gradeNote.note, /^[A-E](–[A-E])? (At a short query|Most likely [A-E] at a short query, (up to|from) [A-E])$/);
        assert.deepStrictEqual(gradeNote.clipped, [], 'every option fits the closed select');
        assert.match(effortDefault.label, / · default/);
        assert.strictEqual(effortDefault.defaultChecked, true);
        assert.strictEqual(effortDefault.after, effortDefault.before, 'tapping the default effort leaves the grade and range as they were');
        assert.strictEqual(effortDefault.stillChecked, true);
        if (effortDefault.autoBefore) {
          assert.strictEqual(effortDefault.autoChecked, 'auto');
          assert.notStrictEqual(effortDefault.levelPriced, effortDefault.autoBefore);
          assert.strictEqual(effortDefault.autoAgain, effortDefault.autoBefore);
        }

        // Tapping the default segment changes the tips no more than the
        // numbers: it reads as no pick. And a model switch from a tip leaves
        // one segment checked and reachable by Tab, the level the new model
        // is priced at (its own default when it lacks the old level).
        const effortSwitch = await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          const pick = (id) => { sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true })); };
          const input = document.getElementById('prompt-input');
          const setPrompt = (t) => { input.value = t; input.dispatchEvent(new Event('input', { bubbles: true })); };
          const tips = () => [...document.querySelectorAll('#tips-list .tip')].map((t) => t.dataset.kind + ':' + t.textContent).join(' || ');
          const checked = () => [...document.querySelectorAll('#reasoning-control [aria-checked="true"]')];
          const seg = (level) => document.querySelector('#reasoning-control button[data-effort="' + level + '"]');
          return new Promise((resolve) => {
            pick('gpt-6.2-sol');
            setPrompt('Can you help me plan a 5 day trip to Lisbon? I like food, history and walking.');
            setTimeout(() => {
              const out = { tipsBefore: tips() };
              document.querySelector('#reasoning-control button[data-default="true"]').click();
              out.tipsAfter = tips();
              // Only the effort changes: the energy card keeps its thing.
              const thing = () => document.getElementById('energy-primary').textContent.replace(/^about /, '').replace(/^[\\d.,–]+ (seconds?|minutes?|hours?|days?) of /, '');
              out.thingBefore = thing();
              seg('high').click();
              out.thingAfter = thing();
              document.querySelector('#reasoning-control button[data-default="true"]').click();
              pick('claude-opus-5-6');
              setPrompt('Write a detailed 2000 word essay on the history of the Roman Empire, from its founding to its fall.');
              setTimeout(() => {
                const top = [...(seg('xhigh') ? ['xhigh'] : []), ...(seg('max') ? ['max'] : [])][0];
                if (top) seg(top).click();
                out.picked = top || null;
                const btn = document.querySelector('#tips-list .tip[data-kind="model"] .tip-action');
                out.hadSwitch = !!btn;
                if (btn) btn.click();
                const now = window.EcoPromptCore;
                out.model = sel.value;
                const on = checked();
                out.checkedCount = on.length;
                out.checkedTab = on.length ? on[0].tabIndex : null;
                out.checkedEffort = on.length ? on[0].dataset.effort : null;
                out.checkedLabel = on.length ? on[0].firstChild.textContent : null;
                out.offered = [...document.querySelectorAll('#reasoning-control button[data-effort]')].map((b) => b.dataset.effort);
                out.why = document.getElementById('why-thinking').textContent;
                out.defaultLevel = (now.effortOptions(now.createBundledEngine().engine.getModel(sel.value)).find((o) => o.isDefault) || {}).label || null;
                pick(now.DEFAULT_MODEL_ID);
                resolve(out);
              }, 400);
            }, 400);
          });
        })()`);
        assert.strictEqual(effortSwitch.tipsAfter, effortSwitch.tipsBefore, 'tapping the default effort leaves the tips as they were');
        assert.strictEqual(effortSwitch.thingAfter, effortSwitch.thingBefore, 'a new effort keeps the energy card in the same everyday thing');
        assert.ok(effortSwitch.hadSwitch, 'a model tip to click');
        assert.notStrictEqual(effortSwitch.model, 'claude-opus-5-6');
        assert.strictEqual(effortSwitch.checkedCount, 1, `one checked segment of ${effortSwitch.offered}`);
        assert.strictEqual(effortSwitch.checkedTab, 0);
        assert.ok(effortSwitch.offered.includes(effortSwitch.checkedEffort));
        // The drawer prices the checked level, in the provider's word.
        if (effortSwitch.why && effortSwitch.checkedEffort !== 'auto') {
          assert.ok(effortSwitch.why.startsWith(`Reasoning effort ${effortSwitch.checkedLabel}`), `${effortSwitch.why} vs ${effortSwitch.checkedLabel}`);
        }

        // The carry rule, from the model select: a picked level stays where
        // the new model offers it, else the new model is at its default, and
        // the pick outlives a model without it. The select's grades and
        // Compare price every model the same way. Tapping a default clears it.
        const carry = await page.evalJs(`new Promise((resolve) => {
          const sel = document.getElementById('model-select');
          const pick = (id) => { sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true })); };
          const on = () => document.querySelector('#reasoning-control [aria-checked="true"]').dataset.effort;
          const label = (id) => [...sel.options].find((o) => o.value === id).textContent;
          const core = window.EcoPromptCore;
          const engine = core.createBundledEngine().engine;
          const grade = (id, effort) => core.quickGrades(engine, [{ id }], { effort })[id].gradeText;
          const out = {};
          pick('claude-opus-5-6');
          document.querySelector('#reasoning-control button[data-effort="max"]').click();
          pick('claude-haiku-5-5');
          out.haiku = on();
          pick('gemma-4-26b-a4b');
          out.gemma = on();
          out.gemmaDefault = document.querySelector('#reasoning-control button[data-default="true"]').dataset.effort;
          out.context = document.getElementById('compare-context-env').textContent;
          out.sonnetLabel = label('claude-sonnet-5-6');
          out.sonnetAtMax = 'Claude Sonnet 5.6 · ' + grade('claude-sonnet-5-6', 'max');
          out.gemmaLabel = label('gemma-4-26b-a4b');
          out.gemmaAtDefault = 'Gemma 4 26B-A4B · ' + grade('gemma-4-26b-a4b', undefined);
          pick('claude-sonnet-5-6');
          out.sonnet = on();
          document.querySelector('#reasoning-control button[data-default="true"]').click();
          out.contextCleared = document.getElementById('compare-context-env').textContent;
          pick('claude-opus-5-6');
          out.opusAfterClear = on();
          // Space or Enter on a segment (here: focus, then activate) can
          // rebuild the control; focus stays on the segment now checked.
          const focusTap = (level) => {
            const b = document.querySelector('#reasoning-control button[data-effort="' + level + '"]');
            b.focus();
            b.click();
            const a = document.activeElement;
            return !!a && !!a.closest('#reasoning-control') && a.getAttribute('aria-checked') === 'true';
          };
          out.defaultFocus = focusTap(out.opusAfterClear);
          // Tapping the segment already checked is no new pick: High picked
          // on Opus, then Claude Fable 5.2 (High is its default) with High
          // tapped again, still carries High to Haiku.
          document.querySelector('#reasoning-control button[data-effort="high"]').click();
          pick('claude-fable-5-2');
          out.fableChecked = on();
          document.querySelector('#reasoning-control button[data-effort="high"]').click();
          out.fableContext = document.getElementById('compare-context-env').textContent;
          pick('claude-haiku-5-5');
          out.haikuAfterRetap = on();
          // A default that only stands in for the carried level clears it:
          // Max picked on Opus, carried to Grok 4.7 (no Max), where Expert,
          // its default, is checked; tapping Expert drops the pick.
          pick('claude-opus-5-6');
          document.querySelector('#reasoning-control button[data-effort="max"]').click();
          pick('grok-4.7');
          out.grokStandIn = on();
          out.grokStandInContext = document.getElementById('compare-context-env').textContent;
          out.standInFocus = focusTap(out.grokStandIn);
          out.grokStandInCleared = document.getElementById('compare-context-env').textContent;
          pick('claude-opus-5-6');
          out.opusAfterStandIn = on();
          // Grok's Fast is its Low: Compare names the shared level, the
          // one the other rows are priced at, and Grok's word for it.
          pick('grok-4.7');
          document.querySelector('#reasoning-control button[data-effort="low"]').click();
          out.grokContext = document.getElementById('compare-context-env').textContent;
          document.querySelector('#reasoning-control button[data-default="true"]').click();
          pick(core.DEFAULT_MODEL_ID);
          setTimeout(() => resolve(out), 50);
        })`);
        assert.strictEqual(carry.haiku, 'max', 'Haiku offers Max: the pick stays');
        assert.strictEqual(carry.gemma, carry.gemmaDefault, 'Gemma has no Max: its default');
        assert.strictEqual(carry.sonnet, 'max', 'the pick outlives a model without it');
        assert.match(carry.context, /Max effort where offered, else each model's default$/);
        assert.strictEqual(carry.sonnetLabel, carry.sonnetAtMax, "the select's grade is the one picking the model gives");
        assert.strictEqual(carry.gemmaLabel, carry.gemmaAtDefault);
        assert.match(carry.contextCleared, /each model at its default effort$/);
        assert.strictEqual(carry.opusAfterClear, 'standard', "tapping a default clears the pick: Opus at its default");
        assert.strictEqual(carry.defaultFocus, true, 'activating the checked default keeps focus on the control');
        assert.strictEqual(carry.standInFocus, true, 'activating a stand-in default keeps focus on the control');
        assert.strictEqual(carry.fableChecked, 'high');
        assert.match(carry.fableContext, /High effort where offered, else each model's default$/, 'tapping the checked segment keeps the pick');
        assert.strictEqual(carry.haikuAfterRetap, 'high');
        assert.strictEqual(carry.grokStandIn, 'high', "Grok has no Max: its default, Expert, stands in");
        assert.match(carry.grokStandInContext, /Max effort where offered, else each model's default$/);
        assert.match(carry.grokStandInCleared, /each model at its default effort$/, 'tapping a stand-in default clears the carried pick');
        assert.strictEqual(carry.opusAfterStandIn, 'standard', 'the cleared pick does not come back on Opus');
        assert.match(carry.grokContext, /· Low effort \(Fast on Grok 4\.7\) where offered, else each model's default$/);

        // The headline leads with the likeliest figure and keeps the full
        // range under it; the A–E strip fills the grades the estimate spans
        // and marks the provider's measured median; the badge opens what the
        // grades mean.
        const headline = await page.evalJs(`(() => {
          const badge = document.getElementById('grade-badge');
          badge.click();
          const opened = badge.getAttribute('aria-expanded') === 'true' && !document.getElementById('grade-explain').classList.contains('hidden');
          badge.click();
          return {
            headline: document.getElementById('grade-headline').textContent,
            detail: document.getElementById('grade-detail').textContent,
            grade: document.getElementById('grade-letter').textContent,
            filled: [...document.querySelectorAll('#grade-strip .is-spanned')].map((c) => c.dataset.cell).join(''),
            median: [...document.querySelectorAll('#grade-strip .is-median')].map((c) => c.dataset.cell).join(''),
            opened,
            closed: badge.getAttribute('aria-expanded') === 'false' && document.getElementById('grade-explain').classList.contains('hidden')
          };
        })()`);
        assert.match(headline.headline, /^Most likely about [\d.]+ k?Wh per query$/);
        assert.match(headline.detail, /^Full range: .+–.+Wh$/);
        assert.strictEqual(headline.filled[0], headline.grade[0]);
        assert.strictEqual(headline.filled.slice(-1), headline.grade.slice(-1));
        assert.strictEqual(headline.median, 'A', "OpenAI's measured median (0.33 Wh) is marked at grade A");
        assert.ok(headline.opened && headline.closed, 'the badge opens and closes the grade bands');

        // The estimate chips are toggletips a keyboard or a tap can open:
        // each shows why, with a link to the methodology; Escape closes it.
        const chipTip = await page.evalJs(`(() => {
          const chips = [...document.querySelectorAll('#grade-chips button.info-chip')];
          const note = chips.find((c) => c.dataset.kind === 'likely-high');
          const tip = document.getElementById('estimate-tip');
          note.focus();
          note.click();
          const open = { expanded: note.getAttribute('aria-expanded'), text: document.getElementById('estimate-tip-text').textContent, shown: !tip.classList.contains('hidden') };
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          return {
            count: chips.length, labels: chips.map((c) => c.textContent), open,
            link: document.getElementById('estimate-tip-link').getAttribute('href'),
            closed: tip.classList.contains('hidden') && note.getAttribute('aria-expanded') === 'false',
            focusBack: document.activeElement === note
          };
        })()`);
        assert.strictEqual(chipTip.count, 2);
        assert.deepStrictEqual(chipTip.labels, ['Estimate · from similar models', 'Probably an overestimate']);
        assert.strictEqual(chipTip.open.expanded, 'true');
        assert.strictEqual(chipTip.open.shown, true);
        assert.match(chipTip.open.text, /2025 hardware; newer hardware likely costs less/);
        assert.strictEqual(chipTip.link, '#methodology');
        assert.strictEqual(chipTip.closed, true);
        assert.strictEqual(chipTip.focusBack, true);

        // What the provider measured: shown beside an OpenAI estimate (the
        // default model), with both ticks and the estimate's band placed on
        // the scale; gone for a model no provider measurement covers.
        const measured = await page.evalJs(`(() => {
          const card = document.getElementById('measured-card');
          const shown = !card.classList.contains('hidden');
          const headline = document.getElementById('measured-headline').textContent;
          const band = document.getElementById('measured-band').style.width;
          const p90Shown = !document.getElementById('measured-tick-p90').classList.contains('hidden');
          const whyMeasured = document.getElementById('why-measured').textContent;
          const carbon = document.getElementById('carbon-detail').textContent;
          const verdictLink = document.getElementById('grade-verdict-link');
          const verdict = { text: verdictLink.textContent, href: verdictLink.getAttribute('href') };
          const cardFirst = !!(card.compareDocumentPosition(document.querySelector('.metric-cards')) & Node.DOCUMENT_POSITION_FOLLOWING);
          const sel = document.getElementById('model-select');
          sel.value = 'claude-sonnet-5-6';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          const hiddenForClaude = card.classList.contains('hidden') && document.getElementById('grade-verdict').classList.contains('hidden');
          return { shown, headline, band, p90Shown, whyMeasured, carbon, verdict, cardFirst, hiddenForClaude };
        })()`);
        assert.strictEqual(measured.shown, true);
        assert.match(measured.headline, /OpenAI measured its own ChatGPT and Codex queries \(July 2026\): median 0\.33 Wh/);
        assert.match(measured.band, /%$/);
        assert.strictEqual(measured.p90Shown, true);
        assert.match(measured.whyMeasured, /OpenAI measured/);
        assert.match(measured.carbon, /OpenAI measured for its own fleet/);
        // Its verdict sits under the grade and links to the card, which comes
        // before the metric cards.
        assert.match(measured.verdict.text, /^OpenAI's measured median: 0\.33 Wh · /);
        assert.strictEqual(measured.verdict.href, '#measured-card');
        assert.strictEqual(measured.cardFirst, true);
        assert.strictEqual(measured.hiddenForClaude, true);

        // One effort rule: a prompt saved with an explicit thinking level on a
        // model with a thinking switch (GPT-6.2 Sol at High) shows the same
        // grade in its library card as in the coach.
        const saved = await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          sel.value = 'gpt-6.2-sol';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          const input = document.getElementById('prompt-input');
          input.value = 'Explain how a heat pump moves heat from cold air into a warm house.';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('#reasoning-control button[data-effort="high"]').click();
          return true;
        })()`);
        assert.strictEqual(saved, true);
        await page.waitFor('document.querySelector("#reasoning-control button[data-effort=\\"high\\"]").getAttribute("aria-checked") === "true"');
        await new Promise((r) => setTimeout(r, 400));
        // The save dialog is a native modal: the page behind it is inert, the
        // default title stops at a word boundary, and closing it returns
        // focus to the Save button.
        const dialog = await page.evalJs(`(() => {
          document.getElementById('save-library-btn').click();
          const d = document.getElementById('save-modal');
          const out = { modal: d.matches(':modal'), title: document.getElementById('save-title-input').value };
          document.getElementById('save-modal-cancel').click();
          out.closed = !d.open;
          out.focus = document.activeElement && document.activeElement.id;
          return out;
        })()`);
        assert.strictEqual(dialog.modal, true);
        assert.match(dialog.title, /^Explain how a heat pump moves heat from cold air into a( warm)?…$/);
        assert.strictEqual(dialog.closed, true);
        assert.strictEqual(dialog.focus, 'save-library-btn');

        const roundTrip = await page.evalJs(`(() => {
          const coachGrade = document.getElementById('grade-letter').textContent;
          document.getElementById('save-library-btn').click();
          document.getElementById('save-title-input').value = 'Heat pump (high effort)';
          document.getElementById('save-modal-confirm').click();
          const cards = [...document.querySelectorAll('.library-item')];
          const card = cards.find((c) => c.querySelector('.library-item-title').textContent === 'Heat pump (high effort)');
          return { coachGrade, libraryGrade: card ? card.querySelector('.grade-pill').textContent : null };
        })()`);
        assert.ok(roundTrip.libraryGrade, 'saved prompt appears in the library');
        assert.strictEqual(roundTrip.libraryGrade, roundTrip.coachGrade,
          `library card grade ${roundTrip.libraryGrade} matches the coach's ${roundTrip.coachGrade}`);

        // The save toast's View goes to the library; the coach's "Compare
        // this prompt" puts Compare back on the coach's prompt and goes there.
        const routes = await page.evalJs(`(() => {
          const toast = document.getElementById('toast');
          const view = toast.querySelector('.toast-action');
          const out = { toast: toast.firstChild.textContent, view: view ? view.textContent : null };
          if (view) view.click();
          out.afterView = location.hash;
          const slider = document.getElementById('compare-output-slider');
          slider.value = String(Number(slider.value) + 100);
          slider.dispatchEvent(new Event('input', { bubbles: true }));
          out.touched = document.getElementById('compare-sync-status').textContent;
          const action = document.getElementById('compare-prompt-btn');
          out.actionHref = action.getAttribute('href');
          action.click();
          out.afterCompare = location.hash;
          out.synced = document.getElementById('compare-sync-status').textContent;
          return out;
        })()`);
        assert.strictEqual(routes.toast, 'Saved to your library');
        assert.strictEqual(routes.view, 'View');
        assert.strictEqual(routes.afterView, '#library');
        assert.strictEqual(routes.touched, 'Custom token lengths');
        assert.strictEqual(routes.actionHref, '#compare');
        assert.strictEqual(routes.afterCompare, '#compare');
        assert.strictEqual(routes.synced, 'Synced with Coach prompt');

        const heatPrompt = await page.evalJs('document.getElementById("prompt-input").value');
        // "Compare with <successor>" says Compare no longer follows the
        // coach; an opened shared link stays in the address bar until the
        // prompt is edited, Back to it doesn't put its prompt over the
        // user's edits (the address then says #coach), and opening it again
        // does.
        const shareLink = '#share?p=' + encodeURIComponent('Please explain photosynthesis') + '&m=claude-opus-5-5';
        const shareBack = await page.evalJs(`new Promise((resolve) => {
          const input = document.getElementById('prompt-input');
          const sel = document.getElementById('model-select');
          const edited = 'My own edited prompt about tides and the moon';
          location.hash = ${JSON.stringify(shareLink)};
          setTimeout(() => {
            const out = { opened: input.value, model: sel.value, openedHash: location.hash };
            const succ = document.getElementById('successor-compare-btn');
            out.successorShown = !document.getElementById('successor-banner').classList.contains('hidden') && !succ.classList.contains('hidden');
            if (out.successorShown) {
              succ.click();
              out.status = document.getElementById('compare-sync-status').textContent;
              out.resetShown = !document.getElementById('compare-sync-reset').classList.contains('hidden');
              document.getElementById('compare-sync-reset').click();
            }
            input.value = edited;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            location.hash = '#library';
            setTimeout(() => {
              history.back();
              setTimeout(() => {
                out.hash = location.hash;
                out.kept = input.value === edited;
                resolve(out);
              }, 400);
            }, 200);
          }, 400);
        })`);
        assert.strictEqual(shareBack.opened, 'Please explain photosynthesis');
        assert.strictEqual(shareBack.model, 'claude-opus-5-5');
        assert.strictEqual(shareBack.openedHash, shareLink, 'the opened link stays in the address bar');
        assert.ok(shareBack.successorShown, 'an older model offers its successor');
        assert.notStrictEqual(shareBack.status, 'Synced with Coach prompt');
        assert.strictEqual(shareBack.resetShown, true);
        assert.strictEqual(shareBack.hash, '#coach', 'the edited entry no longer names the link');
        assert.strictEqual(shareBack.kept, true, 'Back keeps the edited prompt');
        // Opening the same link again (pasting it in this tab) opens it.
        const reopened = await page.evalJs(`new Promise((resolve) => {
          location.hash = '#library';
          setTimeout(() => {
            location.hash = ${JSON.stringify(shareLink)};
            setTimeout(() => resolve({ prompt: document.getElementById('prompt-input').value, model: document.getElementById('model-select').value }), 400);
          }, 200);
        })`);
        assert.deepStrictEqual(reopened, { prompt: 'Please explain photosynthesis', model: 'claude-opus-5-5' });
        // Two links, then Back to the first: each entry keeps its own mark,
        // so the edit made after the second stays, and the address says
        // #coach, not the first link the page no longer shows.
        const twoLinks = await page.evalJs(`new Promise((resolve) => {
          const input = document.getElementById('prompt-input');
          location.hash = '#share?p=' + encodeURIComponent('Second shared prompt about rivers') + '&m=claude-haiku-5-5';
          setTimeout(() => {
            const second = input.value;
            input.value = 'Edited after the second link';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            history.back();
            setTimeout(() => resolve({ second, after: input.value, hash: location.hash }), 400);
          }, 400);
        })`);
        assert.deepStrictEqual(twoLinks, { second: 'Second shared prompt about rivers', after: 'Edited after the second link', hash: '#coach' });
        // Back to the heat pump prompt at High, which the next checks use.
        await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          sel.value = window.EcoPromptCore.DEFAULT_MODEL_ID;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          const input = document.getElementById('prompt-input');
          input.value = ${JSON.stringify(heatPrompt)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('#reasoning-control button[data-effort="high"]').click();
        })()`);
        await new Promise((r) => setTimeout(r, 400));

        // Hidden thinking is most of this estimate: the effort tip offers
        // Instant, worded on the top of the range; the right-size banner
        // doesn't repeat it; one click sets the effort everywhere, and the
        // toast's Undo puts the previous effort back.
        const effortTip = await page.evalJs(`(() => {
          const tip = document.querySelector('#tips-list .tip[data-kind="effort"]');
          if (!tip) return null;
          const desc = tip.querySelector('.tip-desc').textContent;
          const bannerHidden = document.getElementById('web-rightsize').classList.contains('hidden');
          const label = tip.querySelector('.tip-action').textContent;
          const budgetEl = document.querySelector('#tips-list .tip[data-kind="output_budget"] .tip-desc');
          const budget = budgetEl ? budgetEl.textContent : null;
          tip.querySelector('.tip-action').click();
          const checked = document.querySelector('#reasoning-control [aria-checked="true"]').dataset.effort;
          const toast = document.getElementById('toast');
          const toastText = toast.firstChild.textContent;
          const undo = toast.querySelector('.toast-action');
          const undoLabel = undo ? undo.textContent : null;
          if (undo) undo.click();
          return {
            desc, bannerHidden, label, budget, checked, toastText, undoLabel,
            afterUndo: document.querySelector('#reasoning-control [aria-checked="true"]').dataset.effort
          };
        })()`);
        assert.ok(effortTip, 'an effort tip is shown');
        assert.strictEqual(effortTip.label, 'Use Instant');
        assert.match(effortTip.desc, /Instant \(no thinking\) caps this at [\d.]+ Wh instead of [\d.]+ Wh\.$/);
        assert.strictEqual(effortTip.bannerHidden, true, 'the right-size banner does not repeat the effort tip');
        if (effortTip.budget) assert.doesNotMatch(effortTip.budget, /dominate/);
        assert.strictEqual(effortTip.checked, 'none');
        assert.match(effortTip.toastText, /^Effort set to Instant/);
        assert.strictEqual(effortTip.undoLabel, 'Undo');
        assert.strictEqual(effortTip.afterUndo, 'high');

        // Tips that save under 1% fold into one "Tidy-ups" line, which keeps
        // their one-click actions.
        await page.evalJs(`(() => {
          const input = document.getElementById('prompt-input');
          input.value = 'Can you help me plan a 5 day trip to Lisbon? I like food, history and walking.';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('!!document.querySelector("#tips-list .tip[data-kind=\\"tidy\\"]")');
        const tidy = await page.evalJs(`(() => {
          const line = document.querySelector('#tips-list .tip[data-kind="tidy"]');
          return {
            last: line === document.querySelector('#tips-list').lastElementChild,
            title: line.querySelector('.tip-title').textContent,
            desc: line.querySelector('.tip-desc').textContent,
            buttons: [...line.querySelectorAll('.tip-action')].map((b) => b.textContent),
            politeAlone: !!document.querySelector('#tips-list .tip[data-kind="polite_words"]')
          };
        })()`);
        assert.strictEqual(tidy.last, true);
        assert.strictEqual(tidy.title, 'Tidy-upsunder 1% each');
        assert.match(tidy.desc, /^Tidier, not greener: .*Trim courtesy phrases/);
        assert.ok(tidy.buttons.some((b) => /Trim it for me/.test(b)), tidy.buttons.join(', '));
        assert.strictEqual(tidy.politeAlone, false);

        // Teams can be tried without anyone's files: six made-up contributors,
        // labelled as sample data, with providers by their names. Real files
        // then replace the sample (the 3-file check below sees 3, not 9).
        const sampleTeam = await page.evalJs(`(() => {
          document.getElementById('team-sample-btn').click();
          return {
            summary: document.getElementById('team-summary-text').textContent,
            noteShown: !document.getElementById('team-sample-note').classList.contains('hidden'),
            buttonHidden: document.getElementById('team-sample-btn').classList.contains('hidden'),
            rows: document.querySelectorAll('#team-contributors-tbody tr').length,
            families: [...document.querySelectorAll('#team-family-list strong')].map((n) => n.textContent)
          };
        })()`);
        assert.match(sampleTeam.summary, /^Sample data · Team rollup \(6 contributors/);
        assert.match(sampleTeam.summary, /Your team's \d+ queries used /);
        assert.strictEqual(sampleTeam.noteShown, true);
        assert.strictEqual(sampleTeam.buttonHidden, true);
        assert.strictEqual(sampleTeam.rows, 6);
        assert.ok(sampleTeam.families.includes('OpenAI'), sampleTeam.families.join(','));
        assert.ok(sampleTeam.families.every((f) => Object.values(core.FAMILY_NAMES).includes(f)), sampleTeam.families.join(','));

        // Step 42: Load 3 team files -> per-member table stays hidden (<5 privacy threshold), then 5 -> visible!
        const rollupCheck = await page.evalJs(`(async () => {
          const mkFile = (idx) => {
            const payload = window.EcoPromptCore.buildTeamFile([{
              ts: Date.UTC(2026, 10, 10 + idx, 12, 0, 0),
              host: 'chatgpt.com',
              modelId: window.EcoPromptCore.DEFAULT_MODEL_ID,
              energyWh: 0.3,
              waterMl: 0.7,
              carbonG: 0.12,
              grade: 'A'
            }], { exportedDate: '2026-11-30', savingsWh: 1.5 });
            return new File([JSON.stringify(payload)], 'team-' + idx + '.json', { type: 'application/json' });
          };
          await loadTeamJsonFiles([mkFile(1), mkFile(2), mkFile(3)]);
          const hiddenAt3 = document.getElementById('team-contributors-wrap').classList.contains('hidden');
          const summaryAt3 = document.getElementById('team-summary-text').textContent;
          await loadTeamJsonFiles([mkFile(4), mkFile(5)]);
          const visibleAt5 = !document.getElementById('team-contributors-wrap').classList.contains('hidden');
          const rowsAt5 = document.querySelectorAll('#team-contributors-tbody tr').length;
          return { hiddenAt3, summaryAt3, visibleAt5, rowsAt5 };
        })()`);
        assert.strictEqual(rollupCheck.hiddenAt3, true);
        assert.match(rollupCheck.summaryAt3, /^Team rollup \(3 contributors/);
        assert.match(rollupCheck.summaryAt3, /Avoided/);
        assert.match(rollupCheck.summaryAt3, /Your team's \d+ queries used the energy of /);
        assert.strictEqual(rollupCheck.visibleAt5, true);
        assert.strictEqual(rollupCheck.rowsAt5, 5);

        // On a phone the sticky grade docks as a full-width bar with room
        // under the page for it, and steps aside while a field is edited.
        await page.emulate(390, 844);
        await page.evalJs('window.scrollTo(0, document.getElementById("compare").offsetTop + 600)');
        await page.waitFor('!document.getElementById("sticky-pill").classList.contains("hidden")');
        const bar = await page.evalJs(`(() => {
          const r = document.getElementById('sticky-pill').getBoundingClientRect();
          return { left: r.left, width: r.width, bottom: r.bottom, vw: innerWidth, vh: innerHeight, pad: parseFloat(getComputedStyle(document.body).paddingBottom) };
        })()`);
        assert.strictEqual(bar.left, 0);
        assert.strictEqual(bar.width, bar.vw);
        assert.strictEqual(Math.round(bar.bottom), bar.vh);
        assert.ok(bar.pad >= 56, `the page has room under the bar (padding-bottom ${bar.pad}px)`);
        // The bar says the energy in the energy card's own words.
        const said = await page.evalJs(`[document.getElementById('sticky-text').textContent, document.getElementById('energy-primary').textContent, document.getElementById('results-body').classList.contains('is-instant')]`);
        if (!said[2]) assert.strictEqual(said[0], said[1]);
        await page.evalJs('document.getElementById("compare-output-slider").focus()');
        await page.waitFor('document.getElementById("sticky-pill").classList.contains("hidden")');
        await page.evalJs('document.activeElement.blur()');
        await page.waitFor('!document.getElementById("sticky-pill").classList.contains("hidden")');

        // On a phone, "Compare this prompt" lands on what Compare found (the
        // savings line, else the rows), not on its controls a screen above;
        // the address still reads #compare.
        const landed = await page.evalJs(`new Promise((resolve) => {
          const input = document.getElementById('prompt-input');
          input.value = 'Explain how a heat pump works';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => {
            document.getElementById('compare-prompt-btn').click();
            setTimeout(() => {
              const banner = document.getElementById('savings-banner');
              const target = banner.classList.contains('hidden') ? document.getElementById('compare-results') : banner;
              resolve({ hash: location.hash, top: Math.round(target.getBoundingClientRect().top), vh: innerHeight });
            }, 1500);
          }, 400);
        })`);
        assert.strictEqual(landed.hash, '#compare');
        assert.ok(landed.top >= 60 && landed.top <= 120, `findings at ${landed.top}px of ${landed.vh}`);

        // The hero's prompt field: empty, it lands on the coach's prompt,
        // ready to type; with a prompt, the coach grades it.
        await page.evalJs('window.scrollTo(0, 0); document.getElementById("hero-try").requestSubmit()');
        await page.waitFor('document.activeElement === document.getElementById("prompt-input")', 4000);
        await page.evalJs(`(() => {
          window.scrollTo(0, 0);
          document.getElementById('hero-prompt').value = 'What is 15% of 84.50?';
          document.getElementById('hero-try').requestSubmit();
        })()`);
        await page.waitFor('document.getElementById("prompt-input").value === "What is 15% of 84.50?" && !document.getElementById("results-body").classList.contains("hidden")');
        assert.strictEqual(await page.evalJs('document.getElementById("hero-prompt").value'), '');
      } finally {
        await page.close();
      }

      // Step 39: Static EU-style SVG eco-label renders cleanly.
      // A superseded model's published label keeps its URL and shows its
      // successor (Claude Sonnet 5.5 -> 5.6, 2026-12-21).
      const svgPage = await browser.newPage(`http://127.0.0.1:${port}/labels/claude-sonnet-5-5.svg`);
      try {
        const svgText = await svgPage.evalJs('document.documentElement.textContent');
        assert.match(svgText, /ECOPROMPT · AI ENERGY LABEL/);
        assert.match(svgText, /Claude Sonnet 5\.6/);
      } finally {
        await svgPage.close();
      }

      // Installed PWA, offline: the service worker answers a visit to the
      // playground (left to the network) with a page that says it needs a
      // connection, instead of the browser's error.
      const sw = await browser.newPage(`http://127.0.0.1:${port}/index.html`);
      try {
        await sw.waitFor('navigator.serviceWorker && navigator.serviceWorker.controller !== null', 15000)
          .catch(async () => {
            // First visit: the worker claims the page once it activates.
            await sw.evalJs('navigator.serviceWorker.ready.then(() => true)');
            await sw.waitFor('navigator.serviceWorker.controller !== null', 15000);
          });
      } finally {
        await sw.close();
      }
      demoOffline = true;
      try {
        const offlineDemo = await browser.newPage(`http://127.0.0.1:${port}/demo/index.html`);
        try {
          const text = await offlineDemo.evalJs('document.body.textContent');
          assert.match(text, /The playground needs a connection/);
          assert.match(text, /Everything else works offline/);
          const back = await offlineDemo.evalJs('document.querySelector("a").getAttribute("href")');
          assert.strictEqual(back, '/');
        } finally {
          await offlineDemo.close();
        }
      } finally {
        demoOffline = false;
      }

      const priv = await browser.newPage(`http://127.0.0.1:${port}/privacy.html`);
      try {
        const title = await priv.evalJs('document.querySelector("h1").textContent');
        assert.strictEqual(title, 'Privacy Policy');
      } finally {
        await priv.close();
      }
    });

    await run('Web Compare and Model Explorer: follows the coach model, one unit per metric, multipliers, folded picker, log-scale chart, phone rows', async () => {
      const page = await browser.newPage(`http://127.0.0.1:${port}/index.html?text=Summarize+the+key+findings+of+the+attached+report+in+5+bullet+points.`);
      try {
        await page.viewport(1280, 900);
        await page.waitFor('!document.getElementById("results-body").classList.contains("hidden")');
        await page.evalJs('document.getElementById("compare").scrollIntoView()');
        await page.waitFor('document.querySelectorAll(".compare-table tbody tr").length >= 2');
        const readCompare = `(() => {
          const rows = [...document.querySelectorAll('.compare-table tbody tr')];
          // Numbers out and plurals folded: what is left of a cell is its
          // unit, scale included ("minutes of an LED bulb" and "hours of an
          // LED bulb" differ), so a column must keep one.
          const unitOf = (t) => t.replace(/^(about|at least) /, '').replace(/ about (?=\\d)/, ' ').replace(/\\d[\\d.,]*(–\\d[\\d.,]*)?/g, '#')
            .replace(/(\\w)s\\b/g, '$1');
          return {
            coach: document.getElementById('model-select').value,
            ids: [...document.querySelectorAll('#compare-chips .chip[aria-pressed="true"]')].map((c) => c.dataset.modelId),
            status: document.getElementById('compare-sync-status').textContent,
            pickerOpen: document.getElementById('compare-picker').open,
            names: rows.map((r) => r.querySelector('.cell-model').textContent),
            yours: rows.filter((r) => r.querySelector('.your-tag')).map((r) => r.querySelector('.cell-model').textContent),
            leads: rows.map((r) => r.querySelector('.cell-lead').textContent),
            units: [2, 3, 4].map((col) => new Set(rows.map((r) => unitOf(r.children[col].firstChild.textContent))).size),
            // The largest count any cell shows: under 1,000, read at a glance.
            maxCount: Math.max(...rows.flatMap((r) => [2, 3, 4].map((col) => Math.max(0, ...(r.children[col].firstChild.textContent.match(/\\d[\\d.,]*/g) || []).map((x) => Number(x.replace(/,/g, ''))))))),
            banner: document.getElementById('savings-banner').classList.contains('hidden') ? null : document.getElementById('savings-text').textContent
          };
        })()`;
        const first = await page.evalJs(readCompare);
        // One provider order in every model list: A to Z, case ignored.
        const orders = await page.evalJs(`(() => ({
          select: [...document.querySelectorAll('#model-select optgroup')].map((g) => g.label).filter((l) => !/^Older/.test(l)),
          picker: [...document.querySelectorAll('#compare-chips .compare-provider-label')].map((l) => l.textContent).filter((l) => l !== 'Older'),
          explorer: [...document.querySelectorAll('#explorer-provider option')].map((o) => o.value).filter(Boolean)
        }))()`);
        const az = orders.select.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        assert.deepStrictEqual(orders.select, az);
        assert.deepStrictEqual(orders.picker, az);
        assert.deepStrictEqual(orders.explorer, az);
        // Seeded from the coach: its model, tagged, and "Synced" is true.
        assert.ok(first.ids.includes(first.coach), `${first.coach} in ${first.ids}`);
        assert.strictEqual(first.ids.length, 3);
        assert.strictEqual(first.yours.length, 1);
        assert.strictEqual(first.status, 'Synced with Coach prompt');
        // Folded at every width once two models are chosen.
        assert.strictEqual(first.pickerOpen, false);
        // One everyday thing per metric across the rows, each count under 1,000.
        assert.deepStrictEqual(first.units, [1, 1, 1]);
        assert.ok(first.maxCount < 1000, `largest count ${first.maxCount}`);
        // The greenest row says so; every other row leads against it.
        assert.match(first.leads[0], /greenest/i);
        for (const lead of first.leads.slice(1)) {
          assert.ok(lead.startsWith(`≈ `) ? new RegExp(`^≈ \\d[\\d.,]*× ${first.names[0]}$`).test(lead) : /ranges overlap|No clear difference|Same as/.test(lead), lead);
        }
        if (first.banner && /saves/.test(first.banner)) assert.match(first.banner, /: (at least )?.+ \(.+ k?Wh\) per 100 queries\.$/);

        // The chart: floating ranges on a log axis, with ticks and a legend.
        const chart = await page.evalJs(`(() => ({
          ticks: [...document.querySelectorAll('#compare-chart .chart-tick')].map((t) => t.textContent),
          ranges: document.querySelectorAll('#compare-chart .chart-range').length,
          medians: document.querySelectorAll('#compare-chart .chart-median').length,
          legend: document.getElementById('compare-chart-legend').textContent,
          width: Number(document.querySelector('#compare-chart svg').getAttribute('width')),
          wrap: Math.round(document.getElementById('compare-chart').clientWidth)
        }))()`);
        assert.ok(chart.ticks.includes('0.01') && chart.ticks.includes('1') && /Wh$/.test(chart.ticks[chart.ticks.length - 1]), chart.ticks.join(' '));
        assert.strictEqual(chart.ranges, 3);
        assert.match(chart.legend, /Estimated range, low to high/);
        // The default coach model is OpenAI's: its measured median is marked.
        assert.ok(chart.medians >= 1);
        assert.match(chart.legend, /OpenAI's/);
        assert.strictEqual(chart.width, Math.max(260, chart.wrap));

        // A new coach model: Compare follows while the user hasn't picked.
        await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          sel.value = 'claude-opus-5-6';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await page.waitFor('[...document.querySelectorAll(".compare-table .your-tag")].length === 1 && document.querySelector(".compare-table .your-tag").parentNode.textContent.includes("Claude Opus 5.6")');
        const followed = await page.evalJs(readCompare);
        assert.ok(followed.ids.includes('claude-opus-5-6'));
        assert.ok(!followed.ids.includes(first.coach), 'the old coach model left with the coach');
        assert.deepStrictEqual(followed.units, [1, 1, 1]);

        // The coach's model tip and Compare's first view name the same
        // switch: where the set with the tip's model keeps an everyday
        // unit, that model is in it, and so is the right-size banner's.
        const tipAgrees = await page.evalJs(`new Promise((resolve) => {
          const cases = [];
          for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-fable-5-2']) {
            for (const p of ['What is the capital of France and why is it historically important?', 'Explain photosynthesis simply', 'List five tips for better sleep']) cases.push([m, p]);
          }
          // Where the tip's model would put more of Compare in Wh, mL and g
          // than a narrower pick, or where its peer decides that.
          cases.push(['claude-opus-5-6', 'Debug this Python: def f(x): return x*2 print(f(3))']);
          cases.push(['claude-fable-5-2', 'Plan a 7-day trip to Japan with daily itinerary and budget.']);
          cases.push(['grok-4.7', 'What is the capital of France and why is it historically important?']);
          const out = [];
          const next = () => {
            if (!cases.length) return resolve(out);
            const [m, p] = cases.shift();
            const sel = document.getElementById('model-select');
            sel.value = m;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            const input = document.getElementById('prompt-input');
            input.value = p;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            setTimeout(() => {
              const tipBtn = [...document.querySelectorAll('.tip-action')].map((b) => b.textContent).find((t) => /Switch to /.test(t));
              const rs = document.getElementById('web-rightsize');
              const rsBtn = rs.classList.contains('hidden') ? null : document.getElementById('web-rightsize-btn').textContent;
              const named = [tipBtn, rsBtn].filter((t) => t && /Switch to /.test(t)).map((t) => t.replace(/^.*Switch to /, '').replace(/ \\(.*$/, ''));
              const rows = [...document.querySelectorAll('.compare-table tbody tr')];
              const cells = [2, 3, 4].map((col) => rows.map((r) => r.children[col].firstChild.textContent));
              const note = document.getElementById('compare-tip-note');
              out.push({
                m, p, named,
                names: rows.map((r) => r.querySelector('.cell-model').textContent.replace(/\\s*Your model$/i, '').trim()),
                everyday: cells.filter((c) => !c.every((t) => /(Wh|mL|L|CO₂e)$/.test(t))).length,
                note: !note || note.classList.contains('hidden') ? null : document.getElementById('compare-tip-note-text').textContent
              });
              next();
            }, 400);
          };
          next();
        })`);
        const ordinary = tipAgrees.slice(0, 9);
        for (const v of ordinary) {
          assert.ok(v.named.length > 0, `${v.m} · ${v.p}: a model tip`);
          assert.ok(v.everyday > 0, `${v.m} · ${v.p}: Compare keeps an everyday unit`);
          for (const name of v.named) assert.ok(v.names.some((n) => n.startsWith(name)), `${v.m} · ${v.p}: ${name} in ${v.names.join(', ')}`);
          assert.strictEqual(v.note, null, `${v.m} · ${v.p}: no note while the tip's model is shown`);
        }
        // Wherever the tip's model is left out, the line under Compare names
        // it; otherwise there is no line.
        for (const v of tipAgrees) {
          for (const name of v.named) {
            if (v.names.some((n) => n.startsWith(name))) assert.strictEqual(v.note, null, `${v.m} · ${v.p}`);
            else assert.ok((v.note || '').startsWith(`${name}, the coach's tip, isn't shown: `), `${v.m} · ${v.p}: ${name} missing from ${v.names.join(', ')} with note ${v.note}`);
          }
        }
        const [opusDebug, fableTrip, grokCapital] = tipAgrees.slice(9);
        // The tip's model stays, and the peer is the one that keeps every
        // column in everyday units.
        assert.ok(opusDebug.names.some((n) => n.startsWith(opusDebug.named[0])), opusDebug.names.join(', '));
        assert.strictEqual(opusDebug.everyday, 3, `${opusDebug.names.join(', ')}: every column in everyday units`);
        // Claude Haiku 5.5's range there would leave columns in Wh, mL and
        // g beside Fable; the narrow pick keeps all three everyday.
        assert.deepStrictEqual(fableTrip.named, ['Claude Haiku 5.5']);
        assert.strictEqual(fableTrip.everyday, 3, fableTrip.names.join(', '));
        assert.strictEqual(fableTrip.note, "Claude Haiku 5.5, the coach's tip, isn't shown: its range is too wide to read beside these in everyday units. The coach offers it because you can switch without leaving Anthropic.");
        assert.deepStrictEqual(grokCapital.named, ['Gemma 4 26B-A4B']);
        assert.ok(grokCapital.note, grokCapital.names.join(', '));
        assert.match(grokCapital.note, /The coach offers it because its estimate is the lowest\.$/, 'Gemma is not xAI\'s: the lowest estimate');

        // "Add it" puts the tip's model in Compare: the line goes, focus
        // stays on the results above it, what was below the line stays put
        // on screen, and a toast says so.
        const addTip = await page.evalJs(`new Promise((resolve) => {
          const btn = document.getElementById('compare-tip-add');
          const out = { label: btn.textContent, describedBy: document.getElementById(btn.getAttribute('aria-describedby')).textContent };
          btn.focus({ preventScroll: true });
          const chartTop = () => document.getElementById('compare-chart').getBoundingClientRect().top;
          const top = chartTop();
          btn.click();
          setTimeout(() => {
            out.names = [...document.querySelectorAll('.compare-table tbody tr')].map((r) => r.querySelector('.cell-model').textContent.replace(/\\s*Your model$/i, '').trim());
            out.noteHidden = document.getElementById('compare-tip-note').classList.contains('hidden');
            out.focus = document.activeElement === document.getElementById('compare-results');
            out.chartMoved = Math.abs(chartTop() - top);
            out.picker = document.getElementById('compare-picker-names').textContent;
            out.toast = document.getElementById('toast').textContent;
            out.status = document.getElementById('compare-sync-status').textContent;
            document.getElementById('compare-sync-reset').click();
            setTimeout(() => {
              out.afterSync = document.getElementById('compare-tip-note').classList.contains('hidden') ? null : document.getElementById('compare-tip-note-text').textContent;
              resolve(out);
            }, 300);
          }, 300);
        })`);
        assert.strictEqual(addTip.label, 'Add it');
        assert.ok(addTip.describedBy.startsWith('Gemma 4 26B-A4B, the coach'), addTip.describedBy);
        assert.strictEqual(addTip.names.length, 4);
        assert.ok(addTip.names.includes('Gemma 4 26B-A4B'), addTip.names.join(', '));
        assert.ok(addTip.noteHidden && addTip.focus, JSON.stringify(addTip));
        assert.ok(addTip.chartMoved < 2, `the chart below moved ${addTip.chartMoved}px on screen`);
        assert.match(addTip.picker, /Gemma 4 26B-A4B/);
        assert.strictEqual(addTip.toast, 'Added Gemma 4 26B-A4B to Compare');
        assert.strictEqual(addTip.status, 'Your models · Coach prompt lengths');
        assert.ok((addTip.afterSync || '').startsWith('Gemma 4 26B-A4B'), 'Sync to Coach brings the first view, and its line, back');

        // With no prompt, Compare's greener model is priced at the level
        // the user picked, as its row shows it: Max picked on Claude Opus
        // 5.6 and carried to Grok 4.7 (which has no Max), the greener row
        // is clearly below Grok, so the banner claims a saving.
        const noPrompt = await page.evalJs(`new Promise((resolve) => {
          const sel = document.getElementById('model-select');
          const pick = (id) => { sel.value = id; sel.dispatchEvent(new Event('change', { bubbles: true })); };
          const input = document.getElementById('prompt-input');
          const before = input.value;
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          pick('claude-opus-5-6');
          document.querySelector('#reasoning-control button[data-effort="max"]').click();
          pick('grok-4.7');
          setTimeout(() => {
            const out = {
              context: document.getElementById('compare-context-env').textContent,
              names: [...document.querySelectorAll('.compare-table tbody tr')].map((r) => r.querySelector('.cell-model').textContent),
              banner: document.getElementById('savings-banner').classList.contains('hidden') ? null : document.getElementById('savings-text').textContent
            };
            pick('claude-opus-5-6');
            document.querySelector('#reasoning-control button[data-default="true"]').click();
            input.value = before;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            setTimeout(() => resolve(out), 400);
          }, 400);
        })`);
        assert.match(noPrompt.context, /Max effort where offered/);
        assert.ok(noPrompt.names.some((n) => n.startsWith('Grok 4.7')), noPrompt.names.join(', '));
        assert.match(noPrompt.banner || '', /^Switching from .+ saves (at least )?\d+%/, `${noPrompt.banner} (${noPrompt.names.join(', ')})`);

        // The first view on the default model keeps an everyday unit for an
        // ordinary prompt (a greener model whose range would stretch every
        // column past every unit gives way to the next).
        const everydayFirst = await page.evalJs(`new Promise((resolve) => {
          const sel = document.getElementById('model-select');
          sel.value = window.EcoPromptCore.DEFAULT_MODEL_ID;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          const input = document.getElementById('prompt-input');
          const prompts = ['Explain photosynthesis simply', 'What is the capital of Australia?', 'What is 2+2?', 'List five tips for better sleep'];
          const out = [];
          const next = () => {
            if (!prompts.length) {
              input.value = ${JSON.stringify('Summarize the key findings of the attached report in 5 bullet points.')};
              input.dispatchEvent(new Event('input', { bubbles: true }));
              setTimeout(() => resolve(out), 400);
              return;
            }
            input.value = prompts.shift();
            input.dispatchEvent(new Event('input', { bubbles: true }));
            setTimeout(() => {
              const rows = [...document.querySelectorAll('.compare-table tbody tr')];
              const cells = [2, 3, 4].map((col) => rows.map((r) => r.children[col].firstChild.textContent));
              out.push({ prompt: input.value, everyday: cells.filter((c) => !c.every((t) => /(Wh|mL|L|CO₂e)$/.test(t))).length, cells: cells.map((c) => c.join(' / ')) });
              next();
            }, 400);
          };
          next();
        })`);
        for (const v of everydayFirst) assert.ok(v.everyday > 0, `${v.prompt}: ${v.cells.join(' | ')}`);

        // A preset whose columns fall back to technical figures keeps one
        // prefix per column: never "563 Wh" above "2.44 kWh".
        await page.evalJs(`document.querySelector('#compare-presets button[data-compare-preset="small-vs-large"]').click()`);
        await new Promise((r) => setTimeout(r, 300));
        const frontier = await page.evalJs(readCompare);
        assert.deepStrictEqual(frontier.units, [1, 1, 1], 'one unit, or one prefix, per column');
        // So do the figures beside the chart's bars.
        const chartUnits = await page.evalJs(`[...new Set([...document.querySelectorAll('#compare-chart .chart-value')].map((t) => t.textContent.replace(/[\\d.,–≥ ]+/g, '#')))]`);
        assert.strictEqual(chartUnits.length, 1, chartUnits.join(' | '));
        // The floating grade steps aside while the chart passes under it
        // (desktop), so it never covers the last bar or the axis labels.
        const pillOver = (dy) => page.evalJs(`new Promise((resolve) => {
          const chart = document.getElementById('compare-chart');
          window.scrollBy(0, chart.getBoundingClientRect().bottom - innerHeight + ${dy});
          setTimeout(() => {
            const pill = document.getElementById('sticky-pill');
            const p = pill.getBoundingClientRect();
            const c = chart.getBoundingClientRect();
            resolve({
              shown: !pill.classList.contains('hidden'),
              visible: getComputedStyle(pill).visibility === 'visible',
              overlaps: c.left < p.right && c.right > p.left && c.top < p.bottom && c.bottom > p.top
            });
          }, 300);
        })`);
        const flush = await pillOver(0);
        assert.strictEqual(flush.shown, true);
        assert.deepStrictEqual([flush.overlaps, flush.visible], [true, false], 'over the chart: out of sight');
        const past = await pillOver(400);
        assert.deepStrictEqual([past.overlaps, past.visible], [false, true], 'past the chart: back');
        await page.evalJs(`document.getElementById('compare-sync-reset').click()`);
        await page.waitFor('document.getElementById("compare-sync-status").textContent === "Synced with Coach prompt"');
        await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          sel.value = 'claude-opus-5-6';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await page.waitFor('[...document.querySelectorAll(".compare-table .your-tag")].length === 1 && document.querySelector(".compare-table .your-tag").parentNode.textContent.includes("Claude Opus 5.6")');

        // The user picks: Compare keeps their set through coach changes,
        // says so, and "Sync to Coach" brings the coach's model back.
        await page.evalJs(`(() => {
          document.getElementById('compare-picker').open = true;
          const search = document.getElementById('compare-search');
          search.value = 'gemini helium';
          search.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('[...document.querySelectorAll("#compare-chips .chip")].filter((c) => !c.classList.contains("hidden")).length === 1');
        await page.evalJs('document.querySelector("#compare-chips .chip:not(.hidden)").click()');
        // The open picker: the chosen models first, each a tap to remove;
        // every model in a box about half a screen tall; "Done" folds it.
        await page.evalJs(`(() => {
          const search = document.getElementById('compare-search');
          search.value = '';
          search.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await page.waitFor('[...document.querySelectorAll("#compare-chips .chip")].every((c) => !c.classList.contains("hidden"))');
        const picker = await page.evalJs(`(() => {
          const box = document.getElementById('compare-groups-scroll');
          return {
            chosen: [...document.querySelectorAll('#compare-selected .chip')].map((c) => c.dataset.modelId),
            ids: [...document.querySelectorAll('#compare-chips .chip[aria-pressed="true"]')].map((c) => c.dataset.modelId),
            boxHeight: box.getBoundingClientRect().height,
            scrolls: box.scrollHeight > box.clientHeight,
            viewport: window.innerHeight
          };
        })()`);
        assert.deepStrictEqual(picker.chosen.slice().sort(), picker.ids.slice().sort());
        assert.ok(picker.chosen.includes('gemini-helium'));
        assert.ok(picker.scrolls, 'every model, in a scroll box');
        assert.ok(picker.boxHeight <= picker.viewport * 0.5 + 1, `${picker.boxHeight}px of ${picker.viewport}`);
        await page.evalJs('document.getElementById("compare-picker-done").click()');
        assert.strictEqual(await page.evalJs('document.getElementById("compare-picker").open'), false);
        await page.evalJs(`(() => {
          const sel = document.getElementById('model-select');
          sel.value = 'gpt-6.2-sol';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await new Promise((r) => setTimeout(r, 300));
        const edited = await page.evalJs(readCompare);
        assert.ok(edited.ids.includes('gemini-helium') && edited.ids.includes('claude-opus-5-6'), edited.ids.join());
        assert.ok(!edited.ids.includes('gpt-6.2-sol'));
        assert.match(edited.status, /^Your models/);
        await page.evalJs('document.getElementById("compare-sync-reset").click()');
        await page.waitFor('document.getElementById("compare-sync-status").textContent === "Synced with Coach prompt"');
        const synced = await page.evalJs(readCompare);
        assert.ok(synced.ids.includes('gpt-6.2-sol'));
        assert.strictEqual(synced.yours.length, 1);

        // Model Explorer on a desktop: the first cards, what they're sorted
        // by, the estimate caveat once rather than on every card.
        const desk = await page.evalJs(`(() => ({
          cards: document.querySelectorAll('#explorer-grid .explorer-card').length,
          more: document.getElementById('explorer-more-btn').textContent,
          sorted: document.getElementById('explorer-sorted').textContent,
          perCardCaveat: document.querySelectorAll('#explorer-grid .info-chip[data-kind="likely-high"], #explorer-grid .info-chip[data-kind="estimated"]').length,
          caveat: document.querySelector('#models .explorer-caveat').textContent,
          total: window.EcoPromptCore.createBundledEngine().engine.listModels().length
        }))()`);
        assert.strictEqual(desk.cards, Math.min(desk.total, 12));
        assert.strictEqual(desk.more, `Show all ${desk.total} models`);
        assert.strictEqual(desk.sorted, 'Sorted by energy at a short query, lowest first');
        assert.strictEqual(desk.perCardCaveat, 0);
        assert.match(desk.caveat, /estimate[\s\S]*probably an overestimate/);

        // On a phone: one-line rows that open on tap, the first 8, then all.
        await page.viewport(390, 844, true);
        await page.waitFor('document.querySelectorAll("#explorer-grid .explorer-row").length === 8');
        const phone = await page.evalJs(`(() => {
          const row = document.querySelector('#explorer-grid .explorer-row');
          const more = document.getElementById(row.getAttribute('aria-controls'));
          const before = { expanded: row.getAttribute('aria-expanded'), hidden: more.hidden };
          row.click();
          const after = { expanded: row.getAttribute('aria-expanded'), hidden: more.hidden, actions: more.querySelectorAll('.explorer-actions button').length };
          document.getElementById('explorer-more-btn').click();
          return { before, after, rows: document.querySelectorAll('#explorer-grid .explorer-row').length, more: document.getElementById('explorer-more-btn').textContent };
        })()`);
        assert.deepStrictEqual(phone.before, { expanded: 'false', hidden: true });
        assert.deepStrictEqual(phone.after, { expanded: 'true', hidden: false, actions: 3 });
        assert.strictEqual(phone.rows, desk.total);
        assert.strictEqual(phone.more, 'Show fewer');
        // Every bar fits the shared axis, none cut off at its high end, so a
        // wider range draws as a wider bar (Kimi K3.1 Pro's 37× against
        // Claude Opus 5.6's 2.3×); the note names the axis it draws.
        const bars = await page.evalJs(`(() => {
          const C = window.EcoPromptCore;
          const { engine } = C.createBundledEngine();
          const byName = new Map(engine.listModels().map((m) => [m.name, m.id]));
          return {
            scale: document.getElementById('explorer-scale').textContent,
            rows: [...document.querySelectorAll('#explorer-grid .explorer-card')].map((c) => {
              const f = c.querySelector('.explorer-range-fill');
              const name = c.querySelector('.explorer-name').textContent;
              const d = C.describeImpact(engine.estimateImpact({ modelId: byName.get(name), inputTokens: 100, outputTokens: 300 }));
              return { name, ratio: d.highWh / d.lowWh, right: parseFloat(f.style.left) + parseFloat(f.style.width), width: parseFloat(f.style.width) };
            })
          };
        })()`);
        assert.strictEqual(bars.rows.length, desk.total);
        for (const b of bars.rows) assert.ok(b.right < 100, `${b.name} ends at ${b.right}%`);
        const barOf = (name) => bars.rows.find((b) => b.name === name);
        assert.ok(barOf('Kimi K3.1 Pro').ratio > barOf('Claude Opus 5.6').ratio);
        assert.ok(barOf('Kimi K3.1 Pro').width > barOf('Claude Opus 5.6').width, `${barOf('Kimi K3.1 Pro').width} vs ${barOf('Claude Opus 5.6').width}`);
        assert.strictEqual(bars.scale, '0.01 Wh to 10 kWh');
        // "Show fewer" from the end of the long list brings its button back
        // into view, rather than leaving the reader sections further down.
        const fewer = await page.evalJs(`(() => {
          const btn = document.getElementById('explorer-more-btn');
          btn.scrollIntoView({ block: 'end' });
          btn.click();
          const r = btn.getBoundingClientRect();
          const out = { text: btn.textContent, top: r.top, bottom: r.bottom, vh: innerHeight };
          btn.click();
          return out;
        })()`);
        assert.match(fewer.text, /^Show all \d+ models$/);
        assert.ok(fewer.top >= 0 && fewer.bottom <= fewer.vh, `button at ${fewer.top}–${fewer.bottom} of ${fewer.vh}`);
        // Sorted by the long query, each card's grade is the long query's,
        // as its bar and a phone row's range are.
        const longSort = await page.evalJs(`(() => {
          const C = window.EcoPromptCore;
          const { engine } = C.createBundledEngine();
          const byName = new Map(engine.listModels().map((m) => [m.name, m.id]));
          const sort = document.getElementById('explorer-sort');
          sort.value = 'long-asc';
          sort.dispatchEvent(new Event('change', { bubbles: true }));
          const out = [...document.querySelectorAll('#explorer-grid .explorer-card')].map((c) => {
            const name = c.querySelector('.explorer-name').textContent;
            const d = C.describeImpact(engine.estimateImpact({ modelId: byName.get(name), inputTokens: 10000, outputTokens: 1500 }));
            const pill = c.querySelector('.grade-pill');
            const range = c.querySelector('.explorer-row-range');
            return { name, pill: pill.textContent, label: pill.getAttribute('aria-label'), want: d.gradeText, range: range ? range.textContent : null, wantRange: d.rangeText || null };
          });
          sort.value = 'short-asc';
          sort.dispatchEvent(new Event('change', { bubbles: true }));
          return out;
        })()`);
        assert.ok(longSort.length > 0);
        for (const r of longSort) {
          assert.strictEqual(r.pill, r.want, `${r.name}: ${r.pill} vs ${r.want}`);
          assert.match(r.label, / at a long query$/);
          if (r.range && r.wantRange) assert.strictEqual(r.range, r.wantRange, r.name);
        }
        // Grouped by provider, with a heading per provider.
        const grouped = await page.evalJs(`(() => {
          const sort = document.getElementById('explorer-sort');
          sort.value = 'provider';
          sort.dispatchEvent(new Event('change', { bubbles: true }));
          const providers = new Set(window.EcoPromptCore.createBundledEngine().engine.listModels().map((m) => m.provider));
          return { headings: document.querySelectorAll('#explorer-grid .explorer-group').length, providers: providers.size };
        })()`);
        assert.strictEqual(grouped.headings, grouped.providers);
      } finally {
        await page.close();
      }
    });

    await run('Extension popup: Compare names the effort it prices; a mode reads alone', async () => {
      // A saved setting of Max on Claude Opus 5.6: Compare prices each model
      // at Max where offered, else its default, and says so, as the web does.
      const popup = await browser.newPage(`http://127.0.0.1:${port}/ext/popup.html`, {
        init: popupChromeStub({ sync: { eco_settings: { reasoningEffort: 'max', defaultModel: 'claude-opus-5-6' } } })
      });
      try {
        await popup.waitFor('document.getElementById("model-select").options.length > 10');
        const read = await popup.evalJs(`new Promise((resolve) => {
          const input = document.getElementById('prompt-input');
          input.value = 'Write a detailed essay about the French revolution';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          setTimeout(() => {
            document.querySelector('.tab[data-tab="compare"]').click();
            const out = { model: document.getElementById('model-select').value, atMax: document.getElementById('compare-context').textContent };
            const effort = document.getElementById('effort-select');
            effort.value = '';
            effort.dispatchEvent(new Event('change', { bubbles: true }));
            document.querySelector('.tab[data-tab="coach"]').click();
            document.querySelector('.tab[data-tab="compare"]').click();
            out.atDefault = document.getElementById('compare-context').textContent;
            resolve(out);
          }, 600);
        })`);
        assert.strictEqual(read.model, 'claude-opus-5-6');
        assert.match(read.atMax, /^Synced to Coach: .* Max effort where offered, else each model's default\.$/);
        assert.match(read.atDefault, /Each model at its default effort\.$/);
        // Grok's levels are its app's modes: the select and the effort tip
        // say "Fast", never "Fast effort".
        const grok = await popup.evalJs(`new Promise((resolve) => {
          document.querySelector('.tab[data-tab="coach"]').click();
          const sel = document.getElementById('model-select');
          sel.value = 'grok-4.7';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          setTimeout(() => resolve({
            options: [...document.getElementById('effort-select').options].map((o) => o.textContent),
            tips: [...document.querySelectorAll('.tip-desc')].map((t) => t.textContent).join(' | ')
          }), 300);
        })`);
        assert.deepStrictEqual(grok.options, ['Expert · default', 'Fast']);
        assert.match(grok.tips, /Fast caps this at /);
        assert.doesNotMatch(grok.tips, /Fast effort/);
        // Fast is Grok's Low: Compare names the shared level the other rows
        // are priced at, with Grok's word for it.
        const grokFast = await popup.evalJs(`new Promise((resolve) => {
          const effort = document.getElementById('effort-select');
          effort.value = 'low';
          effort.dispatchEvent(new Event('change', { bubbles: true }));
          document.querySelector('.tab[data-tab="compare"]').click();
          setTimeout(() => resolve(document.getElementById('compare-context').textContent), 300);
        })`);
        assert.match(grokFast, / Low effort \(Fast on Grok 4\.7\) where offered, else each model's default\.$/);
      } finally {
        await popup.close();
      }

      // Compare's pair is the coach's model and the model the Coach tab's
      // tip offers (core greenerModel), not always Claude Haiku 5.5. It
      // follows the coach until a model is ticked; Reset pair brings it back.
      const tipPopup = await browser.newPage(`http://127.0.0.1:${port}/ext/popup.html`, {
        init: popupChromeStub({
          sync: { eco_settings: { defaultModel: 'grok-4.7' } },
          session: { eco_popup_state: { prompt: 'What is the capital of France and why is it historically important?' } }
        })
      });
      try {
        await tipPopup.waitFor('document.getElementById("model-select").options.length > 10');
        const pair = await tipPopup.evalJs(`new Promise((resolve) => {
          const tipName = () => ([...document.querySelectorAll('#top-tip-list button, #tips-list button')].map((b) => b.textContent).find((t) => /Switch to /.test(t)) || '').replace(/^.*Switch to /, '').replace(/ \\(.*$/, '');
          const rows = () => [...document.querySelectorAll('.cmp-name')].map((n) => n.textContent);
          const tab = (name) => document.querySelector('.tab[data-tab="' + name + '"]').click();
          setTimeout(() => {
            const out = { tip: tipName() };
            tab('compare');
            out.rows = rows();
            out.banner = document.getElementById('savings-banner').textContent;
            // A new prompt in the Coach tab: the pair follows its tip.
            tab('coach');
            const input = document.getElementById('prompt-input');
            input.value = 'Plan a 7-day trip to Japan with daily itinerary and budget.';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            setTimeout(() => {
              out.tip2 = tipName();
              tab('compare');
              out.rows2 = rows();
              // A model ticked by hand stays through a coach change.
              const box = document.querySelector('#model-checklist input[value="claude-sonnet-5-6"]');
              box.checked = true;
              box.dispatchEvent(new Event('change', { bubbles: true }));
              tab('coach');
              const sel = document.getElementById('model-select');
              sel.value = 'claude-opus-5-6';
              sel.dispatchEvent(new Event('change', { bubbles: true }));
              tab('compare');
              out.edited = rows();
              document.getElementById('compare-reset-btn').click();
              out.reset = rows();
              tab('coach');
              out.tip3 = tipName();
              resolve(out);
            }, 600);
          }, 600);
        })`);
        assert.strictEqual(pair.tip, 'Gemma 4 26B-A4B');
        assert.deepStrictEqual([...pair.rows].sort(), ['Gemma 4 26B-A4B', 'Grok 4.7'], pair.rows.join(', '));
        assert.match(pair.banner, /switching from Grok 4\.7 to Gemma 4 26B-A4B/);
        assert.ok(pair.tip2, 'a model tip for the trip plan');
        assert.deepStrictEqual([...pair.rows2].sort(), [pair.tip2, 'Grok 4.7'].sort(), pair.rows2.join(', '));
        assert.deepStrictEqual([...pair.edited].sort(), [pair.tip2, 'Claude Sonnet 5.6', 'Grok 4.7'].sort(), 'a hand-picked set stays');
        assert.ok(pair.tip3, 'a model tip on Opus');
        assert.deepStrictEqual([...pair.reset].sort(), ['Claude Opus 5.6', pair.tip3].sort(), 'Reset pair: the coach model and its tip');
      } finally {
        await tipPopup.close();
      }
    });

    await run('UI Overhaul: Dark & Light moseskolleh.github.io themes, cross-page sync, host-adaptive pill, and demo drawer', async () => {
      // 1. Web app toggles cleanly between Light (#f4f6f0 / #1a7a1a) and Dark (#000000 / #7cfc00) and persists across pages
      const web = await browser.newPage(`http://127.0.0.1:${port}/index.html`);
      try {
        await web.waitFor('typeof window.EcoPromptCore === "object"');
        const readTheme = `(() => ({
          theme: document.documentElement.getAttribute('data-theme'),
          bg: getComputedStyle(document.body).backgroundColor,
          accent: getComputedStyle(document.documentElement).getPropertyValue('--primary-green').trim().toLowerCase(),
          saved: localStorage.getItem('theme')
        }))()`;
        const first = await web.evalJs(readTheme);
        assert.ok(first.theme === 'dark' || first.theme === 'light');
        await web.evalJs('document.getElementById("theme-toggle").click()');
        const second = await web.evalJs(readTheme);
        assert.notStrictEqual(second.theme, first.theme);
        assert.strictEqual(second.saved, second.theme);

        // Verify both exact moseskolleh.github.io palettes
        const darkState = first.theme === 'dark' ? first : second;
        const lightState = first.theme === 'light' ? first : second;
        assert.strictEqual(darkState.bg, 'rgb(0, 0, 0)');
        assert.strictEqual(darkState.accent, '#7cfc00');
        assert.strictEqual(lightState.bg, 'rgb(244, 246, 240)');
        assert.strictEqual(lightState.accent, '#1a7a1a');

        // Ensure saved theme is 'dark' before opening privacy.html
        if (second.theme !== 'dark') {
          await web.evalJs('document.getElementById("theme-toggle").click()');
        }

        // Explorer "Coach" button switches model and updates Coach
        const switched = await web.evalJs(`(() => {
          const btn = document.querySelector('#explorer-grid .explorer-actions button:first-child');
          btn.click();
          return Boolean(btn && document.getElementById('model-select').value);
        })()`);
        assert.strictEqual(switched, true);
      } finally {
        await web.close();
      }

      // 2. Privacy page inherits saved 'dark' theme via theme-init.js and toggles to light
      const priv = await browser.newPage(`http://127.0.0.1:${port}/privacy.html`);
      try {
        const inherited = await priv.evalJs('document.documentElement.getAttribute("data-theme")');
        assert.strictEqual(inherited, 'dark');
        const toggled = await priv.evalJs(`(() => {
          document.querySelector('[data-theme-toggle]').click();
          return document.documentElement.getAttribute('data-theme');
        })()`);
        assert.strictEqual(toggled, 'light');
      } finally {
        await priv.close();
      }

      // 3. Demo hub inherits 'light', toggles to 'dark'; ChatGPT dark skin vs Claude light skin auto-adapt .epc-pill
      const hub = await browser.newPage(`http://127.0.0.1:${port}/demo/index.html`);
      try {
        const hubInitial = await hub.evalJs('document.documentElement.getAttribute("data-theme")');
        assert.strictEqual(hubInitial, 'light');
        const hubToggled = await hub.evalJs(`(() => {
          document.getElementById('demo-theme-toggle').click();
          return document.documentElement.getAttribute('data-theme');
        })()`);
        assert.strictEqual(hubToggled, 'dark');
        // Links inside the callout's sentence are underlined, not told apart
        // by colour alone (axe link-in-text-block), whichever text it shows.
        await hub.waitFor('document.querySelector("[data-hub-ext-callout]").dataset.extState !== "checking"');
        const calloutLinks = await hub.evalJs(`[...document.querySelectorAll('.hub-callout-body a')].map((a) => getComputedStyle(a).textDecorationLine)`);
        assert.ok(calloutLinks.length >= 1);
        assert.ok(calloutLinks.every((d) => d.includes('underline')), calloutLinks.join(', '));
      } finally {
        await hub.close();
      }

      const darkChat = await browser.newPage(`http://127.0.0.1:${port}/demo/chatgpt.html`);
      try {
        await darkChat.evalJs(payload);
        await darkChat.waitFor('document.querySelector(".epc-pill") !== null');
        const pillTheme = await darkChat.evalJs('document.querySelector(".epc-pill").getAttribute("data-epc-theme")');
        assert.strictEqual(pillTheme, 'dark');

        // Drawer toggle works on both desktop (>900px) and narrow viewports (<=900px)
        const drawerToggled = await darkChat.evalJs(`(() => {
          document.querySelector('[data-demo-drawer-toggle]').click();
          return window.innerWidth > 900
            ? document.body.classList.contains('drawer-collapsed')
            : document.querySelector('[data-demo-drawer]').classList.contains('open');
        })()`);
        assert.strictEqual(drawerToggled, true);
      } finally {
        await darkChat.close();
      }

      const lightChat = await browser.newPage(`http://127.0.0.1:${port}/demo/claude.html`);
      try {
        await lightChat.evalJs(payload);
        await lightChat.waitFor('document.querySelector(".epc-pill") !== null');
        const pillTheme = await lightChat.evalJs('document.querySelector(".epc-pill").getAttribute("data-epc-theme")');
        assert.strictEqual(pillTheme, 'light');
      } finally {
        await lightChat.close();
      }
    });

    console.log(`test-browser: ok (${passed} browser suites passed)`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('test-browser failed:', err);
  process.exit(1);
});
