# Storage, Settings & Secrets

Stagehand gives each plugin three places to keep data, each suited to a different kind:

| | Who writes it | Where it shows up | Read with | Permission |
|---|---|---|---|---|
| **Settings** | The streamer, through an auto-rendered form | Plugins detail page and in-pane Plugin Settings | `settings.getAll()` / `get()` | none |
| **Secrets** | The streamer, through `secret` fields in the same form | Masked inputs only | `{{secret:key}}` in headers, `secrets.has()`, `secrets.get()` | `secrets` (for `get` only) |
| **Storage** | Your code | Nowhere: it's private to your plugin | `storage.get()` / `set()` | none |

::: tip About `await` in these examples
Snippets use top-level `await` to keep them short. `plugin.js` is a classic script, so wrap that code in an `async` function there. In HTML pages you can use `<script type="module">` instead.
:::

## Settings

Declare fields in `plugin.json` and Stagehand renders the form for you. You don't need any UI code for this. Supported field types are `text`, `secret`, `number`, `boolean`, and `select`. See the [manifest settings reference](./manifest#settings-fields).

```json [plugin.json]
"settings": [
  { "key": "channelName", "label": "Display name", "type": "text", "placeholder": "My Stream" },
  { "key": "threshold",   "label": "Bits threshold", "type": "number", "default": 100 },
  { "key": "announce",    "label": "Announce in chat", "type": "boolean", "default": false },
  { "key": "color", "label": "Announcement color", "type": "select", "default": "primary",
    "options": [
      { "label": "Default", "value": "primary" }, { "label": "Blue", "value": "blue" },
      { "label": "Green", "value": "green" },     { "label": "Orange", "value": "orange" },
      { "label": "Purple", "value": "purple" }
    ] }
]
```

```js
const api = window.stagehandPlugin

let cfg = await api.settings.getAll()
// → { channelName: "…", threshold: 100, announce: false, color: "primary" }

const threshold = Number(await api.settings.get('threshold'))

api.settings.onChange((values) => {
  cfg = values            // full, current values — not a diff
  api.log.info('Settings updated', values)
})
```

How values resolve:

- **Saved values win.** `getAll()` returns, for each non-secret field, the saved value if there is one, otherwise the `default`. Fields with neither are left out.
- **Secret fields are never included.**
- **Unknown keys return `undefined`.** `get(key)` returns `undefined` for a key that isn't declared or has no value.
- **Saves notify every surface.** `onChange` fires in the worker, panels, and setup windows whenever the streamer saves the form.
- **Types depend on what was saved.** Numbers and booleans come back typed when the form saved them that way. Coerce defensively, for example `Number(...)` and `=== true`.

## Secrets

`secret` fields are encrypted at rest with Electron `safeStorage` and stay in the main process. Your plugin can use them in three ways:

```js
// 1. Check whether one is configured. No permission needed.
const ready = await api.secrets.has('apiKey')        // true | false

// 2. Inject it into an HTTP header without ever reading it. No `secrets` permission needed.
await api.http.fetch('https://api.example.com/v1/me', {
  headers: { Authorization: 'Bearer {{secret:apiKey}}' }
})

// 3. Read the raw value. Requires the `secrets` permission.
const password = await api.secrets.get('password')   // string | null
```

Use option 2 whenever you can. Request `secrets` only when you need to compute with the raw value, for example to hash a challenge for OBS WebSocket authentication or to sign a request.

Secrets are deleted when the plugin is uninstalled.

## Storage

Each plugin gets a private, namespaced key–value store, saved as JSON in Stagehand's user-data directory (`plugin-data/<id>.json`). It persists across restarts and updates, and is deleted on uninstall.

```js
const api = window.stagehandPlugin

await api.storage.set('rules', [{ rewardId: 'abc', action: 'red' }])
await api.storage.set('stats', { deaths: 12, bosses: ['Malenia'] })

const rules = (await api.storage.get('rules')) ?? []
const all = await api.storage.getAll()               // { rules: [...], stats: {...} }

await api.storage.delete('stats')
```

### Rules

| Rule | Detail |
|---|---|
| Key | Non-empty string, max **128** characters |
| Reserved keys | `__proto__`, `constructor`, `prototype` are rejected (`Invalid storage key.`) |
| Values | Anything JSON-serializable: objects, arrays, strings, numbers, booleans, `null` |
| Size cap | The whole store, serialized as pretty-printed JSON, must stay under **2 MB**. A `set` that would exceed it rejects with `Plugin storage exceeds 2 MB safety limit.` |
| Shared across surfaces | Worker, panel, and setup window all read and write the same store |
| Write semantics | Each `set` and `delete` reads the file, changes one key, and writes it back |

### Patterns

**Load on boot, save on change.** Keep the working copy in worker memory and write it back after each change:

```js
// plugin.js
let state = { deaths: 0, boss: null }

;(async () => {
  state = { ...state, ...((await api.storage.get('state')) ?? {}) }
  api.ipc.emit('state', state)
})()

async function update(patch) {
  state = { ...state, ...patch }
  await api.storage.set('state', state)
  api.ipc.emit('state', state)
}
```

**Version your schema** so updates can migrate stored data:

```js
const SCHEMA = 2
const saved = await api.storage.get('schema')
if (saved !== SCHEMA) {
  const legacy = await api.storage.get('rewardTitle')
  if (legacy) await api.storage.set('rules', [{ title: legacy, action: 'color' }])
  await api.storage.delete('rewardTitle')
  await api.storage.set('schema', SCHEMA)
}
```

**Cap history.** Logs and event lists grow forever unless you trim them:

```js
recent = [event, ...recent].slice(0, 50)
await api.storage.set('recent', recent)
```

## Choosing the right place

| Data | Put it in |
|---|---|
| API key, token, password | `secret` setting |
| Device IP, WebSocket URL, toggles, a single dropdown | Manifest `settings` |
| Reward mappings, rule lists, per-device config built in `setup.html` | `storage` |
| Counters, history, last-known state | `storage` (also push it to overlays with `overlay.setState`) |
| Anything an overlay displays | `overlay.setState()`, rebuilt from `storage` on startup |
