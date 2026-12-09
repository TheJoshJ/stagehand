# Global Hotkeys & Host UI

Two sets of APIs make a plugin usable when its panel is closed or the streamer is in the middle of a game:

- **Global hotkeys** (`stagehandPlugin.hotkeys`) fire even when Stagehand isn't focused, so you can count a death, save a replay, or flash the lights without leaving the game.
- **Host UI hooks** (`stagehandPlugin.ui`) put your plugin into Stagehand's own interface: native toasts, a badge on your rail icon, and entries in the `Ctrl+K` Command Palette.

## Global hotkeys

<span class="sh-badge perm">hotkeys</span>

Plugins never register OS shortcuts directly. You **declare** named hotkey actions in `plugin.json`, Stagehand registers the shortcuts, and the streamer can rebind or clear any of them in **Plugin Settings**. That keeps plugins from silently taking each other's keys or overriding system shortcuts.

### 1. Declare hotkeys in `plugin.json`

```json [plugin.json]
{
  "id": "boss-tracker",
  "name": "Boss Tracker",
  "version": "1.3.0",
  "entry": "plugin.js",
  "permissions": ["hotkeys"],
  "hotkeys": [
    {
      "id": "life-lost",
      "label": "Lose a life",
      "description": "Subtract one life and flash the overlay",
      "defaultAccelerator": "CommandOrControl+Shift+L"
    },
    { "id": "reset", "label": "Reset run", "defaultAccelerator": "F9" },
    { "id": "kill", "label": "Log a kill" }
  ]
}
```

| Property | Type | Notes |
|---|---|---|
| `id` | `string` | **Required.** Matches `^[a-z0-9][a-z0-9_-]{0,47}$` (case-insensitive). Unique per plugin, ignoring case. |
| `label` | `string` | **Required.** Shown in Plugin Settings. |
| `description` | `string` | Help text in Plugin Settings. |
| `defaultAccelerator` | `string` | Suggested shortcut. Leave it out to ship the hotkey unbound so the streamer picks one. |

