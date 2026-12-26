import * as React from 'react'
import { IconAdjustmentsHorizontal, IconEye, IconEyeOff } from '@tabler/icons-react'

import type { ObsTelemetry } from '@shared/types'
import { chatRate, type ChatMinute } from '@/lib/chat-rate'
import { formatClock } from '@/lib/format'
import { cn } from '@/lib/utils'
import { readStorage, writeStorage } from '@/lib/storage'
import { useNow } from '@/hooks/use-now'
import { useStreamTimes } from '@/hooks/use-clock'
import { useDashboard } from '@/state/dashboard'
import { ObsDisconnected } from '@/components/stream/obs-panel'
import { PopoutSignInLink } from '@/components/stream/twitch-connect'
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

/** One reading: label left, figure right, so every number in a column shares an edge. */
function StatRow({ label, stat }: { label: string; stat: StatValue }) {
  return (
    <div className="flex h-7 shrink-0 items-baseline justify-between gap-3 leading-7">
      <dt className="min-w-0 truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="flex shrink-0 items-baseline gap-2 whitespace-nowrap tabular-nums">
        {stat.note && <span className="text-xs text-muted-foreground">{stat.note}</span>}
        <span className={cn('text-base leading-7 font-semibold', TONE_TEXT[stat.tone ?? 'default'])}>{stat.value}</span>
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

/** Messages per clock minute since the first one Stagehand knows about, up to half an hour. Takes the height the readings leave. */
function ChatRateChart({ perMinute, minutes }: { perMinute: number; minutes: ChatMinute[] }) {
  const peak = Math.max(1, ...minutes.map((m) => m.count))
  return (
    <section className="flex min-h-[136px] flex-1 flex-col border-t border-border px-3 pt-2 pb-2 first:border-t-0">
      <div className="flex h-7 shrink-0 items-baseline justify-between gap-3 leading-7">
        <h3 className="text-xs font-semibold text-foreground">Chat messages per minute</h3>
        <span className="flex items-baseline gap-2 whitespace-nowrap tabular-nums">
          <span className="text-xs text-muted-foreground">Last 60s</span>
          <span className="text-base leading-7 font-semibold">{fmt(perMinute)}</span>
        </span>
      </div>
      <div
        role="img"
        aria-label={`Messages per minute since ${formatClock(minutes[0].start)}: ${minutes.map((m) => m.count).join(', ')}`}
        className="mt-1 flex max-h-96 min-h-0 flex-1 gap-2 text-xs text-muted-foreground tabular-nums"
      >
        <div className="flex shrink-0 flex-col justify-between pb-5 text-right leading-none">
          <span>{fmt(peak)}</span>
          <span>0</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 gap-0.5 border-t border-b border-t-border border-b-strong">
            {minutes.map((m, i) => (
              <div
                key={m.start}
                data-tooltip-title={`${fmt(m.count)} ${m.count === 1 ? 'message' : 'messages'}`}
                data-tooltip-desc={i === minutes.length - 1 ? `${formatClock(m.start)}, so far` : formatClock(m.start)}
                data-tooltip-side="top"
                className="group/bar flex min-w-0 flex-1 items-end justify-center"
              >
                <span
                  className={cn(
                    'w-full max-w-6 rounded-t-[3px] bg-[#8b897e] group-hover/bar:bg-foreground',
                    // The current minute is still filling up.
                    i === minutes.length - 1 && 'opacity-60'
                  )}
                  style={{ height: `${(m.count / peak) * 100}%` }}
                />
              </div>
            ))}
          </div>
          <div className="flex h-5 shrink-0 items-end justify-between leading-none">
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
        <IconAdjustmentsHorizontal className="size-3.5" />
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
          <Switch size="sm" checked={!visible.viewers} onCheckedChange={(on) => setStat('viewers', !on)} />
        </label>
        <div className="flex flex-col py-1">
          {STAT_CATALOG.filter((s) => s.id !== 'viewers').map((s) => (
            <label
              key={s.id}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-[5px] hover:bg-hover"
            >
              <span className="truncate text-sm text-foreground/90">{s.label}</span>
              <Switch size="sm" checked={visible[s.id]} onCheckedChange={(on) => setStat(s.id, on)} />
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
  const label = visible.viewers ? 'Hide viewers' : 'Show viewers'
  return (
    <>
      <button
        type="button"
        aria-pressed={!visible.viewers}
        aria-label={label}
        data-tooltip-title={label}
        onClick={() => setStat('viewers', !visible.viewers)}
        className={BAR_ICON_BTN}
      >
        {visible.viewers ? <IconEye className="size-3.5" /> : <IconEyeOff className="size-3.5" />}
      </button>
      <CustomizePopover />
    </>
  )
}

/** Dockable stream stats: compact audience and OBS readings, then chat activity in the height that is left. */
export function StatsPanel() {
  const { streamInfo, auth, obsTelemetry } = useDashboard()
  const { visible } = useStatVisibility()
  const { uptime, recording } = useStreamTimes()
  const now = useNow(2000)
  const rate = chatRate(now)

  const isDemo = auth.mode === 'demo'
  const signedOut = !isDemo && auth.status !== 'connected'

  const telemetry = obsTelemetry ?? (isDemo ? demoTelemetry(now) : null)
  const obsUp = Boolean(telemetry?.connected)
  const obsStreaming = obsUp && Boolean(telemetry?.streaming)

  const values: Record<Exclude<StatId, 'chatRate'>, StatValue> = {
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
  const chart = visible.chatRate && !signedOut
  const rows = (list: readonly StatDef[]) => (
    <dl>{list.map((s) => s.id !== 'chatRate' && <StatRow key={s.id} label={s.label} stat={values[s.id]} />)}</dl>
  )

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

  return (
    <ScrollPane>
      {(audience.length > 0 || output.length > 0) && (
        <div
          className={cn(
            'flex flex-col divide-y divide-border @[340px]:flex-row @[340px]:divide-x @[340px]:divide-y-0',
            !chart && 'flex-1'
          )}
        >
          {audience.length > 0 && (
            <StatGroup title="Audience">
              {signedOut ? (
                <EmptyState
                  inline
                  className="flex-1"
                  title="Viewers, followers and subscribers appear here."
                  actions={<PopoutSignInLink />}
                />
              ) : (
                rows(audience)
              )}
            </StatGroup>
          )}
          {output.length > 0 && (
            <StatGroup title="OBS output">
              {obsUp ? (
                rows(output)
              ) : (
                <div className="flex flex-1 flex-col justify-center">
                  <ObsDisconnected inline />
                </div>
              )}
            </StatGroup>
          )}
        </div>
      )}
      {chart && <ChatRateChart {...rate} />}
    </ScrollPane>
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
