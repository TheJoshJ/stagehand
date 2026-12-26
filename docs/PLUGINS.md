# Stagehand — Sandboxed Plugin API & Publishing Guide

> **Full Documentation Site:** Browse the complete guides, API reference, security model, and examples at **[https://thejoshj.github.io/stagehand/](https://thejoshj.github.io/stagehand/)** (source in [`docs-site/`](../docs-site/), preview locally with `pnpm run docs:dev`).

Plugins run inside an isolated Chromium sandbox (`sandbox: true`, `nodeIntegration: false`, strict CSP including `img-src 'self' data: blob:` so plugin views cannot leak data via remote image loads, plus session-level network blocking). They have **no filesystem, shell, or raw network access**—every capability is explicitly declared in `plugin.json`, approved by the user, and enforced in the Electron main process.

TypeScript definitions for the full runtime SDK are available at [`docs/stagehand-plugin.d.ts`](stagehand-plugin.d.ts) and in [`TheJoshJ/stagehand-plugins`](https://github.com/TheJoshJ/stagehand-plugins) alongside a copy-paste starter template (`templates/starter-plugin/`).

---

## 1. Plugin Package Structure

A plugin is a folder (for local dev) or `.zip` archive (for GitHub Releases / feeds) containing:

```text
my-plugin/
├── plugin.json   # Required manifest, permissions, and settings schema
├── plugin.js     # Optional background worker (always-on while enabled)
├── panel.html    # Optional live dashboard panel (quick mid-stream controls)
├── setup.html    # Optional settings page shown in the plugin's Settings (`"setupUi": "setup.html"`)
├── overlay/      # Optional OBS Browser Source files (requires `overlay` permission)
├── assets/       # Optional static assets served alongside `overlay/`
└── banner.png    # Optional 16:9 (640×360) marketplace cover image
```

### `plugin.json` Schema

```json
{
  "id": "obs-controls",
  "name": "OBS Studio",
  "version": "1.0.0",
  "description": "Control OBS Studio via WebSocket v5 and Twitch Channel Points.",
  "author": "TheJoshJ",
  "homepage": "https://github.com/TheJoshJ/stagehand-plugins/tree/main/plugins/obs-controls",
  "bannerUrl": "https://raw.githubusercontent.com/TheJoshJ/stagehand-plugins/main/plugins/obs-controls/banner.png",
  "tags": ["OBS", "Controls", "Streaming"],
  "changelog": "v1.0.0\n- Initial release",
  "icon": { "type": "heroicon", "name": "VideoCameraIcon" },
  "entry": "plugin.js",
  "ui": "panel.html",
  "setupUi": "setup.html",
  "permissions": [
    "network:ws://127.0.0.1:4455/*",
    "twitch:events:read",
    "secrets"
  ],
  "settings": [
    { "key": "wsUrl", "label": "OBS WebSocket URL", "type": "text", "default": "ws://127.0.0.1:4455" },
    { "key": "password", "label": "OBS WebSocket Password", "type": "secret" }
  ]
}
```

### Available Permissions

| Permission | Access Granted |
|---|---|
| `twitch:events:read` | Subscribe to live Twitch events (subs, resubs, gifts, redemptions, bits, follows, raids) and list Channel Point rewards |
| `twitch:chat:read` | Subscribe to live Twitch chat messages |
| `twitch:chat:send` | Send chat messages and announcements as the broadcaster |
| `twitch:stream:read` | Read stream title, category, live state, viewer count |
| `twitch:stream:write` | Update stream title, category, tags, and create stream markers |
| `twitch:mod` | Delete messages, timeout, ban, and unban viewers |
| `secrets` | Read the plugin's own OS-encrypted secrets |
| `overlay` | Serve local OBS browser source overlays from `overlay/` + `assets/` on `127.0.0.1` with real-time SSE state updates |
| `network:<url-pattern>` | Outbound HTTP(S) via `stagehandPlugin.http.fetch` (`network:https://...`) or WebSocket via `stagehandPlugin.ws` (`network:ws://...` / `network:wss://...`) to that exact host/prefix |

---

## 2. Runtime SDK (`window.stagehandPlugin`)

Available in `plugin.js` (background worker), `panel.html` (dockable panel UI), and `setup.html` (settings page declared via `"setupUi"`):

- **`http.fetch(url, { method, headers, body, timeoutMs })`**
  - Enforces the granted `network:` allowlist in the main process on the initial request **and on every redirect hop** (redirects to unapproved hosts are blocked).
  - Supports `{{secret:keyName}}` placeholders inside `headers` so secrets are injected only on approved origins without exposing raw secret strings in JS.
  - **Cross-origin redirect protection:** When a redirect changes origin, Stagehand automatically strips `Authorization`, `Cookie`, and any secret-substituted headers so credentials cannot be exfiltrated via open redirects.
- **`ws`**: `connect(url)` → `{ socketId }`, `send(socketId, data)`, `close(socketId)`, `onEvent(cb)` — permission-gated outbound WebSockets (`network:ws://...` / `network:wss://...`) brokered in the main process without relaxing CSP.
- **`overlay`** *(requires `overlay` permission)*: `getBaseUrl()` returns the plugin's local `127.0.0.1` OBS Browser Source base URL serving `overlay/` and `assets/`; `setState(state)` publishes JSON to `/state.json` and pushes an instant Server-Sent Events (`state`) update to connected overlays.
- **`twitch`**: `onEvent(cb)`, `onChat(cb)`, `getRewards()`, `getStreamInfo()`, `sendChat(msg, replyId?)`, `sendAnnouncement(msg, color?)`, `createMarker(desc?)`, `updateStreamInfo(patch)`, `banUser({ userId, durationSeconds?, reason? })`, `unbanUser(userId)`, `deleteMessage(messageId)`.
- **`settings`**: `getAll()`, `get(key)`, `onChange(cb)`.
- **`secrets`**: `has(key)`, `get(key)`.
- **`storage`**: `getAll()`, `get(key)`, `set(key, value)`, `delete(key)` (persisted per plugin).
- **`ipc`**: `handle(channel, fn)` & `emit(channel, payload)` (in `plugin.js`), and `invoke(channel, payload)` & `on(channel, cb)` (in `panel.html` / `setup.html` → bidirectional RPC/push with your own `plugin.js` worker).
- **`openSetup()`**: Opens the plugin's Settings inside Stagehand, beside its panel. Settings holds the manifest `settings`, hotkeys and your `"setupUi": "setup.html"` page, so configuration stays out of the compact mid-stream `panel.html`.
- **`openExternal(url)`**: Opens an external `http(s):` URL in the user's default browser.
- **`log`**: `info(...)`, `warn(...)`, `error(...)` (visible in the Plugins Marketplace and in-pane Settings).

---

## 3. Publishing from Any GitHub Repo or Monorepo

### Option A — Collection Feed (`plugins.json`)
Host a `plugins.json` file at the root of a public GitHub repo (see [`TheJoshJ/stagehand-plugins`](https://github.com/TheJoshJ/stagehand-plugins) for a turnkey GitHub Actions workflow that zips plugins, publishes releases, and writes `plugins.json` automatically):

```json
{
  "name": "My Plugins",
  "plugins": [
    {
      "id": "my-plugin",
      "name": "My Plugin",
      "version": "1.0.0",
      "description": "What this plugin does",
      "author": "YourName",
      "bannerUrl": "https://raw.githubusercontent.com/you/my-plugins/main/plugins/my-plugin/banner.png",
      "tags": ["Twitch", "Automation"],
      "changelog": "v1.0.0\n- Initial release",
      "permissions": ["twitch:events:read"],
      "downloadUrl": "https://github.com/you/my-plugins/releases/download/plugins-latest/my-plugin-v1.0.0.zip",
      "sha256": "<sha256-hex>"
    }
  ]
}
```

Users add `owner/repo` (or any `plugins.json` URL) under **Plugins → Sources**. Stagehand checks for updates every 15 minutes (or on demand):
- **Same or fewer permissions** → downloads, verifies SHA-256, and **hot-reloads the plugin in place** with zero app restart.
- **New permissions added** → pauses the update until the user reviews and approves the new permissions.

### Option B — Single-Plugin GitHub Repo
Publish a GitHub Release with a `.zip` asset containing `plugin.json` + files. Users install directly with `owner/repo` under **Plugins → + Add → Install from GitHub…** (or **Sources**).

### Option C — Local Folder (Development)
Click **Plugins → + Add → Load local folder…** and pick your local plugin folder (such as `examples/govee-lights`). Edit files and click **Reload** in plugin settings to hot-reload live.
