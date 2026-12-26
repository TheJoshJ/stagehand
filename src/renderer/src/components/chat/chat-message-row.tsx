import * as React from 'react'
import {
  IconArrowBackUp,
  IconAt,
  IconBan,
  IconCornerDownRight,
  IconCrownFilled,
  IconDiamondFilled,
  IconHistory,
  IconSparkles,
  IconSword,
  IconTag,
  IconTrash,
  IconUser,
  IconUserPlus,
  type Icon
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { formatClock, readableNameColor } from '@/lib/format'
import { hexToRgba, type ChatHighlightRule, type HighlightConditionType } from '@/lib/chat-highlights'
import { ChatItemTabIndex, ChatMessageContent, type ChatLinkHoverHandlers } from '@/components/chat/chat-message-content'
import { TwitchClipCards } from '@/components/chat/twitch-clip-card'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent } from '@/components/ui/popover'
import type { ChatBadge, ChatMessage, EmoteInfo } from '@shared/types'

export interface ChatModActions {
  onReply: (msg: ChatMessage) => void
  onDelete: (msg: ChatMessage) => Promise<boolean>
  onTimeout: (msg: ChatMessage, seconds: number) => Promise<boolean>
  onBan: (msg: ChatMessage) => Promise<boolean>
  onOpenUser: (msg: ChatMessage) => void
}

type RoleFlags = Pick<ChatMessage, 'isBroadcaster' | 'isMod' | 'isVip'>

/** Quiet inline role markers: broadcaster, mod, VIP only. Subscribers get nothing. */
function RoleGlyphs({ user, className }: { user: RoleFlags; className?: string }) {
  if (!user.isBroadcaster && !user.isMod && !user.isVip) return null
  return (
    <span className={cn('mr-1 inline-flex items-center gap-0.5 align-[-0.12em]', className)}>
      {user.isBroadcaster && (
        <IconCrownFilled aria-label="Broadcaster" className="size-[0.96em] text-[#f0b429]">
          <title>Broadcaster</title>
        </IconCrownFilled>
      )}
      {user.isMod && !user.isBroadcaster && (
        <IconSword aria-label="Moderator" className="size-[0.96em] text-[#3fbf6a]" stroke={2.25}>
          <title>Moderator</title>
        </IconSword>
      )}
      {user.isVip && (
        <IconDiamondFilled aria-label="VIP" className="size-[0.96em] text-[#e0609f]">
          <title>VIP</title>
        </IconDiamondFilled>
      )}
    </span>
  )
}

const TWITCH_BADGE_CDN = /^https:\/\/static-cdn\.jtvnw\.net\//i
/** Twitch badge image URLs end in /1 (18px), /2 (36px) or /3 (72px). */
const BADGE_SCALE_SUFFIX = /\/[123]$/

function badgeKey(badge: ChatBadge): string {
  return `${badge.id}/${badge.version ?? ''}`
}

/** Pick a larger CDN scale so badges stay sharp when scaled to the chat font and on HiDPI screens. */
function badgeSources(url: string): { src: string; srcSet?: string } {
  if (!BADGE_SCALE_SUFFIX.test(url)) return { src: url }
  const base = url.slice(0, -2)
  return { src: `${base}/2`, srcSet: `${base}/2 1x, ${base}/3 2x` }
}

function BadgeImage({ badge, onFail }: { badge: ChatBadge & { imageUrl: string }; onFail: (url: string) => void }) {
  const { src, srcSet } = badgeSources(badge.imageUrl)
  return (
    <img
      src={src}
      srcSet={srcSet}
      alt={badge.label}
      data-tooltip-title={badge.label}
      loading="lazy"
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => onFail(badge.imageUrl)}
      className="size-[1.15em] shrink-0 rounded-[2px] object-contain select-none"
    />
  )
}

/**
 * Real Twitch chat badges (broadcaster, mod, VIP, channel sub tiers, bits,
 * founder, prime, predictions…) in Twitch's own order. Falls back to the
 * quiet {@link RoleGlyphs} when no badge images are available (demo mode,
 * badges still loading, or every image failed).
 */
