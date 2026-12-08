import type { ChatBadge, ChatEmoteOccurrence, ChatMessage, StreamEvent } from '@shared/types'

const IRC_WS_URL = 'wss://irc-ws.chat.twitch.tv:443'
const RECENT_MESSAGES_URL = 'https://recent-messages.robotty.de/api/v2/recent-messages'

const BADGE_META: Record<string, { label: string; color: string }> = {
  broadcaster: { label: 'LIVE', color: '#c83232' },
  moderator: { label: 'MOD', color: '#22c55e' },
  vip: { label: 'VIP', color: '#ec4899' },
  subscriber: { label: 'SUB', color: '#9c87f5' },
  founder: { label: 'FND', color: '#f59e0b' },
  partner: { label: '✓', color: '#9146ff' }
}

const FALLBACK_COLORS = ['#c83232', '#9c87f5', '#f59e0b', '#38bdf8', '#34d399', '#f472b6']

function pickFallbackColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]
}

function unescapeTagValue(raw: string): string {
  return raw
    .replace(/\\s/g, ' ')
    .replace(/\\:/g, ';')
    .replace(/\\r/g, '')
    .replace(/\\n/g, ' ')
    .replace(/\\\\/g, '\\')
}

interface ParsedIrcLine {
  tags: Record<string, string>
  prefix: string
  command: string
  params: string[]
  trailing: string
}

function parseIrcLine(line: string): ParsedIrcLine | null {
  let cursor = line.trim()
  if (!cursor) return null

  const tags: Record<string, string> = {}
  if (cursor.startsWith('@')) {
    const spaceIdx = cursor.indexOf(' ')
    if (spaceIdx === -1) return null
    const rawTags = cursor.slice(1, spaceIdx)
    for (const pair of rawTags.split(';')) {
      const eq = pair.indexOf('=')
      if (eq === -1) {
        tags[pair] = ''
      } else {
        tags[pair.slice(0, eq)] = unescapeTagValue(pair.slice(eq + 1))
      }
    }
    cursor = cursor.slice(spaceIdx + 1).trimStart()
  }

  let prefix = ''
  if (cursor.startsWith(':')) {
    const spaceIdx = cursor.indexOf(' ')
    if (spaceIdx === -1) return null
    prefix = cursor.slice(1, spaceIdx)
    cursor = cursor.slice(spaceIdx + 1).trimStart()
  }

  let trailing = ''
  const trailingIdx = cursor.indexOf(' :')
  if (trailingIdx !== -1) {
    trailing = cursor.slice(trailingIdx + 2)
    cursor = cursor.slice(0, trailingIdx)
  }

  const parts = cursor.split(' ').filter(Boolean)
  const command = parts[0] ?? ''
  const params = parts.slice(1)
  if (!command) return null

  return { tags, prefix, command, params, trailing }
}

function parseBadges(rawBadges: string): { badges: ChatBadge[]; ids: Set<string> } {
  const ids = new Set<string>()
  const badges: ChatBadge[] = []
  if (!rawBadges) return { badges, ids }

  for (const entry of rawBadges.split(',')) {
    const slash = entry.indexOf('/')
    const id = slash === -1 ? entry : entry.slice(0, slash)
    if (!id) continue
    ids.add(id)
    const meta = BADGE_META[id]
    if (meta) {
      badges.push({ id, label: meta.label, color: meta.color })
    }
  }
  return { badges, ids }
}

function extractNick(prefix: string): string {
  const bang = prefix.indexOf('!')
  return bang === -1 ? prefix : prefix.slice(0, bang)
}

function cleanActionText(text: string): string {
  if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
    return text.slice(8, -1)
  }
  return text
}

