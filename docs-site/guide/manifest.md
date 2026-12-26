# Manifest (`plugin.json`)

Every plugin has a `plugin.json` at its root. If it's in a `.zip`, it can be at the archive root or one folder deep. Stagehand validates the manifest when you install, reload, or update the plugin. A manifest that fails validation is rejected with an error explaining why.

## Annotated example

```jsonc
{
  // ── Identity ───────────────────────────────────────────────
  "id": "obs-live-deck",                 // required · /^[a-z0-9][a-z0-9_-]{1,47}$/
  "name": "OBS Live Deck",               // required
  "version": "1.2.0",                    // required · any non-empty string
  "description": "Scene buttons, Channel Point scene triggers, and a live OBS status panel.",
  "author": "TheJoshJ",
  "homepage": "https://github.com/TheJoshJ/stagehand-plugins/tree/main/plugins/obs-live-deck",

  // ── Marketplace presentation ───────────────────────────────
  "icon": { "type": "heroicon", "name": "VideoCameraIcon" },
  "bannerUrl": "https://raw.githubusercontent.com/you/plugins/main/plugins/obs-live-deck/banner.png",
  "screenshots": [
    "https://raw.githubusercontent.com/you/plugins/main/plugins/obs-live-deck/shot-panel.png",
    "https://raw.githubusercontent.com/you/plugins/main/plugins/obs-live-deck/shot-setup.png"
  ],
  "tags": ["OBS", "Controls", "Twitch"],
  "changelog": "v1.2.0\n- Setup window with scene mapping\n\nv1.1.0\n- Channel Point triggers",

  // ── Code ───────────────────────────────────────────────────
  "entry": "plugin.js",                  // hidden background worker
  "ui": "panel.html",                    // dockable live panel
  "setupUi": "setup.html",               // settings page, shown in the plugin's Settings

  // ── Capabilities ───────────────────────────────────────────
  "permissions": [
    "twitch:events:read",
    "network:ws://127.0.0.1:4455/*",
    "secrets",
    "hotkeys"
  ],

  // ── Global hotkeys (requires the "hotkeys" permission) ─────
  "hotkeys": [
    { "id": "save-replay", "label": "Save replay", "defaultAccelerator": "CommandOrControl+Shift+R" },
    { "id": "next-scene",  "label": "Next scene",  "description": "Cycle to the next mapped scene" }
  ],

  // ── Auto-rendered settings form ────────────────────────────
  "settings": [
    { "key": "wsUrl",    "label": "OBS WebSocket URL", "type": "text",   "default": "ws://127.0.0.1:4455" },
    { "key": "password", "label": "OBS WebSocket password", "type": "secret" },
    { "key": "retrySec", "label": "Reconnect delay (seconds)", "type": "number", "default": 5 },
    { "key": "autoConnect", "label": "Connect on startup", "type": "boolean", "default": true },
    {
      "key": "transition",
      "label": "Default transition",
      "type": "select",
      "default": "fade",
      "options": [
        { "label": "Cut",  "value": "cut" },
        { "label": "Fade", "value": "fade" }
      ]
    }
  ]
}
```

::: warning plugin.json is plain JSON
The comments above are for illustration only. Your real `plugin.json` must be strict JSON with no comments or trailing commas.
:::

## Field reference

