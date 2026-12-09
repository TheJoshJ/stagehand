# TypeScript Definitions

Copy the definitions below into your plugin repo as `stagehand-plugin.d.ts` to get autocomplete and type checking for `window.stagehandPlugin`. They work in `.ts` files and in plain `.js` files when `checkJs` is enabled.

This page renders the canonical [`docs/stagehand-plugin.d.ts`](https://github.com/TheJoshJ/stagehand/blob/main/docs/stagehand-plugin.d.ts) from the Stagehand repository at build time, so it always matches the shipped runtime.

## Setup

```text
my-plugin/
├── plugin.json
├── plugin.js
├── panel.html
├── stagehand-plugin.d.ts   ← copy from below
└── jsconfig.json           ← or tsconfig.json
```

```json [jsconfig.json]
{
  "compilerOptions": {
    "checkJs": true,
    "target": "ES2022",
    "lib": ["ES2022", "DOM"],
    "module": "ESNext",
    "noEmit": true
  },
  "include": ["*.js", "*.d.ts"]
}
```

Plain JS files pick up the types automatically through the `declare global` block. In TypeScript, import the types you need:

```ts
import type { StagehandStreamEvent, StagehandPluginApi } from './stagehand-plugin'

const api: StagehandPluginApi = window.stagehandPlugin

api.twitch.onEvent((e: StagehandStreamEvent) => {
  if (e.type === 'cheer') api.log.info(`${e.userDisplayName} cheered ${e.meta?.bits}`)
})
```

::: tip Bundling TypeScript
`plugin.js` must be one classic script. If you write TypeScript or split your code into modules, bundle to a single IIFE, for example `esbuild src/plugin.ts --bundle --format=iife --outfile=plugin.js`.
:::

## `stagehand-plugin.d.ts`

<<< @/../docs/stagehand-plugin.d.ts

## Type index

| Type | Used by |
|---|---|
| `StagehandPluginApi` | `window.stagehandPlugin` |
| `StagehandPluginInfo` | `getInfo()` |
| `StagehandHttpRequestInit` / `StagehandHttpResponse` | `http.fetch()` |
| `StagehandWsEvent` | `ws.onEvent()` |
| `StagehandStreamEvent` | `twitch.onEvent()` |
| `StagehandChatMessage` | `twitch.onChat()` |
| `StagehandTwitchReward` | `twitch.getRewards()` |
| `StagehandStreamInfo` | `twitch.getStreamInfo()`, `twitch.updateStreamInfo()` |
| `StagehandActionResult<T>` | Twitch actions, `openSetup()` |
| `StagehandPluginUnsubscribe` | Every `on*` / `handle` subscription |

See the [Runtime SDK](./sdk) for the permission each method requires.
