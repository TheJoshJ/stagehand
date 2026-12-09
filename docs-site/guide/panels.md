# Live Panels & Setup Windows

Plugins have two kinds of UI. The **live panel** (`ui`) is docked in a Stagehand pane for one-click control mid-stream. The **Setup UI** (`setupUi`) is for anything that needs room: it opens inside the pane on its own tab, and users can pop it out into a separate 960×680 window.

```json
{
  "entry": "plugin.js",
  "ui": "panel.html",
  "setupUi": "setup.html"
}
```

Both are plain HTML files served from `stagehand-plugin://<id>/`. You don't need a framework or a build step, though you can use one if it outputs static files.

## What a page can load

<div class="sh-specs">
  <div><span class="v">'self'</span><span class="k">scripts, styles, fonts, images</span></div>
  <div><span class="v">inline</span><span class="k">&lt;script&gt; and &lt;style&gt; allowed</span></div>
  <div><span class="v">data: blob:</span><span class="k">extra image sources</span></div>
  <div><span class="v">none</span><span class="k">fetch / XHR / WebSocket / iframes</span></div>
</div>

- **Bundle every asset.** Each plugin page runs in an isolated session partition (`persist:stagehand-plugin-<id>`) whose network filter cancels every request except `stagehand-plugin://<your-id>/…`, `data:`, and `blob:`. CDN scripts, Google Fonts, and remote images won't load.
- **Use the SDK for network access.** `fetch()` and `new WebSocket()` are blocked by `connect-src 'none'`. Use [`stagehandPlugin.http.fetch` and `stagehandPlugin.ws`](./websockets-and-http).
- **Popups are denied.** `window.open` is blocked. To open a link in the user's browser, call `stagehandPlugin.openExternal(url)` (`http:` and `https:` only).
- **Paths must be safe.** `ui`, `setupUi`, and `entry` must be relative paths with no `..`, absolute paths, drive letters, quotes, angle brackets, or control characters. Stagehand resolves files with `realpath`, so a symlink that points outside the plugin folder returns `403`.

Served MIME types: `.html .htm .js .mjs .css .json .svg .png .jpg .jpeg .webp .gif .woff2 .woff .ico`. Any other file type is served as `application/octet-stream`.

## Stagehand owns the pane chrome

Every plugin pane has a header drawn by Stagehand, not by your plugin. It always has exactly two plugin controls:

- **Reload** hot-reloads your worker and panel together.
- **Settings** swaps the pane body for Stagehand's settings surface. Your `panel.html` stays alive (hidden, not reloaded) while it is open. The surface has these tabs:
  - **Setup** shows your `setupUi` page directly inside the pane. It is the default tab when the plugin is enabled and declares `setupUi`. A pop-out button on the right of the surface header (the ↗ icon) opens the same page in its own window for users who want more room.
  - **Settings** shows your manifest [settings, secrets](./storage-and-settings) and [hotkeys](./hotkeys-and-ui). If the plugin has a `setupUi` but declares no settings or hotkeys, this tab is left out instead of showing an empty page.
  - **Logs** shows the plugin's recent log lines.

  Back or <kbd>Esc</kbd> returns to the live panel. (<kbd>Esc</kbd> only works while focus is in Stagehand's surface. While the user is typing in your Setup page, Back or the header's Settings toggle closes it.)

Because the host already provides these controls, **don't duplicate them in `panel.html`**:

- No reload button, and no row of icons for "settings", "setup" or "configure" across the top of the panel.
- Start with live controls: status, scene buttons, counters, toggles.
- Only call `stagehandPlugin.openSetup()` from a contextual prompt, for example a "Not connected — Set up" message shown while the plugin is unconfigured or disconnected.

## Panel pattern

The panel should render quickly, show current state, and offer a handful of large controls.

