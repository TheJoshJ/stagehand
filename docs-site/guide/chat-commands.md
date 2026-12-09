# Managed Chat Commands

`stagehandPlugin.commands` lets your plugin own `!commands` in Twitch chat. Stagehand parses each message once, matches it against every registered command and alias, checks the chatter's role and the cooldowns, and calls your handler only when all checks pass. You don't write any parsing, role, or cooldown code yourself.

Commands from every plugin share one registry. That keeps two plugins from both answering `!lights`, and it lets a plugin show a directory of every active command in Stagehand.

<span class="sh-badge perm">twitch:chat:read</span> Every `commands.*` method needs this permission. To reply in chat you also need <span class="sh-badge perm">twitch:chat:send</span>.

## Quick example

```json [plugin.json]
{
  "id": "death-counter",
  "name": "Death Counter",
  "version": "1.0.0",
  "entry": "plugin.js",
  "permissions": ["twitch:chat:read", "twitch:chat:send"]
}
```

```js [plugin.js]
const api = window.stagehandPlugin

async function main() {
  let deaths = (await api.storage.get('deaths')) ?? 0

  // !deaths — anyone can ask, at most once every 10 s channel-wide
  await api.commands.register(
    {
      trigger: 'deaths',            // normalized to "!deaths"
      aliases: ['d', 'rip'],        // "!d" and "!rip" also work
      description: 'Show the death count',
      cooldownSec: 10
    },
    async () => {
      await api.twitch.sendChat(`💀 Deaths this stream: ${deaths}`)
    }
  )

  // !adddeath [n] — mods and the broadcaster only
  await api.commands.register(
    {
      trigger: '!adddeath',
      aliases: ['dd'],
      description: 'Add deaths',
      usage: '!adddeath [amount]',
      minRole: 'moderator',
      userCooldownSec: 3
    },
    async ({ args, message }) => {
      const n = Math.max(1, Math.min(10, Number(args[0]) || 1))
      deaths += n
      await api.storage.set('deaths', deaths)
      await api.twitch.sendChat(`💀 ${deaths} (+${n})`, message.id)
    }
  )
}

main().catch((err) => api.log.error('Startup failed', String(err)))
```

Register commands in the **worker** (`plugin.js`). A command belongs to the surface that registered it, and Stagehand removes it when that surface closes. A command registered from a panel disappears when the panel is closed.

## Registering a command

```ts
commands.register(
  def: StagehandChatCommandDefinition,
  handler: (invocation: StagehandChatCommandInvocation) => void | Promise<void>
): Promise<() => void>
```

`register` resolves to an unsubscribe function. Calling it removes the handler and unregisters the command.

