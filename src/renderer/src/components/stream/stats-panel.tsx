import * as React from 'react'
import { IconAdjustmentsHorizontal, IconEye, IconEyeOff } from '@tabler/icons-react'

import type { ChatMessage, ObsTelemetry } from '@shared/types'
import { cn } from '@/lib/utils'
import { useDashboard } from '@/state/dashboard'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'

/* ------------------------------------------------------------------ */
/* Stat catalog & persisted visibility                                 */
/* ------------------------------------------------------------------ */

export type StatId =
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
  /** Backed by the OBS Studio plugin's telemetry. */
  obs?: boolean
}

export const STAT_CATALOG: readonly StatDef[] = [
  { id: 'viewers', label: 'Viewers', defaultVisible: true },
  { id: 'uptime', label: 'Uptime', defaultVisible: true },
  { id: 'bitrate', label: 'Bitrate', defaultVisible: true, obs: true },
  { id: 'fps', label: 'FPS', defaultVisible: true, obs: true },
  { id: 'dropped', label: 'Dropped Frames', defaultVisible: true, obs: true },
  { id: 'chatRate', label: 'Chat Rate', defaultVisible: true },
  { id: 'followers', label: 'Followers', defaultVisible: true },
  { id: 'subscribers', label: 'Subscribers', defaultVisible: true },
  { id: 'obsSystem', label: 'OBS CPU / RAM', defaultVisible: false, obs: true },
  { id: 'recording', label: 'Recording', defaultVisible: false, obs: true }
]

export const STATS_VISIBLE_KEY = 'stagehand.stats.visible'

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
  try {
    return parseVisibility(localStorage.getItem(STATS_VISIBLE_KEY))
  } catch {
    return DEFAULT_VISIBILITY
  }
}

// One shared snapshot per window; `storage` events keep popout windows in sync.
let visibility: Visibility = readVisibility()
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

