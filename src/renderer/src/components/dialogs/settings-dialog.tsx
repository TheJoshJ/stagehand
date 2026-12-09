import * as React from 'react'
import {
  IconAlertTriangle,
  IconBrandGithub,
  IconBrandTwitch,
  IconCheck,
  IconCloudDownload,
  IconChevronRight,
  IconCopy,
  IconExternalLink,
  IconPencil,
  IconRefresh,
  IconRocket,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { formatRelativeLong, hostFromUrl } from '@/lib/format'
import { toast } from '@/lib/toast'
import type { TwitchAuthMethod, UpdateState } from '@shared/types'
import { channelChatPanelId } from '@/lib/layout-tree'
import { useDashboard, useShell } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'

const DEFAULT_REDIRECT = 'http://localhost:38472/auth/twitch/callback'
const CREATE_APP_URL = 'https://dev.twitch.tv/console/apps/create'

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

function Section({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-2.5 px-5 py-4">
      <h3 className="text-[12px] font-medium text-foreground/90 select-none">{title}</h3>
      {children}
    </section>
  )
}

function SubLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="text-[11px] font-medium text-foreground/85 select-none">
      {children}
    </label>
  )
}

/* ------------------------------------------------------------------ */
/* Twitch                                                              */
/* ------------------------------------------------------------------ */

function WatchChannelRow() {
  const { auth } = useDashboard()
  // Signed in: main Chat is pinned to your own channel; other creators open as tabs.
  return auth.mode === 'live' && auth.status === 'connected' ? (
    <OpenCreatorChatRow broadcaster={auth.broadcaster?.login || auth.watchChannel} />
  ) : (
    <WatchLiveChannelRow />
  )
}

const CHANNEL_LOGIN_RE = /^[a-z0-9_]{1,25}$/

const cleanChannel = (value: string) => value.trim().toLowerCase().replace(/^[@#]/, '')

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
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground/70">
        #
      </span>
      <Input
        id={id}
        value={value}
        maxLength={26}
        onChange={(e) => onChange(e.target.value.replace(/\s/g, ''))}
        placeholder="channel_name"
        className="pl-6"
      />
    </div>
  )
}

