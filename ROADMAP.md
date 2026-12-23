# EcoPrompt Coach — everything that needs to be done

The complete work breakdown, in dependency order. Unlike most roadmaps in this
position, this one starts from a working product: the engine is tested, CI is
green, and two surfaces are live. So this is mostly about **distribution,
durability and trust** rather than construction.

**Legend** — ⛔ blocker · ⚠️ correctness or trust risk · 🔧 engineering
· 📄 documentation · 🌍 operations · 🚀 growth

---

## Where the project actually stands

Verified by execution on 2026-12-08, not by reading the code.

| Check | Result |
|---|---|
| `npm test` | ✅ **194 engine, analyzer, property, corpus, contract, MCP & study-harness tests pass**, plus the catalog and app gates |
| `npm run check` | ✅ **1,590 static checks**, now including the PWA cache-name gate and the UI-wording gate (no "telemetry", no blanket "peer-reviewed") |
| `npm run check:catalog` | ✅ 56 entries, **28 current models**; schema, 90d/365d freshness and citation gates. Refreshed on 2026-12-08 (`docs/CATALOG-REFRESH.md` §6); the 90-day gate next fails on **2027-03-08** |
| `npm run test:browser` | ✅ 5 headless Chrome suites (Apply + Undo, send confirmation, receipts, instant answers, attachments, web app, themes) |
| CI on Node 20 and 22 | ✅ runs on `main` pushes and PRs, browser E2E included |
| GitHub Pages deploy | ✅ web app, demo playground and `/privacy.html` live. The offline cache now renews itself on every deploy (`scripts/sync-sw.js`) |
| Chrome/Firefox extension | ⛔ store-ready on paper (`PRIVACY.md`, MV3 `2.2.0`, store manifest without `localhost`), but **all 10 live-site adapters still have `lastVerified: null`**: none has been seen working on the real site |
| Mobile app | ✅ parked deliberately and archived to `docs/legacy/mobile`; the installable PWA with a Web Share Target replaced it (`PLAN.md` Step 38) |
| Repo weight | ⚠️ `Context/` removed from **all of history** on 2026-12-23 (`git filter-repo`, every branch force-pushed). A fresh clone is **36 MB**, almost all of it the unused brand PNGs; see 1.1. GitHub still serves the old files through the merged PRs' refs until GitHub Support purges them; see 1.2 |
| Governance files | ⚠️ `CHANGELOG.md`, `PRIVACY.md`, `.github/dependabot.yml` shipped; `CONTRIBUTING.md`, `SECURITY.md`, `CITATION.cff` still open |
| Grades for thinking models | ⚠️ any always-thinking model is graded C–E for a 7-token unit conversion, the default (GPT-6.2 Sol, thinking optional) is A–E, and grades for always-thinking models don't respond to the prompt. **Next measurement:** `docs/REASONING-TOKEN-STUDY.md` (4.5) |

The honest summary: the engine, the web app and the coaching features are built and tested. Three things stand between this and real users: **seeing the 10 site adapters work in logged-in sessions** (2.5), **submitting to the stores** (2.2), and **measuring hidden reasoning tokens** so the grades for thinking models carry information (4.5).

---

## Phase 0 — Credibility maintenance

The methodology is the defensible asset. `docs/ARCHITECTURE.md` says so
outright: *"The defensible asset is the methodology + trust."*

### 0.1 ✅ Model catalog refreshed to 2026 + 90-day CI freshness gate

**Done (`PLAN.md` Steps 1–9, 17):** 23 current 2026 models with honest ranges and fetched per-fact provenance, 23 reference entries with `superseded_by` chains, `docs/CATALOG-REFRESH.md` monthly runbook, and `freshnessProblems()` in `scripts/check-catalog.js` failing CI past 90 days.

### 0.2 📄 Set and publish a review cadence

`docs/CATALOG-REFRESH.md` documents the monthly catalog runbook. Still worth adding to `docs/METHODOLOGY.md §8`: who reviews infrastructure/grid numbers and what triggers an out-of-cycle update.

### 0.3 ✅ Version drift reconciled + `CHANGELOG.md` + CI version gate

**Done (`PLAN.md` Step 17):** All packages, data metadata, extension manifests, and the README badge are aligned at **2.2.0**, `CHANGELOG.md` tracks every shipped step, and `scripts/check-apps.js` fails CI on any version mismatch.

