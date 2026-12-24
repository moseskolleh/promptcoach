// EcoPrompt Coach Core — Prompt Analyzer
// Token estimation, task detection, courtesy-phrase trimming, output-budget
// detection, zero-AI alternatives, and coaching tips. Ported from v1
// (field-tested) with updated model recommendations and tuned multipliers.
//
// Everything here is heuristic and runs on every debounced keystroke, so the
// rules favour precision over recall: a coach that rewrites the wrong word or
// nags about a budget that is already there loses trust faster than one that
// occasionally stays quiet.

'use strict';

// ---------------------------------------------------------------------------
// Token estimation — calibrated against OpenAI cl100k/o200k tokenizers:
// English prose ≈ 4 chars/token, code ≈ 3.5 chars/token. Fenced code blocks
// are counted with their own ratio. CJK scripts (Chinese, Japanese, Korean)
// tokenize at roughly one token per character and emoji at about two, so
// they are counted separately instead of at the Latin 4-chars/token ratio
// (which underestimated a Japanese prompt ~3×). Accuracy ±12% prose /
// ±18% code, which is plenty for behavioural nudges.
// ---------------------------------------------------------------------------

const CJK_CHAR = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿ｦ-ﾟ]/g;
const EMOJI_CHAR = /\p{Extended_Pictographic}/gu;
const FENCED_CODE = /```[\s\S]*?```/g;

function estimateTokens(text) {
  if (!text || text.trim().length === 0) return 0;
  const PROSE = 4;
  const CODE = 3.5;
  let codeChars = 0;
  for (const match of text.match(FENCED_CODE) || []) codeChars += match.length;
  const prose = codeChars ? text.replace(FENCED_CODE, '') : text;
  const cjkChars = (prose.match(CJK_CHAR) || []).length;
  const emojiChars = (prose.match(EMOJI_CHAR) || []).length;
  // Strip rather than subtract: emoji are astral code points (2 UTF-16 units).
  const proseChars = prose.replace(CJK_CHAR, '').replace(EMOJI_CHAR, '').length;
  return Math.max(
    1,
    (proseChars > 0 ? Math.ceil(proseChars / PROSE) : 0) +
      cjkChars +
      emojiChars * 2 +
      (codeChars > 0 ? Math.ceil(codeChars / CODE) : 0)
  );
}

// ---------------------------------------------------------------------------
// Protected spans — quoted text and code are payload, not politeness. The
// courtesy trimmer, the budget detector and the task detector must never
// read (or rewrite) inside them: 'Translate "thank you so much" into
// Japanese' keeps its quote.
// ---------------------------------------------------------------------------

