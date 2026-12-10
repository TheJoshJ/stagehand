export interface SlashCommandSpec {
  /** Command name without leading slash (lowercase). */
  name: string
  /** Optional usage suffix shown in autocomplete (e.g. `<user> [duration] [reason]`). */
  usage: string
  /** Short description shown in autocomplete. */
  description: string
  /** Whether inserting this command should append a trailing space for arguments. */
  expectsArgs: boolean
}

/**
 * Twitch broadcaster slash commands executed natively by Stagehand via Helix
 * (since Twitch's `POST /helix/chat/messages` does not run slash commands).
 */
export const CHAT_SLASH_COMMANDS: readonly SlashCommandSpec[] = [
  {
    name: 'shoutout',
    usage: '<user>',
    description: 'Send a Twitch shoutout to a broadcaster',
    expectsArgs: true
  },
  {
    name: 'announce',
    usage: '<message>',
    description: 'Send a highlighted chat announcement',
    expectsArgs: true
  },
  {
    name: 'announceblue',
    usage: '<message>',
    description: 'Send a blue chat announcement',
    expectsArgs: true
  },
  {
    name: 'announcegreen',
    usage: '<message>',
    description: 'Send a green chat announcement',
    expectsArgs: true
  },
  {
    name: 'announceorange',
    usage: '<message>',
    description: 'Send an orange chat announcement',
    expectsArgs: true
  },
  {
    name: 'announcepurple',
    usage: '<message>',
    description: 'Send a purple chat announcement',
    expectsArgs: true
  },
  {
    name: 'timeout',
    usage: '<user> [10m] [reason]',
    description: 'Timeout a chatter (defaults to 10m)',
    expectsArgs: true
  },
  {
    name: 'ban',
    usage: '<user> [reason]',
    description: 'Permanently ban a user from chat',
    expectsArgs: true
  },
  {
    name: 'unban',
    usage: '<user>',
    description: 'Remove a ban or timeout for a user',
    expectsArgs: true
  },
  {
    name: 'clear',
    usage: '',
    description: 'Clear chat history for all viewers',
    expectsArgs: false
  },
  {
    name: 'marker',
    usage: '[description]',
    description: 'Drop a stream marker at the current timestamp',
    expectsArgs: true
  },
  {
    name: 'slow',
    usage: '[seconds]',
    description: 'Enable slow mode (default 30s)',
    expectsArgs: true
  },
  {
    name: 'slowoff',
    usage: '',
    description: 'Disable slow mode',
    expectsArgs: false
  },
  {
    name: 'followers',
    usage: '[0m | 10m | 1h | 1d]',
    description: 'Enable follower-only chat',
    expectsArgs: true
  },
  {
    name: 'followersoff',
    usage: '',
    description: 'Disable follower-only chat',
    expectsArgs: false
  },
  {
    name: 'emoteonly',
    usage: '',
    description: 'Enable emote-only chat',
    expectsArgs: false
  },
  {
    name: 'emoteonlyoff',
    usage: '',
    description: 'Disable emote-only chat',
    expectsArgs: false
  },
  {
    name: 'subscribers',
    usage: '',
    description: 'Enable subscriber-only chat',
    expectsArgs: false
  },
  {
    name: 'subscribersoff',
    usage: '',
    description: 'Disable subscriber-only chat',
    expectsArgs: false
  },
  {
    name: 'uniquechat',
    usage: '',
    description: 'Enable unique-message (R9K) mode',
    expectsArgs: false
  },
  {
    name: 'uniquechatoff',
    usage: '',
    description: 'Disable unique-message (R9K) mode',
    expectsArgs: false
  },
  {
    name: 'commercial',
    usage: '<30|60|90|120|150|180>',
    description: 'Start a Twitch ad break (seconds)',
    expectsArgs: true
  }
]
