# Official Examples

Three architectural patterns taken from real Stagehand plugins. Each one shows the manifest, the worker's core loop, and how the UI surfaces split the work. Full source for the official plugins is in [TheJoshJ/stagehand-plugins](https://github.com/TheJoshJ/stagehand-plugins), along with a copy-paste starter template in `templates/starter-plugin/`.

| Pattern | Surfaces | Key APIs |
|---|---|---|
| [Smart Light Controller](#smart-light-controller) | worker · panel | `http.fetch` + `{{secret:…}}`, `twitch.onEvent`, `twitch.getRewards`, `storage` |
| [OBS Live Deck](#obs-live-deck) | worker · panel · setup | `ws`, Channel Point redemptions, `ipc`, `openSetup` |
| [Boss / Kill Tracker](#boss-kill-tracker) | worker · panel · setup · overlay | `overlay.setState`, SSE, `storage`, query-param variants |

---

## Smart Light Controller

*Based on the official **Govee Lights** plugin.* Channel Point redemptions change light colors through a cloud REST API. The API key is injected into headers by the main process and never reaches plugin JavaScript.

```json [plugin.json]
{
  "id": "govee-lights",
  "name": "Govee Lights",
  "version": "1.1.0",
  "icon": { "type": "heroicon", "name": "LightBulbIcon" },
  "entry": "plugin.js",
  "ui": "panel.html",
  "permissions": [
    "twitch:events:read",
    "network:https://openapi.api.govee.com/*"
  ],
  "settings": [
    { "key": "apiKey", "label": "Govee API Key", "type": "secret", "required": true,
      "placeholder": "From Govee Home App -> Settings -> Apply for API Key" }
  ]
}
```

::: tip Least privilege
The official plugin also requests `secrets`. Because header injection with `{{secret:apiKey}}` needs no `secrets` permission, a pure REST integration like this one can leave it out.
:::

```js [plugin.js]
const api = window.stagehandPlugin
const GOVEE = 'https://openapi.api.govee.com/router/api/v1'

let rules = []          // [{ rewardTitle, color, revertSeconds, devices: [{ device, sku }] }]
let revertTimer = null

async function govee(path, body) {
  const res = await api.http.fetch(`${GOVEE}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'Govee-API-Key': '{{secret:apiKey}}' },
    body: body ? JSON.stringify(body) : undefined,
    timeoutMs: 8000
  })
  if (!res.ok) throw new Error(`Govee ${res.status}: ${res.bodyText.slice(0, 160)}`)
  return JSON.parse(res.bodyText)
}

async function setColor(hex, devices) {
  const rgb = parseInt(hex.slice(1), 16)
  await Promise.all(devices.map(({ device, sku }) =>
    govee('/device/control', {
      requestId: crypto.randomUUID(),
      payload: { sku, device, capability: { type: 'devices.capabilities.color_setting', instance: 'colorRgb', value: rgb } }
    })
  ))
}

api.twitch.onEvent(async (event) => {
  if (event.type !== 'redemption') return
  const rule = rules.find((r) => r.rewardTitle === event.meta?.rewardTitle)
  if (!rule) return
  try {
    await setColor(rule.color, rule.devices)
    api.ipc.emit('triggered', { by: event.userDisplayName, color: rule.color })
    clearTimeout(revertTimer)
    if (rule.revertSeconds > 0) {
      revertTimer = setTimeout(() => setColor('#ffffff', rule.devices), rule.revertSeconds * 1000)
    }
  } catch (err) {
    api.log.error(String(err))
  }
})

api.ipc.handle('get-rewards', () => api.twitch.getRewards())
api.ipc.handle('list-devices', async () => (await govee('/user/devices')).data)
api.ipc.handle('save-rules', async (next) => {
  rules = Array.isArray(next) ? next : []
  await api.storage.set('rules', rules)
  return rules
})
api.ipc.handle('test', ({ color, devices }) => setColor(color, devices))