---

## Phase 1 — Repository weight and licensing hygiene

⚠️ This phase is small, and one part of it may be urgent.

### 1.1 ⚠️ ~58 MB of binaries that nothing references

**Status 2026-12-23:** `Context/` is gone from every commit on every branch
(history rewritten with `git filter-repo --invert-paths --path Context/`; six
commits that touched only `Context/` dropped out, and every branch's files are
otherwise unchanged). A fresh clone fell from 58 MB to 36 MB. The brand PNGs
(34 MB) are still in `docs/brand-assets/` and in history: moving them out is
the next step, and shrinking `.git` for them would take a second rewrite.

`.git` is **58 MB** for a project whose entire source is under 6,000 lines.

| Path | Size | Referenced by code or docs? |
|---|---|---|
| `Context/MVF.EIA.S2.REV-Presentation conv.pdf` | 21 MB | **no** |
| `docs/brand-assets/*.png` (7 files, 2816×1536) | 34 MB | **no** |
| `Context/How Hungry is AI.pdf` | 1.7 MB | **no** |
| `Context/Prototypes PartnerFeedback DetailedReport.pdf` | 396 KB | **no** |
| `Context/Eco-Friendly Alternatives (Dashboard).xlsx` | 76 KB | **no** |

`docs/brand-assets/ICON_MAPPING.md` already says it plainly:

> **Status: legacy design reference.** These PNGs (≈5 MB each) were produced
> for the v1 prototype. No current app loads them […] safe to move out of the
> repository.

Every contributor pays that 58 MB on every clone, forever, for assets the
project itself has marked as dead.

**Do:** move the brand assets to a release attachment or a design drive, and
delete `Context/` from the working tree. Note that removing them from HEAD does
**not** shrink `.git` — history rewriting (`git-filter-repo`) is the only thing
that does, and it breaks every existing clone and PR. Given the repo's age and
small contributor count, doing it now is far cheaper than doing it later, but
it is a deliberate call to make with anyone who has a fork.

### 1.2 ⚠️ Check what is in `Context/` before it stays public

**Status 2026-12-23:** removed from history on every branch, at the
maintainer's request; the partner-feedback report attributes opinions to named
individuals (by first name). What remains:

- **GitHub still serves the old commits by ID.** The 65 merged pull requests
  keep read-only refs (`refs/pull/N/head`) to their original commits, and every
  one of them contains `Context/`. Only GitHub Support can remove those refs
  and the cached views ("Removing sensitive data from a repository" in GitHub's
  docs). Until then, a link to an old commit still opens the files.
- **Every existing clone holds the old history.** Re-clone, or fetch and
  `git reset --hard origin/main` on each branch; pushing an old branch would
  bring the files back.
- **Copies made while the repo was public** (clones, caches, archives) are
  outside anyone's reach. If the partners did not agree to publication, tell
  them.

Two of those files deserve a look before anything else happens to them, because
this is a **public repository**:

- **`How Hungry is AI.pdf`** is the Jegham et al. paper. arXiv papers carry
  per-submission licences and not all of them permit redistribution. Link to
  `arXiv:2505.09598` instead of vendoring the PDF — the citation is already in
  `METHODOLOGY.md §9` and is more useful than a copy that cannot be updated.
- **`Prototypes PartnerFeedback DetailedReport.pdf`** is partner feedback,
  apparently from the Digital Society School / Ministry of Finance (NL)
  engagement named in the README. Confirm those partners intended their
  detailed feedback to be published before leaving it in a public repo. If
  they did not, `git rm` is not sufficient — it stays in history until the
  history is rewritten.

This is the one item in this document worth doing this week regardless of
everything else.

### 1.3 ✅ Extend `.gitignore`
**Done:** `*.pdf`, `*.xlsx` and `*.docx` are ignored, with the reason in a comment.
The current file is good. Add `*.pdf`, `*.xlsx` and `*.docx` under a comment
explaining that source documents belong in a drive, not in git — so this does
not recur.

---

## Phase 2 — Ship the extension

The extension is the product's whole distribution story and it is currently
installable only by developers who clone the repo and enable Developer Mode.
Everything in Phase 2 is between here and a real user.

### 2.1 ✅ Write a privacy policy

**Done:** `PRIVACY.md`, hosted at `/privacy.html`.

