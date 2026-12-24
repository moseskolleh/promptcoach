# Changelog

Notable changes to EcoPrompt Coach. Newest first. The steps named here are
the ones in [PLAN.md](PLAN.md).

## Unreleased

### Site and extension: round three, last pass (2026-12-24)

Two checks of the second pass found nine low problems, two of them side effects of that pass, and a final check three more. All are fixed here; translation prompts on GPT-6.2 Sol stay as recorded below.

- **Compare's first view reads in everyday units again, and says when it leaves out the tip's model.** Its frontier peer is the one that leaves the most columns in everyday units. The tip's model stays unless a narrower pick keeps more columns in everyday units; then one line under the results names it, says why ("its range is too wide to read beside these in everyday units") and why the coach offers it, as Compare's banner can then name a bigger saving ("you can switch without leaving Anthropic", or its estimate is the lowest), with an "Add it" button. Over 8 coach models and 8 prompts, first views with all three columns in everyday units went from 27 back to 44 (26 to 44 on a second set); the tip's model is in Compare for 27 of 40 tips, and the line names it for the other 13.
- **The popup's Compare pair is the coach's model and the model its tip offers**, with Claude Haiku 5.5 only where no model is clearly greener. It follows the Coach tab until you pick models.
- **Shared links and saved prompts keep a level carried from another model**, so High picked on Claude Opus 5.6 and carried to Claude Fable 5.2 opens with the sender's Compare, model tip and saving. Links and saved prompts without it open as before.
- **Smaller fixes.**
  - Tapping a default segment that only stands in for a carried level (Expert for Max on Grok 4.7) clears the level again; tapping the carried level itself still keeps it. Space or Enter on a segment keeps focus on the control.
  - In-page pill: its name has no space before the comma ("…est., EcoPrompt Coach"), and before any typing it is "EcoPrompt Coach, no estimate yet".
  - Demo skins keep a visually hidden h1 after a reply.
  - The CLI's `--help` and the MCP server's `coach_prompt` description say that an effort given is carried even when it is the model's default.

### Site and extension: round three, second pass (2026-12-24)

A second check of round three found two medium and nine low problems. One (translation prompts on GPT-6.2 Sol whose Compare still reads in Wh, mL and g) is left: no greener model below Sol's Instant keeps an everyday unit beside the frontier peer. The rest are fixed here.

- **The coach's model tip and Compare agree.** Compare's first view takes the model the tip (and the right-size banner) offers whenever the set still keeps an everyday unit; a narrower one stands in only when every column would read technical.
- **The CLI and MCP price a model tip at the level asked**, as their Compare does, so `--effort high` on Claude Fable 5.2 says Claude Haiku 5.5 uses "at least 41% less", the saving between the two Compare rows, not 75%. Every surface now carries a picked level the same way, with one difference: the CLI and MCP carry a level given even when it is the model's default (a command line has no default already picked), while on the web and in the popup leaving the default picked carries nothing. The CLI's `--help` and the MCP tool's description say so. The SDK prices a level a model doesn't offer at its default, as the web and popup do.
- **Shared links:** once you change what a link opened (prompt, model, effort, grid or length), the address bar says `#coach`, so copying it never shares the original as your edit, and pasting the same link again opens it. A reload still opens the link.
- **Smaller fixes.**
  - Compare's effort line names the shared level: "Low effort (Fast on Grok 4.7) where offered", not "Fast", on the web and in the popup.
  - Tapping the effort segment that is already checked keeps a level carried from another model.
  - With no prompt, Compare picks its greener model at the carried level.
  - In-page pill: its accessible name is what it shows, then "EcoPrompt Coach"; on a 320 px screen it stays inside the edges and its figure wraps.
  - Demo skins: the Claude and ChatGPT skins' own text and links pass 4.5:1, and the Gemini skin's mode switch is named for what it shows.

### Site and extension: the UX audit, round three (2026-12-24)

Two final checkers (one in a browser at six layouts, one in the code and the numbers) found four medium and eleven low problems left after round two. One (the "Try again" load starting on Claude Fable 5.2) was already fixed; the rest are fixed here.

