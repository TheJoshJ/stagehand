import * as React from 'react'
import { IconExternalLink, IconPhotoOff, IconShieldLock } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { displayHost, isHttpUrl, isTrustedPreviewUrl, type LinkPreviewMode } from '@/lib/chat-parser'
import { Spinner } from '@/components/ui/spinner'
import { openChatLink, type ChatLinkHoverHandlers } from '@/components/chat/chat-message-content'
import type { LinkPreviewData } from '@shared/types'

const SHOW_DELAY_MS = 260
const SWITCH_DELAY_MS = 120
const HIDE_GRACE_MS = 180
const CACHE_LIMIT = 150
const EDGE_PAD = 8
const ANCHOR_GAP = 6

/* ------------------------------------------------------------------ */
/* Module-level preview cache                                          */
/* ------------------------------------------------------------------ */

const previewCache = new Map<string, LinkPreviewData>()
const inflight = new Map<string, Promise<LinkPreviewData>>()

function cachePreview(url: string, data: LinkPreviewData): void {
  previewCache.delete(url)
  previewCache.set(url, data)
  while (previewCache.size > CACHE_LIMIT) {
    const oldest = previewCache.keys().next().value
    if (oldest === undefined) break
    previewCache.delete(oldest)
  }
}

function loadPreview(url: string): Promise<LinkPreviewData> {
  const pending = inflight.get(url)
  if (pending) return pending
  const p = window.stagehand.links
    .fetchPreview(url)
    .catch((err): LinkPreviewData => ({
      ok: false,
      url,
      error: err instanceof Error ? err.message : String(err)
    }))
    .then((data) => {
      cachePreview(url, data)
      return data
    })
    .finally(() => inflight.delete(url))
  inflight.set(url, p)
  return p
}

/* ------------------------------------------------------------------ */
/* Hover controller                                                    */
/* ------------------------------------------------------------------ */

interface PreviewState {
  url: string
  data: LinkPreviewData | null
}

export interface LinkHoverPreview {
  /** Stable handlers to hand to `ChatMessageContent`. */
  hover: ChatLinkHoverHandlers
  /** Render inside the positioned container. */
  layer: React.ReactNode
  /** Close immediately (e.g. on user scroll). */
  close: () => void
}

/**
 * Hover previews for chat links, rendered strictly inside `containerRef`
 * (a `position: relative` element). Never portals out of the pane: docked
 * native plugin views paint above DOM, so a floating card elsewhere would be
 * hidden behind them.
 */
