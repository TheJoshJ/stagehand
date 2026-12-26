import * as React from 'react'
import { IconDotsVertical, IconEye, IconEyeOff, IconListCheck } from '@tabler/icons-react'

import type { ObsTelemetry } from '@shared/types'
import { chatRate, type ChatMinute } from '@/lib/chat-rate'
import { formatClock } from '@/lib/format'
import { cn } from '@/lib/utils'
import { readStorage, writeStorage } from '@/lib/storage'
import { useNow } from '@/hooks/use-now'
import { useStreamTimes } from '@/hooks/use-clock'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { ConnectObsLink, ObsDisconnected } from '@/components/stream/obs-panel'
import { ConnectTwitchLink } from '@/components/stream/twitch-connect'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ScrollPane } from '@/components/ui/scroll-pane'
import { Switch } from '@/components/ui/switch'

type StatId =
  | 'viewers'
  | 'uptime'
  | 'bitrate'
  | 'fps'
  | 'dropped'
  | 'chatRate'
  | 'followers'
  | 'subscribers'
  | 'obsSystem'
  | 'recording'

interface StatDef {
  id: StatId
  label: string
  /** Shown by default (before the user customizes). */
  defaultVisible: boolean
  /** Backed by native OBS telemetry. */
  obs?: boolean
}

const STAT_CATALOG: readonly StatDef[] = [
  { id: 'viewers', label: 'Viewers', defaultVisible: true },
  // The status bar and Controls already show it.
  { id: 'uptime', label: 'Uptime', defaultVisible: false },
  { id: 'bitrate', label: 'Bitrate', defaultVisible: true, obs: true },
  { id: 'fps', label: 'FPS', defaultVisible: true, obs: true },
  { id: 'dropped', label: 'Dropped frames', defaultVisible: true, obs: true },
  { id: 'chatRate', label: 'Chat rate', defaultVisible: true },
  { id: 'followers', label: 'Followers', defaultVisible: true },
  { id: 'subscribers', label: 'Subscribers', defaultVisible: true },
  { id: 'obsSystem', label: 'OBS CPU / RAM', defaultVisible: false, obs: true },
  { id: 'recording', label: 'Recording', defaultVisible: false, obs: true }
]

const STATS_VISIBLE_KEY = 'stagehand.stats.visible'

type Visibility = Readonly<Record<StatId, boolean>>

const DEFAULT_VISIBILITY: Visibility = Object.fromEntries(
  STAT_CATALOG.map((s) => [s.id, s.defaultVisible])
) as Record<StatId, boolean>

/** Merges a persisted (partial, untrusted) map over the defaults, so newly added stats get their default. */
function parseVisibility(raw: string | null): Visibility {
  if (!raw) return DEFAULT_VISIBILITY
  try {
    const data: unknown = JSON.parse(raw)
    if (!data || typeof data !== 'object') return DEFAULT_VISIBILITY
    const out = { ...DEFAULT_VISIBILITY }
    for (const s of STAT_CATALOG) {
      const v = (data as Record<string, unknown>)[s.id]
      if (typeof v === 'boolean') out[s.id] = v
    }
    return out
  } catch {
    return DEFAULT_VISIBILITY
  }
}

function readVisibility(): Visibility {
  return parseVisibility(readStorage(STATS_VISIBLE_KEY))
}

// One shared snapshot per window; `storage` events keep popout windows in sync.
let visibility: Visibility = readVisibility()
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

function setVisibility(next: Visibility) {
  visibility = next
  writeStorage(STATS_VISIBLE_KEY, JSON.stringify(next))
  emit()
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STATS_VISIBLE_KEY && e.key !== null) return
    visibility = readVisibility()
    emit()
  })
}

