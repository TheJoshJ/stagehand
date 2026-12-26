import * as React from 'react'

import { toast } from '@/lib/toast'
import { parseChatMessage, type ChatToken } from '@/lib/chat-parser'
import type { ChatEmoteOccurrence, EmoteInfo } from '@shared/types'

export interface ChatLinkHoverHandlers {
  onLinkEnter: (href: string, anchor: HTMLElement) => void
  onLinkLeave: () => void
}

/** Tab index for links and clip cards: -1 where a list moves between its rows with the arrow keys. */
export const ChatItemTabIndex = React.createContext<number | undefined>(undefined)

/** Open a chat link in the Safe Link Viewer or the default browser. */
export async function openChatLink(href: string, useSafe: boolean): Promise<void> {
  try {
    if (useSafe) {
      const r = await window.stagehand.links.openSafeViewer(href)
      if (!r.ok) toast.error('Link blocked', r.error)
    } else {
      await window.stagehand.window.openExternal(href)
    }
  } catch (err) {
    toast.error('Could not open link', err instanceof Error ? err.message : String(err))
  }
}

const EMPTY_EMOTES: Record<string, EmoteInfo> = {}

function providerLabel(emote: EmoteInfo): '7TV' | 'BTTV' | 'FFZ' | 'Twitch' {
  switch (emote.provider) {
    case '7tv':
      return '7TV'
    case 'bttv':
      return 'BTTV'
    case 'ffz':
      return 'FFZ'
    default:
      return 'Twitch'
  }
}

function EmoteOverlay({ emote }: { emote: EmoteInfo }) {
  const [failed, setFailed] = React.useState(false)
  if (failed) return null
  return (
    <img
      src={emote.url}
      alt=""
      aria-hidden
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(true)}
      className="pointer-events-none absolute inset-0 m-auto max-h-full max-w-full object-contain"
    />
  )
}

function Emote({ emote, overlays }: { emote: EmoteInfo; overlays: EmoteInfo[] }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [emote.url])
  const title = [emote, ...overlays].map((e) => `${e.name} (${providerLabel(e)})`).join(' + ')
  if (failed) {
    return (
      <>
        {emote.name}
        {overlays.map((o) => ` ${o.name}`).join('')}
      </>
    )
  }
  return (
    <span title={title} className="relative mx-[1px] inline-flex items-center justify-center align-middle">
      <img
        src={emote.url}
        alt={emote.name}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        draggable={false}
        onError={() => setFailed(true)}
        className="h-[1.65em] w-auto max-w-[4.5em] object-contain"
      />
      {overlays.map((o, i) => (
        <EmoteOverlay key={`${o.id}:${i}`} emote={o} />
      ))}
    </span>
  )
}

function ChatLink({
  href,
  display,
  safeLinkViewer,
  hover
}: {
  href: string
  display: string
  safeLinkViewer: boolean
  hover?: ChatLinkHoverHandlers
}) {
  const tabIndex = React.useContext(ChatItemTabIndex)
  return (
    <a
      href={href}
      tabIndex={tabIndex}
      target="_blank"
      rel="noreferrer noopener"
      draggable={false}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        hover?.onLinkLeave()
        const useSafe = e.ctrlKey || e.metaKey ? !safeLinkViewer : safeLinkViewer
        void openChatLink(href, useSafe)
      }}
      onAuxClick={(e) => {
        // Middle click: never let Chromium open a new window.
        e.preventDefault()
        e.stopPropagation()
      }}
      onMouseEnter={hover ? (e) => hover.onLinkEnter(href, e.currentTarget) : undefined}
      onMouseLeave={hover ? () => hover.onLinkLeave() : undefined}
      // Padding grows the target to 24px without touching line height.
      className="cursor-pointer py-[5px] break-all text-[#7cc4fa] decoration-[#7cc4fa]/60 underline-offset-2 hover:text-[#a6d8ff] hover:underline"
    >
      {display}
    </a>
  )
}

function renderToken(token: ChatToken, i: number, safeLinkViewer: boolean, hover?: ChatLinkHoverHandlers) {
  switch (token.type) {
    case 'text':
      return <React.Fragment key={i}>{token.text}</React.Fragment>
    case 'link':
      return <ChatLink key={i} href={token.href} display={token.display} safeLinkViewer={safeLinkViewer} hover={hover} />
    case 'emote':
      return <Emote key={i} emote={token.emote} overlays={token.overlays} />
  }
}

/** Chat message body with clickable links and Twitch / 7TV emotes. */
export const ChatMessageContent = React.memo(function ChatMessageContent({
  text,
  twitchEmotes,
  emoteMap = EMPTY_EMOTES,
  safeLinkViewer,
  hover
}: {
  text: string
  twitchEmotes?: ChatEmoteOccurrence[]
  emoteMap?: Record<string, EmoteInfo>
  safeLinkViewer: boolean
  /** Optional hover-preview hooks (stable object, please). */
  hover?: ChatLinkHoverHandlers
}) {
  const tokens = React.useMemo(() => parseChatMessage(text, twitchEmotes, emoteMap), [text, twitchEmotes, emoteMap])
  return <>{tokens.map((t, i) => renderToken(t, i, safeLinkViewer, hover))}</>
})
