# Reasoning-token study

How many hidden reasoning tokens do today's thinking models actually spend,
and on what? This is the measurement that most changes what the coach shows,
and it needs no GPUs: the providers already report the count on every API
response. The harness is `scripts/reasoning-token-study.js`; the prompt set
is `scripts/reasoning-study-prompts.json`.

## Why this comes first

For a model that thinks, hidden tokens dominate the estimate
(METHODOLOGY §2.5.3). The engine prices them from two 2025 evidence pairs:
the GPT-5 / GPT-5 Thinking pair (both extrapolated) and DeepSeek-R1 against
its own plain answer. At 150 in / 400 out they imply about 5,300–5,800
hidden tokens. Scaled to each request, that becomes the floor for every
model that always thinks.

What that does to the product, measured on the engine after the
2026-12-08 catalog refresh:

- **A one-line unit conversion is graded C–E on any always-thinking
  model.** Opus 5.5, at a 7-token question and a 30-token answer, is assumed
  to spend 814–5,518 hidden tokens (1.42–14.9 Wh). METHODOLOGY's own source
  table calls the underlying figure "contested — assumes full reasoning
  token budgets".
- **The default model is now A–E for the same question.** GPT-6.2 Sol has an
  Instant mode, so its thinking is optional and its range runs from no
  thinking to the full assumed budget: 0.12–14.9 Wh, a 124× span. The CLI's
  "How many km is 26.2 miles?" is B–E.
- **Grades stop responding to the prompt.** Across the 28 current models at
  three prompt sizes (30/150, 100/300, 200/1,200 tokens), every
  always-thinking frontier model is D–E or E at all three. A shorter prompt
  or a capped answer cannot move those grades, and those are the behaviours
  the coach exists to teach. 23 of the 84 model × prompt combinations span
  four or five grades.
- **Frontier models get identical numbers.** The tier estimator gives Opus
  5.5, GPT-6 Astra, Muse Spark 1.3, Gemini 4 Carbon and Gemini 4 Argon the
  same range, and Fable 5.2, Grok 4.7 and Gemini 4 Neon another; only the
  default effort tells them apart. The comparison view can't rank them.

None of this is wrong by the methodology's own rules: when unsure, round up
and show the range. The fix is evidence, and the evidence is cheap.

OpenAI's December 2026 measurement makes the case sharper (METHODOLOGY
§1.1): 9 in 10 of its July 2026 ChatGPT and Codex queries used under
2.7 Wh, Codex agent runs included, yet the engine puts any always-thinking
frontier model at 6.9 Wh or more for a 100-in / 300-out question. The fleet
figure can't say which models or tokens were behind it; this study can.

## Questions

1. **Floor.** At their default effort, how many hidden tokens do
   always-thinking models spend on trivial requests (the `trivial-fact` and
   `instant` strata)? The engine's low end is about 800 for a 30-token
   answer. If the observed P50 is far below it, the always-thinking floor
   is overstated and should come down.
2. **Shape.** Does hidden-token use rise with the kind of request (trivial
   → summarize → code → multi-step reasoning → long-form), and by how much?
   If it does, the analyzer's task type can choose the range, and the grade
   starts to respond to what the user asks.
3. **Effort.** Do `low` / `standard` / `high` scale hidden tokens by
   roughly the 0.4 / 1 / 2.5 the engine assumes (METHODOLOGY §2.2)?
4. **Adaptive models.** How often do adaptive models (Sonnet 5.5, Haiku 5.5,
   Gemini Flash) not think at all? That share is the low end the engine now
   takes as zero.

## Design

