import * as React from 'react'
import {
  IconAlertTriangle,
  IconMessage,
  IconMessageOff,
  IconPlayerPlayFilled,
  IconRefresh,
  IconSearch,
  IconX
} from '@tabler/icons-react'

import { parseTwitchLogin } from '@shared/twitch'
import type { TwitchFollowedDirectory } from '@shared/types'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
  byName,
  bySubThen,
  byViewers,
  EXPLICIT_LOGIN_RE,
  formatViewers,
  loginOf,
  matchesChannel,
  normalizeLogin,
  toRailItem,
  useLiveSearch,
  type RailItem
} from '@/components/player/use-followed-channels'

interface ShelfNotice {
  label: string
  desc: string
  action: () => void
  tone: 'warn' | 'quiet'
}

export function ChannelShelf({
  id,
  active,
  activeChannel,
  primary,
  directory,
  loading,
  error,
  signedIn,
  syncChat,
  onSyncChatChange,
  onRefresh,
  onSelect,
  onOpenChat,
  onOpenSettings,
  onClose
}: {
  id: string
  active: boolean
  activeChannel: string | null
  primary: RailItem | null
  directory: TwitchFollowedDirectory | null
  loading: boolean
  error: string | null
  signedIn: boolean
  syncChat: boolean
  onSyncChatChange: (v: boolean) => void
  onRefresh: () => void
  onSelect: (login: string) => void
  onOpenChat: (login: string) => void
  onOpenSettings: () => void
  onClose?: () => void
}) {
  const [query, setQuery] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  const railRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    if (active) inputRef.current?.focus({ preventScroll: true })
  }, [active])

  // A pasted URL / @login / #login searches by that login; plain text searches as typed.
  const raw = query.trim()
  const typedLogin = normalizeLogin(raw)
  const explicit = typedLogin !== null && EXPLICIT_LOGIN_RE.test(raw)
  const term = explicit && typedLogin ? typedLogin : raw.toLowerCase()
  const loginTerm = parseTwitchLogin(term) === term ? term : null
  const { results: remote, searching } = useLiveSearch(term)

  const channels = React.useMemo(() => directory?.channels ?? [], [directory])

  const groups = React.useMemo<RailItem[][]>(() => {
    const follows = channels.filter((c) => loginOf(c) !== primary?.login)

    if (!term) {
      return [
        primary ? [primary] : [],
        follows.filter((c) => c.isLive && c.isSubscribed).sort(byViewers).map((c) => toRailItem(c)),
        follows.filter((c) => c.isLive && !c.isSubscribed).sort(byViewers).map((c) => toRailItem(c)),
        follows.filter((c) => !c.isLive).sort(bySubThen(byName)).map((c) => toRailItem(c))
      ]
    }

    const followByLogin = new Map(channels.map((c) => [loginOf(c), c]))
    const primaryMatch =
      primary !== null && (primary.login.includes(term) || primary.name.toLowerCase().includes(term))
    const matched = follows.filter((c) => matchesChannel(c, term))
    const matchedLogins = new Set(matched.map(loginOf))
    // Twitch's search is fuzzy: a follow it surfaces that the local filter missed still counts as a follow.
    for (const r of remote) {
      const f = followByLogin.get(loginOf(r))
      if (f && !matchedLogins.has(loginOf(f)) && loginOf(f) !== primary?.login) {
        matched.push(f)
        matchedLogins.add(loginOf(f))
      }
    }
    const seen = new Set<string>([...followByLogin.keys(), ...(primary ? [primary.login] : [])])
    const discovered: RailItem[] = []
    for (const r of remote) {
      const login = loginOf(r)
      if (seen.has(login)) continue
      seen.add(login)
      discovered.push(toRailItem(r, true))
    }

    const live = [
      ...(primaryMatch && primary?.live ? [primary] : []),
      ...matched.filter((c) => c.isLive).sort(bySubThen(byViewers)).map((c) => toRailItem(c))
    ]
    const offline = [
      ...(primaryMatch && primary && !primary.live ? [primary] : []),
      ...matched.filter((c) => !c.isLive).sort(bySubThen(byName)).map((c) => toRailItem(c))
    ]
    let result = [live, discovered.sort((a, b) => Number(b.live) - Number(a.live)), offline]

    // An exact login match always leads (and is what Enter tunes into).
    if (loginTerm) {
      const exact = result.flat().find((i) => i.login === loginTerm)
      if (exact) result = [[exact], ...result.map((g) => g.filter((i) => i !== exact))]
    }
    return result
  }, [channels, primary, term, remote, loginTerm])

  const flat = groups.flat()
  const exactHit = loginTerm !== null && flat.some((i) => i.login === loginTerm)
  const enterLogin = !term
    ? null
    : exactHit
      ? loginTerm
      : explicit
        ? loginTerm
        : (flat[0]?.login ?? loginTerm)
  const tuneIn: RailItem | null =
    loginTerm && !exactHit
      ? { login: loginTerm, name: `#${loginTerm}`, live: false, subscribed: false, tuneIn: true }
      : null
  // The "Watch #login" chip leads when it's the Enter target, otherwise trails the results.
  const rendered: RailItem[][] = tuneIn
    ? enterLogin === tuneIn.login
      ? [[tuneIn], ...groups]
      : [...groups, [tuneIn]]
    : groups
  const nonEmpty = rendered.filter((g) => g.length > 0)

  const submit = () => {
    if (enterLogin) onSelect(enterLogin)
    else if (term) toast.error('Invalid channel', 'Enter a valid Twitch username.')
  }

  // Vertical wheel scrolls the rail sideways (non-passive so the page doesn't scroll too).
  React.useEffect(() => {
    const el = railRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // New query → back to the start; no query → bring the playing channel into view.
  const hasDirectory = directory !== null
  React.useLayoutEffect(() => {
    const rail = railRef.current
    if (!rail) return
    if (term) {
      rail.scrollLeft = 0
      return
    }
    const current = rail.querySelector<HTMLElement>('[aria-current="true"]')
    if (current) rail.scrollLeft = current.offsetLeft - rail.clientWidth / 2 + current.offsetWidth / 2
  }, [term, hasDirectory])

  const railButtons = () =>
    Array.from(railRef.current?.querySelectorAll<HTMLButtonElement>('button[data-rail-item]') ?? [])

  const onRailKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      inputRef.current?.focus()
      return
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    const items = railButtons()
    if (items.length === 0) return
    const idx = items.indexOf(document.activeElement as HTMLButtonElement)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : Math.max(0, Math.min(items.length - 1, idx + (e.key === 'ArrowRight' ? 1 : -1)))
    e.preventDefault()
    items[next]?.focus()
  }

  const notice: ShelfNotice | null = !signedIn
    ? {
        label: 'Sign in to load follows',
        desc: 'Connect Twitch in Settings to see your live follows & subs here. You can still search any live channel.',
        action: onOpenSettings,
        tone: 'warn'
      }
    : directory?.missingFollowsScope
      ? {
          label: 'Reconnect Twitch to load follows',
          desc: 'Stagehand needs the follows permission to list your followed channels.',
          action: onOpenSettings,
          tone: 'warn'
        }
      : error && !directory
        ? { label: 'Couldn’t load follows', desc: error, action: onRefresh, tone: 'warn' }
        : directory?.missingSubsScope
          ? {
              label: 'Reconnect for subs',
              desc: 'Reconnect Twitch in Settings to highlight the channels you’re subscribed to.',
              action: onOpenSettings,
              tone: 'quiet'
            }
          : null

  return (
    <div
      id={id}
      className="@container shrink-0 border-b border-[#1f1f1e] bg-[#0c0c0b] select-none"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        if (query) {
          e.preventDefault()
          e.stopPropagation()
          setQuery('')
          inputRef.current?.focus()
        } else if (onClose) {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex h-9 items-center gap-1.5 pt-1 pr-1.5 pl-2">
        <div className="relative min-w-0 flex-1">
          {searching ? (
            <Spinner className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
          ) : (
            <IconSearch className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
          )}
          <input
            ref={inputRef}
            value={query}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              } else if (e.key === 'ArrowDown') {
                const items = railButtons()
                const target = items.find((b) => b.dataset.railItem === enterLogin) ?? items[0]
                if (target) {
                  e.preventDefault()
                  target.focus()
                }
              }
            }}
            aria-label="Search live channels or enter a Twitch username"
            placeholder="Search live channels or enter username…"
            className={cn(
              'h-7 w-full min-w-0 rounded-[5px] border border-[#222220] bg-[#111110] pl-7 text-[12px] text-foreground select-text',
              'transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground/50',
              'hover:border-[#2e2e2c] focus-visible:border-[#4a4945] focus-visible:ring-2 focus-visible:ring-ring/25',
              query ? 'pr-7' : 'pr-2.5'
            )}
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              data-tooltip-title="Clear"
              data-tooltip-hint="Esc"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground/70 transition-colors outline-none hover:bg-[#232321] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              <IconX className="size-3" />
            </button>
          )}
        </div>

        {notice && (
          <button
            type="button"
            onClick={notice.action}
            aria-label={notice.label}
            data-tooltip-title={notice.label}
            data-tooltip-desc={notice.desc}
            className={cn(
              'h-6 shrink-0 items-center gap-1 rounded-[4px] px-1.5 text-[11px] transition-colors outline-none',
              'hover:bg-[#1a1a19] focus-visible:ring-1 focus-visible:ring-ring',
              notice.tone === 'warn'
                ? 'flex text-[#d9a75f] hover:text-[#ecc07a]'
                : 'hidden text-muted-foreground/60 hover:text-foreground @[560px]:flex'
            )}
          >
            {notice.tone === 'warn' && <IconAlertTriangle className="size-3 shrink-0" />}
            <span className="hidden underline decoration-dotted underline-offset-2 @[480px]:inline">
              {notice.label}
            </span>
          </button>
        )}

        <button
          type="button"
          aria-pressed={syncChat}
          aria-label="Sync chat"
          onClick={() => onSyncChatChange(!syncChat)}
          data-tooltip-title={syncChat ? 'Sync chat · On' : 'Sync chat · Off'}
          data-tooltip-desc="Open the streamer’s chat tab whenever you switch channels"
          data-tooltip-hint="Click to toggle"
          className={cn(
            'flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-[11px] transition-colors outline-none',
            'focus-visible:ring-2 focus-visible:ring-ring/40',
            syncChat
              ? 'border-[#34332f] bg-[#1a1a19] text-foreground/90 hover:border-[#45443f]'
              : 'border-[#222220] text-muted-foreground/65 hover:border-[#2e2e2c] hover:text-foreground'
          )}
        >
          {syncChat ? <IconMessage className="size-3" /> : <IconMessageOff className="size-3" />}
          <span className="hidden @[400px]:inline">Sync chat</span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Refresh channels"
          data-tooltip-title="Refresh channels"
          data-tooltip-desc="Reload your follows and who’s live"
          disabled={loading}
          onClick={onRefresh}
        >
          <IconRefresh className={cn(loading && 'animate-spin')} />
        </Button>
      </div>

      <div
        ref={railRef}
        role="group"
        aria-label={term ? 'Search results' : 'Channels'}
        onKeyDown={onRailKeyDown}
        className={cn(
          'relative flex h-[68px] items-start overflow-x-auto overflow-y-hidden overscroll-x-contain px-1.5 pt-[3px]',
          '[&::-webkit-scrollbar]:h-1 [&::-webkit-scrollbar-thumb]:bg-[#242422] hover:[&::-webkit-scrollbar-thumb]:bg-[#33332f]'
        )}
      >
        {nonEmpty.length === 0 ? (
          <div className="flex h-[59px] w-full items-center justify-center gap-2 px-3 text-center text-[11.5px] text-muted-foreground/80">
            {term && searching ? (
              <>
                <Spinner className="size-3" />
                <span className="truncate">Searching Twitch for “{raw}”…</span>
              </>
            ) : term ? (
              <span className="truncate">No live channels match “{raw}”.</span>
            ) : loading && !directory ? (
              <>
                <Spinner className="size-3" />
                <span>Loading your follows…</span>
              </>
            ) : !signedIn || directory?.missingFollowsScope ? (
              <span>Search above to watch any live channel on Twitch.</span>
            ) : (
              <span>No followed channels yet — search above to find someone live.</span>
            )}
          </div>
        ) : (
          nonEmpty.map((group, gi) => (
            <React.Fragment key={`${gi}:${group[0]?.login}`}>
              {gi > 0 && <span aria-hidden className="mx-1 mt-[7px] h-7 w-px shrink-0 bg-[#262624]" />}
              {group.map((item) => (
                <RailAvatar
                  key={item.tuneIn ? `tune:${item.login}` : item.login}
                  item={item}
                  playing={!item.tuneIn && activeChannel === item.login}
                  enterTarget={enterLogin === item.login}
                  onSelect={onSelect}
                  onOpenChat={onOpenChat}
                />
              ))}
            </React.Fragment>
          ))
        )}
        {term && searching && nonEmpty.length > 0 && (
          <span className="flex h-[59px] w-10 shrink-0 items-center justify-center" aria-label="Searching Twitch">
            <Spinner className="size-3 text-muted-foreground/50" />
          </span>
        )}
      </div>
    </div>
  )
}

