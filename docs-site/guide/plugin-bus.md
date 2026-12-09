# Cross-Plugin Automation (Bus)

The plugin bus lets plugins work together. A tracker plugin can announce that a life was lost, and a lights plugin and an OBS plugin can react, without knowing each other's internals and without leaving the sandbox.

<span class="sh-badge perm">plugins:bus</span> Every `bus.*` method needs this permission, on **both** sides: the plugin that exposes or emits, and the plugin that invokes or listens.

The bus has two patterns:

| Pattern | API | Use it when |
|---|---|---|
| **Actions** (request → response) | `bus.expose` / `bus.invoke` / `bus.listActions` | One plugin asks a specific plugin to do something and wants a result, such as "OBS Controls, save the replay buffer". |
| **Events** (publish → subscribe) | `bus.emit` / `bus.on` | A plugin announces that something happened and doesn't care who reacts, such as "Boss Tracker: life lost". |

## Actions

### Exposing an action

```ts
bus.expose(
  action: string,
  handler: (
    payload: unknown,
    meta: { fromPluginId: string; fromPluginName: string }
  ) => unknown | Promise<unknown>,
  description?: string
): Promise<() => void>
```

```js [obs-controls/plugin.js]
const api = window.stagehandPlugin

await api.bus.expose(
  'save-replay',
  async (_payload, { fromPluginName }) => {
    await obsRequest('SaveReplayBuffer')
    api.log.info(`Replay saved for ${fromPluginName}`)
    return { savedAt: Date.now() }
  },
  'Save the OBS replay buffer'
)

await api.bus.expose(
  'switch-scene',
  async (payload) => {
    const scene = typeof payload?.scene === 'string' ? payload.scene : null
    if (!scene) throw new Error('payload.scene is required')
    await obsRequest('SetCurrentProgramScene', { sceneName: scene })
    return { scene }
  },
  'Switch the program scene. Payload: { scene: string }'
)
```

- **The return value becomes `data`** in the caller's result, so return something JSON-serializable.
- **A thrown error becomes `{ ok: false, error }`** for the caller.
- **`meta` tells you who called.** Stagehand fills it in, and the caller can't fake it.
- **The returned function removes the action.**
- **Re-exposing the same name replaces the handler** and doesn't count against the limit.

Treat `payload` as untrusted input, the same way you treat chat text. Validate it before acting on it.

### Invoking an action

```ts
bus.invoke<T = unknown>(
  targetPluginId: string,
  action: string,
  payload?: unknown
): Promise<{ ok: boolean; data?: T; error?: string }>
```

```js
const res = await api.bus.invoke('obs-controls', 'save-replay')
if (!res.ok) api.log.warn('Replay failed:', res.error)
```

The call is delivered to the surface of the target plugin that exposed the action, and waits up to **15 s** for a response. The payload follows the same rules as events: JSON-serializable and ≤ **256 KB**.

Failures **resolve** with `ok: false` instead of rejecting. Only a missing `plugins:bus` permission on the caller rejects.

| `error` | Cause |
|---|---|
| `Plugin "<id>" is not available on the plugin bus.` | The target isn't installed, is disabled, or lacks `plugins:bus` |
| `Action "<action>" is not exposed by plugin "<id>".` | No such action is exposed right now |
| `Target plugin "<id>" handler is no longer running.` | The surface that exposed the action has closed |
| `Plugin bus action "<id>:<action>" timed out.` | No response within 15 s |
| `Bus payload must be JSON-serializable.` / `Bus payload exceeds maximum size of 262144 bytes (256 KB).` | Bad payload |
| *the handler's error message* | The handler threw |

### Discovering actions

```ts
bus.listActions(): Promise<Array<{
  pluginId: string
  pluginName: string
  action: string
  description?: string
}>>
```

Returns every action currently exposed by every running plugin, sorted by plugin ID and then action. Use it to build "When X happens, run…" pickers in your setup window. Don't hard-code another plugin's ID without checking that it's installed:

```js
const actions = await api.bus.listActions()
const hasObs = actions.some((a) => a.pluginId === 'obs-controls' && a.action === 'save-replay')
```

## Events

### Emitting

```ts
bus.emit(topic: string, payload?: unknown): Promise<void>
```

```js
await api.bus.emit('boss-tracker:life-lost', { livesLeft: 2, boss: 'Zuk' })
```

The payload must be **JSON-serializable** and at most **256 KB** once serialized. Otherwise `emit` rejects with one of:

```text
Bus event payload must be JSON-serializable.
Bus event payload exceeds maximum size of 262144 bytes (256 KB).
```

Events go to every **other** enabled plugin that has `plugins:bus`. The emitting plugin never receives its own events, so there are no accidental loops. Like Twitch events, each event reaches every open surface of a receiving plugin (worker, panels, and setup windows), so run side effects in the worker.

### Subscribing

