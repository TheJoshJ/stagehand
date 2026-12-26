# Plugin Architecture

A Stagehand plugin can run code on up to three surfaces, plus optional OBS overlay pages that Stagehand serves over localhost. Every surface gets the same `window.stagehandPlugin` API, and every call is checked against the plugin's granted permissions in the Electron main process.

```text
                    ┌──────────────────────── Stagehand main process ────────────────────────┐
                    │  permission checks · secrets · HTTP/WS broker · storage · overlay server │
                    └───────▲───────────────────────▲───────────────────────▲─────────────────┘
                            │ IPC                   │ IPC                   │ IPC
            ┌───────────────┴──────┐   ┌────────────┴─────────┐   ┌─────────┴────────────┐
            │  plugin.js (worker)  │◀─▶│  panel.html (dock)   │   │  setup.html (window) │
            │  hidden, always on   │   │  live controls       │   │  960×680 config      │
            └──────────────────────┘   └──────────────────────┘   └──────────────────────┘
                            │  overlay.setState()
                            ▼
            http://127.0.0.1:47291/p/<id>/   ──SSE──▶   OBS Browser Source (overlay/*.html)
```

## The three surfaces

| Surface | Manifest field | Lifetime | Use it for |
|---|---|---|---|
| <span class="sh-badge surface">worker</span> `plugin.js` | `entry` | Runs whenever the plugin is enabled, even with no panel open | Event handling, timers, sockets, state, anything that has to keep running |
| <span class="sh-badge surface">panel</span> `panel.html` | `ui` | Docked in the left rail and kept alive in the background | Quick mid-stream controls: buttons, toggles, live status |
| <span class="sh-badge surface">setup</span> `setup.html` | `setupUi` | Shown in the plugin's Settings, or popped out into its own window | Configuration, mappings, wizards, previews |

A manifest must declare at least one of `entry` or `ui`. `setupUi` is optional.

### `plugin.js`: the background worker

- Runs in a hidden `BrowserWindow` with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and `backgroundThrottling: false`, so timers keep firing at full speed.
- Stagehand loads it through a generated host page whose CSP is `default-src 'none'; script-src 'self'; connect-src 'none'`. It's a **classic script**: no `import` statements. Bundle it if you need modules.
- It's the only surface that keeps running when nobody is looking. Put WebSockets, Twitch event handling, and timers here.
- It restarts on enable, Reload, and update. On every restart, Stagehand closes the plugin's open WebSockets and clears its overlay state.

### `panel.html`: the live panel

- Loads from `stagehand-plugin://<id>/<ui>` in a dockable pane. It stays alive when hidden, so it doesn't lose its scroll position or form state.
- CSP: `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'`.
- It receives Twitch events, chat, settings changes, and the worker's `ipc.emit` pushes.

### `setup.html`: the settings page

- Fills the plugin's **Settings** screen, below the built-in form for manifest settings and hotkeys. Users reach it from the pane header, the plugin's page in Plugins, the rail's right-click menu or the command palette. From code, call `stagehandPlugin.openSetup()`.
- Uses the same CSP and session partition as the panel, and receives the same pushes: `ipc.emit` events, Twitch events, and settings changes.
- Users can pop it out into a separate 960×680 window. The plugin must be enabled first.
- Listen to `settings.onChange` in your worker and push fresh state: the user may save a key in the form right above your page.

See [Live Panels & Settings](./panels) for UI patterns.

## The RPC bridge

The surfaces talk to each other through `stagehandPlugin.ipc`. The panel and settings page call into the worker, and the worker pushes events back out.

| Method | Called from | Direction | Behavior |
|---|---|---|---|
| `ipc.handle(channel, fn)` | worker | — | Registers a handler. Returns an unsubscribe function. |
| `ipc.invoke(channel, payload?)` | panel / setup | UI → worker | Resolves to `{ ok, data?, error? }`. Never rejects because the handler threw. |
| `ipc.emit(channel, payload?)` | worker | worker → every open panel & settings page | Fire-and-forget broadcast. |
| `ipc.on(channel, cb)` | panel / setup | — | Subscribes to `emit` pushes. Returns an unsubscribe function. |

```js
// plugin.js
const api = window.stagehandPlugin
let scene = 'Starting Soon'

api.ipc.handle('get-state', () => ({ scene }))
api.ipc.handle('set-scene', async ({ name }) => {
  if (typeof name !== 'string' || !name) throw new Error('Scene name required')
  scene = name
  api.ipc.emit('state', { scene })   // update every open UI
  return { scene }
})
```

```js
// panel.html / setup.html
const api = window.stagehandPlugin
const res = await api.ipc.invoke('set-scene', { name: 'Gameplay' })
if (!res.ok) console.warn(res.error)          // e.g. "Scene name required"

const off = api.ipc.on('state', ({ scene }) => render(scene))
```

Payloads and return values cross a process boundary, so stick to structured-cloneable data: plain objects, arrays, strings, numbers, and booleans. Functions, DOM nodes, and class instances don't survive the trip.

### Worker-ready guarantees

On startup, a panel often calls `ipc.invoke` before the worker has finished loading, or before it has registered its handlers. Stagehand handles this race for you:

1. **Worker load:** `invoke` waits up to **5 s** for the worker page to finish loading.
2. **Handler registration:** once the request reaches the worker, it waits up to **2 s** for a matching `ipc.handle(channel)` before failing with `No handler registered for "<channel>"`.
3. **Overall timeout:** a call that gets no response within **15 s** resolves to `{ ok: false, error: 'Plugin RPC "<channel>" timed out.' }`.
4. **No worker:** if the plugin has no `entry`, or the worker has crashed, the call resolves to `{ ok: false, error: 'Plugin background worker is not running.' }`.

Register handlers at the top level of `plugin.js`, before any `await`, so they're ready almost immediately.

::: tip Responses are origin-checked
The main process only accepts an RPC response from the worker it sent the request to, so another page can't answer your RPC calls.
:::

## Where events arrive

| Stream | worker | panel | setup |
|---|:-:|:-:|:-:|
| `twitch.onEvent` / `twitch.onChat` | ✓ | ✓ | ✓ |
| `settings.onChange` | ✓ | ✓ | ✓ |
| `ipc.on` (from worker `emit`) | — | ✓ | ✓ |
| `ws.onEvent` | Only the surface that called `ws.connect` | | |

Because Twitch events reach every surface, **handle side effects only in the worker**. If both the worker and the panel react to a redemption, the action runs twice. Use the panel's copy of the event for display only.

## Design best practices

**Keep `panel.html` fast and focused.** A streamer clicks it mid-stream with one hand. Show a small number of large, obvious controls and live status. Avoid modals, multi-step flows, and anything that takes more than one click.

**Put configuration in `setup.html`.** Reward-to-action mappings, device discovery, OBS scene pickers, onboarding wizards, and overlay previews all belong on the settings page, which has room for them. While the plugin is unconfigured, link to it from the panel with a "Settings" button that calls `stagehandPlugin.openSetup()`.

**Keep state in the worker.** The worker is the single source of truth. UIs read it with `invoke`, change it through `invoke` handlers, and re-render from `emit` pushes. Persist what needs to survive a restart with [`storage`](./storage-and-settings).

**Keep long-lived connections in the worker.** WebSocket events only go to the surface that opened the socket, and the worker is the only surface guaranteed to stay running.

**Use manifest `settings` for simple values.** API keys, URLs, and toggles render automatically in Stagehand's plugin settings UI. Build custom UI in `setup.html` only for complex configuration.
