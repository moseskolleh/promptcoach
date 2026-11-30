// EcoPrompt Coach — Labeled golden corpus (PLAN.md Step 16).
// Evaluates every prompt in apps/demo/examples.js plus boundary cases and
// asserts detector precision and recall stay above strict floors.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const core = require('../src/index');

function loadDemoExamples() {
  const code = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'apps', 'demo', 'examples.js'), 'utf8');
  const sandbox = { window: {} };
  vm.runInNewContext(code, sandbox);
  return sandbox.window.DEMO_EXAMPLES;
}

// Every demo prompt plus boundary cases, with ground-truth labels:
//   task: expected taskTypeRaw
//   budget: expected outputBudget.kind (or null)
//   special: expected special_query type (or null)
//   polite: whether courtesy phrases should be detected
const CORPUS = [
  // Demo group 1: Trim the fluff
  {
    prompt: 'Hi! I was wondering if you could please help me write a short email to my landlord about a broken heater? Thank you so much in advance for your help!',
    task: 'GENERAL', budget: null, special: null, polite: true
  },
  {
    prompt: 'Would you kindly summarize the key points of our quarterly meeting notes? Thanks a lot!',
    task: 'TEXT_SUMMARIZATION', budget: null, special: null, polite: true
  },
  // Demo group 2: Set an output budget
  {
    prompt: 'Explain how photosynthesis works.',
    task: 'QUESTION_ANSWERING', budget: null, special: null, polite: false
  },
  {
    prompt: 'Explain how photosynthesis works. Answer in 50 words or less, bullet points only.',
    task: 'QUESTION_ANSWERING', budget: 'words', special: null, polite: false
  },
  {
    prompt: 'Is TypeScript a superset of JavaScript? Just yes or no.',
    task: 'CODE_GENERATION', budget: 'yes_no', special: null, polite: false
  },
  // Demo group 3: Skip the LLM entirely
  {
    prompt: "What's the weather forecast for Amsterdam tomorrow?",
    task: 'GENERAL', budget: null, special: 'weather', polite: false
  },
  {
    prompt: 'Calculate a 15% tip on €84.50',
    task: 'GENERAL', budget: null, special: 'math', polite: false
  },
  {
    prompt: 'What is the best pizza restaurant near me open now?',
    task: 'QUESTION_ANSWERING', budget: null, special: 'location', polite: false
  },
  // Demo group 4: Quoted text is payload
  {
    prompt: 'Could you translate "thank you so much for your help" into Japanese, please?',
    task: 'TRANSLATION', budget: null, special: null, polite: true
  },
  {
    prompt: "Define the word 'please' and explain its etymology briefly.",
    task: 'QUESTION_ANSWERING', budget: 'style', special: null, polite: false
  },
  // Demo group 5: Task types & multipliers
  {
    prompt: 'Write a poem about the weather in Paris',
    task: 'CREATIVE_WRITING', budget: null, special: null, polite: false
  },
  {
    prompt: 'Write code to implement an Express endpoint that validates email addresses, with unit tests.',
    task: 'CODE_GENERATION', budget: null, special: null, polite: false
  },
  {
    prompt: 'Do deep research across multiple sources on the environmental impact of data centers and compile a report.',
    task: 'AGENTIC_TASK', budget: null, special: null, polite: false
  },
  {
    prompt: 'Generate image of a solar farm at sunset in watercolor style.',
    task: 'IMAGE_GENERATION', budget: null, special: null, polite: false
  },
  // Additional boundary cases
  {
    prompt: 'How many km is 26.2 miles?',
    task: 'GENERAL', budget: null, special: 'math', polite: false
  },
  {
    prompt: 'What time is it in Tokyo?',
    task: 'GENERAL', budget: null, special: 'time', polite: false
  },
  {
    prompt: 'Analyze this CSV dataset for correlation trends in 3 bullet points.',
    task: 'DATA_ANALYSIS', budget: 'bullets', special: null, polite: false
  },
  {
    prompt: 'Write a detailed essay on the industrial revolution in 2000 words.',
    task: 'CREATIVE_WRITING', budget: 'words', special: null, polite: false
  }
];

function scoreBinary(pairs) {
  let tp = 0, fp = 0, fn = 0;
  for (const [want, got] of pairs) {
    if (want && got && want === got) tp++;
    else if (!want && got) fp++;
    else if (want && !got) fn++;
    else if (want && got && want !== got) { fp++; fn++; }
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : 1;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 1;
  return { tp, fp, fn, precision, recall };
}

test('golden corpus covers every prompt in apps/demo/examples.js and meets precision/recall gates', () => {
  const demoPrompts = loadDemoExamples().flatMap((g) => g.items.map((i) => i.prompt));
  const corpusPrompts = new Set(CORPUS.map((c) => c.prompt));
  for (const p of demoPrompts) {
    assert.ok(corpusPrompts.has(p), `apps/demo/examples.js prompt missing from golden corpus: ${p}`);
  }

  const taskPairs = [];
  const budgetPairs = [];
  const specialPairs = [];
  const politePairs = [];

  for (const row of CORPUS) {
    const a = core.analyzePrompt(row.prompt);
    const gotSpecial = (a.tips.find((t) => t.kind === 'special_query') || {}).type || null;
    const gotBudget = a.outputBudget ? a.outputBudget.kind : null;
    const gotPolite = a.politeWords.totalTokensSaved > 0 ? 'polite' : null;

    taskPairs.push([row.task, a.taskTypeRaw]);
    budgetPairs.push([row.budget, gotBudget]);
    specialPairs.push([row.special, gotSpecial]);
    politePairs.push([row.polite ? 'polite' : null, gotPolite]);

    assert.strictEqual(a.taskTypeRaw, row.task, `task mismatch for: ${row.prompt}`);
    assert.strictEqual(gotBudget, row.budget, `budget mismatch for: ${row.prompt}`);
    assert.strictEqual(gotSpecial, row.special, `special_query mismatch for: ${row.prompt}`);
    assert.strictEqual(gotPolite !== null, row.polite, `polite mismatch for: ${row.prompt}`);
  }

  for (const [name, s] of [
    ['budget', scoreBinary(budgetPairs)],
    ['special_query', scoreBinary(specialPairs)],
    ['polite_words', scoreBinary(politePairs)]
  ]) {
    assert.ok(s.precision >= 0.95 && s.recall >= 0.95, `${name} precision=${s.precision} recall=${s.recall}`);
  }
});
