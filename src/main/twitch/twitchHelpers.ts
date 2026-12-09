import type { AnnouncementColor } from '@shared/types'

export type HelixErrorContext = 'shoutout' | 'chat' | 'marker' | 'announcement' | 'general'

export type ParsedSlashCommand =
  | { type: 'shoutout'; targetLogin: string }
  | { type: 'announcement'; color: AnnouncementColor; message: string }
  | { type: 'marker'; description?: string }

const ANNOUNCE_COLORS: Record<string, AnnouncementColor> = {
  announce: 'primary',
  announceblue: 'blue',
  announcegreen: 'green',
  announceorange: 'orange',
  announcepurple: 'purple'
}

/**
 * Parses Twitch broadcaster slash commands that Helix `POST /helix/chat/messages`
 * does not execute natively (so typing `/shoutout @friend`, `/announce ...`, or
 * `/marker ...` in Stagehand's chat box routes to the matching Helix endpoint).
 */
export function parseChatSlashCommand(input: string): ParsedSlashCommand | null {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return null

  const match = /^\/([a-zA-Z]+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return null

  const cmd = match[1].toLowerCase()
  const rest = (match[2] ?? '').trim()

  if (cmd === 'shoutout') {
    const firstToken = rest.split(/\s+/)[0] ?? ''
    return {
      type: 'shoutout',
      targetLogin: firstToken.replace(/^@/, '').toLowerCase()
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
    err && typeof err === 'object' && 'statusCode' in err && Number.isFinite(Number((err as { statusCode?: unknown }).statusCode))
      ? Number((err as { statusCode?: unknown }).statusCode)
      : undefined

  // Twurple HttpStatusCodeError exposes the raw response body string on `.body`.
  if (err && typeof err === 'object' && 'body' in err && typeof (err as { body?: unknown }).body === 'string') {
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