- **One carry rule for a model switch, on every surface.** Switching model keeps the level you picked where the new model offers it, else the new model's default, and a pick outlives a model that lacks it. The web's model select now does this (it reset the effort), as its tips, the Explorer's Coach button, the popup and the in-page pill do. A tip's saving is priced the way the switch will be: the pill's model tip carries the saved setting. The web's model list and Compare price every model that way too.
- **Shared links survive a reload.** An opened `#share?` link stays in the address bar, so a reload (or a phone restoring the tab) opens it again; Back to it after the save toast's View still keeps your edits.
- **Compare's first view keeps everyday units.** Its greener model is no longer one whose range spans three grades, and a set that would read in Wh, mL and g only tries the next greener model. Columns that must read technical keep one prefix (never "563 Wh" above "2.44 kWh"), in the table, the popup and beside the chart's bars.
- **Coach figures** read as the technical range rather than counting past 1,000 ("4–1,975 drops") or mixing two things ("between under a second of breathing and sending 4 short emails"), and that figure isn't repeated beside itself.
- **Smaller fixes.**
  - Explorer: under the long sort, each grade is the long query's.
  - The popup's Compare says which effort it prices.
  - Phones: "Compare this prompt" and "Compare with" a newer model land on the results.
  - Desktop: the floating grade steps aside while Compare's chart passes under it.
  - In-page pill: a mode read off the page goes through the same effort rule (meta.ai's Instant on Muse Spark 1.3 is priced with thinking, and the card says so), and a prompt the device answers reads A on the pill as on the card.
  - A provider's named mode reads alone in the effort tip ("Fast", not "Fast effort").
  - The CLI and MCP server don't call a level the default for a model that decides for itself (Auto).
  - Demo hub: links in the callout's sentence are underlined.
  - `index.d.ts` passes `tsc --strict`.

### Site and extension: the UX audit, round two (2026-12-23)

Two independent reviews of the live site (a first-time visitor's journey, and interaction on phones and desktops) found about 25 problems. Parallel agents implemented the fixes. Three checkers then re-examined every finding, in code, in a browser at four layouts, and in the numbers. A fixer closed what they found, and two final checkers confirmed it.

- **One effort rule everywhere.**
  - Applies to the web app, popup, in-page pill, CLI, MCP server and SDK.
  - No pick is priced as the model's catalog default state; picking that default prices the same.
  - Models that decide for themselves get an **Auto** segment.
  - Every view prices a model only at an effort it offers. A model switch keeps the effort if the new model offers it.
- **Honest tips.**
  - A "lower the effort" tip, worded on the top of the range ("Instant caps this at 0.37 Wh instead of 10.8 Wh"), with one click and Undo.
  - The output-budget tip uses the real visible/hidden split.
  - No tip can raise the estimate.
  - No model advice for a question the device answers itself, which reads 0 Wh.
  - Tips under 1% fold into one "Tidy-ups" line.
  - The MCP server and `--json` CLI return the same per-prompt savings.
- **The coach says one thing at a time.**
  - The most likely figure comes first, then the full range.
  - An A–E strip marks the provider's measured median.
  - The badge explains the grade bands.
  - The measured verdict sits under the grade, e.g. "OpenAI's measured median: 0.33 Wh · this estimate's top is likely too high".
  - Plain chips ("Estimate · from similar models", "Probably an overestimate") open a short explanation on tap or keyboard.
- **Compare you can read across.**
  - One everyday unit per column, so a bigger number always means a bigger footprint.
  - Rows are led by "≈ N× the greenest", with YOUR MODEL and GREENEST tags.
  - Floating ranges on a log axis.
  - It follows the coach's model.
  - A picker that stays within half a screen at 53 models.
- **Model Explorer:** each model's range on one shared log axis wide enough for every model, the estimate caveat stated once, and compact rows that open on tap on phones.
- **Site.**
  - A hero that names energy, water and carbon and takes a prompt straight away.
  - "Use it where you work": honest extension install steps, an MCP config, the CLI and SDK.
  - Sample team data in Teams.
  - Library before Models.
  - Methodology folds on phones.
  - The page shows at once while the estimates load.
  - Reduced motion is respected.
  - 44px touch targets, a native save `<dialog>`, a bottom grade bar on phones that steps aside while you edit.
  - An offline page for the playground and an "Updated — Reload" toast.
- **Extension popup:** the web's effort levels and words, controls that fit 392px, the top tip under the numbers, and Compare in one unit per column.
- **Recap image and "Why this number?":**
  - The recap image wraps text instead of cutting it mid-word.
  - "Why this number?" uses the provider's effort words and a plain second range.
  - It lists each source site once.

### Catalog refresh 2026-12-23: 53 current models, from 28

Every fact comes from a page an agent opened. A second agent then re-opened each cited source and settled any disagreement between reports. The refresh log in `docs/CATALOG-REFRESH.md` §6 lists everything that was added, changed, left waiting or left out.

- **Anthropic, Google, OpenAI** (merged in #67): Claude Opus 5.6 and Sonnet 5.6, Gemini Helium (Google's name has no "4"), GPT-6.3 Astra. ChatGPT now starts at GPT-6.2 Sol Instant, so the default model reads B (0.42–0.90 Wh), beside OpenAI's measured 0.33 Wh median.
- **Open weights and other labs, new:**
  - Mistral 5 Flash and Nano
  - Muse Glimmer 1.5 (replaces Glimmer 30B) and Muse Ember 1.1
  - GLM-5.4 (weights public 2026-12-23; replaces GLM-5.3)
  - Qwen4-Max and Qwen3.8-Flash-Next
  - MiniMax M3.1 Flash
  - Nemotron 3.5 Super VL
  - Cohere Command A+
  - Tencent Hy4 and Hy4 Flash
  - Baidu ERNIE 5.5 Flash Preview
  - Xiaomi MiMo v2.6 Pro and Flash
  - Amazon Ergo 1.0
  - Perplexity Hydra 1 Flash
  - Thinking Machines Inkling 2 Mini and Small
  - Meituan LongCat-2.5
  - Ant Group Ling-3.2 flash and air
  - Reflection Beam 1.0
  - Prime Intellect INTELLECT-4
  - Nous Arete-27B
  - Gemma 4 12B, missing since June
- **Updated:** DeepSeek V4.1 Flash now names its 2026-12-14 checkpoint (same size); detection reads "Flash 1214".
- **New hosts:** six Chinese labs get proxy hosts that borrow DeepSeek's China grid averages until they publish their own. Labs without their own cloud are placed on AWS, as Nemotron already was.
- **Left out on purpose:**
  - MiniMax M4: no weights and no confirmed release date.
  - Kimi K3.2 Flash: search-only.
  - Nanbeige 4.3 3B: a looped model whose per-token compute exceeds its parameter count, which the estimator would understate.
  - GigaChat 4: no Russian grid figure.
  - A long tail of small releases.
- **Known limit:** large always-thinking open models at their default **max** effort still get very wide ranges, as GLM-5.3 and Kimi K3.1 Pro already did. The reasoning-token study (`docs/REASONING-TOKEN-STUDY.md`) is the fix.

### Repository history rewritten (2026-12-23)

- **`Context/` removed from every commit on every branch** with `git filter-repo --invert-paths --path Context/`, then force-pushed. Six commits that touched only `Context/` dropped out; every branch's files are otherwise unchanged, and the test suite passes on the rewritten `main`. A fresh clone fell from 58 MB to 36 MB. **All commit IDs changed:** re-clone, or reset each branch to `origin`; pushing an old branch would bring the files back.
- **Still to do:** GitHub keeps the 65 merged pull requests' refs to the old commits, so the files stay reachable by commit ID until GitHub Support removes those refs and the cached views (ROADMAP 1.2).

### OpenAI's December 2026 measurement (carbon, water and energy per query)

- **Measured host factors for OpenAI models.** OpenAI's *Inference Water and Energy Use* (December 9, 2026) measured its July 2026 ChatGPT and Codex fleet. Its Table 1 means give a new `openai_fleet` host in `grids.json`: PUE 1.16, on-site water 0.39 L/kWh, grid water 2.88 L/kWh (the midpoint of OpenAI's two hydropower accountings), and grid carbon 0.517 kg CO₂e/kWh (U.S. sites, location-based, hourly). The current GPT-6 entries move to it from Microsoft's corporate Azure averages, so **carbon per request for OpenAI models rises about 47% and water about 31%**; energy is unchanged. A test pins each factor to the report's figures.
- **What the provider measured, beside every estimate** (`measured.js`). The web coach shows a new card with OpenAI's median (0.33 Wh) and 90th percentile (2.7 Wh) on a log scale next to the estimate's range, and says where the estimate sits: in the measured range, below the median, or a worst case far above what real queries used. Google's 2025 Gemini median covers Gemini models. The same line appears in every "Why this number?" drawer (web, popup, in-page pill), the CLI's `--explain`, and the MCP server's `estimate_footprint`, `coach_prompt` and `explain_number`.
- **The hidden-reasoning ranges run high, and now say so.** An always-thinking frontier model answering a 100-in/300-out question is estimated at 6.9 Wh or more, above the 2.7 Wh that 9 in 10 of OpenAI's measured queries stayed under. The engine's energy is not refitted to the fleet figure, which has no token counts and mixes every model; the estimate is labelled a worst case instead, and the reasoning-token study is the fix.
- **Site copy:** the hero leads with OpenAI's measured median and mean; the Methodology section gains a table of what the providers measured (OpenAI 2026, Google 2025, Microsoft's modelled Joule 2026 figures), and corrects the Microsoft median to the published version's 0.31 Wh.

### Site and logic: one set of numbers everywhere (UI audit, 2026-12-23)

- **One effort rule.** The coach and Compare priced every model at "standard" effort while the Explorer, the model menu and the hero used each model's default, so Claude Fable 5.2 read E in one view and D–E in another. Every view, in the web app and the extension, now prices each model at its own default until the user picks an effort. The effort control offers the model's own choices in its provider's words (`effortOptions`: Instant / Medium / High / Extra high for GPT-6.2 Sol, Low … Max for Claude) and marks the default.
- **Tips ranked by what they save on this prompt** (`coachTips`). A rewrite is priced again; a model switch uses its own claim; priority follows the saving. Removed fixed claims the engine didn't support ("~70% less energy", "50–70%"); courtesy trimming says it saves under 1%. The model tip and the right-size banner name the same model, preferring one from the same provider, and the banner's effort suggestion ("Instant (no thinking) uses at least 94% less energy on this short query") is a button. "Short" means the whole query, not a one-line request for an essay.
- **Hidden thinking in "Where the energy goes".** It split only the visible answer and said "output tokens dominate" when hidden reasoning was 98% of Fable 5.2's central estimate on a short question. It now shows a hatched *Hidden thinking (estimated)* segment.
- **Answer-length presets on the scale.** They were spread evenly under a log-scale slider, so "Long · 1,200" sat where the track meant 20,000; they now sit at their values on a 10–10,000 token scale.
- **Explorer and Compare.** Filters are built from the catalog with counts ("Measured", "Anchored" and "Standard" matched none of the 28 current models); presets are *Always-thinking vs thinking switch* and *Open weights*; the chart is drawn at its real width (labels were ~6.5 px on a phone); the model picker folds to one line on a phone (97 px, was 1,041 px).
- **Accessibility.** axe-core reports no violations on desktop or phone, dark or light: sticky pill name, keyboard-reachable scrolling tables, theme toggle, tag contrast, phone menu (focus, Escape, outside click), preset names.
- **Comfort.** Toasts fit a phone and clear the sticky pill, stay while hovered or focused; one-click prompt edits keep Ctrl+Z; deleting a saved prompt can be undone; "Why this number?" links name the site they open and link the estimator's own basis.
- **A colour per grade.** Badges, pills, dots and the team bars use core's `GRADE_COLORS` (A emerald, B lime, C amber, D orange, E red) in the web app, the popup and the in-page pill, the same hues as the eco-labels and the toolbar badge; a range such as D–E blends its two ends. They replace 2.2.0's monochrome-and-green grades, which made B and C, and D and E, look alike. Dark ink on every hue passes WCAG AA, and `npm run check` keeps each stylesheet's `--grade-a…e` equal to core's.
- **Ranges in one everyday unit.** A range too wide for any unit's usual span read "between 12 seconds of an LED bulb and 2 minutes of laptop use", which can't be compared end to end. It now stays in one unit, the largest whose low end counts at least one ("12–6,014 seconds of an LED bulb"), with thousands separators.

### Catalog refresh 2026-12 — the first full run of the refresh runbook

- **New models:** Claude Fable 5.2, GPT-6.2 Sol, Gemini 4 Carbon, Gemini 4 Neon, Gemini 4 Hydrogen, Mistral Large 4, DeepSeek V4.1 Flash, DeepSeek V4 Pro, Kimi K3.1 Pro and Qwen4-35B-A3B, each from fetched primary pages. 28 current models, 28 reference entries.
- **Superseded, kept as reference:** Fable 5.1, GPT-6.1 Sol, Gemini 3.8 Flash, Mistral Medium 3.5 and Kimi K3. Saved defaults, history and share links follow `superseded_by` to the successor, with a one-time notice.
- **Default model:** GPT-6.2 Sol, which ChatGPT's paid plans serve since 2026-11-23. Its thinking is optional (ChatGPT's Instant), so the default view now shows a wider range than GPT-6.1 Sol's always-on thinking did.
- **Site defaults:** chatgpt.com → GPT-6.2 Sol, gemini.google.com → Gemini 4 Hydrogen, chat.mistral.ai → Mistral Large 4, and chat.deepseek.com → DeepSeek V4.1 Flash (it had none).
- **Corrections:** Qwen3.8-27B thinks optionally; Gemini 3.5 Flash-Lite defaults to minimal thinking; Mistral Small 4 ships FP8; Gemma 4's exact parameter counts and BF16 precision.
- **Detection:** labels for GPT-6.2, Fable 5.2, Gemini 4 Carbon/Neon/Hydrogen, Mistral Large 4 and DeepSeek V4.1 Flash / V4 Pro resolve; ChatGPT's mode words mean GPT-6.2 Sol. The refresh log in `docs/CATALOG-REFRESH.md` lists what waits for a fact no reachable page states (GPT-6.2 Astra, GPT-6.1 Terra, Muse Ember and Wonder).

