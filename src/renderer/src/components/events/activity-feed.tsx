import * as React from 'react'
import { IconActivity, IconChevronDown, IconPlayerPlayFilled, IconChecks, IconFlask, IconTrash, IconVolume, IconVolumeOff } from '@tabler/icons-react'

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
import { ConnectTwitchLink } from '@/components/stream/twitch-connect'
import { EmptyState } from '@/components/ui/empty-state'
import { ScrollPane } from '@/components/ui/scroll-pane'
import { ActivityFilters } from '@/components/events/activity-filters'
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
    if (!line.includes(pts)) line += ` (${pts}\u00a0pts)`
  }
  return line
}

const EventRow = React.memo(function EventRow({
  evt,
  now,
  tabStop,
  onDismiss
}: {
  evt: StreamEvent
  now: number
  /** Tab stops on one event only; Up and Down reach the rest. */
  tabStop: boolean
  onDismiss: (id: string) => void
}) {
  const acked = Boolean(evt.acknowledged)
  const Icon = EVENT_ICON[evt.type] ?? EVENT_ICON.follow
  const name = evt.meta?.isAnonymous ? 'Anonymous' : evt.userDisplayName || evt.userName
  const recipients = evt.meta?.giftRecipients ?? []
  const giftCount = evt.meta?.giftCount ?? recipients.length
  const [expanded, setExpanded] = React.useState(false)
  const recipientsId = React.useId()
  const tabIndex = tabStop ? 0 : -1

  return (
    <div
      role="listitem"
      data-event-id={evt.id}
      // Wide panes: one line in fixed columns (name and event, message or recipients, time) that fill the pane.
      // Narrower: the time takes the end of the first line only, and everything after it uses the full width.
      className="group/event relative border-b border-border @[720px]:grid @[720px]:grid-cols-[minmax(0,1fr)_auto] transition-colors animate-in fade-in-0 duration-200 hover:bg-raised"
    >
      <div className="max-w-[640px] min-w-0 @[720px]:max-w-none @[720px]:grid @[720px]:grid-cols-[16px_minmax(0,5fr)_minmax(0,6fr)] @[720px]:gap-x-2.5 @[720px]:pl-3">
        <button
          type="button"
          tabIndex={tabIndex}
          data-event-control="event"
          onClick={() => onDismiss(evt.id)}
          data-tooltip-title="Dismiss event (Ctrl+Z to undo)"
          className={cn(
            'grid w-full grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 py-2 pr-3 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset @[720px]:-ml-3 @[720px]:w-auto @[720px]:grid-cols-subgrid @[720px]:items-start',
            recipients.length > 0 && 'pb-0.5 @[720px]:pb-2',
            recipients.length > 0 && !evt.message ? '@[720px]:col-span-2' : '@[720px]:col-span-full'
          )}
        >
          {/* The only colour in the row: type at a glance, grey once read. */}
          <Icon
            aria-hidden
            className={cn('mt-px size-4', acked ? 'text-muted-foreground/80' : 'text-[var(--tint-accent)]')}
            style={eventTintVars(evt.type)}
          />
          <span className="min-w-0 @[720px]:contents">
            <span className="block min-w-0 text-sm wrap-anywhere">
              <span aria-hidden className="float-right h-5 w-[58px] @[720px]:hidden" />
              {!acked && <span className="sr-only">New: </span>}
              {/* Bold until read, like unread mail, so the state never rests on colour alone. */}
              <span className={cn('mr-2', acked ? 'text-muted-foreground' : 'font-semibold text-foreground')}>
                {name}
              </span>
              {/* Narrow panes always put it under the name; wider ones keep it whole on the first line, or whole below it. */}
              <span className="block max-w-full @[360px]:inline-block text-xs leading-5 text-pretty text-muted-foreground">
                {summaryLine(evt)}
                {evt.meta?.source && ` · ${evt.meta.source}`}
              </span>
            </span>
            {evt.message && (
              <span
                className={cn(
                  'mt-px block text-sm break-words select-text @[720px]:mt-0',
                  acked ? 'text-muted-foreground' : 'text-foreground/90'
                )}
              >
                {evt.message}
              </span>
            )}
          </span>
        </button>
        {recipients.length > 0 && (
          <div className="pb-1 pl-[34px] @[720px]:col-start-3 @[720px]:pt-1.5 @[720px]:pl-0">
            <button
              type="button"
              tabIndex={tabIndex}
              aria-expanded={expanded}
              aria-controls={recipientsId}
              onClick={() => setExpanded((open) => !open)}
              className="-ml-1 inline-flex h-6 items-center gap-1 rounded px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80"
            >
              <IconChevronDown aria-hidden className={cn('size-3.5 transition-transform', !expanded && '-rotate-90')} />
              {recipients.length < giftCount
                ? `${recipients.length} of ${giftCount} recipients`
                : `${recipients.length} ${recipients.length === 1 ? 'recipient' : 'recipients'}`}
            </button>
            <ul
              id={recipientsId}
              hidden={!expanded}
              className="max-h-48 space-y-0.5 overflow-y-auto pb-1.5 pl-[18px] text-xs text-foreground/90 select-text"
            >
              {recipients.map((r) => (
                <li key={r.userId} className="break-words">{r.userDisplayName}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="absolute top-0 right-[max(0px,calc(100%-640px))] flex h-9 items-center gap-1 pr-1.5 pl-2 @[720px]:static">
        <time
          dateTime={new Date(evt.timestamp).toISOString()}
          className="min-w-7 text-right text-xs text-muted-foreground tabular-nums"
        >
          {formatRelativeShort(evt.timestamp, now)}
        </time>
        <Button
          variant="ghost"
          size="icon-xs"
          tabIndex={tabIndex}
          data-event-control="replay"
          aria-label={`Replay alert for ${name}: ${summaryLine(evt)}`}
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
          <IconPlayerPlayFilled className="size-3!" />
        </Button>
      </div>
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
      className={cn(!enabled && 'text-muted-foreground/80')}
    >
      {enabled ? <IconVolume /> : <IconVolumeOff />}
    </Button>
  )
}

/** Signed out with nothing logged: there is no feed to filter, mute, read or clear. */
function useHasFeed(): boolean {
  const { events, auth } = useDashboard()
  const conn = connectionView(auth)
  return events.length > 0 || Boolean(conn.channel) || conn.isDemo
}

/** Right-side header actions for the activity feed (sound, test event, mark all read, clear). */
export function ActivityFeedActions() {
  const { events, auth } = useDashboard()
  const { ackAll, clear, simulate } = useActivityActions()
  const isDemo = connectionView(auth).isDemo
  const unread = React.useMemo(() => events.filter((e) => !e.acknowledged).length, [events])
  const hasFeed = useHasFeed()
  if (!hasFeed) return null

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
  const hasFeed = useHasFeed()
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

  const filters = React.useMemo(
    () =>
      FILTERS.filter((f) => !conn.readOnly || READONLY_FILTERS.includes(f.key)).map(({ key, label }) => ({
        key,
        label,
        // The tab already carries the total.
        count: key === 'all' ? 0 : counts[key]
      })),
    [conn.readOnly, counts]
  )
  const [activeId, setActiveId] = React.useState<string | null>(null)
  const tabStopId = visible.some((e) => e.id === activeId) ? activeId : visible[0]?.id
  const listRef = React.useRef<HTMLDivElement>(null)
  const focusNextRef = React.useRef<string | null>(null)
  const focusEvent = (id: string, control: string, options?: FocusOptions) => {
    const row = listRef.current?.querySelector(`[data-event-id="${CSS.escape(id)}"]`)
    row?.querySelector<HTMLElement>(`[data-event-control="${control}"]`)?.focus(options)
  }

  /** Dismissing an event hands focus to the one that takes its place. */
  const visibleRef = React.useRef(visible)
  visibleRef.current = visible
  const dismiss = React.useCallback((id: string) => {
    const list = visibleRef.current
    const at = list.findIndex((e) => e.id === id)
    focusNextRef.current = (list[at + 1] ?? list[at - 1])?.id ?? null
    dismissEvent(id)
  }, [dismissEvent])
  React.useLayoutEffect(() => {
    const id = focusNextRef.current
    focusNextRef.current = null
    if (id) focusEvent(id, 'event', { preventScroll: true })
  }, [visible])

  /** Up, Down, Home and End move between events and stay on the same control. */
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const target = e.target as HTMLElement
    const at = visible.findIndex((evt) => evt.id === target.closest<HTMLElement>('[data-event-id]')?.dataset.eventId)
    if (at < 0) return
    const last = visible.length - 1
    const to = e.key === 'ArrowUp' ? at - 1 : e.key === 'ArrowDown' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? last : null
    if (to === null) return
    e.preventDefault()
    focusEvent(visible[Math.max(0, Math.min(last, to))].id, target.dataset.eventControl ?? 'event')
  }

  const filterBar = <ActivityFilters filters={filters} active={filter} onSelect={setFilter} />

  const list = (
    <ScrollPane>
      {visible.length > 0 ? (
        <div
          ref={listRef}
          role="list"
          aria-label="Events"
          onKeyDown={onListKeyDown}
          onFocus={(e) => setActiveId(e.target.closest<HTMLElement>('[data-event-id]')?.dataset.eventId ?? null)}
        >
          {visible.map((evt, i) => (
            <React.Fragment key={evt.id}>
              {/* Where the new ones end. */}
              {evt.acknowledged && i > 0 && !visible[i - 1].acknowledged && (
                <div aria-hidden className="flex h-7 items-center border-b border-border px-3 text-xs text-muted-foreground select-none">
                  Earlier
                </div>
              )}
              <EventRow evt={evt} now={now} tabStop={evt.id === tabStopId} onDismiss={dismiss} />
            </React.Fragment>
          ))}
        </div>
      ) : events.length > 0 ? (
        <EmptyState
          title={`No ${FILTERS.find((f) => f.key === filter)?.label.toLowerCase()} yet`}
          description="Other events are in the All tab."
          actions={
            <Button size="sm" variant="outline" onClick={() => setFilter('all')}>
              Show all events
            </Button>
          }
        />
      ) : !hasFeed ? (
        <EmptyState title={<><ConnectTwitchLink /> to see follows, subs, tips and raids.</>} />
      ) : (
        <EmptyState
          icon={<IconActivity />}
          title="No events yet"
          description={
            conn.readOnly
              ? `Listening for subs, bits and raids in #${conn.channel}.`
              : 'Follows, subs, tips, rewards and raids arrive here as they happen.'
          }
          actions={
            isDemo && (
              <Button size="sm" variant="outline" onClick={() => void simulate()}>
                <IconFlask />
                Send a test event
              </Button>
            )
          }
        />
      )}
    </ScrollPane>
  )

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" style={style}>
        {hasFeed && <div className="shrink-0 border-b border-border bg-panel">{filterBar}</div>}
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
        {hasFeed && filterBar}
      </ColumnHeader>
      {list}
    </Column>
  )
}
