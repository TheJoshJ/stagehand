import * as React from 'react'

import { cn } from '@/lib/utils'
import { readableNameColor } from '@/lib/format'
import type { ChatMessage, EmoteInfo } from '@shared/types'

export const MAX_USER_SUGGESTIONS = 6
export const MAX_EMOTE_SUGGESTIONS = 8
/** Minimum length of a plain word before `Tab` tries to complete it as an emote. */
export const TAB_COMPLETE_MIN = 2

export type ComposerTokenKind = 'user' | 'emote' | 'word'

/** The whitespace-delimited token under the caret. */
export interface ComposerToken {
  kind: ComposerTokenKind
  /** Index of the token's first character (including any `@` / `:` sigil). */
  start: number
  /** Index just past the token (tokens are replaced whole, even if the caret sits mid-word). */
  end: number
  /** Text between the sigil (if any) and the caret. */
  query: string
}

export type Suggestion =
  | { kind: 'user'; key: string; login: string; display: string; color: string }
  | { kind: 'emote'; key: string; name: string; url: string }

const USER_QUERY = /^[a-zA-Z0-9_]*$/

export function findComposerToken(value: string, caret: number): ComposerToken | null {
  if (caret < 0 || caret > value.length) return null
  let start = caret
  while (start > 0 && !/\s/.test(value[start - 1])) start--
  let end = caret
  while (end < value.length && !/\s/.test(value[end])) end++
  const head = value.slice(start, caret)
  if (!head) return null
  if (head[0] === '@') {
    const query = head.slice(1)
    return USER_QUERY.test(query) ? { kind: 'user', start, end, query } : null
  }
  if (head[0] === ':') {
    const query = head.slice(1)
    return query.length > 0 ? { kind: 'emote', start, end, query } : null
  }
  return { kind: 'word', start, end, query: head }
}

/** Case-insensitive: prefix matches first, then substring matches (each group keeps input order). */
function rankMatches<T>(items: Iterable<T>, query: string, keysOf: (item: T) => string[], limit: number): T[] {
  const q = query.toLowerCase()
  const prefix: T[] = []
  const contains: T[] = []
  for (const item of items) {
    const keys = keysOf(item).map((k) => k.toLowerCase())
    if (keys.some((k) => k.startsWith(q))) {
      prefix.push(item)
      if (prefix.length >= limit) break
    } else if (contains.length < limit && keys.some((k) => k.includes(q))) {
      contains.push(item)
    }
  }
  return [...prefix, ...contains].slice(0, limit)
}

/** Unique recent chatters, most recent first. */
export function recentChatters(chat: readonly ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>()
  const out: ChatMessage[] = []
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i]
    const login = m.userName.toLowerCase()
    if (!login || seen.has(login)) continue
    seen.add(login)
    out.push(m)
  }
  return out
}

/** Emotes sorted short → long, then alphabetically, so the most likely match ranks first. */
export function sortedEmotes(map: Record<string, EmoteInfo>): EmoteInfo[] {
  return Object.values(map).sort((a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name))
}

export function suggestUsers(chatters: readonly ChatMessage[], query: string): Suggestion[] {
  return rankMatches(chatters, query, (m) => [m.userName, m.userDisplayName], MAX_USER_SUGGESTIONS).map((m) => ({
    kind: 'user',
    key: `u:${m.userName.toLowerCase()}`,
    login: m.userName,
    display: m.userDisplayName || m.userName,
    color: readableNameColor(m.color)
  }))
}

export function suggestEmotes(emotes: readonly EmoteInfo[], query: string, limit = MAX_EMOTE_SUGGESTIONS): Suggestion[] {
  return rankMatches(emotes, query, (e) => [e.name], limit).map((e) => ({
    kind: 'emote',
    key: `e:${e.name}`,
    name: e.name,
    url: e.url
  }))
}

export function suggestionText(s: Suggestion): string {
  return s.kind === 'user' ? `@${s.login}` : s.name
}

/**
 * Replaces `token` in `value` with the suggestion plus one trailing space.
 * Returns the new value and the caret position right after the inserted space.
 */
export function applySuggestion(
  value: string,
  token: Pick<ComposerToken, 'start' | 'end'>,
  s: Suggestion,
  maxLength: number
): { value: string; caret: number } {
  const before = value.slice(0, token.start)
  const after = value.slice(token.end)
  const text = suggestionText(s)
  const spaced = after.startsWith(' ') ? text : `${text} `
  const next = (before + spaced + after).slice(0, maxLength)
  return { value: next, caret: Math.min(next.length, before.length + text.length + 1) }
}

export function ChatAutocompleteList({
  id,
  suggestions,
  activeIndex,
  onHover,
  onPick
}: {
  id: string
  suggestions: readonly Suggestion[]
  activeIndex: number
  onHover: (index: number) => void
  onPick: (s: Suggestion) => void
}) {
  const listRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  return (
    <div
      ref={listRef}
      id={id}
      role="listbox"
      aria-label="Suggestions"
      className="absolute right-2 bottom-full left-2 z-30 mb-1 max-h-60 overflow-y-auto rounded-md border border-[#3a3a38] bg-[#161615] p-1 shadow-2xl select-none animate-in fade-in-0 slide-in-from-bottom-1"
    >
      {suggestions.map((s, i) => (
        <div
          key={s.key}
          id={`${id}-${i}`}
          data-index={i}
          role="option"
          aria-selected={i === activeIndex}
          onMouseDown={(e) => {
            // Keep focus (and the caret) in the composer.
            e.preventDefault()
            onPick(s)
          }}
          onMouseMove={() => i !== activeIndex && onHover(i)}
          className={cn(
            'flex h-7 cursor-pointer items-center gap-2 rounded-[5px] px-2 text-[12px]',
            i === activeIndex ? 'bg-[#2a2927] text-foreground' : 'text-foreground/85'
          )}
        >
          {s.kind === 'user' ? (
            <>
              <span className="min-w-0 truncate font-semibold" style={{ color: s.color }}>
                {s.display}
              </span>
              {s.display.toLowerCase() !== s.login.toLowerCase() && (
                <span className="min-w-0 truncate text-[11px] text-muted-foreground/70">@{s.login}</span>
              )}
            </>
          ) : (
            <>
              <img
                src={s.url}
                alt=""
                aria-hidden
                loading="lazy"
                decoding="async"
                draggable={false}
                className="size-5 shrink-0 object-contain"
              />
              <span className="min-w-0 truncate">{s.name}</span>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
