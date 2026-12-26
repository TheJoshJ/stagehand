import * as React from 'react'
import { IconChevronDown, IconRefresh, IconChecks, IconFlask, IconTrash, IconVolume, IconVolumeOff } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { formatNumber, formatRelativeShort } from '@/lib/format'
import { EVENT_ICON, eventTintVars } from '@/lib/event-colors'
import { toast } from '@/lib/toast'
import { useNow } from '@/hooks/use-now'
import { connectionView } from '@/lib/connection'
import { useDashboard } from '@/state/dashboard'
import { playTestChime, useActivitySoundSettings } from '@/lib/activity-sound'
import { Column, ColumnHeader } from '@/components/ui/panel'
import { Button } from '@/components/ui/button'
import type { StreamEvent, StreamEventType } from '@shared/types'

type FilterKey = 'all' | 'subs' | 'tips' | 'redemptions' | 'bits' | 'follows' | 'raids'

const FILTERS: Array<{ key: FilterKey; label: string; types: StreamEventType[] | null }> = [
  { key: 'all', label: 'All', types: null },
  { key: 'subs', label: 'Subs', types: ['sub', 'resub', 'gift_sub'] },
  { key: 'tips', label: 'Tips', types: ['tip'] },
  { key: 'redemptions', label: 'Rewards', types: ['redemption'] },
  { key: 'bits', label: 'Bits', types: ['cheer'] },
  { key: 'follows', label: 'Follows', types: ['follow'] },
  { key: 'raids', label: 'Raids', types: ['raid'] }
]

/** Anonymous IRC only carries subs, bits and raids (plus any plugin-pushed tips). */
const READONLY_FILTERS: FilterKey[] = ['all', 'subs', 'tips', 'bits', 'raids']

/** One summary line: the headline plus only the extras it doesn't already say. */
function summaryLine(evt: StreamEvent): string {
  const m = evt.meta ?? {}
  let line = evt.headline
  if (evt.type === 'redemption' && m.rewardTitle && !line.includes(m.rewardTitle)) line += ` · ${m.rewardTitle}`
  if (evt.type === 'resub' && m.streakMonths && !line.includes(String(m.streakMonths))) {
    line += ` · ${m.streakMonths} mo streak`
  }
  if (evt.type === 'redemption' && m.rewardCost) {
    const pts = formatNumber(m.rewardCost)
    if (!line.includes(pts)) line += ` · ${pts} pts`
  }
  return line
}