export function TwitchBadges({
  badges,
  user,
  className
}: {
  badges?: ChatBadge[]
  user?: RoleFlags
  className?: string
}) {
  const [failed, setFailed] = React.useState<ReadonlySet<string>>(() => new Set())
  const onFail = React.useCallback((url: string) => {
    setFailed((prev) => (prev.has(url) ? prev : new Set(prev).add(url)))
  }, [])

  const images = React.useMemo(
    () =>
      (badges ?? []).filter(
        (b): b is ChatBadge & { imageUrl: string } => !!b.imageUrl && TWITCH_BADGE_CDN.test(b.imageUrl)
      ),
    [badges]
  )
  const visible = failed.size ? images.filter((b) => !failed.has(b.imageUrl)) : images

  if (!visible.length) return user ? <RoleGlyphs user={user} className={className} /> : null

  return (
    <span className={cn('mr-1 inline-flex items-center gap-[3px] align-[-0.18em]', className)}>
      {visible.map((badge) => (
        <BadgeImage key={badgeKey(badge)} badge={badge} onFail={onFail} />
      ))}
    </span>
  )
}

const HIGHLIGHT_ICON: Partial<Record<HighlightConditionType, Icon>> = {
  first_message: IconSparkles,
  messages_under: IconUserPlus,
  returning_chatter: IconHistory,
  mentions_broadcaster: IconAt,
  keyword: IconTag,
  role_non_sub: IconUser
}

/** Why a row is tinted, for anyone the colour does not tell. VIPs and mods already carry a badge. */
function HighlightMark({ rule }: { rule: ChatHighlightRule }) {
  const MarkIcon = HIGHLIGHT_ICON[rule.condition]
  if (!MarkIcon) return null
  return (
    <span role="img" aria-label={rule.label} data-tooltip-title={rule.label} className="mr-1 inline-flex align-[-0.18em] text-muted-foreground">
      <MarkIcon aria-hidden className="size-[1.15em]" />
    </span>
  )
}

type ModStep =
  | { kind: 'delete'; label: string; color: string }
  | { kind: 'timeout'; label: string; color: string; seconds: number }
  | { kind: 'ban'; label: string; color: string }

const MOD_STEPS: readonly ModStep[] = [
  { kind: 'delete', label: 'Delete', color: '#a0626a' },
  { kind: 'timeout', label: '1m', color: '#f5b83d', seconds: 60 },
  { kind: 'timeout', label: '10m', color: '#f08a24', seconds: 600 },
  { kind: 'timeout', label: '1h', color: '#e0561b', seconds: 3600 },
  { kind: 'ban', label: 'Ban', color: '#c83232' }
]

const CANCEL_DX = -16
const CANCEL_DY = 48
const RAIL_RIGHT_PAD = 6
/** Below this a press on the handle is a click, which opens the menu. */
const DRAG_START_PX = 5

interface DragGeometry {
  pointerId: number
  startX: number
  startY: number
  rowLeft: number
  railLeft: number
  railWidth: number
}

interface DragView {
  /** Pointer x relative to the row. */
  x: number
  zone: number
  cancelled: boolean
}

function computeView(g: DragGeometry, clientX: number, clientY: number): DragView {
  const dx = clientX - g.startX
  const dy = clientY - g.startY
  const x = clientX - g.rowLeft
  const seg = g.railWidth / MOD_STEPS.length
  const zone = Math.min(MOD_STEPS.length - 1, Math.max(0, Math.floor((x - g.railLeft) / seg)))
  return { x, zone, cancelled: dx < CANCEL_DX || Math.abs(dy) > CANCEL_DY }
}

function dragHint(view: DragView, msg: ChatMessage): string {
  if (view.cancelled) return 'Cancelled'
  const step = MOD_STEPS[view.zone]
  if (step.kind === 'delete') return msg.deleted ? 'Already deleted — release does nothing' : 'Release: Delete message'
  if (step.kind === 'timeout') return `Release: Timeout ${step.label}`
  return `Release: BAN ${msg.userDisplayName || msg.userName}`
}

