import type * as React from 'react'
import { IconBrandTwitch, IconLock } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { connectionView, TONE_DOT } from '@/lib/connection'
import { useDashboard, useShell } from '@/state/dashboard'
import { Column } from '@/components/panel'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'
import { ChatModesCard } from '@/components/stream/chat-modes-card'
import { QuickActionsCard } from '@/components/stream/quick-actions-card'
import { StreamInfoCard } from '@/components/stream/stream-info-card'

/**
 * Stream Info, Quick Controls and Chat Modes.
 * `embedded` renders without the Column wrapper or the locked banner (the host header shows status).
 */
export function StreamColumn({ style, embedded = false }: { style?: React.CSSProperties; embedded?: boolean }) {
  const { auth } = useDashboard()
  const { readOnly } = connectionView(auth)
  const showConnect = auth.mode === 'live' && auth.status !== 'connected'

  const body = (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {showConnect && <ConnectCard />}
      <div
        inert={readOnly}
        aria-disabled={readOnly || undefined}
        className={cn(
          'flex flex-col gap-2 p-2 transition-opacity',
          showConnect && 'pt-0',
          readOnly && 'opacity-40 select-none'
        )}
      >
        <StreamInfoCard />
        <QuickActionsCard />
        <ChatModesCard />
      </div>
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

/** Compact sign-in prompt explaining why Controls are read-only in Live Mode. */
function ConnectCard() {
  const { auth } = useDashboard()
  const { connect, connecting } = useTwitchConnect()
  const expired = auth.status === 'error'

  return (
    <div className="p-2">
      <div
        className={cn(
          'flex h-9 items-center gap-2 rounded-md border pr-1 pl-2.5 select-none',
          expired ? 'border-amber-500/25 bg-amber-500/[0.07]' : 'border-[#2e2e2c] bg-[#141414]'
        )}
      >
        <IconLock className={cn('size-3.5 shrink-0', expired ? 'text-amber-300/80' : 'text-muted-foreground/70')} />
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted-foreground">
          {expired ? 'Session expired · controls locked' : 'Sign in to unlock controls'}
        </span>
        <Button size="xs" disabled={connecting} onClick={() => void connect()}>
          {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
          {expired ? 'Reconnect' : 'Connect with Twitch'}
        </Button>
      </div>
    </div>
  )
}

/** Right-side dock header status for the Controls panel (live / offline / demo, or locked + connect). */
export function ControlsStatus() {
  const { auth, streamInfo } = useDashboard()
  const { openSettings } = useShell()
  const conn = connectionView(auth)

  if (conn.readOnly) {
    return (
      <span className="flex items-center gap-1.5 pr-1 text-[11px] text-muted-foreground">
        <IconLock className="size-3 text-muted-foreground/70" />
        Locked
        <span className="text-muted-foreground/35">·</span>
        <button
          type="button"
          onClick={() => openSettings()}
          className="rounded-[2px] text-foreground/80 outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          Connect
        </button>
      </span>
    )
  }

  const live = conn.isAuthed && streamInfo.isLive
  const label = conn.isDemo ? 'Demo' : live ? 'Live' : 'Offline'
  const dot = conn.isDemo ? TONE_DOT.demo : live ? 'bg-primary' : TONE_DOT.offline
  return (
    <span className={cn('flex items-center gap-1.5 pr-1 text-[11px]', live ? 'text-foreground/90' : 'text-muted-foreground')}>
      <span className={cn('size-1.5 rounded-full', dot)} />
      {label}
    </span>
  )
}