const EventCard = React.memo(function EventCard({
  evt,
  now,
  onDismiss
}: {
  evt: StreamEvent
  now: number
  onDismiss: (id: string) => void
}) {
  const acked = Boolean(evt.acknowledged)
  const Icon = EVENT_ICON[evt.type] ?? EVENT_ICON.follow
  const name = evt.meta?.isAnonymous ? 'Anonymous' : evt.userDisplayName || evt.userName
  const recipients = evt.meta?.giftRecipients ?? []
  const giftCount = evt.meta?.giftCount ?? recipients.length
  const [expanded, setExpanded] = React.useState(false)
  const recipientsId = React.useId()

  return (
    <div className="relative" style={eventTintVars(evt.type)}>
      <div
        className={cn(
          'rounded-md border border-[var(--tint-border)] transition-[opacity,background] animate-in fade-in-0 slide-in-from-top-1 duration-300',
          '[background:linear-gradient(var(--tint),var(--tint)),var(--card)]',
          'hover:[background:linear-gradient(var(--tint-hover),var(--tint-hover)),var(--card)]',
          acked && 'opacity-45 hover:opacity-70'
        )}
      >
        <button
          type="button"
          onClick={() => onDismiss(evt.id)}
          data-tooltip-title="Dismiss event (Ctrl+Z to undo)"
          className={cn(
            'block w-full rounded-md px-3.5 py-3 pr-10 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
            recipients.length > 0 && 'pb-1'
          )}
        >
          <span className="flex items-baseline gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <Icon aria-hidden className="size-4 shrink-0 text-[var(--tint-accent)]" />
              <span className="min-w-0 truncate text-[15px] leading-snug font-semibold text-foreground">{name}</span>
              {evt.meta?.source && (
                <span className="shrink-0 text-[11px] font-medium text-foreground/45">{evt.meta.source}</span>
              )}
            </span>
            <span className="ml-auto shrink-0 text-xs text-foreground/55 tabular-nums">
              {formatRelativeShort(evt.timestamp, now)}
            </span>
          </span>
          <span className="mt-0.5 block text-[14px] leading-snug text-foreground/85">{summaryLine(evt)}</span>
          {evt.message && (
            <span className="mt-1.5 block text-[13.5px] leading-snug break-words text-foreground/95 select-text">
              {evt.message}
            </span>
          )}
        </button>
        {recipients.length > 0 && (
          <div className="px-3.5 pb-2.5">
            <button
              type="button"
              aria-expanded={expanded}
              aria-controls={recipientsId}
              onClick={() => setExpanded((open) => !open)}
              className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 text-xs text-foreground/65 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <IconChevronDown aria-hidden className={cn('size-3.5 transition-transform', !expanded && '-rotate-90')} />
              {recipients.length < giftCount
                ? `${recipients.length} of ${giftCount} recipients`
                : `${recipients.length} ${recipients.length === 1 ? 'recipient' : 'recipients'}`}
            </button>
            <ul
              id={recipientsId}
              hidden={!expanded}
              className="mt-1 max-h-48 space-y-0.5 overflow-y-auto pl-4 text-[13.5px] leading-snug text-foreground/95 select-text"
            >
              {recipients.map((r) => (
                <li key={r.userId} className="break-words">{r.userDisplayName}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        className="absolute top-2 right-2 text-muted-foreground"
        aria-label={`Replay alert for ${name}`}
        data-tooltip-title="Replay alert"
        onClick={async () => {
          try {
            const result = await window.stagehand.twitch.replayEvent(evt.id)
            if (result.ok) toast.info('Alert queued')
            else toast.error(result.error || 'Unable to replay alert')
          } catch {
            toast.error('Unable to replay alert')
          }
        }}
      >
        <IconRefresh />
      </Button>
    </div>
  )
})

/** Shared event actions (acknowledge / clear / demo test event). */
function useActivityActions() {
  const { events, setEvents } = useDashboard()

  const ackAll = React.useCallback(() => {
    const pending = events.filter((e) => !e.acknowledged)
    setEvents((prev) => prev.map((e) => pending.includes(e) ? { ...e, acknowledged: true } : e))
    for (const e of pending) void window.stagehand.twitch.acknowledgeEvent(e.id)
  }, [events, setEvents])

  const clear = React.useCallback(async () => {
    await window.stagehand.twitch.clearEvents()
    setEvents([])
    toast.info('Activity feed cleared')
  }, [setEvents])

  const simulate = React.useCallback(async () => {
    const evt = await window.stagehand.twitch.simulateDemoEvent()
    if (!evt) toast.error('Test events are only available in Demo Mode')
  }, [])

  return { ackAll, clear, simulate }
}

/** Mute / unmute the subtle activity chimes (shared with the command palette). */
function ActivitySoundToggle() {
  const { enabled, toggle } = useActivitySoundSettings()
  const label = enabled ? 'Mute activity sounds' : 'Unmute activity sounds'
  return (
    <Button
      variant="ghost"
      size="icon-xs"
      onClick={() => {
        // Unmuting plays a quiet preview so the level is obvious.
        if (toggle()) playTestChime()
      }}
      aria-label={label}
      aria-pressed={!enabled}
      data-tooltip-title={label}
      className={cn(!enabled && 'text-muted-foreground/60')}
    >
      {enabled ? <IconVolume /> : <IconVolumeOff />}
    </Button>
  )
}

/** Right-side header actions for the activity feed (sound, test event, mark all read, clear). */
export function ActivityFeedActions() {
  const { events, auth } = useDashboard()
  const { ackAll, clear, simulate } = useActivityActions()
  const isDemo = connectionView(auth).isDemo
  const unread = React.useMemo(() => events.filter((e) => !e.acknowledged).length, [events])

  return (
    <>
      <ActivitySoundToggle />
      {isDemo && (
        <Button
          variant="ghost"
          size="icon-xs"
          onClick={() => void simulate()}
          aria-label="Fire a test event"
          data-tooltip-title="Fire a test event"
        >
          <IconFlask />
        </Button>
      )}
      {/* Stays mounted (disabled at 0) so the header never reflows under the cursor. */}
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={ackAll}
        disabled={unread === 0}
        aria-label="Mark all events read"
        data-tooltip-title="Mark all read"
      >
        <IconChecks />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        onClick={() => void clear()}
        disabled={events.length === 0}
        aria-label="Clear events"
        data-tooltip-title="Clear events"
      >
        <IconTrash />
      </Button>
    </>
  )
}

export function ActivityFeed({ style, embedded = false }: { style?: React.CSSProperties; embedded?: boolean }) {
  const { events, auth, dismissEvent } = useDashboard()
  const [filter, setFilter] = React.useState<FilterKey>('all')
  const now = useNow(15_000)
  const conn = connectionView(auth)
  const isDemo = conn.isDemo
  const { simulate } = useActivityActions()

  React.useEffect(() => {
    if (conn.readOnly && !READONLY_FILTERS.includes(filter)) setFilter('all')
  }, [conn.readOnly, filter])

  const counts = React.useMemo(() => {
    const out: Record<FilterKey, number> = { all: 0, subs: 0, tips: 0, redemptions: 0, bits: 0, follows: 0, raids: 0 }
    for (const e of events) {
      if (e.acknowledged) continue
      out.all += 1
      for (const f of FILTERS) if (f.types?.includes(e.type)) out[f.key] += 1
    }
    return out
  }, [events])

  const visible = React.useMemo(() => {
    const types = FILTERS.find((f) => f.key === filter)?.types
    return types ? events.filter((e) => types.includes(e.type)) : events
  }, [events, filter])

  const filterBar = (
    <div
      role="tablist"
      aria-label="Event filter"
      className={cn('flex h-8 items-stretch gap-3.5 overflow-x-auto px-3 [scrollbar-width:none]')}
    >
      {FILTERS.filter((f) => !conn.readOnly || READONLY_FILTERS.includes(f.key)).map((f) => {
        const active = filter === f.key
        const count = counts[f.key]
        return (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setFilter(f.key)}
            className={cn(
              'relative inline-flex shrink-0 items-center gap-1 text-[11.5px] transition-colors outline-none focus-visible:text-foreground',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {f.label}
            {count > 0 && f.key !== 'all' && <span className="text-[10.5px] text-muted-foreground/70 tabular-nums">{count}</span>}
            <span
              aria-hidden
              className={cn('absolute inset-x-0 bottom-0 h-px bg-foreground/70', active ? 'opacity-100' : 'opacity-0')}
            />
          </button>
        )
      })}
    </div>
  )

  const list = (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      {visible.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
          <p className="text-xs text-muted-foreground">
            {events.length > 0
              ? 'Nothing in this filter.'
              : !conn.channel && !isDemo
                ? 'No activity yet'
                : conn.readOnly
                ? `Listening for live subs, bits & raids in #${conn.channel}…`
                : 'No events yet.'}
          </p>
          {isDemo && events.length === 0 && (
            <Button size="xs" variant="outline" onClick={() => void simulate()}>
              <IconFlask />
              Test event
            </Button>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map((evt) => (
            <EventCard key={evt.id} evt={evt} now={now} onDismiss={dismissEvent} />
          ))}
        </div>
      )}
    </div>
  )

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" style={style}>
        <div className="shrink-0 border-b border-border bg-[#0d0d0d]">{filterBar}</div>
        {list}
      </div>
    )
  }

  return (
    <Column style={style} aria-label="Activity feed">
      <ColumnHeader
        title="Activity"
        meta={
          counts.all > 0 ? <span className="tabular-nums">{counts.all} new</span> : null
        }
        actions={<ActivityFeedActions />}
      >
        {filterBar}
      </ColumnHeader>
      {list}
    </Column>
  )
}
