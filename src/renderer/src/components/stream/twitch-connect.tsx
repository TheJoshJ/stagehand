import { IconBrandTwitch } from '@tabler/icons-react'

import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

/** The same sign-in control everywhere a panel is locked behind Twitch. */
export function TwitchConnectButton({ variant = 'default' }: { variant?: 'default' | 'outline' }) {
  const { auth } = useDashboard()
  const { connect, connecting } = useTwitchConnect()
  return (
    <Button size="sm" variant={variant} disabled={connecting} onClick={() => void connect()}>
      {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
      {connecting ? 'Connecting…' : auth.status === 'error' ? 'Reconnect Twitch' : 'Connect with Twitch'}
    </Button>
  )
}