Max **16** hotkeys per plugin. Entries with an invalid `id`, an empty `label`, or a duplicate `id` are skipped without an error, and anything past the 16th is dropped. See the [manifest reference](./manifest#hotkeys).

::: tip Prefer no default
Leaving `defaultAccelerator` out is often the friendliest choice. Every key combination is already used by some game, and a hotkey with no default can't conflict with anything until the streamer binds it.
:::

### 2. Listen for triggers

```ts
hotkeys.onTrigger(hotkeyId: string, cb: () => void): () => void
```

```js [plugin.js]
const api = window.stagehandPlugin
let lives = 3

api.hotkeys.onTrigger('life-lost', async () => {
  lives = Math.max(0, lives - 1)
  await api.overlay.setState({ lives })
  await api.ui.setBadge(String(lives))
})

api.hotkeys.onTrigger('reset', async () => {
  lives = 3
  await api.overlay.setState({ lives })
  await api.ui.setBadge(null)
})
```

The `hotkeyId` must be an `id` declared in `plugin.json`. Triggers reach **every** open surface of your plugin (the worker, panels, and setup windows), just like Twitch events. Run side effects such as HTTP calls, chat messages, and storage writes in the worker only, and use panels to update their own display.

### 3. Show the current bindings

```ts
hotkeys.list(): Promise<StagehandHotkeyBinding[]>
hotkeys.onChange(cb: (bindings: StagehandHotkeyBinding[]) => void): () => void

interface StagehandHotkeyBinding {
  id: string
  label: string
  description?: string
  defaultAccelerator?: string
  accelerator: string | null   // effective shortcut: the streamer's binding, else the default
  active: boolean              // true only when the OS shortcut is actually registered
  conflict?: string            // why it isn't active
}
```

Use these to show the real shortcut in your panel, such as `Ctrl+Shift+L — Lose a life`, and to warn when a binding isn't working:

```js [panel.html]
const render = (bindings) => {
  list.replaceChildren(...bindings.map((b) => {
    const li = document.createElement('li')
    li.textContent = `${b.label}: ${b.accelerator ?? 'unbound'}${b.conflict ? ` ⚠ ${b.conflict}` : ''}`
    return li
  }))
}
render(await api.hotkeys.list())
api.hotkeys.onChange(render)
```

`onChange` fires with the full binding list whenever your plugin's bindings are re-synced, for example after the streamer rebinds a key in Plugin Settings.

### Accelerator rules

Accelerators use [Electron's accelerator syntax](https://www.electronjs.org/docs/latest/api/accelerator): modifiers and one key joined with `+`.

| Rule | Example |
|---|---|
| Must include **a modifier** or be a **function key `F1`–`F24`** | ✅ `Ctrl+Shift+D` · ✅ `F9` · ❌ `D` · ❌ `Space` |
| Must **end** with a non-modifier key | ❌ `Ctrl+Shift` |
| Each modifier can appear only once (aliases count as the same modifier) | ❌ `Ctrl+Control+K` |
| 1–64 characters, no spaces or control characters | ❌ `Ctrl + K` |

Modifiers are case-insensitive: `CommandOrControl` / `CmdOrCtrl`, `Control` / `Ctrl`, `Command` / `Cmd`, `Alt` / `Option`, `AltGr`, `Shift`, `Super` / `Meta`.

Use `CommandOrControl` for shortcuts that should be `Ctrl` on Windows and `⌘` on macOS.

### Conflicts

A binding with a problem is reported through `active: false` and a `conflict` message. It never throws:

| `conflict` | Cause |
|---|---|
| `Global shortcuts must include a modifier (e.g. CommandOrControl, Ctrl, Alt, Shift, Super) or use a function key (F1–F24).` | A bare key such as `K` |
| `Shortcut must end with a non-modifier key.` | Something like `Ctrl+Shift` |
| `Unknown modifier "<mod>" in shortcut.` / `Duplicate modifier "<mod>" in shortcut.` | A typo or a repeated modifier |
| `Already bound to "<hotkeyId>" in this plugin.` | Two of your own hotkeys share a combination |
| `Conflicts with plugin "<pluginId>" (<hotkeyId>).` | Another plugin already holds the combination |
| `Shortcut is already in use by another application or system hotkey.` | The OS refused to register it |

Shortcuts are first come, first served. Stagehand compares combinations regardless of case and modifier order, so `Shift+Ctrl+K` and `ctrl+shift+k` conflict. When a conflict happens, the streamer can resolve it by rebinding either hotkey in Plugin Settings.

### Rebinding & when hotkeys are active

- **The streamer can rebind or clear any hotkey** in **Plugin Settings**. Their choice overrides `defaultAccelerator`, including clearing it to `null` (unbound), and persists across restarts and plugin updates.
- **Hotkeys are only active** while the plugin is enabled **and** has the `hotkeys` permission. Otherwise `list()` still returns the declarations, but every binding has `active: false`.
- **Stagehand releases every shortcut** when the plugin stops, is disabled, or is uninstalled, so your plugin needs no cleanup code.

---

## Host UI hooks

`stagehandPlugin.ui` needs **no permission**. Every method is bounded and rate-limited so a plugin can't flood the streamer's screen.

### `ui.toast(options)`

```ts
ui.toast(options: {
  level?: 'info' | 'success' | 'warn' | 'error'   // default 'info'
  title: string                                   // required · truncated to 120 chars
  description?: string                            // truncated to 240 chars
}): Promise<void>
```

Shows a native Stagehand toast labeled with your plugin's name. An empty `title` rejects with `Toast title is required.`, and an unknown `level` falls back to `info`. Use it for state changes the streamer should notice even when your panel is closed, such as a dropped connection, a reconnect, or a failed action.

```js
api.ws.onEvent(async (e) => {
  if (e.type === 'close') {
    await api.ui.toast({ level: 'warn', title: 'OBS disconnected', description: 'Retrying in 5 s…' })
  }
})
```

**Rate limit: 5 toasts per 10 seconds per plugin** (sliding window). Calls beyond that reject with `Toast rate limit exceeded (max 5 toasts per 10s).`, so wrap non-essential toasts in `.catch(() => {})`. Don't toast on every chat message or event. Toast on transitions.

### `ui.setBadge(badge)`

```ts
ui.setBadge(badge: string | null): Promise<void>
```

Shows a short label on your plugin's left-rail icon and tab, such as an unread count, `LIVE`, or `!`. The value is trimmed and truncated to **12 characters**. Pass `null` or `''` to clear it. A non-string value rejects with `Badge must be a string or null.`

```js
let pending = 0
api.twitch.onEvent(async (e) => {
  if (e.type !== 'redemption') return
  pending += 1
  await api.ui.setBadge(String(pending))
})
```

The badge is runtime state and isn't saved. It clears when the plugin stops.

### `ui.registerPaletteCommand(cmd, handler)`

```ts
ui.registerPaletteCommand(
  cmd: {
    id: string             // 1–64 chars, unique within your plugin
    label: string          // required · truncated to 64 chars
    description?: string   // truncated to 160 chars
    keywords?: string      // extra search terms · truncated to 120 chars
  },
  handler: () => void | Promise<void>
): Promise<() => void>
```

Adds an action to Stagehand's **Command Palette** (`Ctrl+K`). The palette shows your plugin's name next to the label, and choosing the entry runs `handler`. The returned function removes the entry.

```js [plugin.js]
await api.ui.registerPaletteCommand(
  { id: 'save-replay', label: 'Save replay buffer', keywords: 'obs clip instant replay' },
  async () => {
    await obsRequest('SaveReplayBuffer')
    await api.ui.toast({ level: 'success', title: 'Replay saved' })
  }
)
```

You can register up to **16** palette commands per plugin. A 17th rejects with `Plugin "<name>" cannot register more than 16 palette commands.` Registering an `id` you already used replaces that entry. Like chat commands, a palette command runs in the surface that registered it and is removed when that surface closes, so register it from the worker.

::: tip Hotkeys + palette
Declare a hotkey and register a palette command for the same action. Streamers can use the keyboard shortcut mid-game, and `Ctrl+K` gives them a searchable list of everything your plugin can do.
:::

## Limits

<div class="sh-specs">
  <div><span class="v">16</span><span class="k">hotkeys per plugin</span></div>
  <div><span class="v">5 / 10 s</span><span class="k">toasts per plugin</span></div>
  <div><span class="v">120 / 240</span><span class="k">toast title / description chars</span></div>
  <div><span class="v">12</span><span class="k">badge characters</span></div>
  <div><span class="v">16</span><span class="k">palette commands per plugin</span></div>
  <div><span class="v">64</span><span class="k">palette label characters</span></div>
</div>

See also: [`hotkeys`](../reference/sdk#hotkeys) and [`ui`](../reference/sdk#ui) in the SDK reference.
