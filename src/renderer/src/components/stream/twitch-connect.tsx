import { IconBrandTwitch } from '@tabler/icons-react'

import { connectionView } from '@/lib/connection'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'

/** Signed out, this is each window's one way to connect; it lives in the title bar, whichever panels are open. */
export function SignInButton({ size = 'sm' }: { size?: 'xs' | 'sm' }) {
  const { ready, auth } = useDashboard()
  const { connect, connecting } = useTwitchConnect()
  if (!ready || connectionView(auth).isDemo || auth.status === 'connected') return null
  const label = auth.status === 'error' ? 'Reconnect Twitch' : 'Connect Twitch'
  return (
    <span className="app-no-drag mr-1.5">
      <Button size={size} disabled={connecting} onClick={() => void connect()}>
        {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
        {connecting ? 'Connecting…' : label}
      </Button>
    </span>
  )
}