### Reasoning-token study

- `docs/REASONING-TOKEN-STUDY.md` and `scripts/reasoning-token-study.js`: measure the hidden reasoning tokens thinking models spend, from each provider's own usage field (Anthropic `output_tokens_details.thinking_tokens`, OpenAI `output_tokens_details.reasoning_tokens`, Gemini `thoughtsTokenCount`), over 40 prompts in 8 strata, and set them beside the engine's assumed range. `plan` runs offline; `run` resumes; only token counts are written. No run yet.

### Trust and correctness

- **UI wording:** the web app and popup no longer say "telemetry" or "peer-reviewed" about the figures, which are estimates from published research. `npm run check` now fails on either word in app copy, except where the copy says there is none.
- **Offline cache:** the PWA's cache name is a hash of `apps/web` (`scripts/sync-sw.js`, part of `npm run sync`), and `npm run check` fails when it is stale. The hand-set name had not changed through three UI releases, so returning visitors kept old files. The worker also leaves `/demo/` to the network.
- **MCP server:** every `tools/call` is checked against the tool's schema (`additionalProperties: false`, required fields, types, and the catalog's model, effort and region ids), and a bad argument is an error that says what to fix instead of a confident answer for the defaults. A malformed line gets a JSON-RPC parse error instead of stopping the server.
- **Eco-labels:** a label already published for a model that is later superseded keeps its URL and shows its successor's label, instead of being deleted, so embeds don't break (`scripts/generate-labels.js`). The five superseded in this refresh are the first.
- **Repository:** `Context/` removed from the working tree. (On 2026-12-23 it was also removed from history; see the top of this section.)
- **Docs:** README, ROADMAP and METHODOLOGY brought up to date; ROADMAP's status table was re-verified by running the suites.