function subscribeVisibility(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

export function useStatVisibility() {
  const visible = React.useSyncExternalStore(subscribeVisibility, () => visibility)
  const setStat = React.useCallback((id: StatId, on: boolean) => {
    if (visibility[id] === on) return
    setVisibility({ ...visibility, [id]: on })
  }, [])
  const showAll = React.useCallback(() => {
    setVisibility(Object.fromEntries(STAT_CATALOG.map((s) => [s.id, true])) as Record<StatId, boolean>)
  }, [])
  const reset = React.useCallback(() => setVisibility(DEFAULT_VISIBILITY), [])
  return { visible, setStat, showAll, reset }
}

const numberFormat = new Intl.NumberFormat('en-US')
const fmt = (n: number) => numberFormat.format(Math.round(n))

/** Realistic sample telemetry so Demo Mode shows the whole board alive. */
function demoTelemetry(now: number): ObsTelemetry {
  const tick = Math.floor(now / 2000)
  const wobble = (seed: number, span: number) => Math.round((Math.sin(tick * 1.7 + seed) + 1) * span) / 2
  return {
    connected: true,
    streaming: true,
    recording: false,
    recordingPaused: false,
    streamTimecode: '',
    recordTimecode: '',
    bitrateKbps: 5940 + wobble(0, 80),
    fps: 60,
    cpuUsage: 3.6 + wobble(1, 0.6),
    memoryMb: 420,
    droppedFrames: 0,
    totalFrames: 186_400 + tick * 120,
    renderMissedFrames: 0,
    outputSkippedFrames: 0,
    updatedAt: now
  }
}

type Tone = 'default' | 'muted' | 'warn' | 'bad' | 'live'

interface StatValue {
  value: string
  /** Secondary reading beside the value; always visible. */
  note?: string
  tone?: Tone
}

const DASH: StatValue = { value: '—', tone: 'muted' }

const TONE_TEXT: Record<Tone, string> = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  warn: 'text-warn',
  bad: 'text-danger',
  live: 'text-live'
}

const BAR_ICON_BTN =
  'flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 data-popup-open:bg-hover data-popup-open:text-foreground'

/** Height a reading gets before the chart is given any. */
const ROW_PX = 30
/** Group heading and padding around the readings. */
const GROUP_PX = 40
const PLOT_MAX_PX = 60
const PLOT_MIN_PX = 44
/** Everything in the chart section but the plot itself. */
const CHART_FRAME_PX = 60
/** Audience and OBS output sit side by side from here. */
const WIDE_PX = 340
/** In a pane too short to stack them, from here, with smaller figures. */
const COMPACT_PX = 280

/** Sentences start at the top, so side by side they share a baseline whether or not a button follows. */
const GROUP_EMPTY = 'flex-1 justify-start'

/** One reading: label left, figure right, so every number in a column shares an edge. */
function StatRow({ label, stat, compact }: { label: string; stat: StatValue; compact: boolean }) {
  return (
    <div className="flex min-h-7 flex-1 flex-wrap content-center items-center justify-between gap-x-2">
      <dt className="min-w-0 truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="ml-auto flex shrink-0 items-baseline gap-2 whitespace-nowrap tabular-nums">
        {stat.note && <span className="text-xs text-muted-foreground">{stat.note}</span>}
        <span className={cn(compact ? 'text-sm' : 'text-lg', 'font-semibold', TONE_TEXT[stat.tone ?? 'default'])}>{stat.value}</span>
      </dd>
    </div>
  )
}

function StatGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-1 flex-col px-3 pt-2 pb-2">
      <h3 className="flex h-6 shrink-0 items-center text-xs font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  )
}

