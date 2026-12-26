import { IconBrandTwitch } from '@tabler/icons-react'

import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { InlineLink } from '@/components/ui/empty-state'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

function useConnectLabel() {
  const { auth } = useDashboard()
  return auth.status === 'error' ? 'Reconnect Twitch' : 'Connect Twitch'
}

/** The one filled sign-in button; it lives in the title bar. */
export function TwitchConnectButton() {
  const { connect, connecting } = useTwitchConnect()
  const label = useConnectLabel()
  return (
    <Button size="sm" disabled={connecting} onClick={() => void connect()}>
      {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
      {connecting ? 'Connecting…' : label}
    </Button>
  )
}

/** The same action as a link, to open the sentence of a pane that needs Twitch. */
export function ConnectTwitchLink() {
  const { connect, connecting } = useTwitchConnect()
  const label = useConnectLabel()
  return (
    <InlineLink disabled={connecting} onClick={() => void connect()}>
      {label}
    </InlineLink>
  )
}
