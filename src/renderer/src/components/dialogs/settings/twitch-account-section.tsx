import * as React from 'react'
import {
  IconAlertCircle,
  IconBrandTwitch,
  IconCheck,
  IconChevronRight,
  IconCopy,
  IconExternalLink,
  IconRefresh
} from '@tabler/icons-react'

import { formatRelativeLong } from '@/lib/format'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { TWITCH_REDIRECT_URI } from '@shared/constants'
import { isValidTwitchLogin, normalizeTwitchLogin } from '@shared/twitch'
import type { TwitchAuthMethod } from '@shared/types'
import { channelChatPanelId } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { Section } from '@/components/ui/panel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { errMsg, SubLabel } from './general-section'

const CREATE_APP_URL = 'https://dev.twitch.tv/console/apps/create'
const LOGIN_CANCELLED = 'Login cancelled.'

function WatchChannelRow() {
  const { auth } = useDashboard()
  // Signed in: main Chat is pinned to your own channel; other creators open as tabs.
  return auth.mode === 'live' && auth.status === 'connected' ? (
    <OpenCreatorChatRow broadcaster={auth.broadcaster?.login || auth.watchChannel} />
  ) : (
    <WatchLiveChannelRow />
  )
}

function ChannelInput({
  id,
  value,
  onChange
}: {
  id: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="relative flex-1">
      {value && (
        <span aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">
          #
        </span>
      )}
      <Input
        id={id}
        value={value}
        maxLength={26}
        onChange={(e) => onChange(e.target.value.replace(/\s/g, ''))}
        placeholder="e.g. speedrunslive"
        className={cn(value && 'pl-6')}
      />
    </div>
  )
}

/** Signed in: open another creator's chat in its own dock tab. */
function OpenCreatorChatRow({ broadcaster }: { broadcaster: string }) {
  const { setSettingsOpen } = useShell()
  const { openPanel } = useLayout()
  const [channel, setChannel] = React.useState('')
  const clean = normalizeTwitchLogin(channel)
  const valid = isValidTwitchLogin(clean)
  const own = Boolean(broadcaster) && clean === broadcaster.toLowerCase()

  const open = () => {
    if (!valid) return
    // Your own room is the main Chat tab.
    openPanel(own ? 'chat' : channelChatPanelId(clean))
    setChannel('')
    setSettingsOpen(false)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <SubLabel htmlFor="open-creator-chat-settings">Open creator chat</SubLabel>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          open()
        }}
      >
        <ChannelInput id="open-creator-chat-settings" value={channel} onChange={setChannel} />
        <Button type="submit" variant="outline" disabled={!valid}>
          Open tab
        </Button>
      </form>
      <p className="text-xs text-muted-foreground">
        {broadcaster ? `Your main Chat stays on #${broadcaster}. ` : 'Your main Chat stays on your channel. '}
        Other channels open in new tabs.
      </p>
    </div>
  )
}

/** Signed out: pick which channel the main Chat watches (read-only). */
function WatchLiveChannelRow() {
  const { auth, setAuth } = useDashboard()
  const [channel, setChannel] = React.useState(auth.watchChannel || '')
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => setChannel(auth.watchChannel || ''), [auth.watchChannel])

  const clean = normalizeTwitchLogin(channel)
  const unchanged = clean === auth.watchChannel && auth.mode === 'live'

  const watch = async () => {
    if (!clean || busy) return
    setBusy(true)
    try {
      setAuth(await window.stagehand.twitch.setWatchChannel(clean))
      toast.success(`Watching #${clean}`)
    } catch (err) {
      toast.error('Could not switch channel', errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <SubLabel htmlFor="watch-channel">Live channel</SubLabel>
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void watch()
        }}
      >
        <ChannelInput id="watch-channel" value={channel} onChange={setChannel} />
        <Button type="submit" variant="outline" disabled={!clean || busy || unchanged}>
          {busy ? <Spinner /> : null}
          Watch
        </Button>
      </form>
    </div>
  )
}

/** Twitch device codes are short uppercase strings; split long ones in half for readability. */
const formatUserCode = (code: string) =>
  code.length >= 8 && !code.includes('-') ? `${code.slice(0, Math.ceil(code.length / 2))}-${code.slice(Math.ceil(code.length / 2))}` : code

const displayHost = (uri: string) => {
  try {
    const u = new URL(uri)
    return `${u.host.replace(/^www\./, '')}${u.pathname.replace(/\/$/, '')}`
  } catch {
    return 'twitch.tv/activate'
  }
}

function useCopy() {
  const [copied, setCopied] = React.useState(false)
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  React.useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Could not copy')
    }
  }
  return [copied, copy] as const
}