/** Messages in each rolling 60 seconds since the first one Stagehand knows about, up to half an hour. */
function ChatRateChart({ perMinute, minutes, plotPx }: { perMinute: number; minutes: ChatMinute[]; plotPx: number }) {
  const peak = Math.max(1, ...minutes.map((m) => m.count))
  return (
    <section className="flex shrink-0 flex-col border-t border-border px-3 pt-1 pb-2 first:border-t-0">
      <div className="mb-2 flex h-5 shrink-0 items-baseline justify-between gap-3 leading-5">
        <h3 className="min-w-0 truncate text-xs font-semibold text-foreground">Chat messages per minute</h3>
        <span className="flex items-baseline gap-2 whitespace-nowrap tabular-nums">
          <span className="text-xs text-muted-foreground @max-[260px]:hidden">Last 60s</span>
          <span className="text-base leading-5 font-semibold">{fmt(perMinute)}</span>
        </span>
      </div>
      <div
        role="img"
        aria-label={`Messages per minute since ${formatClock(minutes[0].start)}: ${minutes.map((m) => m.count).join(', ')}`}
        className="flex gap-2 text-2xs text-muted-foreground tabular-nums"
        // 18px of it is the time axis.
        style={{ height: plotPx + 18 }}
      >
        <div className="flex shrink-0 flex-col justify-between pb-[18px] text-right leading-none">
          <span>{fmt(peak)}</span>
          <span>0</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 gap-0.5 border-t border-b border-t-border border-b-strong">
            {minutes.map((m, i) => (
              <div
                key={minutes.length - i}
                data-tooltip-title={`${fmt(m.count)} ${m.count === 1 ? 'message' : 'messages'}`}
                data-tooltip-desc={i === minutes.length - 1 ? 'Last 60s' : `${formatClock(m.start)} to ${formatClock(m.start + 60_000)}`}
                data-tooltip-side="top"
                className="group/bar flex min-w-0 flex-1 items-end justify-center"
              >
                <span
                  className="w-full max-w-6 rounded-t-[3px] bg-[#8b897e] group-hover/bar:bg-foreground"
                  style={{ height: `${(m.count / peak) * 100}%` }}
                />
              </div>
            ))}
          </div>
          <div className="flex h-[18px] shrink-0 items-end justify-between leading-none">
            <span>{formatClock(minutes[0].start)}</span>
            {minutes.length > 1 && <span>Now</span>}
          </div>
        </div>
      </div>
    </section>
  )
}