| Field | Type | Required | Rules |
|---|---|:-:|---|
| `id` | `string` | ✓ | Trimmed and lowercased, then must match `^[a-z0-9][a-z0-9_-]{1,47}$` (2–48 chars). Permanent: it scopes storage, secrets, the session partition, and overlay URLs. |
| `name` | `string` | ✓ | Display name. Must be non-empty after trimming. |
| `version` | `string` | ✓ | Non-empty. Feed updates trigger when this **differs** from the installed version. See [Publishing](./publishing#how-updates-are-detected). |
| `description` | `string` | | One-line summary shown on marketplace cards. |
| `author` | `string` | | Shown on the detail page. |
| `homepage` | `string` | | Link to the source repository or docs. |
| `icon` | `AppIcon` | | See [Icons](#icons). Defaults to `{ "type": "heroicon", "name": "PuzzlePieceIcon" }`. |
| `bannerUrl` | `string` | | **`https://` only.** 16:9 cover image, 640×360 recommended. Any other value is dropped. |
| `screenshots` | `string[]` | | **`https://` only.** Up to **6**. Extra or non-HTTPS entries are dropped. |
| `changelog` | `string` | | Plain-text release notes. Use `\n` for line breaks. |
| `tags` | `string[]` | | Up to **6** short category tags. Empty strings are dropped. |
| `entry` | `string` | † | Safe relative path to the worker script. |
| `ui` | `string` | † | Safe relative path to the live panel HTML. |
| `setupUi` | `string` | | Safe relative path to the settings page HTML. |
| `permissions` | `string[]` | | See [Permissions](./permissions-and-security). **One invalid permission rejects the whole manifest.** Duplicates are removed. |
| `settings` | `SettingField[]` | | Auto-rendered settings form. Invalid fields are silently skipped. |
| `hotkeys` | `HotkeyDeclaration[]` | | Global hotkey actions the streamer can bind. See [Hotkeys](#hotkeys). Max **16**. |

† At least one of `entry` or `ui` is required.

**Safe relative path** means: not absolute, no drive letter, no `..` segment, and no control characters, quotes, `<`, `>`, or backticks.

## Icons

`icon` accepts one of three shapes:

```json
{ "type": "heroicon", "name": "LightBulbIcon" }
```
```json
{ "type": "image", "dataUrl": "data:image/png;base64,iVBORw0KGgo..." }
```
```json
{ "type": "favicon", "url": "https://example.com" }
```

- **`heroicon`**: any [Heroicons](https://heroicons.com) component name, such as `VideoCameraIcon`, `SparklesIcon`, or `TrophyIcon`.
- **`image`**: a base64 `data:image/(png|jpeg|jpg|webp|gif)` URL. Keep it small (64×64 is plenty).
- **`favicon`**: the favicon of an `http(s)` URL.

## Settings fields

Each entry in `settings` renders as a form control in two places: the plugin's detail page in **Plugins** and the in-pane **Plugin Settings**. Your code reads the values with [`settings.getAll()`](./storage-and-settings#settings).

| Property | Type | Notes |
|---|---|---|
| `key` | `string` | **Required.** The key your code reads. |
| `label` | `string` | **Required.** Form label. |
| `type` | `'text' \| 'secret' \| 'number' \| 'boolean' \| 'select'` | **Required.** Any other value skips the field. |
| `description` | `string` | Help text under the control. |
| `placeholder` | `string` | Input placeholder. |
| `default` | `string \| number \| boolean` | Returned by `settings.get()` until the user saves a value. |
| `required` | `boolean` | The settings form refuses to save until the field has a value. |
| `options` | `{ label, value }[]` | For `select`. Both `label` and `value` must be strings. |

### The five field types

```json
[
  { "key": "baseUrl",  "label": "Bridge URL",        "type": "text",    "placeholder": "http://192.168.1.20" },
  { "key": "apiKey",   "label": "API key",           "type": "secret",  "required": true },
  { "key": "cooldown", "label": "Cooldown (s)",      "type": "number",  "default": 30 },
  { "key": "enabled",  "label": "React to cheers",   "type": "boolean", "default": true },
  { "key": "mode",     "label": "Mode",              "type": "select",  "default": "pulse",
    "options": [{ "label": "Pulse", "value": "pulse" }, { "label": "Solid", "value": "solid" }] }
]
```

::: danger secret fields are not settings
`secret` values are encrypted at rest with Electron `safeStorage` (OS-backed encryption) and are **never** returned by `settings.getAll()` / `settings.get()`. Use them in one of two ways:

- **Inject without reading:** put `{{secret:apiKey}}` in an `http.fetch` header. No permission needed, and the raw value never enters your JavaScript.
- **Read the raw value:** `secrets.get('apiKey')`, which requires the `secrets` permission.

See [Storage, Settings & Secrets](./storage-and-settings#secrets).
:::

## Hotkeys

`hotkeys` declares named global-shortcut actions. Stagehand registers the OS shortcuts, lists them in **Plugin Settings** so the streamer can rebind or clear each one, and calls your [`hotkeys.onTrigger()`](./hotkeys-and-ui#_2-listen-for-triggers) handler when one fires. They only become active if the plugin also has the `hotkeys` permission.

```json
"permissions": ["hotkeys"],
"hotkeys": [
  { "id": "life-lost", "label": "Lose a life", "description": "Subtract one life", "defaultAccelerator": "F8" },
  { "id": "reset",     "label": "Reset run",   "defaultAccelerator": "CommandOrControl+Shift+0" },
  { "id": "kill",      "label": "Log a kill" }
]
```

| Property | Type | Notes |
|---|---|---|
| `id` | `string` | **Required.** Must match `^[a-z0-9][a-z0-9_-]{0,47}$` (case-insensitive). The ID you pass to `hotkeys.onTrigger()`. |
| `label` | `string` | **Required.** Shown in Plugin Settings. |
| `description` | `string` | Help text in Plugin Settings. |
| `defaultAccelerator` | `string` | Electron accelerator such as `CommandOrControl+Shift+R` or `F9`. Must include a modifier or be `F1`–`F24`. Leave it out to ship unbound. |

Like `settings`, invalid entries (a bad `id`, an empty `label`, or a duplicate `id` ignoring case) are **skipped** without rejecting the manifest, and entries past the 16th are dropped. `defaultAccelerator` is checked when the plugin starts, not at install. An invalid or already-taken shortcut shows up as a `conflict` on the binding instead of an install error. See [Accelerator rules](./hotkeys-and-ui#accelerator-rules).

## Minimal manifests

Worker only (headless automation):

```json
{ "id": "auto-marker", "name": "Auto Marker", "version": "1.0.0",
  "entry": "plugin.js", "permissions": ["twitch:events:read", "twitch:stream:write"] }
```

Panel only (no background logic):

```json
{ "id": "stream-notes", "name": "Stream Notes", "version": "1.0.0",
  "ui": "panel.html", "permissions": [] }
```

## Validation errors you might see

| Error | Fix |
|---|---|
| `plugin.json "id" must be 2–48 lowercase letters, numbers, hyphens, or underscores.` | Rename the id. Uppercase is lowercased automatically, but spaces and dots are rejected. |
| `plugin.json must declare at least an "entry" script or a "ui" HTML file.` | Add `entry` and/or `ui`. |
| `plugin.json "ui" must be a safe relative path.` | Remove leading `/`, `..`, or drive letters. |
| `Unsupported or invalid permission in plugin.json: "…"` | Check spelling. `network:` patterns must be valid `http(s)://` or `ws(s)://` URLs. |
| `Archive does not contain a plugin.json file.` | Put `plugin.json` at the zip root or exactly one folder deep. |
