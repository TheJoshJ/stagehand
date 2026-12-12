# Permissions & Security

Stagehand plugins are untrusted code running inside a streamer's live production tool, so the plugin host assumes every plugin could be hostile. A plugin can only do what it declared in `plugin.json` and the streamer approved. The main process enforces this on every call, regardless of what the plugin's JavaScript tries.

## Permission reference

| Permission | Unlocks |
|---|---|
| <span class="sh-badge perm">twitch:events:read</span> | `twitch.onEvent()` (subs, resubs, gift subs, Channel Point redemptions, cheers, follows, raids) and `twitch.getRewards()` |
| <span class="sh-badge perm">twitch:chat:read</span> | `twitch.onChat()` live chat messages, `twitch.onChatDelete()`, and [managed chat commands](./chat-commands) (`commands.*`) |
| <span class="sh-badge perm">twitch:chat:send</span> | `twitch.sendChat()` and `twitch.sendAnnouncement()` as the broadcaster |
| <span class="sh-badge perm">twitch:stream:read</span> | `twitch.getStreamInfo()` and `twitch.onStreamInfoChange()` (title, category, tags, live state, viewers, follower & sub counts), plus `twitch.getChatSettings()` |
| <span class="sh-badge perm">twitch:stream:write</span> | `twitch.updateStreamInfo()`, `twitch.createMarker()`, `twitch.updateChatSettings()`, `twitch.runCommercial()`, `twitch.shoutout()`, `twitch.updateRedemptionStatus()`, `twitch.updateReward()`, `twitch.createClip()`, `twitch.createPoll()`, `twitch.createPrediction()` |
| <span class="sh-badge perm">twitch:mod</span> | `twitch.banUser()`, `twitch.unbanUser()`, `twitch.deleteMessage()` |
| <span class="sh-badge perm">activity:write</span> | `activity.push()` to publish external events (tips/donations or custom milestones) into Stagehand's native Activity Feed |
| <span class="sh-badge perm">secrets</span> | `secrets.get(key)` to read the plugin's own raw secret values |
| <span class="sh-badge perm">overlay</span> | `overlay.getBaseUrl()` / `overlay.setState()`, serving `overlay/` + `assets/` on `127.0.0.1`, and serving the plugin's media library at `/p/<id>/media/<assetId>` (populates `StagehandMediaAsset.overlayUrl`) |
| <span class="sh-badge perm">hotkeys</span> | Activates the [global hotkeys](./hotkeys-and-ui#global-hotkeys) declared in `manifest.hotkeys`, plus `hotkeys.list()`, `hotkeys.onTrigger()`, `hotkeys.onChange()` |
| **obs:read** | Read [native OBS state and events](../reference/sdk#obs). |
| **obs:scenes** | Change the live scene and transition. |
| **obs:audio** | Mute and adjust inputs. |
| **obs:sources** | Show or hide a source, or add the plugin’s browser overlay with overlay permission. |
| **obs:outputs** | Start and stop streaming, recording, replay buffers and the virtual camera. |
| <span class="sh-badge perm">plugins:bus</span> | The [cross-plugin bus](./plugin-bus): `bus.expose()`, `bus.invoke()`, `bus.listActions()`, `bus.emit()`, `bus.on()`. Both sides of a bus interaction need it. |
| <span class="sh-badge perm">network:&lt;pattern&gt;</span> | `http.fetch()` (`http(s)://` patterns) or `ws.connect()` (`ws(s)://` patterns) to matching URLs |

These APIs work with **no permission**: `getInfo`, `settings.*`, `secrets.has`, `storage.*`, `ipc.*`, `log.*`, `ui.*` (rate-limited and capped; see [Host UI hooks](./hotkeys-and-ui#host-ui-hooks)), `media.*` (see below), `openExternal`, `openSetup`, and `{{secret:key}}` header injection in `http.fetch`. That last one still needs a `network:` grant for the target URL.

[`media.*`](../reference/sdk#media) needs no permission because a file only enters the plugin's library when the **streamer selects it** in a native file picker. The plugin never sees file-system paths and can't read anything the streamer didn't choose. Assets are copied into a per-plugin folder, previewed in panels through `panelUrl`, and only served to OBS (`overlayUrl`) when the plugin also holds `overlay`.

A missing permission makes the call reject with `Missing permission: <name>`. Event subscriptions (`onEvent`, `onChat`, `onChatDelete`, `onStreamInfoChange`, `bus.on`, `hotkeys.onTrigger`) don't throw. Stagehand just never sends those events to a plugin that lacks the permission.

## `network:` patterns

```json
"permissions": [
  "network:https://openapi.api.govee.com/*",
  "network:ws://127.0.0.1:4455/*",
  "network:https://api.example.com/v1/status"
]
```

A request is allowed if **any** granted pattern matches all of the following:

| Part | Rule |
|---|---|
| Protocol | Exact: `https:`, `http:`, `wss:`, or `ws:` |
| Hostname | Exact, case-insensitive. **No subdomain wildcards.** |
| Port | Exact (an omitted port means the default) |
| Path | With a trailing `*`: the URL path must **start with** the pattern path. Without `*`: path **and** query must match exactly. |

| Pattern | `https://api.example.com/v1/users?id=2` |
|---|---|
| `network:https://api.example.com/*` | ✅ allowed |
| `network:https://api.example.com/v1/*` | ✅ allowed |
| `network:https://api.example.com/v1/users` | ❌ query string differs |
| `network:https://example.com/*` | ❌ host differs (no subdomain matching) |
| `network:http://api.example.com/*` | ❌ protocol differs |

::: tip Local devices
Private and loopback hosts (`localhost`, `127.0.0.1`, `192.168.x.x`, `*.local`, …) are only reachable through a pattern that names that exact host and port, such as `network:ws://127.0.0.1:4455/*` for OBS WebSocket. A pattern for one host never grants access to another.
:::

Always end API patterns with `/*` unless you really mean one exact URL. A pattern with no path, like `network:https://api.example.com`, only matches the root path `/`.

## Sandbox guarantees

Every plugin surface (worker, panel, setup window) runs with these protections:

- **Chromium process sandbox:** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`. No `require`, no `process`, no filesystem, no shell.
- **Minimal preload bridge:** the only thing exposed is `window.stagehandPlugin`. The main process identifies the caller by its `webContents` id and never trusts a plugin ID supplied by the page.
- **Isolated session partition:** each plugin gets its own `persist:stagehand-plugin-<id>` partition, so cookies, cache, and `localStorage` are never shared with Stagehand or other plugins.
- **Network filter:** the partition's `webRequest` filter cancels every request except `stagehand-plugin://<own-id>/…`, `data:`, and `blob:`.
- **Strict CSP on plugin HTML:**
  ```text
  default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:;
  connect-src 'none'; frame-src 'none'; object-src 'none';
  ```
  `media-src 'self' data: blob:` lets `<audio>` and `<video>` play the plugin's own files and [media library](../reference/sdk#media) assets. Overlay pages use the same `media-src` rule; see [OBS Overlays](./overlays#user-uploaded-media).
  The worker host page is stricter still: `default-src 'none'; script-src 'self'; connect-src 'none'`.
- **No popups:** `window.open` is denied. `openExternal()` only accepts `http:` and `https:` URLs.
- **Contained file serving:** files are served only from the plugin's own folder. Paths are checked lexically and with `realpathSync`, so `../` traversal and symlinks that point outside the folder return `403`.

## Brokered network access

Plugin pages can't open connections themselves. `http.fetch` and `ws.connect` run in the main process after the permission check:

- **Every redirect is re-validated.** Redirects are followed manually (up to 5 hops), and each hop is checked against your `network:` grants. A redirect to an ungranted host fails and logs a warning.
- **Secrets are stripped on cross-origin redirects.** If a redirect changes origin, `Authorization`, `Cookie`, and any header that contained a `{{secret:…}}` placeholder are removed before the next hop.
- **Secrets never reach JavaScript.** `{{secret:key}}` placeholders are replaced in the main process, so the raw value never appears in your plugin's JavaScript. If a referenced secret isn't configured, the request fails with `Plugin secret "<key>" is not configured in plugin settings.`
- **Blocked requests are logged.** A denied URL is logged to the plugin's log as `Blocked HTTP request to …` so you can see which grant is missing.

## Resource limits

<div class="sh-specs">
  <div><span class="v">5 MB</span><span class="k">http.fetch response body</span></div>
  <div><span class="v">1–30 s</span><span class="k">http.fetch timeout (default 15 s)</span></div>
  <div><span class="v">8</span><span class="k">open WebSockets per plugin</span></div>
  <div><span class="v">2 MB</span><span class="k">incoming WebSocket frame</span></div>
  <div><span class="v">2 MB</span><span class="k">storage file per plugin</span></div>
  <div><span class="v">1 MB</span><span class="k">overlay state payload</span></div>
  <div><span class="v">25 MB</span><span class="k">media file</span></div>
  <div><span class="v">200 MB</span><span class="k">media library per plugin</span></div>
  <div><span class="v">100</span><span class="k">media assets per plugin</span></div>
  <div><span class="v">25 MB</span><span class="k">plugin archive download</span></div>
  <div><span class="v">50 MB</span><span class="k">uncompressed archive</span></div>
  <div><span class="v">1,000</span><span class="k">files per archive</span></div>
  <div><span class="v">5 MB</span><span class="k">plugins.json feed</span></div>
  <div><span class="v">80</span><span class="k">log entries kept (600 chars each)</span></div>
  <div><span class="v">100</span><span class="k">chat commands per plugin</span></div>
  <div><span class="v">8</span><span class="k">aliases per chat command</span></div>
  <div><span class="v">16</span><span class="k">global hotkeys per plugin</span></div>
  <div><span class="v">64</span><span class="k">bus actions per plugin</span></div>
  <div><span class="v">256 KB</span><span class="k">bus event payload</span></div>
  <div><span class="v">16</span><span class="k">palette commands per plugin</span></div>
  <div><span class="v">5 / 10 s</span><span class="k">toast rate limit per plugin</span></div>
  <div><span class="v">12</span><span class="k">badge characters</span></div>
</div>

Zip archives are also checked for:

- **Zip-slip:** an entry that resolves outside the install folder aborts the install.
- **Symlink entries:** these are rejected outright.
- **Declared vs. actual size:** both the size in the zip headers and the actual bytes read count toward the 50 MB cap.

A failed extraction is rolled back.

## Install & update gating

- **Install:** before anything runs, Stagehand shows the full permission list from the manifest. The plugin gets exactly the permissions the streamer approved.
- **Updates with new permissions:** Stagehand compares the new manifest with the currently granted permissions. If the update adds any permission, it is **paused** as a pending update until the streamer reviews and approves it.
- **Silent updates:** an update can only install in the background when it comes from a collection feed entry with a `sha256` checksum, the checksum matches, and it adds no permissions. See [Publishing](./publishing#how-updates-are-detected).
- **Local development:** Reload refuses a local `plugin.json` that adds permissions. Re-run **Load local folder…** to approve them.
- **Removed permissions:** when an update drops a permission, the grant is removed too. Granted permissions always equal the installed manifest's list.

## Security checklist for plugin authors

- Request the narrowest `network:` patterns that work. List each host you need.
- Prefer `{{secret:key}}` header injection over the `secrets` permission. Request `secrets` only when you must compute with the raw value (for example, OBS WebSocket's auth hash).
- Treat every Twitch payload (chat text, display names, redemption input) as untrusted. Render it with `textContent`, never `innerHTML`.
- Validate `ipc.handle` payloads in the worker as if they came from an untrusted caller.
- Keep side effects (chat sends, bans, HTTP writes) in the worker so they run exactly once.
- Validate `bus.expose` payloads too. Any plugin with `plugins:bus` can call your exposed actions, so check `meta.fromPluginId` before doing anything sensitive.
- Don't hard-code global hotkeys games are likely to use. Prefer leaving `defaultAccelerator` out and letting the streamer bind it.
