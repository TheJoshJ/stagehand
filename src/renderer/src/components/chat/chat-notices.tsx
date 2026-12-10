import * as React from 'react'
import { IconAlertTriangle, IconBrandTwitch } from '@tabler/icons-react'

import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

export function SessionExpiredBanner({ error }: { error?: string }) {
  const { connect, connecting } = useTwitchConnect()
  const message = error && error !== 'Login cancelled.' ? error : 'Twitch session expired'
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-t border-amber-500/25 bg-amber-500/[0.07] px-3 py-1.5 text-[11.5px] select-none"
    >
      <IconAlertTriangle className="size-3.5 shrink-0 text-amber-300/85" />
      <span className="min-w-0 flex-1 truncate text-amber-100/85" title={message}>
        {message}
      </span>
      <button
        type="button"
        disabled={connecting}
        onClick={() => void connect()}
        className="flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 font-medium text-foreground outline-none transition-colors hover:bg-amber-500/15 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
      >
        {connecting && <Spinner className="size-3 text-current" />}
        Reconnect
      </button>
    </div>
  )
}

export function EmptyConnectPrompt() {
  const { openSettings } = useShell()
  const { connect, connecting } = useTwitchConnect()
  return (
    <div className="flex flex-col items-center gap-2 select-none">
      <p className="text-xs text-muted-foreground">Sign in to chat and moderate as your channel</p>
      <Button size="sm" disabled={connecting} onClick={() => void connect()} className="mt-0.5">
        {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
        Connect with Twitch
      </Button>
      <button
        type="button"
        onClick={() => openSettings()}
        className="rounded-[2px] text-[11px] text-muted-foreground/70 outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        or watch a channel in Settings
      </button>
    </div>
  )
}

export function ChatNotice({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
}
