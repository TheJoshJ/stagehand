import * as React from 'react'
import { IconBrandGithub, IconDownload, IconFolderOpen, IconPlus, IconRefresh, IconWorld, IconX } from '@tabler/icons-react'

import { formatRelativeShort, hostFromUrl } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type { PluginFeed } from '@shared/plugin-types'

import { errMsg, feedLabel, feedRepo, type IconComponent, type PreviewFn } from './plugin-helpers'
import { BuiltInTag } from './plugin-primitives'

/** One flat settings row: what the source is on the left, its control on the right. */
export function SourceRow({
  Icon,
  title,
  hint,
  ref,
  control,
  children
}: {
  Icon: IconComponent
  title: string
  hint: React.ReactNode
  ref?: React.Ref<HTMLElement>
  control: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <section ref={ref} className="scroll-mt-4 border-b border-[#232321] py-4 first:pt-1 last:border-b-0">
      <div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-center @2xl:gap-8">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <h3 className="text-[13px] font-medium text-[#faf9f5]">{title}</h3>
            <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{hint}</p>
          </div>
        </div>
        <div className="flex shrink-0 pl-7 @2xl:w-[360px] @2xl:justify-end @2xl:pl-0">{control}</div>
      </div>
      {children}
    </section>
  )
}

export function FeedRow({ feed }: { feed: PluginFeed }) {
  const { setPlugins } = useDashboard()
  const [busy, setBusy] = React.useState(false)
  const count = feed.entries.length
  const synced = feed.lastSyncedAt
    ? (() => {
        const rel = formatRelativeShort(feed.lastSyncedAt, Date.now())
        return rel === 'now' ? 'synced just now' : `synced ${rel} ago`
      })()
    : 'not synced yet'

  const remove = async () => {
    setBusy(true)
    try {
      setPlugins(await window.stagehand.plugins.removeFeed(feed.url))
      toast.info('Collection removed', feedLabel(feed))
    } catch (err) {
      toast.error('Could not remove collection', errMsg(err))
      setBusy(false)
    }
  }

  return (
    <li className="flex min-h-10 items-center gap-3 py-1.5">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[12.5px] text-foreground/90">{feedLabel(feed)}</span>
          {feed.builtIn ? (
            <BuiltInTag />
          ) : (
            <span className="truncate font-mono text-[10.5px] text-muted-foreground/70" title={feed.url}>
              {feedRepo(feed.url) ?? hostFromUrl(feed.url)}
            </span>
          )}
        </div>
        {feed.error && (
          <div className="truncate text-[10.5px] text-[#ff9b93]/85" title={feed.error}>
            {feed.error}
          </div>
        )}
      </div>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
        {count} plugin{count === 1 ? '' : 's'}
        <span aria-hidden className="px-1.5 text-muted-foreground/40">
          ·
        </span>
        {synced}
      </span>
      {/* Fixed-width action slot keeps the metadata column aligned across rows. */}
      <span className="flex w-6 shrink-0 justify-end">
        {!feed.builtIn && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove ${feedLabel(feed)}`}
            title="Remove collection"
            disabled={busy}
            className="hover:text-[#ff7a70]"
            onClick={() => void remove()}
          >
            {busy ? <Spinner /> : <IconX />}
          </Button>
        )}
      </span>
    </li>
  )
}

export type SourcesTarget = 'github' | 'collection'
export interface SourcesFocus {
  target: SourcesTarget
  nonce: number
}

export function SourcesTab({ onPreview, focus }: { onPreview: PreviewFn; focus: SourcesFocus | null }) {
  const { plugins, setPlugins } = useDashboard()
  const [repo, setRepo] = React.useState('')
  const [inspecting, setInspecting] = React.useState(false)
  const [loadingLocal, setLoadingLocal] = React.useState(false)
  const [feedInput, setFeedInput] = React.useState('')
  const [adding, setAdding] = React.useState(false)
  const [autoBusy, setAutoBusy] = React.useState(false)
  const githubRowRef = React.useRef<HTMLElement>(null)
  const githubInputRef = React.useRef<HTMLInputElement>(null)
  const collectionRowRef = React.useRef<HTMLElement>(null)
  const feedInputRef = React.useRef<HTMLInputElement>(null)

  // Built-in collection always first.
  const feeds = React.useMemo(
    () => [...plugins.feeds].sort((a, b) => Number(Boolean(b.builtIn)) - Number(Boolean(a.builtIn))),
    [plugins.feeds]
  )

  // Jump from the "+ Add" menu: scroll the row into view and focus its input.
  React.useEffect(() => {
    if (!focus) return
    const row = focus.target === 'github' ? githubRowRef.current : collectionRowRef.current
    const input = focus.target === 'github' ? githubInputRef.current : feedInputRef.current
    const frame = requestAnimationFrame(() => {
      row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      input?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [focus])

  const inspectGithub = async () => {
    const value = repo.trim()
    if (!value) return
    setInspecting(true)
    try {
      await onPreview(() => window.stagehand.plugins.previewFromGithub(value))
    } finally {
      setInspecting(false)
    }
  }

  const loadLocal = async () => {
    setLoadingLocal(true)
    try {
      await onPreview(() => window.stagehand.plugins.previewFromLocalFolder())
    } finally {
      setLoadingLocal(false)
    }
  }

  const addFeed = async () => {
    const value = feedInput.trim()
    if (!value) return
    setAdding(true)
    try {
      const r = await window.stagehand.plugins.addFeed(value)
      if (r.ok) {
        if (r.data) setPlugins(r.data)
        setFeedInput('')
        toast.success('Collection added', value)
      } else toast.error('Could not add collection', r.error)
    } catch (err) {
      toast.error('Could not add collection', errMsg(err))
    } finally {
      setAdding(false)
    }
  }

  const setAuto = async (v: boolean) => {
    setAutoBusy(true)
    try {
      setPlugins(await window.stagehand.plugins.setAutoUpdate(v))
    } catch (err) {
      toast.error('Could not change auto-update', errMsg(err))
    } finally {
      setAutoBusy(false)
    }
  }

  return (
    <div className="flex max-w-[880px] flex-col">
      <SourceRow
        ref={collectionRowRef}
        Icon={IconWorld}
        title="Collections"
        hint={
          <>
            A <code className="font-mono text-[10.5px] text-foreground/75">plugins.json</code> catalog. Its plugins
            appear in Browse and get update checks.
          </>
        }
        control={
          <form
            className="flex w-full gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void addFeed()
            }}
          >
            <Input
              ref={feedInputRef}
              aria-label="Collection repository or URL"
              value={feedInput}
              onChange={(e) => setFeedInput(e.target.value)}
              placeholder="owner/repo or https://…/plugins.json"
              className="font-mono text-[11px]"
            />
            <Button type="submit" variant="outline" disabled={!feedInput.trim() || adding}>
              {adding ? <Spinner /> : <IconPlus />}
              Add
            </Button>
          </form>
        }
      >
        {feeds.length > 0 && (
          <ul className="mt-3 ml-7 flex flex-col divide-y divide-[#1f1f1d] border-t border-[#1f1f1d]">
            {feeds.map((feed) => (
              <FeedRow key={feed.url} feed={feed} />
            ))}
          </ul>
        )}
      </SourceRow>

      <SourceRow
        ref={githubRowRef}
        Icon={IconBrandGithub}
        title="GitHub repo"
        hint="One plugin from any public repo that publishes a Stagehand release."
        control={
          <form
            className="flex w-full gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void inspectGithub()
            }}
          >
            <Input
              ref={githubInputRef}
              aria-label="GitHub plugin repository"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="owner/repo"
              className="font-mono text-[11px]"
            />
            <Button type="submit" variant="outline" disabled={!repo.trim() || inspecting}>
              {inspecting ? <Spinner /> : <IconDownload />}
              Install
            </Button>
          </form>
        }
      />

      <SourceRow
        Icon={IconFolderOpen}
        title="Local folder"
        hint="A plugin folder on this computer. For building and testing your own."
        control={
          <Button variant="outline" disabled={loadingLocal} onClick={() => void loadLocal()}>
            {loadingLocal ? <Spinner /> : <IconFolderOpen />}
            Choose Folder…
          </Button>
        }
      />

      <SourceRow
        Icon={IconRefresh}
        title="Auto-update"
        hint="Installs compatible updates on its own. New permissions always wait for your approval."
        control={
          <Switch
            checked={plugins.autoUpdateEnabled}
            disabled={autoBusy}
            aria-label="Automatically install compatible updates"
            onCheckedChange={(v) => void setAuto(v)}
          />
        }
      />
    </div>
  )
}
