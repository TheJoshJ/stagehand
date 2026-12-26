import * as React from 'react'
import {
  IconAlertTriangle,
  IconChevronRight,
  IconDownload,
  IconPuzzle,
  IconRefresh
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { PluginsState } from '@shared/plugin-types'
import type { PluginPageSection } from '@shared/types'

import { errMsg, feedLabel, matchesQuery, needsSetup, type CatalogItem, type PreviewFn, type UpdateFn } from './plugin-helpers'
import { PluginRow, rowLayout, type ListTab } from './plugin-card'

function PluginList({ mode, count, children }: { mode: ListTab; count: number; children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-border">
      <div className={cn(rowLayout(mode), 'sticky top-0 z-10 h-8 rounded-t-md border-b border-border bg-[#1c1c1b] text-xs font-medium text-muted-foreground')}>
        <span>Plugin ({count})</span>
        {mode === 'installed' ? (
          <><span>Version</span><span>Status</span><span /><span /><span className="text-center">Enabled</span></>
        ) : (
          <><span>Description</span><span>Category</span><span>Status</span></>
        )}
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-b-md">{children}</ul>
    </div>
  )
}

function EmptyState({
  title,
  hint,
  action
}: {
  title: string
  hint: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-20 text-center">
      <IconPuzzle className="size-5 text-muted-foreground" />
      <div className="flex flex-col gap-1">
        <span className="text-[13px] font-medium text-foreground/90">{title}</span>
        <span className="text-[12px] text-muted-foreground">{hint}</span>
      </div>
      {action}
    </div>
  )
}

function NoMatches({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 py-14 text-center">
      <span className="text-xs text-muted-foreground">No plugins match “{query}”.</span>
      <Button variant="ghost" size="xs" onClick={onClear}>
        Clear search
      </Button>
    </div>
  )
}

export function BrowseView({
  items,
  query,
  clearQuery,
  onOpen,
  onPreview,
  onUpdate,
  goSources,
  onRefresh,
  refreshing
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string, section?: PluginPageSection) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  goSources: () => void
  onRefresh: () => void
  refreshing: boolean
}) {
  const { plugins } = useDashboard()
  const failedFeeds = plugins.feeds.filter((f) => f.error)
  const q = query.trim().toLowerCase()
  const visible = items.filter((item) => matchesQuery(item, q))

  return (
    <div className="flex flex-col gap-3">
      {failedFeeds.length > 0 && (
        <div role="status" className="flex items-center gap-2 rounded-md border border-amber-400/25 bg-amber-400/[0.07] px-3 py-1 text-[13px] text-amber-200">
          <IconAlertTriangle className="size-3.5 shrink-0 text-amber-400" />
          <span className="flex-1">
            {failedFeeds.length === 1
              ? `Couldn't sync ${feedLabel(failedFeeds[0])}`
              : `${failedFeeds.length} collections couldn't sync`}
          </span>
          <Button size="sm" variant="ghost" className="text-amber-200" onClick={onRefresh} disabled={refreshing}>
            <IconRefresh className={cn(refreshing && 'animate-spin')} />
            {refreshing ? 'Syncing…' : 'Retry sync'}
          </Button>
          <Button size="sm" variant="ghost" className="text-amber-200" onClick={goSources}>
            Manage sources <IconChevronRight />
          </Button>
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState
          title="Nothing to browse yet"
          hint={
            plugins.feeds.length === 0
              ? 'Add a collection, or install a plugin from GitHub or a folder.'
              : 'Refresh your collections, or install a plugin from GitHub or a folder.'
          }
          action={
            <Button size="sm" variant="outline" onClick={goSources}>
              Manage Sources
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <NoMatches query={query.trim()} onClear={clearQuery} />
      ) : (
        <PluginList mode="browse" count={visible.length}>
          {visible.map((item) => (
            <PluginRow
              key={item.id}
              item={item}
              mode="browse"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </PluginList>
      )}
    </div>
  )
}

export function InstalledView({
  items,
  query,
  clearQuery,
  onOpen,
  onPreview,
  onUpdate,
  onRefresh,
  refreshing,
  goBrowse
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string, section?: PluginPageSection) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  onRefresh: () => void
  refreshing: boolean
  goBrowse: () => void
}) {
  const installed = React.useMemo(() => {
    // Whatever needs attention floats to the top; otherwise keep catalog order.
    const rank = ({ installed }: CatalogItem) => {
      if (installed?.enabled && installed.status === 'error') return 0
      if (installed?.pendingUpdate) return 1
      if (installed && needsSetup(installed)) return 2
      return 3
    }
    return items.filter((i) => i.installed).sort((a, b) => rank(a) - rank(b))
  }, [items])
  const q = query.trim().toLowerCase()
  const visible = installed.filter((item) => matchesQuery(item, q))
  const pending = installed.filter((i) => i.installed?.pendingUpdate)
  const errorCount = installed.filter((i) => i.installed?.enabled && i.installed.status === 'error').length
  const unfinishedCount = installed.filter((i) => i.installed && needsSetup(i.installed)).length
  const runningCount = installed.filter((i) => i.installed?.enabled && i.installed.status === 'running').length

  if (installed.length === 0) {
    return (
      <EmptyState
        title="Nothing installed yet"
        hint="Install from Browse, a GitHub repo, or a local folder."
        action={
          <Button size="sm" variant="outline" onClick={goBrowse}>
            Browse Plugins
          </Button>
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {pending.length > 0 && <UpdatesBar pending={pending} onRefresh={onRefresh} refreshing={refreshing} />}
      <div className="flex min-h-6 items-center gap-1.5 text-[12px] text-muted-foreground tabular-nums">
        <span>{installed.length} installed</span>
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <span>{runningCount} running</span>
        {errorCount > 0 && <span className="text-[#ff9b93]">· {errorCount} in error</span>}
        {unfinishedCount > 0 && (
          <>
            <span aria-hidden className="text-muted-foreground">
              ·
            </span>
            <span className="text-amber-200/90">{unfinishedCount} awaiting setup</span>
          </>
        )}
        {pending.length === 0 && (
          <Button size="xs" variant="ghost" className="ml-auto" disabled={refreshing} onClick={onRefresh}>
            <IconRefresh className={cn(refreshing && 'animate-spin')} />
            {refreshing ? 'Checking…' : 'Check for updates'}
          </Button>
        )}
      </div>
      {visible.length === 0 ? (
        <NoMatches query={query.trim()} onClear={clearQuery} />
      ) : (
        <PluginList mode="installed" count={visible.length}>
          {visible.map((item) => (
            <PluginRow
              key={item.id}
              item={item}
              primary={pending.length === 1}
              mode="installed"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </PluginList>
      )}
    </div>
  )
}

/** Shown above the installed list while any update is waiting. */
function UpdatesBar({
  pending,
  onRefresh,
  refreshing
}: {
  pending: CatalogItem[]
  onRefresh: () => void
  refreshing: boolean
}) {
  const { setPlugins } = useDashboard()
  const [updatingAll, setUpdatingAll] = React.useState(false)
  const updateCount = pending.length
  const reviewCount = pending.filter((i) => (i.installed?.pendingUpdate?.newPermissions.length ?? 0) > 0).length

  /**
   * Applies every update that asks for no new permissions. Anything that adds
   * permissions is left for its own review screen, so consent is never skipped.
   */
  const updateAll = async () => {
    if (updatingAll) return
    setUpdatingAll(true)
    let updated = 0
    let needsReview = 0
    const failed: string[] = []
    let latest: PluginsState | undefined
    try {
      for (const item of pending) {
        const plugin = item.installed
        const update = plugin?.pendingUpdate
        if (!plugin || !update) continue
        if (update.newPermissions.length > 0) {
          needsReview++
          continue
        }
        try {
          const r = await window.stagehand.plugins.approveUpdate(plugin.id)
          if (r.ok) {
            updated++
            if (r.data) latest = r.data
          } else failed.push(`${plugin.manifest.name}: ${r.error ?? 'unknown error'}`)
        } catch (err) {
          failed.push(`${plugin.manifest.name}: ${errMsg(err)}`)
        }
      }
    } finally {
      if (latest) setPlugins(latest)
      setUpdatingAll(false)
    }
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
    if (updated > 0 || needsReview > 0) {
      const title = `Updated ${plural(updated, 'plugin')}`
      const detail = needsReview > 0 ? `${needsReview} require${needsReview === 1 ? 's' : ''} permission review` : undefined
      if (updated === 0) toast.info(`${plural(needsReview, 'plugin')} require${needsReview === 1 ? 's' : ''} permission review`, 'Choose Review update for each plugin to see the new permissions.')
      else toast.success(detail ? `${title} · ${detail}` : title, detail ? 'Review the remaining updates individually.' : undefined)
    }
    if (failed.length > 0) {
      toast.error(`${plural(failed.length, 'update')} failed`, failed.join(' · '))
    }
  }

  const autoCount = updateCount - reviewCount

  return (
    <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-[#282826] bg-[#131312] py-1.5 pr-1.5 pl-3">
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px]">
        <span className="font-medium text-[#faf9f5] tabular-nums">
          {updateCount} plugin update{updateCount === 1 ? '' : 's'} available
        </span>
        {reviewCount > 0 && (
          <>
            <span aria-hidden className="text-muted-foreground">
              ·
            </span>
            <span className="flex items-center gap-1 text-[12px] text-amber-200/90 tabular-nums">
              <IconAlertTriangle className="size-3.5 text-amber-400" />
              {reviewCount} need{reviewCount === 1 ? 's' : ''} permission review before installation
            </span>
          </>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button size="sm" variant="ghost" disabled={refreshing || updatingAll} onClick={onRefresh}>
          <IconRefresh className={cn(refreshing && 'animate-spin')} />
          Check again
        </Button>
        {autoCount > 0 && <Button
          size="sm"
          disabled={updatingAll || refreshing}
          onClick={() => void updateAll()}
          title={
            reviewCount > 0
                ? `Applies ${autoCount} update${autoCount === 1 ? '' : 's'}; ones requesting new permissions are left for review`
                : undefined
          }
        >
          {updatingAll ? <Spinner className="text-current" /> : <IconDownload />}
          {reviewCount > 0 ? `Update ${autoCount} without new permissions` : 'Update all'}
        </Button>}
      </div>
    </div>
  )
}
