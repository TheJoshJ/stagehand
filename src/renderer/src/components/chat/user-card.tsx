import * as React from 'react'
import { IconBan, IconSpeakerphone, IconTrash } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import {
  formatAge,
  formatClock,
  formatDateShort,
  formatDateTime,
  formatDurationShort,
  formatNumber,
  readableNameColor
} from '@/lib/format'
import { connectionView } from '@/lib/connection'
import { EVENT_ICON, eventTintVars } from '@/lib/event-colors'
import { useDashboard } from '@/state/dashboard'
import { useShell, type SelectedUser } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { TwitchBadges } from '@/components/chat/chat-message-row'
import { ChatMessageContent } from '@/components/chat/chat-message-content'
import { useLinkHoverPreview } from '@/components/chat/link-preview-card'
import type { ChatMessage, StreamEvent, UserCardData } from '@shared/types'

export type UserCardTarget = SelectedUser

const TIMEOUTS = [60, 600, 3600, 86_400] as const

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function Avatar({ url, name, color }: { url?: string; name: string; color: string }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [url])
  if (url && !failed) {
    return (
      <img
        src={url}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="size-11 shrink-0 rounded-full border border-[#2e2e2c] bg-[#1a1a19] object-cover"
      />
    )
  }
  return (
    <div
      aria-hidden
      className="flex size-11 shrink-0 items-center justify-center rounded-full font-display text-lg font-semibold"
      style={{ background: `${color}22`, color, boxShadow: `inset 0 0 0 1px ${color}55` }}
    >
      {(name.trim()[0] ?? '?').toUpperCase()}
    </div>
  )
}

/** Muted inline metadata items separated by a middle dot. */
function MetaLine({ items }: { items: Array<{ key: string; node: React.ReactNode; title?: string } | null | false> }) {
  const list = items.filter(Boolean) as Array<{ key: string; node: React.ReactNode; title?: string }>
  if (!list.length) return null
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
      {list.map((it, i) => (
        <React.Fragment key={it.key}>
          {i > 0 && <span className="text-muted-foreground/35">·</span>}
          <span title={it.title} className="whitespace-nowrap">
            {it.node}
          </span>
        </React.Fragment>
      ))}
    </div>
  )
}

function SectionLabel({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between px-3 pt-2.5 pb-1">
      <span className="text-[10px] font-semibold tracking-[0.1em] text-muted-foreground/70 uppercase">{children}</span>
      {right}
    </div>
  )
}

/**
 * Viewer card body for the dockable `'viewer'` tab: profile, moderation and
 * chat history for one chatter. The pane header supplies the tab label, the
 * close button and the Twitch profile link.
 */