## 2.2.0 (2026-11-30)

### Set-once brevity, measured savings ledger, Halton QMC uncertainty engine, WCAG AA accessibility & PNG share cards (PLAN.md Steps 26, 28, 30, 44, 46)

- **Set-once brevity (`ledger.js`, Step 26):** surfaces a guided one-line profile instruction card after 10 observed answers with direct links to ChatGPT Custom Instructions, Claude Profile Preferences, and Gemini Saved Info, then compares median observed reply length over the 10 answers before vs. 10 answers after setup.
- **Measured-only savings ledger & weekly goals (`ledger.js`, Step 28):** counts avoided energy strictly from verified actions (`apply` with Undo reversal, `budget_dial`, `instant` `0 Wh` answers, and `brevity_setup`), reconciles identically with `totalWh` even across archived events, evaluates optional weekly budgets in everyday units (`WEEKLY_GOALS`), and exports counted `savingsWh` inside `ecoprompt-team-v1`.
- **Deterministic QMC uncertainty engine (`distribution.js`, Step 30):** 512-point Halton sequence (`ImpactEngine.estimateDistribution`) over `estimator`, `thinking`, `utilization`, `infrastructure`, and `tokens`, returning P10 / P50 / P90 intervals and exact 100% log-variance attribution in `< 0.5 ms` (`METHODOLOGY §8.3`).
- **WCAG AA accessibility & canvas PNG share cards (Steps 44 & 46):** upgraded `.grade-badge`, `.grade-pill`, `.sticky-grade` (`#0B1120` ink, `4.66:1–9.1:1`), and `.btn-primary` (`#047857`, `5.48:1`) contrast, distinct `GRADE_DOTS` shapes (`🟢` A vs `🟩` B), concise `#coach-live-summary` / `#compare-live-summary` polite live regions, skip link, hero carousel pause + `prefers-reduced-motion`, arrow-key radiogroup navigation, `#save-modal` Tab focus trap, `Escape` card dismissal, and zero-network 1200×630 `<canvas>` PNG recap cards (`drawRecapCard`).

### Output calibration, Budget Dial, right-sizing, unknown-model floors, offline PWA, SVG eco-labels & zero-backend Teams (PLAN.md Steps 21–22, 24, 27, 31, 38–39, 41–42, 46)

- **Self-calibrating pre-send output estimates (`calibration.js`, Step 21):** clipped EWMA ($\alpha = 0.3$, outlier guard $[0.25\times, 4\times]$) over `log(observed / estimated)` per `(provider family × task type)` stored on-device (`cal:output`, zero text). Activates after 5 observed replies, respects explicit prompt budgets, surfaces *"calibrated to your last N answers"* on the pill card, and reports local median error before vs. after calibration with **Reset calibration** in the Impact tab.
- **Honest bounds & unknown-generation floors (`floorOnly`, Steps 22 & 31):** `detectModelFromLabels()` attaches `floorModelId` for versions newer than the shipped catalog while keeping `modelId: null`, and `estimateImpact(..., { floorOnly: true })` evaluates a `"≥"` grade floor (`"at least …"`) instead of guessing a point figure or silently substituting the site default.
- **Per-site Budget Dial & send-time right-sizing (`applyBudgetDial`, `rightSizeSuggestion`, Steps 24 & 27):** opt-in per-host dial (**Off · ≤100w · ≤250w · ≤500w**) visibly inserts a word budget before send while skipping existing budgets, fenced code, slash commands, translations, and `0 Wh` instant queries; `rightSizeSuggestion()` offers range-honest effort/model downshifts while staying silent on code, debugging, image, and agentic tasks.
- **Installable offline PWA, Web Share Target & Open Graph cards (`manifest.webmanifest`, `sw.js`, Steps 38 & 46):** cache-first offline service worker for airplane-mode coaching, Android/desktop Web Share Target intake (`?text=` / `?title=` / `?url=`), Open Graph + Twitter card metadata, and archival of `apps/mobile` to `docs/legacy/mobile`.
- **Static EU-style Eco-Label SVGs (`scripts/generate-labels.js`, Step 39):** generates zero-tracking `apps/web/labels/<model>.svg` badges for all 23 current models (showing full grade spans, method chip, and catalog vintage, regenerated on every Pages deploy) with one-click Markdown badge copy in the Model Explorer.
- **Aggregate-only team files & zero-backend Team/Personal Rollup (`team.js`, Steps 41–42):** **Export team file** downloads an `ecoprompt-team-v1` JSON summary (calendar-day granularity, SHA-256 `contentHash`, zero prompt text, zero URLs, documented in `docs/METHODOLOGY.md §8a`), and the new **Teams** section in `apps/web` merges 1..N team or personal history files offline in the browser (hiding per-member rows below 5 contributors) with sustainability-report CSV export.

### Instant `0 Wh` local answers, attachment detection & multi-turn meter (PLAN.md Steps 20, 25)

