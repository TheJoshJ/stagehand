import * as React from 'react'

import { connectionView, TONE_DOT } from '@/lib/connection'
import { cn } from '@/lib/utils'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Column } from '@/components/ui/panel'
import { ScrollPane } from '@/components/ui/scroll-pane'
import { EmptyState } from '@/components/ui/empty-state'
import { ChatModesCard } from '@/components/stream/chat-modes-card'
import { StreamOutput } from '@/components/stream/obs-panel'
import { ConnectTwitchLink } from '@/components/stream/twitch-connect'
import { QuickActionsCard } from '@/components/stream/quick-actions-card'
import { StreamInfoCard } from '@/components/stream/stream-info-card'

/** What opening the announce field takes. */
const ANNOUNCE_PX = 40

/**
 * Marks its content `data-roomy` while the taller version fits the pane without
 * scrolling, and `data-short` when even the normal one does not. Sizes are tried
 * tallest first on every resize, so it cannot flip back and forth.
 */
function FitHeight({ children }: { children: React.ReactNode }) {
  const ref = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    const el = ref.current
    const box = el?.parentElement?.parentElement
    if (!el || !box) return
    let height = 0
    const fit = () => {
      // In a pane that has not changed, opening the announce field must not move the rest.
      const same = box.clientHeight === height
      const wasRoomy = same && el.hasAttribute('data-roomy')
      const wasShort = el.hasAttribute('data-short')
      height = box.clientHeight
      el.removeAttribute('data-short')
      el.toggleAttribute('data-roomy', true)
      if (el.offsetHeight + (wasRoomy ? 0 : ANNOUNCE_PX) <= height) return
      el.removeAttribute('data-roomy')
      el.toggleAttribute('data-short', el.offsetHeight > height + (same && !wasShort ? ANNOUNCE_PX : 0))
    }
    fit()
    const size = new ResizeObserver(fit)
    size.observe(box)
    size.observe(el)
    return () => size.disconnect()
  }, [])
  return (
    <div ref={ref} className="group/pane flex flex-col">
      {children}
    </div>
  )
}

/**
 * Go live (with OBS connected), stream info, quick actions and chat modes.
 * `embedded` renders without the Column wrapper (the dock pane supplies one).
 */
export function StreamColumn({ style, embedded = false }: { style?: React.CSSProperties; embedded?: boolean }) {
  const { auth, obs } = useDashboard()
  const { readOnly } = connectionView(auth)

  const { visiblePanels } = useLayout()

  // An OBS or Outputs panel on screen already has Go live, unless its stream row is hidden.
  const streamRow = obs?.telemetry?.streaming || !obs?.prefs.hideOutputs.includes('stream')
  const launchVisible = streamRow && [...visiblePanels].some((id) => id === 'obs' || id === 'obs-outputs')
  const output = obs?.status === 'connected' && !launchVisible && <StreamOutput obs={obs} showRecording />
  const body = (
    <ScrollPane>
      {readOnly ? (
        <>
          {output}
          <EmptyState
            title={<><ConnectTwitchLink /> to edit your title, tags, ads and chat modes.</>}
          />
        </>
      ) : (
        <FitHeight>
          {output}
          <StreamInfoCard />
          <QuickActionsCard />
          <ChatModesCard />
        </FitHeight>
      )}
    </ScrollPane>
  )

  if (embedded) {
    return (
      <div className="flex min-h-0 flex-1 flex-col" style={style}>
        {body}
      </div>
    )
  }

  return (
    <Column style={style} aria-label="Stream controls">
      {body}
    </Column>
  )
}

/** Dock header status for Controls: only what the status bar does not already say. */
export function ControlsStatus() {
  const { auth } = useDashboard()
  if (!connectionView(auth).isDemo) return null
  return (
    <span className="flex items-center gap-1.5 pr-1 text-xs text-muted-foreground">
      <span className={cn('size-1.5 rounded-full', TONE_DOT.demo)} />
      Demo
    </span>
  )
}
