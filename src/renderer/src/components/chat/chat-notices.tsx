import * as React from 'react'
import { IconAlertTriangle, IconMessage } from '@tabler/icons-react'

import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { TwitchConnectButton } from '@/components/stream/twitch-connect'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

export function SessionExpiredBanner({ error }: { error?: string }) {
  const { connect, connecting } = useTwitchConnect()
  const message = error && error !== 'Login cancelled.' ? error : 'Twitch session expired'
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-t border-amber-500/25 bg-amber-500/[0.07] px-3 py-1.5 text-xs select-none"
    >
      <IconAlertTriangle className="size-3.5 shrink-0 text-amber-300/85" />
      <span className="min-w-0 flex-1 truncate text-amber-100/85" title={message}>
        {message}
      </span>
      <button
        type="button"
        disabled={connecting}
        onClick={() => void connect()}
        className="flex h-6 shrink-0 items-center gap-1 rounded-[4px] px-1.5 font-medium text-foreground outline-none transition-colors hover:bg-amber-500/15 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
      >
        {connecting && <Spinner className="size-3 text-current" />}
        Reconnect
      </button>
    </div>
  )
}

export function EmptyConnectPrompt() {
  const { openSettings } = useShell()
  return (
    <EmptyState
      icon={<IconMessage />}
      title="Sign in to chat"
      description="Read, reply and moderate as your channel. You can also watch any channel without signing in."
      actions={
        <>
          <TwitchConnectButton variant="outline" />
          <Button size="sm" variant="ghost" onClick={() => openSettings()}>
            Watch a channel
          </Button>
        </>
      }
    />
  )
}

export function ChatNotice({ children }: { children: React.ReactNode }) {
  return <EmptyState icon={<IconMessage />} title={children} />
}
