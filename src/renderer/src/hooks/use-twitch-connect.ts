import * as React from 'react'

import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'

const LOGIN_CANCELLED = 'Login cancelled.'

/** 1-click Stagehand Twitch login (in-app window). Silent on user cancel. */
export function useTwitchConnect() {
  const { auth, setAuth } = useDashboard()
  const [pending, setPending] = React.useState(false)
  const mounted = React.useRef(true)
  React.useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const connect = React.useCallback(async () => {
    if (pending) return
    setPending(true)
    try {
      const r = await window.stagehand.twitch.connect('stagehand')
      if (r.data) setAuth(r.data)
      if (r.ok) {
        toast.success('Twitch connected', r.data?.broadcaster ? `Signed in as ${r.data.broadcaster.displayName}` : undefined)
      } else if (r.error !== LOGIN_CANCELLED) {
        toast.error('Twitch connection failed', r.error)
      }
    } catch (err) {
      toast.error('Twitch connection failed', err instanceof Error ? err.message : String(err))
    } finally {
      if (mounted.current) setPending(false)
    }
  }, [pending, setAuth])

  return { connect, connecting: pending || auth.status === 'connecting' }
}