| | |
|---|---|
| Prompts | 40 synthetic, self-contained prompts in 8 strata of 5: `trivial-fact`, `instant`, `short-explain`, `summarize`, `rewrite`, `code`, `reasoning`, `long-form` |
| Models | The current closed models with a provider adapter (12 after the 2026-12-08 refresh): Claude Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5; GPT-6 Astra, GPT-6.2 Sol, GPT-6 Luna; Gemini 4 Carbon, Neon, Argon, Hydrogen, 3.5 Flash-Lite. Open-weight models are left to the GPU study (PLAN.md Step 33) unless named |
| Efforts | `default` (no effort sent, so each provider's own default applies), then `low` and `high` |
| Repeats | 3 per prompt in the full run, to see run-to-run spread |
| Output cap | 16,000 tokens; a truncated call is counted and flagged, not dropped |
| Recorded | Input, output, hidden and visible token counts, stop reason, latency. **No prompt or reply text is written** |

The hidden-token count comes from each provider's own usage field, checked
against its documentation or official SDK source on 2026-12-08:

| Provider | Field | Notes |
|---|---|---|
| Anthropic | `usage.output_tokens_details.thinking_tokens` | The raw reasoning, a part of `output_tokens`, not the shorter summary returned in the body |
| OpenAI | `usage.output_tokens_details.reasoning_tokens` | A breakdown of `output_tokens` (Responses API) |
| Google | `usageMetadata.thoughtsTokenCount` | Counted apart from `candidatesTokenCount`; the API omits a zero, which the harness reads as 0 |

A response without the field is recorded as **missing**, never as zero, and
the summary reports missing counts separately. The Anthropic adapter sends
no `fallbacks` parameter: a refusal is a data point, and a fallback would
quietly measure a different model.

## Running it

```bash
# What would be sent, and the token budget: no network, no keys
node scripts/reasoning-token-study.js plan --models gpt-6.2-sol,claude-opus-5-5,claude-sonnet-5-5
```

```bash
# The SDKs, without adding them to package.json (the repo stays zero-dependency)
npm install --no-save @anthropic-ai/sdk openai @google/genai
```

```bash
# Pilot: 3 models × default effort × 40 prompts = 120 calls
node scripts/reasoning-token-study.js run --models gpt-6.2-sol,claude-opus-5-5,claude-sonnet-5-5 --out docs/data/reasoning-tokens-pilot.jsonl
```

```bash
# Observed quantiles beside the engine's assumed range
node scripts/reasoning-token-study.js summarize docs/data/reasoning-tokens-pilot.jsonl
```

Credentials: `ANTHROPIC_API_KEY` (or an `ant auth login` profile),
`OPENAI_API_KEY`, `GEMINI_API_KEY`. A run appends one line per call and can
be stopped and restarted: calls already recorded are skipped, and errors are
retried. `--api-id catalogId=apiId` maps a catalog id to the provider's own
when they differ.

`plan` prints two budgets: the output tokens if the engine's own high
assumption holds (about 4.3 million for the default 480-call run), and a hard
ceiling at the output cap. The pilot is 120 calls; start there.

## What the summary says

For each model × effort × stratum, and for each model × effort overall:
hidden tokens at P10 / P50 / P90, the visible answer's median, the engine's
assumed range at the same request size, and a verdict:

- *engine low end above every observation (overstates)*
- *engine low end above the median (overstates typical)*
- *engine high end below the median (understates)*
- *engine high end below P90 (understates the tail)*
- *observed within the engine range*

## What the results change

Nothing in the engine changes until a run is in. Then, as a separate
reviewed change:

1. **Replace the hidden-token evidence.** Per tier and thinking mode, the
   observed P10–P90 by stratum replaces the two 2025 pairs as the thinking
   range. The pairs stay in the catalog as history.
2. **Let the task type choose the range.** The analyzer already labels the
   prompt; with per-stratum ranges, a trivial question to an always-thinking
   model gets a trivial-question range, and the grade can move when the
   user trims the request.
3. **Consider grading what the user controls.** Show the grade for the
   visible answer, with the model's thinking overhead as a separate,
   labelled line, so the coaching levers visibly move the grade.
4. **Set answer-length priors from evidence.** The run also records each
   answer's visible tokens by stratum. Today the analyzer expects about 200
   tokens for "What is the capital of Australia?" and 300 for "How many km
   is 26.2 miles?"; the observed medians per stratum should replace those
   priors where they disagree.
5. **Record the data.** Commit the JSONL (counts only) under `docs/data/`,
   cite it in METHODOLOGY §2.5.3 with its date, model ids and effort, and
   re-run it at each catalog refresh that adds a thinking model.

## Limitations

- **Tokens, not energy.** The study counts hidden tokens. Pricing them at
  the model's decode cost is still the engine's assumption.
- **The API is not the app.** ChatGPT, claude.ai and the Gemini app add
  system prompts, routing and their own effort defaults. The extension
  reads the app's effort label when it can (METHODOLOGY §2.5.7); the API's
  `default` is the closest stand-in, not the same thing.
- **Self-reported counts.** The figures are the providers' own. They are
  what users are billed for, which is a reason to trust them, but nobody
  outside can audit them.
- **Models change under a fixed id.** Results carry a date; a model can
  think differently next month under the same name.
- **Forty prompts is small.** Enough to see orders of magnitude and the
  shape across strata, not a precise distribution. Repeats show run-to-run
  spread, not the spread of real users' prompts.