/** Signed in: open another creator's chat in its own dock tab. */
function OpenCreatorChatRow({ broadcaster }: { broadcaster: string }) {
  const { setSettingsOpen } = useShell()
  const { openPanel } = useLayout()
  const [channel, setChannel] = React.useState('')
  const clean = cleanChannel(channel)
  const valid = CHANNEL_LOGIN_RE.test(clean)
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
      <p className="text-[11px] text-muted-foreground/75">
        {broadcaster ? `Your main Chat stays on #${broadcaster}. ` : 'Your main Chat stays on your channel. '}
        Open another creator in a new tab.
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

  const clean = cleanChannel(channel)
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

const LOGIN_CANCELLED = 'Login cancelled.'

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

function BroadcasterLogin() {
  const { auth, setAuth } = useDashboard()
  const [clientId, setClientId] = React.useState(auth.clientId)
  const [clientSecret, setClientSecret] = React.useState('')
  const [busy, setBusy] = React.useState<null | 'connect' | 'refresh' | 'disconnect'>(null)
  const [pendingMethod, setPendingMethod] = React.useState<TwitchAuthMethod | null>(null)
  const [customOpen, setCustomOpen] = React.useState(false)
  const [redirectCopied, copyRedirect] = useCopy()
  const [codeCopied, copyCode] = useCopy()

  React.useEffect(() => setClientId(auth.clientId), [auth.clientId])

  const redirectUri = auth.redirectUri || DEFAULT_REDIRECT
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

  /* ---------------------------- Connected ---------------------------- */

  if (isConnected && auth.broadcaster) {
    const b = auth.broadcaster
    const via =
      auth.authMethod === 'custom'
        ? 'Connected via custom app'
        : auth.authMethod === 'stagehand'
          ? 'Connected via Stagehand'
          : 'Auto-refreshing'
    return (
      <div className="flex flex-col gap-1.5">
        <SubLabel>Broadcaster</SubLabel>
        <div className="flex items-center gap-2.5">
          {b.profileImageUrl ? (
            <img
              src={b.profileImageUrl}
              alt=""
              className="size-7 shrink-0 rounded-full object-cover"
              draggable={false}
            />
          ) : (
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#222220] text-[#a78bfa]">
              <IconBrandTwitch className="size-4" />
            </span>
          )}
          <div className="min-w-0 flex-1 select-none">
            <div className="truncate text-xs font-semibold">{b.displayName}</div>
            <div
              className="truncate text-[10.5px] text-muted-foreground"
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
          <Button variant="destructive" size="sm" disabled={busy !== null} onClick={() => void disconnect()}>
            {busy === 'disconnect' && <Spinner />}
            Disconnect
          </Button>
        </div>
      </div>
    )
  }

  const header = (
    <div className="flex min-w-0 flex-col select-none">
      <SubLabel>Broadcaster login</SubLabel>
      <span className="text-[10.5px] text-muted-foreground">Send chat, edit stream info, moderate</span>
    </div>
  )

  /* ------------------------ Pending device code ------------------------ */

  if (isConnecting && auth.deviceAuth) {
    const { userCode, verificationUri } = auth.deviceAuth
    return (
      <div className="flex flex-col gap-2" aria-live="polite">
        <div className="flex min-w-0 flex-col select-none">
          <SubLabel>Broadcaster login</SubLabel>
          <span className="flex items-center gap-1.5 text-[10.5px] text-muted-foreground">
            <Spinner className="size-3 text-[#a78bfa]" />
            Waiting for sign-in in the Twitch window
          </span>
        </div>

        <div className="flex h-9 items-center gap-2.5 rounded-md border border-border bg-[#121212] pr-1.5 pl-2.5">
          <span className="shrink-0 text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase select-none">
            Code
          </span>
          <code
            className="min-w-0 flex-1 truncate font-mono text-[15px] font-semibold tracking-[0.18em] text-[#faf9f5] select-all"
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
            {codeCopied ? <IconCheck className="text-emerald-400" /> : <IconCopy />}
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

  /* ------------------------ Disconnected / error ------------------------ */

  const canConnectCustom = clientId.trim().length > 0 && (auth.hasClientSecret || clientSecret.trim().length > 0)
  const anyConnecting = busy === 'connect' || isConnecting
  const showError = auth.error && auth.error !== LOGIN_CANCELLED

  return (
    <div className="flex flex-col gap-2">
      {header}

      {showError && (
        <p className="truncate text-[11px] text-[#ff9b93]" title={auth.error}>
          {auth.error}
        </p>
      )}

      <Button
        className="w-full"
        disabled={anyConnecting || busy !== null}
        onClick={() => void connectStagehand()}
      >
        {stagehandStarting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
        {stagehandStarting ? 'Starting Twitch login…' : 'Connect with Twitch'}
      </Button>

      <div className="flex flex-col">
        <button
          type="button"
          aria-expanded={customOpen}
          aria-controls="twitch-custom-app"
          onClick={() => setCustomOpen((v) => !v)}
          className="flex w-fit items-center gap-1 rounded-sm py-0.5 text-[11px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <IconChevronRight className={cn('size-3 transition-transform duration-150', customOpen && 'rotate-90')} />
          Use your own Twitch app
        </button>

        {customOpen && (
          <div id="twitch-custom-app" className="mt-2 flex flex-col gap-2 border-l border-[#2a2a2a] pl-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] text-muted-foreground select-none">
                Register an app with this redirect URL
              </span>
              <Button
                variant="outline"
                size="xs"
                onClick={() => void window.stagehand.window.openExternal(CREATE_APP_URL)}
              >
                Create App
                <IconExternalLink />
              </Button>
            </div>

            <button
              type="button"
              onClick={() => void copyRedirect(redirectUri)}
              title="Copy redirect URL"
              className="group flex h-8 items-center gap-2 rounded-md border border-border bg-[#121212] px-2.5 text-left outline-none transition-colors hover:border-[#363634] focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <span className="shrink-0 text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
                Redirect
              </span>
              <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground/85">{redirectUri}</code>
              {redirectCopied ? (
                <IconCheck className="size-3.5 shrink-0 text-emerald-400" />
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
                  className="font-mono text-[11px]"
                />
                <Input
                  aria-label="Client Secret"
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder={auth.hasClientSecret ? 'Secret saved ••••' : 'Client Secret'}
                  autoComplete="off"
                  className="font-mono text-[11px]"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  type="submit"
                  variant="outline"
                  disabled={!canConnectCustom || anyConnecting}
                  className="flex-1"
                >
                  {customConnecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
                  {customConnecting ? 'Waiting for Twitch…' : 'Connect Custom App'}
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

/* ------------------------------------------------------------------ */
/* Rail apps                                                           */
/* ------------------------------------------------------------------ */

function RailAppsSection() {
  const { apps, setApps } = useDashboard()
  const { syncManifest, manifestSyncing, openEditApp } = useShell()
  const [url, setUrl] = React.useState(apps.manifestUrl)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => setUrl(apps.manifestUrl), [apps.manifestUrl])

  const dirty = url.trim() !== apps.manifestUrl
  const busy = saving || manifestSyncing
  const custom = apps.apps.filter((a) => a.source === 'custom')

  const sync = async () => {
    if (!dirty) {
      await syncManifest()
      return
    }
    setSaving(true)
    try {
      const r = await window.stagehand.apps.setManifestUrl(url.trim())
      if (r.ok) {
        if (r.data) setApps(r.data)
        toast.success(url.trim() ? 'Manifest synced' : 'Manifest cleared')
      } else toast.error('Manifest sync failed', r.error)
    } catch (err) {
      toast.error('Manifest sync failed', errMsg(err))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string, name: string) => {
    setApps(await window.stagehand.apps.removeCustomApp(id))
    toast.info(`Removed ${name}`)
  }

  return (
    <Section title="Plugins">
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          void sync()
        }}
      >
        <Input
          aria-label="Manifest URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Manifest URL (apps.manifest.json)"
          className="font-mono text-[11px]"
        />
        <Button
          type="submit"
          variant={dirty ? 'default' : 'outline'}
          size="icon"
          disabled={busy || (!dirty && !apps.manifestUrl)}
          aria-label={dirty ? 'Save and sync manifest' : 'Sync manifest'}
          title={dirty ? 'Save & sync' : 'Sync now'}
        >
          {busy ? <Spinner className="text-current" /> : <IconRefresh />}
        </Button>
      </form>

      {custom.length > 0 && (
        <ul className="-mb-1 flex flex-col divide-y divide-border/70">
          {custom.map((app) => (
            <li key={app.id} className="flex h-8 items-center gap-2 select-none">
              <AppIconView icon={app.icon} className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs font-medium">{app.name}</span>
              <span className="min-w-0 flex-1 truncate text-[10.5px] text-muted-foreground">{hostFromUrl(app.url)}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Edit ${app.name}`}
                title="Edit"
                onClick={() => openEditApp(app)}
              >
                <IconPencil />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${app.name}`}
                title="Remove"
                className="hover:text-[#ff7a70]"
                onClick={() => void remove(app.id, app.name)}
              >
                <IconX />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}

/* ------------------------------------------------------------------ */
/* Footer: version / updates                                           */
/* ------------------------------------------------------------------ */

const LATEST_RELEASE_URL = 'https://github.com/TheJoshJ/stagehand/releases/latest'

/** An update exists but can't be installed automatically on this build. */
function needsManualUpdate(update: UpdateState): boolean {
  if (update.status === 'error') return Boolean(update.availableVersion)
  return update.status === 'available' && (update.canAutoUpdate === false || Boolean(update.error))
}

function openRelease(update: UpdateState) {
  void window.stagehand.window
    .openExternal(update.releaseUrl || LATEST_RELEASE_URL)
    .catch((err: unknown) => toast.error('Could not open link', errMsg(err)))
}

/** Amber notice shown above the footer when the update must be installed by hand. */
function ManualUpdateNotice() {
  const { update } = useDashboard()
  if (!needsManualUpdate(update)) return null
  return (
    <section className="px-5 py-4">
      <div
        role="alert"
        className="flex items-start gap-2.5 rounded-[5px] border border-amber-500/30 bg-amber-500/[0.07] px-3 py-2.5"
      >
        <IconAlertTriangle className="mt-px size-3.5 shrink-0 text-amber-400" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-[12px] font-medium text-amber-100/95">
              Stagehand v{update.availableVersion} is available
            </span>
            <span className="text-[11.5px] leading-[1.45] break-words text-amber-100/75">
              {update.error ||
                "Automatic update isn't available on this build — download the latest installer from GitHub."}
            </span>
          </div>
          <Button size="xs" variant="outline" className="self-start" onClick={() => openRelease(update)}>
            <IconBrandGithub />
            Open GitHub Release
          </Button>
        </div>
      </div>
    </section>
  )
}

function UpdateButton() {
  const { update, setUpdate } = useDashboard()
  const [checking, setChecking] = React.useState(false)

  const check = async () => {
    setChecking(true)
    try {
      setUpdate(await window.stagehand.updater.checkForUpdates())
    } catch (err) {
      toast.error('Update check failed', errMsg(err))
    } finally {
      setChecking(false)
    }
  }

  const download = async () => {
    const r = await window.stagehand.updater.downloadUpdate()
    if (!r.ok) toast.error('Download failed', r.error)
  }

  if (needsManualUpdate(update)) {
    return (
      <Button size="xs" variant="outline" onClick={() => openRelease(update)} className="text-amber-200">
        <IconBrandGithub />
        Get v{update.availableVersion}
      </Button>
    )
  }

  switch (update.status) {
    case 'downloaded':
      return (
        <Button size="xs" onClick={() => void window.stagehand.updater.quitAndInstall()}>
          <IconRocket />
          Restart to Update
        </Button>
      )
    case 'available':
      return (
        <Button size="xs" variant="outline" onClick={() => void download()}>
          <IconCloudDownload />
          Get v{update.availableVersion}
        </Button>
      )
    case 'downloading':
      return (
        <Button size="xs" variant="outline" disabled>
          <Spinner />
          {Math.round(update.progress ?? 0)}%
        </Button>
      )
    default: {
      const busy = checking || update.status === 'checking'
      const upToDate = update.status === 'not-available' && !busy
      return (
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => void check()}
          title={update.status === 'error' ? update.error : undefined}
          className={cn(update.status === 'error' && 'text-[#ff9b93]')}
        >
          {busy ? <Spinner /> : upToDate ? <IconCheck className="text-emerald-400" /> : <IconRefresh />}
          {busy ? 'Checking…' : upToDate ? 'Up to date' : update.status === 'error' ? 'Retry' : 'Check Updates'}
        </Button>
      )
    }
  }
}

/* ------------------------------------------------------------------ */
/* General                                                             */
/* ------------------------------------------------------------------ */

/** One flat setting row: label (+ quiet hint) left, switch right. The whole row toggles. */
function SwitchRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onCheckedChange
}: {
  id: string
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (next: boolean) => void
}) {
  return (
    <label htmlFor={id} className="flex h-9 cursor-pointer items-center gap-2 select-none">
      <span className="text-[12px] text-foreground/90">{label}</span>
      {hint && <span className="min-w-0 truncate text-[10.5px] text-muted-foreground/80">{hint}</span>}
      <Switch
        id={id}
        size="sm"
        className="ml-auto"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </label>
  )
}

function DemoSwitch() {
  const { auth, setAuth } = useDashboard()
  const [busy, setBusy] = React.useState(false)
  const isDemo = auth.mode === 'demo'

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      setAuth(await window.stagehand.twitch.setMode(next ? 'demo' : 'live'))
    } catch (err) {
      toast.error('Could not change mode', errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SwitchRow
      id="settings-demo-mode"
      label="Demo Mode"
      hint="Simulated chat and events"
      checked={isDemo}
      disabled={busy}
      onCheckedChange={(v) => void toggle(v)}
    />
  )
}

function StartupSwitch() {
  const { windowState } = useDashboard()
  const [busy, setBusy] = React.useState(false)

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      await window.stagehand.window.setOpenAtLogin(next)
    } catch (err) {
      toast.error('Could not change startup setting', errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SwitchRow
      id="settings-open-at-login"
      label="Launch on startup"
      checked={windowState.openAtLogin}
      disabled={busy}
      onCheckedChange={(v) => void toggle(v)}
    />
  )
}

function GeneralSection() {
  return (
    <section className="flex flex-col px-5 pt-4 pb-2.5">
      <h3 className="pb-1 text-[12px] font-medium text-foreground/90 select-none">General</h3>
      <div className="flex flex-col divide-y divide-border/70">
        <StartupSwitch />
        <DemoSwitch />
      </div>
    </section>
  )
}

/* ------------------------------------------------------------------ */

export function SettingsDialog() {
  const { settingsOpen, setSettingsOpen } = useShell()
  const { update } = useDashboard()

  return (
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
        </DialogHeader>
        <DialogBody className="divide-y divide-border p-0">
          <Section title="Twitch">
            <WatchChannelRow />
            <div className="my-0.5 h-px bg-border/70" />
            <BroadcasterLogin />
          </Section>
          <RailAppsSection />
          <GeneralSection />
          <ManualUpdateNotice />
        </DialogBody>
        <DialogFooter className="justify-between py-2">
          <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-muted-foreground">
            <span className="font-mono">Stagehand v{update.currentVersion || '—'}</span>
            {update.lastCheckedAt ? (
              <span className="truncate text-[10.5px] text-muted-foreground/70" title={new Date(update.lastCheckedAt).toLocaleString()}>
                · Last checked {formatRelativeLong(update.lastCheckedAt, Date.now())}
              </span>
            ) : null}
          </span>
          <UpdateButton />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
