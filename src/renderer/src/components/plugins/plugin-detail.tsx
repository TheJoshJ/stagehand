import { ObsOverlayButtons } from '@/components/stream/obs-panel'
import * as React from 'react'
import {
  IconAlertTriangle,
  IconAlertCircle,
  IconArrowsMaximize,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconRefresh,
  IconShield,
  IconTool,
  IconTrash,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { appPanelId } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { navigateChoices } from '@/components/ui/tab-navigation'
import { Spinner } from '@/components/ui/spinner'
import type { PluginFeed, PluginsState } from '@shared/plugin-types'
import type { ActionResult, PluginPageSection } from '@shared/types'

import {
  changelogBlocks,
  defaultSection,
  errMsg,
  needsSetup,
  missingSettings,
  itemTags,
  safeImageUrl,
  sourceLabel,
  type CatalogItem,
  type PreviewFn,
  type UpdateFn
} from './plugin-helpers'
import { Section } from '@/components/ui/panel'
import { FlatTab, PluginEnabledSwitch, PluginIcon, PluginStatus, Tag } from './plugin-primitives'
import { PermissionLine, PermissionList } from './plugin-install-review'
import { PluginHotkeysSection, PluginSettingsForm } from './plugin-settings-form'
import { PluginSettingsView } from './plugin-settings-view'
import { PluginLogsView } from './plugin-logs'
import { pluginPreviews } from './plugin-previews'

/** Two-click destructive confirm that disarms itself after 3s. */
function useArmed(): [boolean, () => boolean, () => void] {
  const [armed, setArmed] = React.useState(false)
  React.useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  const trigger = React.useCallback(() => {
    if (armed) {
      setArmed(false)
      return true
    }
    setArmed(true)
    return false
  }, [armed])
  return [armed, trigger, () => setArmed(false)]
}

const LIGHTBOX_BUTTON =
  'absolute flex size-8 items-center justify-center rounded-md border border-border bg-panel/90 text-foreground/80 transition-colors outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50'

/** Lightbox for one screenshot; arrows step through the set. */
function ScreenshotLightbox({
  urls,
  index,
  name,
  onIndexChange,
  onClose
}: {
  urls: string[]
  index: number | null
  name: string
  onIndexChange: (index: number) => void
  onClose: () => void
}) {
  const open = index !== null
  const [shown, setShown] = React.useState(index ?? 0)
  React.useEffect(() => {
    if (index !== null) setShown(index)
  }, [index])
  const count = urls.length
  const step = React.useCallback(
    (d: number) => {
      if (index === null || count < 2) return
      onIndexChange((index + d + count) % count)
    },
    [index, count, onIndexChange]
  )

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault()
            step(e.key === 'ArrowRight' ? 1 : -1)
          }
        }}
        className="w-[min(1120px,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden border-border bg-background p-0 select-none sm:max-w-none"
      >
        <DialogTitle className="sr-only">
          {name} screenshot {shown + 1} of {count}
        </DialogTitle>
        <div className="relative h-[min(1000px,calc(100vh-4.5rem))] w-full bg-background">
          {urls[shown] && (
            <img
              key={urls[shown]}
              src={urls[shown]}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              className="absolute inset-0 size-full object-contain animate-in fade-in-0 duration-150"
            />
          )}
          {count > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous screenshot"
                onClick={() => step(-1)}
                className={cn(LIGHTBOX_BUTTON, 'top-1/2 left-3 -translate-y-1/2')}
              >
                <IconChevronLeft className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Next screenshot"
                onClick={() => step(1)}
                className={cn(LIGHTBOX_BUTTON, 'top-1/2 right-3 -translate-y-1/2')}
              >
                <IconChevronRight className="size-4" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="Close preview"
            onClick={onClose}
            className={cn(LIGHTBOX_BUTTON, 'top-3 right-3')}
          >
            <IconX className="size-4" />
          </button>
          {count > 1 && (
            <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-[4px] border border-border bg-panel/90 px-2 py-0.5 text-xs text-foreground/75 tabular-nums">
              {shown + 1} / {count}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ScreenshotGallery({ item }: { item: CatalogItem }) {
  const [failed, setFailed] = React.useState<Set<string>>(() => new Set())
  const [selected, setSelected] = React.useState<string | null>(null)
  const [first, setFirst] = React.useState(0)
  const [ratios, setRatios] = React.useState<Record<string, number>>({})
  const { shots, bundled } = pluginPreviews(item, failed)
  const urls = shots.map(shot => shot.url)
  const index = selected ? urls.indexOf(selected) : -1
  if (!shots.length) {
    const artwork = safeImageUrl(item.bannerUrl)
    if (!artwork || failed.has(artwork)) {
      return null
    }
    return (
      <img
        src={artwork}
        referrerPolicy="no-referrer"
        alt={item.name}
        onError={() => setFailed(previous => new Set(previous).add(artwork))}
        className="max-h-[420px] max-w-full rounded-md object-contain"
      />
    )
  }

  // Bundled previews differ in length: a row shows as much of each as its shortest one has. Enlarge shows it all.
  const row = Math.min(...shots.map(({ url }) => ratios[url] ?? Infinity))
  const start = first % shots.length
  const visible = Array.from({ length: Math.min(3, shots.length) }, (_, i) => shots[(start + i) % shots.length])

  return (
    <section aria-label="Screenshots" className="min-w-0">
      {shots.length > 3 && (
        <div className="mb-2 flex items-center gap-2">
          <h3 className="text-sm font-semibold">Screenshots</h3>
          <span className="text-xs text-muted-foreground tabular-nums">{shots.length}</span>
          <div className="ml-auto flex gap-1">
            <Button size="icon-sm" variant="outline" aria-label="Previous preview"
              onClick={() => setFirst((start + shots.length - 1) % shots.length)}>
              <IconChevronLeft />
            </Button>
            <Button size="icon-sm" variant="outline" aria-label="Next preview"
              onClick={() => setFirst((start + 1) % shots.length)}>
              <IconChevronRight />
            </Button>
          </div>
        </div>
      )}
      <div aria-live="polite" className={cn('grid gap-4', visible.length === 3 && 'grid-cols-3', visible.length === 2 && 'grid-cols-2')}>
        {visible.map(({ url, label }) => (
          <button
            key={url}
            type="button"
            aria-label={`Enlarge ${item.name} — ${label}`}
            onClick={() => setSelected(url)}
            className={cn(
              '@container/shot group/shot flex min-w-0 cursor-zoom-in flex-col overflow-hidden rounded-md border border-border text-left outline-none hover:border-ring focus-visible:ring-2 focus-visible:ring-ring',
              bundled ? 'bg-[#0a0a0a]' : 'bg-panel'
            )}
          >
            <span className="flex min-h-8 w-full items-center justify-between gap-2 border-b border-border bg-raised px-3 py-1 text-sm font-medium">
              {label}
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground group-hover/shot:text-foreground">
                <IconArrowsMaximize className="size-4" />
                <span className="hidden @min-[268px]/shot:inline">Enlarge</span>
              </span>
            </span>
            {/* Keep all 380px-wide bundled panels at the same scale, even after trimming empty rows. */}
            <img
              src={url}
              alt={`${item.name} — ${label}`}
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => setFailed(previous => new Set(previous).add(url))}
              onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
                setRatios(previous => ({ ...previous, [url]: naturalHeight / naturalWidth }))}
              style={bundled && Number.isFinite(row) ? {
                aspectRatio: 1 / row,
                // Fades out where there is more to see.
                maskImage: ratios[url] > row * 1.02 ? 'linear-gradient(#000 82%, transparent)' : undefined
              } : undefined}
              className={cn('h-auto w-full', bundled ? 'max-w-[304px] self-center object-cover object-top' : 'my-auto max-h-[400px] object-contain')}
            />
          </button>
        ))}
      </div>
      <ScreenshotLightbox urls={urls} index={index < 0 ? null : index} name={item.name}
        onIndexChange={i => setSelected(urls[i])} onClose={() => setSelected(null)} />
    </section>
  )
}

function ChangelogCard({ item }: { item: CatalogItem }) {
  if (!item.changelog) return null
  const blocks = changelogBlocks(item.changelog)
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-panel p-3">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">What's New</h3>
        {item.changelogVersion && blocks[0]?.kind !== 'version' && (
          <span className="text-xs text-muted-foreground tabular-nums">v{item.changelogVersion}</span>
        )}
      </div>
      <div className="space-y-1 text-sm leading-5 wrap-anywhere text-foreground/85 select-text">
        {blocks.map((block, i) => {
          if (block.kind === 'version') {
            return <h4 key={i} className="pt-1.5 font-semibold text-foreground tabular-nums first:pt-0">{block.text}</h4>
          }
          if (block.kind === 'list') {
            return (
              <ul key={i} className="list-disc space-y-0.5 pl-5 marker:text-muted-foreground">
                {block.items.map((text, j) => <li key={j}>{text}</li>)}
              </ul>
            )
          }
          return <p key={i} className="whitespace-pre-wrap">{block.text}</p>
        })}
      </div>
    </section>
  )
}