;(async () => {
  rules = (await api.storage.get('rules')) ?? []
  if (!(await api.secrets.has('apiKey'))) api.log.warn('Add your Govee API key in plugin settings.')
})()
```

**How the surfaces split the work**

- **Worker:** owns the rules, reacts to redemptions, and runs the timed auto-revert.
- **Panel:** quick color swatches, a reward picker built from `ipc.invoke('get-rewards')`, and a per-rule **Test** button.
- **No setup window:** the configuration is small enough to fit in panel tabs.

---

## OBS Live Deck

*Pattern from the official **OBS Studio** controls plugin.* A persistent OBS WebSocket v5 connection lives in the worker. The panel is a grid of scene buttons, Channel Point rewards trigger scene switches, and the mapping UI lives in a dedicated setup window.

```json [plugin.json]
{
  "id": "obs-live-deck",
  "name": "OBS Live Deck",
  "version": "1.0.0",
  "icon": { "type": "heroicon", "name": "VideoCameraIcon" },
  "entry": "plugin.js",
  "ui": "panel.html",
  "setupUi": "setup.html",
  "permissions": ["network:ws://127.0.0.1:4455/*", "twitch:events:read", "secrets"],
  "settings": [
    { "key": "wsUrl", "label": "OBS WebSocket URL", "type": "text", "default": "ws://127.0.0.1:4455" },
    { "key": "password", "label": "OBS WebSocket password", "type": "secret" }
  ]
}
```

`secrets` is required here because OBS authentication hashes the raw password. See the full [OBS WebSocket v5 client](../guide/websockets-and-http#pattern-obs-websocket-v5-client). On top of that client, the worker adds Channel Point triggers and RPC for the UIs:

```js [plugin.js]
// …OBS client from the WebSockets guide: connect(), request(), identified…

let mappings = [] // [{ rewardId, sceneName, returnAfterSec }]

api.twitch.onEvent(async (event) => {
  if (event.type !== 'redemption') return
  const rewards = await api.twitch.getRewards()
  const reward = rewards.find((r) => r.title === event.meta?.rewardTitle)
  const map = reward && mappings.find((m) => m.rewardId === reward.id)
  if (!map) return

  const { currentProgramSceneName: previous } = await request('GetCurrentProgramScene')
  await request('SetCurrentProgramScene', { sceneName: map.sceneName })
  if (map.returnAfterSec > 0) {
    setTimeout(() => request('SetCurrentProgramScene', { sceneName: previous }), map.returnAfterSec * 1000)
  }
})

api.ipc.handle('get-state', async () => ({
  connected: identified,
  scenes: identified ? (await request('GetSceneList')).scenes.map((s) => s.sceneName) : [],
  mappings
}))
api.ipc.handle('switch-scene', ({ name }) => request('SetCurrentProgramScene', { sceneName: name }))
api.ipc.handle('save-mappings', async (next) => {
  mappings = next
  await api.storage.set('mappings', mappings)
  api.ipc.emit('mappings', mappings)
})

;(async () => {
  mappings = (await api.storage.get('mappings')) ?? []
  if (!(await api.secrets.has('password'))) api.log.info('No OBS password set: assuming auth is disabled')
})()
```

**How the surfaces split the work**

- **Worker:** the OBS socket (it must outlive the UIs), reconnection, and reward → scene triggers.
- **Panel:** a connection dot, scene buttons, and a small **Configure** button that calls `stagehandPlugin.openSetup()`.
- **Setup window:** a two-column table of Twitch rewards (`twitch.getRewards()`) mapped to OBS scenes (`invoke('get-state')`), plus a return-after timer per row and a **Test** button.

---

## Boss / Kill Tracker

A death counter and boss log that streamers control from the panel and show on stream through OBS Browser Sources.

```json [plugin.json]
{
  "id": "boss-tracker",
  "name": "Boss Tracker",
  "version": "1.0.0",
  "icon": { "type": "heroicon", "name": "TrophyIcon" },
  "entry": "plugin.js",
  "ui": "panel.html",
  "setupUi": "setup.html",
  "permissions": ["overlay", "twitch:chat:send"],
  "settings": [
    { "key": "announceKills", "label": "Announce kills in chat", "type": "boolean", "default": true }
  ]
}
```

```text
boss-tracker/
├── plugin.json
├── plugin.js
├── panel.html          +1 death · boss killed · next boss
├── setup.html          boss list editor · overlay URLs · style options
├── overlay/
│   ├── index.html      live counter card   → /p/boss-tracker/?theme=minimal
│   └── log.html        kill history        → /p/boss-tracker/log
└── assets/skull.png
```

```js [plugin.js]
const api = window.stagehandPlugin
let state = { bosses: [], current: 0, deaths: 0, log: [] }

