import * as React from 'react'
import { IconMovie, IconPlayerPlayFilled } from '@tabler/icons-react'

import { openChatLink } from '@/components/chat/chat-message-content'
import { extractTwitchClipLinks, sanitizeTwitchClipThumbnailUrl } from '@shared/twitchClip'
import type { TwitchClipPreview } from '@shared/types'

/* ------------------------------------------------------------------ */
/* Module-level cache                                                  */
/* ------------------------------------------------------------------ */

const MAX_CACHED_CLIPS = 200
/** Resolved clips by slug (`null` = invalid/deleted). Insertion order doubles as LRU order. */
const clipCache = new Map<string, TwitchClipPreview | null>()
const inflight = new Map<string, Promise<TwitchClipPreview | null>>()

function remember(slug: string, clip: TwitchClipPreview | null): void {
  clipCache.delete(slug)
  clipCache.set(slug, clip)
  while (clipCache.size > MAX_CACHED_CLIPS) {
    const oldest = clipCache.keys().next().value
    if (oldest === undefined) break
    clipCache.delete(oldest)
  }
}

function loadClip(slug: string): Promise<TwitchClipPreview | null> {
  const pending = inflight.get(slug)
  if (pending) return pending
  const p = window.stagehand.twitch
    .getClip(slug)
    .catch(() => null)
    .then((clip) => {
      remember(slug, clip ?? null)
      inflight.delete(slug)
      return clip ?? null
    })
  inflight.set(slug, p)
  return p
}

type ClipState = { status: 'pending' } | { status: 'ready'; clip: TwitchClipPreview | null }

function readCache(slug: string): ClipState {
  return clipCache.has(slug) ? { status: 'ready', clip: clipCache.get(slug) ?? null } : { status: 'pending' }
}

/** Resolves a clip, rendering cached results synchronously on the first frame. */
function useTwitchClip(slug: string): ClipState {
  const [state, setState] = React.useState<{ slug: string; value: ClipState }>(() => ({
    slug,
    value: readCache(slug)
  }))
  const current = state.slug === slug ? state.value : readCache(slug)

  React.useEffect(() => {
    if (clipCache.has(slug)) {
      setState((prev) => (prev.slug === slug && prev.value.status === 'ready' ? prev : { slug, value: readCache(slug) }))
      return
    }
    let alive = true
    void loadClip(slug).then((clip) => {
      if (alive) setState({ slug, value: { status: 'ready', clip } })
    })
    return () => {
      alive = false
    }
  }, [slug])

  return current
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${s.toString().padStart(2, '0')}`
}

const viewFormatter = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })

function formatViews(count: number): string {
  return `${viewFormatter.format(count)} ${count === 1 ? 'view' : 'views'}`
}

function tooltipDesc(clip: TwitchClipPreview): string | undefined {
  const parts = [
    clip.broadcasterName,
    `Clipped by ${clip.creatorName}`,
    clip.durationSeconds != null ? formatDuration(clip.durationSeconds) : undefined,
    clip.viewCount != null ? formatViews(clip.viewCount) : undefined
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : undefined
}

/* ------------------------------------------------------------------ */
/* Card                                                                */
/* ------------------------------------------------------------------ */

const CARD_SHELL = 'mt-1 flex h-[54px] w-full max-w-[340px] items-center gap-2.5 rounded-[5px] border p-1 pr-2.5'

const stop = (e: React.SyntheticEvent) => e.stopPropagation()

function ClipThumbnail({ clip }: { clip: TwitchClipPreview }) {
  const src = sanitizeTwitchClipThumbnailUrl(clip.thumbnailUrl)
  const [failed, setFailed] = React.useState(false)
  const showImage = !!src && !failed

  return (
    <span className="relative h-[44px] w-[78px] shrink-0 overflow-hidden rounded-[3px] bg-[#0e0e0d]">
      {showImage ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="size-full object-cover select-none"
        />
      ) : (
        <span className="flex size-full items-center justify-center text-[#5c5b56]">
          <IconMovie className="size-[18px]" stroke={1.75} />
        </span>
      )}
      <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity duration-100 group-hover/clip:opacity-100 group-focus-visible/clip:opacity-100">
        <IconPlayerPlayFilled className="size-[15px] text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]" />
      </span>
      {clip.durationSeconds != null && clip.durationSeconds > 0 && (
        <span className="absolute right-[2px] bottom-[2px] rounded-[2px] bg-black/75 px-1 text-[9.5px] leading-[14px] text-[#faf9f5] tabular-nums">
          {formatDuration(clip.durationSeconds)}
        </span>
      )}
    </span>
  )
}

function TwitchClipCard({ slug, url, safeLinkViewer }: { slug: string; url: string; safeLinkViewer: boolean }) {
  const state = useTwitchClip(slug)

  if (state.status === 'pending') {
    return <div aria-hidden className={`${CARD_SHELL} border-[#1f1f1d] bg-[#121211]`} />
  }

  const clip = state.clip
  if (!clip) return null

  const href = clip.url || url

  return (
    <button
      type="button"
      onPointerDown={stop}
      onMouseDown={stop}
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        const useSafe = e.ctrlKey || e.metaKey ? !safeLinkViewer : safeLinkViewer
        void openChatLink(href, useSafe)
      }}
      onAuxClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      data-tooltip-title={clip.title || 'Twitch clip'}
      data-tooltip-desc={tooltipDesc(clip)}
      aria-label={`Open clip: ${clip.title}`}
      className={`group/clip ${CARD_SHELL} cursor-pointer border-[#262624] bg-[#141413] text-left transition-colors duration-100 outline-none select-none hover:border-[#383834] hover:bg-[#1a1a18] focus-visible:ring-1 focus-visible:ring-ring`}
    >
      <ClipThumbnail clip={clip} />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-px">
        <span className="truncate text-[12.5px] leading-[1.3] font-semibold text-[#faf9f5]">
          {clip.title || 'Untitled clip'}
        </span>
        <span className="truncate text-[11.5px] leading-[1.3] text-muted-foreground">
          Clipped by {clip.creatorName}
        </span>
      </span>
    </button>
  )
}

/**
 * Inline 7TV-style preview cards for Twitch clip links in a chat message.
 * Renders nothing when the message has no clip links.
 */
export const TwitchClipCards = React.memo(function TwitchClipCards({
  text,
  safeLinkViewer
}: {
  text: string
  safeLinkViewer: boolean
}) {
  const links = React.useMemo(() => extractTwitchClipLinks(text, 2), [text])
  if (!links.length) return null
  return (
    <>
      {links.map((link) => (
        <TwitchClipCard key={link.slug} slug={link.slug} url={link.url} safeLinkViewer={safeLinkViewer} />
      ))}
    </>
  )
})
