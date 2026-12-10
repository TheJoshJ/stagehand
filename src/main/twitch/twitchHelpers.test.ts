import { describe, expect, it } from 'vitest'
import {
  extractTwitchError,
  formatHelixError,
  parseChatSlashCommand,
  parseDurationSeconds,
  parseFollowerDurationMinutes
} from './twitchHelpers'

describe('parseChatSlashCommand', () => {
  it('parses /shoutout with or without leading @ and normalizes case', () => {
    expect(parseChatSlashCommand('/shoutout @TheRSGuy')).toEqual({
      type: 'shoutout',
      targetLogin: 'thersguy'
    })
    expect(parseChatSlashCommand('  /SHOUTOUT   SomeFriend  extra text')).toEqual({
      type: 'shoutout',
      targetLogin: 'somefriend'
    })
    expect(parseChatSlashCommand('/shoutout')).toEqual({
      type: 'shoutout',
      targetLogin: ''
    })
  })

  it('parses /announce and colored announce variants', () => {
    expect(parseChatSlashCommand('/announce Welcome everyone!')).toEqual({
      type: 'announcement',
      color: 'primary',
      message: 'Welcome everyone!'
    })
    expect(parseChatSlashCommand('/announcepurple Raid incoming')).toEqual({
      type: 'announcement',
      color: 'purple',
      message: 'Raid incoming'
    })
    expect(parseChatSlashCommand('/announceblue   Heads up')).toEqual({
      type: 'announcement',
      color: 'blue',
      message: 'Heads up'
    })
  })

  it('parses /marker with optional description', () => {
    expect(parseChatSlashCommand('/marker')).toEqual({
      type: 'marker',
      description: undefined
    })
    expect(parseChatSlashCommand('/marker Boss kill clip')).toEqual({
      type: 'marker',
      description: 'Boss kill clip'
    })
  })

  it('parses /timeout, /ban, /unban, /untimeout, and /clear', () => {
    expect(parseChatSlashCommand('/timeout @Spammer 10m posting links')).toEqual({
      type: 'timeout',
      targetLogin: 'spammer',
      durationSeconds: 600,
      reason: 'posting links'
    })
    expect(parseChatSlashCommand('/timeout Spammer chill out')).toEqual({
      type: 'timeout',
      targetLogin: 'spammer',
      durationSeconds: 600,
      reason: 'chill out'
    })
    expect(parseChatSlashCommand('/timeout Spammer')).toEqual({
      type: 'timeout',
      targetLogin: 'spammer',
      durationSeconds: 600
    })
    expect(parseChatSlashCommand('/ban @Troll bye')).toEqual({
      type: 'ban',
      targetLogin: 'troll',
      reason: 'bye'
    })
    expect(parseChatSlashCommand('/unban @Troll')).toEqual({
      type: 'unban',
      targetLogin: 'troll'
    })
    expect(parseChatSlashCommand('/untimeout @Spammer')).toEqual({
      type: 'unban',
      targetLogin: 'spammer'
    })
    expect(parseChatSlashCommand('/clear')).toEqual({ type: 'clear' })
  })

  it('parses chat mode & commercial slash commands', () => {
    expect(parseChatSlashCommand('/slow')).toEqual({ type: 'slow', enabled: true, waitTimeSeconds: 30 })
    expect(parseChatSlashCommand('/slow 15')).toEqual({ type: 'slow', enabled: true, waitTimeSeconds: 15 })
    expect(parseChatSlashCommand('/slow 0')).toEqual({ type: 'slow', enabled: false })
    expect(parseChatSlashCommand('/slowoff')).toEqual({ type: 'slow', enabled: false })

    expect(parseChatSlashCommand('/followers')).toEqual({ type: 'followers', enabled: true, durationMinutes: 0 })
    expect(parseChatSlashCommand('/followers 10m')).toEqual({ type: 'followers', enabled: true, durationMinutes: 10 })
    expect(parseChatSlashCommand('/followers 2h')).toEqual({ type: 'followers', enabled: true, durationMinutes: 120 })
    expect(parseChatSlashCommand('/followersoff')).toEqual({ type: 'followers', enabled: false })

    expect(parseChatSlashCommand('/emoteonly')).toEqual({ type: 'emoteonly', enabled: true })
    expect(parseChatSlashCommand('/emoteonlyoff')).toEqual({ type: 'emoteonly', enabled: false })
    expect(parseChatSlashCommand('/subscribers')).toEqual({ type: 'subscribers', enabled: true })
    expect(parseChatSlashCommand('/subscribersoff')).toEqual({ type: 'subscribers', enabled: false })
    expect(parseChatSlashCommand('/uniquechat')).toEqual({ type: 'uniquechat', enabled: true })
    expect(parseChatSlashCommand('/r9kbetaoff')).toEqual({ type: 'uniquechat', enabled: false })
    expect(parseChatSlashCommand('/commercial 90')).toEqual({ type: 'commercial', length: 90 })
    expect(parseChatSlashCommand('/commercial')).toEqual({ type: 'commercial', length: 30 })
  })

  it('parses duration helpers cleanly', () => {
    expect(parseDurationSeconds('45')).toBe(45)
    expect(parseDurationSeconds('2h')).toBe(7200)
    expect(parseDurationSeconds('1d')).toBe(86400)
    expect(parseDurationSeconds('abc')).toBeNull()

    expect(parseFollowerDurationMinutes('1w')).toBe(10080)
    expect(parseFollowerDurationMinutes('1mo')).toBe(43200)
    expect(parseFollowerDurationMinutes('bad')).toBeNull()
  })

  it('ignores normal chat messages, !commands, and unsupported slash commands', () => {
    expect(parseChatSlashCommand('hello chat')).toBeNull()
    expect(parseChatSlashCommand('!so @friend')).toBeNull()
    expect(parseChatSlashCommand('/me waves')).toBeNull()
    expect(parseChatSlashCommand('/unknown foo')).toBeNull()
  })
})

