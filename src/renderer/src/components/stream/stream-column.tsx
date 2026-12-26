import type * as React from 'react'
import { IconLock } from '@tabler/icons-react'

import { connectionView, TONE_DOT } from '@/lib/connection'
import { cn } from '@/lib/utils'
import { useDashboard } from '@/state/dashboard'
import { Column } from '@/components/ui/panel'
import { EmptyState } from '@/components/ui/empty-state'
import { ChatModesCard } from '@/components/stream/chat-modes-card'
import { StreamOutput } from '@/components/stream/obs-panel'
import { QuickActionsCard } from '@/components/stream/quick-actions-card'
import { StreamInfoCard } from '@/components/stream/stream-info-card'
import { TwitchConnectButton } from '@/components/stream/twitch-connect'

/**
 * Go live (with OBS connected), stream info, quick actions and chat modes.
 * `embedded` renders without the Column wrapper (the dock pane supplies one).
 */
export function StreamColumn({ style, embedded = false }: { style?: React.CSSProperties; embedded?: boolean }) {
  const { auth, obs } = useDashboard()
  const { readOnly } = connectionView(auth)
  const expired = auth.status === 'error'

  const body = (
    <div className="@container flex min-h-0 flex-1 flex-col overflow-y-auto">
      {obs?.status === 'connected' && <StreamOutput obs={obs} />}
      {readOnly ? (
        <EmptyState
          icon={<IconLock />}
          title={expired ? 'Your Twitch session expired' : 'Sign in to control your stream'}
          description="Edit the title, category and tags, run ads, send announcements and set chat modes."
          actions={<TwitchConnectButton variant="outline" />}
        />
      ) : (
        <>
          <StreamInfoCard />
          <QuickActionsCard />
          <ChatModesCard />
        </>
      )}
    </div>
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