// Each pattern may use capture group 1 as a *prefix* that is matched for
// context but not protected (the single-quote and courtesy-mention rules).
const PROTECTED_SPAN_PATTERNS = [
  /```[\s\S]*?```/g, // fenced code blocks
  /`[^`\n]+`/g, // inline code
  /"[^"\n]+"/g, // double-quoted
  /“[^”\n]+”/g, // curly-quoted
  // Single-quoted, only when the quotes sit on word boundaries so
  // apostrophes ("don't", "user's") are never mistaken for quotes.
  /(^|[\s(,:;])'[^'\n]+'(?=[\s).,:;!?]|$)/gm,
  // Full URLs including query strings and fragments ("?please=1#thanks"),
  // excluding any sentence-ending punctuation right after the URL.
  /https?:\/\/[^\s"'“”‘’<>)\]]+?(?=[.,!?;:]?(?:\s|$|[)"'”’\]]))/gi,
  // Dotted tokens — decimals, URLs, file names, version strings, dotted
  // identifiers ("3.14", "example.com/docs", "config.json", "v2.1.0",
  // "np.array"). A period counts as part of the token only when it sits
  // directly between two token characters, so a sentence-ending period is
  // never swallowed.
  /[^\s"'“”‘’(),;!?]*?[A-Za-z0-9)\]]\.(?=[A-Za-z0-9(\[/\\])(?:[^\s"'“”‘’(),;:!?.]|\.(?=[A-Za-z0-9(\[/\\]))+/g,
  // Abbreviations whose trailing period is not a sentence end ("e.g.",
  // "i.e.", "U.S.", "etc.", "Dr."), so the trimmer neither inserts a space
  // after them nor capitalizes the next word.
  /\b(?:(?:[A-Za-z]\.){2,}|(?:etc|vs|cf|approx|Dr|Mr|Mrs|Ms|Prof|Jr|Sr|Inc|Ltd|Co|Fig|Eq)\.)/g,
  // Courtesy words that are the *subject* of the prompt rather than
  // politeness aimed at the model: "how do you say please in French",
  // "the word sorry", "what does thanks mean", "an email that says sorry".
  /(\b(?:say|says|said|saying|word|words|phrase|term|means?|meaning|translate|translating|spell|spelling|define|pronounce|pronouncing|is|was)\s+(?:the\s+(?:word|phrase|term)\s+)?)(?:please|thanks|thank\s+you|sorry|kindly|hello|hi|hey|excuse\s+me)\b/gi,
  /()\b(?:[Pp]lease|[Tt]hanks|[Tt]hank\s+you|[Ss]orry|[Kk]indly|[Hh]ello)\s+(?:in|into)\s+(?!Advance\b)[A-Z][A-Za-z]+/g,
  /()\b(?:[Pp]lease|[Tt]hanks|[Tt]hank\s+you|[Ss]orry|[Kk]indly)\s+(?:means?|meaning|is\s+(?:a|an|the|used|said|considered|rude|polite))\b/g,
  // "thank you note", "hello world program": compound nouns, not courtesy.
  /()\b(?:[Tt]hank\s+you|[Tt]hanks)\s+(?:note|notes|letter|card|email|e-mail|message|speech|page|gift|present)\b/g,
  /()\b[Hh]ello\s+[Ww]orld\b/g
];

// How many times the protected spans were found, for the one-scan test
// (PLAN.md Step 12).
const ANALYZER_STATS = { spanScans: 0 };

function findProtectedSpans(text) {
  ANALYZER_STATS.spanScans += 1;
  const spans = [];
  for (const pattern of PROTECTED_SPAN_PATTERNS) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(text)) !== null) {
      const prefix = m[1] || '';
      spans.push({ start: m.index + prefix.length, end: m.index + m[0].length });
      if (m[0].length === 0) pattern.lastIndex++;
    }
  }
  // Earliest first; on ties keep the longest so fenced code wins over
  // quotes it contains.
  return spans.sort((a, b) => a.start - b.start || b.end - a.end);
}

/** Blank out these spans (same length, whitespace kept), one slice at a time. */
function maskSpans(text, spans) {
  if (!spans.length) return text;
  let out = '';
  let cursor = 0;
  for (const s of spans) {
    if (s.end <= cursor) continue; // inside a span already masked
    const start = Math.max(s.start, cursor);
    out += text.slice(cursor, start) + text.slice(start, s.end).replace(/\S/g, '\u0000');
    cursor = s.end;
  }
  return out + text.slice(cursor);
}

/**
 * Blank out protected content (same length, whitespace kept) so
 * keyword/phrase regexes can scan the text without matching inside payload.
 */
function maskProtectedSpans(text) {
  return maskSpans(text, findProtectedSpans(text));
}

// ---------------------------------------------------------------------------
// One analysis pass (PLAN.md Step 12). The detectors share a PromptContext
// built once: the text they read, its protected spans, the masked copy, and
// the token count. On a long prompt they read only its first and last 6k
// characters: task verbs sit at the start, budgets ("…in 3 bullets") at the
// end, and the middle of an 86k paste is payload. Tokens are counted on all
// of it.
// ---------------------------------------------------------------------------

const HEURISTIC_EDGE = 6000;

/**
 * @param {string} text
 * @returns {{ text: string, scanned: string, windowed: boolean,
 *   spans: Array<{start: number, end: number}>, masked: string, tokens: number }}
 *   `scanned` is what the detectors read; `spans` and `masked` are over it.
 */
function createPromptContext(text) {
  const full = typeof text === 'string' ? text : '';
  const windowed = full.length > 2 * HEURISTIC_EDGE;
  // A blank line between the edges, so no quote or phrase spans the cut.
  const scanned = windowed ? `${full.slice(0, HEURISTIC_EDGE)}\n\n${full.slice(-HEURISTIC_EDGE)}` : full;
  const spans = findProtectedSpans(scanned);
  return { text: full, scanned, windowed, spans, masked: maskSpans(scanned, spans), tokens: estimateTokens(full) };
}

function isPromptContext(x) {
  return !!x && typeof x === 'object' && typeof x.masked === 'string' && Array.isArray(x.spans);
}

/** The detectors take a prompt's text or its context; text builds one. */
function asContext(input) {
  return isPromptContext(input) ? input : createPromptContext(input);
}

// ---------------------------------------------------------------------------
// Task type detection
//
// Keyword forms: 'plain string' (single word = 2 pts, multi-word = 3 pts),
// { kw: 'why', weight: 1 } for weak cues, or a RegExp (3 pts) for verbs that
// only mean one thing in context ("draw a cat" is an image request, "draw
// conclusions" is not). A keyword in the first few words of the prompt —
// where the verb lives — earns a bonus, and exact ties go to the type whose
// cue appears earliest, so "Summarize this essay" is a summary, not creative
// writing.
// ---------------------------------------------------------------------------

const LEADING_WINDOW = 12; // chars after the courtesy preamble
const LEADING_BONUS = 2;
// "Hi! Could you please summarize…" — the verb comes after the preamble.
const COURTESY_PREAMBLE = /^\s*(?:(?:hi|hey|hello|greetings)[,!.\s]+)?(?:i\s+was\s+wondering\s+if\s+you\s+)?(?:(?:could|can|would)\s+you\s+)?(?:please\s+)?(?:kindly\s+)?(?:help\s+me\s+)?/i;

const IMAGE_NOUNS =
  'image|picture|photo|photograph|logo|scene|portrait|diagram|icon|character|landscape|poster|painting|cartoon|comic|map|avatar|banner|thumbnail|cat|dog|city|sunset|house|tree|car|robot|dragon|castle|forest|mountain|beach';

const TASK_TYPES = {
  IMAGE_GENERATION: {
    keywords: [
      'generate image', 'create image', 'generate a picture', 'create a picture', 'make an image', 'make a picture',
      'image of', 'picture of', 'photo of', 'illustration', 'artwork', 'photorealistic', 'watercolor', 'wallpaper',
      'logo', 'painting', 'sketch of', 'drawing of',
      new RegExp(`\\b(?:draw|illustrate|sketch|paint|render)\\s+(?:me\\s+)?(?:an?\\s+|the\\s+)?(?:\\w+\\s+){0,2}?(?:${IMAGE_NOUNS})\\b`, 'i'),
      /\bdraw\s+(?:me\s+)?an?\s+(?!conclusions?\b|comparisons?\b|distinctions?\b|parallels?\b|inferences?\b|line\s+between)\w+/i
    ],
    energyMultiplier: 3.0,
    typicalOutputTokens: 50,
    displayName: 'Image generation',
    description: 'Diffusion models use roughly 3× the energy of a text task'
  },
  AGENTIC_TASK: {
    keywords: ['research', 'analyze multiple', 'compare sources', 'investigate', 'browse', 'find information', 'multi-step', 'agent', 'compile report', 'deep research'],
    energyMultiplier: 2.0,
    typicalOutputTokens: 800,
    displayName: 'Agentic / research task',
    description: 'Multiple chained model calls multiply the footprint'
  },
  CODE_GENERATION: {
    keywords: [
      'write code', 'create function', 'implement', 'debug', 'refactor', 'fix bug', 'bug', 'code', 'function',
      'python script', 'bash script', 'shell script', 'script that', 'algorithm', 'api', 'endpoint', 'unit test',
      'component', 'compile', 'stack trace', 'exception', 'syntax', 'react component', 'in react', 'react app',
      'react hook', 'python', 'javascript', 'typescript', 'sql', 'regex', 'html', 'css', 'bash', 'json'
    ],
    energyMultiplier: 1.2,
    typicalOutputTokens: 400,
    displayName: 'Code generation',
    description: 'Longer outputs than average — be specific to avoid retries'
  },
  CREATIVE_WRITING: {
    keywords: ['write story', 'write a story', 'story about', 'poem', 'essay', 'blog post', 'narrative', 'fiction', 'screenplay', 'short story', 'creative writing', 'haiku', 'limerick', 'song lyrics', 'write a song'],
    energyMultiplier: 1.3,
    typicalOutputTokens: 600,
    displayName: 'Creative writing',
    description: 'Outputs tend to run long'
  },
  DATA_ANALYSIS: {
    keywords: ['analyze data', 'analyze this data', 'analyze this', 'interpret', 'statistics', 'trends', 'insights', 'metrics', 'correlation', 'dataset', 'spreadsheet', 'csv'],
    energyMultiplier: 1.4,
    typicalOutputTokens: 500,
    displayName: 'Data analysis',
    description: 'Complex reasoning — consider a reasoning-light model first'
  },
  TEXT_SUMMARIZATION: {
    keywords: ['summarize', 'summarise', 'summary', 'tldr', 'key points', 'condense', 'main ideas', 'recap'],
    energyMultiplier: 0.7,
    typicalOutputTokens: 150,
    displayName: 'Summarization',
    description: 'Short outputs keep the footprint low'
  },
  TRANSLATION: {
    keywords: ['translate', 'translation', 'in spanish', 'in french', 'in german', 'in japanese', 'in chinese', 'in italian', 'in dutch', 'in portuguese', 'to english', 'into english', 'localize', 'localise'],
    energyMultiplier: 0.6,
    typicalOutputTokens: null, // ≈ input length
    displayName: 'Translation',
    description: 'Efficient task — small models do this well'
  },
  QUESTION_ANSWERING: {
    keywords: [
      'what is', 'what are', 'how to', 'how do', 'tell me about', 'describe', 'define', 'explain',
      { kw: 'why', weight: 1 }, { kw: 'when', weight: 1 }, { kw: 'where', weight: 1 }, { kw: 'who', weight: 1 }
    ],
    energyMultiplier: 0.8,
    typicalOutputTokens: 200,
    displayName: 'Q&A',
    description: 'Simple and efficient'
  },
  GENERAL: {
    keywords: [],
    energyMultiplier: 1.0,
    typicalOutputTokens: 300,
    displayName: 'General',
    description: 'Standard task'
  }
};

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// analyzePrompt runs on every debounced keystroke (including inside host
// chat pages via the content script), so keyword regexes are compiled once
// here instead of per call (~100 patterns per analysis otherwise).
const KEYWORD_PATTERN_CACHE = new Map();

function keywordPattern(keyword) {
  let pattern = KEYWORD_PATTERN_CACHE.get(keyword);
  if (!pattern) {
    pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(keyword.trim())}($|[^a-z0-9])`, 'i');
    KEYWORD_PATTERN_CACHE.set(keyword, pattern);
  }
  return pattern;
}

