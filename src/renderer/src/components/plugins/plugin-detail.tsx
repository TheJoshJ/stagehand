import { ObsOverlayButtons } from '@/components/stream/obs-panel'
import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconArrowsMaximize,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconRefresh,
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
import { PreferenceToggle } from '@/components/ui/preference-toggle'
import type { PluginFeed, PluginsState } from '@shared/plugin-types'
import type { ActionResult, PluginPageSection } from '@shared/types'

import {
  defaultSection,
  errMsg,
  needsSetup,
  missingSettings,
  itemTags,
  runtimeLabel,
  safeImageUrl,
  sourceLabel,
  type CatalogItem,
  type PreviewFn,
  type UpdateFn
} from './plugin-helpers'
import { PluginIcon, SectionTitle, StatusDot, Tag } from './plugin-primitives'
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

function SubTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onClick}
      className={cn(
        'relative flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-0.5 text-[13px] font-medium transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:text-foreground',
        active ? 'border-primary text-[#faf9f5]' : 'border-transparent text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}

const LIGHTBOX_BUTTON =
  'absolute flex size-8 items-center justify-center rounded-md border border-[#2a2a2a] bg-[#131312]/90 text-[#faf9f5]/80 transition-colors outline-none hover:bg-[#1c1c1a] hover:text-[#faf9f5] focus-visible:ring-2 focus-visible:ring-ring/50'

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
        className="w-[min(1120px,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden border-[#2a2a2a] bg-[#0a0a0a] p-0 select-none sm:max-w-none"
      >
        <DialogTitle className="sr-only">
          {name} screenshot {shown + 1} of {count}
        </DialogTitle>
        <div className="relative h-[min(900px,calc(100vh-7rem))] w-full bg-[#0a0a0a]">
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
            <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-[4px] border border-[#2a2a2a] bg-[#131312]/90 px-2 py-0.5 text-[11px] text-[#faf9f5]/75 tabular-nums">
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

  return (
    <section aria-label="Screenshots" className="min-w-0">
      <div className={cn('grid items-start gap-x-4 gap-y-6',
        shots.length > 1 && '@2xl:grid-cols-2',
        shots.length > 2 && '@4xl:grid-cols-3',
        bundled && shots.length === 2 && 'max-w-[816px]'
      )}>
        {shots.map(({ url, label }) => (
          <button
            key={url}
            type="button"
            aria-label={`Enlarge ${item.name} — ${label}`}
            onClick={() => setSelected(url)}
            className="group/shot flex min-w-0 cursor-zoom-in flex-col gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="flex items-center gap-2 text-[13px] font-medium text-foreground/90">
              {label}
              <IconArrowsMaximize className="size-3.5 text-muted-foreground opacity-60 group-hover/shot:opacity-100" />
            </span>
            <img
              src={url}
              alt={`${item.name} — ${label}`}
              draggable={false}
              referrerPolicy="no-referrer"
              onError={() => setFailed(previous => new Set(previous).add(url))}
              className={cn('max-h-[680px] w-full rounded-lg border border-[#30302e] bg-[#101010] object-contain transition-colors group-hover/shot:border-[#62625f]',
                bundled && 'max-w-[400px]')}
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
  return (
    <section className="flex min-w-0 flex-col gap-2.5 rounded-md border border-[#282826] bg-[#131312] p-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[12px] font-medium text-foreground/90">What's New</h3>
        {item.changelogVersion && (
          <span className="font-mono text-[11px] text-muted-foreground">v{item.changelogVersion}</span>
        )}
      </div>
      <p className="text-[12px] leading-relaxed break-words whitespace-pre-wrap text-foreground/80 select-text [scrollbar-width:thin]">
        {item.changelog}
      </p>
    </section>
  )
}

function AboutRow({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 wrap-anywhere text-right text-foreground/90', mono && 'font-mono text-[11px]')}>{children}</dd>
    </>
  )
}

function AboutCard({ item, feeds }: { item: CatalogItem; feeds: PluginFeed[] }) {
  const plugin = item.installed
  const tags = itemTags(item)
  return (
    <aside className="flex min-w-0 flex-col gap-3 rounded-md border border-[#282826] bg-[#131312] p-3.5">
      <h3 className="text-[12px] font-medium text-foreground/90">About</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[12px]">
        <AboutRow label="Version" mono>
          v{item.version}
        </AboutRow>
        {plugin?.pendingUpdate && (
          <AboutRow label="Latest" mono>
            v{plugin.pendingUpdate.version}
          </AboutRow>
        )}
        {item.author && <AboutRow label="Author">{item.author}</AboutRow>}
        <AboutRow label="Source">
          <span title={sourceLabel(item, feeds)}>{sourceLabel(item, feeds)}</span>
        </AboutRow>
        {plugin && (
          <AboutRow label="Status">
            <span className="inline-flex items-center gap-1.5">
              <StatusDot plugin={plugin} />
              {runtimeLabel(plugin)}
            </span>
          </AboutRow>
        )}
        {plugin && <AboutRow label="Panel">{plugin.manifest.ui ? 'Yes' : 'Background only'}</AboutRow>}
        <AboutRow label="Plugin ID" mono>
          <span title={item.id}>{item.id}</span>
        </AboutRow>
      </dl>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1 border-t border-[#232321] pt-3">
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
    <div className={cn('flex w-full flex-col gap-4', fills ? 'h-full min-h-0 gap-4' : 'pb-5')}>
      <section className="shrink-0 pt-1">
        <div className="flex flex-wrap items-start gap-4">
          <span className="flex size-14 shrink-0 items-center justify-center rounded-lg border border-[#2f2f2d] bg-[#161615] text-[#faf9f5]">
            <PluginIcon icon={item.icon} className="size-7" />
          </span>

          <div className="flex min-w-0 flex-[1_1_180px] @2xl:flex-[1_1_340px] flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <h2 className="min-w-0 truncate text-[20px] font-semibold tracking-wide text-[#faf9f5]">{name}</h2>
              <span className="shrink-0 font-mono text-[12px] text-muted-foreground">v{item.version}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted-foreground">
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
                  <span className="flex items-center gap-1.5">
                    <StatusDot plugin={plugin} />
                    {runtimeLabel(plugin)}
                  </span>
                </>
              )}
            </div>
            {item.description && tab === 'about' && (
              <p className="mt-1 max-w-4xl text-[13px] @max-2xl:-ml-[72px] leading-relaxed text-foreground/85">{item.description}</p>
            )}
          </div>

          {plugin ? (
            <div className="flex flex-wrap items-center gap-2 @2xl:max-w-[50%] @2xl:justify-end">
              {plugin.enabled && <ObsOverlayButtons id={plugin.id} />}
              {unfinished && tab !== 'settings' && (
                <Button size="sm" onClick={showSettings}>
                  <IconAdjustmentsHorizontal />
                  Finish setup
                </Button>
              )}
              {canOpen && (
                <Button size="sm" variant={unfinished || update || tab === 'settings' ? 'outline' : 'default'} onClick={() => openPanel(appPanelId(`plugin:${plugin.id}`))}>
                  <IconExternalLink />
                  Open
                </Button>
              )}
              {update && (
                <Button
                  size="sm"
                  variant={unfinished ? 'outline' : 'default'}
                  disabled={busy !== null}
                  onClick={() => void withBusy('update', () => onUpdate(plugin))}
                >
                  {busy === 'update' ? <Spinner className="text-current" /> : <IconDownload />}
                  Update to v{update.version}
                </Button>
              )}
              <label className="flex h-7 items-center gap-2 rounded-md border border-[#2a2a28] px-2.5 text-[12px] text-foreground/85">
                <PreferenceToggle
                  checked={plugin.enabled}
                  disabled={busy === 'enable'}
                  aria-label={plugin.enabled ? `Disable ${name}` : `Enable ${name}`}
                  onCheckedChange={(v) =>
                    void run(
                      'enable',
                      () => window.stagehand.plugins.setEnabled(plugin.id, v),
                      '',
                      `Could not ${v ? 'enable' : 'disable'} ${name}`
                    )
                  }
                />
                {plugin.enabled ? 'Enabled' : 'Disabled'}
              </label>
              <Button
                size="icon-sm"
                variant="ghost"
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
                variant="ghost"
                disabled={busy === 'uninstall'}
                onClick={uninstall}
                aria-label={armed ? `Click again to uninstall ${name}` : `Uninstall ${name}`}
                className={cn('hover:text-[#ff7a70]', armed && 'bg-destructive/15 text-[#ff7a70] hover:bg-destructive/25')}
              >
                {busy === 'uninstall' ? <Spinner /> : <IconTrash />}
                {armed ? 'Confirm uninstall' : 'Uninstall'}
              </Button>
            </div>
          ) : (
            <div className="flex shrink-0 flex-col gap-1.5 @2xl:items-end">
              <Button size="sm" disabled={busy !== null || !entry} onClick={install}>
                {busy === 'install' ? <Spinner className="text-current" /> : <IconDownload />}
                Install
              </Button>
              <span className="text-[11px] text-muted-foreground">You'll review permissions first.</span>
            </div>
          )}
        </div>
      </section>

      {update && update.newPermissions.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-amber-400/30 bg-amber-400/[0.06] px-3.5 py-2.5">
          <span className="text-[13px] text-amber-200">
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
        <div role="tablist" onKeyDown={navigateChoices} aria-label="Plugin details" className="flex shrink-0 items-stretch gap-5 border-b border-[#282826]">
          <SubTab active={tab === 'about'} onClick={() => setSection('about')}>About</SubTab>
          <SubTab active={tab === 'settings'} onClick={showSettings}>
            Settings
            {unfinished && <span aria-label="Setup not finished" className="size-1.5 rounded-full bg-amber-400" />}
          </SubTab>
          <SubTab active={tab === 'logs'} onClick={() => setSection('logs')}>
            Logs
            {plugin.status === 'error' && <span aria-label="Error" className="size-1.5 rounded-full bg-primary" />}
          </SubTab>
        </div>
      )}

      {plugin?.status === 'error' && plugin.error && (tab !== 'settings' || setup) && (
        <p role="alert" className="rounded-md border border-red-400/30 bg-red-400/10 px-4 py-3 text-[13px] text-[#ffb6ae] select-text">{plugin.error}</p>
      )}
      {plugin && tab === 'settings' && (setup ? (
        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="flex flex-col gap-4 rounded-md border border-border bg-[#151514] p-5">
            <div className="border-b border-border pb-3">
              <h3 className="text-[15px] font-semibold">Finish setup</h3>
              <p className="mt-1 text-[13px] text-amber-200">Required to start {name} · {missingSettings(plugin).join(', ')}</p>
            </div>
            <PluginSettingsForm plugin={plugin} />
            <PluginHotkeysSection plugin={plugin} />
          </section>
          <aside className="flex flex-col gap-4">
            <p className="text-[13px] leading-5 text-muted-foreground">{item.description}</p>
            <AboutCard item={item} feeds={feeds} />
            {plugin.manifest.setupUi && (
              <Button variant="outline" onClick={() => setShowPluginPage(true)}>Show plugin settings</Button>
            )}
          </aside>
        </div>
      ) : fills ? (
        <PluginSettingsView plugin={plugin} layer="surface" />
      ) : (
        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_360px]">
          <section className="rounded-md border border-border bg-[#151514] p-5">
            <PluginSettingsView plugin={plugin} layer="surface" />
          </section>
          <AboutCard item={item} feeds={feeds} />
        </div>
      ))}
      {plugin && tab === 'logs' && (
        <div className="flex h-[min(640px,50vh)] flex-col">
          <PluginLogsView plugin={plugin} />
        </div>
      )}
      {tab === 'about' && (
        <div className="grid items-start gap-5 @4xl:grid-cols-[minmax(0,1fr)_360px]">
          <div className="flex min-w-0 flex-col gap-5 empty:hidden">
            <ScreenshotGallery item={item} />
            <ChangelogCard item={item} />
          </div>
          <div className="flex min-w-0 flex-col gap-4">
            <AboutCard item={item} feeds={feeds} />
            <section className="flex min-w-0 flex-col gap-2">
              <SectionTitle>Permissions</SectionTitle>
              {plugin || entry?.permissions ? (
                <PermissionList
                  permissions={plugin?.grantedPermissions ?? entry?.permissions ?? []}
                  empty="No external permissions (fully isolated)"
                />
              ) : (
                <p className="text-[12px] text-muted-foreground">No special permissions listed.</p>
              )}
              <p className="text-[11px] text-muted-foreground">
                {plugin
                  ? 'Sandboxed. Limited to the permissions you approved.'
                  : "Confirmed against the plugin's manifest before install."}
              </p>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