| Field | Type | Default | Notes |
|---|---|---|---|
| `trigger` | `string` | — | **Required.** See [Trigger rules](#trigger-rules). |
| `aliases` | `string[]` | `[]` | Extra triggers, normalized the same way. Max **8** after duplicates are removed. |
| `description` | `string` | `''` | Shown in command directories. |
| `usage` | `string` | — | Usage hint, such as `!so <user>`. |
| `minRole` | `StagehandChatCommandRole` | `'everyone'` | Lowest role that can run the command. See [Roles](#roles). |
| `cooldownSec` | `number` | `0` | Global cooldown. After any successful run, nobody can run it again until this many seconds have passed. |
| `userCooldownSec` | `number` | `0` | Per-user cooldown. Each chatter has to wait this long between their own runs. |
| `broadcasterBypassCooldown` | `boolean` | `true` | When `true`, the broadcaster ignores both cooldowns. |
| `enabled` | `boolean` | `true` | A disabled command stays registered, but chat never triggers it. |

Cooldowns that are negative or not numbers are treated as `0`. Fractions such as `2.5` are allowed.

### Updating a command

To update a command, call `register` again with the same trigger. The new definition replaces the old one, including its aliases. The command keeps its usage count, its last-used time, and any cooldowns that are still running. Because of this, toggling `enabled` or changing a cooldown never resets a cooldown that's already running.

### Trigger rules

Triggers are **trimmed**, **lowercased**, and given a `!` prefix if they don't already have one. The result must match `^![a-z0-9_-]{1,32}$`.

| You pass | Registered as |
|---|---|
| `'lurk'` | `!lurk` |
| `'!Lurk'` | `!lurk` |
| `'  so  '` | `!so` |
| `'death+'` | ❌ `+` isn't allowed (use `death-add`) |
| `'hello world'` | ❌ spaces aren't allowed |

An invalid trigger or alias rejects with:

```text
Invalid command trigger "<raw>". Must match !name (1–32 letters, numbers, hyphens, or underscores).
```

Matching in chat is case-insensitive, because the first word of each message is lowercased before lookup. `!LURK` runs `!lurk`.

## Roles

Each chatter gets their **highest** role, ranked from lowest to highest:

| Rank | Role | Chatter has it when |
|:-:|---|---|
| 0 | `everyone` | Always |
| 1 | `subscriber` | `isSubscriber` |
| 2 | `vip` | `isVip` |
| 3 | `moderator` | `isMod` |
| 4 | `broadcaster` | `isBroadcaster` |

A chatter can run a command when their rank is **at or above** `minRole`. A `minRole: 'vip'` command works for VIPs, moderators, and the broadcaster, but not for subscribers who aren't VIPs.

Chatters who don't meet the role are **silently ignored**. Your handler isn't called and nothing is posted in chat.

An unknown role rejects with `Invalid minRole "<role>" for command "<trigger>".`

## Cooldowns

Each matching message goes through these checks in order:

1. Deleted messages are ignored.
2. The command must be `enabled`.
3. The chatter must meet `minRole`.
4. Unless the broadcaster is exempt (`isBroadcaster` and `broadcasterBypassCooldown !== false`):
   - **Global:** if the command ran less than `cooldownSec` seconds ago, the message is ignored.
   - **Per-user:** if this chatter ran it less than `userCooldownSec` seconds ago, the message is ignored.
5. The command runs. Stagehand updates its usage count, its last-used time, and its global and per-user cooldowns, then calls your handler.

Messages that are rejected by a cooldown are silently ignored and don't restart any cooldown. When the broadcaster bypasses a cooldown, their run still restarts it for everyone else.

Per-user cooldowns are keyed by the chatter's user ID (or login if there's no ID). Each command remembers up to the **500** most recent chatters and forgets the oldest first.

## The invocation

```ts
interface StagehandChatCommandInvocation {
  trigger: string          // primary trigger, e.g. "!shoutout"
  matchedAlias: string     // what the chatter typed, lowercased, e.g. "!so"
  args: string[]           // words after the trigger, split on whitespace
  rawArgs: string          // everything after the trigger, trimmed
  target?: string          // args[0] with a leading "@" removed
  message: StagehandChatMessage
}
```

For the message `!so @CoolStreamer thanks for the raid`:

```js
{
  trigger: '!shoutout',
  matchedAlias: '!so',
  args: ['@CoolStreamer', 'thanks', 'for', 'the', 'raid'],
  rawArgs: '@CoolStreamer thanks for the raid',
  target: 'CoolStreamer',
  message: { id: '…', userDisplayName: 'SomeMod', isMod: true, … }
}
```

`args` keeps the original casing. Only the trigger is lowercased. Use `message.id` with `twitch.sendChat(text, message.id)` to reply in a thread.

Stagehand catches and logs anything your handler throws, so other commands keep working.

## Collision protection

Every trigger and alias belongs to exactly one command, across all plugins:

| Situation | Result |
|---|---|
| Another plugin already uses the trigger or alias | Rejects with `Command "!x" is already registered by <Plugin Name>` |
| Your trigger is already an alias of another one of your commands | Rejects with `Command "!x" is already registered as an alias of "!y" by <Plugin Name>` |
| Your alias is already used by another one of your commands | Rejects with `Command "!x" is already registered on "!y" by <Plugin Name>` |
| You register a trigger you already own | Updates the command in place |

A plugin can't take over a command from another plugin, so handle the rejection and tell the streamer:

```js
try {
  await api.commands.register({ trigger: 'lurk' }, onLurk)
} catch (err) {
  api.log.warn(String(err))   // e.g. Command "!lurk" is already registered by Chat Commands
  await api.ui.toast({ level: 'warn', title: '!lurk is taken', description: String(err) })
}
```

## Limits

<div class="sh-specs">
  <div><span class="v">100</span><span class="k">commands per plugin</span></div>
  <div><span class="v">8</span><span class="k">aliases per command</span></div>
  <div><span class="v">1–32</span><span class="k">characters after <code>!</code></span></div>
  <div><span class="v">500</span><span class="k">chatters tracked per user cooldown</span></div>
</div>

Registering a 101st command rejects with `Plugin "<name>" cannot register more than 100 commands.` Updating a command you already own doesn't count toward the limit.

## Listing and watching commands

```ts
commands.list(): Promise<StagehandRegisteredChatCommand[]>
commands.onChange(cb: (commands: StagehandRegisteredChatCommand[]) => void): () => void
commands.unregister(trigger: string): Promise<boolean>
```

`list()` returns **every** managed command from every plugin, sorted by trigger. Use it to build a commands directory or a `!commands` reply.

```ts
interface StagehandRegisteredChatCommand {
  trigger: string
  aliases: string[]
  description: string
  usage?: string
  minRole: StagehandChatCommandRole
  cooldownSec: number
  userCooldownSec: number
  broadcasterBypassCooldown: boolean
  enabled: boolean
  pluginId: string         // owning plugin
  pluginName: string
  usageCount: number       // successful runs since registration
  lastUsedAt: number | null
}
```

`onChange` fires with the full, current list whenever a command is registered, updated, unregistered, or run, because every run changes `usageCount`. A panel can redraw a live table from it:

```js
const render = (cmds) => {
  tbody.replaceChildren(...cmds.map((c) => {
    const tr = document.createElement('tr')
    for (const v of [c.trigger, c.aliases.join(' '), c.minRole, c.usageCount, c.pluginName]) {
      const td = document.createElement('td')
      td.textContent = String(v)     // never innerHTML: values can come from other plugins
      tr.append(td)
    }
    return tr
  }))
}
render(await api.commands.list())
api.commands.onChange(render)
```

`unregister(trigger)` takes a trigger in any form (`'lurk'` or `'!lurk'`). It resolves `true` if the command was removed, and `false` if it doesn't exist, isn't yours, or the trigger is invalid. You can only unregister commands your own plugin registered.

Stagehand removes all of a plugin's commands when the plugin stops, is disabled, or is uninstalled.

## Recipe: a `!commands` reply

```js
await api.commands.register(
  { trigger: 'commands', aliases: ['help'], cooldownSec: 30 },
  async ({ message }) => {
    const rank = { everyone: 0, subscriber: 1, vip: 2, moderator: 3, broadcaster: 4 }
    const mine =
      message.isBroadcaster ? 4 : message.isMod ? 3 : message.isVip ? 2 : message.isSubscriber ? 1 : 0
    const usable = (await api.commands.list())
      .filter((c) => c.enabled && rank[c.minRole] <= mine)
      .map((c) => c.trigger)
    await api.twitch.sendChat(`Commands: ${usable.join(' ')}`.slice(0, 490), message.id)
  }
)
```

See also: [`commands` in the SDK reference](../reference/sdk#commands).
