import { normalizeTwitchLogin } from '@shared/twitch'
import type { AnnouncementColor } from '@shared/types'

export type HelixErrorContext = 'shoutout' | 'chat' | 'marker' | 'announcement' | 'general'

export type CommercialLength = 30 | 60 | 90 | 120 | 150 | 180

export type ParsedSlashCommand =
  | { type: 'shoutout'; targetLogin: string }
  | { type: 'announcement'; color: AnnouncementColor; message: string }
  | { type: 'marker'; description?: string }
  | { type: 'timeout'; targetLogin: string; durationSeconds: number; reason?: string }
  | { type: 'ban'; targetLogin: string; reason?: string }
  | { type: 'unban'; targetLogin: string }
  | { type: 'clear' }
  | { type: 'slow'; enabled: boolean; waitTimeSeconds?: number }
  | { type: 'followers'; enabled: boolean; durationMinutes?: number }
  | { type: 'emoteonly'; enabled: boolean }
  | { type: 'subscribers'; enabled: boolean }
  | { type: 'uniquechat'; enabled: boolean }
  | { type: 'commercial'; length: CommercialLength }

const ANNOUNCE_COLORS: Record<string, AnnouncementColor> = {
  announce: 'primary',
  announceblue: 'blue',
  announcegreen: 'green',
  announceorange: 'orange',
  announcepurple: 'purple'
}

const VALID_COMMERCIAL_LENGTHS: readonly CommercialLength[] = [30, 60, 90, 120, 150, 180]
const MAX_TIMEOUT_SECONDS = 1_209_600 // Twitch max: 14 days
const MAX_FOLLOWER_MINUTES = 129_600 // Twitch max: 3 months (~90 days)

/**
 * Parses a Twitch timeout duration token (`600`, `30s`, `10m`, `2h`, `1d`) into seconds.
 * Returns `null` when the token isn't a valid duration (so callers can treat it as part of a reason).
 */
export function parseDurationSeconds(token: string): number | null {
  const m = /^(\d+)(s|m|h|d)?$/i.exec(token.trim())
  if (!m) return null
  const amount = Number(m[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  const unit = (m[2] ?? 's').toLowerCase()
  const mult = unit === 'd' ? 86400 : unit === 'h' ? 3600 : unit === 'm' ? 60 : 1
  return Math.min(MAX_TIMEOUT_SECONDS, Math.max(1, Math.round(amount * mult)))
}

/**
 * Parses a Twitch follower-only duration token (`0`, `10m`, `2h`, `3d`, `1w`, `1mo`) into minutes.
 */
export function parseFollowerDurationMinutes(raw: string): number | null {
  const cleaned = raw.trim().toLowerCase()
  if (!cleaned) return 0
  const m = /^(\d+)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|wks|weeks?|mo|months?)?$/i.exec(cleaned)
  if (!m) return null
  const amount = Number(m[1])
  if (!Number.isFinite(amount) || amount < 0) return null
  const unit = (m[2] ?? 'm').toLowerCase()
  let mult = 1
  if (unit.startsWith('mo')) mult = 43200
  else if (unit.startsWith('w')) mult = 10080
  else if (unit.startsWith('d')) mult = 1440
  else if (unit.startsWith('h')) mult = 60
  return Math.min(MAX_FOLLOWER_MINUTES, Math.round(amount * mult))
}

function cleanTargetLogin(raw: string | undefined): string {
  return normalizeTwitchLogin(raw ?? '')
}

/**
 * Parses Twitch broadcaster slash commands that Helix `POST /helix/chat/messages`
 * does not execute natively so typing them in Stagehand's chat box routes cleanly
 * to the matching Helix endpoint.
 */
export function parseChatSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return null

  const match = /^\/([a-zA-Z0-9]+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return null

  const cmd = match[1].toLowerCase()
  const rest = (match[2] ?? '').trim()

  if (cmd === 'shoutout') {
    const firstToken = rest.split(/\s+/)[0] ?? ''
    return {
      type: 'shoutout',
      targetLogin: cleanTargetLogin(firstToken)
    }
  }

  if (cmd in ANNOUNCE_COLORS) {
    return {
      type: 'announcement',
      color: ANNOUNCE_COLORS[cmd],
      message: rest
    }
  }

  if (cmd === 'marker') {
    return {
      type: 'marker',
      description: rest || undefined
    }
  }

  if (cmd === 'timeout') {
    const parts = rest ? rest.split(/\s+/) : []
    const targetLogin = cleanTargetLogin(parts[0])
    if (parts.length <= 1) {
      return { type: 'timeout', targetLogin, durationSeconds: 600 }
    }
    const maybeDuration = parseDurationSeconds(parts[1])
    if (maybeDuration !== null) {
      const reason = parts.slice(2).join(' ').trim() || undefined
      return { type: 'timeout', targetLogin, durationSeconds: maybeDuration, reason }
    }
    const reason = parts.slice(1).join(' ').trim() || undefined
    return { type: 'timeout', targetLogin, durationSeconds: 600, reason }
  }

  if (cmd === 'ban') {
    const parts = rest ? rest.split(/\s+/) : []
    const targetLogin = cleanTargetLogin(parts[0])
    const reason = parts.slice(1).join(' ').trim() || undefined
    return { type: 'ban', targetLogin, reason }
  }

  if (cmd === 'unban' || cmd === 'untimeout') {
    const firstToken = rest.split(/\s+/)[0] ?? ''
    return { type: 'unban', targetLogin: cleanTargetLogin(firstToken) }
  }

  if (cmd === 'clear') {
    return { type: 'clear' }
  }

  if (cmd === 'slow') {
    if (!rest) return { type: 'slow', enabled: true, waitTimeSeconds: 30 }
    const sec = Number(rest.split(/\s+/)[0])
    if (Number.isFinite(sec) && sec <= 0) {
      return { type: 'slow', enabled: false }
    }
    const clamped = Number.isFinite(sec) ? Math.min(120, Math.max(3, Math.round(sec))) : 30
    return { type: 'slow', enabled: true, waitTimeSeconds: clamped }
  }

  if (cmd === 'slowoff') {
    return { type: 'slow', enabled: false }
  }

  if (cmd === 'followers') {
    const mins = parseFollowerDurationMinutes(rest)
    return { type: 'followers', enabled: true, durationMinutes: mins ?? 0 }
  }

  if (cmd === 'followersoff') {
    return { type: 'followers', enabled: false }
  }

  if (cmd === 'emoteonly') return { type: 'emoteonly', enabled: true }
  if (cmd === 'emoteonlyoff') return { type: 'emoteonly', enabled: false }

  if (cmd === 'subscribers') return { type: 'subscribers', enabled: true }
  if (cmd === 'subscribersoff') return { type: 'subscribers', enabled: false }

  if (cmd === 'uniquechat' || cmd === 'r9kbeta') return { type: 'uniquechat', enabled: true }
  if (cmd === 'uniquechatoff' || cmd === 'r9kbetaoff') return { type: 'uniquechat', enabled: false }

  if (cmd === 'commercial') {
    const rawSec = Number(rest.split(/\s+/)[0])
    const snapped = VALID_COMMERCIAL_LENGTHS.includes(rawSec as CommercialLength)
      ? (rawSec as CommercialLength)
      : 30
    return { type: 'commercial', length: snapped }
  }

  return null
}

function tryParseJsonMessage(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    const parsed = JSON.parse(trimmed) as { message?: unknown; error?: unknown }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim()
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim()
    }
  } catch {
    // not JSON
  }
  return null
}

