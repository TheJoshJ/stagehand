import * as React from 'react'
import {
  IconArrowLeft,
  IconBrandGithub,
  IconChevronRight,
  IconDownload,
  IconFolderOpen,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconWorld,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { acquireNativeSurface } from '@/lib/native-views'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { navigateChoices } from '@/components/ui/tab-navigation'
import { Input } from '@/components/ui/input'
import { ScrollThumb } from '@/components/ui/scroll-pane'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { InstalledPluginView, PluginInstallPreview } from '@shared/plugin-types'
import type { PluginPageSection } from '@shared/types'

import { applyPluginUpdate } from './plugin-actions'
import { buildCatalog, errMsg, type IconComponent, type PreviewFn, type UpdateFn } from './plugin-helpers'
import { FlatTab } from './plugin-primitives'
import { InstallReviewScreen, type ReviewData } from './plugin-install-review'
import type { ListTab } from './plugin-card'
import { BrowseView, InstalledView } from './plugin-lists'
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
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-strong bg-raised px-2 text-xs font-medium text-foreground transition-colors outline-none hover:border-[#3a3a38] hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:border-[#3a3a38] data-popup-open:bg-hover"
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
              <span className="text-xs text-foreground">{label}</span>
              <span className="text-xs text-muted-foreground">{hint}</span>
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
 * its native app views are hidden for as long as this is mounted, and come
 * back on their own when it unmounts.
 *
 * Renders the Browse / Installed / Sources bar, the plugin lists, drill-in
 * plugin pages and the permission review step. Unmounting (returning to the
 * workspace) discards any pending install preview.
 */
export function PluginsView() {
  const { focusedPluginId, focusedPluginSection, closePlugins, settingsOpen, addAppOpen } = useShell()
  const { plugins, setPlugins } = useDashboard()
  const [tab, setTab] = React.useState<TabKey>(() => {
    if (!focusedPluginId) return lastTab
    return plugins.plugins.some((p) => p.id === focusedPluginId) ? 'installed' : 'browse'
  })
  const [detailId, setDetailId] = React.useState<string | null>(focusedPluginId)
  const [detailSection, setDetailSection] = React.useState<PluginPageSection | null>(focusedPluginSection)
  const [query, setQuery] = React.useState('')
  const [review, setReview] = React.useState<Review | null>(null)
  const [confirming, setConfirming] = React.useState(false)
  const [sourcesFocus, setSourcesFocus] = React.useState<SourcesFocus | null>(null)
  const listFocus = React.useRef<{ id: string; control: string } | null>(null)
  const reviewTrigger = React.useRef<HTMLElement | null>(null)
  const reviewRef = React.useRef(review)
  reviewRef.current = review
  const rootRef = React.useRef<HTMLElement>(null)
  const bodyRef = React.useRef<HTMLDivElement>(null)
  const listScrollRef = React.useRef<Partial<Record<TabKey, number>>>({})
  const { refresh, refreshing } = useFeedRefresh()
  const busyRefreshing = refreshing || plugins.checkingUpdates

  // Native views always paint above the DOM: hide the dock's while this covers it. A plugin's own
  // settings page, hosted inside this surface, still shows.
  React.useLayoutEffect(() => acquireNativeSurface(), [])

  const returnToWorkspace = React.useCallback(() => {
    closePlugins()
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('button[aria-label="Plugins"]')?.focus({ preventScroll: true })
    })
  }, [closePlugins])

  React.useEffect(() => {
    lastTab = tab
  }, [tab])

  const catalog = React.useMemo(() => buildCatalog(plugins.feeds, plugins.plugins), [plugins.feeds, plugins.plugins])
  const detailItem = detailId ? (catalog.find((i) => i.id === detailId) ?? null) : null
  const installedCount = catalog.filter(item => item.installed).length
  const updateCount = catalog.filter(item => item.installed?.pendingUpdate).length

  /** Show a plugin page, staying on Browse/Installed (Sources falls back to Installed). */
  const showPlugin = React.useCallback((id: string, section: PluginPageSection | null = null) => {
    setTab((t) => (t === 'sources' ? 'installed' : t))
    setDetailSection(section)
    setDetailId(id)
  }, [])

  // Opening on a specific plugin jumps straight to its page.
  React.useEffect(() => {
    if (focusedPluginId) showPlugin(focusedPluginId, focusedPluginSection)
  }, [focusedPluginId, focusedPluginSection, showPlugin])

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
    const trigger = reviewTrigger.current
    requestAnimationFrame(() => {
      const target = trigger?.isConnected ? trigger : rootRef.current
      target?.focus({ preventScroll: true })
    })
  }, [])

  // Discard any pending preview when the view unmounts.
  React.useEffect(() => () => discardPreview(reviewRef.current), [])

  const openDetail = React.useCallback(
    (id: string, section?: PluginPageSection) => {
      listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
      const control = document.activeElement?.closest<HTMLElement>('[data-list-control]')?.dataset.listControl
      listFocus.current = { id, control: control ?? 'details' }
      setDetailSection(section ?? null)
      setDetailId(id)
    },
    [tab]
  )

  const backToList = React.useCallback(() => setDetailId(null), [])

  const switchTab = (next: TabKey) => {
    setSourcesFocus(null)
    if (!detailId) listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
    setDetailId(null)
    setTab(next)
  }

  // Reset scroll when switching views; restore a list's position when coming back to it.
  const showDetail = tab !== 'sources' && Boolean(detailItem)
  const viewKey = showDetail ? `detail:${detailId}` : `list:${tab}`
  React.useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = viewKey.startsWith('list:') ? (listScrollRef.current[tab] ?? 0) : 0
    // The list unmounts while viewing details. Restore the same row and control after Back.
    const saved = listFocus.current
    const selected = rootRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    let target = selected ?? rootRef.current
    if (saved && viewKey.startsWith('list:')) {
      const row = el.querySelector<HTMLElement>(`[data-plugin-id="${CSS.escape(saved.id)}"]`)
      target = row?.querySelector<HTMLElement>(`[data-list-control="${CSS.escape(saved.control)}"]`) ?? target
      listFocus.current = null
    }
    target?.focus({ preventScroll: true })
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
      else returnToWorkspace()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settingsOpen, addAppOpen, showDetail, confirming, cancelReview, backToList, returnToWorkspace])

  const onPreview = React.useCallback<PreviewFn>(async (fn) => {
    reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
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
    (plugin: InstalledPluginView) => applyPluginUpdate(plugin, setPlugins),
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
      reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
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
        showPlugin(review.plugin.id, 'about')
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
  const clearQuery = () => {
    setQuery('')
    rootRef.current?.querySelector<HTMLInputElement>('header input')?.focus()
  }
  const listLabel = tab === 'installed' ? 'Installed' : 'Browse'
  const updatesLabel = `${updateCount} update${updateCount === 1 ? '' : 's'} available`
  // Escape only leaves for the workspace from the top level; deeper in, it steps back first.
  const back = showDetail ? backToList : returnToWorkspace
  const parent = showDetail ? listLabel : 'Workspace'

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      aria-label="Plugins"
      className="absolute inset-0 z-30 flex flex-col bg-background outline-none select-none animate-in fade-in-0 duration-150"
    >
      <header className="@container flex h-11 shrink-0 items-stretch border-b border-border bg-panel pr-3">
        <button
          type="button"
          onClick={back}
          disabled={confirming}
          title={`Back to ${parent} (Esc)`}
          className="group/exit flex shrink-0 items-center gap-2 border-r border-border px-3 text-xs font-medium text-muted-foreground transition-colors outline-none hover:bg-raised hover:text-foreground focus-visible:bg-raised focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-45"
        >
          <IconArrowLeft className="size-3.5 transition-transform duration-150 group-hover/exit:-translate-x-0.5" />
          {showDetail ? 'Back' : 'Workspace'}
          <kbd className="rounded-[4px] border border-strong px-1 font-mono text-xs leading-[15px] font-normal text-muted-foreground">
            Esc
          </kbd>
        </button>
        <h1 className={cn('flex shrink-0 items-center pl-4 text-base font-semibold text-foreground', showDetail ? 'pr-2' : 'pr-5')}>
          Plugins
        </h1>

        {showDetail ? (
          <nav aria-label="Plugin path" className="flex min-w-0 items-center gap-2 text-sm">
            <IconChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            <button
              type="button"
              disabled={confirming}
              className="min-h-6 shrink-0 text-muted-foreground hover:text-foreground hover:underline"
              onClick={backToList}
            >
              {listLabel}
            </button>
            {detailItem && (
              <>
                <IconChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                <span aria-current="page" className="truncate font-medium">{detailItem.name}</span>
              </>
            )}
          </nav>
        ) : (
          <>
            <div role="tablist" onKeyDown={navigateChoices} aria-label="Plugins" className="flex shrink-0 items-stretch gap-5">
              <FlatTab active={tab === 'browse'} onClick={() => switchTab('browse')}>
                Browse
              </FlatTab>
              <FlatTab active={tab === 'installed'} onClick={() => switchTab('installed')}>
                Installed
                <span className="font-normal text-muted-foreground tabular-nums">{installedCount}</span>
                {updateCount > 0 && (
                  <span
                    aria-label={updatesLabel}
                    title={updatesLabel}
                    className="flex h-5 items-center gap-1 rounded-[4px] bg-hover px-1.5 text-xs leading-none font-medium text-foreground tabular-nums"
                  >
                    <IconDownload aria-hidden className="size-3.5" />
                    {updateCount} update{updateCount === 1 ? '' : 's'}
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
                  <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    aria-label={tab === 'installed' ? 'Search installed plugins' : 'Search plugins'}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && query) {
                        e.preventDefault()
                        setQuery('')
                      }
                    }}
                    placeholder={tab === 'installed' ? 'Search installed…' : 'Search plugins…'}
                    className="h-7 pr-7 pl-7 text-xs"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={clearQuery}
                      className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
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

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={bodyRef} className="no-scrollbar @container min-h-0 flex-1 overflow-y-auto">
          {reviewData && (
            <InstallReviewScreen
              preview={reviewData}
              confirming={confirming}
              onCancel={cancelReview}
              onConfirm={() => void confirmReview()}
            />
          )}
          <div className={cn('w-full px-5 py-3', showDetail && 'h-full')}>
            {tab === 'sources' ? (
              <SourcesTab onPreview={onPreview} focus={sourcesFocus} />
            ) : showDetail && detailItem ? (
              <div className="mx-auto h-full max-w-[1320px]">
                <PluginDetail
                  key={`${detailItem.id}:${detailSection}`}
                  item={detailItem}
                  initialSection={detailSection}
                  feeds={plugins.feeds}
                  onPreview={onPreview}
                  onUpdate={onUpdate}
                />
              </div>
            ) : tab === 'installed' ? (
              <InstalledView
                items={catalog}
                query={query}
                clearQuery={clearQuery}
                onOpen={openDetail}
                onPreview={onPreview}
                onUpdate={onUpdate}
                onRefresh={() => void refresh()}
                refreshing={busyRefreshing}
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
                onRefresh={() => void refresh()}
                refreshing={busyRefreshing}
              />
            )}
          </div>
        </div>
        <ScrollThumb box={bodyRef} />
      </div>
    </section>
  )
}