export function UserCard({
  target,
  active = true,
  onClose
}: {
  target: UserCardTarget
  /** Only the visible viewer tab reacts to Escape. */
  active?: boolean
  onClose: () => void
}) {
  const { chat, auth, markChatDeleted, emotes } = useDashboard()
  const { openSettings, settingsOpen, addAppOpen, pluginsOpen, safeLinkViewer, linkPreviewMode, trustedPreviewHosts } =
    useShell()
  const historyWrapRef = React.useRef<HTMLDivElement>(null)
  const preview = useLinkHoverPreview(historyWrapRef, {
    mode: linkPreviewMode,
    trustedHosts: trustedPreviewHosts,
    safeLinkViewer
  })
  const readOnly = connectionView(auth).readOnly

  const [card, setCard] = React.useState<UserCardData | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [reason, setReason] = React.useState('')
  const [busy, setBusy] = React.useState<string | null>(null)
  const [banArmed, setBanArmed] = React.useState(false)
  const [localDeleted, setLocalDeleted] = React.useState<Set<string>>(() => new Set())
  const historyRef = React.useRef<HTMLDivElement>(null)
  const stickRef = React.useRef(true)
  const rootRef = React.useRef<HTMLDivElement>(null)

  // Messages from this user still in the live chat buffer (keeps history fresh).
  const liveMessages = React.useMemo(() => chat.filter((m) => m.userId === target.userId), [chat, target.userId])

  // Hydrate from backend whenever the inspected user changes.
  React.useEffect(() => {
    let cancelled = false
    setCard(null)
    setLoading(true)
    setLoadError(null)
    setReason('')
    setBanArmed(false)
    setLocalDeleted(new Set())
    stickRef.current = true
    window.stagehand.twitch
      .getUserCard(target.userId, target.userName)
      .then((c) => !cancelled && setCard(c))
      .catch((err) => !cancelled && setLoadError(errorText(err)))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [target.userId, target.userName])

  // Escape closes the card while its tab is visible (unless a dialog or other handler took it).
  React.useEffect(() => {
    if (!active || settingsOpen || addAppOpen || pluginsOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[data-slot="popover-content"]')) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, onClose, settingsOpen, addAppOpen, pluginsOpen])

  React.useEffect(() => {
    if (!banArmed) return
    const t = setTimeout(() => setBanArmed(false), 3000)
    return () => clearTimeout(t)
  }, [banArmed])

  // Merge backend history with live chat (live copy wins: it carries fresh deleted state).
  const messages = React.useMemo(() => {
    const byId = new Map<string, ChatMessage>()
    for (const m of card?.messages ?? []) byId.set(m.id, m)
    for (const m of liveMessages) byId.set(m.id, { ...byId.get(m.id), ...m, deleted: m.deleted || byId.get(m.id)?.deleted })
    return [...byId.values()]
      .map((m) => (localDeleted.has(m.id) && !m.deleted ? { ...m, deleted: true } : m))
      .sort((a, b) => a.timestamp - b.timestamp)
  }, [card, liveMessages, localDeleted])

  const lastId = messages[messages.length - 1]?.id
  React.useLayoutEffect(() => {
    const el = historyRef.current
    if (el && stickRef.current) el.scrollTop = el.scrollHeight
  }, [lastId, messages.length])

  const latest = liveMessages[liveMessages.length - 1]
  const displayName = card?.userDisplayName || target.userDisplayName || target.userName
  const login = card?.userName || target.userName
  const color = readableNameColor(card?.color || target.color || latest?.color)
  const isBroadcaster = card?.isBroadcaster ?? target.isBroadcaster ?? latest?.isBroadcaster ?? false
  const roles = {
    isBroadcaster,
    isMod: card?.isMod ?? latest?.isMod ?? false,
    isVip: card?.isVip ?? latest?.isVip ?? false
  }
  const badges = card?.badges?.length ? card.badges : latest?.badges
  const isSubscriber = card?.isSubscriber ?? latest?.isSubscriber ?? false
  const roleText = isBroadcaster
    ? 'Broadcaster'
    : [roles.isMod && 'Moderator', roles.isVip && 'VIP', isSubscriber && 'Subscriber'].filter(Boolean).join(', ')
  const seen = card?.totalMessagesSeen ?? latest?.userMessageCount
  const canModerate = !readOnly && !isBroadcaster
  const now = Date.now()
  const events: StreamEvent[] = card?.events ?? []

  const run = async (key: string, title: string, fn: () => Promise<{ ok: boolean; error?: string }>, success: string, detail?: string) => {
    if (busy) return
    setBusy(key)
    try {
      const r = await fn()
      if (r.ok) toast.success(success, detail)
      else toast.error(title, r.error)
    } catch (err) {
      toast.error(title, errorText(err))
    } finally {
      setBusy(null)
    }
  }

  const api = window.stagehand.twitch
  const trimmedReason = reason.trim() || undefined

  const timeout = (seconds: number) =>
    run(
      `t${seconds}`,
      'Timeout failed',
      () => api.banUser({ userId: target.userId, userName: login, durationSeconds: seconds, reason: trimmedReason }),
      `${displayName} timed out`,
      formatDurationShort(seconds)
    )

  const ban = () => {
    if (!banArmed) {
      setBanArmed(true)
      return
    }
    setBanArmed(false)
    void run('ban', 'Ban failed', () => api.banUser({ userId: target.userId, userName: login, reason: trimmedReason }), `${displayName} banned`)
  }

  const unban = () => run('unban', 'Unban failed', () => api.unbanUser(target.userId), `${displayName} unbanned`)
  const shoutout = () => run('so', 'Shoutout failed', () => api.shoutout(login), `Shoutout sent to ${displayName}`)

  const deleteOne = async (msg: ChatMessage) => {
    try {
      const r = await api.deleteMessage(msg.id)
      if (r.ok) {
        markChatDeleted(msg.id)
        setLocalDeleted((prev) => new Set(prev).add(msg.id))
        toast.success('Message deleted')
      } else {
        toast.error('Could not delete message', r.error)
      }
    } catch (err) {
      toast.error('Could not delete message', errorText(err))
    }
  }

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label={`Viewer card: ${displayName}`}
      className="flex min-h-0 flex-1 flex-col animate-in fade-in-0 duration-100"
    >
      <div className="shrink-0 border-b border-border px-3 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar url={card?.profileImageUrl} name={displayName} color={color} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center text-[15px] leading-tight font-semibold">
              <TwitchBadges badges={badges} user={roles} className="shrink-0" />
              <span className="truncate" style={{ color }}>
                {displayName}
              </span>
            </div>
            <div className="truncate text-[11.5px] text-muted-foreground">
              @{login}
              {roleText && <span className="text-muted-foreground/60"> · {roleText}</span>}
            </div>
          </div>
          {loading && <Spinner className="size-3.5 text-muted-foreground" />}
        </div>
        <div className="mt-2">
          <MetaLine
            items={[
              seen !== undefined && {
                key: 'seen',
                node: (
                  <>
                    <span className="text-foreground/85 tabular-nums">{formatNumber(seen)}</span> {seen === 1 ? 'msg' : 'msgs'} seen
                  </>
                ),
                title: card?.firstSeenAt ? `First seen ${formatDateTime(card.firstSeenAt)}` : undefined
              },
              !!card?.createdAt && {
                key: 'created',
                node: `Account ${formatAge(card.createdAt, now)} old`,
                title: `Created ${formatDateShort(card.createdAt)}`
              },
              card?.followedAt
                ? {
                    key: 'follow',
                    node: `Following ${formatAge(card.followedAt, now)}`,
                    title: `Following since ${formatDateShort(card.followedAt)}`
                  }
                : card?.followedAt === null && !isBroadcaster && { key: 'follow', node: 'Not following' }
            ]}
          />
        </div>
      </div>

      {!isBroadcaster && (
        <div className="shrink-0 border-b border-border px-3 py-2">
          {canModerate ? (
            <div className="space-y-1.5">
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={500}
                placeholder="Reason (optional)"
                aria-label="Moderation reason"
                className="h-7 w-full min-w-0 rounded-md border border-border bg-[#121212] px-2 text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground/50 hover:border-[#363634] focus-visible:border-[#4a4945] focus-visible:ring-2 focus-visible:ring-ring/35"
              />
              <div className="flex flex-wrap items-center gap-1">
                {TIMEOUTS.map((s) => (
                  <Button
                    key={s}
                    variant="outline"
                    size="xs"
                    disabled={!!busy}
                    onClick={() => void timeout(s)}
                    title={`Timeout ${formatDurationShort(s)}`}
                    className="px-1.5 tabular-nums"
                  >
                    {busy === `t${s}` ? <Spinner className="size-3" /> : formatDurationShort(s)}
                  </Button>
                ))}
                <Button
                  variant="destructive"
                  size="xs"
                  disabled={!!busy}
                  onClick={ban}
                  title={banArmed ? 'Click again to confirm ban' : 'Ban (click twice to confirm)'}
                  className={cn(banArmed && 'border-[#c83232] bg-[#c83232] text-white hover:bg-[#c83232]/90')}
                >
                  {busy === 'ban' ? <Spinner className="size-3" /> : <IconBan />}
                  {banArmed ? 'Confirm' : 'Ban'}
                </Button>
                <Button variant="ghost" size="xs" disabled={!!busy} onClick={() => void unban()}>
                  {busy === 'unban' && <Spinner className="size-3" />}
                  Unban
                </Button>
                <Button variant="ghost" size="xs" disabled={!!busy} onClick={() => void shoutout()} className="ml-auto">
                  {busy === 'so' ? <Spinner className="size-3" /> : <IconSpeakerphone />}
                  Shoutout
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-[11.5px] text-muted-foreground">
              Read-only.{' '}
              <button
                type="button"
                onClick={() => openSettings()}
                className="rounded-[2px] text-foreground/85 underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-1 focus-visible:ring-ring"
              >
                Connect
              </button>{' '}
              to moderate.
            </p>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col">
        {events.length > 0 && (
          <div className="shrink-0 border-b border-border pb-1.5">
            <SectionLabel>Recent events</SectionLabel>
            <ul className="max-h-36 space-y-1 overflow-y-auto px-2">
              {events.map((evt) => {
                const EvtIcon = EVENT_ICON[evt.type] ?? EVENT_ICON.follow
                return (
                <li
                  key={evt.id}
                  style={eventTintVars(evt.type)}
                  className="flex min-w-0 items-center gap-2 rounded-md border border-[var(--tint-border)] px-2.5 py-1.5 text-[13px] leading-snug [background:linear-gradient(var(--tint),var(--tint)),var(--card)]"
                >
                  <EvtIcon aria-hidden className="size-3.5 shrink-0 text-[var(--tint-accent)]" />
                  <span className="min-w-0 flex-1 truncate text-foreground/90" title={evt.message ? `${evt.headline} — ${evt.message}` : evt.headline}>
                    {evt.headline}
                    {evt.message && <span className="text-foreground/60"> · {evt.message}</span>}
                  </span>
                  <span className="shrink-0 text-[11.5px] text-foreground/55 tabular-nums">{formatClock(evt.timestamp)}</span>
                </li>
                )
              })}
            </ul>
          </div>
        )}

        <SectionLabel
          right={
            messages.length > 0 ? (
              <span className="text-[10.5px] text-muted-foreground/60 tabular-nums">{messages.length}</span>
            ) : undefined
          }
        >
          Chat history
        </SectionLabel>
        <div ref={historyWrapRef} className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={historyRef}
            onScroll={() => {
              const el = historyRef.current
              if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32
            }}
            className="min-h-0 flex-1 overflow-y-auto pb-2"
          >
            {messages.length === 0 ? (
              <div className="flex h-full min-h-24 items-center justify-center px-4 text-center">
                {loading ? (
                  <Spinner />
                ) : (
                  <p className="text-[11.5px] text-muted-foreground">
                    {loadError ? `Could not load history: ${loadError}` : 'No messages this session.'}
                  </p>
                )}
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="group/hist relative flex gap-2 px-3 py-[3px] text-[12px] leading-[1.45] hover:bg-[#161615]">
                  <span className="shrink-0 pt-px text-[10.5px] text-muted-foreground/55 tabular-nums">{formatClock(m.timestamp)}</span>
                  <span
                    className={cn(
                      'min-w-0 flex-1 break-words select-text',
                      m.deleted ? 'text-muted-foreground line-through decoration-muted-foreground/60 opacity-60' : 'text-foreground/95'
                    )}
                  >
                    <TwitchBadges badges={m.badges} user={m} />
                    <ChatMessageContent
                      text={m.text}
                      twitchEmotes={m.twitchEmotes}
                      emoteMap={emotes.emotes}
                      safeLinkViewer={safeLinkViewer}
                      hover={preview.hover}
                    />
                    {m.deleted && <span className="ml-1.5 text-[10.5px] no-underline">(deleted)</span>}
                  </span>
                  {canModerate && !m.deleted && (
                    <button
                      type="button"
                      aria-label="Delete message"
                      title="Delete message"
                      onClick={() => void deleteOne(m)}
                      className="absolute top-0.5 right-2 hidden size-5 items-center justify-center rounded-[4px] border border-[#3a3a38] bg-[#1f1f1d] text-muted-foreground shadow-sm outline-none group-hover/hist:flex hover:border-[#c83232]/60 hover:bg-[#2a1716] hover:text-[#ff8a80] focus-visible:flex focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <IconTrash className="size-3" />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
          {preview.layer}
        </div>
      </div>
    </div>
  )
}
