import * as React from 'react'
import { IconAlertTriangle, IconMessage } from '@tabler/icons-react'

import { useShell } from '@/state/shell'
import { EmptyState, InlineLink } from '@/components/ui/empty-state'
import { ConnectTwitchLink } from '@/components/stream/twitch-connect'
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
      title={
        <>
          <ConnectTwitchLink /> to see your chat, or <InlineLink onClick={() => openSettings()}>watch a channel</InlineLink> without an
          account.
        </>
      }
    />
  )
}

export function ChatNotice({ children }: { children: React.ReactNode }) {
  return <EmptyState icon={<IconMessage />} title={children} />
}