export function BroadcasterLogin() {
  const { auth, setAuth } = useDashboard()
  const [clientId, setClientId] = React.useState(auth.clientId)
  const [clientSecret, setClientSecret] = React.useState('')
  const [busy, setBusy] = React.useState<null | 'connect' | 'refresh' | 'disconnect'>(null)
  const [pendingMethod, setPendingMethod] = React.useState<TwitchAuthMethod | null>(null)
  const [customOpen, setCustomOpen] = React.useState(false)
  const [redirectCopied, copyRedirect] = useCopy()
  const [codeCopied, copyCode] = useCopy()

  React.useEffect(() => setClientId(auth.clientId), [auth.clientId])

  const redirectUri = auth.redirectUri || TWITCH_REDIRECT_URI
  const isConnected = auth.status === 'connected'
  const isConnecting = auth.status === 'connecting'
  const customConnecting =
    isConnecting && !auth.deviceAuth && (pendingMethod === 'custom' || (pendingMethod === null && auth.authMethod !== 'stagehand'))
  const stagehandStarting = isConnecting && !auth.deviceAuth && !customConnecting

  // Reveal the custom app section if a custom login is in flight (e.g. dialog reopened mid-flow).
  React.useEffect(() => {
    if (customConnecting) setCustomOpen(true)
  }, [customConnecting])

  const wrap = async (key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } catch (err) {
      toast.error('Something went wrong', errMsg(err))
    } finally {
      setBusy(null)
    }
  }

  const runConnect = async (method: TwitchAuthMethod) => {
    setPendingMethod(method)
    try {
      const r = await window.stagehand.twitch.connect(method)
      if (r.data) setAuth(r.data)
      if (r.ok) {
        toast.success(
          'Twitch connected',
          r.data?.broadcaster ? `Signed in as ${r.data.broadcaster.displayName}` : undefined
        )
      } else if (r.error !== LOGIN_CANCELLED) {
        toast.error('Twitch connection failed', r.error)
      }
    } finally {
      setPendingMethod(null)
    }
  }

  /** 1-click login using Stagehand's public Twitch app (device code grant). */
  const connectStagehand = () => wrap('connect', () => runConnect('stagehand'))

  /** Saves custom credentials (if changed) and starts local-redirect OAuth. */
  const connectCustom = () =>
    wrap('connect', async () => {
      const id = clientId.trim()
      if (id !== auth.clientId || clientSecret) {
        const saved = await window.stagehand.twitch.saveClientConfig({
          clientId: id,
          ...(clientSecret ? { clientSecret: clientSecret.trim() } : {})
        })
        if (!saved.ok) {
          toast.error('Could not save credentials', saved.error)
          return
        }
        if (saved.data) setAuth(saved.data)
        setClientSecret('')
      }
      await runConnect('custom')
    })

  const cancelConnect = async () => {
    // Not routed through `wrap`: the pending connect() still owns the `busy` slot.
    try {
      setAuth(await window.stagehand.twitch.cancelConnect())
    } catch (err) {
      toast.error('Could not cancel login', errMsg(err))
    }
  }

  const refresh = () =>
    wrap('refresh', async () => {
      const r = await window.stagehand.twitch.refreshToken()
      if (r.ok) {
        if (r.data) setAuth(r.data)
        toast.success('Token refreshed')
      } else toast.error('Token refresh failed', r.error)
    })

  const disconnect = () =>
    wrap('disconnect', async () => {
      setAuth(await window.stagehand.twitch.disconnect())
      toast.info('Twitch disconnected')
    })

  if (isConnected && auth.broadcaster) {
    const b = auth.broadcaster
    const via =
      auth.authMethod === 'custom'
        ? 'Connected via your Twitch application'
        : auth.authMethod === 'stagehand'
          ? 'Connected via Stagehand'
          : 'Auto-refreshing'
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-3 rounded-md border border-border bg-panel p-3">
          {b.profileImageUrl ? (
            <img
              src={b.profileImageUrl}
              alt=""
              className="size-9 shrink-0 rounded-full object-cover"
              draggable={false}
            />
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-hover text-[#a78bfa]">
              <IconBrandTwitch className="size-4" />
            </span>
          )}
          <div className="min-w-0 flex-1 select-none">
            <div className="truncate text-sm font-semibold">{b.displayName}</div>
            <div
              className="truncate text-xs text-muted-foreground"
              title={auth.hasRefreshToken ? 'Token refreshes automatically' : undefined}
            >
              {via}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Refresh token"
            title="Refresh token"
            disabled={busy !== null}
            onClick={() => void refresh()}
          >
            {busy === 'refresh' ? <Spinner /> : <IconRefresh />}
          </Button>
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => void disconnect()}>
            {busy === 'disconnect' && <Spinner />}
            Disconnect
          </Button>
        </div>
        <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
          <dt className="text-muted-foreground">Chat connection</dt>
          <dd className="text-right">{{
            'live-authenticated': 'Connected as broadcaster',
            'live-readonly': 'Connected in read-only mode',
            connecting: 'Connecting…',
            disconnected: 'Disconnected',
            demo: 'Demo mode'
          }[auth.chatConnection]}</dd>
          {auth.lastRefreshedAt && (
            <>
              <dt className="text-muted-foreground">Last token refresh</dt>
              <dd className="text-right tabular-nums" title={new Date(auth.lastRefreshedAt).toLocaleString()}>
                {formatRelativeLong(auth.lastRefreshedAt, Date.now())}
              </dd>
            </>
          )}
        </dl>
      </div>
    )
  }

  const header = (
    <div className="flex min-w-0 flex-col select-none">
      <SubLabel>Broadcaster login</SubLabel>
      <span className="text-xs text-muted-foreground">Send chat, edit stream info, moderate</span>
    </div>
  )

  if (isConnecting && auth.deviceAuth) {
    const { userCode, verificationUri } = auth.deviceAuth
    return (
      <div className="flex flex-col gap-2" aria-live="polite">
        <div className="flex min-w-0 flex-col select-none">
          <SubLabel>Broadcaster login</SubLabel>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Spinner className="size-3 text-[#a78bfa]" />
            Waiting for sign-in in the Twitch window
          </span>
        </div>

        <div className="flex h-9 items-center gap-2.5 rounded-md border border-border bg-field pr-1.5 pl-2.5">
          <span className="shrink-0 text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase select-none">
            Code
          </span>
          <code
            className="min-w-0 flex-1 truncate font-mono text-base font-semibold tracking-[0.18em] text-foreground select-all"
            aria-label={`Activation code ${userCode}`}
          >
            {formatUserCode(userCode)}
          </code>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Copy activation code"
            title="Copy code"
            onClick={() => void copyCode(userCode)}
          >
            {codeCopied ? <IconCheck className="text-live" /> : <IconCopy />}
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            onClick={() => void window.stagehand.twitch.focusAuthWindow()}
          >
            <IconBrandTwitch />
            Show Twitch Window
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Open ${displayHost(verificationUri)} in browser`}
            title={`Open ${displayHost(verificationUri)} in browser`}
            onClick={() => void window.stagehand.window.openExternal(verificationUri)}
          >
            <IconExternalLink />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void cancelConnect()}>
            Cancel
          </Button>
        </div>
      </div>
    )
  }

  const canConnectCustom = clientId.trim().length > 0 && (auth.hasClientSecret || clientSecret.trim().length > 0)
  const anyConnecting = busy === 'connect' || isConnecting
  const showError = auth.error && auth.error !== LOGIN_CANCELLED

  return (
    <div className="flex flex-col gap-2">
      {!customOpen && header}

      {showError && (
        <p className="wrap-anywhere text-xs text-danger" title={auth.error}>
          <IconAlertCircle className="mr-1 inline size-4" />{auth.error}
        </p>
      )}

      {!customOpen && (
        <Button
          variant="default"
          className="w-full"
          disabled={anyConnecting || busy !== null}
          onClick={() => void connectStagehand()}
        >
          {stagehandStarting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
          {stagehandStarting ? 'Starting Twitch login…' : 'Connect Twitch'}
        </Button>
      )}

      <div className="flex flex-col">
        <button
          type="button"
          aria-expanded={customOpen}
          aria-controls="twitch-custom-app"
          onClick={() => setCustomOpen((v) => !v)}
          className="flex min-h-6 w-fit items-center gap-1 rounded-sm py-0.5 text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <IconChevronRight className={cn('size-3 transition-transform duration-150', customOpen && 'rotate-90')} />
          Use your own Twitch developer application
        </button>

        {customOpen && (
          <div id="twitch-custom-app" className="mt-2 flex flex-col gap-2 border-l border-border pl-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground select-none">
                Register a Twitch application with this redirect URL
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void window.stagehand.window.openExternal(CREATE_APP_URL)}
              >
                Register application
                <IconExternalLink />
              </Button>
            </div>

            <button
              type="button"
              onClick={() => void copyRedirect(redirectUri)}
              title="Copy redirect URL"
              className="group flex h-8 items-center gap-2 rounded-md border border-border bg-field px-2.5 text-left outline-none transition-colors hover:border-strong focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <span className="shrink-0 text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                Redirect
              </span>
              <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground/85">{redirectUri}</code>
              {redirectCopied ? (
                <IconCheck className="size-3.5 shrink-0 text-live" />
              ) : (
                <IconCopy className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
              )}
            </button>

            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                if (canConnectCustom && !anyConnecting) void connectCustom()
              }}
            >
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  aria-label="Client ID"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Client ID"
                  autoComplete="off"
                  className="font-mono text-xs"
                />
                <Input
                  aria-label="Client Secret"
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder={auth.hasClientSecret ? 'Secret saved ••••' : 'Client Secret'}
                  autoComplete="off"
                  className="font-mono text-xs"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  type="submit"
                  variant="default"
                  disabled={!canConnectCustom || anyConnecting}
                  className="flex-1"
                >
                  {customConnecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
                  {customConnecting ? 'Waiting for Twitch…' : 'Connect Twitch'}
                </Button>
                {customConnecting && (
                  <Button type="button" variant="ghost" onClick={() => void cancelConnect()}>
                    Cancel
                  </Button>
                )}
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}

export function TwitchAccountSection() {
  return (
    <Section title="Twitch account" className="p-0">
      <BroadcasterLogin />
      <div className="my-4 h-px bg-border" />
      <WatchChannelRow />
    </Section>
  )
}
