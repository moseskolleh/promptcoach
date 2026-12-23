# 🌱 EcoPrompt Coach

**Know what your AI really costs the planet — in units you actually understand.**

EcoPrompt Coach makes the energy, water, and carbon footprint of every AI
query visible *before you hit send* — and never in kilowatt-hours. A
watt-hour means nothing to most people; "boiling a kettle", "charging 40% of
your phone", or "driving a car 12 meters" does. Then it coaches you to
reduce it: trim wasted tokens, cap output length, right-size the model, and
skip the LLM entirely when a calculator or weather app does it better.

![Version](https://img.shields.io/badge/version-2.2.0-green)
![License](https://img.shields.io/badge/license-MIT-blue)
[![CI](https://github.com/moseskolleh/promptcoach/actions/workflows/ci.yml/badge.svg)](https://github.com/moseskolleh/promptcoach/actions/workflows/ci.yml)

**▶ Try it live:**
[**Web app**](https://moseskolleh.github.io/promptcoach/) —
the coach, model comparison and explorer, no install needed ·
[**Extension demo playground**](https://moseskolleh.github.io/promptcoach/demo/) —
mock ChatGPT/Claude/Gemini/Grok/Meta AI chats for testing the extension

---

## Why now (the 2025/2026 science)

Providers have started measuring their own fleets. In December 2026 OpenAI
published the first measurement of a 2026 fleet: in July 2026 the **median
ChatGPT or Codex query used 0.33 Wh** and produced 0.15 g CO₂e at U.S. sites,
but the **mean was 2.9 Wh** — long, reasoning-heavy jobs use many times more
than a typical question. Google (0.24 Wh median Gemini prompt, 2025) and
Microsoft (0.31 Wh modelled median; 3.91 Wh for an extremely long reasoning
query) agree on the typical case. The spread between the most and least
efficient model on the same task exceeds **65×**, and response length — not
prompt length — is the dominant driver (r ≈ 0.9).

That gap is a *behavioural* lever. Nobody else puts it in front of the person
typing the prompt, in language they feel — and then measures what the
streamed answer *actually* cost once it arrives. Beside every OpenAI or
Gemini estimate, the coach now shows what the provider measured, so you can
see where an estimate sits against real queries.
Full math + citations: **[docs/METHODOLOGY.md](docs/METHODOLOGY.md)**.

## What's in this monorepo

| Directory | What it is |
|---|---|
| [`packages/core`](packages/core) | The shared engine, `ecoprompt` CLI, SDK wrapper (`withFootprint`), self-calibrating output estimator (`calibration.js`), and aggregate-only team rollup (`team.js`): per-token energy model fitted from published benchmarks, active-parameter & tier estimators for unmeasured 2026 models, unknown-generation lower bounds (`floorOnly`), multi-turn cached/uncached bounds, offline `0 Wh` instant solver, provenance explainer, CJS + ESM + TypeScript typings. Zero dependencies (`npm test`). |
| [`packages/mcp`](packages/mcp) | Zero-dependency Model Context Protocol (MCP) stdio server exposing `estimate_footprint`, `coach_prompt`, `compare_models`, `instant_answer`, and `explain_number` to coding agents and assistants. |
| [`apps/extension`](apps/extension) | Chrome/Firefox extension (MV3): live eco-grade pill on ChatGPT/Claude/Gemini/Copilot/Mistral/DeepSeek/Perplexity/Poe/Grok/Meta AI with **self-calibrating output estimates**, **per-site Budget Dial**, **send-time right-sizing**, **unknown-generation floors (`≥`)**, **instant `0 Wh` local answers**, **attachment detection**, **multi-turn conversation meter**, **one-click Apply + Undo**, **post-reply Receipts**, *"Why this number?"* drawer, and **Export team file**. |
| [`apps/web`](apps/web) | Installable offline PWA (`manifest.webmanifest` + `sw.js` + Web Share Target `?text=`): coach with instant `0 Wh` answers, right-size advice & *"Why this number?"* drawer, model comparison, model explorer with static EU-style eco-label SVG badges (`labels/<model>.svg`), prompt library, **Zero-Backend Team & Personal History Rollup**, methodology digest, privacy policy. **[Live ↗](https://moseskolleh.github.io/promptcoach/)** |
| [`apps/demo`](apps/demo) | Extension test playground: five mock chat interfaces (ChatGPT, Claude, Gemini, Grok, Meta AI) with fake streaming replies, file/screenshot attachment simulation (`📎`), stop/regenerate controls, slash menus, and an example-prompt bank. **[Live ↗](https://moseskolleh.github.io/promptcoach/demo/)** |
| [`docs/legacy/mobile`](docs/legacy/mobile) | Archived React Native skeleton (replaced by the installable offline PWA + Web Share Target in `apps/web`, `PLAN.md` Step 38). |
| [`PRIVACY.md`](PRIVACY.md) | Client-side-only privacy policy (hosted at `/privacy.html` for store review): zero network calls, zero telemetry, prompt/reply text never stored. |
| [`CHANGELOG.md`](CHANGELOG.md) | Step-by-step release history mapped to `PLAN.md`. |
| [`docs/METHODOLOGY.md`](docs/METHODOLOGY.md) | Every formula, every factor, every source, every limitation, and the `ecoprompt-team-v1` aggregation boundary. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | How the pieces fit, and the product/startup roadmap. |
| [`ROADMAP.md`](ROADMAP.md) | Hygiene, distribution, and governance checklist with verified status. |
| [`PLAN.md`](PLAN.md) | Build plan v4: 46 steps from the 2026 catalog to the closed-loop coach. |
| [`docs/RESEARCH-2026.md`](docs/RESEARCH-2026.md) | The 2026 evidence audit: what was verified, what collapsed under fact-checking, and the citations that must not be shipped. |
| [`docs/CATALOG-REFRESH.md`](docs/CATALOG-REFRESH.md) | The monthly model-catalog refresh: which pages to check, how to record sources, and what CI refuses. |
| [`docs/REASONING-TOKEN-STUDY.md`](docs/REASONING-TOKEN-STUDY.md) | Measuring the hidden reasoning tokens thinking models really spend, from the providers' own usage counts (`scripts/reasoning-token-study.js`). |

One engine, every surface: extension, offline PWA, CLI, SDK wrapper, and MCP server all
run the exact same `@ecoprompt/core` code and data, so the numbers always agree.

## Quick start

```bash
# Run engine, property, corpus, CLI, SDK & MCP tests + static/catalog gates
npm test

# Run headless Chrome E2E tests against apps/demo and apps/web (zero npm deps)
npm run test:browser

# Run the CLI directly (or pipe a prompt via stdin; add --explain, --compare, --json)
npm run cli -- "How many km is 26.2 miles?"
npm run cli -- "Summarize this report in 100 words" --model claude-sonnet-5-5 --explain

# Start the zero-dependency MCP server over stdio (for Claude Code, Cursor, etc.)
npm run mcp

# Try the web app — hosted at https://moseskolleh.github.io/promptcoach/
npx serve apps/web          # or run locally: open http://localhost:3000

# Load the extension
# chrome://extensions → Developer mode → Load unpacked → apps/extension

# Test the extension in the demo playground
# — hosted at https://moseskolleh.github.io/promptcoach/demo/
npx serve apps/demo         # or run locally: open http://localhost:3000

# After editing packages/core, rebuild the apps' core bundle and static SVG eco-labels
npm run sync
```

## The math in one breath

```
Energy  E = E_fixed + e_in·T_in + e_out·T_out        (coefficients fitted per model
                                                      from published benchmark points;
                                                      reasoning effort scales E_fixed + decode)
Water   W = (E/PUE)·WUE_site + E·WUE_source          (on-site cooling + electricity generation)
Carbon  C = E · CIF_grid · 1.15                      (location-based grid + embodied uplift)
```

Then everything is translated: *"This prompt ≈ 4 minutes of an LED bulb,
2 teaspoons of water, and driving a car 1 meter."* Grades A–E, styled after
EU energy labels, anchored so a median 2025 prompt is an A and a heavy
reasoning run is an E.

## Example (from the engine, GPT-6 Luna with thinking off, 100 in / 300 out tokens)

- ⚡ **About 52 seconds of an LED bulb** (0.095–0.190 Wh) — grade **A**
- 💧 **About 7 drops of water** (0.2–0.5 mL)
- 🌍 **About 5 seconds of breathing** (0.04–0.08 g CO₂e)

Nobody has measured a 2026 model, so every figure is an estimate with a
range and a method chip (*Estimate · from similar models*). The same question to a model
that always thinks (Claude Opus 5.5 at standard effort): **5.3–12.5 minutes
of video streaming** (6.90–16.2 Wh) — grade **D–E**. Luna with thinking off
uses at least 97% less. That's the coaching moment.

## Status

What is verified working, by running it rather than by reading it:

| | |
|---|---|
| **Engine, CLI, SDK & MCP** | ✅ v2.2.0: 53 current 2026 models (estimated) + 34 reference entries, CJS + ESM exports, `ecoprompt` CLI, `withFootprint` OpenAI/Anthropic SDK wrapper, `@ecoprompt/mcp` stdio server, EWMA output calibration & `ecoprompt-team-v1` rollups |
| **Static & data gates** | ✅ **~1,600 static checks** across scripts, JSON/webmanifest files, HTML pages & 28 SVG eco-labels (`npm run check`), including a self-renewing PWA cache name and a gate on "telemetry"/"peer-reviewed" wording, plus schema, 90d/365d freshness, single-version & citation gates (`npm run check:catalog`) |
| **Browser E2E** | ✅ Zero-dependency headless Chrome E2E suite (`npm run test:browser`) verifying Budget Dial, unknown-generation `≥` floors, instant `0 Wh` answers, attachments, multi-turn context, PWA share target, SVG labels & Team Rollup |
| **CI** | ✅ Node 20 + 22 on `main` pushes and PRs, including bundle sync and browser E2E |
| **Offline PWA + eco-labels + demo** | ✅ Live on GitHub Pages (`/`, `/labels/<model>.svg`, `/demo/`, `/privacy.html`), installable offline via `sw.js` with Web Share Target intake |
| **Chrome/Firefox extension** | ⚠️ Store-ready on paper (`PRIVACY.md` + MV3 manifest at `2.2.0`), but none of the 10 live-site adapters has been confirmed on the real site yet (`lastVerified: null`); then store submission |
| **Model catalog** | ✅ Refreshed `2026-12-08` (Fable 5.2, GPT-6.2 Sol, Gemini 4 Carbon/Neon/Hydrogen, Mistral Large 4, DeepSeek V4.1 Flash and more; [refresh log](docs/CATALOG-REFRESH.md#6-refresh-log)), enforced by the 90-day CI freshness gate; 2026 entries are honestly labelled ranges and newer generations render `≥` floors |

Three things are worth knowing before you rely on a number:

- **A model generation newer than the catalog shows a lower bound (`≥`), never a point guess.** When a picker names a newer version (e.g. `Opus 5.6` or `GPT-7`), detection fails closed on `modelId` and renders at least its newest catalog predecessor's low bound (`floorOnly: true`).
- **Long prompts return a lower bound, not an estimate.** The per-token fit is
  supported only to 10,000 input tokens; past 5× that the input term is held
  flat and the result carries `energy.clamped` with a provisional `≥` grade.
- **Only open-weight models are `measured`.** Closed hosted models are
  `benchmarked` or `estimated` — never presented as direct hardware telemetry.
  [METHODOLOGY §8](docs/METHODOLOGY.md#8-known-limitations-read-before-quoting-numbers)
  is titled "read before quoting numbers" for good reason, and
  [RESEARCH-2026.md](docs/RESEARCH-2026.md) is the evidence audit behind it.

**Next up** — verify the 10 live site adapters in logged-in sessions and
submit the extension to the Chrome Web Store and Firefox Add-ons; run the
[reasoning-token study](docs/REASONING-TOKEN-STUDY.md), because for thinking
models today's ranges are too wide for the grade to respond to the prompt;
then the open-weight GPU validation study (Step 33). Full breakdown:
[**ROADMAP.md**](ROADMAP.md) and [**PLAN.md**](PLAN.md).

## Provenance

Built on Jegham et al. (2025), *How Hungry is AI?* (arXiv:2505.09598, v6),
Google's per-prompt disclosure (arXiv:2508.15734), Mistral AI's peer-reviewed
LCA, Epoch AI, and Microsoft's *Joule* (2026) production study — see the
[full reference list](docs/METHODOLOGY.md#9-full-reference-list). Original
prototype developed at the Digital Society School with Ministry of Finance
(NL) partners, whose feedback ranked Prompt Coach the #1 concept for
actionability and impact.

## License

MIT — see [LICENSE](LICENSE).
