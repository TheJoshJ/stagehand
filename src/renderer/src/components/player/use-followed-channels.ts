import * as React from 'react'

import { parseTwitchLogin } from '@shared/twitch'
import type { TwitchFollowedChannel, TwitchFollowedDirectory } from '@shared/types'
import { formatCompact } from '@/lib/format'
import { useDashboard } from '@/state/dashboard'

/** Re-fetch the directory on shelf open when the last fetch is older than this. */
export const STALE_MS = 60_000
/** Quiet background refresh while the panel is mounted. */
const POLL_MS = 90_000
/** Debounce for the Twitch-wide live channel search. */
const SEARCH_DEBOUNCE_MS = 250

export const EXPLICIT_LOGIN_RE = /^(?:[@#]|(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/)/i

/** `#TheRsGuy`, `@thersguy`, `twitch.tv/thersguy` → `thersguy`; `null` when not a valid login. */
export function normalizeLogin(raw: string | null | undefined): string | null {
  if (!raw) return null
  let v = raw.trim().toLowerCase()
  const url = /^(?:https?:\/\/)?(?:www\.|m\.)?twitch\.tv\/([^/?#\s]+)/.exec(v)
  if (url) v = url[1]
  return parseTwitchLogin(v)
}

export function formatViewers(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return ''
  return formatCompact(n).toLowerCase()
}

export function byViewers(a: TwitchFollowedChannel, b: TwitchFollowedChannel): number {
  return (b.viewerCount ?? 0) - (a.viewerCount ?? 0)
}

export function byName(a: TwitchFollowedChannel, b: TwitchFollowedChannel): number {
  return a.broadcasterName.localeCompare(b.broadcasterName, undefined, { sensitivity: 'base' })
}

/** Subs first, then by viewers (live) / name (offline). */
export function bySubThen(tiebreak: (a: TwitchFollowedChannel, b: TwitchFollowedChannel) => number) {
  return (a: TwitchFollowedChannel, b: TwitchFollowedChannel) =>
    Number(b.isSubscribed) - Number(a.isSubscribed) || tiebreak(a, b)
}

export function matchesChannel(c: TwitchFollowedChannel, q: string): boolean {
  if (!q) return true
  return [c.broadcasterLogin, c.broadcasterName, c.categoryName ?? '', c.title ?? ''].some((s) =>
    s.toLowerCase().includes(q)
  )
}

export const loginOf = (c: TwitchFollowedChannel): string => c.broadcasterLogin.toLowerCase()

export interface RailItem {
  login: string
  name: string
  avatar?: string
  live: boolean
  subscribed: boolean
  giftSub?: boolean
  viewers?: number
  category?: string
  title?: string
  /** Your own (or the configured watch) channel. */
  primary?: 'own' | 'watch'
  /** Came from the Twitch-wide search (no viewer count / title). */
  discovered?: boolean
  /** Synthetic "Watch #login" chip for a typed login not in any result. */
  tuneIn?: boolean
}

export function toRailItem(c: TwitchFollowedChannel, discovered = false): RailItem {
  return {
    login: loginOf(c),
    name: c.broadcasterName || c.broadcasterLogin,
    avatar: c.profileImageUrl,
    live: c.isLive,
    subscribed: c.isSubscribed,
    giftSub: c.isGiftSub,
    viewers: c.isLive ? c.viewerCount : undefined,
    category: c.isLive ? c.categoryName || undefined : undefined,
    title: c.isLive ? c.title || undefined : undefined,
    discovered
  }
}

export function useFollowedDirectory() {
  const { auth } = useDashboard()
  const [directory, setDirectory] = React.useState<TwitchFollowedDirectory | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const seq = React.useRef(0)

  const refresh = React.useCallback(async (force = false) => {
    const api = window.stagehand.twitch
    if (typeof api.getFollowedChannels !== 'function') return
    const id = ++seq.current
    setLoading(true)
    try {
      const res = await api.getFollowedChannels(force)
      if (id !== seq.current) return
      if (res.ok && res.data) {
        setDirectory(res.data)
        setError(null)
      } else {
        setError(res.error ?? 'Could not load followed channels')
      }
    } catch (err) {
      if (id === seq.current) setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, [])

  // On mount, and whenever the signed-in account / mode changes.
  React.useEffect(() => {
    void refresh(false)
  }, [refresh, auth.status, auth.mode, auth.broadcaster?.id])

  React.useEffect(() => {
    const timer = setInterval(() => void refresh(false), POLL_MS)
    return () => clearInterval(timer)
  }, [refresh])

  return { directory, loading, error, refresh }
}

/**
 * Debounced Twitch-wide live channel search. While a new query is in flight the
 * previous results stay visible when they still literally match, so the rail
 * doesn't flicker on every keystroke.
 */
export function useLiveSearch(term: string) {
  const supported = typeof window.stagehand.twitch.searchChannels === 'function'
  const enabled = supported && term.length >= 2
  const [state, setState] = React.useState<{ term: string; results: TwitchFollowedChannel[] } | null>(null)

  React.useEffect(() => {
    if (!enabled) return
    let cancelled = false
    const timer = setTimeout(() => {
      window.stagehand.twitch
        .searchChannels(term, true)
        .then((res) => {
          if (!cancelled) setState({ term, results: Array.isArray(res) ? res : [] })
        })
        .catch(() => {
          if (!cancelled) setState({ term, results: [] })
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [term, enabled])

  if (!enabled || !state) return { results: [] as TwitchFollowedChannel[], searching: enabled }
  if (state.term === term) return { results: state.results, searching: false }
  const stale = state.results.filter(
    (c) => c.broadcasterLogin.toLowerCase().includes(term) || c.broadcasterName.toLowerCase().includes(term)
  )
  return { results: stale, searching: true }
}
