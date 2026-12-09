import * as React from 'react'
import { IconAlertTriangle, IconChevronRight, IconPuzzle } from '@tabler/icons-react'

import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'

import { feedLabel, matchesQuery, type CatalogItem, type PreviewFn, type UpdateFn } from './plugin-helpers'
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
