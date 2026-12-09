# Local OBS Overlays

Plugins with the <span class="sh-badge perm">overlay</span> permission get a built-in localhost web server for OBS Browser Sources. Put HTML pages in `overlay/` and static files in `assets/`. When your plugin calls `stagehandPlugin.overlay.setState()`, every connected overlay receives the new state over Server-Sent Events within milliseconds.

```text
boss-tracker/
├── plugin.json          "permissions": ["overlay", ...]
├── plugin.js            calls stagehandPlugin.overlay.setState({...})
├── overlay/
│   ├── index.html       → http://127.0.0.1:47291/p/boss-tracker/
│   └── log.html         → http://127.0.0.1:47291/p/boss-tracker/log
└── assets/
    ├── skull.png        → http://127.0.0.1:47291/p/boss-tracker/assets/skull.png
    └── font.woff2
```

## The server

<div class="sh-specs">
  <div><span class="v">127.0.0.1</span><span class="k">loopback only, never LAN</span></div>
  <div><span class="v">47291</span><span class="k">stable port (falls back to 47292–47299 if taken)</span></div>
  <div><span class="v">GET · HEAD</span><span class="k">all other methods → 405</span></div>
  <div><span class="v">1 MB</span><span class="k">max state payload</span></div>
</div>

The server starts the first time a plugin calls `overlay.getBaseUrl()` or `overlay.setState()`. Port 47291 stays the same across restarts, so Browser Source URLs you paste into OBS keep working. Always get the URL from `getBaseUrl()` rather than hard-coding it, in case the server had to use a fallback port.

A plugin's overlay routes only respond while the plugin is **enabled** and holds the **`overlay`** permission. Otherwise they return `404 Overlay plugin not active`.

## Routes

| Route | Serves |
|---|---|
| `/p/<id>/` | `overlay/index.html` |
| `/p/<id>/<page>` | `overlay/<page>.html` (extensionless: `/log` → `overlay/log.html`) |
| `/p/<id>/<file.ext>` | `overlay/<file.ext>` (CSS, JS, and other files next to your pages) |
| `/p/<id>/state.json` | Latest state from `setState()`, or `null` if none yet. Never cached. |
| `/p/<id>/events` | SSE stream. Sends an `event: state` message on every `setState()`. |
| `/p/<id>/assets/*` | Files from `assets/` (`Cache-Control: public, max-age=3600`) |
| `/p/<id>/media/<assetId>` | Streamer-picked files from the plugin's [media library](#user-uploaded-media), with HTTP `Range` support |

Overlay HTML is served with this CSP:

```text
default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:;
connect-src 'self'; frame-ancestors 'none'; object-src 'none'
```

::: warning Always use the trailing slash
`getBaseUrl()` returns the base URL **without** a trailing slash (`…/p/boss-tracker`). The server serves `index.html` at that address too, but relative URLs like `events` and `assets/x.png` would then resolve to `/p/events` and break. Always give OBS `${baseUrl}/` or `${baseUrl}/<page>`.
:::

`connect-src 'self'` lets the page `fetch('state.json')` and open `EventSource('events')` on the same origin, but it can't reach anything else. Bundle fonts and images under `assets/`.

::: info Overlays have no SDK
Overlay pages run inside **OBS's** browser, not Stagehand, so `window.stagehandPlugin` doesn't exist there. Data flows one way: your worker calls `setState()`, and the overlay reads `state.json` or listens to `events`.
:::

## Publishing state from the worker

```js [plugin.js]
const api = window.stagehandPlugin

let state = { boss: 'Malenia', deaths: 0, killed: false }

async function publish() {
  await api.overlay.setState(state)     // stores state.json + pushes SSE
  api.ipc.emit('state', state)          // keep panels in sync too
}

api.ipc.handle('death', async () => {
  state = { ...state, deaths: state.deaths + 1 }
  await publish()
  return state
})

api.ipc.handle('get-overlay-url', () => api.overlay.getBaseUrl())
// → "http://127.0.0.1:47291/p/boss-tracker"

;(async () => {
  state = (await api.storage.get('state')) ?? state
  await publish()
})()
```

`setState(value)` serializes `value` with `JSON.stringify`. If the result is over 1 MB, the call rejects with `Overlay state payload exceeds 1 MB safety limit.` It resolves to `{ ok: true, url }`, where `url` is your base URL.

::: warning State is in memory
Overlay state is cleared whenever the worker stops: on disable, Reload, or update. Keep the source of truth in [`storage`](./storage-and-settings) and call `setState()` again on startup, as shown above.
:::

## The overlay page

```html [overlay/index.html]
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      @font-face { font-family: 'Display'; src: url('assets/font.woff2') format('woff2'); }
      html, body { margin: 0; background: transparent; overflow: hidden; }
      .card { display: inline-flex; gap: 12px; align-items: center; padding: 10px 16px;
              font: 700 28px 'Display', system-ui; color: #faf9f5;
              background: rgba(11, 11, 11, 0.82); border-left: 4px solid #dc3b3b; border-radius: 4px; }
      .bump { animation: bump 0.35s ease; }
      @keyframes bump { 50% { transform: scale(1.08); } }
    </style>
  </head>
  <body>
    <div class="card" id="card">
      <img src="assets/skull.png" width="32" height="32" alt="" />
      <span id="boss">—</span> · <span id="deaths">0</span>
    </div>

    <script>
      const card = document.getElementById('card')

      function render(s) {
        if (!s) return
        document.getElementById('boss').textContent = s.boss
        document.getElementById('deaths').textContent = s.deaths
        card.classList.remove('bump'); void card.offsetWidth; card.classList.add('bump')
      }

      // Relative URLs resolve under /p/<id>/, the same origin as this page
      const es = new EventSource('events')
      es.addEventListener('state', (e) => render(JSON.parse(e.data)))
      // EventSource reconnects automatically if Stagehand restarts
    </script>
  </body>
</html>
```