```ts
bus.on<T = unknown>(topic: string, cb: (event: {
  fromPluginId: string
  fromPluginName: string
  topic: string
  payload: T
  timestamp: number
}) => void): () => void
```

```js
api.bus.on('boss-tracker:life-lost', (e) => {
  api.log.info(`${e.fromPluginName} says ${e.payload.livesLeft} lives left`)
})
```

`fromPluginId` and `fromPluginName` are set by Stagehand, so you can trust them to filter senders.

## Naming rules

Action names and topics must match `^[a-z0-9][a-z0-9_.:-]{0,63}$` (case-insensitive, 1–64 characters, starting with a letter or digit). Invalid names reject with:

```text
Invalid bus action name "<name>". Must be 1–64 characters matching /^[a-z0-9][a-z0-9_.:-]{0,63}$/i.
```

Actions are already scoped to your plugin because callers pass your plugin ID. Topics are global, so **prefix topics with your plugin ID**, as in `boss-tracker:life-lost` or `obs-controls:scene-changed`. This avoids collisions and tells listeners where the event came from.

## Worked example: tracker → lights + OBS

A boss tracker emits an event, a smart-lights plugin flashes crimson, and an OBS plugin saves a replay. Each plugin is a separate install with its own permissions.

**1. Boss Tracker emits events:**

```json [boss-tracker/plugin.json]
{
  "id": "boss-tracker", "name": "Boss Tracker", "version": "2.0.0",
  "entry": "plugin.js",
  "permissions": ["hotkeys", "plugins:bus", "overlay"],
  "hotkeys": [{ "id": "life-lost", "label": "Lose a life", "defaultAccelerator": "F8" }]
}
```

```js [boss-tracker/plugin.js]
const api = window.stagehandPlugin
let lives = 3

api.hotkeys.onTrigger('life-lost', async () => {
  lives = Math.max(0, lives - 1)
  await api.overlay.setState({ lives })
  await api.bus.emit('boss-tracker:life-lost', { livesLeft: lives })
  if (lives === 0) await api.bus.emit('boss-tracker:run-over', { reason: 'out of lives' })
})
```

**2. Smart Lights listens for events and also exposes its own action:**

```json [smart-lights/plugin.json]
{
  "id": "smart-lights", "name": "Smart Lights", "version": "1.4.0",
  "entry": "plugin.js",
  "permissions": ["plugins:bus", "network:https://openapi.api.govee.com/*"]
}
```

```js [smart-lights/plugin.js]
const api = window.stagehandPlugin

async function flash(color, times = 3) { /* Govee HTTP calls… */ }

api.bus.on('boss-tracker:life-lost', () => flash('#c83232'))
api.bus.on('boss-tracker:run-over', () => flash('#ffffff', 6))

// Let any plugin flash the lights on demand
await api.bus.expose(
  'flash',
  async (payload) => {
    const color = /^#[0-9a-f]{6}$/i.test(payload?.color) ? payload.color : '#c83232'
    await flash(color)
    return { color }
  },
  'Flash the lights. Payload: { color?: "#rrggbb" }'
)
```

**3. OBS Controls listens for events and saves a replay:**

```js [obs-controls/plugin.js]
api.bus.on('boss-tracker:life-lost', async () => {
  await obsRequest('SaveReplayBuffer')
  await api.ui.toast({ level: 'success', title: 'Death clipped', description: 'Replay buffer saved' })
})
```

**4. Any other plugin can call the lights directly:**

```js
// e.g. a chat-commands plugin with plugins:bus
await api.commands.register({ trigger: 'flash', minRole: 'vip', cooldownSec: 30 }, async () => {
  const res = await api.bus.invoke('smart-lights', 'flash', { color: '#9146ff' })
  if (!res.ok) await api.twitch.sendChat(`Lights unavailable: ${res.error}`)
})
```

Because Boss Tracker emits instead of invoking, it doesn't need to know that Smart Lights or OBS Controls exist. The streamer can install, remove, or swap reacting plugins without updating the tracker.

## Lifetime & limits

- **Actions belong to the surface that exposed them.** An action exposed from a panel disappears when the panel closes, so expose actions from the worker.
- **Plugins clean up automatically.** All of a plugin's actions are removed when it stops, is disabled, or is uninstalled.
- **Other plugins may not be running.** Always handle `ok: false`.

<div class="sh-specs">
  <div><span class="v">64</span><span class="k">exposed actions per plugin</span></div>
  <div><span class="v">256 KB</span><span class="k">bus event payload</span></div>
  <div><span class="v">15 s</span><span class="k">bus.invoke timeout</span></div>
  <div><span class="v">1–64</span><span class="k">characters per action / topic</span></div>
</div>

Exposing a 65th action rejects with `Plugin "<name>" cannot expose more than 64 bus actions.`

See also: [`bus` in the SDK reference](../reference/sdk#bus).
