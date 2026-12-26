import * as React from 'react'
import { IconAdjustmentsHorizontal, IconEye, IconEyeOff } from '@tabler/icons-react'

import type { ChatMessage, ObsTelemetry } from '@shared/types'
import { cn } from '@/lib/utils'
import { readStorage, writeStorage } from '@/lib/storage'
import { useDashboard } from '@/state/dashboard'
import { ObsDisconnected } from '@/components/stream/obs-panel'
import { TwitchConnectButton } from '@/components/stream/twitch-connect'
import { buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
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
  { id: 'uptime', label: 'Uptime', defaultVisible: true },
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

function useStatVisibility() {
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

/** Re-renders every `ms` while `enabled`, returning the current time. */
function useNow(ms: number, enabled = true): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!enabled) return
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(id)
  }, [ms, enabled])
  return now
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':')
}

/** OBS timecodes look like `01:02:03.456`; the milliseconds are noise here. */
function trimTimecode(tc: string): string {
  return tc.split('.')[0] || tc
}

const CHAT_WINDOW_MS = 60_000

function chatPerMinute(chat: ChatMessage[], now: number): number {
  let count = 0
  // Chat is chronological: walk back from the newest until we leave the window.
  for (let i = chat.length - 1; i >= 0; i--) {
    const ts = chat[i].timestamp
    if (now - ts > CHAT_WINDOW_MS) break
    if (ts <= now + 5_000) count++
  }
  return count
}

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

/** One reading: label left, figure right, so every number shares an edge. Rows stretch to use the pane, up to a readable gap. */
function StatRow({ label, stat }: { label: string; stat: StatValue }) {
  return (
    <div className="flex max-h-24 min-h-8 flex-1 items-center justify-between gap-3 border-b border-border last:border-b-0">
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-baseline gap-1.5 tabular-nums">
        {stat.note && <span className="truncate text-xs text-muted-foreground">{stat.note}</span>}
        <span className={cn('stat-value font-semibold whitespace-nowrap', TONE_TEXT[stat.tone ?? 'default'])}>{stat.value}</span>
      </dd>
    </div>
  )
}

function StatGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-1 flex-col px-3 pt-2 pb-1">
      <h3 className="flex h-6 shrink-0 items-center text-xs font-semibold text-foreground">{title}</h3>
      {children}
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
            <span className="text-2xs text-muted-foreground">Stream without watching the number</span>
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
            className="rounded-[4px] px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            Show all
          </button>
          <button
            type="button"
            disabled={isDefault}
            onClick={reset}
            className="rounded-[4px] px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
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

/** Dockable stream stats: what matters on air first, then audience and OBS readings in two aligned columns. */
export function StatsPanel() {
  const { streamInfo, chat, auth, obsTelemetry } = useDashboard()
  const { visible } = useStatVisibility()

  const isDemo = auth.mode === 'demo'
  const signedOut = !isDemo && auth.status !== 'connected'
  const isLive = streamInfo.isLive
  const startedAtMs = streamInfo.startedAt ? Date.parse(streamInfo.startedAt) : NaN
  const ticking = isLive && Number.isFinite(startedAtMs) && visible.uptime
  const clock = useNow(1000, ticking)
  const slowClock = useNow(2000)

  const telemetry = obsTelemetry ?? (isDemo ? demoTelemetry(slowClock) : null)
  const obsUp = Boolean(telemetry?.connected)
  const obsStreaming = obsUp && Boolean(telemetry?.streaming)

  const values: Record<StatId, StatValue> = {
    viewers: isLive ? { value: fmt(streamInfo.viewerCount) } : DASH,
    uptime: ticking ? { value: formatDuration(clock - startedAtMs) } : DASH,
    bitrate:
      obsStreaming && telemetry?.bitrateKbps != null ? { value: `${fmt(telemetry.bitrateKbps)} kbps` } : DASH,
    fps: obsUp && telemetry?.fps != null ? { value: telemetry.fps.toFixed(1) } : DASH,
    dropped: droppedValue(obsUp ? telemetry : null),
    chatRate: { value: `${fmt(chatPerMinute(chat, slowClock))}/min` },
    followers: { value: fmt(streamInfo.followerCount) },
    subscribers: { value: fmt(streamInfo.subscriberCount) },
    obsSystem: obsUp
      ? {
          value: telemetry?.cpuUsage != null ? `${telemetry.cpuUsage.toFixed(1)}%` : '—',
          note: telemetry?.memoryMb != null ? `${fmt(telemetry.memoryMb)} MB` : undefined
        }
      : DASH,
    recording: !telemetry?.recording
      ? { value: 'Off', tone: 'muted' }
      : telemetry.recordingPaused
        ? { value: trimTimecode(telemetry.recordTimecode), note: 'Paused', tone: 'warn' }
        : { value: trimTimecode(telemetry.recordTimecode) || 'On', tone: 'live' }
  }

  const headline = (['viewers', 'uptime'] as const).filter((id) => visible[id])
  const audience = STAT_CATALOG.filter((s) => visible[s.id] && !s.obs && s.id !== 'viewers' && s.id !== 'uptime')
  const output = STAT_CATALOG.filter((s) => visible[s.id] && s.obs)
  const rows = (list: readonly StatDef[]) => (
    <dl className="stat-rows flex flex-1 flex-col" style={{ minHeight: list.length * 32 }}>
      {list.map((s) => (
        <StatRow key={s.id} label={s.label} stat={values[s.id]} />
      ))}
    </dl>
  )

  if (!headline.length && !audience.length && !output.length) {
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
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full flex-col">
        {headline.length > 0 &&
          !signedOut &&
          (isLive ? (
            <dl className="flex shrink-0 border-b border-border bg-panel">
              {headline.map((id) => (
                <div key={id} className="min-w-0 flex-1 border-r border-border px-3 py-2 last:border-r-0">
                  <dt className="text-xs text-muted-foreground">{id === 'viewers' ? 'Viewers' : 'Uptime'}</dt>
                  <dd className="truncate text-lg font-semibold tabular-nums">{values[id].value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="flex min-h-10 shrink-0 items-center border-b border-border bg-panel px-3 text-xs text-muted-foreground">
              {headline.length > 1 ? 'Viewers and uptime appear' : headline[0] === 'viewers' ? 'Viewers appear' : 'Uptime appears'}{' '}
              here when you go live.
            </p>
          ))}
        <div className="flex flex-1 flex-col @[380px]:flex-row @[380px]:divide-x @[380px]:divide-border">
          {audience.length > 0 && (
            <StatGroup title="Audience">
              {signedOut ? (
                <EmptyState
                  inline
                  className="flex-1"
                  title="Twitch is not connected"
                  description="Sign in for viewers, followers and subscribers."
                  actions={<TwitchConnectButton variant="outline" />}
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
      </div>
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