- **Instant `0 Wh` answers (`instant.js`):** zero-`eval` shunting-yard expression parser, percentage calculator (`"15% of 84.50"`), physical unit converter (length, mass, volume, speed, data size, and `°C / °F / K`), and offline world clock (`Intl.DateTimeFormat` over 45+ city timezones). Surfaces `= 42.16 km · no AI needed · 0 Wh` directly in the floating pill, extension popup, web coach, CLI, and MCP server with one-click *Copy answer & clear prompt*.
- **Attachment / screenshot / PDF footprint detection (`Sites.countAttachments`):** detects staged file, screenshot, and PDF chips in the composer region without reading file contents or filenames, adding a conservative `+750` prefill-token floor per attachment and badging the pill (`📎 N`). Includes an interactive `📎` attachment simulator in `apps/demo`.
- **Multi-turn conversation meter (`ImpactEngine.estimateTurn`, `eco:conversation`):** tracks accumulated input + observed output tokens per thread (`convKey`), computes cached (`0.25×` prefill) vs. uncached (`1.0×` prefill) turn bounds (documented in `docs/METHODOLOGY.md §2.4`), and offers a one-click *🌱 Summarize & start fresh* carry-over prompt on long threads.

### "Why this number?" provenance drawer, CLI, SDK wrapper & MCP server (PLAN.md Steps 29, 35–37)

- **Interactive *"Why this number?"* provenance drawer (`explainImpact`):** expands on the web coach, extension popup, and on-page pill card to show the full derivation chain — active-parameter / tier / benchmarked coefficients, hidden-thinking token band, host PUE / WUE / CIF (including proxy attribution), clamp notices, and clickable primary source links.
- **`@ecoprompt/core` CLI & ESM exports:** added `npx ecoprompt` (`packages/core/bin/ecoprompt.js` supporting `--model`, `--effort`, `--region`, `--out`, `--context`, `--compare`, `--explain`, `--json`, and stdin) plus dual CJS + zero-build ESM exports (`index.mjs`).
- **SDK footprint wrapper (`sdk.js`):** `withFootprint(client)` and `impactFromUsage(engine, response)` wrap OpenAI (`chat.completions` + `responses`) and Anthropic (`messages`) SDKs to compute exact-token footprints (discounting cached input tokens and pricing exact `reasoning_tokens` without double-counting) plus session rollups.
- **Zero-dependency MCP server (`@ecoprompt/mcp`):** JSON-RPC 2.0 stdio server (`packages/mcp/src/server.js`) exposing `estimate_footprint`, `coach_prompt`, `compare_models`, `instant_answer`, and `explain_number` over both newline-delimited JSON and `Content-Length` framing.

### One-click Apply & Undo in the chat box (PLAN.md Step 23)

- **Actionable tips in the on-page pill card:** *✂️ Trim it for me*, *➕ Add "≤100 words"*, and *➗ Halve the length* (`output_budget_long`, via `halveLengthBudget()` in `present.js`) rewrite the host composer directly across both `<textarea>` and `[contenteditable]` editors (`Sites.writeComposer()`).
- **One-click Undo:** every applied rewrite shows the energy delta and an inline *Undo* button that restores the original draft verbatim. Both the web coach and extension share the same actions from `present.js`.

### Response observer & post-reply Receipts (PLAN.md Steps 18–19)

- **Response observer (`createResponseObserver`):** after a confirmed send, watches the assistant reply until streaming completes (`stopButton` / `.demo-streaming` gone and 1.5 s without text mutation), counts real output tokens locally (`outTokensObs`) and visible *"Thought for …"* duration (`thinkSeconds`), and discards the reply text immediately.
- **Regenerate / Try again:** clicking a regenerate button records a new turn and observes the regenerated reply.
- **Post-reply Receipts (`describeReceipt`):** once the answer settles, the floating pill flips to a **Receipt** (`Receipt · N tok · …`) and the detail card compares observed vs. pre-send estimated tokens plus a *"≤150 words"* cap counterfactual on long answers.
- **Estimated vs. Observed in the Impact tab:** `eco:observe` re-prices the stored row at `outTokensObs`, retains pre-send `energyWhEst`, and rolls up `agg:daily.observed` (overall, by host, and by task type) so the popup's Impact tab still reads `agg:daily` alone.

### Product test harness, data contracts & store readiness (PLAN.md Steps 16–17, ROADMAP 0.3 & 2.1)

- **Headless Chrome E2E suite (`scripts/test-browser.js`):** zero-dependency CDP test runner exercising `apps/demo` (`chatgpt.html`, `claude.html`, `gemini.html`) and `apps/web` (`index.html`, `privacy.html`) in CI on Node 20 and 22.
- **Analyzer property tests & golden corpus:** 1,200-prompt seeded property suite (`analyzer-properties.test.js`) and labeled corpus (`corpus.test.js`) enforcing ≥95% precision/recall. Fixed two analyzer edge cases uncovered by the suite: full `http(s)://` URLs with query strings (`?please=1`) are now protected spans, and unquoted decimals (`26.2 miles`) remain visible to zero-AI math detection (`"how many km is 26.2 miles"`).
- **Data contracts, freshness & single-version gates:** `check-catalog.js` validates schemas and enforces 90-day catalog / 365-day grid freshness; `check-apps.js` enforces version `2.2.0` across all packages, data files, manifests, and README badge.
- **Privacy Policy:** added `PRIVACY.md` and hosted `apps/web/privacy.html` (enforced by `check-apps.js`), `.github/dependabot.yml`, single-run PR CI trigger, `.gitignore` rules for binary docs, and explicit parked status on `apps/mobile/README.md`.

### Site adapters and attach health (PLAN.md Step 15)

- **One adapter per supported site** in `apps/extension/sites/<host>.json`.
  It names the site's composer, send button, stop button, user and assistant
  turns, model picker, effort toggle and insert strategy. `scripts/sync-sites.js`
  checks the adapters and builds them into `sites/adapters.js`, so nothing is
  fetched.
  - The real sites' selectors are not verified yet (`lastVerified: null`).
    Only the demo adapter is.
  - The generic heuristic stays as the fallback, and now finds
    `contenteditable="plaintext-only"` composers too.
- **Sends are confirmed before they are recorded.** A send counts only once
  the composer cleared and a new user turn appeared. Nothing is recorded for:
  - Enter in a slash menu;
  - a send the page blocked while a reply streamed;
  - a "Send feedback" button, which no longer counts as a send button.