```html [panel.html]
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <link rel="stylesheet" href="panel.css" />
  </head>
  <body>
    <!-- No reload/setup icon bar: the pane header already has Reload + Settings. -->
    <div id="disconnected" class="notice" hidden>
      OBS is not connected. <button id="setup">Set up</button>
    </div>
    <div id="scenes" class="grid"></div>

    <script>
      const api = window.stagehandPlugin
      const scenesEl = document.getElementById('scenes')

      function render(state) {
        document.getElementById('disconnected').hidden = state.connected
        scenesEl.replaceChildren(
          ...state.scenes.map((name) => {
            const b = document.createElement('button')
            b.textContent = name
            b.className = name === state.current ? 'active' : ''
            b.onclick = () => api.ipc.invoke('switch-scene', { name })
            return b
          })
        )
      }

      api.ipc.invoke('get-state').then((r) => r.ok && render(r.data))
      api.ipc.on('state', render)
      // Contextual only: offer Setup when there is something to fix.
      document.getElementById('setup').onclick = () => api.openSetup()
    </script>
  </body>
</html>
```

::: tip Build DOM with textContent
Event payloads contain viewer-controlled text, such as chat messages, display names, and redemption input. Render them with `textContent` or `createElement`, never `innerHTML`.
:::

## Setup pattern

`setup.html` is the place for multi-step configuration. It has the same API as the panel, so it can call the worker, read rewards, and write storage. Users reach it from the pane's **Settings** button, where it opens on the **Setup** tab inside the pane, or from the pop-out button, which opens it in a separate window. Design it to work at both sizes: a docked pane can be narrow, so let tables scroll or wrap rather than assuming 960px.

```html [setup.html]
<!doctype html>
<html>
  <head><meta charset="utf-8" /><link rel="stylesheet" href="setup.css" /></head>
  <body>
    <h1>Reward mappings</h1>
    <table id="rules"></table>
    <button id="save">Save</button>

    <script>
      const api = window.stagehandPlugin

      async function load() {
        const [rewards, saved] = await Promise.all([
          api.twitch.getRewards(),                 // requires twitch:events:read
          api.storage.get('rules')
        ])
        renderRules(rewards, saved ?? [])
      }

      document.getElementById('save').onclick = async () => {
        const rules = collectRules()
        await api.storage.set('rules', rules)
        await api.ipc.invoke('rules-updated')     // tell the worker to reload them
      }

      load()
    </script>
  </body>
</html>
```

Open it from code, for example on first run when nothing is configured:

```js
// plugin.js (classic script, so wrap top-level awaits in an async function)
;(async () => {
  const configured = await window.stagehandPlugin.storage.get('rules')
  if (!configured) {
    const res = await window.stagehandPlugin.openSetup()
    if (!res.ok) window.stagehandPlugin.log.warn(res.error)
  }
})()
```

`openSetup()` opens the separate Setup window. It resolves to `{ ok: false, error }` if the plugin is disabled or has no `setupUi`. If the window is already open, the call restores and focuses it.

## Panel vs. setup checklist

| Belongs in the **panel** | Belongs in **setup** |
|---|---|
| Scene / source buttons | Reward → action mapping tables |
| Connection status dot | Device discovery & pairing |
| "Fire test alert" | OBS connection wizard |
| Current counter / timer | Overlay preview & copy-URL helpers |
| One-tap toggles | Import / export / reset |

## Styling to match Stagehand

Stagehand's chrome uses a dark obsidian palette. Your panel will look native if it uses the same palette:

```css
:root {
  --bg: #0b0b0b;      --bg-alt: #111110;   --bg-elev: #181816;
  --border: #262624;  --text: #faf9f5;     --muted: #a8a69d;
  --accent: #c83232;  --accent-hover: #dc3b3b;
  --accent-soft: rgba(200, 50, 50, 0.14);
}
body { margin: 0; background: var(--bg); color: var(--text); font: 13px/1.45 system-ui, sans-serif; }
button { border-radius: 5px; border: 1px solid var(--border); background: var(--bg-elev); color: var(--text); }
button.active, button.primary { background: var(--accent); border-color: transparent; }
```

The Setup UI's native background is `#0c0c0b`, both in the pane and in the pop-out window, so match it to avoid a flash before your page paints.
