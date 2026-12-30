# Thread Usage

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/mindroom-ai/thread-usage-client-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/mindroom-ai/thread-usage-client-plugin/actions/workflows/ci.yml)
[![Client SDK](https://img.shields.io/badge/MindRoom%20Chat%20SDK-86-blue)](https://github.com/mindroom-ai/mindroom-chat/blob/main/docs/client-plugins.md)

<picture>
  <source media="(prefers-reduced-motion: no-preference)" srcset="https://raw.githubusercontent.com/mindroom-ai/mindroom/main/assets/logo/logo-mark-animated.svg" />
  <img src="https://raw.githubusercontent.com/mindroom-ai/mindroom/main/assets/logo/logo-mark.svg" alt="MindRoom Logo" align="right" width="120" />
</picture>

A [MindRoom Chat](https://github.com/mindroom-ai/mindroom-chat) client plugin that shows per-thread AI **cost**, **tokens**, **models used**, and **context window fill** right on Compact thread cards and in thread details — with zero runtime dependencies and zero backend changes.

At a glance on a closed AI thread card: `≥ $1.42 · ≥ 420k · Opus 5.5 +1 · ◔ 64%` (with the context ring shifting to amber at `≥ 75%` and red at `≥ 90%`). Hover a card, open its thread menu, or hover the sidebar thread row to see the full breakdown.

## Screenshots

| Desktop (dark, with hover details)                                  | Desktop (light, with hover details)                                   |
| ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| ![Desktop dark with hover details](docs/screenshots/hover-dark.png) | ![Desktop light with hover details](docs/screenshots/hover-light.png) |

| Phone 390px (dark)                             | Phone 390px (light)                              |
| ---------------------------------------------- | ------------------------------------------------ |
| ![Phone dark](docs/screenshots/phone-dark.png) | ![Phone light](docs/screenshots/phone-light.png) |

## Why it's useful

- **Spot expensive threads before opening them:** Total spend (including subagents and workflows) and token volume sit quietly in the card's metadata row without extra pill clutter.
- **See context pressure across a whole room:** A micro progress ring shows how full the latest reported context window is, turning amber at `≥ 75%` and red at `≥ 90%` so you know which threads are nearing compaction.
- **Know which models worked on a thread:** Shows the latest model plus `+N` when multiple models contributed, with the full list in thread details.
- **Mobile-ready & unobtrusive:** On phone viewports, cards condense to cost and context fill (`≥ $1.42 · ◔ 64%`) so they fit cleanly beside avatars, reply counts, and the menu button. Human-only threads show nothing.
- **Clean example plugin template:** Demonstrates `threadCardBadges`, `threadDetails`, `usePluginConfig`, `useScreenSize`, theme-safe styling across all 23 MindRoom Chat palettes, and live Matrix event subscriptions with zero runtime dependencies.

## Quick start

Official [MindRoom Chat](https://github.com/mindroom-ai/mindroom-chat) builds (web, Mac, iOS, and Docker) bundle this plugin **off by default** (`defaultEnabled: false`), so you do not need to install or build anything — enable **Thread Usage** per-account in **Settings → Plugins** (synced across web, Mac, and iOS). Use the steps below only for custom builds or local development.

### 1. Build MindRoom Chat with this plugin

Clone this repository alongside [mindroom-chat](https://github.com/mindroom-ai/mindroom-chat), install it once, and pass its absolute path via `MINDROOM_CLIENT_PLUGINS`:

```bash
git clone https://github.com/mindroom-ai/thread-usage-client-plugin.git
cd thread-usage-client-plugin
npm ci

cd /path/to/mindroom-chat
MINDROOM_CLIENT_PLUGINS=/abs/path/to/thread-usage-client-plugin npx vite build
```

For Docker builds, copy the plugin into your build context and pass the build argument:

```bash
docker build -f docker/Dockerfile \
  --build-arg MINDROOM_CLIENT_PLUGINS=/src/plugins/thread-usage-client-plugin \
  -t mindroom-chat .
```

To bundle multiple plugins together, separate their paths with commas (for example, `pull-request-client-plugin` and `thread-usage-client-plugin`). Requires MindRoom Chat client SDK `86` or later.

### 2. Configure in `config.json` (optional)

The plugin starts **off by default** per account (`defaultEnabled: false`), and users opt in via **Settings → Plugins** (synced across web, Mac, and iOS). Once enabled, all `show*` display segments default to `true`. To customize which segments appear on Compact cards — or hide the plugin deployment-wide (`"enabled": false`) — add a `plugins["thread-usage"]` block to MindRoom Chat's `config.json`:

```json
{
  "plugins": {
    "thread-usage": {
      "enabled": true,
      "showCost": true,
      "showTokens": true,
      "showModels": true,
      "showContext": true
    }
  }
}
```

## Settings

This plugin is bundled **off by default** (`defaultEnabled: false`). Users enable or disable **Thread Usage** per-account in **Settings → Plugins** (synced across web, Mac, and iOS). Once enabled, all `show*` display segments default to `true`.

Deployment administrators can customize card segments or hide the plugin deployment-wide via `plugins["thread-usage"]` in `config.json`:

| Setting       | Default | Description                                                                                                                                        |
| ------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`     | `true`  | Set to `false` to hide the plugin deployment-wide (overrides per-account opt-in). `true` leaves it offered in Settings without opting accounts in. |
| `showCost`    | `true`  | Show total conversation cost on Compact cards.                                                                                                     |
| `showTokens`  | `true`  | Show compact total token count on Compact cards.                                                                                                   |
| `showModels`  | `true`  | Show the most recent model (and `+N` count) on Compact cards.                                                                                      |
| `showContext` | `true`  | Show the micro context-window ring and percentage on Compact cards.                                                                                |

Toggling individual `show*` options hides them on the card while keeping the full breakdown available in thread details (hover card, thread menu, and sidebar hover card).

<details>
<summary><b>How it works &amp; partial history (≥)</b></summary>

- **Data source:** Reads `io.mindroom.ai_run` (`version: 1`) metadata emitted by trusted MindRoom agents on the viewer's homeserver (skipping ignored users and redacted messages), including live streamed `m.replace` edits, server-bundled edits, encrypted-room decryptions, and bundled `thread.rootEvent` / `thread.replyToEvent` summaries on unopened threads.
- **Silent runs:** Includes runs loaded in the live room timeline or by Chat while a thread is open, even if the thread has no AI replies. Runs loaded only by the open thread are released when it closes. The plugin never fetches additional history.
- **History coverage:** Exact totals require both full reply history back to the root and complete reference history for silent runs.
  A thread card can return to showing a lower bound when you close the thread.
  Cards show lower bounds as `≥ $0.08` or `≥ 48k`; details say `At least $0.08` or `At least 48,000`.
  Lower bounds are rounded down at the displayed precision.
- **Pricing:** Cost uses prices reported by the backend, including separate subagent and workflow receipts; the plugin does not estimate prices from usage or model names.
  For replies without an explicit `cost_unknown` flag, an own price (including zero) is known.
  With neither the flag nor an own price, positive billable usage or a reply ending as `cancelled`, `error`, or `interrupted` makes spend a lower bound, even if ordinary child receipts are priced.
  Reasoning, total, and audio counters alone do not make spend a lower bound.
  A priced direct workflow has no separate lead-model charge, but unflagged legacy workflow receipts in `subagents_usd` remain a lower bound after cancellation, interruption, or error.
  An explicit `cost_unknown` flag overrides reply inference; a silent run without its own price still makes spend a lower bound.
  If no price was reported for any run or receipt, cost is omitted rather than shown as zero.
- **Reported tokens:** Token totals reflect the reported input and output counts and their cache breakdown, not an estimate from the conversation text.
  Missing or incomplete token reports on silent runs keep the token total a lower bound independently of pricing.
- **Context &amp; latest model:** Context fill uses the most recent loaded reply or silent run that reports a valid context input count and a positive window size.
  It is independent of thread token totals and pricing; model labels come from the loaded model reports.
- **Low overhead:** All mounted cards in a room share a multiplexed Matrix room/client subscription. The badge and details share one subscription per thread to Chat’s loaded silent runs.

</details>

<details>
<summary><b>Development, tests &amp; screenshots</b></summary>

Link a local `mindroom-chat` checkout with installed `node_modules` at `.mindroom-chat`:

```bash
ln -s /path/to/mindroom-chat .mindroom-chat
```

Typecheck, strict check, lint, and formatting (from this repository):

```bash
npm run typecheck
npm run strict
npm run lint
.mindroom-chat/node_modules/.bin/prettier --check src e2e README.md package.json tsconfig.json tsconfig.strict.json
```

Unit tests and production build (from `.mindroom-chat`):

```bash
MINDROOM_CLIENT_PLUGINS=/abs/path/to/thread-usage-client-plugin \
  MINDROOM_CLIENT_PLUGIN_TESTS_ONLY=1 npx vitest run

MINDROOM_CLIENT_PLUGINS=/abs/path/to/thread-usage-client-plugin \
  npx vite build
```

Playwright end-to-end tests and screenshot capture (from `.mindroom-chat`):

```bash
E2E_PLUGIN_DIRS=/abs/path/to/thread-usage-client-plugin \
MINDROOM_CLIENT_PLUGINS=/abs/path/to/thread-usage-client-plugin \
MRTU_SHOTS=/abs/path/to/thread-usage-client-plugin/docs/screenshots \
  just e2e-slot 3 --preview npx playwright test --project=thread-usage-client-plugin
```

`MRTU_SHOTS` also outputs `desktop-light.png` and `desktop-dark.png` alongside the four committed `hover-*` and `phone-*` shots.

</details>