function ModRail({ geometry, view, msg }: { geometry: DragGeometry; view: DragView; msg: ChatMessage }) {
  const active = view.cancelled ? -1 : view.zone
  const activeStep = active >= 0 ? MOD_STEPS[active] : null
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute top-1/2 z-30 flex -translate-y-1/2 flex-col justify-center gap-[3px] rounded-md border border-strong bg-panel/97 px-1 py-1 shadow-[0_6px_24px_rgba(0,0,0,0.55)]"
      style={{ left: geometry.railLeft, width: geometry.railWidth, height: 'max(100%, 44px)' }}
    >
      <div className="relative flex h-[20px] gap-[3px]">
        {MOD_STEPS.map((step, i) => {
          const isActive = i === active
          const passed = active > i
          return (
            <div
              key={step.label}
              className={cn(
                'flex min-w-0 flex-1 items-center justify-center rounded-[3px] text-xs font-bold tracking-[0.06em] uppercase transition-[background-color,color,box-shadow] duration-75',
                !isActive && !passed && 'bg-raised text-[#6f6e68]'
              )}
              style={
                isActive
                  ? {
                      background: step.color,
                      color: i === 1 || i === 2 ? '#1a1206' : '#fff',
                      boxShadow: `0 0 0 1px ${step.color}, 0 0 14px ${step.color}88`
                    }
                  : passed
                    ? { background: `${step.color}2e`, color: `${step.color}` }
                    : undefined
              }
            >
              <span className="truncate px-0.5">{step.label}</span>
            </div>
          )
        })}
        {/* Live pointer marker */}
        <div
          className={cn('absolute -top-0.5 -bottom-0.5 w-[2px] rounded-[1px]', view.cancelled ? 'bg-[#6f6e68]' : 'bg-white')}
          style={{ left: Math.min(geometry.railWidth - 10, Math.max(0, view.x - geometry.railLeft - 5)) }}
        />
      </div>
      <div
        className={cn(
          'truncate px-0.5 text-xs leading-[15px] font-semibold',
          view.cancelled && 'text-muted-foreground'
        )}
        style={activeStep ? { color: activeStep.kind === 'delete' ? '#d9a3a9' : activeStep.color } : undefined}
      >
        {dragHint(view, msg)}
        {!view.cancelled && <span className="ml-1.5 font-normal text-muted-foreground/80">· Esc to cancel</span>}
      </div>
    </div>
  )
}

function useDragToModerate(
  rowRef: React.RefObject<HTMLDivElement | null>,
  msg: ChatMessage,
  actions: ChatModActions
) {
  const geoRef = React.useRef<DragGeometry | null>(null)
  const movedRef = React.useRef(false)
  const [geometry, setGeometry] = React.useState<DragGeometry | null>(null)
  const [view, setView] = React.useState<DragView | null>(null)

  const end = React.useCallback((target?: Element | null) => {
    const g = geoRef.current
    geoRef.current = null
    setGeometry(null)
    setView(null)
    if (g && target && target.hasPointerCapture?.(g.pointerId)) {
      try {
        target.releasePointerCapture(g.pointerId)
      } catch {
        // already released
      }
    }
  }, [])

  const handleRef = React.useRef<HTMLButtonElement>(null)

  // Escape cancels an in-flight drag; releasing afterwards does nothing.
  React.useEffect(() => {
    if (!geometry) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      end(handleRef.current)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [geometry, end])

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || !rowRef.current) return
    e.preventDefault()
    e.stopPropagation()
    const row = rowRef.current.getBoundingClientRect()
    const handle = e.currentTarget.getBoundingClientRect()
    const railLeft = Math.max(0, handle.left - row.left)
    const g: DragGeometry = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      rowLeft: row.left,
      railLeft,
      railWidth: Math.max(160, row.width - railLeft - RAIL_RIGHT_PAD)
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    geoRef.current = g
    movedRef.current = false
  }

  const onPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = geoRef.current
    if (!g || e.pointerId !== g.pointerId) return
    if (!movedRef.current) {
      if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < DRAG_START_PX) return
      movedRef.current = true
      setGeometry(g)
    }
    const next = computeView(g, e.clientX, e.clientY)
    setView((prev) =>
      prev && prev.zone === next.zone && prev.cancelled === next.cancelled && Math.abs(prev.x - next.x) < 1 ? prev : next
    )
  }

  const onPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = geoRef.current
    if (!g || e.pointerId !== g.pointerId) return
    const final = computeView(g, e.clientX, e.clientY)
    end(e.currentTarget)
    // A plain click is the first step of the drag: delete.
    if (!movedRef.current) {
      if (!msg.deleted) void actions.onDelete(msg)
      return
    }
    if (final.cancelled) return
    const step = MOD_STEPS[final.zone]
    if (step.kind === 'delete') {
      if (!msg.deleted) void actions.onDelete(msg)
    } else if (step.kind === 'timeout') {
      void actions.onTimeout(msg, step.seconds)
    } else {
      void actions.onBan(msg)
    }
  }

  const onPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const g = geoRef.current
    if (!g || e.pointerId !== g.pointerId) return
    end(e.currentTarget)
  }

  return {
    handleRef,
    dragging: geometry !== null,
    geometry,
    view,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }
  }
}

