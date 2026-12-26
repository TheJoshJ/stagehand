<img src="assets/icon.svg" width="56" height="56" alt="Stagehand">

# Stagehand

An open-source, side-monitor broadcast dashboard and sandboxed plugin host built with Electron, React, TypeScript, and Tailwind CSS.

## Features

- **Flexible Side-Monitor Dockable Layout**: Frameless obsidian desktop shell with drag-and-drop split panes, stackable tabs, **tear-off popout windows** with **cross-window docking**, named **Layout Presets**, **Command Palette (`Ctrl+K`)**, layout lock, always-on-top pin, and Launch on Startup.
- **1-Click Twitch Sign-In & Live Chat**:
  - Watch any Twitch channel's live chat immediately via anonymous IRC (with recent history hydration), or connect your broadcaster account in one click via Twitch Device Code Flow (OS-encrypted `safeStorage`, auto-refreshing tokens, shared session with embedded Twitch views).
  - Virtualized chat feed (`@tanstack/react-virtual`) with **7TV + Twitch emotes**, clickable **Emote Picker**, `@user` / `:emote` Tab autocomplete, link hover previews, and opt-in Safe Link Viewer.
  - **7TV-style drag-to-moderate** (`Delete → 1m → 10m → 1h → Ban`), native dockable **Viewer Card** tabs on username click, and customizable **Chat Highlight Rules**.
- **Activity Feed & Stream Controls**:
  - Live EventSub feed (follows, subs, resubs, gifts, bits, raids, channel point redemptions, hype trains) with subtle, muteable Web Audio local chimes.
  - Stream title, category (with box art), tags, and one-click Stream Markers.
- **Sandboxed Permission-Gated Plugin Marketplace**:
  - Connect OBS Studio in Settings or during onboarding. Open Scenes, Audio Mixer and Outputs independently or as one deck. Stagehand connects locally, defaults to port 4455 and can reconnect automatically. The Automations plugin handles OBS reward rules after approval.
  - Built-in storefront backed by [`TheJoshJ/stagehand-plugins`](https://github.com/TheJoshJ/stagehand-plugins) (**Automations**, **Govee Lights**), plus support for community collections, direct GitHub repos (`owner/repo`), and local dev folders.
  - Plugins run inside an isolated Chromium sandbox (`sandbox: true`, `nodeIntegration: false`, strict CSP including `img-src 'self' data: blob:`, session network blocking, and allowlist-enforced HTTP redirects with cross-origin secret stripping) with explicit per-host HTTP (`network:https://...`) and WebSocket (`network:ws://...`) permissions and permission-diff review on upgrades.
  - Each plugin has one Settings screen (connection details, hotkeys and its own `setupUi` page), available beside its panel or from Plugins, along with local OBS Browser Source overlays (`overlay`), and live logs.
  - Read the full **[Plugin Developer Docs](https://thejoshj.github.io/stagehand/)** (or the quick reference in [docs/PLUGINS.md](docs/PLUGINS.md) and [docs/stagehand-plugin.d.ts](docs/stagehand-plugin.d.ts)) to build and publish your own plugins.

## Development

```bash
pnpm install
pnpm run dev
```

Run tests, typecheck, and build:

```bash
pnpm test
pnpm run typecheck
pnpm run build
```

Run the VitePress Plugin Developer Docs locally (located in `docs-site/`):

```bash
pnpm run docs:dev
```

Build the docs site:

```bash
pnpm run docs:build
```

Package Windows installer:

```bash
pnpm run dist:win
```