**File:** `PRIVACY.md` + a hosted URL

The Chrome Web Store **requires** a privacy policy URL for any extension
handling user content, and this one reads the text of everything a user types
into ten AI chat sites. Without it, submission is rejected.

The good news is that the policy is genuinely strong and easy to write:
`docs/ARCHITECTURE.md §5` establishes that everything runs client-side, prompts
never leave the device, and history lives in `chrome.storage.local`. Say
exactly that, name the `storage`, `activeTab` and `alarms` permissions and why
each is needed (`alarms` resets the badge's daily count at midnight), and state that there is no analytics, no network call, and no account.

That is a better privacy story than almost anything else in this category. It
is worth stating loudly rather than burying in an architecture doc.

### 2.2 ⛔ Prepare the store listing
Screenshots (the demo playground at `apps/demo` is purpose-built for
producing clean ones), a promotional tile, a category, a support contact, and
a description that leads with the relatable-units hook rather than the
methodology.

### 2.3 ✅ Justify the host permissions before review

**Done:** the store manifest lists only the AI hosts; `localhost` and the demo
hosts live in `manifest.dev.json`.
The manifest requests content-script access to ten AI hosts plus
`moseskolleh.github.io`, `localhost` and `127.0.0.1`. The last three are
development conveniences and reviewers treat broad host permissions as the
main risk signal. Ship the store build without `localhost`/`127.0.0.1`, or be
ready to explain them. Keep `activeTab`, `storage` and `alarms` — all three
are easy to defend.

### 2.4 🔧 Submit to Firefox and Edge too
MV3 is broadly portable and both stores are less crowded. Firefox needs a
`browser_specific_settings` key and uses the `browser.*` promise API;
`background.service_worker` may need a fallback.

### 2.5 ⛔ The selector fragility problem

**Status 2026-12-08:** site adapters and attach health shipped (Step 15): the
popup says when the pill could not attach. What is still missing is the one
thing no test here can do: **open each of the 10 sites logged in, confirm the
pill attaches and the model label resolves, and set `lastVerified`** in
`apps/extension/sites/<host>.json`. Every adapter is `null` today. This is
now the blocker for shipping.

**File:** `apps/extension/content.js`

The content script finds the composer and the model picker with CSS selectors
against ten third-party sites that redesign without notice. When ChatGPT
changes a class name, the pill silently stops appearing — no error, no test
failure, and the user simply thinks the extension is broken.

`scripts/check-apps.js` is static analysis and cannot catch this by
construction. The demo playground catches regressions in *our* code but its
mock DOM does not track the real sites.

**Do:**
- Add a scheduled CI job that loads each supported site's public landing page
  and asserts the selectors still match something. It cannot log in, but it
  catches the majority of redesigns.
- Make failure visible in the extension: if the composer is not found after N
  seconds on a `matches` host, surface a quiet "couldn't attach to this page"
  state in the popup rather than failing silently.
- Keep selectors in one table with a "last verified" date per site.

### 2.6 ✅ Add browser-level tests

**Done:** `npm run test:browser` drives the real content script against the
demo playground in headless Chrome, in CI.
Playwright against `apps/demo` would exercise the real content script against
the three mock interfaces — the injection, the pill, the history write — none
of which any current test covers. The playground already exists for exactly
this purpose; wire it to CI.

---

## Phase 3 — Mobile: decide before building

**Status 2026-12-08: decided.** Parked and archived to `docs/legacy/mobile`;
the installable PWA with a Web Share Target took its place (Step 38). The
notes below are kept for whoever reopens it.

`apps/mobile` is a well-structured skeleton where every screen is a TODO:
`CoachScreen`, `CompareScreen`, `ImpactScreen`, `LibraryScreen`,
`SettingsScreen`, and `shareTarget.ts`. `engine.ts` is complete and correct —
the core imports cleanly through the workspace, so the hard integration
question is already answered.

### 3.1 🔧 Make the build-or-park call explicitly
A React Native app is a large, permanent maintenance commitment: two app store
review processes, OS upgrade churn, and release engineering — for a project
currently maintained by one person. The extension is unshipped and the catalog
is stale; both deliver more user value per hour than a third surface.

The roadmap in `docs/ARCHITECTURE.md` already puts mobile in the "Later" row.
**Recommendation: park it deliberately**, add a line to `apps/mobile/README.md`
saying so and why, and revisit after the extension is in a store and the
catalog has a maintenance cadence. A parked skeleton that says it is parked is
an asset; one that looks abandoned is a liability to a funder reading the repo.

### 3.2 🔧 If it is built, build the share-sheet first
`shareTarget.ts` is the genuine mobile-only capability — analysing a prompt
shared from the ChatGPT or Claude *apps*, which no extension can reach. The
other four screens duplicate the web app. Ship the share sheet plus the Coach
screen, and let the rest wait for evidence anyone wants it.

### 3.3 🔧 Verify the workspace assumption before writing UI
`apps/mobile/package.json` declares `"@ecoprompt/core": "file:../../packages/core"`,
but the root `workspaces` array lists only `packages/core` — mobile is not a
workspace member. The Metro bundler's handling of a symlinked CommonJS
dependency is the classic first-day blocker. Prove the import works in an Expo
build before anything else is written.

---

## Phase 4 — Trust, verification and research standing

This is where the project's real moat is, and where the cheapest wins are.

### 4.1 📄 Add `CITATION.cff`
The project is built on academic sources and is plausibly citable itself. A
`CITATION.cff` plus a Zenodo–GitHub Releases hook mints a DOI per release and
turns the methodology into something a paper can reference. Low effort, high
credibility return.

### 4.2 🚀 Publish the validation the methodology implies
`METHODOLOGY.md` fits per-token coefficients from published benchmark points.
Nobody has published a comparison of *this* engine's predictions against
independent measurements. Doing so — even on a handful of models — converts
"a well-sourced estimator" into "a validated estimator", which is the
difference between a useful tool and a citable one.

### 4.3 ✅ Surface uncertainty in the UI, not just the docs

**Done:** every figure shows a range and a method chip, and *"Why this
number?"* opens the provenance chain. The flip side is 4.5.
Every model carries a `data_source` of `measured`, `extrapolated` or
`anchored`, and `energy_wh_std` alongside every mean — **12 of 21 models are
`extrapolated`** and only 8 are `measured`. The engine knows how confident it is. Show it: a figure from an
extrapolated model should not look identical to one from a measured model. This
is the same discipline `METHODOLOGY.md §8` already applies in prose.

### 4.5 ⚠️ Measure hidden reasoning tokens

For thinking models the range is now so wide that the grade stops carrying
information: the default model (GPT-6.2 Sol) is B–E for "How many km is 26.2
miles?", every always-thinking frontier model is D–E whatever the prompt, and
most of them get the same number. All of it traces to two 2025 evidence pairs for hidden
tokens. The providers report the real count on every API response, so this
needs API calls, not GPUs. Design, harness and decision rules:
[`docs/REASONING-TOKEN-STUDY.md`](docs/REASONING-TOKEN-STUDY.md). Start with
the 120-call pilot.

### 4.4 ⚠️ Keep grid factors current

**2026-12-23:** OpenAI's measured fleet factors replaced Azure's corporate averages for current OpenAI models (`openai_fleet`, METHODOLOGY §1.1). The other hosts still carry 2024–2025 corporate figures.
`grids.json` carries regional carbon intensity and water factors that move
annually as grids decarbonise. Give them the same staleness check as 0.1.

---

## Phase 5 — Product and growth

### 5.1 🚀 Instrument nothing, measure anyway
The privacy stance (no telemetry) is a real asset and should not be traded
away for analytics. Measure through voluntary channels instead: store install
counts, GitHub stars, a "share your result" flow that the *user* initiates.
Resist the first request to add tracking to prove impact to a funder — the
privacy claim is worth more.

### 5.2 🚀 Org dashboards — the stated monetisation hypothesis
`docs/ARCHITECTURE.md` names this as the next phase: team aggregates, goals,
Slack/Teams weekly recaps, with a CSRD sustainability-reporting tailwind.
Note the tension to resolve first: a team dashboard needs prompts or their
derived metrics to leave the device, which is exactly what §5 promises they
never do. Design the aggregation boundary — send grades and totals, never
prompt text — before writing any of it, and document that boundary as
carefully as the measurement boundaries in `METHODOLOGY.md`.

### 5.3 🚀 Accessibility and internationalisation
The audience for "your AI use has a footprint" is global and the UI is
English-only. Also run a real accessibility pass: colour-coded A–E grades need
a non-colour channel, and the web app's grade badges and charts need
screen-reader text.

### 5.4 ✅ The zero-AI alternatives feature is underplayed

**Done:** instant `0 Wh` answers solve arithmetic, conversions and clock
questions locally, in the pill, the web coach, the CLI and the MCP server.
`analyzer.js` detects when a calculator, a weather app or a search would answer
the question better than an LLM — arguably the highest-leverage advice the tool
gives, since it is the only one that takes the footprint to zero. It is one tip
among many. Consider giving it its own moment in the UI.

---

## Phase 6 — Project durability

### 6.1 📄 Governance files
Missing: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`,
`CHANGELOG.md`, `.github/ISSUE_TEMPLATE/`, `.github/PULL_REQUEST_TEMPLATE.md`.
For a project that wants outside contributors and institutional adoption,
these are cheap and they are the first thing a reviewer checks.

`CONTRIBUTING.md` should lead with the two rules that already govern this
codebase: run `node scripts/sync-core.js` after touching `packages/core`, and
every number traces to a citation in `METHODOLOGY.md`.

### 6.2 🌍 Dependabot and supply chain
The project's zero-dependency stance makes this nearly free. Add
`.github/dependabot.yml` for GitHub Actions versions — `actions/checkout@v4`
and `setup-node@v4` are floating tags today and should be pinned to commit
SHAs.

### 6.3 🌍 Harden the release path
Tag releases, attach a packed extension zip, and record what changed. Right now
there is no way to tell which commit corresponds to extension 2.2.0.

### 6.4 🌍 Bus factor
One maintainer. `docs/legacy/` holds the original Digital Society School
handover, which suggests this has already survived one transition — write down
what a second one would need.

---

## Sequencing

```
1.2 check Context/ licensing ──┐   (this week, regardless of anything else)
0.1 refresh model catalog ─────┤
0.3 version drift + CHANGELOG ─┤
                               ├── 2.1 privacy policy ── 2.2 store listing ──▶ SHIPPED
2.5 selector monitoring ───────┤                                                   │
2.6 Playwright on apps/demo ───┘                                                   │
                                                                                   ▼
                              4.1 CITATION + DOI ── 4.2 validation ──▶ CITABLE
                                                                                   │
                                            5.2 org dashboard ──▶ REVENUE ─────────┘
```

**If only three things get done (2026-12-08):** confirm the 10 site adapters
in logged-in sessions and submit the extension (2.5, 2.2), run the
reasoning-token pilot (4.5), and decide whether to rewrite history to drop
`Context/` (1.2). The first is the only thing between the product and its
users, the second decides whether the grades for thinking models mean
anything, and the third is a partner-trust question that `git rm` did not
settle.

---

## Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Catalog staleness silently misreports a new frontier model | **Certain over time** | High — undermines the one claim the product makes | 0.1, CI staleness gate |
| Third-party material published without permission in `Context/` | Unknown — **needs checking** | High — licensing and partner trust | 1.2 |
| Site redesign silently breaks the extension | **High** — ten third-party sites | High — user sees a dead feature, not an error | 2.5, 2.6 |
| Store rejection for missing privacy policy | Certain if submitted as-is | Medium — delay only | 2.1 |
| Mobile app absorbs effort the extension needs | Medium | Medium | 3.1 — park it explicitly |
| Org dashboard erodes the privacy claim | Medium | High — privacy is the enterprise story | 5.2 — design the boundary first |
| Provider-published figures diverge from this engine | Medium | Medium | 4.2 validation, 0.2 review cadence |
| Bus factor of one | **Current state** | High | 6.1, 6.4 |

---

## Definition of done, for any new model in the catalog

1. Three benchmark points (`short`, `medium`, `long`) with means **and**
   standard deviations.
2. `data_source` honestly set to `measured`, `extrapolated` or `anchored`.
3. `host_key` resolves in `grids.json` — the engine rejects a model whose host
   has no grid entry at construction, and there is a test for it.
4. Any `provider_reported_anchor` records its **boundary**, because provider
   figures are scoped to flatter their own stacks.
5. The source is cited in `METHODOLOGY.md §9`.
6. `detectModelFromLabels` maps the provider's picker label to the new id.
7. `node scripts/sync-core.js` has been run and `npm test` passes.
