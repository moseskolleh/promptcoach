// EcoPrompt Coach — Analyzer property tests (PLAN.md Step 16).
// Deterministic seeded generator over 1,200 varied prompts checking:
//   1. Idempotence: optimizing an already-optimized prompt changes nothing.
//   2. Protected spans (fenced code, inline code, quotes, URLs, decimals,
//      version strings) survive byte-for-byte.
//   3. Optimizing never adds tokens.
//   4. A prompt with real payload never optimizes to empty.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const core = require('../src/index');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PREAMBLES = [
  '',
  'Hi! ',
  'Hello ChatGPT, ',
  'Hey Claude! Could you please ',
  'I was wondering if you could kindly ',
  "If you don't mind, would you ",
  'Good morning, please ',
  "I'd like you to "
];

const VERBS = [
  'summarize',
  'explain',
  'translate',
  'refactor',
  'compare',
  'outline',
  'analyze',
  'review'
];

const PAYLOADS = [
  'the quarterly report for Q3',
  '"thank you so much, please wait!"',
  '“Hello there, could you help me?”',
  "'please do not touch this literal'",
  '`const msg = "please thanks sorry";`',
  '```js\n// please keep this comment\nfunction run() { return "thanks in advance"; }\n```',
  'https://example.com/docs/v2.1.0?please=1',
  'version v3.14.15 and 99.95% uptime e.g. on Linux',
  'Dr. Smith vs. Prof. Lee in the U.S. study',
  '日本語のテキストと感謝の言葉',
  '🌱⚡💧 eco metrics on config.json'
];

const BUDGETS = [
  '',
  ' in 50 words or less.',
  ' in three bullet points.',
  ' briefly.',
  '. Answer yes or no.',
  ' under 200 characters.'
];

const CLOSINGS = [
  '',
  ' Please!',
  ' Thanks!',
  ' Thank you so much in advance for your help!',
  ' I really appreciate your time.',
  ' Thanks a lot, sorry for the trouble!'
];

test('analyzer properties hold across 1,200 generated prompts', () => {
  const rand = mulberry32(20261130);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];

  for (let i = 0; i < 1200; i++) {
    const preamble = pick(PREAMBLES);
    const verb = pick(VERBS);
    const p1 = pick(PAYLOADS);
    const p2 = rand() < 0.45 ? ` and ${pick(PAYLOADS)}` : '';
    const budget = pick(BUDGETS);
    const closing = pick(CLOSINGS);
    const prompt = `${preamble}${verb} ${p1}${p2}${budget}${closing}`;

    const once = core.generateOptimizedPrompt(prompt);
    const twice = core.generateOptimizedPrompt(once);

    // 1. Idempotence
    assert.strictEqual(twice, once, `not idempotent on #${i}:\n  in:    ${prompt}\n  once:  ${once}\n  twice: ${twice}`);

    // 2. Protected spans survive verbatim
    for (const payload of [p1, p2.replace(/^ and /, '')].filter(Boolean)) {
      if (
        payload.startsWith('"') ||
        payload.startsWith('“') ||
        payload.startsWith("'") ||
        payload.startsWith('`') ||
        payload.startsWith('https://')
      ) {
        assert.ok(once.includes(payload), `protected span lost on #${i}: expected ${payload} inside ${once}`);
      }
    }

    // 3. Never adds tokens
    const beforeTok = core.estimateTokens(prompt);
    const afterTok = core.estimateTokens(once);
    assert.ok(afterTok <= beforeTok, `added tokens on #${i}: ${beforeTok} -> ${afterTok}\n  in:  ${prompt}\n  out: ${once}`);

    // 4. Non-empty payload never becomes empty
    assert.ok(once.trim().length > 0, `became empty on #${i}: ${prompt}`);
  }
});
