import * as React from 'react'
import { IconDownload, IconExternalLink, IconSettings, IconShield, IconTool } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { appPanelId } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { PluginPageSection } from '@shared/types'

import {
  errMsg,
  hasSettings,
  itemTags,
  needsSetup,
  sourceSummary,
  missingSettings,
  type CatalogItem,
  type PreviewFn,
  type UpdateFn
} from './plugin-helpers'
import { PluginEnabledSwitch, PluginIcon, PluginStatus } from './plugin-primitives'

export type ListTab = 'browse' | 'installed'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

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
  const upToDate = installed?.source.type === 'feed' && item.feed?.url === installed.source.feedUrl &&
    item.feed.lastSyncedAt && !item.feed.error && entry?.version === item.version
  const status = installed && <PluginStatus plugin={installed} />
  const action = !installed ? (
    <Button aria-label={`Install ${item.name}`} data-list-control="action" size="sm" variant="subtle" disabled={!!busy || !entry} onClick={install}>
      {busy === 'install' ? <Spinner /> : <IconDownload />} Install
    </Button>
  ) : update ? (
    <Button aria-label={`${newPermCount ? 'Review update for' : 'Update'} ${item.name}`} data-list-control="action" size="sm" variant="outline" className="px-2" disabled={!!busy} onClick={doUpdate}>
      {busy === 'update' ? <Spinner /> : newPermCount ? <IconShield /> : <IconDownload />}
      {newPermCount ? 'Review update' : 'Update'}
    </Button>
  ) : unfinished ? (
    <Button aria-label={`Finish setup of ${item.name}`} data-list-control="action" size="sm" variant="outline" className="text-warn" onClick={configure}>
      <IconTool /> Finish setup
    </Button>
  ) : error ? (
    <Button aria-label={`View logs of ${item.name}`} data-list-control="action" size="sm" variant="outline" onClick={() => onOpen(item.id, 'logs')}>View logs</Button>
  ) : canOpen ? (
    <Button aria-label={`Open panel of ${item.name}`} data-list-control="action" size="sm" variant="outline" onClick={open}><IconExternalLink /> Open panel</Button>
  ) : (
    <Button aria-label={`Details of ${item.name}`} data-list-control="action" size="sm" variant="outline" onClick={() => onOpen(item.id, 'about')}>Details</Button>
  )

  return (
    <li role="row" data-plugin-id={item.id} className={cn(rowLayout(mode), 'group relative min-h-14 scroll-mt-8 bg-panel py-1.5 hover:bg-raised focus-within:bg-raised')}>
      <div role="cell" className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md border border-strong bg-overlay">
          <PluginIcon icon={item.icon} className="size-5" />
        </span>
        <div className="min-w-0">
          <h3 className="text-sm leading-5 font-semibold">
            <button
              type="button"
              data-list-control="details"
              onClick={() => onOpen(item.id)}
              aria-label={`${item.name} details`}
              className="min-h-6 cursor-pointer text-left wrap-anywhere decoration-muted-foreground underline-offset-[3px] outline-none hover:underline after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >{item.name}</button>
          </h3>
          <div className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
            {item.author && <span className="wrap-anywhere">{item.author}</span>}
            {!managing && (
              <span className="tabular-nums">
                v{item.version}
                {update && <span className="text-foreground"><span aria-hidden> → </span><span className="sr-only"> can be updated to </span>v{update.version}</span>}
              </span>
            )}
          </div>
        </div>
      </div>
      {managing && installed ? (
        <>
          <span role="cell" className="text-sm tabular-nums wrap-anywhere">v{item.version}</span>
          <span role="cell" className="hidden text-sm text-muted-foreground tabular-nums @min-[1300px]:block" title={new Date(installed.updatedAt).toLocaleString()}>
            {dateFormat.format(installed.updatedAt)}
          </span>
          <div role="cell" className="flex text-sm">{status}</div>
          <div role="cell" className="flex min-w-0 flex-col gap-1 text-sm wrap-anywhere text-muted-foreground">
            {!error && !unfinished && !update && (upToDate ? 'Up to date' : sourceSummary(installed.source))}
            {error && installed.error && <span className="text-danger">{installed.error}</span>}
            {unfinished && <span className="text-warn">Missing {missingSettings(installed).join(', ')}</span>}
            {update && <span className="inline-flex items-center gap-1.5 text-foreground tabular-nums">
              <IconDownload aria-hidden className="size-4 shrink-0" />
              v{update.version} available · {newPermCount ? `${newPermCount} new permission${newPermCount === 1 ? '' : 's'}` : 'No new permissions'}
            </span>}
          </div>
        </>
      ) : (
        <>
          <p role="cell" className="max-w-[690px] text-sm leading-[18px] text-pretty wrap-anywhere text-foreground/85">
            {item.description || 'No description provided.'}
          </p>
          <span role="cell" className="hidden text-xs wrap-anywhere text-muted-foreground @min-[1300px]:block" title={tags.join(', ')}>{tags[0] || '—'}</span>
          <div role="cell" className="flex text-xs">{status || <span className="text-muted-foreground">Not installed</span>}</div>
        </>
      )}
      <div role="cell" className="relative grid grid-cols-1">{action}</div>
      {managing && installed && (
        <>
          <div role="cell" className="relative grid grid-cols-1">
            <Button
              size="sm" variant="ghost" data-list-control="settings"
              onClick={() => onOpen(item.id, 'settings')}
              aria-label={`${item.name} settings`}
            >
              <IconSettings /> Settings
            </Button>
          </div>
          <div role="cell" className="grid">
            <PluginEnabledSwitch bare plugin={installed} disabled={!!busy} onChange={setEnabled} />
          </div>
        </>
      )}
    </li>
  )
}

export function rowLayout(mode: ListTab) {
  return cn(
    'grid items-center gap-x-3 px-3 @min-[1300px]:gap-x-4 @min-[1300px]:px-4',
    mode === 'installed'
      ? 'grid-cols-[minmax(192px,1fr)_68px_108px_minmax(158px,1.2fr)_128px_96px_94px] @min-[1300px]:grid-cols-[minmax(224px,1fr)_88px_118px_120px_minmax(236px,1.05fr)_128px_100px_100px]'
      : 'grid-cols-[minmax(208px,1fr)_minmax(0,690px)_116px_128px] @min-[1300px]:grid-cols-[minmax(232px,2fr)_minmax(0,690px)_minmax(108px,1fr)_minmax(116px,1fr)_128px] @min-[1450px]:gap-x-7'
  )
}
