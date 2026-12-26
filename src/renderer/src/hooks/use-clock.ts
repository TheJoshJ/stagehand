import { useSyncExternalStore } from 'react'

import { formatElapsed } from '@/lib/format'
import { useDashboard } from '@/state/dashboard'

/*
 * The one clock behind every running time on screen. All readers share a single
 * timer and get the same `now` in the same render, so two clocks can never disagree.
 */
let now = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    now = Date.now()
    timer = setInterval(() => {
      now = Date.now()
      for (const l of listeners) l()
    }, 1000)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) clearInterval(timer)
  }
}

export function useClock(): number {
  return useSyncExternalStore(subscribe, () => now)
}

/** Elapsed stream and recording time as `HH:MM:SS`; empty while not running. */
export function useStreamTimes(): { uptime: string; recording: string } {
  const { liveSince, recordSince, obsTelemetry } = useDashboard()
  const at = useClock()
  return {
    uptime: liveSince === null ? '' : formatElapsed(at - liveSince),
    recording:
      recordSince === null
        ? ''
        : obsTelemetry?.recordingPaused
          ? obsTelemetry.recordTimecode.split('.')[0]
          : formatElapsed(at - recordSince)
  }
}