function CustomizePopover({ labelled = false }: { labelled?: boolean }) {
  const { visible, setStat, showAll, reset } = useStatVisibility()
  const allShown = STAT_CATALOG.every((s) => visible[s.id])
  const isDefault = STAT_CATALOG.every((s) => visible[s.id] === DEFAULT_VISIBILITY[s.id])
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Customize stats"
        data-tooltip-title={labelled ? undefined : 'Customize stats'}
        className={labelled ? buttonVariants({ variant: 'outline', size: 'sm' }) : BAR_ICON_BTN}
      >
        {labelled ? <IconListCheck className="size-3.5" /> : <IconDotsVertical className="size-3.5" />}
        {labelled && 'Choose stats'}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0 select-none">
        <div className="flex h-8 items-center border-b border-border px-3">
          <span className="text-sm font-semibold text-foreground">Visible stats</span>
        </div>
        <label className="flex cursor-pointer items-center justify-between gap-3 border-b border-border bg-raised px-3 py-2">
          <span className="flex min-w-0 flex-col">
            <span className="text-sm text-foreground">Hide viewers</span>
            <span className="text-xs text-muted-foreground">Stream without watching the number</span>
          </span>
          <Switch aria-label="Hide viewers" checked={!visible.viewers} onCheckedChange={(on) => setStat('viewers', !on)} />
        </label>
        <div className="flex flex-col py-1">
          {STAT_CATALOG.filter((s) => s.id !== 'viewers').map((s) => (
            <label
              key={s.id}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-[5px] hover:bg-hover"
            >
              <span className="truncate text-sm text-foreground/90">{s.label}</span>
              <Switch aria-label={s.label} checked={visible[s.id]} onCheckedChange={(on) => setStat(s.id, on)} />
            </label>
          ))}
        </div>
        <div className="flex items-center justify-end gap-1 border-t border-border px-2 py-1.5">
          <button
            type="button"
            disabled={allShown}
            onClick={showAll}
            className="rounded-[4px] px-1.5 py-0.5 text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            Show all
          </button>
          <button
            type="button"
            disabled={isDefault}
            onClick={reset}
            className="rounded-[4px] px-1.5 py-0.5 text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            Reset
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Dock header controls: hide the viewer count in one click, and choose which stats show. */
export function StatsHeaderActions() {
  const { visible, setStat } = useStatVisibility()
  const { auth, obsTelemetry } = useDashboard()
  const signedOut = auth.mode !== 'demo' && auth.status !== 'connected'
  // Signed out there is no viewer count to hide, and without OBS as well no figure to choose.
  if (signedOut && !obsTelemetry?.connected) return null
  const label = visible.viewers ? 'Hide viewers' : 'Show viewers'
  return (
    <>
      {!signedOut && <button
        type="button"
        aria-pressed={!visible.viewers}
        aria-label={label}
        data-tooltip-title={label}
        onClick={() => setStat('viewers', !visible.viewers)}
        className={BAR_ICON_BTN}
      >
        {visible.viewers ? <IconEye className="size-3.5" /> : <IconEyeOff className="size-3.5" />}
      </button>}
      <CustomizePopover />
    </>
  )
}

/** Dockable stream stats: the live figures first, then chat activity in the height they leave. */
export function StatsPanel() {
  const { streamInfo, auth, obs, obsTelemetry } = useDashboard()
  const { visible } = useStatVisibility()
  const { visiblePanels } = useLayout()
  const { uptime, recording } = useStreamTimes()
  const now = useNow(2000)
  const rate = chatRate(now)
  const [pane, setPane] = React.useState({ width: 0, height: 0 })
  // A callback, because the measured element comes and goes with the empty state.
  const paneRef = React.useCallback((el: HTMLDivElement | null) => {
    if (!el) return
    const measure = () => setPane((p) => (p.width === el.clientWidth && p.height === el.clientHeight ? p : { width: el.clientWidth, height: el.clientHeight }))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const isDemo = auth.mode === 'demo'
  const signedOut = !isDemo && auth.status !== 'connected'

  const telemetry = obsTelemetry ?? (isDemo ? demoTelemetry(now) : null)
  const obsUp = Boolean(telemetry?.connected)
  // The OBS panel on screen already offers to connect.
  const obsPanelVisible = [...visiblePanels].some((id) => id.startsWith('obs'))
  const obsStreaming = obsUp && Boolean(telemetry?.streaming)

  const values: Record<StatId, StatValue> = {
    chatRate: { value: fmt(rate.perMinute), note: 'per min' },
    viewers: streamInfo.isLive ? { value: fmt(streamInfo.viewerCount) } : DASH,
    uptime: uptime ? { value: uptime } : DASH,
    bitrate:
      obsStreaming && telemetry?.bitrateKbps != null ? { value: `${fmt(telemetry.bitrateKbps)} kbps` } : DASH,
    fps: obsUp && telemetry?.fps != null ? { value: telemetry.fps.toFixed(1) } : DASH,
    dropped: droppedValue(obsUp ? telemetry : null),
    followers: { value: fmt(streamInfo.followerCount) },
    subscribers: { value: fmt(streamInfo.subscriberCount) },
    obsSystem: obsUp
      ? {
          value: telemetry?.cpuUsage != null ? `${telemetry.cpuUsage.toFixed(1)}%` : '—',
          note: telemetry?.memoryMb != null ? `${fmt(telemetry.memoryMb)} MB` : undefined
        }
      : DASH,
    recording: !recording
      ? { value: 'Off', tone: 'muted' }
      : telemetry?.recordingPaused
        ? { value: recording, note: 'Paused', tone: 'warn' }
        : { value: recording, tone: 'live' }
  }

  const audience = STAT_CATALOG.filter((s) => visible[s.id] && !s.obs && s.id !== 'chatRate')
  const output = STAT_CATALOG.filter((s) => visible[s.id] && s.obs)
  // The figures take their room first. The chart gets the rest, up to a cap and never
  // more than the figures have; with too little left it becomes one more figure.
  const groups = [audience, output].filter((g) => g.length)
  const stackedPx = groups.reduce((px, g) => px + GROUP_PX + g.length * ROW_PX, 0)
  const compact = pane.width >= COMPACT_PX && pane.width < WIDE_PX && stackedPx > pane.height && !signedOut && obsUp
  const sideBySide = pane.width >= WIDE_PX || compact
  const figuresPx = !groups.length
    ? 0
    : sideBySide
      ? GROUP_PX + Math.max(...groups.map((g) => g.length)) * ROW_PX
      : stackedPx
  const spare = pane.height - CHART_FRAME_PX
  const plotPx = Math.floor(groups.length ? Math.min(PLOT_MAX_PX, spare - figuresPx, spare / 2) : Math.min(PLOT_MAX_PX, Math.max(PLOT_MIN_PX, spare)))
  const wantsRate = visible.chatRate && !signedOut
  const chart = wantsRate && plotPx >= PLOT_MIN_PX
  const figures = wantsRate && !chart ? [...audience, ...STAT_CATALOG.filter((s) => s.id === 'chatRate')] : audience
  const columns = sideBySide && figures.length > 0 && output.length > 0 && !signedOut && obsUp
  const rows = (list: readonly StatDef[]) => {
    // Side by side, the shorter group keeps the other's row height so the readings line up.
    const missing = columns ? Math.max(figures.length, output.length) - list.length : 0
    return (
      <>
        <dl className="flex flex-col" style={{ flex: `${list.length} 1 0%` }}>
          {list.map((s) => (
            <StatRow
              key={s.id}
              label={s.label}
              // The status bar carries the percentage when there is no room for it here.
              stat={compact && s.id === 'dropped' ? { ...values.dropped, note: undefined } : values[s.id]}
              compact={compact}
            />
          ))}
        </dl>
        {missing > 0 && <div aria-hidden style={{ flex: `${missing} 1 0%` }} />}
      </>
    )
  }

  if (!audience.length && !output.length && !visible.chatRate) {
    return (
      <EmptyState
        icon={<IconEyeOff />}
        title="All stats are hidden"
        description="Choose the readings you want on screen."
        actions={<CustomizePopover labelled />}
      />
    )
  }

  if (signedOut && !audience.length && !output.length) {
    return <EmptyState title={<><ConnectTwitchLink /> to see your chat rate.</>} />
  }

  return (
    <div ref={paneRef} className="flex min-h-0 flex-1 flex-col">
      <ScrollPane>
        {(figures.length > 0 || output.length > 0) && (
          <div className={cn('flex flex-1 divide-border', sideBySide ? 'divide-x' : 'flex-col divide-y')}>
            {figures.length > 0 && (
              <StatGroup title="Audience">
                {signedOut ? (
                  <EmptyState inline className={GROUP_EMPTY} title={<><ConnectTwitchLink /> to see viewers, followers and subscribers.</>} />
                ) : (
                  rows(figures)
                )}
              </StatGroup>
            )}
            {output.length > 0 && (
              <StatGroup title="OBS output">
                {obsUp ? (
                  rows(output)
                ) : obsPanelVisible || !(obs?.error || obs?.status === 'connecting') ? (
                  <EmptyState inline className={GROUP_EMPTY} title={<><ConnectObsLink /> to see bitrate, FPS and dropped frames.</>} />
                ) : (
                  <div className="flex flex-1 flex-col [&>div]:justify-start [&>div]:px-3 [&>div]:py-4">
                    <ObsDisconnected panelId="stats" />
                  </div>
                )}
              </StatGroup>
            )}
          </div>
        )}
        {chart && <ChatRateChart {...rate} plotPx={plotPx} />}
      </ScrollPane>
    </div>
  )
}

function droppedValue(t: ObsTelemetry | null | undefined): StatValue {
  if (!t || t.droppedFrames == null) return DASH
  const total = t.totalFrames ?? 0
  const pct = total > 0 ? (t.droppedFrames / total) * 100 : 0
  return {
    value: fmt(t.droppedFrames),
    note: `${pct.toFixed(1)}%`,
    tone: pct > 2 ? 'bad' : pct > 0.5 ? 'warn' : 'default'
  }
}