/** Match one keyword entry; returns { index, weight } or null. */
function keywordMatch(lowerText, entry) {
  if (entry instanceof RegExp) {
    const m = entry.exec(lowerText);
    return m ? { index: m.index, weight: 3 } : null;
  }
  const kw = typeof entry === 'string' ? entry : entry.kw;
  if (!kw || !kw.trim()) return null;
  const m = keywordPattern(kw).exec(lowerText);
  if (!m) return null;
  const weight = typeof entry === 'string' ? (kw.trim().split(/\s+/).length > 1 ? 3 : 2) : entry.weight;
  return { index: m.index + m[1].length, weight };
}

function matchesKeyword(lowerText, keyword) {
  return keywordMatch(lowerText, keyword) !== null;
}

function detectTaskType(input) {
  const lowerText = asContext(input).masked.toLowerCase();
  const preamble = (lowerText.match(COURTESY_PREAMBLE) || [''])[0].length;
  const leadingEnd = preamble + LEADING_WINDOW;
  let detected = 'GENERAL';
  let maxScore = 0;
  let bestPos = Infinity;
  for (const [type, config] of Object.entries(TASK_TYPES)) {
    if (!config.keywords.length) continue;
    let score = 0;
    let firstPos = Infinity;
    for (const entry of config.keywords) {
      const hit = keywordMatch(lowerText, entry);
      if (!hit) continue;
      score += hit.weight + (hit.index < leadingEnd ? LEADING_BONUS : 0);
      if (hit.index < firstPos) firstPos = hit.index;
    }
    if (score > maxScore || (score > 0 && score === maxScore && firstPos < bestPos)) {
      maxScore = score;
      bestPos = firstPos;
      detected = type;
    }
  }
  const cfg = TASK_TYPES[detected];
  return {
    type: detected,
    displayName: cfg.displayName,
    description: cfg.description,
    confidence: Math.min(100, maxScore * 15),
    energyMultiplier: cfg.energyMultiplier
  };
}

// ---------------------------------------------------------------------------
// Output-budget detection. Response length is the dominant energy driver
// (see docs/METHODOLOGY.md), so a prompt that already caps its answer
// ("in 50 words", "one sentence", "bullet points only") gets a lower output
// estimate and credit in the tips instead of the "set an output budget" nag.
//
// A length phrase only counts as a budget when it is *about the answer*:
// it ends the clause ("…in two sentences."), follows a directive verb
// ("answer in 50 words and cite…"), or opens the prompt. "The use of commas
// in a sentence I will paste" and "return yes or no strings" are content.
// Negated phrases ("do not answer with just yes or no") never count.
// ---------------------------------------------------------------------------

const WORDS_TO_TOKENS = 4 / 3; // ≈ 0.75 English words per token
const CHARS_TO_TOKENS = 1 / 4;
const SENTENCE_TOKENS = 25;
const PARAGRAPH_TOKENS = 100;
const LINE_TOKENS = 15;
const BULLET_TOKENS = 20; // a terse bullet
const LIST_ITEM_TOKENS = 35; // "5 reasons", "3 examples" — items get elaborated

const NUMBER_WORDS = {
  a: 1, an: 1, single: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, dozen: 12, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  hundred: 100
};
const NUM = '(\\d{1,4}|a|an|single|one|two|three|four|five|six|seven|eight|nine|ten|dozen|twenty|thirty|forty|fifty|hundred)';
const COUNT_UNIT = '(sentence|paragraph|line|bullet(?:\\s+point)?|point|item|step)';
const LIST_NOUN = '(bullet(?:\\s+point)?|point|item|reason|example|tip|step|way|option|idea|suggestion|fact|question|takeaway|pro|con|recommendation|sentence|paragraph|line|word)';
const CAP_PREFIX = '(?:\\b(?:under|at\\s+most|no\\s+more\\s+than|max(?:imum)?\\.?(?:\\s+of)?|within|up\\s+to|limit(?:ed)?\\s+(?:it\\s+|the\\s+\\w+\\s+)?to|keep\\s+(?:it\\s+)?(?:under|to|below))|≤|<=|<)';
const CAP_SUFFIX = '(?:max(?:imum)?\\.?|only|tops|at\\s+most|or\\s+(?:less|fewer))';