- **The popup says Attached / Not attached** on the current site. It names
  the adapter and when it was last verified. When an adapter's selector
  finds nothing, it says so and that EcoPrompt is using a generic guess.
- **The demo has the cases:** a slash menu (`/summarize`, `/image`) and
  "Send feedback" buttons. Its sends are still refused while a reply
  streams.

### A lighter runtime on every page (PLAN.md Step 14)

- **The content script stays out of a streaming reply's way.**
  - Once a composer is attached, it observes only the composer's region and
    the model picker's, not the whole page. The page is observed only while
    no composer is attached.
  - A heartbeat in idle time notices a removed or hidden composer and SPA
    navigation.
  - The pill moves when the composer moves (an IntersectionObserver
    inset to the composer's box, plus a ResizeObserver), with no layout read
    on scroll.
  - Scans and re-pricing run in idle time, with a max wait, so a reply
    that never stops streaming can't put them off.
  - Picker labels are read only when short.
  - **Measured** during a 2,000-token streamed reply on the demo:
    - observer callbacks went from 668 to 0;
    - layout reads went from 169 to 7;
    - the extension's CPU time went from 72 ms to 3.5 ms at 6× CPU
      throttling.
  - No long tasks in either run.
- **The web app redraws only what changed.**
  - Compare redraws only when its inputs change and only once it can be
    seen. Typing in the coach no longer redraws it on every keystroke.
  - A redraw moves the chart's bars from where they were instead of
    replaying the intro.
  - Tips and library cards are kept per tip or entry, so a focused button
    keeps its focus.
  - Each saved prompt is priced once, not on every search keystroke: a
    library search keystroke went from about 17 ms to under 1 ms with 60
    saved prompts.

### One presentation layer (PLAN.md Step 13, second half)

- **New `packages/core/src/present.js`**, holding what was copied across
  the surfaces:
  - the grade palette (`GRADE_COLORS`, `GRADE_DOTS`, `gradeBackground`),
    which was defined five times;
  - the formatters (`formatWh`, `formatMl`, `formatG`, `formatCif`,
    `formatCount`);
  - an estimate's labels (`describeImpact`, `savingClaim`), moved from
    `conversions.js`, plus `chipText` for a single chip;
  - `impactRequest`, the one request builder for the coach, the popup, the
    pill, the library and history re-scoring;
  - quick per-model grades (`quickGrades`, `QUICK_QUERY`);
  - the coach's tip actions (`tipAction`, `greenerModel`, `withWordBudget`,
    `changeNote`), moved from the web app so Step 23 can reuse them in the
    extension.
- **One rounding rule** for technical figures: three significant figures,
  at most three decimals. Some figures read differently:
  - 123 Wh, where it was 123.4 Wh;
  - 1.23 kg CO₂e, where it was 1.234 kg CO₂e;
  - 0.420 mL, where it was 0.4 mL.
- **Grid intensity** reads "g CO₂e/kWh" on every surface.
- **Gate:** `check-apps` refuses an app that maps grades to colours or rounds
  with `toFixed()`. It also holds the CSS grade colours equal to core's.

### One engine bootstrap (PLAN.md Step 13, first half)

- **No fetch and no fitting at start-up, on every surface.**
  - The extension and web app load one generated `vendor/core.bundle.js`:
    the core's scripts, the catalog, and every model's coefficients worked
    out in advance (`data/precomputed.json`).
  - Node and mobile get the same coefficients through `createDefaultEngine()`.
- **The web app works from `file://`.**
- **Gates:**
  - a test holds the precomputed coefficients equal to a fresh fit;
  - the sync check covers the bundle;
  - `check-apps` refuses `fetch(` in app scripts.
- New engine API: `precompute()`, the `precomputed` constructor option, and
  `ENGINE_STATS`.

### One analysis pass (PLAN.md Step 12)

- **Prompt analysis is about 10× faster on long pastes:** an 86k-character
  prompt now takes about 2 ms, from about 23 ms.
- **One pass.** Each analysis builds a `PromptContext`
  (`createPromptContext`) once and shares it between the detectors, so
  quoted text and code are found once instead of five times. The detectors
  still take plain text too.
- **Long prompts are read at their edges.** Past 12,000 characters, the task
  type, output budget and courtesy phrases come from the first and last
  6,000 characters. Tokens are still counted on all of it (METHODOLOGY §8).
- `analyzer.js` no longer contains literal NUL bytes, so `grep`, `file`
  and diff viewers treat it as text.

### History v2: record inputs, not just results (PLAN.md Step 11)

- **Each recorded query keeps what it was priced from:** model, effort,
  task type, token counts and region, plus the figures, never the text. A
  salted hash groups queries by conversation without storing the address.
- **Re-score history** in the popup re-estimates stored queries with
  today's catalog. Queries recorded before this version keep their saved
  figures.
- **No lost sends.** The service worker is the only writer, so several tabs
  sending at once can't overwrite each other. Queries are stored one key
  per day, with daily totals, and the Impact tab reads only the totals.
- **New switches:**
  - *Record my queries*;
  - *Pause on this site*, from the popup (no pill, nothing recorded);
  - *Keep individual queries for* 30 days to forever. Daily totals are
    always kept.
- **Your existing history moves over** on update, once.
- **The web library stores inputs, not frozen figures.** Each saved prompt
  is re-estimated with today's catalog, keeps its region and effort, and
  has *Open in coach*.
- Core's `aggregate` adds day totals as well as single queries
  (`aggregateImpacts`).

### Fixes for the verified bugs (PLAN.md Step 10)

- **Extension**
  - A composer the page replaced no longer records sends: its `keydown`
    listener is removed with the flag it was added with.
  - The pill hides while there is no composer, instead of showing a green
    "A" for nothing.
  - The popup's quick grades follow the effort shown, including after it is
    restored or changed.
  - **Days are calendar days.** The week chart, the today and week totals,
    the streak and the badge no longer shift by an hour across a
    daylight-saving change.
  - The badge resets at local midnight, using a `chrome.alarms` alarm (new
    `alarms` permission).
- **Web app**
  - **Compare and the coach agree:** Compare prices the prompt's task type
    too, and re-renders when the region or effort changes.
  - **No clamp on the answer length.** "Yes or no" is 8 tokens and "in
    2000 words" is 2,667. The token sliders are logarithmic, so both fit.
  - Share links keep a manually set answer length, and a link opened on an
    already-loaded page applies.

