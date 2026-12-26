import * as React from 'react'
import { IconBrandTwitch } from '@tabler/icons-react'

import { connectionView } from '@/lib/connection'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { InlineLink } from '@/components/ui/empty-state'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

/** Nothing while connected or in Demo Mode. */
export function ConnectTwitchButton(props: Pick<React.ComponentProps<typeof Button>, 'size' | 'variant'>) {
  const { ready, auth } = useDashboard()
  const { connect, connecting } = useTwitchConnect()
  if (!ready || connectionView(auth).isDemo || auth.status === 'connected') return null
  const label = auth.status === 'error' ? 'Reconnect Twitch' : 'Connect Twitch'
  return (
    <Button size="sm" {...props} disabled={connecting} onClick={() => void connect()}>
      {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
      {connecting ? 'Connecting…' : label}
    </Button>
  )
}

/** "Connect Twitch" as the first words of a pane's sentence, so the sentence is also the way to do it. */
export function ConnectTwitchLink() {
  const { connect, connecting } = useTwitchConnect()
  return <InlineLink disabled={connecting} onClick={() => void connect()}>Connect Twitch</InlineLink>
}

/** The title bar's way to connect, whichever panels are open. Of the panes, only Controls repeats the button. */
export function SignInButton({ size = 'sm' }: { size?: 'xs' | 'sm' }) {
  return (
    <span className="app-no-drag mr-1.5 empty:hidden">
      <ConnectTwitchButton size={size} />
    </span>
  )
}
