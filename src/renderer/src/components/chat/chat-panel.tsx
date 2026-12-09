import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconArrowDown,
  IconBrandTwitch,
  IconMinus,
  IconPlus,
  IconSend,
  IconX
} from '@tabler/icons-react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { connectionView, TONE_DOT } from '@/lib/connection'
import {
  CHAT_FONT_SIZES,
  DEFAULT_CHAT_FONT_SIZE,
  DEFAULT_SHOW_CHAT_TIMESTAMPS,
  useDashboard,
  useShell
} from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ChatMessageRow, type ChatModActions } from '@/components/chat/chat-message-row'
import { ChatHighlightSettings } from '@/components/chat/chat-highlight-settings'
import { ChatLinkSettings } from '@/components/chat/chat-link-settings'
import { useLinkHoverPreview } from '@/components/chat/link-preview-card'
import { EmotePicker, EmotePickerButton, pickerEmotes } from '@/components/chat/emote-picker'
import { matchChatHighlight } from '@/lib/chat-highlights'
import { formatDurationShort } from '@/lib/format'
import { useTwitchConnect } from '@/hooks/use-twitch-connect'
import {
  applySuggestion,
  ChatAutocompleteList,
  findComposerToken,
  recentChatters,
  sortedEmotes,
  suggestEmotes,
  suggestUsers,
  TAB_COMPLETE_MIN,
  type ComposerToken,
  type Suggestion
} from '@/components/chat/chat-autocomplete'
import type { ChatMessage, EmoteInfo } from '@shared/types'

const STICK_THRESHOLD_PX = 48
/** Estimated row height before a message is measured (px). */
const ESTIMATED_ROW_PX = 28
const LOG_PADDING_TOP = 12
const LOG_PADDING_BOTTOM = 8
const MAX_MESSAGE = 500

function SizeLabel({ children }: { children: React.ReactNode }) {
  return <span className="text-[11px] text-muted-foreground">{children}</span>
}

const STEP_BTN =
  'flex h-full w-6 items-center justify-center text-muted-foreground transition-colors outline-none hover:bg-[#262624] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40'


type SettingsTab = 'display' | 'highlights' | 'links'

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'display', label: 'Display' },
  { id: 'highlights', label: 'Highlights' },
  { id: 'links', label: 'Links' }
]

function DisplaySettings() {
  const { chatFontSize, setChatFontSize, showChatTimestamps, setShowChatTimestamps } = useShell()
  const sizes = CHAT_FONT_SIZES as readonly number[]
  const idx = Math.max(0, sizes.indexOf(chatFontSize))
  const step = (d: number) => setChatFontSize(sizes[Math.min(sizes.length - 1, Math.max(0, idx + d))])
  const isDefault =
    chatFontSize === DEFAULT_CHAT_FONT_SIZE &&
    showChatTimestamps === DEFAULT_SHOW_CHAT_TIMESTAMPS

  return (
    <div className="space-y-2.5 p-3">
      <div className="flex items-center justify-between gap-3">
        <SizeLabel>Text size</SizeLabel>
        <div className="flex h-6 items-center overflow-hidden rounded-[5px] border border-[#2e2e2c] bg-[#1c1c1a]">
          <button
            type="button"
            aria-label="Smaller text"
            disabled={idx === 0}
            onClick={() => step(-1)}
            className={STEP_BTN}
          >
            <IconMinus className="size-3" />
          </button>
          <span className="w-12 border-x border-[#2e2e2c] text-center text-[11.5px] font-medium text-foreground tabular-nums">
            {chatFontSize}px
          </span>
          <button
            type="button"
            aria-label="Larger text"
            disabled={idx === sizes.length - 1}
            onClick={() => step(1)}
            className={STEP_BTN}
          >
            <IconPlus className="size-3" />
          </button>
        </div>
      </div>
      <label className="flex cursor-pointer items-center justify-between gap-2 select-none">
        <span className="text-[11px] text-muted-foreground">Timestamps</span>
        <Switch
          size="sm"
          checked={showChatTimestamps}
          onCheckedChange={(v) => setShowChatTimestamps(v)}
          aria-label="Show chat timestamps"
        />
      </label>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={isDefault}
          onClick={() => {
            setChatFontSize(DEFAULT_CHAT_FONT_SIZE)
            setShowChatTimestamps(DEFAULT_SHOW_CHAT_TIMESTAMPS)
          }}
          className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          Reset
        </button>
      </div>
    </div>
  )
}

