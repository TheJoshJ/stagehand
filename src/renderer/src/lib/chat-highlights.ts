import { normalizeTwitchLogin } from '@shared/twitch'
import type { ChatMessage } from '@shared/types'

export type HighlightConditionType =
  | 'first_message'
  | 'messages_under'
  | 'returning_chatter'
  | 'mentions_broadcaster'
  | 'keyword'
  | 'role_vip'
  | 'role_mod'
  | 'role_non_sub'

export interface ChatHighlightRule {
  id: string
  label: string
  enabled: boolean
  condition: HighlightConditionType
  threshold?: number
  keywords?: string
  color: string
  /** Background tint alpha, 0.06 – 0.35. */
  opacity: number
}

export const HIGHLIGHT_OPACITY_MIN = 0.06
export const HIGHLIGHT_OPACITY_MAX = 0.35
export const DEFAULT_HIGHLIGHT_OPACITY = 0.16
export const DEFAULT_MESSAGES_THRESHOLD = 2

export const HIGHLIGHT_CONDITIONS: Array<{ value: HighlightConditionType; label: string }> = [
  { value: 'first_message', label: 'First message' },
  { value: 'messages_under', label: 'First N messages' },
  { value: 'returning_chatter', label: 'Returning chatter' },
  { value: 'mentions_broadcaster', label: 'Mentions me' },
  { value: 'keyword', label: 'Keyword' },
  { value: 'role_vip', label: 'VIP' },
  { value: 'role_mod', label: 'Moderator' },
  { value: 'role_non_sub', label: 'Non-subscriber' }
]

export const HIGHLIGHT_SWATCHES = [
  '#10b981',
  '#38bdf8',
  '#c83232',
  '#a855f7',
  '#ec4899',
  '#22c55e',
  '#f59e0b',
  '#94a3b8'
] as const

export const DEFAULT_CHAT_HIGHLIGHT_RULES: ChatHighlightRule[] = [
  { id: 'default-first', label: 'First message', enabled: true, condition: 'first_message', color: '#10b981', opacity: 0.18 },
  {
    id: 'default-under',
    label: 'First 2 messages',
    enabled: true,
    condition: 'messages_under',
    threshold: 2,
    color: '#38bdf8',
    opacity: 0.12
  },
  {
    id: 'default-mention',
    label: 'Mentions me',
    enabled: true,
    condition: 'mentions_broadcaster',
    color: '#c83232',
    opacity: 0.16
  },
  {
    id: 'default-returning',
    label: 'Returning chatter',
    enabled: false,
    condition: 'returning_chatter',
    color: '#a855f7',
    opacity: 0.14
  },
  { id: 'default-vip', label: 'VIP', enabled: false, condition: 'role_vip', color: '#ec4899', opacity: 0.12 },
  { id: 'default-mod', label: 'Moderator', enabled: false, condition: 'role_mod', color: '#22c55e', opacity: 0.12 }
]

const CONDITION_SET = new Set<string>(HIGHLIGHT_CONDITIONS.map((c) => c.value))
const HEX_RE = /^#[0-9a-f]{6}$/i

export function clampOpacity(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_HIGHLIGHT_OPACITY
  return Math.min(HIGHLIGHT_OPACITY_MAX, Math.max(HIGHLIGHT_OPACITY_MIN, n))
}