export function useLinkHoverPreview(
  containerRef: React.RefObject<HTMLElement | null>,
  options: { mode: LinkPreviewMode; trustedHosts: readonly string[]; safeLinkViewer: boolean }
): LinkHoverPreview {
  const [state, setState] = React.useState<PreviewState | null>(null)
  const optsRef = React.useRef(options)
  optsRef.current = options
  const anchorRef = React.useRef<HTMLElement | null>(null)
  const cardRef = React.useRef<HTMLDivElement>(null)
  const showTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const hideTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const openRef = React.useRef(false)
  openRef.current = state !== null
  const openUrlRef = React.useRef<string | null>(null)
  openUrlRef.current = state?.url ?? null

  const clearTimers = React.useCallback(() => {
    if (showTimer.current) clearTimeout(showTimer.current)
    if (hideTimer.current) clearTimeout(hideTimer.current)
    showTimer.current = null
    hideTimer.current = null
  }, [])

  const close = React.useCallback(() => {
    clearTimers()
    anchorRef.current = null
    setState(null)
  }, [clearTimers])

  const scheduleHide = React.useCallback(() => {
    if (showTimer.current) clearTimeout(showTimer.current)
    showTimer.current = null
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => {
      hideTimer.current = null
      anchorRef.current = null
      setState(null)
    }, HIDE_GRACE_MS)
  }, [])

  const cancelHide = React.useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current)
    hideTimer.current = null
  }, [])

  const onLinkEnter = React.useCallback(
    (href: string, anchor: HTMLElement) => {
      const { mode, trustedHosts } = optsRef.current
      if (mode === 'off' || !isHttpUrl(href)) return
      if (mode === 'trusted' && !isTrustedPreviewUrl(href, trustedHosts)) return
      cancelHide()
      if (showTimer.current) clearTimeout(showTimer.current)
      showTimer.current = null
      if (openUrlRef.current === href && anchorRef.current === anchor) return
      showTimer.current = setTimeout(
        () => {
          showTimer.current = null
          if (!anchor.isConnected) return
          anchorRef.current = anchor
          const cached = previewCache.get(href)
          setState({ url: href, data: cached ?? null })
          if (!cached) {
            void loadPreview(href).then((data) =>
              setState((prev) => (prev && prev.url === href ? { url: href, data } : prev))
            )
          }
        },
        openRef.current ? SWITCH_DELAY_MS : SHOW_DELAY_MS
      )
    },
    [cancelHide]
  )

  const hover = React.useMemo<ChatLinkHoverHandlers>(
    () => ({ onLinkEnter, onLinkLeave: scheduleHide }),
    [onLinkEnter, scheduleHide]
  )

  // Position inside the container: below the link if it fits, else above,
  // always clamped to the pane bounds.
  const reposition = React.useCallback(() => {
    const card = cardRef.current
    const anchor = anchorRef.current
    const box = containerRef.current
    if (!card || !box) return
    if (!anchor || !anchor.isConnected) {
      close()
      return
    }
    const b = box.getBoundingClientRect()
    const a = anchor.getBoundingClientRect()
    if (a.bottom < b.top || a.top > b.bottom || a.height === 0) {
      close()
      return
    }
    const first = anchor.getClientRects()[0] ?? a
    const cw = card.offsetWidth
    const ch = card.offsetHeight
    const maxLeft = Math.max(EDGE_PAD, b.width - cw - EDGE_PAD)
    const left = Math.min(maxLeft, Math.max(EDGE_PAD, first.left - b.left))
    const belowTop = a.bottom - b.top + ANCHOR_GAP
    const aboveTop = a.top - b.top - ANCHOR_GAP - ch
    const spaceBelow = b.height - EDGE_PAD - belowTop
    const spaceAbove = a.top - b.top - ANCHOR_GAP - EDGE_PAD
    let top: number
    if (ch <= spaceBelow) top = belowTop
    else if (ch <= spaceAbove) top = aboveTop
    else top = spaceBelow >= spaceAbove ? belowTop : aboveTop
    const maxTop = Math.max(EDGE_PAD, b.height - ch - EDGE_PAD)
    top = Math.min(maxTop, Math.max(EDGE_PAD, top))
    card.style.left = `${Math.round(left)}px`
    card.style.top = `${Math.round(top)}px`
    card.style.visibility = 'visible'
  }, [containerRef, close])

  // Re-measure when content changes size (loading → loaded, image decode).
  React.useLayoutEffect(() => {
    if (!state) return
    reposition()
    const card = cardRef.current
    if (!card) return
    const ro = new ResizeObserver(() => reposition())
    ro.observe(card)
    const box = containerRef.current
    if (box) ro.observe(box)
    return () => ro.disconnect()
  }, [state, reposition, containerRef])

  // Follow the link as chat scrolls (auto-scroll), close on user scroll / Escape.
  React.useEffect(() => {
    if (!state) return
    const box = containerRef.current
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      close()
    }
    const onWheel = (e: WheelEvent) => {
      if (cardRef.current?.contains(e.target as Node)) return
      close()
    }
    const onScroll = () => reposition()
    window.addEventListener('keydown', onKey, true)
    box?.addEventListener('wheel', onWheel, { passive: true })
    box?.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      box?.removeEventListener('wheel', onWheel)
      box?.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [state, containerRef, close, reposition])

  React.useEffect(() => clearTimers, [clearTimers])

  // Drop an open preview when the mode/trust list no longer allows it.
  React.useEffect(() => {
    if (!state) return
    if (options.mode === 'off') close()
    else if (options.mode === 'trusted' && !isTrustedPreviewUrl(state.url, options.trustedHosts)) close()
  }, [options.mode, options.trustedHosts, state, close])

  const layer = state ? (
    <LinkPreviewCard
      ref={cardRef}
      key={state.url}
      url={state.url}
      data={state.data}
      safeLinkViewer={options.safeLinkViewer}
      onMouseEnter={cancelHide}
      onMouseLeave={scheduleHide}
      onAction={close}
    />
  ) : null

  return { hover, layer, close }
}

/* ------------------------------------------------------------------ */
/* Card                                                                */
/* ------------------------------------------------------------------ */

const ACTION_BTN =
  'flex h-6 shrink-0 items-center gap-1 rounded-[4px] border border-[#2e2e2c] bg-[#1c1c1a] px-1.5 text-[11px] font-medium text-muted-foreground transition-colors outline-none hover:border-[#3a3a38] hover:bg-[#262624] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring'

