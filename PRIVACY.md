# Privacy Policy — EcoPrompt Coach

**Last updated:** 2026-11-30  
**Applies to:** EcoPrompt Coach browser extension (Chrome, Edge, Firefox) and web app (`https://moseskolleh.github.io/promptcoach/`)

## Summary in one sentence

**EcoPrompt Coach runs 100% locally on your device: it has no server, makes zero network requests, collects no analytics or telemetry, and never stores or transmits the text of your prompts or AI replies.**

---

## 1. What EcoPrompt Coach reads on supported AI chat pages

When enabled on a supported AI chat site (`chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, `copilot.microsoft.com`, `chat.mistral.ai`, `chat.deepseek.com`, `www.perplexity.ai`, `poe.com`, `grok.com`, `meta.ai`), the extension's content script reads DOM elements locally inside your browser tab in order to:

1. **Estimate your draft's footprint before you send:** counts characters/tokens in the chat input box, detects task cues and courtesy phrases locally, and reads the visible model/effort switcher label so it can show an eco-grade pill.
2. **Apply optional one-click edits or your opt-in Budget Dial:** only when you click an action button (such as *Trim it for me* or *Add "≤100 words"*) or enable the per-site *Budget Dial* (`Brief` / `Standard` / `Detailed`), visibly updates the draft in the composer before send.
3. **Measure observed reply length (Receipts & local calibration):** after you send a message, watches the assistant's reply container until streaming finishes, counts the reply's token length (and visible *"Thought for …"* duration if shown), and discards the text immediately.

**Neither your prompt text nor the assistant's reply text is ever written to extension history or sent anywhere.**

---

## 2. What is stored on your device

All stored data stays inside your browser (`chrome.storage.local`, `chrome.storage.sync`, or `localStorage` on the web app):

- **Query history (`chrome.storage.local`, extension only):** if *Record my queries* is enabled, each sent query stores only numeric and categorical metadata: timestamp, hostname (e.g. `chatgpt.com`), catalog model ID, effort level, task category, input token count, estimated and observed output token counts, grid region key, a locally salted 64-bit SHA-256 hash of the conversation origin + path (`convKey` — never the raw URL or conversation title), and the resulting energy/water/carbon estimates.
- **Daily aggregates (`agg:daily`) & output calibration (`cal:output`):** summed daily query counts/footprints plus a clipped EWMA of observed-to-estimated output token counts per provider family × task type (zero text, resettable anytime).
- **Preferences (`chrome.storage.sync`):** your default model, electricity grid region, reasoning effort assumption, paused sites list, per-site Budget Dial mode (off by default), pill visibility toggle, and history retention window (forever, 1 year, 90 days, or 30 days).
- **Web app Prompt Library (`localStorage`):** prompts you explicitly click *Save to library* on in the web app are stored in your browser's `localStorage` until you delete them.

---

## 3. Browser permissions explained

- **`storage`:** saves your preferences and local query footprint totals on your device.
- **`activeTab`:** allows the popup to check whether EcoPrompt Coach is attached or paused on the currently open chat tab.
- **`alarms`:** triggers a local midnight timer to reset the toolbar icon's daily query counter and prune expired daily rows according to your retention setting.
- **Host permissions (supported AI chat domains):** injects the on-page eco-grade pill and local token counter on those specific AI chat sites only.

---

## 4. Your controls

- **Pause on any site:** toggle *On `<site>`* off in the extension popup to hide the pill and stop recording on that site.
- **Turn off history recording:** uncheck *Record my queries* in Settings at any time.
- **Retention & deletion:** set *Keep individual queries for* (30 / 90 / 365 days) in Settings, click **Reset calibration** to clear learned token ratios, or click **Reset data** in the popup's Impact tab to permanently erase all stored rows and totals.
- **Data portability & aggregate-only team files:** click **Export CSV** / **Export JSON** for your personal rows, or **Export team file** (`ecoprompt-team-v1`) to download a calendar-day summary containing zero per-query rows, zero URLs, and zero text. Merging team files in the web app runs 100% in your browser with per-member rows hidden below 5 contributors.

---

## 5. Contact

Questions or security/privacy reports: open an issue at <https://github.com/moseskolleh/promptcoach/issues> or email <mailto:geomentaqua@gmail.com>.
