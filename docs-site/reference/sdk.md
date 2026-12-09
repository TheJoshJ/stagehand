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
| [twitch](#twitch) | `onEvent` `onChat` `getRewards` `getStreamInfo` `sendChat` `sendAnnouncement` `createMarker` `updateStreamInfo` `banUser` `unbanUser` `deleteMessage` | per method |
| [settings](#settings) | `getAll` `get` `onChange` | — |
| [secrets](#secrets) | `has` `get` | `secrets` for `get` |
| [storage](#storage) | `getAll` `get` `set` `delete` | — |
| [overlay](#overlay) | `getBaseUrl` `setState` | `overlay` |
| [ipc](#ipc) | `handle` `invoke` `emit` `on` | — |
| [log](#log) | `info` `warn` `error` | — |

Subscription methods (`onEvent`, `onChat`, `onChange`, `ipc.on`, `ipc.handle`) return an **unsubscribe function**: `() => void`.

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