/**
 * Extracts a clean, user-readable message and optional HTTP status code from
 * Twurple `HttpStatusCodeError`, `ChatMessageDroppedError`, or generic errors.
 */
export function extractTwitchError(err: unknown): { statusCode?: number; message: string } {
  const statusCode =
    err &&
    typeof err === 'object' &&
    'statusCode' in err &&
    Number.isFinite(Number((err as { statusCode?: unknown }).statusCode))
      ? Number((err as { statusCode?: unknown }).statusCode)
      : undefined

  // Twurple HttpStatusCodeError exposes the raw response body string on `.body`.
  if (
    err &&
    typeof err === 'object' &&
    'body' in err &&
    typeof (err as { body?: unknown }).body === 'string'
  ) {
    const parsed = tryParseJsonMessage((err as { body: string }).body)
    if (parsed) {
      return { statusCode, message: parsed }
    }
  }

  const rawMsg = err instanceof Error ? err.message : String(err)

  // Fallback: extract JSON payload from Twurple's multiline HttpStatusCodeError message ("Body:\n{...}").
  const bodyIdx = rawMsg.indexOf('\nBody:\n')
  if (bodyIdx !== -1) {
    const parsed = tryParseJsonMessage(rawMsg.slice(bodyIdx + '\nBody:\n'.length))
    if (parsed) {
      return { statusCode, message: parsed }
    }
  }

  // Twurple ChatMessageDroppedError: "Chat message to channel <id> dropped: <reason>"
  const droppedMatch = /^Chat message to channel \S+ dropped:\s*(.+)$/i.exec(rawMsg.trim())
  if (droppedMatch && droppedMatch[1].trim()) {
    return { statusCode, message: droppedMatch[1].trim() }
  }

  return { statusCode, message: rawMsg }
}

/**
 * Turns Twurple / Twitch Helix errors into concise, actionable messages for toasts.
 */
export function formatHelixError(err: unknown, context: HelixErrorContext = 'general'): string {
  const { statusCode, message } = extractTwitchError(err)

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /\b(401|403)\b/.test(message) ||
    /missing scope|unauthorized|forbidden/i.test(message)
  ) {
    return 'Missing Twitch permission — reconnect Twitch in Settings to grant it.'
  }

  if (context === 'shoutout') {
    if (/not streaming live|one or more viewers|broadcaster is not live/i.test(message)) {
      return 'Your channel must be live with at least 1 viewer to send a Twitch shoutout.'
    }
    if (/may not give themselves|cannot shoutout yourself|same broadcaster/i.test(message)) {
      return "You can't send a Twitch shoutout to your own channel."
    }
    if (
      statusCode === 429 ||
      /cooldown|exceeded the number of shoutouts|rate limit|too many/i.test(message)
    ) {
      return 'Shoutout is on cooldown — Twitch allows 1 every 2 minutes (60 minutes per channel).'
    }
  }

  return message
}