/** Every moderation action for one message, by name; the same set the handle offers as a drag. */
function ModerateMenu({
  msg,
  actions,
  anchor,
  onClose
}: {
  msg: ChatMessage
  actions: ChatModActions
  anchor: React.RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const [banArmed, setBanArmed] = React.useState(false)
  const name = msg.userDisplayName || msg.userName
  const act = (fn: () => unknown) => {
    onClose()
    void fn()
  }
  return (
    <Popover open onOpenChange={(open) => !open && onClose()}>
      <PopoverContent anchor={anchor} align="start" className="flex w-56 flex-col gap-2 p-2 text-xs" aria-label={`Actions for ${name}`}>
        <Button variant="outline" size="sm" className="justify-start" onClick={() => act(() => actions.onReply(msg))}>
          <IconArrowBackUp />
          Reply
        </Button>
        <Button variant="outline" size="sm" className="justify-start" disabled={msg.deleted} onClick={() => act(() => actions.onDelete(msg))}>
          <IconTrash className="text-danger" />
          {msg.deleted ? 'Message deleted' : 'Delete message'}
        </Button>
        <div role="group" aria-label={`Time out ${name}`} className="flex items-center gap-1.5">
          <span className="flex-1 pl-1 text-muted-foreground">Time out</span>
          {MOD_STEPS.map(
            (step) =>
              step.kind === 'timeout' && (
                <Button key={step.label} variant="outline" size="sm" className="w-10 px-0" onClick={() => act(() => actions.onTimeout(msg, step.seconds))}>
                  {step.label}
                </Button>
              )
          )}
        </div>
        <Button
          variant={banArmed ? 'destructive' : 'outline'}
          size="sm"
          className="justify-start"
          onClick={() => (banArmed ? act(() => actions.onBan(msg)) : setBanArmed(true))}
        >
          <IconBan className="text-danger" />
          <span className="truncate">{banArmed ? `Confirm ban ${name}` : `Ban ${name}`}</span>
        </Button>
        <p className="border-t border-border px-1 pt-2 text-muted-foreground">Quicker: click the trash icon to delete, or drag it right.</p>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Shown on hover and for the keyboard, not on a row that merely took focus from a click.
 * Faded rather than removed, because an element that leaves the layout drops the focus it is about to get.
 */
const ROW_ACTION =
  'pointer-events-none flex size-6 items-center justify-center rounded-[4px] border border-strong bg-overlay text-foreground opacity-0 shadow-md transition-colors outline-none group-focus-visible:pointer-events-auto group-focus-visible:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 group-has-focus-visible:pointer-events-auto group-has-focus-visible:opacity-100 hover:bg-strong hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80'

export const ChatMessageRow = React.memo(function ChatMessageRow({
  msg,
  actions,
  isReplyTarget,
  tabStop = false,
  readOnly = false,
  canModerate: ownRoom = true,
  showTimestamp = false,
  timeMark = false,
  highlight = null,
  emoteMap,
  safeLinkViewer = false,
  linkHover
}: {
  msg: ChatMessage
  actions: ChatModActions
  isReplyTarget: boolean
  /** The one row Tab reaches; the list moves it with the arrow keys. */
  tabStop?: boolean
  /** Watching chat without OAuth: hide reply/mod tools entirely. */
  readOnly?: boolean
  /** Your own room: delete, time out and ban. */
  canModerate?: boolean
  showTimestamp?: boolean
  /** First message of a new five-minute block: draws a time divider above it. */
  timeMark?: boolean
  /** Matching highlight rule (tinted background + left edge). */
  highlight?: ChatHighlightRule | null
  /** 7TV emotes by exact name (pass the stable catalog record). */
  emoteMap?: Record<string, EmoteInfo>
  /** Left-click opens links in the Safe Link Viewer. */
  safeLinkViewer?: boolean
  /** Stable hover-preview callbacks for links. */
  linkHover?: ChatLinkHoverHandlers
}) {
  const rowRef = React.useRef<HTMLDivElement>(null)
  const nameColor = readableNameColor(msg.color)
  const canModerate = !readOnly && ownRoom && !msg.isBroadcaster
  const [menuOpen, setMenuOpen] = React.useState(false)
  const drag = useDragToModerate(rowRef, msg, actions)
  const displayName = msg.userDisplayName || msg.userName
  const tint = highlight && !msg.deleted && !isReplyTarget && !drag.dragging ? highlight : null

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const el = e.currentTarget
    // React also passes on keys from the row's own popover.
    if (!el.contains(e.target as Node) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const onRow = e.target === el
    if (onRow && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      if (canModerate) setMenuOpen(true)
      else if (!readOnly) actions.onReply(msg)
      else actions.onOpenUser(msg)
      return
    }
    // Left and right walk through what the row holds: name, links, actions.
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && !(e.key === 'Escape' && !onRow)) return
    e.preventDefault()
    e.stopPropagation()
    const stops = [el, ...[...el.querySelectorAll<HTMLElement>('a[href], button')].filter((b) => b.offsetParent)]
    const at = stops.indexOf(document.activeElement as HTMLElement)
    const next = e.key === 'Escape' ? 0 : at + (e.key === 'ArrowRight' ? 1 : -1)
    stops[Math.max(0, Math.min(stops.length - 1, next))].focus()
  }

  const row = (
    <div
      ref={rowRef}
      role="article"
      data-message-id={msg.id}
      tabIndex={tabStop ? 0 : -1}
      aria-label={`${tint ? `${tint.label}. ` : ''}${displayName}${msg.replyTo ? `, replying to ${msg.replyTo.parentUserDisplayName}` : ''}${msg.deleted ? ', deleted' : ''}: ${msg.text}`}
      onKeyDown={onKeyDown}
      title={`Sent ${formatClock(msg.timestamp)}`}
      // Beside the pane, and only once the pointer rests: reading along never raises it.
      data-tooltip-side="left"
      data-tooltip-delay="1200"
      onContextMenu={(e) => {
        if (!canModerate) return
        e.preventDefault()
        setMenuOpen(true)
      }}
      className={cn(
        'group relative min-h-6 py-[0.24em] leading-[1.45] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset',
        // No action ever covers text: delete has the left gutter, and the first line stops short of Reply.
        'pr-3',
        readOnly || !ownRoom ? 'pl-3' : 'pl-[30px]',
        tint
          ? cn('border-l-2 hover:shadow-[inset_0_0_0_999px_rgba(255,255,255,0.03)]', readOnly || !ownRoom ? 'pl-[10px]' : 'pl-[28px]')
          : 'hover:bg-hover/80',
        menuOpen && 'bg-hover/80',
        isReplyTarget && 'bg-sky-400/[0.08]',
        drag.dragging && 'z-20 bg-raised select-none'
      )}
      style={tint ? { background: hexToRgba(tint.color, tint.opacity), borderLeftColor: tint.color } : undefined}
    >
      {msg.replyTo && (
        <div className={cn('flex min-w-0 items-center gap-1 pb-px text-[round(max(12px,0.84em),1px)] text-muted-foreground', !readOnly && 'pr-[26px]')}>
          <IconCornerDownRight className="size-[1.15em] shrink-0" />
          <span className="shrink-0">Replying to</span>
          <span className="min-w-0 truncate">
            <span className="font-semibold">@{msg.replyTo.parentUserDisplayName}</span>: {msg.replyTo.parentMessageBody}
          </span>
        </div>
      )}
      <div className="break-words">
        {!readOnly && !msg.replyTo && <span aria-hidden className="float-right h-[1em] w-[26px]" />}
        {showTimestamp && (
          <span className="mr-2 text-[round(max(12px,0.84em),1px)] text-muted-foreground tabular-nums">
            {formatClock(msg.timestamp)}
          </span>
        )}
        {tint && <HighlightMark rule={tint} />}
        <TwitchBadges badges={msg.badges} user={msg} />
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation()
            actions.onOpenUser(msg)
          }}
          title={`View ${displayName}`}
          className="-my-[3px] inline-block max-w-[calc(100%-26px-0.6em)] min-w-6 cursor-pointer truncate rounded-[3px] py-[3px] text-left align-bottom font-semibold text-muted-foreground decoration-current/60 underline-offset-2 outline-none hover:underline focus-visible:ring-1 focus-visible:ring-ring"
          style={{ color: msg.deleted ? undefined : nameColor }}
        >
          {displayName}
        </button>
        <span className="text-muted-foreground/80">: </span>
        {msg.deleted ? (
          <span className={cn('text-muted-foreground line-through decoration-muted-foreground/60', !drag.dragging && 'select-text')}>
            <ChatMessageContent
              text={msg.text}
              twitchEmotes={msg.twitchEmotes}
              emoteMap={emoteMap}
              safeLinkViewer={safeLinkViewer}
              hover={linkHover}
            />
            <span className="ml-1.5 inline-block text-[round(max(12px,0.84em),1px)] no-underline">Deleted</span>
          </span>
        ) : (
          <span className={cn('text-foreground/95', !drag.dragging && 'select-text')}>
            <ChatMessageContent
              text={msg.text}
              twitchEmotes={msg.twitchEmotes}
              emoteMap={emoteMap}
              safeLinkViewer={safeLinkViewer}
              hover={linkHover}
            />
          </span>
        )}
      </div>
      {!msg.deleted && <TwitchClipCards text={msg.text} safeLinkViewer={safeLinkViewer} />}

      {/* Left gutter: click to delete, or drag right through the timeouts to a ban. Enter opens the menu. */}
      {canModerate && (
        <button
          ref={drag.handleRef}
          type="button"
          tabIndex={-1}
          aria-label={msg.deleted ? `Moderate ${displayName}` : `Delete message from ${displayName}`}
          aria-description="Drag right to time out or ban. Enter opens every action."
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          data-tooltip-title={msg.deleted ? 'Drag right to time out or ban' : 'Click to delete, drag right to time out or ban'}
          {...drag.handlers}
          onClick={(e) => {
            // Pointer clicks delete on pointerup; the keyboard and assistive tech get every action by name.
            if (e.detail === 0) setMenuOpen(true)
          }}
          className={cn(ROW_ACTION, 'absolute top-0.5 left-[3px] z-10 touch-none hover:text-danger', tint && 'left-px', drag.dragging && 'pointer-events-auto cursor-grabbing bg-strong text-danger opacity-100', menuOpen && 'pointer-events-auto bg-strong text-foreground opacity-100')}
        >
          <IconTrash className="size-3.5" />
        </button>
      )}
      {menuOpen && <ModerateMenu msg={msg} actions={actions} anchor={drag.handleRef} onClose={() => setMenuOpen(false)} />}

      {!readOnly && !drag.dragging && (
        // At the end of the first line, clear of the scrollbar.
        <button
          type="button"
          tabIndex={-1}
          aria-label="Reply"
          data-tooltip-title="Reply"
          onClick={(e) => {
            e.stopPropagation()
            actions.onReply(msg)
          }}
          className={cn(ROW_ACTION, 'absolute top-0.5 right-2 z-10')}
        >
          <IconArrowBackUp className="size-3.5" />
        </button>
      )}

      {drag.geometry && drag.view && <ModRail geometry={drag.geometry} view={drag.view} msg={msg} />}
    </div>
  )
  const item = <ChatItemTabIndex value={-1}>{row}</ChatItemTabIndex>
  if (!timeMark) return item
  return (
    <>
      <div aria-hidden className={cn('flex h-7 items-end gap-2 pr-3 pb-0.5 text-xs text-muted-foreground tabular-nums select-none', readOnly || !ownRoom ? 'pl-3' : 'pl-[30px]')}>
        {formatClock(msg.timestamp)}
        <span className="mb-[9px] h-px flex-1 bg-border" />
      </div>
      {item}
    </>
  )
})