export function ChatSettingsControl() {
  const [tab, setTab] = React.useState<SettingsTab>('display')
  return (
    <Popover>
      <PopoverTrigger
        aria-label="Chat settings"
        data-tooltip-title="Chat settings"
        className="flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors outline-none hover:bg-[#1f1f1d] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:bg-[#1f1f1d] data-popup-open:text-foreground"
      >
        <IconAdjustmentsHorizontal className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" className={cn('p-0', tab === 'display' ? 'w-64' : 'w-80')}>
        <div role="tablist" aria-label="Chat settings" className="flex h-8 items-stretch gap-3 border-b border-[#2e2e2c] px-3">
          {SETTINGS_TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                'relative text-[12px] font-medium outline-none transition-colors select-none focus-visible:text-foreground',
                tab === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {label}
              <span
                aria-hidden
                className={cn('absolute inset-x-0 -bottom-px h-px bg-foreground/80', tab === id ? 'opacity-100' : 'opacity-0')}
              />
            </button>
          ))}
        </div>
        {tab === 'display' ? <DisplaySettings /> : tab === 'highlights' ? <ChatHighlightSettings /> : <ChatLinkSettings />}
      </PopoverContent>
    </Popover>
  )
}

function useChatStatus() {
  const { auth } = useDashboard()
  const conn = connectionView(auth)
  const label =
    conn.tone === 'demo'
      ? 'Demo'
      : conn.tone === 'connecting'
        ? conn.channel ? `Connecting #${conn.channel}…` : 'Connecting…'
        : conn.tone === 'live'
          ? conn.channel ? `#${conn.channel}` : 'Chat'
          : conn.channel ? 'Offline' : 'Chat'
  return { conn, label }
}

/** Right-side dock header controls for Chat: connection status + settings popover. */
export function ChatHeaderActions() {
  const { conn, label } = useChatStatus()
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 pr-1 text-[11px] text-muted-foreground">
        <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[conn.tone])} />
        <span className="truncate">{label}</span>
      </span>
      <ChatSettingsControl />
    </>
  )
}

/** Inline nudge shown when a live Twitch session has expired / failed. */
function SessionExpiredBanner({ error }: { error?: string }) {
  const { connect, connecting } = useTwitchConnect()
  const message = error && error !== 'Login cancelled.' ? error : 'Twitch session expired'
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-t border-amber-500/25 bg-amber-500/[0.07] px-3 py-1.5 text-[11.5px] select-none"
    >
      <IconAlertTriangle className="size-3.5 shrink-0 text-amber-300/85" />
      <span className="min-w-0 flex-1 truncate text-amber-100/85" title={message}>
        {message}
      </span>
      <button
        type="button"
        disabled={connecting}
        onClick={() => void connect()}
        className="flex shrink-0 items-center gap-1 rounded-[4px] px-1.5 py-0.5 font-medium text-foreground outline-none transition-colors hover:bg-amber-500/15 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
      >
        {connecting && <Spinner className="size-3 text-current" />}
        Reconnect
      </button>
    </div>
  )
}

function EmptyConnectPrompt() {
  const { openSettings } = useShell()
  const { connect, connecting } = useTwitchConnect()
  return (
    <div className="flex flex-col items-center gap-2 select-none">
      <p className="text-xs text-muted-foreground">Sign in to chat and moderate as your channel</p>
      <Button size="sm" disabled={connecting} onClick={() => void connect()} className="mt-0.5">
        {connecting ? <Spinner className="text-current" /> : <IconBrandTwitch />}
        Connect with Twitch
      </Button>
      <button
        type="button"
        onClick={() => openSettings()}
        className="rounded-[2px] text-[11px] text-muted-foreground/70 outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
      >
        or watch a channel in Settings
      </button>
    </div>
  )
}

