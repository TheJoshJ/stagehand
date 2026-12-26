import * as React from 'react'
import { IconAdjustmentsHorizontal, IconAlertTriangle, IconDownload, IconExternalLink } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { appPanelId } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { PreferenceToggle } from '@/components/ui/preference-toggle'
import type { PluginPageSection } from '@shared/types'

import {
  errMsg,
  hasSettings,
  itemTags,
  needsSetup,
  runtimeLabel,
  missingSettings,
  type CatalogItem,
  type PreviewFn,
  type UpdateFn
} from './plugin-helpers'
import { PluginIcon, StatusDot } from './plugin-primitives'

export type ListTab = 'browse' | 'installed'

export function PluginRow({
  item,
  mode,
  primary = false,
  onOpen,
  onPreview,
  onUpdate
}: {
  item: CatalogItem
  mode: ListTab
  primary?: boolean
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

  const managing = mode === 'installed'
  const error = installed?.enabled && installed.status === 'error'
  const configurable = installed && hasSettings(installed)
  const action = !installed ? (
    <Button size="sm" variant="subtle" disabled={!!busy || !entry} onClick={install}>
      {busy === 'install' ? <Spinner /> : <IconDownload />} Install
    </Button>
  ) : update ? (
    <Button size="sm" variant={primary && newPermCount ? 'default' : 'outline'} disabled={!!busy} onClick={doUpdate}>
      {busy === 'update' ? <Spinner /> : <IconDownload />}
      {newPermCount ? 'Review update' : 'Update'}
    </Button>
  ) : unfinished ? (
    <Button size="sm" variant="outline" className="text-amber-200" onClick={configure}>
      <IconAdjustmentsHorizontal /> Finish setup
    </Button>
  ) : error ? (
    <Button size="sm" variant="outline" onClick={() => onOpen(item.id, 'logs')}>View logs</Button>
  ) : canOpen ? (
    <Button size="sm" variant="outline" onClick={open}><IconExternalLink /> Open panel</Button>
  ) : (
    <Button size="sm" variant="outline" onClick={managing ? () => onOpen(item.id, 'about') : configure}>
      {!managing && configurable ? 'Settings' : 'Details'}
    </Button>
  )

  return (
    <li className={cn(rowLayout(mode), 'group relative min-h-[59px] scroll-mt-8 bg-[#111110] py-2 hover:bg-[#1c1c1b] focus-within:bg-[#1c1c1b]')}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md border border-[#343432] bg-[#20201e]">
          <PluginIcon icon={item.icon} className="size-5" />
        </span>
        <div className="min-w-0">
          <h3 className="text-[15px] leading-5 font-semibold">
            <button
              type="button"
              onClick={() => onOpen(item.id)}
              aria-label={`${item.name} details`}
              className="min-h-6 cursor-pointer text-left wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >{item.name}</button>
          </h3>
          <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            {item.author && <span className="wrap-anywhere">{item.author}</span>}
            {!managing && <span className="tabular-nums">v{item.version}</span>}
          </div>
        </div>
      </div>
      {managing && installed ? (
        <>
          <span className="text-[13px] tabular-nums">v{item.version}</span>
          <div className="flex flex-col gap-1 text-[13px] wrap-anywhere">
            <span className={cn('flex items-center gap-2', error ? 'text-[#ff9b93]' : unfinished ? 'text-amber-200' : 'text-foreground')}>
              {unfinished ? <IconAlertTriangle className="size-4" /> : <StatusDot plugin={installed} />}
              {unfinished && !error ? 'Setup required' : runtimeLabel(installed)}
            </span>
            {error && installed.error && <span className="text-[#ffb6ae]">{installed.error}</span>}
            {unfinished && <span className="text-amber-200">Missing {missingSettings(installed).join(', ')}</span>}
            {update && <span className="text-amber-200">
              v{update.version} available · {newPermCount ? `${newPermCount} new permission${newPermCount === 1 ? '' : 's'}` : 'No new permissions'}
            </span>}
          </div>
        </>
      ) : (
        <>
          <p className="text-[13px] leading-[18px] text-pretty wrap-anywhere text-foreground/85">
            {item.description || 'No description provided.'}
          </p>
          <span className="text-xs wrap-anywhere text-muted-foreground" title={tags.join(', ')}>{tags[0] || '—'}</span>
          <span className={cn('flex items-center gap-2 text-xs', error ? 'text-[#ff9b93]' : unfinished || update ? 'text-amber-200' : 'text-muted-foreground')}>
            {installed && <>
              {unfinished || update ? <IconAlertTriangle className="size-3.5" /> : <StatusDot plugin={installed} />}
              {error ? 'Error' : unfinished ? 'Needs setup' : update ? `v${update.version} available` : runtimeLabel(installed)}
            </>}
          </span>
        </>
      )}
      <div className="relative grid">{action}</div>
      {managing && installed && (
        <>
          <Button
            className="relative" size="sm" variant="ghost"
            onClick={() => onOpen(item.id, 'settings')}
            aria-label={`${item.name} settings`}
          >
            <IconAdjustmentsHorizontal /> Settings
          </Button>
          <PreferenceToggle
            className="relative justify-self-center"
            checked={installed.enabled}
            disabled={!!busy}
            aria-label={installed.enabled ? `Disable ${item.name}` : `Enable ${item.name}`}
            onCheckedChange={(v) => void setEnabled(v)}
          />
        </>
      )}
    </li>
  )
}

export function rowLayout(mode: ListTab) {
  return cn('grid items-center gap-x-4 px-4', mode === 'installed'
    ? 'grid-cols-[minmax(220px,1fr)_80px_minmax(200px,2fr)_124px_96px_56px]'
    : 'grid-cols-[minmax(232px,1fr)_minmax(0,3fr)_112px_112px_124px]')
}
