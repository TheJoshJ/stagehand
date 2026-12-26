import * as React from 'react'
import { IconActivity, IconChevronDown, IconPlayerPlay, IconChecks, IconFlask, IconTrash, IconVolume, IconVolumeOff } from '@tabler/icons-react'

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
import { EmptyState } from '@/components/ui/empty-state'
import { ScrollPane } from '@/components/ui/scroll-pane'
import { navigateChoices } from '@/components/ui/tab-navigation'
import { ConnectTwitchLink } from '@/components/stream/twitch-connect'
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

const EventRow = React.memo(function EventRow({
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
    <div
      role="listitem"
      className="group/event relative grid grid-cols-[minmax(0,1fr)_auto] @[600px]:grid-cols-1 border-b border-border transition-colors animate-in fade-in-0 duration-200 hover:bg-raised"
    >
      <div className="min-w-0">
        <button
          type="button"
          onClick={() => onDismiss(evt.id)}
          data-tooltip-title="Dismiss event (Ctrl+Z to undo)"
          className={cn(
            // Wide panes set the time and replay beside the icon, in the empty second column.
            'grid w-full grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 py-2 pl-3 text-left @[600px]:grid-cols-[16px_64px_minmax(0,1fr)] @[600px]:pr-3 outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset',
            recipients.length > 0 && 'pb-0.5'
          )}
        >
          {/* The only colour in the row: type at a glance, grey once read. */}
          <Icon
            aria-hidden
            className={cn('mt-px size-4', acked ? 'text-muted-foreground/80' : 'text-[var(--tint-accent)]')}
            style={eventTintVars(evt.type)}
          />
          <span className="min-w-0 @[600px]:col-start-3">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className={cn('max-w-full truncate text-sm font-semibold', acked ? 'text-muted-foreground' : 'text-foreground')}>
                {name}
              </span>
              <span className="text-xs leading-[1.5] text-pretty break-words text-muted-foreground">
                {summaryLine(evt)}
                {evt.meta?.source && ` · ${evt.meta.source}`}
              </span>
            </span>
            {evt.message && (
              <span
                className={cn(
                  'mt-px block text-sm break-words select-text',
                  acked ? 'text-muted-foreground' : 'text-foreground/90'
                )}
              >
                {evt.message}
              </span>
            )}
          </span>
        </button>
        {recipients.length > 0 && (
          <div className="pb-1 pl-[34px] @[600px]:pl-[108px]">
            <button
              type="button"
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
      <div className="flex h-9 items-center gap-1 pr-1.5 pl-2 @max-[260px]:h-auto @max-[260px]:flex-col @max-[260px]:items-end @max-[260px]:gap-0 @max-[260px]:pt-2 @[600px]:absolute @[600px]:top-0 @[600px]:left-[38px] @[600px]:p-0">
        <time
          dateTime={new Date(evt.timestamp).toISOString()}
          className="min-w-7 text-right text-xs text-muted-foreground tabular-nums @max-[260px]:pr-[5px]"
        >
          {formatRelativeShort(evt.timestamp, now)}
        </time>
        <Button
          variant="ghost"
          size="icon-xs"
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
          <IconPlayerPlay />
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

  const filterBar = (
    <div
      role="tablist"
      aria-label="Event filter"
      onKeyDown={navigateChoices}
      // Counts drop out before anything clips; past that the tabs wrap.
      className="@container flex flex-wrap items-stretch px-1.5"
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
            tabIndex={active ? 0 : -1}
            onClick={() => setFilter(f.key)}
            className={cn(
              'relative inline-flex h-8 min-w-6 shrink-0 items-center justify-center gap-1 rounded-[4px] px-1 text-xs @[340px]:px-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset',
              active ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <span className="flex items-baseline gap-1">
            {f.label}
            {count > 0 && f.key !== 'all' && <span className="hidden text-xs font-normal text-muted-foreground leading-none tabular-nums @[380px]:inline">{count}</span>}
            </span>
            <span
              aria-hidden
              className={cn('absolute inset-x-1 @[340px]:inset-x-1.5 bottom-0 h-0.5 rounded-full bg-foreground', active ? 'opacity-100' : 'opacity-0')}
            />
          </button>
        )
      })}
    </div>
  )

  const list = (
    <ScrollPane>
      {visible.length > 0 ? (
        <div role="list">
          {visible.map((evt) => (
            <EventRow key={evt.id} evt={evt} now={now} onDismiss={dismissEvent} />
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
        <EmptyState title={<><ConnectTwitchLink /> to see follows, subs, tips, rewards and raids.</>} />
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