function parseIrcEmotesAndCleanText(
  rawText: string,
  rawEmotesTag: string
): { text: string; twitchEmotes?: ChatEmoteOccurrence[] } {
  const codePoints = Array.from(rawText)
  const cpToUtf16Start: number[] = new Array(codePoints.length)
  const cpToUtf16End: number[] = new Array(codePoints.length)
  let cleaned = ''

  for (let i = 0; i < codePoints.length; i++) {
    const ch = codePoints[i]
    const cp = ch.codePointAt(0)
    // Strip 7TV invisible duplicate-bypass filler characters
    if (cp === 0xe0000 || cp === 0x034f) {
      cpToUtf16Start[i] = cleaned.length
      cpToUtf16End[i] = Math.max(0, cleaned.length - 1)
      continue
    }
    cpToUtf16Start[i] = cleaned.length
    cleaned += ch
    cpToUtf16End[i] = cleaned.length - 1
  }

  const trimmed = cleaned.trimEnd()
  if (!rawEmotesTag) {
    return { text: trimmed }
  }

  const occurrences: ChatEmoteOccurrence[] = []
  for (const group of rawEmotesTag.split('/')) {
    const colon = group.indexOf(':')
    if (colon <= 0) continue
    const id = group.slice(0, colon).trim()
    const ranges = group.slice(colon + 1)
    if (!id || !ranges) continue
    const url = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/dark/2.0`
    for (const pair of ranges.split(',')) {
      const dash = pair.indexOf('-')
      if (dash <= 0) continue
      const cpStart = Number(pair.slice(0, dash))
      const cpEnd = Number(pair.slice(dash + 1))
      if (!Number.isInteger(cpStart) || !Number.isInteger(cpEnd)) continue
      if (cpStart < 0 || cpEnd < cpStart || cpEnd >= codePoints.length) continue
      const start = cpToUtf16Start[cpStart]
      const end = cpToUtf16End[cpEnd]
      if (start <= end && end < trimmed.length) {
        occurrences.push({
          id,
          start,
          end,
          url
        })
      }
    }
  }

  occurrences.sort((a, b) => a.start - b.start)
  return {
    text: trimmed,
    twitchEmotes: occurrences.length > 0 ? occurrences : undefined
  }
}

export interface AnonChatCallbacks {
  onStatusChange: (status: 'connecting' | 'live-readonly' | 'disconnected') => void
  onRoomId?: (roomId: string) => void
  onChatMessage: (message: ChatMessage) => void
  onChatDeleted: (messageId: string) => void
  onUserCleared: (userId: string) => void
  onStreamEvent: (event: StreamEvent) => void
}

/**
 * Connects anonymously (read-only) to Twitch's public IRC WebSocket for a channel,
 * hydrates recent messages, and streams live chat + USERNOTICE sub/gift/raid
 * events with zero OAuth credentials required.
 */
export class AnonTwitchChatClient {
  private channel: string
  private callbacks: AnonChatCallbacks
  private ws: WebSocket | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false
  private reconnectAttempt = 0
  private seenIds = new Set<string>()
  private reportedRoomId: string | null = null

  constructor(channel: string, callbacks: AnonChatCallbacks) {
    this.channel = channel.trim().toLowerCase().replace(/^#/, '')
    this.callbacks = callbacks
  }

  start(): void {
    this.disposed = false
    this.reportedRoomId = null
    this.callbacks.onStatusChange('connecting')
    void this.hydrateRecentMessages()
    this.openSocket()
  }

  stop(): void {
    this.disposed = true
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
    this.callbacks.onStatusChange('disconnected')
  }

  private async hydrateRecentMessages(): Promise<void> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      const res = await fetch(
        `${RECENT_MESSAGES_URL}/${encodeURIComponent(this.channel)}?limit=50`,
        { signal: controller.signal }
      )
      clearTimeout(timer)
      if (!res.ok || this.disposed) return

      const json = (await res.json()) as { messages?: string[] }
      if (!Array.isArray(json.messages)) return

      for (const rawLine of json.messages) {
        if (this.disposed) return
        this.handleRawLine(rawLine, true)
      }
    } catch {
      // Best-effort hydration; live WebSocket still streams normally
    }
  }

  private openSocket(): void {
    if (this.disposed) return

    try {
      const ws = new WebSocket(IRC_WS_URL)
      this.ws = ws

      ws.addEventListener('open', () => {
        if (this.disposed) {
          ws.close()
          return
        }
        this.reconnectAttempt = 0
        const nick = `justinfan${Math.floor(10000 + Math.random() * 89999)}`
        ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands')
        ws.send('PASS SCHMOOPIIE')
        ws.send(`NICK ${nick}`)
        ws.send(`JOIN #${this.channel}`)
        this.callbacks.onStatusChange('live-readonly')
      })

      ws.addEventListener('message', (event) => {
        if (this.disposed) return
        const payload = typeof event.data === 'string' ? event.data : String(event.data)
        const lines = payload.split('\r\n')
        for (const line of lines) {
          if (!line) continue
          if (line.startsWith('PING')) {
            ws.send(line.replace('PING', 'PONG'))
            continue
          }
          this.handleRawLine(line, false)
        }
      })

      ws.addEventListener('close', () => {
        if (this.disposed) return
        this.ws = null
        this.scheduleReconnect()
      })

      ws.addEventListener('error', () => {
        if (this.disposed) return
        try {
          ws.close()
        } catch {
          // ignore
        }
      })
    } catch {
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed) return
    this.callbacks.onStatusChange('connecting')
    const delay = Math.min(15_000, 1500 * Math.pow(1.6, this.reconnectAttempt))
    this.reconnectAttempt++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.openSocket()
    }, delay)
  }

  private rememberId(id: string): boolean {
    if (this.seenIds.has(id)) return false
    this.seenIds.add(id)
    if (this.seenIds.size > 600) {
      const first = this.seenIds.values().next().value
      if (first) this.seenIds.delete(first)
    }
    return true
  }

  private handleRawLine(line: string, isHistorical: boolean): void {
    const parsed = parseIrcLine(line)
    if (!parsed) return

    const { tags, prefix, command, trailing } = parsed

    const roomId = tags['room-id']?.trim()
    if (roomId && roomId !== this.reportedRoomId) {
      this.reportedRoomId = roomId
      this.callbacks.onRoomId?.(roomId)
    }

    if (command === 'PRIVMSG') {
      const id = tags['id'] || `irc-${tags['tmi-sent-ts'] || Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      if (!this.rememberId(id)) return

      const userName = extractNick(prefix) || tags['display-name']?.toLowerCase() || 'unknown'
      const userDisplayName = tags['display-name'] || userName
      const userId = tags['user-id'] || userName
      const { badges, ids } = parseBadges(tags['badges'] ?? '')
      const ts = Number(tags['tmi-sent-ts']) || Date.now()
      const { text, twitchEmotes } = parseIrcEmotesAndCleanText(
        cleanActionText(trailing),
        tags['emotes'] ?? ''
      )

      const msg: ChatMessage = {
        id,
        timestamp: ts,
        userId,
        userName,
        userDisplayName,
        color: tags['color'] || pickFallbackColor(userId),
        badges,
        text,
        twitchEmotes,
        isBroadcaster: ids.has('broadcaster'),
        isMod: ids.has('moderator') || ids.has('broadcaster') || tags['mod'] === '1',
        isVip: ids.has('vip'),
        isSubscriber: ids.has('subscriber') || ids.has('founder') || tags['subscriber'] === '1',
        isFirstMessage: tags['first-msg'] === '1',
        isReturningChatter: tags['returning-chatter'] === '1',
        replyTo: tags['reply-parent-msg-id']
          ? {
              parentMessageId: tags['reply-parent-msg-id'],
              parentUserDisplayName: tags['reply-parent-display-name'] || tags['reply-parent-user-login'] || '',
              parentMessageBody: tags['reply-parent-msg-body'] || ''
            }
          : undefined
      }

      this.callbacks.onChatMessage(msg)

      // Cheer / Bits attached to chat message
      const bits = Number(tags['bits'] || 0)
      if (bits > 0 && !isHistorical) {
        this.callbacks.onStreamEvent({
          id: `cheer-${id}`,
          type: 'cheer',
          timestamp: ts,
          userId,
          userName,
          userDisplayName,
          headline: `Cheered ${bits.toLocaleString()} Bits`,
          message: msg.text || undefined,
          meta: { bits }
        })
      }
      return
    }

    if (command === 'CLEARMSG' && !isHistorical) {
      const targetMsgId = tags['target-msg-id']
      if (targetMsgId) this.callbacks.onChatDeleted(targetMsgId)
      return
    }

    if (command === 'CLEARCHAT' && !isHistorical) {
      const targetUserId = tags['target-user-id']
      if (targetUserId) this.callbacks.onUserCleared(targetUserId)
      return
    }

    if (command === 'USERNOTICE') {
      const id = tags['id'] || `un-${tags['tmi-sent-ts'] || Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      if (!this.rememberId(id)) return

      const msgId = tags['msg-id']
      const ts = Number(tags['tmi-sent-ts']) || Date.now()
      const userId = tags['user-id'] || 'unknown'
      const userName = tags['login'] || extractNick(prefix) || 'unknown'
      const userDisplayName = tags['display-name'] || userName
      const tierRaw = tags['msg-param-sub-plan']
      const tier =
        tierRaw === 'Prime'
          ? 'Prime'
          : tierRaw === '2000'
            ? '2000'
            : tierRaw === '3000'
              ? '3000'
              : '1000'
      const tierLabel = tier === 'Prime' ? 'Prime' : `Tier ${Number(tier) / 1000}`

      if (msgId === 'sub') {
        this.callbacks.onStreamEvent({
          id,
          type: 'sub',
          timestamp: ts,
          userId,
          userName,
          userDisplayName,
          headline: `Subscribed (${tierLabel})!`,
          message: trailing || undefined,
          meta: { tier, months: 1 }
        })
      } else if (msgId === 'resub') {
        const months = Number(tags['msg-param-cumulative-months'] || 1)
        const streak = Number(tags['msg-param-streak-months'] || 0)
        this.callbacks.onStreamEvent({
          id,
          type: 'resub',
          timestamp: ts,
          userId,
          userName,
          userDisplayName,
          headline: `Resubscribed for ${months} months (${tierLabel})`,
          message: trailing || undefined,
          meta: { tier, months, streakMonths: streak || undefined }
        })
      } else if (msgId === 'submysterygift') {
        const count = Number(tags['msg-param-mass-gift-count'] || 1)
        this.callbacks.onStreamEvent({
          id,
          type: 'gift_sub',
          timestamp: ts,
          userId,
          userName,
          userDisplayName,
          headline: `Gifted ${count} ${tierLabel} Sub${count > 1 ? 's' : ''}!`,
          meta: { tier, giftCount: count }
        })
      } else if (msgId === 'subgift' && !tags['msg-param-community-gift-id']) {
        const recipient = tags['msg-param-recipient-display-name'] || tags['msg-param-recipient-user-name']
        this.callbacks.onStreamEvent({
          id,
          type: 'gift_sub',
          timestamp: ts,
          userId,
          userName,
          userDisplayName,
          headline: recipient
            ? `Gifted a ${tierLabel} Sub to ${recipient}!`
            : `Gifted a ${tierLabel} Sub!`,
          meta: { tier, giftCount: 1 }
        })
      } else if (msgId === 'raid') {
        const viewers = Number(tags['msg-param-viewerCount'] || 0)
        this.callbacks.onStreamEvent({
          id,
          type: 'raid',
          timestamp: ts,
          userId,
          userName,
          userDisplayName,
          headline: `Raided with ${viewers.toLocaleString()} viewers!`,
          meta: { viewers }
        })
      }
    }
  }
}
