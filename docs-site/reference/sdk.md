# Runtime SDK

`window.stagehandPlugin` is available in `plugin.js`, `panel.html`, and `setup.html`. It is **not** available in overlay pages, which run inside OBS.

Every method is an IPC call into the main process. Stagehand identifies the calling plugin from the sender, then checks the required permission. Methods that return a `Promise` reject when the check fails.

```js
const api = window.stagehandPlugin
```

| Namespace | Members | Permission |
|---|---|---|
| [core](#core) | `getInfo` `openExternal` `openSetup` | — |
| [http](#http) | `fetch` | `network:http(s)://…` |
| [ws](#ws) | `connect` `send` `close` `onEvent` | `network:ws(s)://…` |
| [twitch](#twitch) | `onEvent` `onChat` `onChatDelete` `onStreamInfoChange` `getRewards` `getStreamInfo` `getChatSettings` `sendChat` `sendAnnouncement` `createMarker` `updateStreamInfo` `updateChatSettings` `runCommercial` `shoutout` `updateRedemptionStatus` `updateReward` `createClip` `createPoll` `createPrediction` `banUser` `unbanUser` `deleteMessage` | per method |
| [commands](#commands) | `register` `unregister` `list` `onChange` | `twitch:chat:read` |
| [hotkeys](#hotkeys) | `list` `onTrigger` `onChange` | `hotkeys` |
| [bus](#bus) | `expose` `invoke` `listActions` `emit` `on` | `plugins:bus` |
| [activity](#activity) | `push` | `activity:write` |
| [ui](#ui) | `toast` `setBadge` `registerPaletteCommand` | — |
| [settings](#settings) | `getAll` `get` `onChange` | — |
| [secrets](#secrets) | `has` `get` | `secrets` for `get` |
| [storage](#storage) | `getAll` `get` `set` `delete` | — |
| [overlay](#overlay) | `getBaseUrl` `setState` | `overlay` |
| [media](#media) | `pick` `list` `delete` | — (`overlay` for `overlayUrl`) |
| [ipc](#ipc) | `handle` `invoke` `emit` `on` | — |
| [log](#log) | `info` `warn` `error` | — |

Subscription methods (`onEvent`, `onChat`, `onChatDelete`, `onStreamInfoChange`, `onChange`, `onTrigger`, `bus.on`, `ipc.on`, `ipc.handle`) return an **unsubscribe function**: `() => void`. Registration methods (`commands.register`, `bus.expose`, `ui.registerPaletteCommand`) resolve to one.

---

## core

### `getInfo()`

```ts
getInfo(): Promise<{ id: string; name: string; version: string; permissions: string[] }>
```

Returns the running plugin's identity and **granted** permissions.

```js
const { id, version, permissions } = await api.getInfo()
const canChat = permissions.includes('twitch:chat:send')
```

### `openExternal(url)`

```ts
openExternal(url: string): Promise<void>
```

Opens an `http:` or `https:` URL in the user's default browser. Other schemes and invalid URLs are ignored.

### `openSetup()`

```ts
openSetup(): Promise<{ ok: boolean; error?: string }>
```

Opens the plugin's [`setupUi`](../guide/panels) window, or focuses it if it's already open. Resolves `{ ok: false }` with one of these errors:

- `Enable this plugin before opening Setup.`
- `This plugin does not provide a dedicated Setup window.`

---

## http

### `http.fetch(url, init?)`

<span class="sh-badge perm">network:https://…</span> <span class="sh-badge perm">network:http://…</span>

```ts
http.fetch(url: string, init?: {
  method?: string                    // default 'GET'
  headers?: Record<string, string>   // supports {{secret:key}} placeholders
  body?: string
  timeoutMs?: number                 // default 15000, clamped 1000–30000
}): Promise<{
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>
  bodyText: string                   // max 5 MB
}>
```

**Rejects** when:

- the URL isn't granted (the attempt is also logged as a warning)
- a `{{secret:…}}` header references an unset secret
- the request times out
- there are more than 5 redirects, or a redirect hop isn't granted
- the body exceeds 5 MB

Non-2xx responses **resolve** with `ok: false`. Guide: [HTTP & secret injection](../guide/websockets-and-http#http-fetch).

---

## ws

<span class="sh-badge perm">network:ws://…</span> <span class="sh-badge perm">network:wss://…</span>

### `ws.connect(url)`

```ts
ws.connect(url: string): Promise<{ socketId: string }>
```

Creates a brokered WebSocket. It resolves right away, so wait for the `open` event before sending. Max **8** open sockets per plugin.

### `ws.send(socketId, data)`

```ts
ws.send(socketId: string, data: string): Promise<void>
```

Rejects if the socket isn't open or isn't owned by this plugin.

### `ws.close(socketId)`

```ts
ws.close(socketId: string): Promise<void>
```

Closes the socket. Unknown or foreign IDs are ignored.

### `ws.onEvent(cb)`

```ts
ws.onEvent(cb: (event: {
  socketId: string
  type: 'open' | 'message' | 'close' | 'error'
  data?: string
  code?: number
  reason?: string
  error?: string
}) => void): () => void
```

Receives events for sockets opened **by this surface** (worker, panel, or setup). Guide: [WebSockets](../guide/websockets-and-http#websockets-ws).

---

## twitch

All Twitch actions run as the signed-in broadcaster. Action methods resolve to a `StagehandActionResult`:

```ts
{ ok: boolean; data?: T; error?: string }
```

### `twitch.onEvent(cb)`

<span class="sh-badge perm">twitch:events:read</span>

```ts
twitch.onEvent(cb: (event: StagehandStreamEvent) => void): () => void
```

```ts
interface StagehandStreamEvent {
  id: string
  type: 'sub' | 'resub' | 'gift_sub' | 'redemption' | 'cheer' | 'follow' | 'raid'
  timestamp: number
  userId: string
  userName: string
  userDisplayName: string
  headline: string                // human-readable summary
  message?: string                // sub message, cheer message, or redemption input
  meta?: {
    tier?: '1000' | '2000' | '3000' | 'Prime'
    months?: number
    streakMonths?: number
    giftCount?: number
    bits?: number
    rewardTitle?: string
    rewardCost?: number
    viewers?: number
    isAnonymous?: boolean
  }
}
```

```js
api.twitch.onEvent((e) => {
  if (e.type === 'redemption' && e.meta?.rewardTitle === 'Lights Red') setColor('#ff0000')
  if (e.type === 'cheer' && (e.meta?.bits ?? 0) >= 500) flash()
  if (e.type === 'raid') api.twitch.sendAnnouncement(`Welcome raiders from ${e.userDisplayName}!`, 'purple')
})
```

Events are delivered to the worker **and** to open panels and setup windows. Run side effects in the worker only.

### `twitch.onChat(cb)`

<span class="sh-badge perm">twitch:chat:read</span>

```ts
twitch.onChat(cb: (msg: StagehandChatMessage) => void): () => void

interface StagehandChatMessage {
  id: string
  timestamp: number
  userId: string
  userName: string
  userDisplayName: string
  color: string
  text: string
  isBroadcaster: boolean
  isMod: boolean
  isVip: boolean
  isSubscriber: boolean
  isFirstMessage?: boolean
  deleted?: boolean
}
```

### `twitch.getRewards()`

<span class="sh-badge perm">twitch:events:read</span>

```ts
twitch.getRewards(): Promise<Array<{
  id: string
  title: string
  cost: number
  prompt: string
  backgroundColor: string
  isEnabled: boolean
  userInputRequired: boolean
}>>
```

Lists the channel's Channel Point rewards. Use it to build reward pickers.

### `twitch.getStreamInfo()`

<span class="sh-badge perm">twitch:stream:read</span>

```ts
twitch.getStreamInfo(): Promise<{
  isLive: boolean
  title: string
  categoryId: string
  categoryName: string
  categoryBoxArtUrl?: string
  tags: string[]
  viewerCount: number
  startedAt: string | null
  followerCount: number
  subscriberCount: number
}>
```

### `twitch.sendChat(message, replyParentMessageId?)`

<span class="sh-badge perm">twitch:chat:send</span>

```ts
twitch.sendChat(message: string, replyParentMessageId?: string): Promise<StagehandActionResult>
```

Pass a chat message `id` to send a threaded reply.

### `twitch.sendAnnouncement(message, color?)`

<span class="sh-badge perm">twitch:chat:send</span>

```ts
twitch.sendAnnouncement(
  message: string,
  color?: 'primary' | 'blue' | 'green' | 'orange' | 'purple'
): Promise<StagehandActionResult>
```

### `twitch.createMarker(description?)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.createMarker(description?: string): Promise<StagehandActionResult>
```

Adds a stream marker at the current timestamp. The stream must be live.

### `twitch.updateStreamInfo(patch)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.updateStreamInfo(patch: {
  title?: string
  categoryId?: string
  tags?: string[]
}): Promise<StagehandActionResult<StagehandStreamInfo>>
```

### `twitch.banUser(input)`

<span class="sh-badge perm">twitch:mod</span>

```ts
twitch.banUser(input: {
  userId: string
  durationSeconds?: number   // omit for a permanent ban; set for a timeout
  reason?: string
}): Promise<StagehandActionResult>
```

### `twitch.unbanUser(userId)`

<span class="sh-badge perm">twitch:mod</span>

```ts
twitch.unbanUser(userId: string): Promise<StagehandActionResult>
```

### `twitch.deleteMessage(messageId)`

<span class="sh-badge perm">twitch:mod</span>

```ts
twitch.deleteMessage(messageId: string): Promise<StagehandActionResult>
```

```js
// Simple link filter (requires twitch:chat:read + twitch:mod)
api.twitch.onChat(async (m) => {
  if (m.isMod || m.isBroadcaster || m.isVip) return
  if (/https?:\/\//i.test(m.text)) {
    await api.twitch.deleteMessage(m.id)
    await api.twitch.banUser({ userId: m.userId, durationSeconds: 60, reason: 'Links not allowed' })
  }
})
```

### `twitch.onChatDelete(cb)`

<span class="sh-badge perm">twitch:chat:read</span>

```ts
twitch.onChatDelete(cb: (messageId: string) => void): () => void
```

Fires with the `id` of a chat message that was deleted by a moderator, by a timeout or ban, or by `twitch.deleteMessage()`. Use it to remove messages from chat overlays and panels.

### `twitch.onStreamInfoChange(cb)`

<span class="sh-badge perm">twitch:stream:read</span>

```ts
twitch.onStreamInfoChange(cb: (info: StagehandStreamInfo) => void): () => void
```

Pushes the full, current stream info (same shape as `getStreamInfo()`) whenever it changes: going live or offline, a title, category, or tag edit, or a viewer or follower count refresh. Use it instead of polling `getStreamInfo()`.

```js
let wasLive = false
api.twitch.onStreamInfoChange((info) => {
  if (info.isLive && !wasLive) api.log.info('Stream started', info.title)
  wasLive = info.isLive
})
```

### `twitch.getChatSettings()`

<span class="sh-badge perm">twitch:stream:read</span>

```ts
twitch.getChatSettings(): Promise<StagehandChatSettings>

interface StagehandChatSettings {
  slowMode: boolean
  slowModeWaitTime: number        // seconds between messages
  followerMode: boolean
  followerModeDuration: number    // minutes a chatter must have followed
  subscriberMode: boolean
  emoteMode: boolean
  uniqueChatMode: boolean
}
```

### `twitch.updateChatSettings(patch)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.updateChatSettings(
  patch: Partial<StagehandChatSettings>
): Promise<StagehandActionResult<StagehandChatSettings>>
```

Merges `patch` into the current settings, applies them, and resolves with the settings Twitch reports back.

```js
// Emote-only + 10 s slow mode during a jump scare segment
await api.twitch.updateChatSettings({ emoteMode: true, slowMode: true, slowModeWaitTime: 10 })
```

### `twitch.runCommercial(length)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.runCommercial(length: 30 | 60 | 90 | 120 | 150 | 180): Promise<StagehandActionResult>
```

Starts an ad break of `length` seconds. The channel must be live, and Twitch only allows this for Affiliates and Partners.

### `twitch.shoutout(targetLogin)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.shoutout(targetLogin: string): Promise<StagehandActionResult>
```

Sends an official Twitch `/shoutout`. A leading `@` is stripped. Errors include `Enter a Twitch username to shout out.` and `User "<login>" not found on Twitch.` Twitch applies its own shoutout cooldowns and requires the stream to be live.

```js
await api.commands.register(
  { trigger: 'so', aliases: ['shoutout'], minRole: 'moderator', usage: '!so <user>' },
  async ({ target, message }) => {
    if (!target) return
    const res = await api.twitch.shoutout(target)
    if (!res.ok) await api.twitch.sendChat(`Shoutout failed: ${res.error}`, message.id)
  }
)
```

### `twitch.updateRedemptionStatus(rewardId, redemptionId, status)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.updateRedemptionStatus(
  rewardId: string,
  redemptionId: string,
  status: 'FULFILLED' | 'CANCELED'
): Promise<StagehandActionResult>
```

Marks a Channel Point redemption as fulfilled, or cancels it, which **refunds** the points. Use it to refund automatically when your action can't run, for example when a smart bulb is offline or the viewer's input is invalid.

Errors: `Reward ID and redemption ID are required.` and `Redemption status must be FULFILLED or CANCELED.`

### `twitch.updateReward(rewardId, patch)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.updateReward(rewardId: string, patch: {
  title?: string
  prompt?: string
  cost?: number
  isEnabled?: boolean
  isPaused?: boolean
}): Promise<StagehandActionResult>
```

Edits a Channel Point reward. A common use is pausing a reward while its device is disconnected or while a cooldown runs:

```js
await api.twitch.updateReward(lightsRewardId, { isPaused: true })
setTimeout(() => api.twitch.updateReward(lightsRewardId, { isPaused: false }), 60_000)
```

::: warning Twitch reward ownership
Twitch only lets an app update rewards, and change their redemption status, when that same app created the reward. A reward created by hand in the Twitch dashboard returns a Helix error here.
:::

### `twitch.createClip()`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.createClip(): Promise<StagehandActionResult<{
  id: string
  url: string       // https://clips.twitch.tv/<id>
  editUrl: string   // https://clips.twitch.tv/<id>/edit
}>>
```

Captures a clip of the live stream. The channel must be live.

### `twitch.createPoll(input)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.createPoll(input: {
  title: string
  choices: string[]               // 2–5 non-empty choices
  durationSeconds: number         // clamped to 15–1800
  channelPointsPerVote?: number   // enables extra votes with Channel Points
}): Promise<StagehandActionResult<{ id: string; title: string }>>
```

Errors: `Poll title cannot be empty.`, `Polls require between 2 and 5 choices.`, and `Poll duration must be a valid number of seconds.`

### `twitch.createPrediction(input)`

<span class="sh-badge perm">twitch:stream:write</span>

```ts
twitch.createPrediction(input: {
  title: string
  outcomes: string[]        // 2–10 non-empty outcomes
  durationSeconds: number   // prediction window, clamped to 30–1800
}): Promise<StagehandActionResult<{ id: string; title: string }>>
```

Errors: `Prediction title cannot be empty.`, `Predictions require between 2 and 10 outcomes.`, and `Prediction duration must be a valid number of seconds.`

::: tip Reconnect for new Twitch scopes
Redemptions, rewards, clips, polls, predictions, and commercials use Twitch scopes that older Stagehand logins didn't request. If an action fails with `Missing Twitch permission — reconnect Twitch in Settings to grant it.`, the streamer needs to reconnect Twitch once.
:::

---

## commands

<span class="sh-badge perm">twitch:chat:read</span>

Managed `!commands` with role gating, cooldowns, and cross-plugin collision protection. Guide: [Managed Chat Commands](../guide/chat-commands).

### `commands.register(def, handler)`

```ts
commands.register(
  def: {
    trigger: string                     // normalized to "!name", /^![a-z0-9_-]{1,32}$/
    aliases?: string[]                  // max 8
    description?: string
    usage?: string
    minRole?: 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster'   // default 'everyone'
    cooldownSec?: number                // global, default 0
    userCooldownSec?: number            // per chatter, default 0
    broadcasterBypassCooldown?: boolean // default true
    enabled?: boolean                   // default true
  },
  handler: (invocation: {
    trigger: string
    matchedAlias: string
    args: string[]
    rawArgs: string
    target?: string                     // args[0] without a leading "@"
    message: StagehandChatMessage
  }) => void | Promise<void>
): Promise<() => void>
```

Registers a command, or updates it if your plugin already owns the trigger. Resolves to a function that unregisters it. Rejects when:

- the trigger or an alias is invalid: `Invalid command trigger "…". Must match !name (1–32 letters, numbers, hyphens, or underscores).`
- there are more than 8 aliases: `Command "!x" exceeds the maximum of 8 aliases.`
- `minRole` is unknown: `Invalid minRole "…" for command "!x".`
- another plugin owns the trigger or an alias: `Command "!x" is already registered by <Plugin>`
- the plugin already has 100 commands: `Plugin "<name>" cannot register more than 100 commands.`

### `commands.unregister(trigger)`

```ts
commands.unregister(trigger: string): Promise<boolean>
```

Resolves `true` if your plugin owned the command and it was removed, and `false` otherwise.

### `commands.list()`

```ts
commands.list(): Promise<StagehandRegisteredChatCommand[]>
```

Lists every managed command from every plugin, sorted by trigger. Each entry includes `pluginId`, `pluginName`, `usageCount`, and `lastUsedAt`.

### `commands.onChange(cb)`

```ts
commands.onChange(cb: (commands: StagehandRegisteredChatCommand[]) => void): () => void
```

Fires with the full list whenever a command is registered, updated, unregistered, or run.

---

## hotkeys

<span class="sh-badge perm">hotkeys</span>

Global shortcuts declared in [`manifest.hotkeys`](../guide/manifest#hotkeys) that the streamer can rebind. Guide: [Global Hotkeys](../guide/hotkeys-and-ui#global-hotkeys).

### `hotkeys.onTrigger(hotkeyId, cb)`

```ts
hotkeys.onTrigger(hotkeyId: string, cb: () => void): () => void
```

Calls `cb` every time the hotkey with this declared `id` is pressed, even when Stagehand isn't focused. Delivered to every open surface of the plugin.

### `hotkeys.list()`

```ts
hotkeys.list(): Promise<Array<{
  id: string
  label: string
  description?: string
  defaultAccelerator?: string
  accelerator: string | null   // effective binding (user override, else default)
  active: boolean              // registered with the OS right now
  conflict?: string            // why it isn't active
}>>
```

### `hotkeys.onChange(cb)`

```ts
hotkeys.onChange(cb: (bindings: StagehandHotkeyBinding[]) => void): () => void
```

Fires with the full binding list whenever your plugin's bindings are re-synced, for example after the streamer rebinds a key.

---

## obs

Stagehand manages one connection to OBS Studio across all windows. Users can connect from Settings or first-time setup. Check for `api.obs` on older hosts. Request only the permissions your plugin uses.

| Permission | Operations |
| --- | --- |
| obs:read | getState() and onEvent(callback) |
| obs:scenes | scene and transition by name |
| obs:audio | mute with a boolean value, toggleMute, volume from −100 to 0 dB |
| obs:sources | source visibility in the current scene, addOverlay with overlay permission |
| obs:outputs | startStream, stopStream, startRecord, stopRecord, pauseRecord, resumeRecord, startReplay, stopReplay, saveReplay, startCamera, stopCamera |

```js
const api = window.stagehandPlugin
const state = await api.obs.getState()
if (state.status === 'connected') api.log.info(state.scene)
const unsubscribe = api.obs.onEvent(({topic, value}) => {
  if (topic === 'obs:scene') api.log.info('Program scene', value)
})
```

State includes the scene, scenes, sources, transition, transitions, inputs, replay, camera and telemetry. Connection credentials and personal preferences stay in Stagehand. Events include obs:scene with a scene name and obs:stream, obs:record, obs:camera or obs:replay with the OBS output state. Call the returned function to unsubscribe.

```js
// Example button handlers. Ask the user before changing a live output.
const switchScene = name => api.obs.command({ action: 'scene', name, revertAfterSec: 15 })
const muteMic = name => api.obs.command({ action: 'mute', name, value: true })
const addGoal = () => api.obs.addOverlay('goal', 600, 100)
```

Scene and mute commands accept an optional revertAfterSec up to 3600 seconds. A subsequent manual change takes precedence. addOverlay returns the current scene name, uses your own overlay folder and accepts an empty page for index.html. Dimensions default to 800 × 600 and each must be 1–4096 pixels. Commands reject on missing permissions, connection errors or OBS request failures.

## bus

<span class="sh-badge perm">plugins:bus</span>

Cross-plugin actions (request → response) and events (publish → subscribe). Action names and topics must match `^[a-z0-9][a-z0-9_.:-]{0,63}$` (case-insensitive). Guide: [Cross-Plugin Bus](../guide/plugin-bus).

### `bus.expose(action, handler, description?)`

```ts
bus.expose(
  action: string,
  handler: (payload: unknown, meta: { fromPluginId: string; fromPluginName: string }) => unknown | Promise<unknown>,
  description?: string
): Promise<() => void>
```

Lets other plugins call `action` on your plugin. The handler's return value becomes the caller's `data`, and a thrown error becomes `{ ok: false, error }`. Max **64** actions per plugin: `Plugin "<name>" cannot expose more than 64 bus actions.`

### `bus.invoke(targetPluginId, action, payload?)`

```ts
bus.invoke<T = unknown>(
  targetPluginId: string,
  action: string,
  payload?: unknown
): Promise<{ ok: boolean; data?: T; error?: string }>
```

Calls an action exposed by another plugin and waits up to 15 s. The payload must be JSON-serializable and ≤ 256 KB. It resolves with `ok: false` when the target plugin is unavailable, the action doesn't exist, the payload is invalid, the handler throws, or the call times out.

### `bus.listActions()`

```ts
bus.listActions(): Promise<Array<{ pluginId: string; pluginName: string; action: string; description?: string }>>
```

### `bus.emit(topic, payload?)`

```ts
bus.emit(topic: string, payload?: unknown): Promise<void>
```

Broadcasts an event to every **other** enabled plugin that has `plugins:bus`. The sender doesn't receive its own events. The payload must be JSON-serializable and ≤ **256 KB** serialized.

### `bus.on(topic, cb)`

```ts
bus.on<T = unknown>(topic: string, cb: (event: {
  fromPluginId: string
  fromPluginName: string
  topic: string
  payload: T
  timestamp: number
}) => void): () => void
```

---

## activity

Requires <span class="sh-badge perm">activity:write</span>. Rate-limited to **30 events per 10 seconds** per plugin.

### `activity.push(input)`

```ts
activity.push(input: {
  id?: string             // optional deduplication key (namespaced per plugin)
  type?: 'tip' | 'custom' // defaults to 'custom'
  user: string            // required · donor or viewer display name (≤ 80 chars)
  userName?: string
  userId?: string
  headline: string        // required · feed summary line (≤ 200 chars)
  message?: string        // optional message (≤ 500 chars)
  timestamp?: number      // Unix ms (defaults to Date.now())
  acknowledged?: boolean  // mark read on arrival (great for startup backfill)
  silent?: boolean        // skip chime and downstream plugin event fanout
  meta?: {
    amount?: number
    currency?: string
    provider?: string
    source?: string       // subtle source label shown in the feed (defaults to plugin name)
    isAnonymous?: boolean
    isTest?: boolean
  }
}): Promise<{ event: StagehandStreamEvent; duplicate: boolean }>
```

Publishes an external event (such as a StreamElements tip/donation or custom milestone) into Stagehand's native Activity Feed. Live calls (`silent: false`) also fan out to other plugins holding `twitch:events:read` (skipping the sending plugin).

---

## ui

No permission required. Every method is rate-limited or capped. Guide: [Host UI hooks](../guide/hotkeys-and-ui#host-ui-hooks).

### `ui.toast(options)`

```ts
ui.toast(options: {
  level?: 'info' | 'success' | 'warn' | 'error'
  title: string           // required · truncated to 120 chars
  description?: string    // truncated to 240 chars
}): Promise<void>
```

Shows a native Stagehand toast. Max **5 per 10 seconds** per plugin. Extra calls reject with `Toast rate limit exceeded (max 5 toasts per 10s).`

### `ui.setBadge(badge)`

```ts
ui.setBadge(badge: string | null): Promise<void>
```

Sets a short label (trimmed, ≤ **12** chars) on the plugin's rail icon and tab. `null` clears it.

### `ui.registerPaletteCommand(cmd, handler)`

```ts
ui.registerPaletteCommand(
  cmd: { id: string; label: string; description?: string; keywords?: string },
  handler: () => void | Promise<void>
): Promise<() => void>
```

Adds an entry to the `Ctrl+K` Command Palette. `id` must be 1–64 chars. `label` is truncated to 64 chars, `description` to 160, and `keywords` to 120. Max **16** per plugin. Re-registering an `id` replaces it. Resolves to a function that removes the entry.

---

## settings

### `settings.getAll()`

```ts
settings.getAll(): Promise<Record<string, string | number | boolean>>
```

Returns the saved value or the `default` for every non-secret field in the manifest's `settings`.

### `settings.get(key)`

```ts
settings.get(key: string): Promise<string | number | boolean | undefined>
```

### `settings.onChange(cb)`

```ts
settings.onChange(cb: (values: Record<string, string | number | boolean>) => void): () => void
```

Fires on every surface with the full set of current values after the streamer saves. Guide: [Settings](../guide/storage-and-settings#settings).

---

## secrets

### `secrets.has(key)`

```ts
secrets.has(key: string): Promise<boolean>
```

Returns `true` if the secret has a non-empty value. **No permission required.**

### `secrets.get(key)`

<span class="sh-badge perm">secrets</span>

```ts
secrets.get(key: string): Promise<string | null>
```

Returns the raw value, or `null` if unset. Prefer `{{secret:key}}` header injection, which never exposes the value to JavaScript.

---

## storage

Private per-plugin key–value store, persisted to disk. Max **2 MB** total.

```ts
storage.getAll(): Promise<Record<string, unknown>>
storage.get<T = unknown>(key: string): Promise<T | undefined>
storage.set(key: string, value: unknown): Promise<void>     // JSON-serializable values
storage.delete(key: string): Promise<void>
```

Keys must be 1–128 characters and can't be `__proto__`, `constructor`, or `prototype`. Invalid keys reject with `Invalid storage key.` A `set` that would push the store past 2 MB rejects with `Plugin storage exceeds 2 MB safety limit.` Guide: [Storage](../guide/storage-and-settings#storage).

---

## overlay

<span class="sh-badge perm">overlay</span>

### `overlay.getBaseUrl()`

```ts
overlay.getBaseUrl(): Promise<string>
// → 'http://127.0.0.1:47291/p/<id>'   (no trailing slash)
```

Starts the localhost overlay server if it isn't already running.

### `overlay.setState(state)`

```ts
overlay.setState(state: unknown): Promise<{ ok: true; url: string }>
```

Serializes `state` to JSON (≤ **1 MB**), serves it at `/p/<id>/state.json`, and pushes an `event: state` SSE message to every connected `/p/<id>/events` client. Cleared when the worker stops. Guide: [OBS Overlays](../guide/overlays).

---

## media

A private, per-plugin library of images, audio, and video that the **streamer** picks from their own disk. Plugins can't read arbitrary paths: files only enter the library through a native file picker the streamer confirms. Stagehand copies each file into the plugin's own media folder, so the original can be moved or deleted afterwards.

No permission is needed to pick, list, or delete assets, or to show them in `panel.html` and `setup.html`. Serving them to OBS needs <span class="sh-badge perm">overlay</span>, which is what fills in `overlayUrl`. Every method rejects with `Plugin is disabled or uninstalled.` if the plugin isn't enabled.

```ts
interface StagehandMediaAsset {
  id: string                 // e.g. "m_3fa91c0be274.mp4" (m_ + 12 hex chars + extension)
  name: string               // original file name, ≤ 200 chars
  kind: 'image' | 'audio' | 'video'
  mime: string               // e.g. "video/mp4"
  sizeBytes: number
  createdAt: number          // ms timestamp of the import
  panelUrl: string           // stagehand-plugin://<id>/__media__/<assetId>
  overlayUrl: string | null  // http://127.0.0.1:47291/p/<id>/media/<assetId>, or null without `overlay`
}
```

| URL | Use it in | Notes |
|---|---|---|
| `panelUrl` | `panel.html`, `setup.html` | Plugin-protocol URL. Only works inside your own plugin's pages. |
| `overlayUrl` | OBS Browser Source pages (`overlay/*.html`) | Served by the [overlay server](../guide/overlays#user-uploaded-media) with HTTP `Range` support. `null` unless the plugin holds `overlay`. |

`overlayUrl` is computed when you call `pick()` or `list()`. If the streamer grants `overlay` later, call `list()` again to get the URLs. Store the asset `id` (not a URL) in `storage` or overlay state, because the overlay port can change.

### Supported files

| Kind | Extensions |
|---|---|
| `image` | `.png` `.jpg` `.jpeg` `.webp` `.gif` `.svg` `.avif` |
| `audio` | `.mp3` `.wav` `.ogg` `.m4a` |
| `video` | `.webm` `.mp4` |

Any other extension rejects with `Unsupported media file type ".x" for "<name>".`

### Limits

<div class="sh-specs">
  <div><span class="v">25 MB</span><span class="k">per file</span></div>
  <div><span class="v">200 MB</span><span class="k">total per plugin</span></div>
  <div><span class="v">100</span><span class="k">files per plugin</span></div>
</div>

The whole library is **deleted when the plugin is uninstalled**. Disabling, reloading, or updating a plugin keeps it.

### `media.pick(options?)`

```ts
media.pick(options?: {
  accept?: 'image' | 'audio' | 'video' | 'all'   // picker filter, default 'all'
  multiple?: boolean                              // default false
  title?: string                                  // dialog title, truncated to 80 chars
}): Promise<StagehandMediaAsset[]>
```

Opens a native file picker and imports the chosen files. Resolves to the newly added assets, or `[]` if the streamer cancels.

An import is **all-or-nothing**: every selected file is checked before anything is copied, and a failed copy is rolled back. It rejects when:

- a file has an unsupported extension
- a file is over the limit: `Media file "<name>" exceeds the 25 MB per-file limit.`
- the library would pass 100 files: `Plugin media library cannot exceed 100 files.`
- the library would pass 200 MB: `Plugin media library exceeds the 200 MB total storage limit.`
- `accept` is invalid: `Invalid media accept filter. Expected "image", "audio", "video", or "all".`

```js
// setup.html: let the streamer pick an alert sound
const [sound] = await api.media.pick({ accept: 'audio', title: 'Choose alert sound' })
if (sound) {
  await api.storage.set('alertSoundId', sound.id)
  document.querySelector('audio').src = sound.panelUrl   // preview in the panel
}
```

### `media.list()`

```ts
media.list(): Promise<StagehandMediaAsset[]>
```

Lists every asset in the plugin's library, oldest first.

### `media.delete(assetId)`

```ts
media.delete(assetId: string): Promise<boolean>
```

Deletes the asset's file and index entry. Resolves `true` if it existed and `false` otherwise. Rejects with `Invalid media asset ID.` if `assetId` isn't a valid ID.

---

## ipc

| Method | Use from | Signature |
|---|---|---|
| `handle` | worker | `(channel: string, handler: (payload: unknown) => unknown \| Promise<unknown>) => () => void` |
| `invoke` | panel / setup | `<T>(channel: string, payload?: unknown) => Promise<{ ok: boolean; data?: T; error?: string }>` |
| `emit` | worker | `(channel: string, payload?: unknown) => void` |
| `on` | panel / setup | `<T>(channel: string, cb: (payload: T) => void) => () => void` |

How `invoke` behaves:

- **Waits for the worker:** up to 5 s for the worker to load, then up to 2 s for the handler to be registered.
- **Times out after 15 s.**
- **Never rejects** because a handler threw. A thrown `Error` becomes `{ ok: false, error: err.message }`.

`emit` broadcasts to every open panel and setup window of the same plugin. Guide: [The RPC bridge](../guide/architecture#the-rpc-bridge).

---

## log

```ts
log.info(...args: unknown[]): void
log.warn(...args: unknown[]): void
log.error(...args: unknown[]): void
```

Non-string arguments are serialized with `JSON.stringify` and joined with spaces. Entries appear in the plugin's log view (latest 80 entries, 600 chars each).

```js
api.log.info('Redemption', { reward: e.meta?.rewardTitle, user: e.userDisplayName })
```
