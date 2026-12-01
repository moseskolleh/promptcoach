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