function setVisibility(next: Visibility) {
  visibility = next
  try {
    localStorage.setItem(STATS_VISIBLE_KEY, JSON.stringify(next))
  } catch {
    // ignore storage failures
  }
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

/* ------------------------------------------------------------------ */
/* Live values                                                         */
/* ------------------------------------------------------------------ */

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

type Tone = 'default' | 'muted' | 'warn' | 'bad'

interface StatValue {
  value: string
  detail?: string
  tone?: Tone
}

const DASH: StatValue = { value: '—', tone: 'muted' }

/* ------------------------------------------------------------------ */
/* UI                                                                  */
/* ------------------------------------------------------------------ */

const BAR_ICON_BTN =
  'flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors outline-none hover:bg-[#1f1f1d] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:bg-[#1f1f1d] data-popup-open:text-foreground'

function StatTile({ label, stat }: { label: string; stat: StatValue }) {
  const tone = stat.tone ?? 'default'
  return (
    <div
      className={cn(
        'flex min-w-0 flex-col gap-1 rounded-md border bg-[#111110] px-3 py-2.5',
        tone === 'warn' ? 'border-amber-500/30' : tone === 'bad' ? 'border-red-500/35' : 'border-[#222220]'
      )}
    >
      <span className="truncate text-[10.5px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
        {label}
      </span>
      <span
        className={cn(
          'truncate font-display text-[19px] leading-none font-semibold tabular-nums',
          tone === 'muted' && 'text-muted-foreground/70',
          tone === 'warn' && 'text-amber-300',
          tone === 'bad' && 'text-red-400',
          tone === 'default' && 'text-[#faf9f5]'
        )}
      >
        {stat.value}
      </span>
      {stat.detail && <span className="truncate text-[11px] text-muted-foreground/75">{stat.detail}</span>}
    </div>
  )
}

function CustomizePopover({
  open,
  onOpenChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { visible, setStat, showAll, reset } = useStatVisibility()
  const allShown = STAT_CATALOG.every((s) => visible[s.id])
  const isDefault = STAT_CATALOG.every((s) => visible[s.id] === DEFAULT_VISIBILITY[s.id])
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger aria-label="Customize stats" data-tooltip-title="Customize stats" className={BAR_ICON_BTN}>
        <IconAdjustmentsHorizontal className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0 select-none">
        <div className="flex h-8 items-center border-b border-[#2e2e2c] px-3">
          <span className="font-display text-[12.5px] font-semibold tracking-wide text-[#faf9f5]">Visible stats</span>
        </div>
        <label className="flex cursor-pointer items-center justify-between gap-3 border-b border-[#2e2e2c] bg-[#1a1a18] px-3 py-2">
          <span className="flex min-w-0 flex-col">
            <span className="text-[12.5px] text-foreground">Hide viewers</span>
            <span className="text-[11px] text-muted-foreground">Stream without watching the number</span>
          </span>
          <Switch size="sm" checked={!visible.viewers} onCheckedChange={(on) => setStat('viewers', !on)} />
        </label>
        <div className="flex flex-col py-1">
          {STAT_CATALOG.filter((s) => s.id !== 'viewers').map((s) => (
            <label
              key={s.id}
              className="flex cursor-pointer items-center justify-between gap-3 px-3 py-[5px] hover:bg-[#262624]"
            >
              <span className="truncate text-[12.5px] text-foreground/90">{s.label}</span>
              <Switch size="sm" checked={visible[s.id]} onCheckedChange={(on) => setStat(s.id, on)} />
            </label>
          ))}
        </div>
        <div className="flex items-center justify-end gap-1 border-t border-[#2e2e2c] px-2 py-1.5">
          <button
            type="button"
            disabled={allShown}
            onClick={showAll}
            className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            Show all
          </button>
          <button
            type="button"
            disabled={isDefault}
            onClick={reset}
            className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            Reset
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function StatusDot({ className }: { className: string }) {
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', className)} />
}

/** Dockable Stream Stats board: live broadcast telemetry with per-stat visibility. */
export function StatsPanel() {
  const { streamInfo, chat, auth, obsTelemetry, isBroadcastLive } = useDashboard()
  const { visible, setStat } = useStatVisibility()
  const [customizeOpen, setCustomizeOpen] = React.useState(false)

  const isDemo = auth.mode === 'demo'
  const isLive = streamInfo.isLive
  const startedAtMs = streamInfo.startedAt ? Date.parse(streamInfo.startedAt) : NaN
  const ticking = isLive && Number.isFinite(startedAtMs) && visible.uptime
  const clock = useNow(1000, ticking)
  const slowClock = useNow(2000)

  const telemetry = isDemo ? demoTelemetry(slowClock) : obsTelemetry
  const obsUp = Boolean(telemetry?.connected)
  const obsStreaming = obsUp && Boolean(telemetry?.streaming)

  const values: Record<StatId, StatValue> = {
    viewers: isLive ? { value: fmt(streamInfo.viewerCount), detail: 'Watching now' } : { value: 'Offline', tone: 'muted' },
    uptime:
      isLive && Number.isFinite(startedAtMs)
        ? { value: formatDuration(clock - startedAtMs), detail: 'Live' }
        : { value: 'Offline', tone: 'muted' },
    bitrate:
      obsStreaming && telemetry?.bitrateKbps != null
        ? { value: `${fmt(telemetry.bitrateKbps)} kbps`, detail: 'OBS output' }
        : { ...DASH, detail: obsUp ? 'Not streaming' : undefined },
    fps:
      obsUp && telemetry?.fps != null
        ? { value: telemetry.fps.toFixed(1), detail: 'Render FPS' }
        : DASH,
    dropped: droppedValue(obsUp ? telemetry : null),
    chatRate: { value: `${fmt(chatPerMinute(chat, slowClock))}/min`, detail: 'Last 60 seconds' },
    followers: { value: fmt(streamInfo.followerCount) },
    subscribers: { value: fmt(streamInfo.subscriberCount) },
    obsSystem:
      obsUp && (telemetry?.cpuUsage != null || telemetry?.memoryMb != null)
        ? {
            value: [
              telemetry?.cpuUsage != null ? `${telemetry.cpuUsage.toFixed(1)}%` : null,
              telemetry?.memoryMb != null ? `${fmt(telemetry.memoryMb)} MB` : null
            ]
              .filter(Boolean)
              .join(' · ')
          }
        : DASH,
    recording: !obsUp
      ? DASH
      : telemetry?.recording
        ? telemetry.recordingPaused
          ? { value: 'Paused', tone: 'warn', detail: trimTimecode(telemetry.recordTimecode) || undefined }
          : { value: trimTimecode(telemetry.recordTimecode) || 'Recording', detail: 'Recording' }
        : { value: 'Off', tone: 'muted' }
  }

  const shown = STAT_CATALOG.filter((s) => visible[s.id])
  const needsObsHint = !isDemo && !obsTelemetry?.connected && shown.some((s) => s.obs)

  const status = isDemo
    ? { label: 'Demo', dot: 'bg-muted-foreground/45', text: 'text-muted-foreground' }
    : isBroadcastLive
      ? { label: 'Live', dot: 'bg-[#ff4d4d]', text: 'text-foreground' }
      : { label: 'Offline', dot: 'bg-muted-foreground/35', text: 'text-muted-foreground' }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col bg-[#0a0a0a]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[#1f1f1e] bg-[#0c0c0b] pr-1.5 pl-3 select-none">
        <span className={cn('flex items-center gap-1.5 font-display text-[12.5px] font-medium tracking-wide', status.text)}>
          <StatusDot className={status.dot} />
          {status.label}
        </span>
        <span
          className="hidden items-center gap-1.5 text-[11px] text-muted-foreground @[320px]:flex"
          data-tooltip-title={obsUp ? 'OBS connected' : 'OBS not connected'}
        >
          <span aria-hidden className="text-[#3a3a38]">
            ·
          </span>
          <StatusDot className={obsUp ? 'bg-emerald-400/90' : 'bg-muted-foreground/30'} />
          OBS
        </span>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            aria-pressed={!visible.viewers}
            aria-label={visible.viewers ? 'Hide viewers' : 'Show viewers'}
            data-tooltip-title={visible.viewers ? 'Hide viewers' : 'Show viewers'}
            onClick={() => setStat('viewers', !visible.viewers)}
            className={BAR_ICON_BTN}
          >
            {visible.viewers ? <IconEye className="size-3.5" /> : <IconEyeOff className="size-3.5" />}
          </button>
          <CustomizePopover open={customizeOpen} onOpenChange={setCustomizeOpen} />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
        {shown.length === 0 ? (
          <div className="flex h-full min-h-32 flex-col items-center justify-center gap-2.5 text-center">
            <span className="text-[12.5px] text-muted-foreground">All stats hidden</span>
            <button
              type="button"
              onClick={() => setCustomizeOpen(true)}
              className="flex h-7 items-center gap-1.5 rounded-[5px] border border-[#2e2e2c] bg-[#151514] px-2.5 text-[12px] text-foreground transition-colors outline-none hover:bg-[#1f1f1d] focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <IconAdjustmentsHorizontal className="size-3.5" />
              Customize
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 @[440px]:grid-cols-3 @[680px]:grid-cols-4">
            {shown.map((s) => (
              <StatTile key={s.id} label={s.label} stat={values[s.id]} />
            ))}
          </div>
        )}
      </div>

      {needsObsHint && (
        <div className="shrink-0 truncate border-t border-[#1f1f1e] px-3 py-1.5 text-[11px] text-muted-foreground/75">
          Connect the OBS Studio plugin for bitrate, FPS &amp; dropped frames.
        </div>
      )}
    </div>
  )
}

function droppedValue(t: ObsTelemetry | null | undefined): StatValue {
  if (!t || t.droppedFrames == null) return DASH
  const total = t.totalFrames ?? 0
  const pct = total > 0 ? (t.droppedFrames / total) * 100 : 0
  return {
    value: `${fmt(t.droppedFrames)} (${pct.toFixed(1)}%)`,
    detail: total > 0 ? `of ${fmt(total)} frames` : undefined,
    tone: pct > 2 ? 'bad' : pct > 0.5 ? 'warn' : 'default'
  }
}
