# `@ecoprompt/mcp` — EcoPrompt Coach MCP Server

Zero-dependency [Model Context Protocol](https://modelcontextprotocol.io) server over `stdio` so coding agents and AI assistants can estimate, compare, explain, and reduce their own environmental footprint.

## Tools exposed

- **`estimate_footprint`** — Energy (Wh), water (mL), carbon (g CO₂e), EU-style grade (`A–E`), everyday equivalents, and optional multi-turn context cost (`contextTokens`).
- **`coach_prompt`** — Token count, task type, courtesy-phrase trimming rewrite, output-budget advice, and `0 Wh` instant-answer check.
- **`compare_models`** — Ranks current 2026 models (or a subset) most efficient first, with range-honest savings claims.
- **`instant_answer`** — Evaluates arithmetic, percentages, unit conversions, and world timezones locally at `0 Wh`.
- **`explain_number`** — Full *"Why this number?"* provenance chain down to parameters, reference tiers, PUE/WUE/CIF, proxy status, and verified primary source URLs.

## Client configuration (Claude Desktop / Cursor / Claude Code)

```json
{
  "mcpServers": {
    "ecoprompt": {
      "command": "node",
      "args": ["/path/to/promptcoach/packages/mcp/src/server.js"]
    }
  }
}
```

## Arguments are checked, not guessed

Every `tools/call` is checked against the tool's `inputSchema` (which sets
`additionalProperties: false`) before the engine runs. A misnamed, mistyped
or missing argument, or a `modelId`, `reasoningEffort` or `regionKey` the
catalog doesn't know, comes back as an `isError: true` result that says what
to fix — for example `unknown argument "model" — did you mean "modelId"?` —
instead of a confident answer for the default model. So does a
`reasoningEffort` the model doesn't offer, on the tools that price one model
(`Claude Fable 5.2 has no reasoning effort "none"; it offers low (Low), …`);
`compare_models` prices each model at the level where it offers it, else at
its own default, as the web's Compare does. `coach_prompt` returns the
coach's tips, each with its saving worked out on this prompt; its model tip
prices the other model at the `reasoningEffort` given where that model
offers it, else at its own default. A level given is always carried, even
when it is the model's default (an argument has no default already picked);
on the web and in the popup, leaving the default picked carries nothing. A line that
isn't valid JSON gets a JSON-RPC `-32700` parse error, and the server keeps
running.