async function commit(patch) {
  state = { ...state, ...patch }
  await api.storage.set('state', state)
  await api.overlay.setState(state)     // → OBS via SSE
  api.ipc.emit('state', state)          // → panel + setup
  return state
}

api.ipc.handle('get-state', () => state)
api.ipc.handle('death', () => commit({ deaths: state.deaths + 1 }))
api.ipc.handle('undo-death', () => commit({ deaths: Math.max(0, state.deaths - 1) }))
api.ipc.handle('kill', async () => {
  const boss = state.bosses[state.current]
  if (!boss) throw new Error('No boss selected')
  const entry = { boss, deaths: state.deaths, at: Date.now() }
  const next = await commit({ log: [entry, ...state.log].slice(0, 100), current: state.current + 1, deaths: 0 })
  if ((await api.settings.get('announceKills')) === true) {
    await api.twitch.sendChat(`${boss} down after ${entry.deaths} deaths!`)
  }
  return next
})
api.ipc.handle('set-bosses', (bosses) => commit({ bosses: bosses.map(String), current: 0, deaths: 0 }))
api.ipc.handle('overlay-urls', async () => {
  const base = await api.overlay.getBaseUrl()
  return { card: `${base}/`, minimal: `${base}/?theme=minimal`, log: `${base}/log` }
})

;(async () => {
  state = { ...state, ...((await api.storage.get('state')) ?? {}) }
  await api.overlay.setState(state)     // overlay state is cleared on restart, so republish it
})()
```

```html [overlay/log.html]
<!doctype html>
<meta charset="utf-8" />
<style>
  body { margin: 0; background: transparent; font: 600 18px system-ui; color: #faf9f5; }
  li { list-style: none; padding: 6px 10px; margin: 4px 0; background: rgba(11,11,11,.8); border-left: 3px solid #dc3b3b; }
</style>
<ul id="log"></ul>
<script>
  const ul = document.getElementById('log')
  new EventSource('events').addEventListener('state', (e) => {
    const { log } = JSON.parse(e.data)
    ul.replaceChildren(...log.slice(0, 8).map((k) => {
      const li = document.createElement('li')
      li.textContent = `${k.boss} — ${k.deaths} deaths`
      return li
    }))
  })
</script>
```

**How the surfaces split the work**

- **Worker:** the single source of truth. Every change goes through `commit()`, which saves to storage, publishes overlay state, and pushes to the UIs.
- **Panel:** three big buttons (**+1 death**, **Undo**, **Boss killed**). Nothing else.
- **Setup window:** the boss list editor, overlay URLs with copy buttons (from `invoke('overlay-urls')`), and theme options encoded as query params.
- **Overlays:** static HTML that subscribes to `events`. `?theme=` variants come from the same file.

---

## Starter template

The fastest way to start is the starter template in the official repo:

```sh
git clone https://github.com/TheJoshJ/stagehand-plugins
cp -r stagehand-plugins/templates/starter-plugin my-plugin
```

Then follow the [Quick Start](../guide/getting-started) to load it.