/** Chat log + composer. Rendered inside a dock pane, which supplies the header. */
export function ChatPanel() {
  const { chat, auth, markChatDeleted, emotes } = useDashboard()
  const rootRef = React.useRef<HTMLDivElement>(null)
  const composerRef = React.useRef<HTMLDivElement>(null)
  const emoteButtonRef = React.useRef<HTMLButtonElement>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const logWrapRef = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const stickRef = React.useRef(true)
  const [paused, setPaused] = React.useState(false)
  const [lastSeenId, setLastSeenId] = React.useState<string | null>(null)
  const [draft, setDraft] = React.useState('')
  const [sending, setSending] = React.useState(false)
  const [replyTo, setReplyTo] = React.useState<ChatMessage | null>(null)
  const {
    openSettings,
    openUserCard,
    chatFontSize,
    showChatTimestamps,
    chatHighlightRules,
    safeLinkViewer,
    linkPreviewMode,
    trustedPreviewHosts
  } = useShell()
  const preview = useLinkHoverPreview(logWrapRef, {
    mode: linkPreviewMode,
    trustedHosts: trustedPreviewHosts,
    safeLinkViewer
  })
  const emoteMap = emotes.emotes
  const conn = connectionView(auth)
  const { isDemo, readOnly } = conn
  const connected = !readOnly
  const senderName = isDemo ? 'Demo' : (auth.broadcaster?.displayName || 'Broadcaster')
  const sessionExpired = auth.mode === 'live' && auth.status === 'error'

  /* --------------------------- Autocomplete --------------------------- */
  const listboxId = React.useId()
  const [caret, setCaret] = React.useState(0)
  const [focused, setFocused] = React.useState(false)
  const [activeIndex, setActiveIndex] = React.useState(0)
  /** `start|text` of a token whose popup was dismissed with Escape. */
  const [dismissed, setDismissed] = React.useState<string | null>(null)
  /** Start index of a plain word the user asked to complete with Tab. */
  const [tabWordStart, setTabWordStart] = React.useState<number | null>(null)
  const pendingCaretRef = React.useRef<number | null>(null)

  const chatters = React.useMemo(() => (readOnly ? [] : recentChatters(chat)), [chat, readOnly])
  const emoteList = React.useMemo(() => sortedEmotes(emoteMap), [emoteMap])

  const token: ComposerToken | null = readOnly || !focused ? null : findComposerToken(draft, caret)
  const tokenKind = token?.kind ?? null
  const tokenStart = token?.start ?? -1
  const tokenQuery = token?.query ?? ''
  const tokenKey = token ? `${tokenStart}|${tokenKind}|${tokenQuery}` : null

  const suggestions = React.useMemo<Suggestion[]>(() => {
    if (tokenKind === 'user') return suggestUsers(chatters, tokenQuery)
    if (tokenKind === 'emote') return suggestEmotes(emoteList, tokenQuery)
    if (tokenKind === 'word' && tabWordStart === tokenStart && tokenQuery.length >= TAB_COMPLETE_MIN) {
      return suggestEmotes(emoteList, tokenQuery)
    }
    return []
  }, [tokenKind, tokenStart, tokenQuery, chatters, emoteList, tabWordStart])

  const popupOpen = suggestions.length > 0 && dismissed !== tokenKey
  const suggestionSig = suggestions.map((sg) => sg.key).join(',')

  // Fresh query → highlight the top match again.
  React.useEffect(() => setActiveIndex(0), [suggestionSig])
  // Leaving the word that Tab expanded ends that word's suggestion mode.
  React.useEffect(() => {
    if (tabWordStart !== null && (tokenKind !== 'word' || tokenStart !== tabWordStart)) setTabWordStart(null)
  }, [tokenKind, tokenStart, tabWordStart])

  // Restore the caret right after an inserted suggestion.
  React.useLayoutEffect(() => {
    const pos = pendingCaretRef.current
    const el = inputRef.current
    if (pos === null || !el) return
    pendingCaretRef.current = null
    el.focus()
    el.setSelectionRange(pos, pos)
  }, [draft])

  const insertSuggestion = (sg: Suggestion, at: Pick<ComposerToken, 'start' | 'end'> | null = token) => {
    if (!at) return
    const next = applySuggestion(draft, at, sg, MAX_MESSAGE)
    pendingCaretRef.current = next.caret
    setDraft(next.value)
    setCaret(next.caret)
    setTabWordStart(null)
    setDismissed(null)
  }

  const syncCaret = (el: HTMLInputElement) => setCaret(el.selectionStart ?? el.value.length)

  const onComposerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (popupOpen) {
      const n = suggestions.length
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setActiveIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
        return
      }
      if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault()
        insertSuggestion(suggestions[Math.min(activeIndex, n - 1)])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(tokenKey)
        setTabWordStart(null)
        return
      }
    }
    if (e.key === 'Tab' && !e.shiftKey && token?.kind === 'word' && token.query.length >= TAB_COMPLETE_MIN) {
      const matches = suggestEmotes(emoteList, token.query, 2)
      if (matches.length === 1) {
        e.preventDefault()
        insertSuggestion(matches[0])
        return
      }
      if (matches.length > 1) {
        e.preventDefault()
        setDismissed(null)
        setTabWordStart(token.start)
        return
      }
    }
    if (e.key === 'Escape' && replyTo) {
      e.preventDefault()
      setReplyTo(null)
    }
  }

  // Drop any pending reply when we lose the ability to send.
  React.useEffect(() => {
    if (readOnly) setReplyTo(null)
  }, [readOnly])

  /* --------------------------- Emote picker --------------------------- */
  const [pickerOpen, setPickerOpen] = React.useState(false)
  const [pickerMaxHeight, setPickerMaxHeight] = React.useState(300)
  const pickerList = React.useMemo(() => (pickerOpen ? pickerEmotes(emoteMap) : []), [pickerOpen, emoteMap])

  React.useEffect(() => {
    if (readOnly) setPickerOpen(false)
  }, [readOnly])

  // Keep the picker inside the chat panel: never taller than the log above the composer.
  React.useLayoutEffect(() => {
    if (!pickerOpen) return
    const root = rootRef.current
    const composer = composerRef.current
    if (!root || !composer) return
    const measure = () => setPickerMaxHeight(Math.max(0, composer.offsetTop - 10))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(root)
    ro.observe(composer)
    return () => ro.disconnect()
  }, [pickerOpen])

  const closePicker = React.useCallback((restoreFocus: boolean) => {
    setPickerOpen(false)
    if (restoreFocus) inputRef.current?.focus()
  }, [])

  const insertEmote = (emote: EmoteInfo, keepOpen: boolean) => {
    const el = inputRef.current
    const start = Math.min(el?.selectionStart ?? draft.length, draft.length)
    const end = Math.min(Math.max(el?.selectionEnd ?? start, start), draft.length)
    const before = draft.slice(0, start)
    const after = draft.slice(end)
    const insert = `${before && !/\s$/.test(before) ? ' ' : ''}${emote.name} `
    const tail = after.startsWith(' ') ? after.slice(1) : after
    const value = before + insert + tail
    if (value.length > MAX_MESSAGE) {
      toast.info('Message is at the character limit')
      return
    }
    const nextCaret = before.length + insert.length
    pendingCaretRef.current = nextCaret
    setDraft(value)
    setCaret(nextCaret)
    setDismissed(null)
    setTabWordStart(null)
    if (!keepOpen) setPickerOpen(false)
  }

  /* --------------------------- Message log --------------------------- */
  const lastTotalRef = React.useRef(0)
  const chatLengthRef = React.useRef(chat.length)
  chatLengthRef.current = chat.length
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: chat.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_ROW_PX,
    overscan: 12,
    getItemKey: (index) => chat[index]?.id ?? index,
    paddingStart: LOG_PADDING_TOP,
    paddingEnd: LOG_PADDING_BOTTOM,
    // Chat semantics: keep the reading position stable when old rows are
    // trimmed off the top, and follow appends while pinned to the bottom.
    anchorTo: 'end',
    followOnAppend: true,
    scrollEndThreshold: STICK_THRESHOLD_PX,
    useFlushSync: false,
    onChange: (instance) => {
      // Rows measuring (emotes loading, font changes) grow the list: stay pinned.
      const total = instance.getTotalSize()
      if (total === lastTotalRef.current) return
      lastTotalRef.current = total
      const el = scrollRef.current
      if (el && stickRef.current && el.scrollHeight - el.scrollTop - el.clientHeight > 1) instance.scrollToEnd()
    }
  })

  const pinToBottom = React.useCallback(() => {
    if (chatLengthRef.current > 0) virtualizer.scrollToEnd()
    else if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [virtualizer])

  // Smart sticky auto-scroll
  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX
    if (atBottom !== stickRef.current) {
      stickRef.current = atBottom
      setPaused(!atBottom)
      setLastSeenId(atBottom ? null : (chat[chat.length - 1]?.id ?? null))
    }
  }

  const lastId = chat[chat.length - 1]?.id
  React.useLayoutEffect(() => {
    if (stickRef.current) pinToBottom()
  }, [lastId, chat.length, chatFontSize, showChatTimestamps, pinToBottom])

  // Keep the log pinned to the bottom when the pane is resized (e.g. dragging a splitter).
  React.useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (stickRef.current) pinToBottom()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [pinToBottom])

  const jumpToLatest = () => {
    stickRef.current = true
    setPaused(false)
    setLastSeenId(null)
    pinToBottom()
  }

  const unseen = React.useMemo(() => {
    if (!paused) return 0
    if (!lastSeenId) return chat.length
    const idx = chat.findIndex((m) => m.id === lastSeenId)
    return idx === -1 ? chat.length : chat.length - 1 - idx
  }, [paused, lastSeenId, chat])

  const actions = React.useMemo<ChatModActions>(() => {
    const api = window.stagehand.twitch
    const fail = (title: string, err: unknown) =>
      toast.error(title, err instanceof Error ? err.message : String(err))
    return {
      onReply: (msg) => {
        setReplyTo(msg)
        inputRef.current?.focus()
      },
      onDelete: async (msg) => {
        try {
          const r = await api.deleteMessage(msg.id)
          if (r.ok) {
            markChatDeleted(msg.id)
            toast.success('Message deleted')
            return true
          }
          toast.error('Could not delete message', r.error)
        } catch (err) {
          fail('Could not delete message', err)
        }
        return false
      },
      onTimeout: async (msg, seconds) => {
        try {
          const r = await api.banUser({ userId: msg.userId, userName: msg.userName, durationSeconds: seconds })
          if (r.ok) {
            toast.success(`${msg.userDisplayName} timed out`, formatDurationShort(seconds))
            return true
          }
          toast.error('Timeout failed', r.error)
        } catch (err) {
          fail('Timeout failed', err)
        }
        return false
      },
      onBan: async (msg) => {
        try {
          const r = await api.banUser({ userId: msg.userId, userName: msg.userName })
          if (r.ok) {
            toast.success(`${msg.userDisplayName} banned`)
            return true
          }
          toast.error('Ban failed', r.error)
        } catch (err) {
          fail('Ban failed', err)
        }
        return false
      },
      onOpenUser: (msg) =>
        openUserCard({
          userId: msg.userId,
          userName: msg.userName,
          userDisplayName: msg.userDisplayName,
          color: msg.color,
          isBroadcaster: msg.isBroadcaster
        })
    }
  }, [markChatDeleted, openUserCard])

  const send = async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    try {
      const r = await window.stagehand.twitch.sendChatMessage(text, replyTo?.id)
      if (r.ok) {
        setDraft('')
        setReplyTo(null)
        stickRef.current = true
        setPaused(false)
        setLastSeenId(null)
      } else {
        toast.error('Message not sent', r.error)
      }
    } catch (err) {
      toast.error('Message not sent', err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
      inputRef.current?.focus()
    }
  }

  return (
    <div ref={rootRef} aria-label="Twitch chat" className="relative flex min-h-0 flex-1 flex-col bg-[#0b0b0b]">
      <div ref={logWrapRef} className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="absolute inset-0 overflow-y-auto [overflow-anchor:none]"
          style={{ fontSize: chatFontSize }}
          role="log"
          aria-live="off"
        >
          {chat.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
              {!conn.channel && !isDemo ? (
                <EmptyConnectPrompt />
              ) : (
                <p className="text-xs text-muted-foreground">
                  {conn.tone === 'connecting'
                    ? `Joining #${conn.channel}…`
                    : conn.tone === 'offline'
                      ? 'Chat offline.'
                      : 'Waiting for messages…'}
                </p>
              )}
            </div>
          ) : (
            <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const msg = chat[item.index]
                if (!msg) return null
                return (
                  <div
                    key={item.key}
                    data-index={item.index}
                    ref={virtualizer.measureElement}
                    className="absolute left-0 w-full"
                    style={{ top: item.start }}
                  >
                    <ChatMessageRow
                      msg={msg}
                      actions={actions}
                      isReplyTarget={replyTo?.id === msg.id}
                      readOnly={readOnly}
                      showTimestamp={showChatTimestamps}
                      highlight={matchChatHighlight(msg, chatHighlightRules, conn.channel)}
                      emoteMap={emoteMap}
                      safeLinkViewer={safeLinkViewer}
                      linkHover={preview.hover}
                    />
                  </div>
                )
              })}
            </div>
          )}
          </div>

          {preview.layer}

          {paused && (
            <button
              type="button"
              onClick={jumpToLatest}
              className="absolute bottom-3 left-1/2 z-10 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-[5px] border border-primary/50 bg-[#1f1212] px-2.5 text-[11px] font-semibold text-foreground shadow-xl transition-colors outline-none animate-in fade-in-0 slide-in-from-bottom-1 hover:bg-[#2a1515] focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <IconArrowDown className="size-3.5 text-primary" />
              Jump to Latest
              {unseen > 0 && (
                <span className="-mr-1 min-w-4 rounded-[3px] bg-primary px-1 text-center text-[10px] leading-4 tabular-nums">
                  {unseen > 99 ? '99+' : unseen}
                </span>
              )}
            </button>
          )}
        </div>

        {sessionExpired && <SessionExpiredBanner error={auth.error} />}

        {/* Composer */}
        {readOnly ? (
          <div className="flex h-9 shrink-0 items-center gap-1.5 border-t border-border bg-[#0d0d0d] px-3 text-[11.5px] text-muted-foreground/75">
            <span className="min-w-0 truncate">{conn.channel ? `Read-only · #${conn.channel}` : 'Read-only'}</span>
            {/* The expired-session banner directly above already offers Reconnect. */}
            {!sessionExpired && (
              <button
                type="button"
                onClick={() => openSettings()}
                className="ml-auto shrink-0 rounded-[2px] text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
              >
                Connect
              </button>
            )}
          </div>
        ) : (
        <div ref={composerRef} className="relative shrink-0 border-t border-border bg-[#0d0d0d] p-2">
          {pickerOpen && (
            <EmotePicker
              emotes={pickerList}
              maxHeight={pickerMaxHeight}
              onPick={insertEmote}
              onClose={closePicker}
              toggleRef={emoteButtonRef}
            />
          )}
          {popupOpen && !pickerOpen && (
            <ChatAutocompleteList
              id={listboxId}
              suggestions={suggestions}
              activeIndex={activeIndex}
              onHover={setActiveIndex}
              onPick={(sg) => insertSuggestion(sg)}
            />
          )}
          {replyTo && (
            <div className="mb-1.5 flex items-center gap-1.5 rounded-md border border-sky-400/25 bg-sky-400/[0.06] py-1 pr-1 pl-2 text-[11px]">
              <IconArrowDown className="size-3 shrink-0 rotate-[135deg] text-sky-300" />
              <span className="shrink-0 text-muted-foreground">Replying to</span>
              <span className="shrink-0 font-semibold text-foreground">@{replyTo.userDisplayName}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground/80">{replyTo.text}</span>
              <Button variant="ghost" size="icon-xs" aria-label="Cancel reply" onClick={() => setReplyTo(null)}>
                <IconX />
              </Button>
            </div>
          )}
          <form
            className="flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <input
              ref={inputRef}
              value={draft}
              maxLength={MAX_MESSAGE}
              disabled={!connected}
              onChange={(e) => {
                setDraft(e.target.value)
                syncCaret(e.target)
              }}
              onSelect={(e) => syncCaret(e.currentTarget)}
              onFocus={(e) => {
                setFocused(true)
                syncCaret(e.currentTarget)
              }}
              onBlur={() => setFocused(false)}
              onKeyDown={onComposerKeyDown}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={popupOpen}
              aria-controls={popupOpen ? listboxId : undefined}
              aria-activedescendant={popupOpen ? `${listboxId}-${activeIndex}` : undefined}
              autoComplete="off"
              placeholder={`Message as ${senderName}…`}
              aria-label="Chat message"
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-[#121212] px-2.5 text-xs text-foreground transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground/55 hover:border-[#363634] focus-visible:border-[#4a4945] focus-visible:ring-2 focus-visible:ring-ring/35 disabled:opacity-50"
            />
            <EmotePickerButton
              open={pickerOpen}
              disabled={!connected}
              onToggle={() => setPickerOpen((o) => !o)}
              buttonRef={emoteButtonRef}
            />
            <Button type="submit" size="icon" disabled={!draft.trim() || sending || !connected} aria-label="Send message">
              {sending ? <Spinner className="text-current" /> : <IconSend />}
            </Button>
          </form>
          {draft.length > MAX_MESSAGE - 60 && (
            <div className="mt-1 px-0.5 text-right text-[10px] text-muted-foreground/65 tabular-nums">
              {draft.length}/{MAX_MESSAGE}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