function AboutRow({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 wrap-anywhere text-right text-foreground/90', mono && 'font-mono text-xs')}>{children}</dd>
    </>
  )
}

/** Only what the page header does not already say. */
function AboutCard({ item }: { item: CatalogItem }) {
  const plugin = item.installed
  const tags = itemTags(item)
  return (
    <aside className="flex min-w-0 flex-col gap-3 rounded-md border border-border bg-panel p-3.5">
      <h3 className="text-sm font-semibold">Details</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs tabular-nums">
        {plugin?.pendingUpdate && (
          <AboutRow label="Latest">
            v{plugin.pendingUpdate.version}
          </AboutRow>
        )}
        {plugin && !plugin.manifest.ui && <AboutRow label="Panel">None, runs in the background</AboutRow>}
        <AboutRow label="Plugin ID" mono>
          <span title={item.id}>{item.id}</span>
        </AboutRow>
      </dl>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1 border-t border-border pt-3">
          {tags.map((t) => (
            <Tag key={t}>{t}</Tag>
          ))}
        </div>
      )}
    </aside>
  )
}

export function PluginDetail({
  item,
  feeds,
  initialSection,
  onPreview,
  onUpdate
}: {
  item: CatalogItem
  feeds: PluginFeed[]
  /** Tab to open on; defaults to the most useful one for this plugin. */
  initialSection: PluginPageSection | null
  onPreview: PreviewFn
  onUpdate: UpdateFn
}) {
  const { setPlugins } = useDashboard()
  const { openPanel } = useLayout()
  const [busy, setBusy] = React.useState<null | 'install' | 'enable' | 'reload' | 'uninstall' | 'update'>(null)
  const [armed, trigger] = useArmed()
  const { installed: plugin, entry } = item
  const name = item.name
  const [section, setSection] = React.useState<PluginPageSection>(() => initialSection ?? defaultSection(plugin))
  const tab = plugin ? section : 'about'
  // The plugin's own settings page is a native view: it needs a fixed box, not a scrolling page.
  const [showPluginPage, setShowPluginPage] = React.useState(false)
  const unfinished = Boolean(plugin && needsSetup(plugin))
  const setup = unfinished && !showPluginPage && tab === 'settings'
  const showSettings = () => {
    setShowPluginPage(false)
    setSection('settings')
  }
  const fills = Boolean(!setup && tab === 'settings' && plugin?.enabled && plugin.manifest.setupUi)

  const tabs = React.useRef<HTMLDivElement>(null)
  // Setup shortcuts disappear when the form and native plugin page trade places.
  React.useLayoutEffect(() => {
    tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true })
  }, [tab, showPluginPage])

  const run = async (
    key: NonNullable<typeof busy>,
    fn: () => Promise<ActionResult<PluginsState>>,
    success: string,
    failure: string
  ) => {
    setBusy(key)
    try {
      const r = await fn()
      if (r.ok) {
        if (r.data) setPlugins(r.data)
        if (success) toast.success(success)
      } else toast.error(failure, r.error)
    } catch (err) {
      toast.error(failure, errMsg(err))
    } finally {
      setBusy(null)
    }
  }

  const withBusy = async (key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const install = () => {
    if (!entry) return
    void withBusy('install', () =>
      onPreview(() => window.stagehand.plugins.previewFromFeed({ feedUrl: entry.feedUrl, pluginId: entry.id }))
    )
  }

  const uninstall = () => {
    if (!plugin || !trigger()) return
    void run('uninstall', () => window.stagehand.plugins.uninstall(plugin.id), `Uninstalled ${name}`, `Could not uninstall ${name}`)
  }

  const update = plugin?.pendingUpdate
  const canOpen = Boolean(plugin?.manifest.ui && plugin.enabled)

  return (
    <div className={cn('flex w-full flex-col gap-3', fills ? 'h-full min-h-0' : 'pb-5')}>
      <section className="shrink-0">
        <div className="flex flex-wrap items-start gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-lg border border-strong bg-raised text-foreground">
            <PluginIcon icon={item.icon} className="size-7" />
          </span>

          <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-1 @2xl:flex-[1_1_340px]">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <h2 className="min-w-0 truncate text-lg font-semibold tracking-wide text-foreground">{name}</h2>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">v{item.version}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                {item.author && <span>by {item.author}</span>}
                {item.author && (
                  <span aria-hidden className="text-muted-foreground">
                    ·
                  </span>
                )}
                <span className="truncate" title={sourceLabel(item, feeds)}>{item.official ? 'Official' : sourceLabel(item, feeds)}</span>
                {plugin && (
                  <>
                    <span aria-hidden className="text-muted-foreground">
                      ·
                    </span>
                    <PluginStatus plugin={plugin} compact />
                  </>
                )}
              </div>
            </div>
            {item.description && (
              <p className="max-w-[48rem] text-sm leading-5 text-pretty wrap-anywhere text-foreground/85">{item.description}</p>
            )}
          </div>

          {plugin ? (
            <div className="flex flex-wrap items-center gap-2 @2xl:max-w-[60%] @2xl:justify-end [&>button]:text-xs">
              {plugin.enabled && <ObsOverlayButtons id={plugin.id} />}
              {unfinished && tab !== 'settings' && (
                <Button size="sm" variant="default" onClick={showSettings}>
                  <IconTool />
                  Finish setup
                </Button>
              )}
              {canOpen && !unfinished && (
                <Button size="sm" variant="outline" onClick={() => openPanel(appPanelId(`plugin:${plugin.id}`))}>
                  <IconExternalLink />
                  Open panel
                </Button>
              )}
              {update && (
                <Button
                  size="sm"
                  variant="outline"
                  className="tabular-nums"
                  disabled={busy !== null}
                  onClick={() => void withBusy('update', () => onUpdate(plugin))}
                >
                  {busy === 'update' ? <Spinner className="text-current" /> : update.newPermissions.length ? <IconShield /> : <IconDownload />}
                  {update.newPermissions.length ? 'Review update' : 'Update to'} v{update.version}
                </Button>
              )}
              <PluginEnabledSwitch
                plugin={plugin}
                disabled={busy === 'enable'}
                onChange={(v) =>
                  void run(
                    'enable',
                    () => window.stagehand.plugins.setEnabled(plugin.id, v),
                    '',
                    `Could not ${v ? 'enable' : 'disable'} ${name}`
                  )
                }
              />
              <Button
                size="icon-sm"
                variant="outline"
                disabled={busy !== null || !plugin.enabled}
                aria-label={`Reload ${name}`}
                title="Reload plugin"
                onClick={() =>
                  void run('reload', () => window.stagehand.plugins.reload(plugin.id), `Reloaded ${name}`, `Could not reload ${name}`)
                }
              >
                <IconRefresh className={cn(busy === 'reload' && 'animate-spin')} />
              </Button>
              <Button
                size="sm"
                variant={armed ? 'destructive' : 'outline'}
                disabled={busy === 'uninstall'}
                onClick={uninstall}
                aria-label={armed ? `Click again to uninstall ${name}` : `Uninstall ${name}`}
              >
                {busy === 'uninstall' ? <Spinner /> : <IconTrash />}
                {armed ? 'Confirm uninstall' : 'Uninstall'}
              </Button>
            </div>
          ) : (
            <div className="flex shrink-0 flex-col gap-1.5 @2xl:items-end">
              <Button size="sm" variant="default" disabled={busy !== null || !entry} onClick={install}>
                {busy === 'install' ? <Spinner className="text-current" /> : <IconDownload />}
                Install
              </Button>
              <span className="text-xs text-muted-foreground">You'll review permissions first.</span>
            </div>
          )}
        </div>
      </section>

      {update && update.newPermissions.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-warn/30 bg-warn/[0.06] px-3.5 py-2.5">
          <span className="flex items-center gap-2 text-sm text-warn tabular-nums">
            <IconShield className="size-4 shrink-0" />
            v{update.version} asks for new permissions. You'll review them before updating.
          </span>
          <ul className="flex flex-col">
            {update.newPermissions.map((p) => (
              <PermissionLine key={p} permission={p} isNew compact />
            ))}
          </ul>
        </div>
      )}

      {plugin && (
        <div ref={tabs} role="tablist" onKeyDown={navigateChoices} aria-label="Plugin details" className="flex h-8 shrink-0 items-stretch gap-5 border-b border-border">
          <FlatTab active={tab === 'about'} onClick={() => setSection('about')}>About</FlatTab>
          <FlatTab active={tab === 'settings'} onClick={showSettings}>
            Settings
            {unfinished && <IconAlertTriangle aria-label="Needs setup" className="size-3.5 text-warn" />}
          </FlatTab>
          <FlatTab active={tab === 'logs'} onClick={() => setSection('logs')}>
            Logs
            {plugin.status === 'error' && <IconAlertCircle aria-label="Error" className="size-3.5 text-danger" />}
          </FlatTab>
        </div>
      )}

      {plugin?.status === 'error' && plugin.error && (tab !== 'settings' || setup) && (
        <p role="alert" className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger select-text">
          <IconAlertCircle className="size-4 shrink-0" />{plugin.error}
        </p>
      )}
      {plugin && tab === 'settings' && (setup ? (
        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="flex flex-col gap-4 rounded-md border border-border bg-panel p-5">
            <div className="border-b border-border pb-3">
              <h3 className="text-base font-semibold">Finish setup</h3>
              <p className="mt-1 text-sm text-warn">{missingSettings(plugin).length > 1 ? 'Fill in the required fields' : 'Fill in the required field'} to start {name}.</p>
            </div>
            <PluginSettingsForm plugin={plugin} />
            <PluginHotkeysSection plugin={plugin} />
          </section>
          <aside className="flex flex-col gap-4">
            <AboutCard item={item} />
            {plugin.manifest.setupUi && (
              <div className="flex flex-col gap-2">
                <p className="text-xs text-muted-foreground">This plugin also has its own setup page.</p>
                <Button variant="outline" className="h-auto min-h-8 whitespace-normal" onClick={() => setShowPluginPage(true)}>
                  Open {name} setup page
                </Button>
              </div>
            )}
          </aside>
        </div>
      ) : fills ? (
        <PluginSettingsView plugin={plugin} layer="surface" />
      ) : (
        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="rounded-md border border-border bg-panel p-5">
            <PluginSettingsView plugin={plugin} layer="surface" />
          </section>
          <AboutCard item={item} />
        </div>
      ))}
      {plugin && tab === 'logs' && (
        <div className="flex h-[min(640px,50vh)] flex-col">
          <PluginLogsView plugin={plugin} />
        </div>
      )}
      {tab === 'about' && (
        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-3 empty:hidden">
            <ScreenshotGallery item={item} />
            <ChangelogCard item={item} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <aside className="min-w-0 rounded-md border border-border bg-panel p-3.5">
              <h3 className="mb-1.5 text-sm font-semibold">Permissions</h3>
              {plugin || entry?.permissions ? (
                <PermissionList
                  className="-mx-3.5 rounded-none border-x-0"
                  permissions={plugin?.grantedPermissions ?? entry?.permissions ?? []}
                  empty="No external permissions (fully isolated)"
                />
              ) : (
                <p className="text-xs text-muted-foreground">No special permissions listed.</p>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                {plugin
                  ? 'Sandboxed. Limited to the permissions you approved.'
                  : "Confirmed against the plugin's manifest before install."}
              </p>
            </aside>
            <AboutCard item={item} />
          </div>
        </div>
      )}
    </div>
  )
}
