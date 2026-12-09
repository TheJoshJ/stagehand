import * as React from 'react'
import {
  IconAlertTriangle,
  IconChecks,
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

import { errMsg, feedLabel, matchesQuery, type CatalogItem, type PreviewFn, type UpdateFn } from './plugin-helpers'
import { PluginCard } from './plugin-card'

export function CardGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid [grid-template-columns:repeat(auto-fill,minmax(min(235px,100%),1fr))] gap-3.5">{children}</div>
  )
}

export function EmptyState({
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
      <IconPuzzle className="size-5 text-muted-foreground/60" />
      <div className="flex flex-col gap-1">
        <span className="text-[13px] font-medium text-foreground/90">{title}</span>
        <span className="text-[11.5px] text-muted-foreground">{hint}</span>
      </div>
      {action}
    </div>
  )
}

export function NoMatches({ query, onClear }: { query: string; onClear: () => void }) {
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
  goSources
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  goSources: () => void
}) {
  const { plugins } = useDashboard()
  const failedFeeds = plugins.feeds.filter((f) => f.error)
  const q = query.trim().toLowerCase()
  const visible = items.filter((item) => matchesQuery(item, q))

  return (
    <div className="flex flex-col gap-3.5">
      {failedFeeds.length > 0 && (
        <button
          type="button"
          onClick={goSources}
          className="flex items-center gap-2 rounded-md border border-[#2a2a28] bg-[#131312] px-3 py-2 text-left text-[11.5px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <IconAlertTriangle className="size-3.5 shrink-0 text-amber-400" />
          <span className="flex-1">
            {failedFeeds.length === 1
              ? `Couldn't sync ${feedLabel(failedFeeds[0])}`
              : `${failedFeeds.length} collections couldn't sync`}
          </span>
          <span className="flex items-center gap-0.5">
            Sources
            <IconChevronRight className="size-3.5" />
          </span>
        </button>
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
        <CardGrid>
          {visible.map((item) => (
            <PluginCard
              key={item.id}
              item={item}
              mode="browse"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </CardGrid>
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
  goBrowse
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  goBrowse: () => void
}) {
  const installed = React.useMemo(() => {
    const list = items.filter((i) => i.installed)
    // Pending updates float to the top; otherwise keep catalog order.
    return list
      .map((item, index) => ({ item, index }))
      .sort((a, b) => Number(Boolean(b.item.installed?.pendingUpdate)) - Number(Boolean(a.item.installed?.pendingUpdate)) || a.index - b.index)
      .map((x) => x.item)
  }, [items])
  const q = query.trim().toLowerCase()
  const visible = installed.filter((item) => matchesQuery(item, q))
  const updateCount = installed.filter((i) => i.installed?.pendingUpdate).length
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
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground tabular-nums">
        <span>{installed.length} installed</span>
        <span aria-hidden className="text-muted-foreground/40">
          ·
        </span>
        <span>{runningCount} running</span>
        {updateCount > 0 && (
          <>
            <span aria-hidden className="text-muted-foreground/40">
              ·
            </span>
            <span className="text-[#ff8a80]">
              {updateCount} update{updateCount === 1 ? '' : 's'} available
            </span>
          </>
        )}
      </div>
      {visible.length === 0 ? (
        <NoMatches query={query.trim()} onClear={clearQuery} />
      ) : (
        <CardGrid>
          {visible.map((item) => (
            <PluginCard
              key={item.id}
              item={item}
              mode="installed"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </CardGrid>
      )}
    </div>
  )
}

export function UpdatesView({
  items,
  query,
  clearQuery,
  onOpen,
  onPreview,
  onUpdate,
  onRefresh,
  refreshing
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  onRefresh: () => void
  refreshing: boolean
}) {
  const { setPlugins } = useDashboard()
  const [updatingAll, setUpdatingAll] = React.useState(false)
  const pending = React.useMemo(() => items.filter((i) => i.installed?.pendingUpdate), [items])
  const q = query.trim().toLowerCase()
  const visible = pending.filter((item) => matchesQuery(item, q))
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
      if (updated === 0) toast.info(`${plural(needsReview, 'plugin')} require${needsReview === 1 ? 's' : ''} permission review`, 'Open each one and press Update to review its new permissions.')
      else toast.success(detail ? `${title} · ${detail}` : title, detail ? 'Review the remaining updates individually.' : undefined)
    }
    if (failed.length > 0) {
      toast.error(`${plural(failed.length, 'update')} failed`, failed.join(' · '))
    }
  }

  if (updateCount === 0) {
    return (
      <div className="flex flex-col items-center gap-3 px-4 py-20 text-center">
        <IconChecks className="size-5 text-muted-foreground/60" />
        <div className="flex flex-col gap-1">
          <span className="text-[13px] font-medium text-foreground/90">All plugins are up to date</span>
          <span className="text-[11.5px] text-muted-foreground">
            Stagehand checks your subscribed collections automatically.
          </span>
        </div>
        <Button size="sm" variant="outline" disabled={refreshing} onClick={onRefresh}>
          {refreshing ? <Spinner /> : <IconRefresh />}
          {refreshing ? 'Checking…' : 'Check for updates'}
        </Button>
      </div>
    )
  }

  const autoCount = updateCount - reviewCount

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-[#282826] bg-[#131312] py-1.5 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[12px]">
          <span className="font-medium text-[#faf9f5] tabular-nums">
            {updateCount} plugin update{updateCount === 1 ? '' : 's'} available
          </span>
          {reviewCount > 0 && (
            <>
              <span aria-hidden className="text-muted-foreground/40">
                ·
              </span>
              <span className="flex items-center gap-1 text-[11.5px] text-amber-200/90 tabular-nums">
                <IconAlertTriangle className="size-3.5 text-amber-400" />
                {reviewCount} need{reviewCount === 1 ? 's' : ''} permission review
              </span>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button size="sm" variant="ghost" disabled={refreshing || updatingAll} onClick={onRefresh}>
            <IconRefresh className={cn(refreshing && 'animate-spin')} />
            Check again
          </Button>
          <Button
            size="sm"
            disabled={updatingAll || autoCount === 0}
            onClick={() => void updateAll()}
            title={
              autoCount === 0
                ? 'Every pending update needs a permission review — update them individually'
                : reviewCount > 0
                  ? `Applies ${autoCount} update${autoCount === 1 ? '' : 's'}; ones requesting new permissions are left for review`
                  : undefined
            }
          >
            {updatingAll ? <Spinner className="text-current" /> : <IconDownload />}
            Update All
          </Button>
        </div>
      </div>

      {visible.length === 0 ? (
        <NoMatches query={query.trim()} onClear={clearQuery} />
      ) : (
        <CardGrid>
          {visible.map((item) => (
            <PluginCard
              key={item.id}
              item={item}
              mode="updates"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </CardGrid>
      )}
    </div>
  )
}
