import { IconBrandTwitch } from '@tabler/icons-react'

import { isMainWindow } from '@/lib/window-context'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

/** The one filled sign-in button; it lives in the title bar. */
export function TwitchConnectButton() {
  const { auth } = useDashboard()
  const { connect, connecting } = useTwitchConnect()
  return (
    <Button size="sm" disabled={connecting} onClick={() => void connect()}>
      {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
      {connecting ? 'Connecting…' : auth.status === 'error' ? 'Reconnect Twitch' : 'Connect with Twitch'}
    </Button>
  )
}

/** Quiet sign-in link for a pane in a popout window, which has no sign-in button in its title bar. */
export function PopoutSignInLink() {
  const { connect, connecting } = useTwitchConnect()
  if (isMainWindow) return null
  return (
    <Button size="sm" variant="link" disabled={connecting} onClick={() => void connect()}>
      {connecting ? 'Connecting…' : 'Sign in'}
    </Button>
  )
}