// Context checks (see the section comment above).
const DIRECTIVE_BEFORE = /\b(?:answer|reply|respond|explain|describe|summari[sz]e|say|put|keep|write|tell|give|express|state|define|rewrite|condense|list|provide|limit|cap|stay|be|make|outline|recap|compress|shorten|reduce|cut|stick)\b[^.!?\n]*$/i;
const NEGATION_BEFORE = /\b(?:not|don'?t|do\s+not|never|avoid|without|no|rather\s+than|instead\s+of)\s+(?:\w+\s+){0,2}$/i;
const ARTICLE_ONLY_BEFORE = /^\s*(?:(?:give|write|send|make)\s+(?:me\s+|us\s+)?)?(?:a|an|the|just\s+a|only\s+a)?\s*$/i;
// "A two-sentence summary…" is a budget; "the 3-line function…" is content.
const ANSWER_NOUN_AFTER = /^\s+(?:summary|answer|reply|response|overview|explanation|description|version|recap|abstract|synopsis|bio|pitch|blurb|intro|introduction|outline|brief|note|list|tl;?dr|takeaway|verdict|review|comparison)\b/i;
const CLAUSE_END_AFTER = /^\s*(?:$|[.!?,;:)\]\n—–]|-\s|max(?:imum)?\b|only\b|tops\b|please\b|thanks|thank\s+you|or\s+(?:less|fewer)|and\b|if\b|so\b|then\b|but\b|for\s+(?:me|us|each|every)\b|per\b|each\b|about\b|on\b|explaining\b|covering\b|describing\b|summarizing\b)/i;
const CONTENT_AFTER = /^\s*(?:that|which|who|whose|where|when|i\s+will|i'll|i\s+wrote|i\s+pasted|below|above|attached|synonyms?|strings?|values?|booleans?|answers?\s+(?:are|were))\b/i;

function budgetContext(scannable, m, mode) {
  const before = scannable.slice(Math.max(0, m.index - 60), m.index);
  if (NEGATION_BEFORE.test(before)) return false;
  if (mode === 'explicit') return true;
  const after = scannable.slice(m.index + m[0].length);
  if (CONTENT_AFTER.test(after)) return false;
  if (CLAUSE_END_AFTER.test(after)) return true;
  if (mode === 'end') return false;
  if (!before.trim()) return true; // the prompt opens with the constraint
  if (ARTICLE_ONLY_BEFORE.test(before) && ANSWER_NOUN_AFTER.test(after)) return true;
  return DIRECTIVE_BEFORE.test(before);
}

function toNumber(s) {
  const key = String(s).toLowerCase();
  if (NUMBER_WORDS[key] !== undefined) return NUMBER_WORDS[key];
  const n = Number(key);
  return Number.isFinite(n) ? n : 1;
}

function unitTokens(unit) {
  const u = unit.toLowerCase();
  if (u.startsWith('sentence')) return SENTENCE_TOKENS;
  if (u.startsWith('paragraph')) return PARAGRAPH_TOKENS;
  if (u.startsWith('line')) return LINE_TOKENS;
  if (u.startsWith('bullet') || u.startsWith('point')) return BULLET_TOKENS;
  if (u.startsWith('word')) return WORDS_TO_TOKENS;
  return LIST_ITEM_TOKENS;
}

function unitKind(unit) {
  const u = unit.toLowerCase();
  if (u.startsWith('sentence')) return 'sentence';
  if (u.startsWith('paragraph')) return 'paragraph';
  if (u.startsWith('line')) return 'lines';
  if (u.startsWith('bullet') || u.startsWith('point')) return 'bullets';
  if (u.startsWith('word')) return 'words';
  return 'items';
}

function countedBudget(m, unit) {
  const n = toNumber(m[1]);
  return {
    kind: unitKind(unit),
    phrase: m[0].trim(),
    capTokens: Math.max(8, Math.round(n * unitTokens(unit)))
  };
}

// Hard caps with an explicit count. { pattern, mode }: 'explicit' patterns
// carry their own directive ("give me 5 bullet points", "3 sentences max")
// and are accepted anywhere; the rest go through budgetContext().
const COUNTED_BUDGETS = [
  // "3 sentences max", "two paragraphs only", "5 bullets tops"
  { pattern: new RegExp(`\\b${NUM}\\s+(?:short\\s+|brief\\s+)?${COUNT_UNIT}s?\\s*,?\\s*${CAP_SUFFIX}\\b`, 'i'), mode: 'explicit' },
  // "give me 5 bullet points", "list 3 reasons", "suggest four options"
  { pattern: new RegExp(`\\b(?:give|list|provide|name|suggest|share|generate|offer|tell|write|outline)\\s+(?:me\\s+|us\\s+)?(?:up\\s+to\\s+|at\\s+most\\s+|no\\s+more\\s+than\\s+|only\\s+|just\\s+)?${NUM}\\s+(?:short\\s+|brief\\s+|quick\\s+|key\\s+|main\\s+|top\\s+|good\\s+|concrete\\s+|practical\\s+)?${LIST_NOUN}s?\\b`, 'i'), mode: 'explicit' },
  // "the top 5 reasons", "3 key takeaways"
  { pattern: new RegExp(`\\b(?:top|best|main|key|first)\\s+${NUM}\\s+${LIST_NOUN}s?\\b`, 'i'), mode: 'explicit' },
  // "in two sentences", "within 3 paragraphs", "as 5 bullet points", "in a single line"
  { pattern: new RegExp(`\\b(?:in|within|as|using|to|under|at\\s+most|no\\s+more\\s+than|max(?:imum)?\\.?(?:\\s+of)?|up\\s+to|just|only)\\s+(?:just\\s+|only\\s+|about\\s+|around\\s+|roughly\\s+|a\\s+)?${NUM}\\s+(?:short\\s+|brief\\s+|quick\\s+|concise\\s+)?${COUNT_UNIT}s?\\b`, 'i'), mode: 'context' },
  // "a two-sentence summary", "3-bullet overview", "one-line answer"
  { pattern: new RegExp(`\\b${NUM}-${COUNT_UNIT}\\b`, 'i'), mode: 'context' }
];

const SOFT_BUDGETS = [
  { pattern: /\b(?:bullet\s+points?\s+only|only\s+bullet\s+points?|just\s+(?:the\s+)?bullet\s+points?|(?:in|as)\s+bullet\s+points?)\b/i, factor: 0.6 },
  { pattern: /\b(?:just|only)\s+(?:the\s+)?(?:answer|code|command|number|name|result|value|final\s+answer)\b|\bcode\s+only\b|\bonly\s+(?:the\s+)?code\b|\bno\s+(?:prose|preamble|explanations?(?:\s+(?:needed|necessary|required|please))?|commentary)\b/i, factor: 0.4 },
  { pattern: /\b(?:a\s+few|a\s+couple\s+of|two\s+or\s+three|three\s+or\s+four)\s+(?:words|sentences|lines|bullets?|bullet\s+points|points)\b/i, factor: 0.5 },
  { pattern: /\b(?:briefly|be\s+brief|be\s+concise|concise(?:ly)?|keep\s+(?:it|this|the\s+(?:answer|response|reply))\s+(?:short|brief|tight|to\s+the\s+point)|short\s+answer|in\s+short(?![-\w])|(?:a\s+)?(?:brief|short|quick)\s+(?:summary|overview|answer|explanation|description|reply|response|version|recap)|without\s+(?:any\s+)?explanation)\b/i, factor: 0.5 },
  { pattern: /\bno\s+(?:fluff|filler|padding)\b|\bget\s+to\s+the\s+point\b|\bskip\s+the\s+(?:intro|introduction|preamble)\b/i, factor: 0.7 },
  { pattern: /\btl;?dr\b|\bone-?liner\b/i, factor: 0.4 }
];

/**
 * Detect an explicit output-length constraint in the prompt.
 * Returns { kind, phrase, capTokens } for hard caps ("50 words",
 * "one sentence", "yes or no"), { kind: 'style', phrase, factor } for soft
 * brevity cues ("briefly", "bullet points only"), or null.
 */
function detectOutputBudget(input) {
  const ctx = asContext(input);
  if (!ctx.text) return null;
  const scannable = ctx.masked;
  const match = (re) => scannable.match(re);

  // Strongest signals first: yes/no and one-word answers.
  let m = match(/\b(?:answer\s+|reply\s+|respond\s+)?(?:with\s+)?(?:just\s+|only\s+|simply\s+)?yes\s+or\s+no\b/i);
  if (m && budgetContext(scannable, m, /^(?:answer|reply|respond|just|only|simply)/i.test(m[0]) ? 'explicit' : 'end')) {
    return { kind: 'yes_no', phrase: m[0].trim(), capTokens: 8 };
  }

  m = match(/\b(?:in|with)\s+(?:just\s+)?(?:one|a\s+single|1)\s+word\b|\b(?:one|single)-word\s+(?:answer|reply|response)\b/i);
  if (m && budgetContext(scannable, m, 'end')) return { kind: 'word', phrase: m[0].trim(), capTokens: 6 };

  // Word counts: "in 50 words", "under 100 words", "50 words max", "a 100-word summary".
  m = match(new RegExp(`${CAP_PREFIX}\\s*${NUM}\\s*words?\\b`, 'i'));
  if (m && budgetContext(scannable, m, 'explicit')) {
    return { kind: 'words', phrase: m[0].trim(), capTokens: Math.max(8, Math.round(toNumber(m[1]) * WORDS_TO_TOKENS)) };
  }
  m = match(new RegExp(`\\b${NUM}\\s*words?\\s*,?\\s*${CAP_SUFFIX}\\b`, 'i'));
  if (m && budgetContext(scannable, m, 'explicit')) {
    return { kind: 'words', phrase: m[0].trim(), capTokens: Math.max(8, Math.round(toNumber(m[1]) * WORDS_TO_TOKENS)) };
  }
  m = match(new RegExp(`\\b(?:in|around|about|roughly|approximately)\\s+${NUM}\\s*words?\\b`, 'i')) ||
    match(new RegExp(`\\b${NUM}-word\\b`, 'i'));
  if (m && budgetContext(scannable, m, 'context')) {
    return { kind: 'words', phrase: m[0].trim(), capTokens: Math.max(8, Math.round(toNumber(m[1]) * WORDS_TO_TOKENS)) };
  }

  // Token counts: "under 200 tokens", "max 150 tokens".
  m = match(new RegExp(`${CAP_PREFIX}\\s*(\\d{1,5})\\s*tokens?\\b`, 'i'));
  if (m && budgetContext(scannable, m, 'explicit')) return { kind: 'tokens', phrase: m[0].trim(), capTokens: Math.max(8, Number(m[1])) };

  // Character counts: "under 280 characters", "200 chars max".
  m = match(new RegExp(`(?:${CAP_PREFIX}|\\bin)\\s*(\\d{1,5})\\s*(?:characters|chars)\\b`, 'i')) ||
    match(new RegExp(`\\b(\\d{1,5})\\s*(?:characters|chars)\\s*,?\\s*${CAP_SUFFIX}\\b`, 'i'));
  if (m && budgetContext(scannable, m, 'explicit')) {
    return { kind: 'characters', phrase: m[0].trim(), capTokens: Math.max(4, Math.round(Number(m[1]) * CHARS_TO_TOKENS)) };
  }

  // Counted units: sentences, paragraphs, lines, bullets, list items.
  for (const { pattern, mode } of COUNTED_BUDGETS) {
    m = match(pattern);
    if (m && budgetContext(scannable, m, mode)) return countedBudget(m, m[2]);
  }

  for (const soft of SOFT_BUDGETS) {
    const sm = match(soft.pattern);
    if (sm && budgetContext(scannable, sm, 'explicit')) return { kind: 'style', phrase: sm[0].trim(), factor: soft.factor };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Zero-AI alternatives — some queries shouldn't go to an LLM at all.
// Cues are scoped to *lookups* of live information: "what's the weather
// tomorrow" (not "explain how weather radar works"), "what time is it in
// Tokyo" (not "the concept of time in physics"), "pizza near me" (not
// "where is the bug in this code").
// ---------------------------------------------------------------------------

// A prompt that asks *why* or *how* something works is a conceptual
// question, not a lookup.
const EXPLANATORY_CUE = /\b(?:why|how\s+(?:does|do|is|are|can|could|did|would)|explain|what\s+causes|what\s+makes|history\s+of|difference\s+between|compare|write|essay|poem|story)\b/i;

// Real arithmetic: two numbers with an operator, a percentage of a number, a
// currency amount, or a number with a physical unit to convert.
const UNIT_WORD = '(?:kg|kilograms?|g|grams?|lbs?|pounds?|oz|ounces?|km|kilomet(?:er|re)s?|m|met(?:er|re)s?|cm|mm|miles?|feet|ft|inch(?:es)?|yards?|l|lit(?:er|re)s?|ml|gallons?|cups?|°[cf]?|celsius|fahrenheit|kelvin|mph|kph|km\\/h|hours?|minutes?|seconds?|days?|weeks?|years?|usd|eur|gbp|jpy|dollars?|euros?|pounds?|yen|percent|bytes?|kb|mb|gb|tb)';
const ARITHMETIC_PATTERNS = [
  /\d\s*[+\-*/×÷^]\s*\d/, // 3 + 4, 3.14 * 2
  /\d+(?:\.\d+)?\s*%/, // 15%
  /[$€£¥]\s*\d/, // €84.50
  new RegExp(`\\b\\d+(?:[.,]\\d+)?\\s*${UNIT_WORD}\\b`, 'i'), // 70 kg, 5 km, 32°F
  /\b(?:sum|total|average|mean|median)\s+of\s+[\d,.\s]+\d/i, // sum of 3, 4, 5
  /\d\s*(?:times|plus|minus|divided\s+by|over)\s*\d/i // 12 times 8
];

function looksArithmetic(text) {
  return ARITHMETIC_PATTERNS.some((p) => p.test(text));
}

const PLACE = "[A-Z][A-Za-z'-]+(?:\\s+[A-Z][A-Za-z'-]+)*";
const VENUE = '(?:restaurants?|cafes?|cafés?|coffee(?:\\s+shops?)?|pharmac(?:y|ies)|drugstores?|gas\\s+stations?|petrol\\s+stations?|hospitals?|hotels?|atms?|banks?|supermarkets?|grocery(?:\\s+stores?)?|stores?|shops?|stations?|airports?|parking|bars?|pubs?|gyms?|toilets?|bathrooms?|pizza|sushi|dentists?|doctors?|clinics?|vets?|libraries|library|museums?|beach(?:es)?|parks?)';

// Each cue has a case-insensitive keyword form and, where a capitalized
// place name is the signal ("weather in Paris", "Where is Kyoto?"), a
// case-sensitive form.
const LOCATION_RE = new RegExp(
  `\\bnear\\s+me\\b|\\bnearby\\b|\\bdirections?\\s+to\\b|\\bhow\\s+(?:do\\s+i|to)\\s+get\\s+to\\b|\\bwhere\\s+is\\s+the\\s+(?:nearest|closest)\\b|` +
  `\\b(?:nearest|closest)\\s+${VENUE}\\b|\\bopen\\s+(?:now|right\\s+now|late|tonight|24\\s*hours)\\b`, 'i');
const LOCATION_PLACE_RE = new RegExp(
  `\\b${VENUE}\\s+(?:in|around|near|close\\s+to)\\s+${PLACE}|\\b[Ww]here\\s+(?:is|are)\\s+(?:the\\s+)?${PLACE}\\s*\\??\\s*$`, 'm');
const WEATHER_RE = new RegExp(
  `\\bwhat(?:'s|\\s+is|\\s+will)\\s+the\\s+weather\\b|\\bweather\\s+(?:today|tomorrow|tonight|now|right\\s+now|this\\s+(?:week|weekend|afternoon|morning|evening)|forecast|report|for\\s+(?:today|tomorrow|tonight|this|next))|` +
  `\\b(?:today's|tomorrow's|tonight's|this\\s+week's)\\s+(?:weather|forecast)\\b|\\bforecast\\s+for\\b|\\bwill\\s+it\\s+(?:rain|snow|be\\s+sunny|be\\s+cold|be\\s+hot)\\b|\\bis\\s+it\\s+(?:going\\s+to\\s+)?(?:rain|snow)(?:ing)?\\b|` +
  `\\btemperature\\s+(?:today|tomorrow|right\\s+now|outside)\\b`, 'i');
const WEATHER_PLACE_RE = new RegExp(`\\b(?:weather|temperature|forecast)\\s+(?:in|for)\\s+${PLACE}`);
const TIME_RE = new RegExp(
  `\\bwhat(?:'s|\\s+is)\\s+the\\s+(?:current\\s+|local\\s+)?(?:time|date|day)\\b|\\bwhat\\s+time\\s+is\\s+it\\b|\\bcurrent\\s+(?:time|date)\\b|` +
  `\\b(?:today's|todays)\\s+date\\b|\\bwhat\\s+(?:day|date)\\s+is\\s+(?:it|today)\\b`, 'i');
const TIME_PLACE_RE = new RegExp(`\\btime\\s+(?:right\\s+)?now\\s+in\\s+${PLACE}|\\btime\\s+in\\s+${PLACE}\\s*\\??\\s*$`, 'm');
const MATH_CUE_RE = /\b(?:calculate|compute|how\s+much\s+is|how\s+many\s+\S+\s+(?:is|are|in)\b|convert|percentage|what\s+is\s+the\s+total|add\s+up|what\s+is|what's)\b/i;

const SPECIAL_QUERY_RULES = [
  {
    // Arithmetic first: "round 3.7 to the nearest integer" is math, not maps.
    test: (t) => MATH_CUE_RE.test(t) && looksArithmetic(t),
    result: {
      type: 'math',
      title: 'Use a calculator',
      description: 'A calculator or spreadsheet is exact and instant; LLMs can make arithmetic mistakes.',
      impact: 'Exact answer, ~zero energy',
      savingsPercent: 100
    }
  },
  {
    test: (t) => LOCATION_RE.test(t) || LOCATION_PLACE_RE.test(lowerSentenceStarts(t)),
    result: {
      type: 'location',
      title: 'Use a maps app instead',
      description: 'Maps apps give real-time, accurate results for places and directions — an LLM may hallucinate them.',
      impact: 'Better answer, ~zero AI energy',
      savingsPercent: 100
    }
  },
  {
    test: (t) => WEATHER_RE.test(t) || WEATHER_PLACE_RE.test(lowerSentenceStarts(t)),
    result: {
      type: 'weather',
      title: 'Use a weather app',
      description: 'LLMs don\'t know current weather. A weather app is instant, accurate, and nearly free in energy.',
      impact: 'Better answer, ~zero AI energy',
      savingsPercent: 100
    }
  },
  {
    test: (t) => TIME_RE.test(t) || TIME_PLACE_RE.test(lowerSentenceStarts(t)),
    result: {
      type: 'time',
      title: 'Check your device clock',
      description: 'Time and date are on your device already — no model call needed.',
      impact: 'Instant answer, zero energy',
      savingsPercent: 100
    }
  }
];

function detectSpecialQueryType(input) {
  const ctx = asContext(input);
  if (!ctx.text) return null;
  const scannable = ctx.masked;
  // Decimals ("26.2 miles", "3.14 * 2") are protected spans for the trimmer,
  // so scannable masks them; mask only quotes and code when checking math.
  const quoteOrCode = ctx.spans.filter((s) => /^['"`“‘]/.test(ctx.scanned.slice(s.start, s.start + 1)));
  const mathScannable = maskSpans(ctx.scanned, quoteOrCode);
  const conceptual = EXPLANATORY_CUE.test(scannable);
  for (const rule of SPECIAL_QUERY_RULES) {
    if (rule.result.type !== 'math' && conceptual) continue;
    if (rule.test(rule.result.type === 'math' ? mathScannable : scannable)) return rule.result;
  }
  return null;
}

/** Lowercase the first letter of every sentence so "Weather in Paris" still reads as weather + place. */
function lowerSentenceStarts(text) {
  return text.replace(/(^|[.!?\n]\s*)([A-Z])(?=[a-z])/g, (_, p, c) => p + c.toLowerCase());
}

// ---------------------------------------------------------------------------
// Courtesy-phrase trimming. Order matters: compound phrases first so removal
// leaves no orphan fragments ("thanks in advance" before "thanks").
//
// Auxiliary-verb phrases ("could you", "if you could", "I'd like to") are
// only courtesy at the start of a clause; mid-sentence they carry meaning
// ("tell me if you can run this", "what would you recommend"). Those
// patterns capture the clause boundary in group 1 (`anchored: true`) and
// the trimmer keeps it.
// ---------------------------------------------------------------------------

const CLAUSE_START = '(^\\s*|[.!?;:,\\n—–]\\s*)';

const POLITE_PHRASES = [
  { pattern: /\bthank\s+you\s+(?:so\s+much\s+|very\s+much\s+|kindly\s+)?(?:in\s+advance\s+)?for\s+(?:your\s+)?(?:help|time|assistance|consideration|patience)[.!]?/gi, word: 'thank you for your help', tokens: 6 },
  { pattern: /\bthanks\s+(?:so\s+much\s+|a\s+lot\s+|a\s+million\s+)?(?:in\s+advance\s+)?for\s+(?:your\s+)?(?:help|time|assistance|consideration|patience)[.!]?/gi, word: 'thanks for your help', tokens: 5 },
  { pattern: /\bthanks?\s+(?:so\s+much\s+|very\s+much\s+|a\s+lot|a\s+million)?\s*in\s+advance[.!]?/gi, word: 'thanks in advance', tokens: 4 },
  { pattern: /\bthank\s+you\s+(?:so\s+much|very\s+much|kindly)[.!]?/gi, word: 'thank you so much', tokens: 4 },
  { pattern: /\bthanks\s+(?:so\s+much|a\s+lot|a\s+million|a\s+ton)[.!]?/gi, word: 'thanks a lot', tokens: 3 },
  { pattern: /\bi\s+(?:really\s+|truly\s+)?appreciate\s+(?:it|your\s+help|your\s+time|the\s+help)[.!]?/gi, word: 'I appreciate it', tokens: 4 },
  { pattern: new RegExp(`${CLAUSE_START}i\\s+was\\s+wondering\\s+if\\s+you\\s+(?:could|would|can)\\b`, 'gi'), word: 'I was wondering if you could', tokens: 6, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}i\\s+was\\s+wondering\\s+if\\b`, 'gi'), word: 'I was wondering if', tokens: 4, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}i\\s+just\\s+wanted\\s+to\\s+(?:ask|know|check)\\b`, 'gi'), word: 'I just wanted to ask', tokens: 4, anchored: true },
  // "if it's possible, could you…" — courtesy only when it hedges a request.
  { pattern: new RegExp(`${CLAUSE_START}if\\s+(?:it'?s|it\\s+is)\\s+(?:not\\s+too\\s+much(?:\\s+trouble)?|possible|ok(?:ay)?)(?=\\s*,|\\s+(?:could|can|would)\\s+you\\b|\\s+please\\b)`, 'gi'), word: "if it's possible", tokens: 5, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}if\\s+you\\s+don'?t\\s+mind\\b`, 'gi'), word: "if you don't mind", tokens: 4, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}would\\s+you\\s+mind\\b`, 'gi'), word: 'would you mind', tokens: 3, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}if\\s+you\\s+(?:could|would|can)\\b\\s*,?`, 'gi'), word: 'if you could', tokens: 3, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}i\\s+would\\s+like\\s+(?:you\\s+)?to\\b`, 'gi'), word: 'I would like to', tokens: 4, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}i'd\\s+like\\s+(?:you\\s+)?to\\b`, 'gi'), word: "I'd like to", tokens: 3, anchored: true },
  // Greetings only when they are greetings: "Hi!", "Hello there,", "Hey ChatGPT," —
  // never "Hello world program" or "Hi-fi".
  { pattern: /^\s*(?:hi|hey|hello|greetings|good\s+(?:morning|afternoon|evening))(?:\s+there)?(?:\s+(?:chatgpt|claude|gemini|copilot|assistant|ai|everyone|all|team|friend))?(?=[,!.]|\s+(?:please|could|can|would|i\b|i'm|i'd|i've|so\b|quick\b))[,!.\s]*/i, word: 'hi', tokens: 1 },
  { pattern: new RegExp(`${CLAUSE_START}could\\s+you\\b`, 'gi'), word: 'could you', tokens: 2, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}would\\s+you\\b`, 'gi'), word: 'would you', tokens: 2, anchored: true },
  { pattern: new RegExp(`${CLAUSE_START}can\\s+you\\b`, 'gi'), word: 'can you', tokens: 2, anchored: true },
  { pattern: /\bthank\s+you\b/gi, word: 'thank you', tokens: 2 },
  { pattern: /\bplease\b/gi, word: 'please', tokens: 1 },
  { pattern: /\bthanks\b/gi, word: 'thanks', tokens: 1 },
  { pattern: /\bkindly\b/gi, word: 'kindly', tokens: 1 },
  { pattern: /\bsorry\b/gi, word: 'sorry', tokens: 1 }
];

/** Replacement that drops the phrase but keeps its clause-boundary prefix. */
function removePhrase(text, phrase, filler) {
  return text.replace(phrase.pattern, (m, p) => {
    const prefix = phrase.anchored ? (p || '') : '';
    return prefix + (filler === ' ' ? ' ' : filler.repeat(m.length - prefix.length));
  });
}

function detectPoliteWords(input) {
  // Quoted text and code are payload — courtesy words inside them don't count.
  let scannable = asContext(input).masked;
  const found = [];
  let totalTokensSaved = 0;
  for (const phrase of POLITE_PHRASES) {
    const matches = scannable.match(phrase.pattern);
    if (matches) {
      found.push({
        phrase: phrase.word,
        count: matches.length,
        tokensSaved: phrase.tokens * matches.length,
        example: matches[0].replace(/^[\s.!?;:,\n—–]+/, '').trim()
      });
      totalTokensSaved += phrase.tokens * matches.length;
      // Consume the match so a shorter pattern later in the list ("thanks")
      // can't count the same words again ("thanks in advance for your help"
      // used to be counted three times).
      scannable = removePhrase(scannable, phrase, ' ');
    }
  }
  return { found, totalTokensSaved };
}

/**
 * The prompt with courtesy phrases trimmed. Takes the text, or a context: one
 * that read the whole prompt lends its spans; a long prompt's edges can't, as
 * the trimmed prompt is all of it.
 */
function generateOptimizedPrompt(input) {
  const ctx = isPromptContext(input) ? input : null;
  const text = ctx ? ctx.text : input;
  if (!text) return '';
  return trimCourtesy(text, ctx && !ctx.windowed ? ctx.spans : findProtectedSpans(text));
}

function trimCourtesy(originalText, spans) {
  // Pull quoted text, code, URLs, numbers and courtesy-mentions out into
  // placeholders so trimming and whitespace cleanup never rewrite payload
  // content; restored at the end.
  const saved = [];
  let optimized = '';
  let cursor = 0;
  for (const s of spans) {
    if (s.start < cursor) continue; // nested span already covered
    optimized += originalText.slice(cursor, s.start) + `\u0000${saved.length}\u0000`;
    saved.push(originalText.slice(s.start, s.end));
    cursor = s.end;
  }
  optimized += originalText.slice(cursor);

  for (const phrase of POLITE_PHRASES) {
    optimized = removePhrase(optimized, phrase, ' ');
  }
  // Stranded courtesy tails (defensive — compounds normally swallow these).
  optimized = optimized.replace(/(^|[\s,;:.!?])\s*in\s+advance\b[.!]?/gi, '$1');
  optimized = optimized.replace(/(^|[\s,;:.!?])\s*for\s+(?:your\s+)?(?:help|time|assistance|consideration|patience)\b[.!]?/gi, '$1');
  // Whitespace: collapse runs of spaces, keep line structure (lists, code).
  optimized = optimized.replace(/[ \t]+/g, ' ');
  optimized = optimized.replace(/[ \t]*\n[ \t]*/g, '\n');
  optimized = optimized.replace(/\n{3,}/g, '\n\n');
  // Punctuation stranded by a removal ("help? !" → "help?") — but never
  // touch deliberate runs like "..." or "?!".
  optimized = optimized.replace(/([?!.])(?:\s+[?!.])+/g, '$1');
  optimized = optimized.replace(/([,;])(\s*[,;])+/g, '$1');
  optimized = optimized.replace(/^[\s,;:!?.]+/, '');
  optimized = optimized.replace(/[\s,;]+([.!?])?\s*$/, '$1');
  optimized = optimized.replace(/ +([.,!?;:])/g, '$1');
  optimized = optimized.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
  // Sentences run together by a missing space ("this.Then") — letters only,
  // so decimals, placeholders and brackets are left alone.
  optimized = optimized.replace(/([.!?])([A-Za-z])/g, '$1 $2');
  optimized = optimized.trim();
  // Capitalize a sentence start only when the word is plain lowercase —
  // "iPhone" and "e.g." keep their casing.
  if (/^[a-z][a-z']*(?=\s|$|[,.!?;:])/.test(optimized)) {
    optimized = optimized.charAt(0).toUpperCase() + optimized.slice(1);
  }
  optimized = optimized.replace(/((?:^|[^\d.])[.!?]\s+)([a-z])(?![a-z]*[A-Z])/g, (_, p, c) => p + c.toUpperCase());
  // Restore protected spans verbatim.
  optimized = optimized.replace(/\u0000(\d+)\u0000/g, (all, i) => saved[Number(i)] ?? all);
  return optimized;
}

// ---------------------------------------------------------------------------
// Output estimation and tips
// ---------------------------------------------------------------------------

function estimateOutputTokens(taskType, inputTokens, budget = null) {
  const cfg = TASK_TYPES[taskType] || TASK_TYPES.GENERAL;
  const base = cfg.typicalOutputTokens === null ? inputTokens : cfg.typicalOutputTokens;
  const baseline = Math.round(base + Math.min(inputTokens * 0.3, 200));
  let estimated = baseline;
  if (budget) {
    // An explicit count is what the user asked for — shorter *or* longer
    // than the task's typical answer ("in 2000 words" is a long answer).
    if (typeof budget.capTokens === 'number') estimated = budget.capTokens;
    else if (typeof budget.factor === 'number') estimated = Math.round(estimated * budget.factor);
    estimated = Math.max(5, estimated);
  }
  return {
    estimated,
    min: Math.round(estimated * 0.5),
    max: Math.round(estimated * 1.5),
    baseline,
    budgeted: !!budget
  };
}

// What a model would write for a query the offline solver answers (a unit
// conversion, a sum, a clock): one short line, not a task-sized answer, so
// the "if you asked a model" figure beside the 0 Wh answer isn't inflated.
const INSTANT_ANSWER_TOKENS = 20;

// Tips that make no sense for a query the offline solver answers.
const INSTANT_SKIPPED_TIPS = new Set(['output_budget', 'output_budget_long', 'output_budget_ok', 'model']);

/** instant.js, looked up when first used: a sibling module in Node, later in the browser bundle. */
function instantSolver() {
  const mod = typeof module !== 'undefined' && module.exports ? require('./instant.js') : globalThis.EcoPromptCore;
  return mod && typeof mod.solveInstantQuery === 'function' ? mod.solveInstantQuery : null;
}

/** estimateOutputTokens's shape for a query the offline solver answers. */
function instantOutputEstimate() {
  return {
    estimated: INSTANT_ANSWER_TOKENS,
    min: Math.round(INSTANT_ANSWER_TOKENS * 0.5),
    max: Math.round(INSTANT_ANSWER_TOKENS * 1.5),
    baseline: INSTANT_ANSWER_TOKENS,
    budgeted: false,
    instant: true
  };
}

const MODEL_RECOMMENDATIONS = {
  IMAGE_GENERATION: 'Use a dedicated image model and reuse good prompts — regeneration is the hidden cost.',
  TEXT_SUMMARIZATION: 'A small model (Gemini 3.5 Flash-Lite, GPT-6 Luna, Claude Haiku 5.5) summarizes just as well.',
  CODE_GENERATION: 'Mid-size models handle routine code; save frontier or reasoning models for hard problems.',
  TRANSLATION: 'Small models translate excellently — no need for a frontier model.',
  AGENTIC_TASK: 'Scope the task tightly; every extra agent step multiplies the footprint.',
  CREATIVE_WRITING: 'Draft with a small model, then polish the best version with a larger one.',
  DATA_ANALYSIS: 'Try a standard model before a reasoning model — reasoning can cost 5–10× more energy.',
  QUESTION_ANSWERING: 'Small, fast models answer factual questions well.',
  GENERAL: 'Start with a small efficient model; escalate only when the answer falls short.'
};

// Tasks where the user clearly wants generated content, so a keyword hit
// like "weather" ("write a poem about the weather") must not trigger the
// zero-AI "use another app" tip.
const SPECIAL_QUERY_EXEMPT_TASKS = new Set([
  'CREATIVE_WRITING',
  'CODE_GENERATION',
  'IMAGE_GENERATION',
  'TRANSLATION',
  'TEXT_SUMMARIZATION'
]);

function politeTip(politeWords, tokens) {
  const examples = politeWords.found.slice(0, 2).map((fnd) => `"${fnd.example}"`).join(', ');
  return {
    kind: 'polite_words',
    priority: 'high',
    title: 'Trim courtesy phrases',
    description: `Found ${examples}. The model doesn't need them — every token costs energy.`,
    impact: `Save ~${politeWords.totalTokensSaved} tokens`,
    savingsPercent: Math.min(99, Math.max(1, Math.round((politeWords.totalTokensSaved / Math.max(1, tokens)) * 100)))
  };
}

function getOptimizationTips(politeWords, taskType, tokens, originalText = '', outputBudget = undefined) {
  const budget =
    outputBudget !== undefined ? outputBudget : originalText ? detectOutputBudget(originalText) : null;
  const tips = [];

  if (originalText && !SPECIAL_QUERY_EXEMPT_TASKS.has(taskType.type)) {
    const special = detectSpecialQueryType(originalText);
    if (special) {
      // If the query shouldn't go to an LLM at all, advice about which LLM
      // to use or how long its answer should be is noise.
      tips.push({ kind: 'special_query', priority: 'critical', ...special });
      if (politeWords.totalTokensSaved > 0) tips.push(politeTip(politeWords, tokens));
      return tips;
    }
  }

  if (politeWords.totalTokensSaved > 0) tips.push(politeTip(politeWords, tokens));

  if (taskType.type === 'AGENTIC_TASK' || taskType.type === 'IMAGE_GENERATION') {
    tips.push({
      kind: 'task_specific',
      priority: 'high',
      title: `High-energy task: ${taskType.displayName.toLowerCase()}`,
      description: taskType.description + '. Be precise the first time to avoid costly retries.',
      impact: 'Avoid 2–3× regeneration overhead',
      savingsPercent: 50
    });
  }

  if (tokens > 500) {
    tips.push({
      kind: 'length',
      priority: 'medium',
      title: 'Consider a shorter prompt',
      description: 'Focus on the essential requirements — long context raises cost and can dilute the answer.',
      impact: `Target ~${Math.floor(tokens * 0.7)} tokens`,
      savingsPercent: 30
    });
  }

  if (budget) {
    const unbudgeted = estimateOutputTokens(taskType.type, tokens).estimated;
    const budgeted = estimateOutputTokens(taskType.type, tokens, budget).estimated;
    const savedTokens = unbudgeted - budgeted;
    if (savedTokens < 0) {
      tips.push({
        kind: 'output_budget_long',
        priority: 'medium',
        title: 'Long answer requested',
        description: `"${budget.phrase}" asks for ~${budgeted} output tokens, about ${Math.round(budgeted / unbudgeted)}× a typical answer. Output tokens dominate the energy bill — ask for the shortest version that does the job.`,
        impact: `Halving the length saves ~${Math.round(budgeted / 2)} output tokens`,
        savingsPercent: 50
      });
    } else {
      tips.push({
        kind: 'output_budget_ok',
        priority: 'low',
        title: 'Output budget detected ✓',
        description: `"${budget.phrase}" already caps the response length — output tokens dominate the energy bill, so this is the single best lever.`,
        impact: savedTokens > 0 ? `Saving ~${savedTokens} output tokens vs a typical answer` : 'Keeps the response lean',
        savingsPercent: unbudgeted > 0 ? Math.round((savedTokens / unbudgeted) * 100) : 0
      });
    }
  } else {
    tips.push({
      kind: 'output_budget',
      priority: 'medium',
      title: 'Set an output budget',
      description: 'Output tokens dominate the energy bill. Add "answer in ≤100 words" or "bullet points only" — it typically halves generated tokens.',
      impact: 'Up to ~50% energy reduction',
      savingsPercent: 50
    });
  }

  tips.push({
    kind: 'model',
    priority: 'high',
    title: 'Right-size the model',
    description: MODEL_RECOMMENDATIONS[taskType.type] || MODEL_RECOMMENDATIONS.GENERAL,
    // The saving depends on which models are compared: coachTips fills it
    // in from the switch it offers, and drops the tip when there is none.
    impact: null,
    savingsPercent: 0
  });

  return tips;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

function analyzePrompt(text) {
  if (!text || text.trim().length === 0) return null;
  // One context, so the protected spans are found once (PLAN.md Step 12).
  const ctx = createPromptContext(text);
  const tokens = ctx.tokens;
  const taskType = detectTaskType(ctx);
  const politeWords = detectPoliteWords(ctx);
  if (politeWords.found.length) {
    // Report what trimming actually saves (measured on the trimmed text)
    // rather than the phrase table's estimate, so the tip never promises
    // more tokens than the prompt has. On a long prompt, measured on the
    // edges the detectors read.
    const measured = estimateTokens(ctx.scanned) - estimateTokens(trimCourtesy(ctx.scanned, ctx.spans));
    politeWords.totalTokensSaved = Math.max(1, Math.min(tokens - 1, measured));
  }
  const outputBudget = detectOutputBudget(ctx);
  const solve = instantSolver();
  const instant = !!(solve && solve(text));
  const outputEstimate = instant
    ? instantOutputEstimate()
    : estimateOutputTokens(taskType.type, tokens, outputBudget);
  let tips = getOptimizationTips(politeWords, taskType, tokens, ctx, outputBudget);
  // This device answers the query, so it needs no model: advice on how long
  // the model's answer should be, or which model to ask, would only send it
  // to one (and "answer in ≤100 words" stops the solver answering).
  if (instant) tips = tips.filter((t) => !INSTANT_SKIPPED_TIPS.has(t.kind));
  return {
    originalText: text,
    tokens,
    taskType: taskType.displayName,
    taskTypeRaw: taskType.type,
    taskConfidence: taskType.confidence,
    taskDescription: taskType.description,
    energyMultiplier: taskType.energyMultiplier,
    politeWords,
    outputBudget,
    outputEstimate,
    tips,
    optimizedTokenEstimate: Math.max(1, tokens - politeWords.totalTokensSaved)
  };
}

const AnalyzerModule = {
  estimateTokens,
  detectTaskType,
  detectSpecialQueryType,
  detectPoliteWords,
  detectOutputBudget,
  maskProtectedSpans,
  createPromptContext,
  estimateOutputTokens,
  getOptimizationTips,
  generateOptimizedPrompt,
  analyzePrompt,
  TASK_TYPES,
  POLITE_PHRASES,
  ANALYZER_STATS,
  INSTANT_ANSWER_TOKENS
};

if (typeof globalThis !== 'undefined') {
  globalThis.EcoPromptCore = globalThis.EcoPromptCore || {};
  Object.assign(globalThis.EcoPromptCore, AnalyzerModule);
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = AnalyzerModule;
}