### Migration: nothing breaks for existing users (PLAN.md Step 7)

- **One default model, defined once in core:** GPT-6.1 Sol
  (`DEFAULT_MODEL_ID`). The web coach, the extension and mobile all read
  it. The web coach used to start on GPT-6 Luna.
- **Saved settings move to a current model.** A default model that is now
  an older entry follows its successor chain, for example GPT-4o to
  GPT-6.1 Sol. The extension writes the move back once, and the popup or
  options page says so once. A model with no successor (DeepSeek V3)
  takes the default and says so.
- **Old share links still reproduce their number.** They open the older
  model, list it in the picker, and offer *Compare with* its current
  successor in one click.
- **History and library entries keep their own model**, by name, marked
  "(older model)" in the library. Every model id any release has shipped
  still resolves; a test fixture lists all 46.
- **New engine methods:** `currentSuccessor()` and `migrateModelId()`.
- **New gates:** the catalog check requires the default model to be
  current, and the apps check refuses an app that defines a default model
  of its own.
- Fix: `getModel()` no longer returns inherited properties, so a share link
  naming `constructor` opens the default model instead of breaking the
  coach.
- The summarization tip names current small models instead of 2025 ones.

### Detection for 2026 pickers (PLAN.md Step 6)

- **The model pickers people see today are read correctly.** All 23 labels
  checked in PLAN.md finding 2 now resolve to the right model. Before, six
  of them silently resolved to an older, cheaper sibling.
- **Modes count.** ChatGPT's *Instant … Extra High* and *Pro*, Grok's
  *Fast*, *Expert* and *Heavy*, and meta.ai's *Instant*, *Thinking* and
  *Contemplating* set the model and its effort. The card says which, for
  example "GPT-6 Sol (mode detected on page) · extra-high effort".
- **A thinking mode on the page means thinking is on.** For a model whose
  thinking is optional, the estimate's low end now includes the least
  thinking (new `thinkingOn` option; METHODOLOGY §2.5.3).
- **Newer generations fail closed**, from a list generated from the
  catalog: GPT-7, Claude 6, Opus 5.6, Gemini 5 and the like. The card
  shows the site default and says the page's model isn't in the catalog
  yet.
