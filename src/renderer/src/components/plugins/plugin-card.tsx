import * as React from 'react'
import { IconAdjustmentsHorizontal, IconAlertTriangle, IconDownload, IconExternalLink } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { appPanelId } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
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
  const newPermCount = update?.newPermissions.length ?? 0

  const act = async (key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const install = () => {
    if (!entry) return
    void act('install', () =>
      onPreview(() => window.stagehand.plugins.previewFromFeed({ feedUrl: entry.feedUrl, pluginId: entry.id }))
    )
  }
  const doUpdate = () => {
    if (!installed) return
    void act('update', () => onUpdate(installed))
  }
  const open = () => {
    openPanel(appPanelId(`plugin:${item.id}`))
  }
  const configure = () => {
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
  const warning = unfinished || (!managing && update)
  const status = installed && (
    <span className={cn('flex items-center gap-1.5', error ? 'text-danger' : warning ? 'text-warn' : 'text-foreground')}>
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
        {error || warning ? <IconAlertTriangle className="size-4" /> : <StatusDot plugin={installed} />}
      </span>
      {error ? 'Error' : unfinished ? 'Needs setup' : !managing && update ? `v${update.version} available` : runtimeLabel(installed)}
    </span>
  )
  const configurable = installed && hasSettings(installed)
  const action = !installed ? (
    <Button data-list-control="action" size="sm" variant="subtle" disabled={!!busy || !entry} onClick={install}>
      {busy === 'install' ? <Spinner /> : <IconDownload />} Install
    </Button>
  ) : update ? (
    <Button data-list-control="action" size="sm" variant="outline" disabled={!!busy} onClick={doUpdate}>
      {busy === 'update' ? <Spinner /> : <IconDownload />}
      {newPermCount ? 'Review update' : 'Update'}
    </Button>
  ) : unfinished ? (
    <Button data-list-control="action" size="sm" variant="outline" className="text-warn" onClick={configure}>
      <IconAdjustmentsHorizontal /> Finish setup
    </Button>
  ) : error ? (
    <Button data-list-control="action" size="sm" variant="outline" onClick={() => onOpen(item.id, 'logs')}>View logs</Button>
  ) : canOpen ? (
    <Button data-list-control="action" size="sm" variant="outline" onClick={open}><IconExternalLink /> Open panel</Button>
  ) : (
    <Button data-list-control="action" size="sm" variant="outline" onClick={managing ? () => onOpen(item.id, 'about') : configure}>
      {!managing && configurable ? 'Settings' : 'Details'}
    </Button>
  )

  return (
    <li data-plugin-id={item.id} className={cn(rowLayout(mode), 'group relative min-h-14 scroll-mt-8 bg-panel py-1.5 hover:bg-raised focus-within:bg-raised')}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md border border-strong bg-overlay">
          <PluginIcon icon={item.icon} className="size-5" />
        </span>
        <div className="min-w-0">
          <h3 className="text-base leading-5 font-semibold">
            <button
              type="button"
              data-list-control="details"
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
          <span className="text-sm tabular-nums">v{item.version}</span>
          <div className="text-sm">{status}</div>
          <div className="flex min-w-0 flex-col gap-1 text-sm wrap-anywhere text-muted-foreground">
            {!error && !unfinished && !update && (installed.manifest.ui ? 'Workspace panel' : 'Background only')}
            {error && installed.error && <span className="text-danger">{installed.error}</span>}
            {unfinished && <span className="text-warn">Missing {missingSettings(installed).join(', ')}</span>}
            {update && <span className="text-warn">
              v{update.version} available · {newPermCount ? `${newPermCount} new permission${newPermCount === 1 ? '' : 's'}` : 'No new permissions'}
            </span>}
          </div>
        </>
      ) : (
        <>
          <p className="line-clamp-2 text-sm leading-[18px] text-pretty wrap-anywhere text-foreground/85" title={item.description}>
            {item.description || 'No description provided.'}
          </p>
          <span className="text-xs wrap-anywhere text-muted-foreground" title={tags.join(', ')}>{tags[0] || '—'}</span>
          <div className="text-xs">{status}</div>
        </>
      )}
      <div className="relative grid">{action}</div>
      {managing && installed && (
        <>
          <Button
            className="relative" size="sm" variant="ghost" data-list-control="settings"
            onClick={() => onOpen(item.id, 'settings')}
            aria-label={`${item.name} settings`}
          >
            <IconAdjustmentsHorizontal /> Settings
          </Button>
          <Switch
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
    ? 'grid-cols-[minmax(216px,1fr)_80px_112px_minmax(180px,1.35fr)_124px_96px_56px]'
    : 'grid-cols-[minmax(232px,1fr)_minmax(0,3fr)_112px_120px_124px]')
}