export function hueOf(login: string): number {
  let h = 0
  for (let i = 0; i < login.length; i++) h = (h * 31 + login.charCodeAt(i)) >>> 0
  return h % 360
}

export function ChannelAvatar({ src, name, login }: { src?: string; name: string; login: string }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [src])

  if (src && !failed) {
    return (
      <img
        src={src}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-9 rounded-full bg-[#1a1a19] object-cover"
      />
    )
  }
  const hue = hueOf(login)
  const initial = (name.replace(/^#/, '').match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()
  return (
    <span
      aria-hidden
      className="flex size-9 items-center justify-center rounded-full font-display text-[13px] font-medium"
      style={{ backgroundColor: `hsl(${hue} 16% 16%)`, color: `hsl(${hue} 30% 74%)` }}
    >
      {initial}
    </span>
  )
}

export function RailAvatar({
  item,
  playing,
  enterTarget,
  onSelect,
  onOpenChat
}: {
  item: RailItem
  playing: boolean
  enterTarget: boolean
  onSelect: (login: string) => void
  onOpenChat: (login: string) => void
}) {
  const dimmed = !item.live && !item.tuneIn && !playing

  const tooltipTitle = item.tuneIn
    ? `Watch #${item.login}`
    : `${item.name}${item.subscribed ? ' ★' : ''}${item.primary === 'own' ? ' · You' : ''}`
  const tooltipDesc = item.tuneIn
    ? 'Tune into this channel directly'
    : item.live
      ? item.viewers !== undefined
        ? `${item.category ? `${item.category} · ` : ''}${formatViewers(item.viewers)} viewers${item.title ? ` — ${item.title}` : ''}`
        : `${item.category ? `${item.category} · ` : ''}Live on Twitch${item.title ? ` — ${item.title}` : ''}`
      : item.primary === 'own'
        ? 'Your channel · Offline'
        : 'Offline'
  const label = item.tuneIn ? `Watch #${item.login}` : `${item.name}${item.live ? ', live' : ', offline'}`

  return (
    <button
      type="button"
      data-rail-item={item.login}
      aria-label={label}
      aria-current={playing ? 'true' : undefined}
      data-tooltip-title={tooltipTitle}
      data-tooltip-desc={tooltipDesc}
      data-tooltip-hint={
        item.tuneIn
          ? enterTarget
            ? 'Click or press Enter · Middle-click to open chat'
            : 'Click to watch · Middle-click to open chat'
          : playing
            ? 'Now playing · Middle-click to open chat'
            : 'Click to watch · Middle-click to open chat'
      }
      data-tooltip-side="bottom"
      onClick={() => onSelect(item.login)}
      onMouseDown={(e) => {
        // Suppress Chromium's middle-click autoscroll.
        if (e.button === 1) e.preventDefault()
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return
        e.preventDefault()
        onOpenChat(item.login)
      }}
      className={cn(
        'group flex w-[60px] shrink-0 flex-col items-center gap-[3px] rounded-[6px] py-[3px] transition-[background-color,opacity] outline-none',
        'hover:bg-[#151514] focus-visible:bg-[#151514] focus-visible:ring-1 focus-visible:ring-[#4a4945]',
        enterTarget && 'bg-[#141413]',
        dimmed && 'opacity-45 hover:opacity-85 focus-visible:opacity-100'
      )}
    >
      <span
        className={cn(
          'relative flex size-9 shrink-0 rounded-full transition-shadow',
          playing
            ? 'ring-2 ring-[#faf9f5] ring-offset-1 ring-offset-[#0c0c0b]'
            : item.subscribed
              ? 'ring-1 ring-amber-400/55 ring-offset-1 ring-offset-[#0c0c0b]'
              : !item.tuneIn && 'group-hover:ring-1 group-hover:ring-[#3a3937] group-hover:ring-offset-1 group-hover:ring-offset-[#0c0c0b]'
        )}
      >
        {item.tuneIn ? (
          <span className="flex size-9 items-center justify-center rounded-full border border-dashed border-[#3a3937] text-muted-foreground transition-colors group-hover:border-[#5a5953] group-hover:text-foreground">
            <IconPlayerPlayFilled className="size-3.5" />
          </span>
        ) : (
          <span className={cn('flex size-9 overflow-hidden rounded-full', dimmed && 'grayscale')}>
            <ChannelAvatar src={item.avatar} name={item.name} login={item.login} />
          </span>
        )}
        {item.live && (
          <span
            aria-hidden
            className="absolute right-[-1px] bottom-[-1px] size-2.5 rounded-full bg-primary ring-2 ring-[#0c0c0b]"
          />
        )}
      </span>
      <span
        className={cn(
          'block h-[14px] max-w-[56px] truncate text-[10.5px] leading-[14px]',
          playing ? 'font-medium text-foreground' : 'text-muted-foreground group-hover:text-foreground/90'
        )}
      >
        {item.name}
      </span>
    </button>
  )
}
