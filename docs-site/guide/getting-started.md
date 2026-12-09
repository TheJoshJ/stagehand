# Quick Start

Build a working Stagehand plugin in about five minutes: a background worker that listens for Twitch events, and a dockable panel that shows them and sends chat messages.

You need Stagehand installed and signed in to Twitch. You don't need a build step, a bundler, or Node.js.

## 1. Create the folder

```text
hello-stagehand/
├── plugin.json
├── plugin.js
└── panel.html
```

## 2. Write the manifest

`plugin.json` declares what the plugin is, which files run, and which permissions it needs. Stagehand shows these permissions to the streamer before installing.

```json [plugin.json]
{
  "id": "hello-stagehand",
  "name": "Hello Stagehand",
  "version": "0.1.0",
  "description": "Counts Twitch events and says hi in chat.",
  "author": "you",
  "icon": { "type": "heroicon", "name": "SparklesIcon" },
  "entry": "plugin.js",
  "ui": "panel.html",
  "permissions": ["twitch:events:read", "twitch:chat:send"],
  "settings": [
    {
      "key": "greeting",
      "label": "Chat greeting",
      "type": "text",
      "default": "Hello from my first Stagehand plugin!"
    }
  ]
}
```

::: tip IDs are permanent
`id` must be 2–48 characters of lowercase letters, numbers, `-`, or `_`, starting with a letter or number. It names the plugin's storage, secrets, session partition, and overlay URL, so don't change it after release.
:::

## 3. Write the background worker

`plugin.js` runs in a hidden, sandboxed window for as long as the plugin is enabled. Put state, event handling, and network calls here.

```js [plugin.js]
const api = window.stagehandPlugin

let count = 0

// Twitch events (requires twitch:events:read)
api.twitch.onEvent((event) => {
  count += 1
  api.log.info(`[${event.type}] ${event.headline}`)
  // Push to every open panel / setup window of this plugin
  api.ipc.emit('event', { count, headline: event.headline })
})

// Handlers the panel can call with ipc.invoke()
api.ipc.handle('get-count', () => ({ count }))

api.ipc.handle('say-hi', async () => {
  const greeting = await api.settings.get('greeting')
  const result = await api.twitch.sendChat(String(greeting))
  if (!result.ok) throw new Error(result.error ?? 'Chat send failed')
  return { sent: greeting }
})

api.log.info('Hello Stagehand worker started')
```

`plugin.js` is loaded as a classic `<script>`, not an ES module. If you want to split it into several files or use npm packages, bundle it into one file first.

## 4. Write the panel

`panel.html` is the plugin's live control surface, docked in Stagehand's left rail. Inline `<script>` and `<style>` are allowed.

```html [panel.html]
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      body { margin: 0; padding: 14px; font: 13px system-ui; background: #0b0b0b; color: #faf9f5; }
      .count { font-size: 40px; font-weight: 700; }
      .muted { color: #a8a69d; }
      button { margin-top: 12px; padding: 8px 12px; border: 0; border-radius: 5px;
               background: #c83232; color: #fff; font-weight: 600; cursor: pointer; }
      button:hover { background: #dc3b3b; }
    </style>
  </head>
  <body>
    <div class="muted">Events this session</div>
    <div class="count" id="count">0</div>
    <div class="muted" id="last">Waiting for events…</div>
    <button id="hi">Say hi in chat</button>

    <script>
      const api = window.stagehandPlugin
      const $ = (id) => document.getElementById(id)

      // Initial state from the worker (waits for the worker to finish loading)
      api.ipc.invoke('get-count').then((res) => {
        if (res.ok) $('count').textContent = res.data.count
      })

      // Live pushes from the worker
      api.ipc.on('event', (data) => {
        $('count').textContent = data.count
        $('last').textContent = data.headline
      })

      $('hi').addEventListener('click', async () => {
        const res = await api.ipc.invoke('say-hi')
        $('last').textContent = res.ok ? `Sent: ${res.data.sent}` : `Error: ${res.error}`
      })
    </script>
  </body>
</html>
```

## 5. Load it into Stagehand

1. Open **Plugins → + Add → Load local folder…**
2. Pick the `hello-stagehand` folder (the one containing `plugin.json`).
3. Review the permission prompt and confirm.

The plugin starts right away. Its panel shows up in the left rail, and its settings (the **Chat greeting** field) appear in the plugin's detail view and in the in-pane Plugin Settings.

## 6. Logs and hot reload

**Logs.** Everything you pass to `stagehandPlugin.log.info/warn/error` appears in the plugin's log view in the Plugins page and in-pane Plugin Settings. The worker's `console.*` output is captured too, and `setup.html` console output is captured with a `[setup]` prefix. Stagehand keeps the 80 most recent entries per plugin and truncates each message to 600 characters.

**Hot reload.** Edit your files, then click **Reload** in the plugin's settings. For local folders, Reload:

- re-reads and re-validates `plugin.json`
- clears the plugin's HTTP cache and restarts `plugin.js`
- reloads the panel and any open setup window
- closes the plugin's WebSockets and clears its overlay state

::: warning Adding permissions needs a re-install
If you add a permission to a local `plugin.json`, Reload refuses with *"Local plugin.json added new permissions … Re-install via Load Local Folder to approve them."* Run **Load local folder…** again and approve the new permissions.
:::

## Next steps

- [Plugin Architecture](./architecture): how the worker, panel, and setup window communicate
- [Manifest reference](./manifest): every `plugin.json` field
- [Permissions & Security](./permissions-and-security): what each permission unlocks
- [Runtime SDK](../reference/sdk): the full `window.stagehandPlugin` API
