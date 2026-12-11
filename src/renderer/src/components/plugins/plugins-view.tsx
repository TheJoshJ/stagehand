import * as React from 'react'
import {
  IconArrowLeft,
  IconBrandGithub,
  IconChevronRight,
  IconFolderOpen,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconWorld,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { useOverlayLock } from '@/lib/overlay'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { InstalledPluginView, PluginInstallPreview } from '@shared/plugin-types'

import { buildCatalog, errMsg, type IconComponent, type PreviewFn, type UpdateFn } from './plugin-helpers'
import { FlatTab } from './plugin-primitives'
import { InstallReviewScreen, type ReviewData } from './plugin-install-review'
import type { ListTab } from './plugin-card'
import { BrowseView, InstalledView, UpdatesView } from './plugin-lists'
import { PluginDetail } from './plugin-detail'
import { SourcesTab, type SourcesFocus, type SourcesTarget } from './plugin-sources'

function useFeedRefresh() {
  const { setPlugins } = useDashboard()
  const [refreshing, setRefreshing] = React.useState(false)

  const refresh = React.useCallback(async () => {
    setRefreshing(true)
    try {
      const r = await window.stagehand.plugins.refreshFeeds()
      if (!r.ok) {
        toast.error('Could not refresh collections', r.error)
        return
      }
      if (r.data) setPlugins(r.data)
      const u = await window.stagehand.plugins.checkUpdates()
      if (u.ok && u.data) setPlugins(u.data)
    } catch (err) {
      toast.error('Could not refresh collections', errMsg(err))
    } finally {
      setRefreshing(false)
    }
  }, [setPlugins])

  return { refresh, refreshing }
}

const ADD_ROW =
  'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-[#2a2927] focus-visible:bg-[#2a2927]'

function AddMenu({
  onGithub,
  onLocal,
  onCollection
}: {
  onGithub: () => void
  onLocal: () => void
  onCollection: () => void
}) {
  const [open, setOpen] = React.useState(false)
  const skipReturnFocus = React.useRef(false)
  const pick = (fn: () => void) => () => {
    skipReturnFocus.current = true
    setOpen(false)
    fn()
  }
  const rows: Array<{ Icon: IconComponent; label: string; hint: string; onClick: () => void }> = [
    { Icon: IconBrandGithub, label: 'Install from GitHub…', hint: 'A public repo with a Stagehand release', onClick: onGithub },
    { Icon: IconFolderOpen, label: 'Load local folder…', hint: 'Pick a plugin folder on this computer', onClick: onLocal },
    { Icon: IconWorld, label: 'Add plugin collection…', hint: 'Subscribe to a plugins.json catalog', onClick: onCollection }
  ]

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) skipReturnFocus.current = false
        setOpen(next)
      }}
    >
      <PopoverTrigger
        aria-label="Add plugin"
        title="Add a plugin or collection"
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[#2f2f2d] bg-[#1a1a18] px-2 text-[11.5px] font-medium text-[#faf9f5] transition-colors outline-none hover:border-[#3a3a38] hover:bg-[#222220] focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:border-[#3a3a38] data-popup-open:bg-[#222220]"
      >
        <IconPlus className="size-3.5" />
        <span className="hidden @lg:inline">Add</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-64 p-1 select-none"
        finalFocus={() => !skipReturnFocus.current}
      >
        {rows.map(({ Icon, label, hint, onClick }) => (
          <button key={label} type="button" className={ADD_ROW} onClick={pick(onClick)}>
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="text-[12px] text-[#faf9f5]">{label}</span>
              <span className="text-[10.5px] text-muted-foreground">{hint}</span>
            </span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

type TabKey = ListTab | 'sources'

/** What the permission review screen is confirming. */
type Review =
  | { kind: 'install'; preview: PluginInstallPreview }
  | { kind: 'update'; plugin: InstalledPluginView; data: ReviewData }

/** Tab to reopen on (session only), so a round trip to the workspace lands where you left. */
let lastTab: TabKey = 'browse'

const OPEN_POPUP = '[data-slot="select-content"], [data-slot="popover-content"], [data-slot="dialog-content"]'

/** A text field holding something worth not losing to a stray Escape. */
function isDirtyField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value !== ''
}

/**
 * The Plugins browser. It is not a dock panel: it takes over the whole area
 * beside the rail (title bar and rail stay put) so browsing and setup get
 * full width instead of a live pane. The dock stays mounted underneath;
 * native app views are held detached by an overlay lock for as long as this
 * is mounted, and come back on their own when it unmounts.
 *
 * Renders the Browse / Installed / Updates / Sources bar, the card grids, drill-in
 * plugin pages and the permission review step. Unmounting (returning to the
 * workspace) discards any pending install preview.
 */
export function PluginsView() {
  const { focusedPluginId, closePlugins, settingsOpen, addAppOpen } = useShell()
  const { plugins, setPlugins } = useDashboard()
  const [tab, setTab] = React.useState<TabKey>(() => {
    if (!focusedPluginId) return lastTab
    return plugins.plugins.some((p) => p.id === focusedPluginId) ? 'installed' : 'browse'
  })
  const [detailId, setDetailId] = React.useState<string | null>(focusedPluginId)
  const [query, setQuery] = React.useState('')
  const [review, setReview] = React.useState<Review | null>(null)
  const [confirming, setConfirming] = React.useState(false)
  const [sourcesFocus, setSourcesFocus] = React.useState<SourcesFocus | null>(null)
  const reviewRef = React.useRef(review)
  reviewRef.current = review
  const rootRef = React.useRef<HTMLElement>(null)
  const bodyRef = React.useRef<HTMLDivElement>(null)
  const listScrollRef = React.useRef<Partial<Record<TabKey, number>>>({})
  const { refresh, refreshing } = useFeedRefresh()
  const busyRefreshing = refreshing || plugins.checkingUpdates

  // Native WebContentsViews always paint above the DOM: keep them detached while this covers the dock.
  useOverlayLock(true)

  // Take focus off whatever the dock (now inert) was holding.
  React.useEffect(() => rootRef.current?.focus({ preventScroll: true }), [])

  React.useEffect(() => {
    lastTab = tab
  }, [tab])

  const catalog = React.useMemo(() => buildCatalog(plugins.feeds, plugins.plugins), [plugins.feeds, plugins.plugins])
  const detailItem = detailId ? (catalog.find((i) => i.id === detailId) ?? null) : null
  const installedCount = plugins.plugins.length
  const updateCount = plugins.plugins.filter((p) => p.pendingUpdate).length

  /**
   * Show a plugin page, staying on Browse/Installed/Updates (Sources falls back
   * to Installed, and so does Updates once the plugin has nothing pending).
   */
  // Read through a ref so `showPlugin` stays stable (the focus effect below keys on it).
  const pluginListRef = React.useRef(plugins.plugins)
  pluginListRef.current = plugins.plugins
  const showPlugin = React.useCallback((id: string) => {
    setTab((t) => {
      if (t === 'sources') return 'installed'
      if (t === 'updates' && !pluginListRef.current.some((p) => p.id === id && p.pendingUpdate)) return 'installed'
      return t
    })
    setDetailId(id)
  }, [])

  // Opening on a specific plugin jumps straight to its page.
  React.useEffect(() => {
    if (focusedPluginId) showPlugin(focusedPluginId)
  }, [focusedPluginId, showPlugin])

  // A plugin page whose plugin disappeared entirely (standalone uninstall) falls back to the list.
  React.useEffect(() => {
    if (detailId && !detailItem) setDetailId(null)
  }, [detailId, detailItem])

  const discardPreview = (r: Review | null) => {
    if (r?.kind === 'install') void window.stagehand.plugins.cancelPreview(r.preview.previewId).catch(() => {})
  }

  const cancelReview = React.useCallback(() => {
    discardPreview(reviewRef.current)
    setReview(null)
  }, [])

  // Discard any pending preview when the view unmounts.
  React.useEffect(() => () => discardPreview(reviewRef.current), [])

  const openDetail = React.useCallback(
    (id: string) => {
      listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
      setDetailId(id)
    },
    [tab]
  )

  const backToList = React.useCallback(() => setDetailId(null), [])

  const switchTab = (next: TabKey) => {
    if (!detailId) listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
    setDetailId(null)
    setTab(next)
  }

  // Reset scroll when switching views; restore a list's position when coming back to it.
  const showDetail = !review && tab !== 'sources' && Boolean(detailItem)
  const viewKey = review ? `review:${review.kind}` : showDetail ? `detail:${detailId}` : `list:${tab}`
  React.useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = viewKey.startsWith('list:') ? (listScrollRef.current[tab] ?? 0) : 0
  }, [viewKey, tab])

  // Escape steps out one level: review -> page -> list -> workspace.
  React.useEffect(() => {
    if (settingsOpen || addAppOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector(OPEN_POPUP)) return
      e.preventDefault()
      const focused = document.activeElement
      if (isDirtyField(focused)) return focused.blur()
      if (reviewRef.current) {
        if (!confirming) cancelReview()
      } else if (showDetail) backToList()
      else closePlugins()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen, addAppOpen, showDetail, confirming, cancelReview, backToList, closePlugins])

  const onPreview = React.useCallback<PreviewFn>(async (fn) => {
    try {
      const r = await fn()
      if (r.ok && r.data) {
        discardPreview(reviewRef.current)
        setReview({ kind: 'install', preview: r.data })
      } else if (r.error !== 'cancelled') {
        toast.error('Could not inspect plugin', r.error)
      }
    } catch (err) {
      toast.error('Could not inspect plugin', errMsg(err))
    }
  }, [])

  const approveUpdate = React.useCallback(
    async (plugin: InstalledPluginView): Promise<boolean> => {
      const update = plugin.pendingUpdate
      if (!update) return false
      try {
        const r = await window.stagehand.plugins.approveUpdate(plugin.id)
        if (r.ok) {
          if (r.data) setPlugins(r.data)
          toast.success(`Updated ${plugin.manifest.name}`, `v${update.version}`)
          return true
        }
        toast.error(`Could not update ${plugin.manifest.name}`, r.error)
      } catch (err) {
        toast.error(`Could not update ${plugin.manifest.name}`, errMsg(err))
      }
      return false
    },
    [setPlugins]
  )

  // Updates that ask for new permissions go through the review screen first.
  const onUpdate = React.useCallback<UpdateFn>(
    async (plugin) => {
      const update = plugin.pendingUpdate
      if (!update) return
      if (update.newPermissions.length === 0) {
        await approveUpdate(plugin)
        return
      }
      discardPreview(reviewRef.current)
      setReview({
        kind: 'update',
        plugin,
        data: {
          manifest: update.manifest,
          source: plugin.source,
          alreadyInstalledVersion: plugin.manifest.version,
          newPermissions: update.newPermissions,
          sha256: update.sha256
        }
      })
    },
    [approveUpdate]
  )

  const confirmReview = async () => {
    if (!review) return
    setConfirming(true)
    try {
      if (review.kind === 'update') {
        if (!(await approveUpdate(review.plugin))) return
        setReview(null)
        showPlugin(review.plugin.id)
        return
      }
      const { manifest, alreadyInstalledVersion, previewId } = review.preview
      const r = await window.stagehand.plugins.confirmInstall(previewId)
      if (r.ok) {
        if (r.data) setPlugins(r.data)
        setReview(null)
        showPlugin(manifest.id)
        toast.success(
          alreadyInstalledVersion ? `Updated ${manifest.name}` : `Installed ${manifest.name}`,
          `v${manifest.version}`
        )
      } else toast.error('Install failed', r.error)
    } catch (err) {
      toast.error('Install failed', errMsg(err))
    } finally {
      setConfirming(false)
    }
  }

  const jumpToSources = (target: SourcesTarget) => {
    if (!detailId) listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
    setDetailId(null)
    setTab('sources')
    setSourcesFocus({ target, nonce: Date.now() })
  }

  const reviewData: ReviewData | null = review ? (review.kind === 'install' ? review.preview : review.data) : null
  const clearQuery = () => setQuery('')
  const listLabel = tab === 'installed' ? 'Installed' : tab === 'updates' ? 'Updates' : 'Browse'
  const updatesLabel = `${updateCount} update${updateCount === 1 ? '' : 's'} available`
  // Escape only leaves for the workspace from the top level; deeper in, it steps back first.
  const nested = Boolean(reviewData || showDetail)
  const back = reviewData ? cancelReview : showDetail ? backToList : closePlugins
  const parent = reviewData && detailItem ? detailItem.name : nested ? (tab === 'sources' ? 'Sources' : listLabel) : 'Workspace'

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      aria-label="Plugins"
      className="absolute inset-0 z-30 flex flex-col bg-[#0a0a0a] outline-none select-none animate-in fade-in-0 duration-150"
    >
      <header className="@container flex h-11 shrink-0 items-stretch border-b border-[#282826] bg-[#0d0d0c] pr-3">
        <button
          type="button"
          onClick={back}
          disabled={confirming}
          title={`Back to ${parent} (Esc)`}
          className="group/exit flex shrink-0 items-center gap-2 border-r border-[#282826] px-3 text-[12px] font-medium text-muted-foreground transition-colors outline-none hover:bg-[#161615] hover:text-foreground focus-visible:bg-[#161615] focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-45"
        >
          <IconArrowLeft className="size-3.5 transition-transform duration-150 group-hover/exit:-translate-x-0.5" />
          {nested ? 'Back' : 'Workspace'}
          <kbd className="rounded-[4px] border border-[#2f2f2d] px-1 font-mono text-[10px] leading-[15px] font-normal text-muted-foreground/75">
            Esc
          </kbd>
        </button>
        <h1 className="flex shrink-0 items-center pr-5 pl-4 font-display text-[13px] font-medium tracking-wide text-[#faf9f5]">
          Plugins
        </h1>

        {nested ? (
          <nav aria-label="Plugin path" className="flex min-w-0 items-center gap-2 text-[12.5px]">
            <IconChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground/50" />
            <button
              type="button"
              disabled={confirming}
              className="shrink-0 text-muted-foreground hover:text-foreground hover:underline"
              onClick={() => {
                if (reviewData) cancelReview()
                backToList()
              }}
            >
              {tab === 'sources' ? 'Sources' : listLabel}
            </button>
            {detailItem && (
              <>
                <IconChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground/50" />
                {reviewData ? (
                  <button disabled={confirming} className="truncate text-muted-foreground hover:underline" onClick={cancelReview}>{detailItem.name}</button>
                ) : (
                  <span aria-current="page" className="truncate font-medium">{detailItem.name}</span>
                )}
              </>
            )}
            {reviewData && (
              <>
                <IconChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground/50" />
                <span aria-current="page" className="truncate font-medium text-foreground/90">
                  {reviewData.alreadyInstalledVersion ? 'Review Update' : 'Review Permissions'}
                </span>
              </>
            )}
          </nav>
        ) : (
          <>
            <div role="tablist" aria-label="Plugins" className="flex shrink-0 items-stretch gap-5">
              <FlatTab active={tab === 'browse'} onClick={() => switchTab('browse')}>
                Browse
              </FlatTab>
              <FlatTab active={tab === 'installed'} onClick={() => switchTab('installed')}>
                Installed
                <span className="font-normal text-muted-foreground tabular-nums">{installedCount}</span>
              </FlatTab>
              <FlatTab active={tab === 'updates'} onClick={() => switchTab('updates')}>
                Updates
                {updateCount > 0 && (
                  <span
                    aria-label={updatesLabel}
                    title={updatesLabel}
                    className="flex h-4 min-w-4 items-center justify-center rounded-[4px] bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground tabular-nums"
                  >
                    {updateCount}
                  </span>
                )}
              </FlatTab>
              <FlatTab active={tab === 'sources'} onClick={() => switchTab('sources')}>
                Sources
              </FlatTab>
            </div>
            <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5 pl-4">
              {tab !== 'sources' && !showDetail && (
                <div className="relative w-full max-w-[280px] min-w-[96px]">
                  <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
                  <Input
                    aria-label={
                      tab === 'installed'
                        ? 'Search installed plugins'
                        : tab === 'updates'
                          ? 'Search plugin updates'
                          : 'Search plugins'
                    }
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && query) {
                        e.preventDefault()
                        setQuery('')
                      }
                    }}
                    placeholder={
                      tab === 'installed' ? 'Search installed…' : tab === 'updates' ? 'Search updates…' : 'Search plugins…'
                    }
                    className="h-7 pr-7 pl-7 text-[12px]"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={clearQuery}
                      className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <IconX className="size-3" />
                    </button>
                  )}
                </div>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh collections and check for updates"
                title="Refresh collections & check for updates"
                disabled={busyRefreshing}
                onClick={() => void refresh()}
                className="shrink-0"
              >
                <IconRefresh className={cn(busyRefreshing && 'animate-spin')} />
              </Button>
              <AddMenu
                onGithub={() => jumpToSources('github')}
                onLocal={() => void onPreview(() => window.stagehand.plugins.previewFromLocalFolder())}
                onCollection={() => jumpToSources('collection')}
              />
            </div>
          </>
        )}
      </header>

      <div ref={bodyRef} className="@container min-h-0 flex-1 overflow-y-auto">
        {reviewData ? (
          <InstallReviewScreen
            preview={reviewData}
            confirming={confirming}
            onCancel={cancelReview}
            onConfirm={() => void confirmReview()}
          />
        ) : (
          <div className="mx-auto w-full max-w-[1400px] px-6 py-5">
            {tab === 'sources' ? (
              <SourcesTab onPreview={onPreview} focus={sourcesFocus} />
            ) : showDetail && detailItem ? (
              <div className="mx-auto max-w-[1172px]">
                <PluginDetail
                  key={detailItem.id}
                  item={detailItem}
                  feeds={plugins.feeds}
                  onPreview={onPreview}
                  onUpdate={onUpdate}
                />
              </div>
            ) : tab === 'updates' ? (
              <UpdatesView
                items={catalog}
                query={query}
                clearQuery={clearQuery}
                onOpen={openDetail}
                onPreview={onPreview}
                onUpdate={onUpdate}
                onRefresh={() => void refresh()}
                refreshing={busyRefreshing}
              />
            ) : tab === 'installed' ? (
              <InstalledView
                items={catalog}
                query={query}
                clearQuery={clearQuery}
                onOpen={openDetail}
                onPreview={onPreview}
                onUpdate={onUpdate}
                goBrowse={() => switchTab('browse')}
              />
            ) : (
              <BrowseView
                items={catalog}
                query={query}
                clearQuery={clearQuery}
                onOpen={openDetail}
                onPreview={onPreview}
                onUpdate={onUpdate}
                goSources={() => switchTab('sources')}
              />
            )}
          </div>
        )}
      </div>
    </section>
  )
}