How the SSE stream behaves:

- **On connect:** if state exists, the server sends it immediately as an `event: state` message. Otherwise it sends a `: connected` comment.
- **Keepalive:** a `: keepalive` comment every **25 s** keeps OBS from dropping idle connections.
- **Reconnects:** the browser's `EventSource` reconnects on its own, and receives the current state again when it does.

Need a one-off read, such as a static "end screen" source? Use `state.json`:

```js
const state = await fetch('state.json', { cache: 'no-store' }).then((r) => r.json())
```

## Active vs. static sources: query parameters

Because the page is static HTML, you can serve many variants from one file by reading query parameters. Streamers paste a different URL per Browser Source:

```text
http://127.0.0.1:47291/p/boss-tracker/?view=compact
http://127.0.0.1:47291/p/boss-tracker/?view=full&accent=%2300c2ff
http://127.0.0.1:47291/p/boss-tracker/log?static=1
```

```js
const params = new URLSearchParams(location.search)
const view = params.get('view') ?? 'full'
const accent = params.get('accent')
if (accent) document.documentElement.style.setProperty('--accent', accent)

if (params.get('static') === '1') {
  // Static source: render once and don't hold an SSE connection open
  fetch('state.json', { cache: 'no-store' }).then((r) => r.json()).then(render)
} else {
  // Active source: live updates
  new EventSource('events').addEventListener('state', (e) => render(JSON.parse(e.data)))
}
```

**Guidelines**

- **Active sources** (`EventSource('events')`) are for anything that animates or changes during the stream, such as counters, alerts, and timers.
- **Static sources** (`state.json` once) are for scenes that render a snapshot, such as BRB or end screens. They also avoid holding open connections in hidden scenes.
- **Show a copy-URL helper** in `setup.html` built from `overlay.getBaseUrl()`, with a live preview. Plugin pages can't fetch from localhost themselves, so render the preview from your own state rather than embedding the overlay page.

## User-uploaded media

Files in `assets/` ship with your plugin. For images, sounds, and clips the **streamer** chooses, such as a custom alert sound or a follower GIF, use the [`media` API](../reference/sdk#media). The streamer picks files in your panel or setup window, and the overlay server serves them at:

```text
http://127.0.0.1:47291/p/<id>/media/<assetId>
```

- **Seeking and streaming:** media routes honour single-range HTTP `Range` requests (`206 Partial Content`, `Accept-Ranges: bytes`, `416` for a bad range), so `<video>` and `<audio>` can seek and start playing before the whole file loads.
- **CSP:** overlay pages allow `media-src 'self' data: blob:`, so same-origin `<audio>` and `<video>` sources work. Media from other origins is still blocked.
- **Access:** the route returns `403` for a malformed asset ID and `404` unless the plugin is enabled and holds `overlay`.

Each asset has two URLs. Use the right one for the surface:

| Surface | Use | Why |
|---|---|---|
| `panel.html` / `setup.html` | `asset.panelUrl` | Plugin pages can't reach localhost. `panelUrl` loads through the plugin's own protocol. |
| OBS overlay page | `asset.overlayUrl`, or the relative path `media/<assetId>` | OBS can only load `http://127.0.0.1` URLs. `overlayUrl` is `null` without `overlay`. |

Publish the asset **ID** in your state rather than a full URL. The overlay page can then build a relative URL, which keeps working if the server has to use a fallback port:

```js [plugin.js]
api.twitch.onEvent(async (e) => {
  if (e.type !== 'follow') return
  const soundId = await api.storage.get('alertSoundId')   // saved from media.pick() in setup.html
  await api.overlay.setState({ alert: { user: e.userDisplayName, soundId, at: Date.now() } })
})
```

```html [overlay/index.html]
<audio id="sfx" preload="auto"></audio>
<script>
  const sfx = document.getElementById('sfx')
  new EventSource('events').addEventListener('state', (e) => {
    const { alert } = JSON.parse(e.data) ?? {}
    if (!alert?.soundId) return
    sfx.src = `media/${encodeURIComponent(alert.soundId)}`   // → /p/<id>/media/<assetId>
    sfx.play()
  })
</script>
```

## Same-origin security model

- The server binds to **127.0.0.1 only**, so other machines on the network can't reach it.
- Each plugin's files are served only under its own `/p/<id>/` prefix, from `overlay/`, `assets/`, and its own media library. Traversal and symlink escapes return `403`, and media paths must be a valid asset ID.
- Overlay pages are same-origin with **all** plugins' overlays (`127.0.0.1:47291`). Don't put secrets in overlay state, because any local page that knows your plugin ID can read `state.json`.
- `frame-ancestors 'none'` stops other pages from embedding your overlay.
