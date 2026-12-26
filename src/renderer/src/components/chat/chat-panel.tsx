import * as React from 'react'
import { IconArrowDown, IconSend, IconX } from '@tabler/icons-react'
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual'

import { useFittingText } from '@/hooks/use-fitting-text'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { connectionView } from '@/lib/connection'
import { viewerCardUrlFor } from '@/lib/viewer-card'
import { EMPTY_EMOTE_CATALOG, useDashboard } from '@/state/dashboard'
import { resolveEnabledEmotes, useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { ScrollThumb } from '@/components/ui/scroll-pane'
import { Spinner } from '@/components/ui/spinner'
import { ChatMessageRow, type ChatModActions } from '@/components/chat/chat-message-row'
import { useLinkHoverPreview } from '@/components/chat/link-preview-card'
import { EmotePicker, EmotePickerButton, pickerEmotes } from '@/components/chat/emote-picker'
import {
  channelEmoteStore,
  channelStatusStore,
  ChatChannelBar,
  enabledProviderList,
  toneOf,
  useChannelStatus
} from '@/components/chat/chat-header-controls'
import { ChatNotice, EmptyConnectPrompt, SessionExpiredBanner } from '@/components/chat/chat-notices'
import { SlashCommandList, slashCommandQuery, suggestSlashCommands } from '@/components/chat/chat-slash-popover'
import { matchChatHighlight } from '@/lib/chat-highlights'
import { formatDurationShort } from '@/lib/format'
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
import type { SlashCommandSpec } from '@shared/slashCommands'
import type { ActionResult, ChatMessage, EmoteCatalog, EmoteInfo } from '@shared/types'

export { ChannelChatHeaderActions, ChatHeaderActions } from '@/components/chat/chat-header-controls'

const STICK_THRESHOLD_PX = 48
/** Estimated row height before a message is measured (px). */
const ESTIMATED_ROW_PX = 28
const LOG_PADDING_TOP = 12
const LOG_PADDING_BOTTOM = 8
const MAX_MESSAGE = 500

const TIME_BLOCK_MS = 5 * 60_000

/** With per-message times off, a divider marks each new five minutes so scrollback stays readable. */
function startsTimeBlock(prev: ChatMessage | undefined, msg: ChatMessage): boolean {
  return !prev || Math.floor(prev.timestamp / TIME_BLOCK_MS) !== Math.floor(msg.timestamp / TIME_BLOCK_MS)
}

interface ChatViewProps {
  label: string
  messages: ChatMessage[]
  emoteMap: Record<string, EmoteInfo>
  viewerLogin?: string
  channel: string
  /** No composer, reply or moderation tools (anonymous / demo watching). */
  readOnly: boolean
  /** Your own room: drag-to-moderate + delete. Off for other creators' rooms. */
  canModerate: boolean
  placeholder: string
  empty: React.ReactNode
  /** Shown above the log. */
  bar?: React.ReactNode
  sessionExpired: boolean
  sessionError?: string
  sendMessage: (text: string, replyParentMessageId?: string) => Promise<ActionResult>
  onOpenUser: (msg: ChatMessage) => void
  onMessageDeleted?: (messageId: string) => void
}

/** Chat log + composer shared by primary `Chat` and every `#creator` tab. */
function ChatView({
  label,
  messages: chat,
  emoteMap,
  channel,
  viewerLogin,
  readOnly,
  canModerate,
  placeholder,
  empty,
  bar,
  sessionExpired,
  sessionError,
  sendMessage,
  onOpenUser,
  onMessageDeleted
}: ChatViewProps) {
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
    chatFontSize,
    showChatTimestamps,
    chatHighlightRules,
    safeLinkViewer,
    linkPreviewMode,
    trustedPreviewHosts,
    emoteProviders
  } = useShell()
  const enabledProviders = React.useMemo(() => enabledProviderList(emoteProviders), [emoteProviders])
  const preview = useLinkHoverPreview(logWrapRef, {
    mode: linkPreviewMode,
    trustedHosts: trustedPreviewHosts,
    safeLinkViewer
  })
  const connected = !readOnly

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

  /* Slash commands: broadcaster commands only apply in your own room. */
  const slashQuery = !readOnly && canModerate && focused ? slashCommandQuery(draft) : null
  const slashMatches = React.useMemo(
    () => (slashQuery === null ? [] : suggestSlashCommands(slashQuery)),
    [slashQuery]
  )
  /** Draft whose slash popup was dismissed (Escape, or a completed no-arg command). */
  const [slashDismissed, setSlashDismissed] = React.useState<string | null>(null)
  const [slashIndex, setSlashIndex] = React.useState(0)
  const slashOpen = slashMatches.length > 0 && slashDismissed !== draft
  const slashSig = slashMatches.map((c) => c.name).join(',')
  React.useEffect(() => setSlashIndex(0), [slashSig])

  const popupOpen = !slashOpen && suggestions.length > 0 && dismissed !== tokenKey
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

  const insertSlashCommand = (cmd: SlashCommandSpec) => {
    const value = `/${cmd.name}${cmd.expectsArgs ? ' ' : ''}`
    pendingCaretRef.current = value.length
    setDraft(value)
    setCaret(value.length)
    setTabWordStart(null)
    setDismissed(null)
    // A complete no-arg command keeps matching itself: close so the next Enter sends.
    setSlashDismissed(cmd.expectsArgs ? null : value)
  }

  const syncCaret = (el: HTMLInputElement) => setCaret(el.selectionStart ?? el.value.length)

  const onComposerKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (slashOpen) {
      const n = slashMatches.length
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        setSlashIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
        return
      }
      if ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter') {
        e.preventDefault()
        insertSlashCommand(slashMatches[Math.min(slashIndex, n - 1)])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setSlashDismissed(draft)
        return
      }
    }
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

  /** Message the arrow keys last stood on, and whether the keyboard is in the list now. */
  const [activeId, setActiveId] = React.useState<string | null>(null)
  const [listFocused, setListFocused] = React.useState(false)
  const activeAt = activeId ? chat.findIndex((m) => m.id === activeId) : -1
  // The focused row stays mounted however far the list scrolls, so focus is never dropped.
  const keptIndex = listFocused ? activeAt : -1
  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const rows = defaultRangeExtractor(range)
      return keptIndex < 0 || rows.includes(keptIndex) ? rows : [...rows, keptIndex].sort((a, b) => a - b)
    },
    [keptIndex]
  )

  const lastTotalRef = React.useRef(0)
  const chatLengthRef = React.useRef(chat.length)
  chatLengthRef.current = chat.length
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: chat.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_ROW_PX,
    overscan: 12,
    rangeExtractor,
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

  const hint = useFittingText(inputRef, placeholder, ...(channel ? [`Message #${channel}`, `To #${channel}`] : []), 'Send a message', 'Message')

  const rows = virtualizer.getVirtualItems()
  // Tab lands on the row last used while it is rendered, else on the newest one in view.
  const viewEnd = (virtualizer.scrollOffset ?? 0) + (virtualizer.scrollRect?.height ?? 0)
  const tabStopIndex = rows.some((r) => r.index === activeAt)
    ? activeAt
    : ((paused ? rows.filter((r) => r.end <= viewEnd).at(-1) : undefined) ?? rows.at(-1))?.index

  const focusRowRef = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    const id = focusRowRef.current
    const el = id && scrollRef.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`)
    if (!el) return
    focusRowRef.current = null
    el.focus({ preventScroll: true })
  })

  /** Up, Down, Home and End move between messages from anywhere in the list. */
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.target as Node) || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const from = (e.target as HTMLElement).closest<HTMLElement>('[data-message-id]')
    if (!from) return
    const at = chat.findIndex((m) => m.id === from.dataset.messageId)
    const last = chat.length - 1
    const to = e.key === 'ArrowUp' ? at - 1 : e.key === 'ArrowDown' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? last : null
    if (to === null) return
    e.preventDefault()
    const index = Math.max(0, Math.min(last, to))
    focusRowRef.current = chat[index].id
    setActiveId(chat[index].id)
    if (index === last) jumpToLatest()
    else virtualizer.scrollToIndex(index, { align: 'auto' })
  }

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
    const onReply = (msg: ChatMessage) => {
      setReplyTo(msg)
      inputRef.current?.focus()
    }
    if (!canModerate) {
      // Another creator's room: our mod APIs target our own channel only.
      const notHere = async () => {
        toast.info('Moderation is only available in your own channel')
        return false
      }
      return { onReply, onDelete: notHere, onTimeout: notHere, onBan: notHere, onOpenUser }
    }
    return {
      onReply,
      onDelete: async (msg) => {
        try {
          const r = await api.deleteMessage(msg.id)
          if (r.ok) {
            onMessageDeleted?.(msg.id)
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
      onOpenUser
    }
  }, [canModerate, onMessageDeleted, onOpenUser])

  const send = async () => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    try {
      const r = await sendMessage(text, replyTo?.id)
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
    <div ref={rootRef} aria-label={label} className="@container/chat relative flex min-h-0 flex-1 flex-col bg-background">
      {bar}
      <div ref={logWrapRef} className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={onScroll}
          onKeyDown={onListKeyDown}
          onFocus={(e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>('[data-message-id]')?.dataset.messageId
            if (!id) return
            setListFocused(true)
            setActiveId(id)
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setListFocused(false)
          }}
          className="no-scrollbar absolute inset-0 overflow-y-auto [overflow-anchor:none]"
          // Saved sizes include half pixels; whole ones keep text on the type scale and crisp.
          style={{ fontSize: Math.round(chatFontSize) }}
          role="log"
          aria-label={channel ? `Messages in #${channel}` : 'Messages'}
          aria-live="off"
        >
          {chat.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">{empty}</div>
          ) : (
            // A short history sits on the composer, where new messages arrive.
            <div className="flex min-h-full flex-col justify-end">
            <div className="relative w-full shrink-0" style={{ height: virtualizer.getTotalSize() }}>
              {rows.map((item) => {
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
                      tabStop={item.index === tabStopIndex}
                      readOnly={readOnly}
                      canModerate={canModerate}
                      showTimestamp={showChatTimestamps}
                      timeMark={!showChatTimestamps && startsTimeBlock(chat[item.index - 1], msg)}
                      highlight={matchChatHighlight(msg, chatHighlightRules, channel, viewerLogin)}
                      emoteMap={emoteMap}
                      safeLinkViewer={safeLinkViewer}
                      linkHover={preview.hover}
                    />
                  </div>
                )
              })}
            </div>
            </div>
          )}
        </div>

        <ScrollThumb box={scrollRef} className="w-1.5" />

        {preview.layer}

        {paused && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute bottom-3 left-1/2 z-10 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-[5px] border border-strong bg-overlay px-2.5 text-xs font-semibold text-foreground shadow-xl transition-colors outline-none animate-in fade-in-0 slide-in-from-bottom-1 hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <IconArrowDown className="size-3.5" />
            Jump to latest
            {unseen > 0 && (
              <span className="-mr-1 min-w-4 rounded-[3px] bg-foreground px-1 text-center text-2xs leading-4 text-background tabular-nums">
                {unseen > 99 ? '99+' : unseen}
              </span>
            )}
          </button>
        )}
      </div>

      {sessionExpired && <SessionExpiredBanner error={sessionError} />}

      {readOnly && !channel ? null : readOnly ? (
        <div className="flex h-9 shrink-0 items-center gap-1.5 border-t border-border bg-panel px-3 text-xs text-muted-foreground/80">
          <span className="min-w-0 truncate">{channel ? `Read-only · #${channel}` : 'Read-only'}</span>
          {/* A creator tab stays on its channel. */}
          {canModerate && (
            <button
              type="button"
              onClick={() => openSettings()}
              className="ml-auto h-6 shrink-0 rounded-[3px] px-1.5 text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
            >
              Change channel
            </button>
          )}
        </div>
      ) : (
        <div ref={composerRef} className="relative shrink-0 border-t border-border bg-panel p-2">
          {pickerOpen && (
            <EmotePicker
              emotes={pickerList}
              enabledProviders={enabledProviders}
              maxHeight={pickerMaxHeight}
              onPick={insertEmote}
              onClose={closePicker}
              toggleRef={emoteButtonRef}
            />
          )}
          {slashOpen && !pickerOpen && (
            <SlashCommandList
              id={listboxId}
              commands={slashMatches}
              activeIndex={Math.min(slashIndex, slashMatches.length - 1)}
              onHover={setSlashIndex}
              onPick={insertSlashCommand}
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
            <div className="mb-1.5 flex items-center gap-1.5 rounded-md border border-sky-400/25 bg-sky-400/[0.06] py-1 pr-1 pl-2 text-xs">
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
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <input
              ref={inputRef}
              data-panel-focus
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
              aria-expanded={(popupOpen || slashOpen) && !pickerOpen}
              aria-controls={(popupOpen || slashOpen) && !pickerOpen ? listboxId : undefined}
              aria-activedescendant={
                pickerOpen
                  ? undefined
                  : slashOpen
                    ? `${listboxId}-${Math.min(slashIndex, slashMatches.length - 1)}`
                    : popupOpen
                      ? `${listboxId}-${activeIndex}`
                      : undefined
              }
              autoComplete="off"
              placeholder={hint}
              aria-label={channel ? `Message #${channel}` : 'Chat message'}
              className={cn(
                'h-9 min-w-0 flex-1 rounded-md border border-input bg-field pr-1.5 text-sm text-foreground transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground/80 hover:border-muted-foreground/70 focus-visible:border-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/35 disabled:opacity-50',
                // What you type starts on the same line as the messages above it.
                canModerate ? 'pl-[19px]' : 'pl-3'
              )}
            />
            <EmotePickerButton
              open={pickerOpen}
              disabled={!connected}
              onToggle={() => setPickerOpen((o) => !o)}
              buttonRef={emoteButtonRef}
            />
            <Button type="submit" size="icon" className="size-9" disabled={!draft.trim() || sending || !connected} aria-label="Send message">
              {sending ? <Spinner className="text-current" /> : <IconSend />}
            </Button>
          </form>
          {draft.length > MAX_MESSAGE - 60 && (
            <div className="mt-1 px-0.5 text-right text-xs text-muted-foreground/80 tabular-nums">
              {draft.length}/{MAX_MESSAGE}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const sendPrimary = (text: string, replyParentMessageId?: string) =>
  window.stagehand.twitch.sendChatMessage(text, replyParentMessageId)

/** Your own channel's chat. Rendered inside a dock pane, which supplies the header. */
export function ChatPanel() {
  const { chat, auth, markChatDeleted, emotes } = useDashboard()
  const { openUserCard, emoteProviders } = useShell()
  const emoteMap = React.useMemo(() => resolveEnabledEmotes(emotes, emoteProviders), [emotes, emoteProviders])
  const conn = connectionView(auth)
  const { isDemo, readOnly } = conn
  const senderName = isDemo ? 'Demo' : (auth.broadcaster?.displayName || 'Broadcaster')

  const onOpenUser = React.useCallback(
    (msg: ChatMessage) =>
      openUserCard({
        userId: msg.userId,
        userName: msg.userName,
        userDisplayName: msg.userDisplayName,
        color: msg.color,
        isBroadcaster: msg.isBroadcaster
      }),
    [openUserCard]
  )

  const empty =
    !conn.channel && !isDemo ? (
      <EmptyConnectPrompt />
    ) : (
      <ChatNotice>
        {conn.tone === 'connecting'
          ? `Joining #${conn.channel}…`
          : conn.tone === 'offline'
            ? 'Chat offline.'
            : 'Waiting for messages…'}
      </ChatNotice>
    )

  return (
    <ChatView
      label="Twitch chat"
      messages={chat}
      emoteMap={emoteMap}
      channel={conn.channel}
      viewerLogin={auth.mode === 'live' && auth.status === 'connected' ? auth.broadcaster?.login : undefined}
      readOnly={readOnly}
      canModerate
      placeholder={conn.channel ? `Message #${conn.channel} as ${senderName}` : `Message as ${senderName}`}
      empty={empty}
      bar={(conn.channel || isDemo) && <ChatChannelBar />}
      sessionExpired={auth.mode === 'live' && auth.status === 'error'}
      sessionError={auth.error}
      sendMessage={sendPrimary}
      onOpenUser={onOpenUser}
      onMessageDeleted={markChatDeleted}
    />
  )
}

const MAX_CHANNEL_CHAT = 500

function capChat(list: ChatMessage[]): ChatMessage[] {
  return list.length > MAX_CHANNEL_CHAT ? list.slice(list.length - MAX_CHANNEL_CHAT) : list
}

/** Join snapshot wins, but keep pushed messages that arrived after it was taken. */
function mergeChannelSnapshot(prev: ChatMessage[], snapshot: ChatMessage[]): ChatMessage[] {
  const ids = new Set(snapshot.map((m) => m.id))
  const lastTs = snapshot[snapshot.length - 1]?.timestamp ?? 0
  const tail = prev.filter((m) => !ids.has(m.id) && m.timestamp >= lastTs)
  return capChat(tail.length ? [...snapshot, ...tail] : snapshot)
}

/**
 * Another creator's chat room (e.g. `#thersguy`) as its own dock tab. Joins
 * the room while mounted, reads anonymously when signed out, and chats as you
 * when signed into Twitch. Moderation stays limited to your own channel.
 */
export function ChannelChatPanel({ channel }: { channel: string }) {
  const { auth } = useDashboard()
  const { openUserCard, emoteProviders } = useShell()
  const [messages, setMessages] = React.useState<ChatMessage[]>([])
  const [emotes, setEmotes] = React.useState<EmoteCatalog>(EMPTY_EMOTE_CATALOG)
  const emoteMap = React.useMemo(() => resolveEnabledEmotes(emotes, emoteProviders), [emotes, emoteProviders])

  // Share the catalog with this tab's header (settings popover counts).
  React.useEffect(() => {
    channelEmoteStore.set(channel, emotes)
    return () => channelEmoteStore.set(channel, null)
  }, [channel, emotes])
  const [joinError, setJoinError] = React.useState<string | null>(null)
  const status = useChannelStatus(channel)
  const tone = toneOf(status)

  React.useEffect(() => {
    const api = window.stagehand.twitch
    let cancelled = false
    setMessages([])
    setEmotes(EMPTY_EMOTE_CATALOG)
    setJoinError(null)
    channelStatusStore.set(channel, 'connecting')

    const mine = <T extends { channel: string }>(fn: (payload: T) => void) => (payload: T) => {
      if (!cancelled && payload.channel === channel) fn(payload)
    }
    const unsubs = [
      api.onChannelChatMessage(
        mine(({ message }) =>
          setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : capChat([...prev, message])))
        )
      ),
      api.onChannelChatDeleted(
        mine(({ messageId }) =>
          setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, deleted: true } : m)))
        )
      ),
      api.onChannelMessagesUpdated(mine(({ messages: next }) => setMessages(capChat(next)))),
      api.onChannelStatusChanged(mine(({ status: next }) => channelStatusStore.set(channel, next))),
      api.onChannelEmotesChanged(mine(({ catalog }) => setEmotes(catalog)))
    ]

    void api
      .joinChannelChat(channel)
      .then((r) => {
        if (cancelled) return
        if (!r.ok || !r.data) {
          setJoinError(r.error ?? 'Could not join chat')
          channelStatusStore.set(channel, 'disconnected')
          return
        }
        const snap = r.data
        setMessages((prev) => mergeChannelSnapshot(prev, snap.messages))
        setEmotes(snap.emotes)
        channelStatusStore.set(channel, snap.status)
      })
      .catch((err) => {
        if (cancelled) return
        setJoinError(err instanceof Error ? err.message : String(err))
        channelStatusStore.set(channel, 'disconnected')
      })

    return () => {
      cancelled = true
      for (const off of unsubs) off()
      channelStatusStore.set(channel, null)
      void api.leaveChannelChat(channel).catch(() => {})
    }
  }, [channel])

  const signedIn = auth.mode === 'live' && auth.status === 'connected'

  const sendMessage = React.useCallback(
    (text: string, replyParentMessageId?: string) =>
      window.stagehand.twitch.sendChannelChat(channel, text, replyParentMessageId),
    [channel]
  )

  // Viewer cards open scoped to this creator's room (Twitch popout), never ours.
  const onOpenUser = React.useCallback(
    (msg: ChatMessage) => {
      const url = viewerCardUrlFor(auth, msg.userName, channel)
      if (url) {
        void window.stagehand.apps
          .popoutViewerCard(url, `@${msg.userName} · #${channel}`)
          .catch((err) => toast.error('Could not open viewer card', err instanceof Error ? err.message : String(err)))
        return
      }
      openUserCard({
        userId: msg.userId,
        userName: msg.userName,
        userDisplayName: msg.userDisplayName,
        color: msg.color,
        isBroadcaster: msg.isBroadcaster
      })
    },
    [auth, channel, openUserCard]
  )

  const empty = joinError ? (
    <ChatNotice>Could not join #{channel}. {joinError}</ChatNotice>
  ) : (
    <ChatNotice>
      {tone === 'connecting' ? `Joining #${channel}…` : tone === 'offline' ? 'Chat offline.' : 'Waiting for messages…'}
    </ChatNotice>
  )

  return (
    <ChatView
      label={`Twitch chat · #${channel}`}
      messages={messages}
      emoteMap={emoteMap}
      channel={channel}
      viewerLogin={auth.mode === 'live' && auth.status === 'connected' ? auth.broadcaster?.login : undefined}
      readOnly={!signedIn}
      canModerate={false}
      placeholder={`Message #${channel}`}
      empty={empty}
      sessionExpired={auth.mode === 'live' && auth.status === 'error'}
      sessionError={auth.error}
      sendMessage={sendMessage}
      onOpenUser={onOpenUser}
    />
  )
}
