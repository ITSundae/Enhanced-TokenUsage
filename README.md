# Token Usage Tracker (Enhanced Fork)

A SillyTavern extension that tracks and visualizes token usage, prompt cache savings, provider routing, and real-time API costs for your chats.

Forked from [Vibecoder9000/Extension-TokenUsage](https://github.com/Vibecoder9000/Extension-TokenUsage) and maintained by **ITSundae** ([ITSundae/Enhanced-TokenUsage](https://github.com/ITSundae/Enhanced-TokenUsage)).

## Installation

1. Open SillyTavern and navigate to the **Extensions** menu (blocks icon).
2. Click **Install Extension**.
3. Paste the repository URL into the **Extension URL** field:
   ```
   https://github.com/ITSundae/Enhanced-TokenUsage
   ```
4. Click **Install for all users** or **Install just for me**.

> Existing usage history from `Vibecoder9000/Extension-TokenUsage` (`v1`/`v2`) is automatically backed up (`usageV2Backup`) and migrated losslessly to the `v3` provider + cache schema on first load.

## Key Features

- **Provider + Model Tracking**: Tracks `Source · Model` pairs (e.g. `DeepSeek · deepseek-v4-pro` separately from `OpenRouter · deepseek/deepseek-v4-pro`), plus upstream sub-providers (`DeepInfra`, `Chutes`, etc.) in hover tooltips and CSV exports.
- **Cached vs. Uncached Breakdown**: Splits input tokens into **Uncached**, **Cached**, Cache Hit `%`, and `$ Saved` across Today / Week / Month / All-Time cards, hover tooltips, and Config (`Uncached In`, `Cache Hit`, `Output` per 1M tokens).
- **Live "Refresh Pricing" Sync**: Fetches live pricing from OpenRouter (`/api/v1/models` + `/endpoints` for Flex tiers) and direct Chat Completion providers (`models.dev` with LiteLLM fallback and curated offline DeepSeek rates). Manual edits in Config automatically lock (`manualLocked`) until unlocked.
- **OpenRouter Flex (`:floor`) Support**: Optional toggle to automatically route OpenRouter requests via `:floor` (admitting discounted Flex service-tier endpoints with standard fallback) and calculate Flex rates.
- **DeepSeek Peak Surcharge Banner & Alerts**:
  - Displays whenever DeepSeek is the active Chat Completion Source or direct DeepSeek API usage data (`deepseek::*`) is present. Shows **Normal Pricing** (`1×`) vs. **Peak Surcharge (`2×` Tax)** with a live countdown and local timezone translation (`01:00–04:00` and `06:00–10:00 UTC`, Mon–Fri excluding weekends and Chinese public holidays for 2025–2027 + live `holiday-cn` refresh).
  - Automatically bills Peak-hour turns at `2×` normal rates and fires a configurable non-blocking alert (`Once per peak window`, `Every message`, or `Off`) when sending through DeepSeek during Peak Surcharge hours.
- **Overhauled Chart & Floating Chat Bar Mirror**:
  - Dedicated chart toolbar (`Tokens | Cost ($)` toggle and `7D | 30D | 90D | 365D` range), clickable model legend, compact `K/M` stat cards with exact hover tooltips, and a **Token Usage Tracker** item in the Chat Bar Extensions ("Wand") menu that opens a non-blocking, draggable Floating Panel.

## Development & Tests

Run the unit test suite (Node.js 18+):

```bash
node --test test/*.test.mjs
```

## License

This project is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0). See the [`LICENSE`](LICENSE) file for details.
