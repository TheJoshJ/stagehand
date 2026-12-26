import * as React from 'react'
import { IconAlertTriangle, IconMessage } from '@tabler/icons-react'

import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ConnectTwitchLink } from '@/components/stream/twitch-connect'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'
import { isValidTwitchLogin, normalizeTwitchLogin } from '@shared/twitch'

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

/** Signed out: your chat waits for the title bar's Connect Twitch, any other channel only needs its name. */
export function EmptyConnectPrompt() {
  const { setAuth } = useDashboard()
  const [value, setValue] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const id = React.useId()
  const channel = normalizeTwitchLogin(value)
  const valid = isValidTwitchLogin(channel)

  const watch = async (form: HTMLFormElement) => {
    if (!valid || busy) return
    setBusy(true)
    // The form goes away once the channel opens; its tab keeps the keyboard.
    const tab = document.getElementById(form.closest('[role="tabpanel"]')?.getAttribute('aria-labelledby') ?? '')
    try {
      setAuth(await window.stagehand.twitch.setWatchChannel(channel))
      tab?.focus({ preventScroll: true })
    } catch (err) {
      toast.error('Could not open the channel', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <EmptyState
      title={<><ConnectTwitchLink /> to see your chat.</>}
      actions={
        <form
          className="flex w-full max-w-[280px] flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void watch(e.currentTarget)
          }}
        >
          <label htmlFor={id} className="text-sm text-balance text-foreground">
            Watch any channel without an account
          </label>
          <div className="flex gap-1.5">
            <Input
              id={id}
              data-panel-focus
              value={value}
              maxLength={27}
              onChange={(e) => setValue(e.target.value.replace(/\s/g, ''))}
              placeholder="Channel name"
              autoComplete="off"
              aria-invalid={(value.length > 0 && !valid) || undefined}
            />
            <Button type="submit" variant="outline" disabled={!valid || busy}>
              {busy && <Spinner />}
              Watch
            </Button>
          </div>
        </form>
      }
    />
  )
}

export function ChatNotice({ children }: { children: React.ReactNode }) {
  return <EmptyState icon={<IconMessage />} title={children} />
}