function PreviewActions({
  url,
  safeLinkViewer,
  onAction
}: {
  url: string
  safeLinkViewer: boolean
  onAction: () => void
}) {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button
        type="button"
        title={`Open in the Safe Link Viewer${safeLinkViewer ? ' (default)' : ''}`}
        onClick={() => {
          onAction()
          void openChatLink(url, true)
        }}
        className={ACTION_BTN}
      >
        <IconShieldLock className="size-3" />
        Safe Viewer
      </button>
      <button
        type="button"
        title={`Open in your default browser${safeLinkViewer ? '' : ' (default)'}`}
        onClick={() => {
          onAction()
          void openChatLink(url, false)
        }}
        className={ACTION_BTN}
      >
        <IconExternalLink className="size-3" />
        Open
      </button>
    </div>
  )
}

function DomainLine({ data, url }: { data: LinkPreviewData | null; url: string }) {
  const original = displayHost(url)
  const resolved = data?.domain || original
  if (data?.redirected && resolved !== original) {
    return (
      <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={data.finalUrl ?? resolved}>
        {original} <span className="font-medium text-[#fbbf24]">→ {resolved}</span>
      </span>
    )
  }
  return (
    <span className="min-w-0 truncate text-[11px] text-muted-foreground" title={data?.finalUrl ?? url}>
      {data?.siteName && data.siteName.toLowerCase() !== resolved.toLowerCase() ? (
        <>
          <span className="text-foreground/75">{data.siteName}</span> · {resolved}
        </>
      ) : (
        resolved
      )}
    </span>
  )
}

function PreviewImage({ src, className, alt }: { src: string; className: string; alt: string }) {
  const [failed, setFailed] = React.useState(false)
  if (failed) {
    return (
      <div className="flex h-16 w-full items-center justify-center gap-1.5 bg-[#090909] text-[11px] text-muted-foreground/60">
        <IconPhotoOff className="size-3.5" />
        Image unavailable
      </div>
    )
  }
  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  )
}

const LinkPreviewCard = React.forwardRef<
  HTMLDivElement,
  {
    url: string
    data: LinkPreviewData | null
    safeLinkViewer: boolean
    onMouseEnter: () => void
    onMouseLeave: () => void
    onAction: () => void
  }
>(function LinkPreviewCard({ url, data, safeLinkViewer, onMouseEnter, onMouseLeave, onAction }, ref) {
  const actions = <PreviewActions url={url} safeLinkViewer={safeLinkViewer} onAction={onAction} />

  let body: React.ReactNode
  if (!data) {
    body = (
      <div className="flex h-9 items-center gap-2 px-2.5">
        <Spinner className="size-3" />
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">{displayHost(url)}</span>
      </div>
    )
  } else if (!data.ok) {
    body = (
      <div className="flex items-center gap-2 py-1.5 pr-1.5 pl-2.5">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="text-[11.5px] text-foreground/80">Preview unavailable</div>
          <DomainLine data={data} url={url} />
        </div>
        {actions}
      </div>
    )
  } else if (data.kind === 'image' && data.imageUrl) {
    body = (
      <>
        <PreviewImage
          src={data.imageUrl}
          alt={data.title ?? ''}
          className="block max-h-52 w-full bg-[#090909] object-contain"
        />
        <div className="flex items-center gap-2 border-t border-[#2e2e2c] py-1.5 pr-1.5 pl-2.5">
          <div className="flex min-w-0 flex-1">
            <DomainLine data={data} url={url} />
          </div>
          {actions}
        </div>
      </>
    )
  } else {
    body = (
      <>
        {data.imageUrl && (
          <PreviewImage
            src={data.imageUrl}
            alt=""
            className="block max-h-36 w-full border-b border-[#2e2e2c] bg-[#090909] object-cover"
          />
        )}
        {(data.title || data.description) && (
          <div className="space-y-0.5 px-2.5 pt-2">
            {data.title && (
              <div className="line-clamp-2 text-[12px] leading-snug font-semibold text-foreground">{data.title}</div>
            )}
            {data.description && (
              <div className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">{data.description}</div>
            )}
          </div>
        )}
        <div className="flex items-center gap-2 py-1.5 pr-1.5 pl-2.5">
          <div className="flex min-w-0 flex-1">
            <DomainLine data={data} url={url} />
          </div>
          {actions}
        </div>
      </>
    )
  }

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Link preview: ${displayHost(url)}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ visibility: 'hidden', top: 0, left: 0 }}
      className={cn(
        'absolute z-30 flex max-h-[calc(100%-16px)] w-[min(300px,calc(100%-16px))] flex-col overflow-hidden rounded-md border border-[#2e2e2c] bg-[#141413] text-left font-sans shadow-[0_10px_28px_rgba(0,0,0,0.6),0_0_0_1px_rgba(0,0,0,0.4)] select-none',
        'animate-in fade-in-0 duration-100'
      )}
    >
      {body}
    </div>
  )
})