describe('extractTwitchError & formatHelixError', () => {
  it('extracts JSON message from Twurple HttpStatusCodeError body', () => {
    const err = Object.assign(
      new Error(
        'Encountered HTTP status code 400: Bad Request\n\nURL: https://api.twitch.tv/helix/chat/shoutouts\nMethod: POST\nBody:\n{"error":"Bad Request","status":400,"message":"The broadcaster is not streaming live or does not have one or more viewers."}'
      ),
      {
        statusCode: 400,
        body: '{"error":"Bad Request","status":400,"message":"The broadcaster is not streaming live or does not have one or more viewers."}'
      }
    )

    expect(extractTwitchError(err)).toEqual({
      statusCode: 400,
      message: 'The broadcaster is not streaming live or does not have one or more viewers.'
    })
    expect(formatHelixError(err, 'shoutout')).toBe(
      'Your channel must be live with at least 1 viewer to send a Twitch shoutout.'
    )
  })

  it('translates shoutout self-target and cooldown errors cleanly', () => {
    const selfErr = Object.assign(new Error('400'), {
      statusCode: 400,
      body: '{"error":"Bad Request","status":400,"message":"The broadcaster may not give themselves a Shoutout."}'
    })
    expect(formatHelixError(selfErr, 'shoutout')).toBe(
      "You can't send a Twitch shoutout to your own channel."
    )

    const cooldownErr = Object.assign(new Error('429'), {
      statusCode: 429,
      body: '{"error":"Too Many Requests","status":429,"message":"The broadcaster exceeded the number of Shoutouts they may send within a given window."}'
    })
    expect(formatHelixError(cooldownErr, 'shoutout')).toBe(
      'Shoutout is on cooldown — Twitch allows 1 every 2 minutes (60 minutes per channel).'
    )
  })

  it('extracts JSON body from multiline message when .body property is absent', () => {
    const err = new Error(
      'Encountered HTTP status code 400: Bad Request\n\nURL: https://api.twitch.tv/helix/streams/markers\nMethod: POST\nBody:\n{"error":"Bad Request","status":400,"message":"The channel is not live."}'
    )
    expect(formatHelixError(err)).toBe('The channel is not live.')
  })

  it('strips ChatMessageDroppedError prefix so follower-only / slow mode reasons read cleanly', () => {
    const err = new Error(
      'Chat message to channel 123456 dropped: This room is in 10 minutes followers-only mode.'
    )
    expect(formatHelixError(err, 'chat')).toBe(
      'This room is in 10 minutes followers-only mode.'
    )
  })

  it('maps 401 and 403 errors to reconnect guidance', () => {
    const err = Object.assign(new Error('Unauthorized'), {
      statusCode: 403,
      body: '{"error":"Forbidden","status":403,"message":"Missing scope: moderator:manage:shoutouts"}'
    })
    expect(formatHelixError(err, 'shoutout')).toBe(
      'Missing Twitch permission — reconnect Twitch in Settings to grant it.'
    )
  })
})
