import type * as React from 'react'

import { cn } from '@/lib/utils'
import { connectionView, TONE_DOT } from '@/lib/connection'
import { formatNumber } from '@/lib/format'
import { useNow } from '@/hooks/use-now'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'

function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}

function Item({
  label,
  hint,
  onClick,
  className,
  children
}: {
  /** What a click does, for the tooltip and assistive tech. */
  label: string
  hint?: string
  onClick: () => void
  className?: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      data-tooltip-title={label}
      data-tooltip-desc={hint}
      data-tooltip-side="top"
      onClick={onClick}
      className={cn(
        'flex h-full min-w-0 items-center gap-1.5 px-2 whitespace-nowrap transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80 focus-visible:ring-inset',
        className
      )}
    >
      {children}
    </button>
  )
}

const Dot = ({ className }: { className: string }) => (
  <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', className)} />
)

/**
 * Always-visible broadcast state, in every window: stream and Twitch on the
 * left, OBS health on the right. Each item opens the panel that controls it;
 * the least urgent readings drop out first as the window narrows.
 */
export function StatusBar() {
  const { auth, streamInfo, obs, isBroadcastLive } = useDashboard()
  const { openPanel } = useLayout()
  const { openSettings } = useShell()
  const conn = connectionView(auth)
  const connected = obs?.status === 'connected'
  const t = connected ? obs.telemetry : null
  const onAir = isBroadcastLive || Boolean(t?.streaming)
  const startedAt = streamInfo.startedAt ? Date.parse(streamInfo.startedAt) : NaN
  const now = useNow(1000, isBroadcastLive && Number.isFinite(startedAt))
  const time =
    isBroadcastLive && Number.isFinite(startedAt) ? elapsed(now - startedAt) : t?.streaming ? t.streamTimecode.split('.')[0] : ''

  const dropped = t?.droppedFrames ?? null
  const percent = dropped !== null && t?.totalFrames ? (dropped / t.totalFrames) * 100 : 0
  const twitch = conn.isDemo
    ? 'Demo mode'
    : auth.status === 'error'
      ? 'Twitch session expired'
      : conn.isAuthed
        ? auth.broadcaster?.displayName || 'Twitch connected'
        : conn.channel
          ? `Watching #${conn.channel}`
          : 'Not signed in to Twitch'

  return (
    <footer
      aria-label="Status"
      className="@container flex h-[25px] shrink-0 items-stretch justify-between border-t border-border bg-panel text-2xs text-muted-foreground tabular-nums select-none"
    >
      <div className="flex min-w-0 items-stretch">
        <Item
          label="Open Controls"
          onClick={() => openPanel('controls')}
          className={cn('shrink-0 font-semibold', onAir ? 'bg-live/12 text-live hover:bg-live/20 hover:text-live' : 'text-foreground')}
        >
          <Dot className={onAir ? 'bg-live' : 'bg-[#7a7972]'} />
          {onAir ? 'Live' : 'Offline'}
          {time && <span>{time}</span>}
        </Item>
        <Item label="Twitch account" hint={conn.channel ? `Chat: #${conn.channel}` : undefined} onClick={openSettings}>
          <Dot className={auth.status === 'error' ? 'bg-warn' : TONE_DOT[conn.tone]} />
          <span className="truncate">{twitch}</span>
        </Item>
      </div>
      <div className="flex shrink-0 items-stretch">
        {t && (
          <>
            {t.recording && (
              <Item
                label="Open OBS outputs"
                onClick={() => openPanel('obs')}
                className={cn('hidden @[560px]:flex', t.recordingPaused ? 'text-warn' : 'text-foreground')}
              >
                <Dot className={t.recordingPaused ? 'bg-warn' : 'bg-live'} />
                {t.recordingPaused ? 'Rec paused' : 'Rec'} {t.recordTimecode.split('.')[0]}
              </Item>
            )}
            <Item label="Open Stats" onClick={() => openPanel('stats')} className="hidden gap-3.5 @[760px]:flex">
              {t.streaming && t.bitrateKbps != null && <span>{formatNumber(Math.round(t.bitrateKbps))} kbps</span>}
              {t.streaming && dropped !== null && (
                <span className={percent > 2 ? 'text-danger' : percent > 0.5 ? 'text-warn' : undefined}>
                  Dropped {formatNumber(dropped)} ({percent.toFixed(1)}%)
                </span>
              )}
              {t.cpuUsage != null && <span className="hidden @[900px]:inline">CPU {t.cpuUsage.toFixed(1)}%</span>}
              {t.fps != null && <span>{t.fps.toFixed(1)} FPS</span>}
            </Item>
          </>
        )}
        {connected ? (
          <Item label="Open OBS Studio" onClick={() => openPanel('obs')}>
            <Dot className="bg-live" />
            OBS
            {obs.scene && <span className="hidden max-w-[180px] truncate text-foreground @[480px]:inline">{obs.scene}</span>}
          </Item>
        ) : (
          <Item label="OBS settings" hint={obs?.error || undefined} onClick={openSettings}>
            <Dot
              className={
                obs?.status === 'connecting' ? 'animate-pulse bg-warn' : obs?.status === 'error' ? 'bg-danger' : 'bg-[#7a7972]'
              }
            />
            {obs?.status === 'connecting' ? 'OBS connecting' : 'OBS not connected'}
          </Item>
        )}
      </div>
    </footer>
  )
}