export function newRuleId(): string {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** Default label for a condition (used when adding a rule). */
export function ruleLabel(condition: HighlightConditionType, threshold?: number, keywords?: string): string {
  switch (condition) {
    case 'messages_under':
      return `First ${threshold ?? DEFAULT_MESSAGES_THRESHOLD} messages`
    case 'keyword': {
      const words = splitKeywords(keywords ?? '')
      return words.length ? `Keyword: ${words.join(', ')}` : 'Keyword'
    }
    default:
      return HIGHLIGHT_CONDITIONS.find((c) => c.value === condition)?.label ?? condition
  }
}

/** Validate rules loaded from storage; returns null when unusable. */
export function parseHighlightRules(raw: string): ChatHighlightRule[] | null {
  try {
    const data: unknown = JSON.parse(raw)
    if (!Array.isArray(data)) return null
    const out: ChatHighlightRule[] = []
    for (const r of data) {
      if (!r || typeof r !== 'object') continue
      const rule = r as Partial<ChatHighlightRule>
      if (typeof rule.id !== 'string' || !rule.condition || !CONDITION_SET.has(rule.condition)) continue
      out.push({
        id: rule.id,
        label: rule.condition === 'mentions_broadcaster' && rule.label === 'Mentions channel'
          ? 'Mentions me'
          : typeof rule.label === 'string' ? rule.label : ruleLabel(rule.condition),
        enabled: rule.enabled !== false,
        condition: rule.condition,
        threshold:
          typeof rule.threshold === 'number' && Number.isFinite(rule.threshold) ? Math.max(0, Math.round(rule.threshold)) : undefined,
        keywords: typeof rule.keywords === 'string' ? rule.keywords : undefined,
        color: typeof rule.color === 'string' && HEX_RE.test(rule.color) ? rule.color : '#38bdf8',
        opacity: clampOpacity(typeof rule.opacity === 'number' ? rule.opacity : DEFAULT_HIGHLIGHT_OPACITY)
      })
    }
    return out
  } catch {
    return null
  }
}

function splitKeywords(raw: string): string[] {
  return raw
    .split(',')
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const mentionCache = new Map<string, RegExp>()

function mentionRegex(channelLogin: string): RegExp {
  const login = normalizeTwitchLogin(channelLogin)
  let re = mentionCache.get(login)
  if (!re) {
    const names = [escapeRe(login)]
    // Word-boundary match that also catches "@login".
    re = new RegExp(`(^|[^a-z0-9_])@?(${names.join('|')})(?![a-z0-9_])`, 'i')
    mentionCache.set(login, re)
  }
  return re
}

function matches(rule: ChatHighlightRule, msg: ChatMessage, channelLogin: string): boolean {
  switch (rule.condition) {
    case 'first_message':
      return Boolean(msg.isFirstMessage)
    case 'messages_under':
      {
      const threshold = rule.threshold ?? DEFAULT_MESSAGES_THRESHOLD
      return threshold > 0 && msg.userMessageCount !== undefined && msg.userMessageCount <= threshold
    }
    case 'returning_chatter':
      return Boolean(msg.isReturningChatter)
    case 'mentions_broadcaster':
      return normalizeTwitchLogin(channelLogin).length > 0 && mentionRegex(channelLogin).test(msg.text)
    case 'keyword': {
      const words = splitKeywords(rule.keywords ?? '')
      if (!words.length) return false
      const text = msg.text.toLowerCase()
      return words.some((w) => text.includes(w))
    }
    case 'role_vip':
      return msg.isVip
    case 'role_mod':
      return msg.isMod
    case 'role_non_sub':
      return !msg.isSubscriber && !msg.isMod
  }
}

const SKIP_FOR_BROADCASTER = new Set<HighlightConditionType>([
  'first_message',
  'messages_under',
  'role_non_sub'
])

/** First enabled rule (top-to-bottom priority) that matches the message. */
export function matchChatHighlight(
  msg: ChatMessage,
  rules: readonly ChatHighlightRule[],
  channelLogin: string,
  viewerLogin?: string
): ChatHighlightRule | null {
  if (msg.deleted) return null
  for (const rule of rules) {
    if (!rule.enabled) continue
    if (msg.isBroadcaster && SKIP_FOR_BROADCASTER.has(rule.condition)) continue
    if (rule.condition === 'mentions_broadcaster') {
      // A guest room's broadcaster can mention the viewer, just like any other chatter.
      if (viewerLogin ? normalizeTwitchLogin(msg.userName) === normalizeTwitchLogin(viewerLogin) : msg.isBroadcaster) continue
    }
    if (matches(rule, msg, viewerLogin || channelLogin)) return rule
  }
  return null
}

export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return `rgba(56, 189, 248, ${alpha})`
  let h = m[1]
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  const n = parseInt(h, 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}
