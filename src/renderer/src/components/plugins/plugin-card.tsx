import * as React from 'react'
import { IconAdjustmentsHorizontal, IconAlertTriangle, IconArrowRight, IconDownload, IconExternalLink } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { appPanelId } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type { AppIcon, PluginPageSection } from '@shared/types'

import {
  GRID_TEXTURE,
  bannerArt,
  errMsg,
  hasSettings,
  itemTags,
  needsSetup,
  runtimeLabel,
  safeImageUrl,
  type CatalogItem,
  type PreviewFn,
  type UpdateFn
} from './plugin-helpers'
import { PluginIcon, StatusDot, TagRow } from './plugin-primitives'

/** Generated obsidian artwork for plugins without a custom banner. */
export function BannerArt({ id, icon, emblem }: { id: string; icon?: AppIcon; emblem: boolean }) {
  const { hue, x, y } = bannerArt(id)
  return (
    <div aria-hidden className="absolute inset-0 bg-[#0d0d0c]">
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(95% 130% at ${x}% ${y}%, hsl(${hue} 72% 46% / 0.26), transparent 62%), radial-gradient(70% 90% at ${100 - x}% 100%, hsl(${(hue + 36) % 360} 60% 42% / 0.09), transparent 70%)`
        }}
      />
      <div className="absolute inset-0" style={GRID_TEXTURE} />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-[#0d0d0c]/70 to-transparent" />
      {emblem && (
        <span
          className="absolute top-1/2 left-1/2 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md border border-[#2e2e2c] bg-[#121211]/95 text-[#faf9f5]/90"
          style={{
            boxShadow: `0 10px 28px -10px rgba(0,0,0,0.9), 0 0 0 1px hsl(${hue} 70% 50% / 0.08), inset 0 1px 0 rgba(250,249,245,0.06)`
          }}
        >
          <PluginIcon icon={icon} className="size-6" />
        </span>
      )}
    </div>
  )
}

export function PluginBanner({
  item,
  emblem = true,
  className,
  children
}: {
  item: CatalogItem
  emblem?: boolean
  className?: string
  children?: React.ReactNode
}) {
  const url = safeImageUrl(item.bannerUrl)
  const [failed, setFailed] = React.useState<string | null>(null)
  const showImage = url !== null && failed !== url
  return (
    <div className={cn('relative overflow-hidden bg-[#0d0d0c]', className)}>
      {showImage ? (
        <img
          src={url}
          alt=""
          draggable={false}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(url)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <BannerArt id={item.id} icon={item.icon} emblem={emblem} />
      )}
      {children}
    </div>
  )
}

export function BannerBadge({ tone, children }: { tone: 'update' | 'quiet'; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'absolute top-2 right-2 flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10px] leading-[1.35] font-medium',
        tone === 'update'
          ? 'bg-primary text-primary-foreground'
          : 'border border-white/10 bg-black/65 text-[#faf9f5]/85'
      )}
    >
      {children}
    </span>
  )
}

export type ListTab = 'browse' | 'installed'

export function PluginCard({
  item,
  mode,
  onOpen,
  onPreview,
  onUpdate
}: {
  item: CatalogItem
  mode: ListTab
  onOpen: (id: string, section?: PluginPageSection) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
}) {
  const { setPlugins } = useDashboard()
  const { openPanel } = useLayout()
  const [busy, setBusy] = React.useState<null | 'install' | 'update' | 'enable'>(null)
  const { installed, entry } = item
  const update = installed?.pendingUpdate
  const canOpen = Boolean(installed?.manifest.ui && installed.enabled)
  const unfinished = Boolean(installed && needsSetup(installed))
  const tags = itemTags(item)
  const isUpdates = mode === 'installed' && Boolean(installed && update)
  // Release notes only when they describe the pending version.
  const updateNotes = update && item.changelog && item.changelogVersion === update.version ? item.changelog : undefined
  const newPermCount = update?.newPermissions.length ?? 0

  const act = async (e: React.MouseEvent, key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    e.stopPropagation()
    if (busy) return
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const install = (e: React.MouseEvent) => {
    if (!entry) return
    void act(e, 'install', () =>
      onPreview(() => window.stagehand.plugins.previewFromFeed({ feedUrl: entry.feedUrl, pluginId: entry.id }))
    )
  }
  const doUpdate = (e: React.MouseEvent) => {
    if (!installed) return
    void act(e, 'update', () => onUpdate(installed))
  }
  const open = (e: React.MouseEvent) => {
    e.stopPropagation()
    openPanel(appPanelId(`plugin:${item.id}`))
  }
  const configure = (e: React.MouseEvent) => {
    e.stopPropagation()
    onOpen(item.id, installed && hasSettings(installed) ? 'settings' : 'about')
  }
  const setEnabled = async (v: boolean) => {
    if (!installed) return
    setBusy('enable')
    try {
      const r = await window.stagehand.plugins.setEnabled(installed.id, v)
      if (r.ok) {
        if (r.data) setPlugins(r.data)
      } else toast.error(`Could not ${v ? 'enable' : 'disable'} ${item.name}`, r.error)
    } catch (err) {
      toast.error(`Could not ${v ? 'enable' : 'disable'} ${item.name}`, errMsg(err))
    } finally {
      setBusy(null)
    }
  }

  const updateButton = (label: string, className?: string) => (
    <Button size="sm" className={className} disabled={busy !== null} onClick={doUpdate}>
      {busy === 'update' ? <Spinner className="text-current" /> : <IconDownload />}
      <span className="truncate">{label}</span>
    </Button>
  )
  const openButton = (variant: 'outline' | 'subtle', className?: string) => (
    <Button size="sm" variant={variant} className={className} onClick={open}>
      <IconExternalLink />
      Open
    </Button>
  )
  const configurable = Boolean(installed && hasSettings(installed))
  const settingsButton = (className?: string) => (
    <Button size="sm" variant="outline" className={className} onClick={configure}>
      {configurable && <IconAdjustmentsHorizontal />}
      {configurable ? 'Settings' : 'Details'}
    </Button>
  )
  const finishButton = (className?: string) => (
    <Button size="sm" className={className} onClick={configure}>
      <IconAdjustmentsHorizontal />
      Finish setup
    </Button>
  )

  // The next useful step comes first: install, update, finish setup, then open.
  let cta: React.ReactNode
  if (!installed) {
    cta = (
      <Button size="sm" variant="subtle" className="w-full" disabled={busy !== null || !entry} onClick={install}>
        {busy === 'install' ? <Spinner /> : <IconDownload />}
        Install
      </Button>
    )
  } else if (mode === 'browse') {
    cta = update
      ? updateButton(`Update to v${update.version}`, 'w-full')
      : unfinished
        ? finishButton('w-full')
        : canOpen
          ? openButton('outline', 'w-full')
          : settingsButton('w-full')
  } else {
    cta = (
      <div className="flex gap-2">
        {update
          ? updateButton('Update', 'min-w-0 flex-1')
          : unfinished
            ? finishButton('min-w-0 flex-1')
            : canOpen && openButton('subtle', 'min-w-0 flex-1')}
        {(update || !unfinished) && settingsButton('min-w-0 flex-1')}
        {!update && unfinished && canOpen && openButton('outline', 'min-w-0 flex-1')}
      </div>
    )
  }

  let badge: React.ReactNode = null
  if (update) badge = <BannerBadge tone="update">Update</BannerBadge>
  else if (unfinished) badge = <BannerBadge tone="quiet">Setup not finished</BannerBadge>
  else if (mode === 'browse' && installed)
    badge = <BannerBadge tone="quiet">{installed.enabled ? 'Installed' : 'Disabled'}</BannerBadge>

  return (
    <div
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-md border border-[#282826] bg-[#131312] transition-[border-color,background-color] duration-150',
        'hover:border-[#3a3a38] hover:bg-[#181817]'
      )}
    >
      <PluginBanner item={item} className="aspect-[16/9] border-b border-[#232321]">
        {badge}
      </PluginBanner>

      <div className="flex flex-1 flex-col gap-2 p-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="min-w-0 flex-1 truncate font-display text-[14.5px] font-semibold text-[#faf9f5]">{item.name}</h3>
          {mode === 'installed' && installed && (
            <span className="relative z-[2] flex shrink-0" onClick={(e) => e.stopPropagation()}>
              <Switch
                size="sm"
                checked={installed.enabled}
                disabled={busy === 'enable'}
                aria-label={installed.enabled ? `Disable ${item.name}` : `Enable ${item.name}`}
                title={installed.enabled ? 'Disable' : 'Enable'}
                onCheckedChange={(v) => void setEnabled(v)}
              />
            </span>
          )}
        </div>

        <div className="-mt-1 flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {mode === 'installed' && installed && (
              <>
                <StatusDot plugin={installed} />
                <span className={cn('shrink-0', installed.enabled && installed.status === 'error' && 'text-[#ff9b93]')}>
                  {runtimeLabel(installed)}
                </span>
                {item.author && (
                  <span aria-hidden className="text-muted-foreground/40">
                    ·
                  </span>
                )}
              </>
            )}
            {item.author ? (
              <span className="truncate">{item.author}</span>
            ) : (
              mode === 'browse' && <span className="truncate text-muted-foreground/60">Unknown author</span>
            )}
          </div>
          {isUpdates && installed && update ? (
            <span
              className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground/80"
              aria-label={`Version ${installed.manifest.version} to ${update.version}`}
            >
              v{installed.manifest.version}
              <IconArrowRight aria-hidden className="size-3 text-muted-foreground/50" />
              <span className="text-[#faf9f5]">v{update.version}</span>
            </span>
          ) : (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80">v{item.version}</span>
          )}
        </div>

        {isUpdates ? (
          <p
            className={cn(
              'line-clamp-3 min-h-[4.35em] text-[12px] leading-[1.45] whitespace-pre-line',
              updateNotes ? 'text-muted-foreground' : 'text-muted-foreground/50 italic'
            )}
          >
            {updateNotes || 'No release notes provided.'}
          </p>
        ) : (
          <p
            className={cn(
              'line-clamp-3 min-h-[4.35em] text-[12px] leading-[1.45]',
              item.description ? 'text-muted-foreground' : 'text-muted-foreground/50 italic'
            )}
          >
            {item.description || 'No description provided.'}
          </p>
        )}

        {isUpdates ? (
          <div className="flex min-h-[21px] items-center gap-1.5 text-[11px]">
            {newPermCount > 0 ? (
              <>
                <IconAlertTriangle className="size-3.5 shrink-0 text-amber-400" />
                <span className="text-amber-200/90">
                  Requests {newPermCount} new permission{newPermCount === 1 ? '' : 's'} · review required
                </span>
              </>
            ) : (
              <span className="text-muted-foreground/70">No new permissions</span>
            )}
          </div>
        ) : (
          <TagRow tags={tags} className="min-h-[21px]" />
        )}

        <div className="relative z-[2] mt-auto pt-1">{cta}</div>
      </div>

      {/* Whole-card hit target (sits above content, below the interactive controls). */}
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        aria-label={`${item.name} details`}
        className="absolute inset-0 z-[1] cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      />
    </div>
  )
}