- **Site defaults are 2026 models**, shown as assumed. Routers
  (Perplexity, Poe, Copilot, Gemini's *Auto*) say the model isn't visible.
  DeepSeek and Perplexity show no estimate, since their models aren't in
  the catalog.
- **meta.ai is supported.**
- **Demo playground:** 2026 labels on every page, an effort switch on
  Clarion, and two new pages, Orbit (meta.ai-style) and Quasar
  (Grok-style).
- Fix: an unknown generation no longer falls through to the looser
  selector group, where an unrelated label could read as an older model.

### The 2026 roster (PLAN.md Step 5)

- **23 current models** join the catalog, each estimated (`data_source:
  "estimated"`), with one fetched source per fact:
  - Anthropic: Claude Fable 5.1, Opus 5.5, Sonnet 5.5, Haiku 5.5.
  - OpenAI: GPT-6 Astra, GPT-6.1 Sol, GPT-6 Luna.
  - Google: Gemini 4 Argon, Gemini 3.8 Flash, Gemini 3.5 Flash-Lite,
    Gemma 4 26B-A4B, Gemma 4 31B.
  - Meta: Muse Spark 1.3, Muse Spark Open, Muse Glimmer 30B.
  - xAI: Grok 4.7.
  - Moonshot: Kimi K3.
  - Z.ai: GLM-5.3, GLM-5.3-Flash.
  - Alibaba: Qwen3.8-27B.
  - Mistral: Mistral Small 4, Mistral Medium 3.5.
  - NVIDIA: Nemotron 3 Ultra.
- **GPT-6 Sol is a reference entry** superseded by GPT-6.1 Sol, as OpenAI
  calls it the previous generation.
- **Every old entry says what replaced it** (`superseded_by`). DeepSeek V3
  and R1 point nowhere until DeepSeek V4 can be read from a primary source.
- **Waiting for a primary source:** DeepSeek V4, Qwen3.8-2.4T-A95B (no
  published precision, and too large to assume one), Gemini 3.1 Pro
  (preview id only), Gemma 4 E4B, Mistral Large 4.
- **The pickers list only current models.** The default models are now
  GPT-6 Luna (web coach), GPT-6.1 Sol (extension) and Gemini 3.5 Flash-Lite
  (popup comparison).
- **Gate refinement:** a precision a lab doesn't publish is estimated at 16
  bits, which errs high, so only a stated precision needs a source. This
  holds up to 200B total parameters, the range the estimator was fitted
  on. A larger model with no published precision waits.
- **Known issue:** very large open-weight models (Kimi K3, GLM-5.3, Muse
  Spark Open) estimate at tens of Wh per query at standard effort. At their
  vendors' default max or xhigh effort, that rises to hundreds of Wh. See
  PLAN.md Step 5's status note.

### Hosts for the 2026 models (PLAN.md Step 4)

- **Four new hosts** in `grids.json`: Meta, Moonshot AI, Alibaba Cloud and
  Z.ai. None has a document of its own that could be read from the build
  environment, so each **borrows** another host's figures and says so
  (`proxy_of`). Meta borrows AWS's until Meta's sustainability report PDF
  is read. The three China hosts borrow DeepSeek's China averages, as the
  plan specifies. See METHODOLOGY §4.1.
- **The engine resolves a proxy once, at load.** A proxy carries no numbers
  of its own and can't point at another proxy; anything else is refused.
  Estimates report the borrowing in `factors.hostProxyOf`.
- **Shown in the web coach:** the carbon card says "borrowed from AWS until
  Meta's own figures are read".
- **Gated in CI:** every grid entry cites a source, or is a proxy whose
  notes say why.
- Fix: a `host_key` such as `constructor` no longer resolves to an inherited
  property.

### Catalog gates and a monthly refresh (PLAN.md Step 9)

- **`scripts/check-catalog.js`** checks `models.json` in CI, as its own
  step, and in `npm test`. On top of the schema v3 rules it adds:
  - **No estimate on search-only facts.** Sources name what they vouch
    for (`fact`). A current model's estimate needs a fetched source for
    each fact it rests on: `params`, `precision` and `thinking` for
    `active-params`; `tier` and `thinking` for `tier`.
  - **No deny-listed citations.** A current entry may not mention an arXiv
    id from RESEARCH-2026 §3.1. The list is read from that document.
  - **`superseded_by` chains** end at a current model or an explicit
    `null`, with no loops and no unknown ids. Once any model is current,
    every reference entry needs one.
- **`check-apps` checks hard-coded model ids.** Every model id written
  into the apps, demo pages or core must exist in the catalog.
- **`docs/CATALOG-REFRESH.md`** is the monthly runbook: network access
  first, then what to check per provider, how to record sources, what each
  CI message means, and what the refresh PR lists.
- Nothing a user sees changes.

### Honest labels for estimates (PLAN.md Step 8)

- **One labelling function.** `describeImpact()` gives every app the same
  label for a result. See METHODOLOGY §2.5.8. A model nobody has measured
  shows:
  - its range, "0.252–12.6 Wh", or "≥ 8.93 Wh" for a floor;
  - an *estimated · tier* or *estimated · from parameters* chip;
  - a grade range when the range crosses a band ("A–E", coloured from A to
    E), or "≥ D" for a floor;
  - *likely high*, the chosen direction of error.
- **Measured and benchmarked models look exactly as before.**
- **Where it shows:**
  - web: coach, sticky pill, Compare cards, table and chart, explorer and
    library;
  - extension: pill, card and popup;
  - mobile: the badge accepts a grade range.
- **Everyday units for ranges.** `forImpact()` writes a range in one unit
  when one fits ("1.5–75.5 minutes of an LED bulb"). Otherwise each end
  gets its own unit. New: `energyRange()`, `waterRange()`,
  `carbonRange()`, and a repeat count, `forImpact(impact, 25)`.
- **No percentage between overlapping ranges.** `savingClaim()` returns
  "at least N%" only when the ranges are apart, and "probably less"
  otherwise. Compare's banner and the coach's switch button use it. This is
  pulled forward from Step 27.
- **Totals are ranges** when any entry is an estimate. `aggregate()` adds
  `range`, and `forTotals()` uses it. The extension's history stores each
  estimate's `lowWh` and `highWh`, and the web library keeps an entry's
  range.
- **Old model names leave the copy.** The web hero facts and Compare's
  opening trio are picked from the catalog. The README example waits for
  Step 5.
- **Fix:** the popup's quick grades were computed at *low* effort, because
  the effort control was read before it was restored. They now use the
  saved effort. This changes the popup's grades for o3, o4-mini,
  GPT-5 (Thinking) and DeepSeek-R1.

### Effort as each provider names it (PLAN.md Step 3)

- **One effort scale:** `none`, `low`, `standard` (alias `medium`),
  `high`, `xhigh`, `max`. Each level is a factor range on thinking. `xhigh`
  and `max` start at `high` and only widen upward, since nothing past
  `high` has been measured. See METHODOLOGY §2.5.7.
- **Provider vocabularies** (`EFFORT_VOCABULARIES`, `effortFromLabel()`)
  for Anthropic (fetched), plus OpenAI, Google, xAI, DeepSeek and Meta
  (search-only).
- **How the engine applies effort:**
  - An unknown or missing effort now means the model's `default_effort`.
    Only without one does it mean `standard`.
  - `none` switches thinking off. An adaptive or optional model then gets
    a point estimate; an `always` model treats it as `low`.
  - `multiAgent: true` makes an estimated model's figure a floor:
    `range.highWh` is null and `grade.floor` is set.
- **Benchmarked thinking models keep their single factor.** `xhigh` and
  `max` count as `high`, and `none` as `low`. The reference snapshot is
  unchanged.
- **Inherited property names no longer resolve.** Names like
  `constructor` used to pass as an effort level, effort vocabulary,
  weight precision or tier; now they are refused.

### Estimators for models nobody has measured (PLAN.md Step 2)

- A `current` entry can now carry an `estimate` block instead of benchmark
  points. The engine derives its numbers from the reference entries. Two
  methods are built; see METHODOLOGY §2.5.
- **`active-params`, for open-weight models.** It ports EcoLogits'
  energy-per-token relation (genai-impact/ecologits `d0b76e3`, MPL-2.0).
  It uses the model card's weight precision, and is bridged to this
  catalog's scale by the measured Llama 3.3 70B and Llama 3.2 1B entries.
  Its band is ×0.48–×2.08.
- **`tier`, for closed models.** It takes the median of a tier's
  reference members, with the cheapest-to-dearest member as the range.
  Tiers are named on the reference entries.
- **Thinking adds hidden tokens,** priced at the model's own per-token
  cost. The evidence is the GPT-5 pair and DeepSeek-R1's measurement.
  - `always` thinking pays at least the low end, with a floor at the
    tier's median plain answer.
  - `adaptive` and `optional` thinking range from no thinking at all.
- **A model that thinks is a range only.** `energy.wh` is then the range's
  geometric centre, for sorting and totals, never for display.
- Results gain `energy.range`, `water.range`, `carbon.range`, `grade.range`
  and `estimate`. The engine gains `evidence`.
- `scripts/estimator-validation.js` prints the leave-one-out tables.
- **No catalog model is estimated yet,** so nothing a user sees changes.
  The 2026 entries arrive in Step 5. The reference snapshot test still
  passes unchanged.

### Catalog schema v3 (PLAN.md Step 1)

- Every `models.json` entry now has a `status`.
  - `current` means a model a user can pick today.
  - `reference` means an older model, kept as evidence for the estimators
    and so stored history can re-score.
  - All 22 existing entries are `reference`.
- `thinking` (`always` / `adaptive` / `optional` / `none`) replaces
  `is_reasoning`. The `retired` flag, which the engine never read, is
  gone.
- Open-weight reference entries carry parameter counts and per-fact
  `sources`, fetched from the labs' model cards.
- Engine changes:
  - `listModels()` returns current models only.
    `listModels({ includeReference: true })` returns everything.
  - `compareModels()` with no `modelIds` compares the same set.
  - Reference ids always resolve.
  - Unknown statuses, unknown thinking modes, duplicate ids, and entries
    with an `estimate` block (which needs Step 2's estimators) are refused.
- **No number changed.** A snapshot test pins every reference estimate.
- **The UI is unchanged for now.** The apps ask for reference entries
  explicitly until Step 5 adds the 2026 models.
