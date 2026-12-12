# WebSockets & External APIs

Plugin pages can't make network connections themselves: CSP sets `connect-src 'none'` and the session filter cancels outbound requests. All network access goes through two main-process brokers, and both check your `network:` permissions on every call:

- **`stagehandPlugin.http.fetch`** for HTTP(S) requests (`network:https://…` or `network:http://…`)
- **`stagehandPlugin.ws`** for WebSockets (`network:wss://…` or `network:ws://…`)

## `http.fetch`

```ts
http.fetch(url: string, init?: {
  method?: string                     // default "GET"
  headers?: Record<string, string>    // values may contain {{secret:key}}
  body?: string                       // strings only; JSON.stringify yourself
  timeoutMs?: number                  // default 15000, clamped to 1000–30000
}): Promise<{
  ok: boolean
  status: number
  statusText: string
  headers: Record<string, string>     // lowercased names
  bodyText: string                    // UTF-8 text, max 5 MB
}>
```

It works like `fetch`, with a few differences:

- **The body is text.** Read `bodyText` and call `JSON.parse` yourself. Binary responses aren't supported.
- **The request body must be a string.** Pass `JSON.stringify(...)` and set `Content-Type` yourself.
- **Non-2xx responses resolve.** Check `ok` or `status`.
- **Some failures reject:** a blocked URL, a missing secret, a timeout, a response over 5 MB, or a network error.

```json
"permissions": ["network:https://api.example.com/*"]
```

```js
const api = window.stagehandPlugin

const res = await api.http.fetch('https://api.example.com/v1/lights/state', {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ on: true, color: '#dc3b3b' }),
  timeoutMs: 8000
})

if (!res.ok) {
  api.log.warn(`Light API ${res.status}: ${res.bodyText.slice(0, 200)}`)
} else {
  const data = JSON.parse(res.bodyText)
}
```

## Secret injection with `{{secret:key}}`

Declare a `secret` setting, then reference it in a header. Stagehand replaces the placeholder in the main process, right before the request goes out:

```json [plugin.json]
{
  "permissions": ["network:https://openapi.api.govee.com/*"],
  "settings": [
    { "key": "apiKey", "label": "Govee API Key", "type": "secret", "required": true }
  ]
}
```

```js [plugin.js]
const res = await window.stagehandPlugin.http.fetch(
  'https://openapi.api.govee.com/router/api/v1/user/devices',
  { headers: { 'Govee-API-Key': '{{secret:apiKey}}' } }
)
```

What this guarantees:

- **The raw value never enters JavaScript.** The plugin doesn't need the `secrets` permission for injection.
- **Placeholders work only in header values.** Write them as `{{secret:<key>}}`, where the key uses `A–Z a–z 0–9 _ -`. You can mix them with other text: `"Authorization": "Bearer {{secret:token}}"`.
- **Missing secrets fail early.** If the secret isn't configured, the call rejects with `Plugin secret "apiKey" is not configured in plugin settings.` and nothing is sent.
- **Redirects can't leak secrets.** Each redirect hop is re-checked against your `network:` grants. On a cross-origin hop, `Authorization`, `Cookie`, and every header that contained a placeholder are removed.

Show setup state in your UI without reading the value: `await api.secrets.has('apiKey')` returns `true` or `false` and needs no permission.

## WebSockets: `ws`

```ts
ws.connect(url: string): Promise<{ socketId: string }>
ws.send(socketId: string, data: string): Promise<void>
ws.close(socketId: string): Promise<void>
ws.onEvent(cb: (e: {
  socketId: string
  type: 'open' | 'message' | 'close' | 'error'
  data?: string        // 'message'
  code?: number        // 'close'
  reason?: string      // 'close'
  error?: string       // 'error'
}) => void): () => void
```

| Rule | Detail |
|---|---|
| Permission | `network:ws://…` or `network:wss://…` matching the URL |
| Max open sockets | **8** per plugin. The 9th `connect` rejects with `Too many open WebSocket connections (max 8).` |
| Max incoming message | **2 MB** (UTF-8 bytes). Larger frames emit an `error` event and close the socket with code `1009` (`Message too big`). |
| Event delivery | Only to the surface (worker, panel, or setup) that called `connect` |
| Data | Text only. Non-string frames are converted to strings. |
| `send` before open | Rejects with `WebSocket is not open.` Wait for the `open` event. |
| Ownership | A plugin can only send to or close its own `socketId`s |
| Lifecycle | Sockets close automatically when their owning surface (panel/setup/worker) closes, or when the plugin disables, reloads, or updates |

`connect` resolves as soon as the socket is created. The connection opens asynchronously, so wait for `{ type: 'open' }` before sending.

## OBS Studio

Use [the native OBS API](../reference/sdk#obs) to access Stagehand’s shared connection. See the [OBS Live Deck example](../examples/#obs-live-deck) for scene controls.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `Network access to "https://x/y" is not granted in plugin permissions.` | No `network:` pattern matches. Check protocol, exact host, port, and trailing `/*`. |
| `Plugin secret "key" is not configured in plugin settings.` | The streamer hasn't saved that secret. Check first with `secrets.has()`. |
| `HTTP response exceeds 5 MB safety limit.` | Request a smaller page, or filter on the server side. |
| `Too many redirects (max 5)` | The endpoint redirects in a loop. |
| `WebSocket URL must use ws:// or wss://` | You passed an `http(s)` URL to `ws.connect`. |
| `fetch()` / `new WebSocket()` fails with a CSP error | Expected: use the SDK brokers instead. |
