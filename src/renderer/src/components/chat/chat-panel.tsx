import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconArrowDown,
  IconBrandTwitch,
  IconMessagePlus,
  IconMinus,
  IconPlus,
  IconSend,
  IconX
} from '@tabler/icons-react'
import { useVirtualizer } from '@tanstack/react-virtual'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { connectionView, TONE_DOT, type ConnectionTone } from '@/lib/connection'
import { channelChatPanelId } from '@/lib/layout-tree'
import { viewerCardUrlFor } from '@/lib/viewer-card'
import {
  CHAT_FONT_SIZES,
  DEFAULT_CHAT_FONT_SIZE,
  DEFAULT_SHOW_CHAT_TIMESTAMPS,
  EMPTY_EMOTE_CATALOG,
  useDashboard,
  useShell
} from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import {
  DEFAULT_EMOTE_PROVIDERS,
  EMOTE_PROVIDER_PREF,
  resolveEnabledEmotes,
  type EmoteProviderPrefs
} from '@/state/shell'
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
import { CHAT_SLASH_COMMANDS, type SlashCommandSpec } from '@shared/slashCommands'
import type {
  ActionResult,
  ChatConnectionStatus,
  ChatMessage,
  EmoteCatalog,
  EmoteInfo,
  ThirdPartyEmoteProvider
} from '@shared/types'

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

const EMOTE_PROVIDER_ROWS: ReadonlyArray<{ id: ThirdPartyEmoteProvider; label: string }> = [
  { id: '7tv', label: '7TV' },
  { id: 'bttv', label: 'BTTV' },
  { id: 'ffz', label: 'FFZ' }
]

/** Loaded emotes per provider (per-provider maps when present, else the merged map). */
function providerCount(catalog: EmoteCatalog | undefined, provider: ThirdPartyEmoteProvider): number {
  if (!catalog) return 0
  const own = catalog.byProvider?.[provider]
  if (own) return Object.keys(own).length
  let n = 0
  for (const e of Object.values(catalog.emotes)) if (e.provider === provider) n++
  return n
}

/** Enabled third-party providers, in picker order. */
function enabledProviderList(prefs: EmoteProviderPrefs): ThirdPartyEmoteProvider[] {
  return EMOTE_PROVIDER_ROWS.map((r) => r.id).filter((id) => prefs[EMOTE_PROVIDER_PREF[id]])
}

function DisplaySettings({ catalog }: { catalog?: EmoteCatalog }) {
  const {
    chatFontSize,
    setChatFontSize,
    showChatTimestamps,
    setShowChatTimestamps,
    emoteProviders,
    setEmoteProvider
  } = useShell()
  const sizes = CHAT_FONT_SIZES as readonly number[]
  const idx = Math.max(0, sizes.indexOf(chatFontSize))
  const step = (d: number) => setChatFontSize(sizes[Math.min(sizes.length - 1, Math.max(0, idx + d))])
  const providerKeys = Object.keys(DEFAULT_EMOTE_PROVIDERS) as (keyof EmoteProviderPrefs)[]
  const isDefault =
    chatFontSize === DEFAULT_CHAT_FONT_SIZE &&
    showChatTimestamps === DEFAULT_SHOW_CHAT_TIMESTAMPS &&
    providerKeys.every((k) => emoteProviders[k] === DEFAULT_EMOTE_PROVIDERS[k])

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
      <div role="group" aria-label="Emotes" className="-mx-3 space-y-2 border-t border-[#2e2e2c] px-3 pt-2.5">
        <span className="block text-[11px] font-medium text-foreground/85 select-none">Emotes</span>
        {EMOTE_PROVIDER_ROWS.map(({ id, label }) => {
          const key = EMOTE_PROVIDER_PREF[id]
          const count = providerCount(catalog, id)
          return (
            <label key={id} className="flex cursor-pointer items-center justify-between gap-2 select-none">
              <span className="flex items-baseline gap-1.5 text-[11px] text-muted-foreground">
                {label}
                {count > 0 && <span className="text-[10.5px] text-muted-foreground/55 tabular-nums">{count}</span>}
              </span>
              <Switch
                size="sm"
                checked={emoteProviders[key]}
                onCheckedChange={(v) => setEmoteProvider(key, v)}
                aria-label={`Show ${label} emotes`}
              />
            </label>
          )
        })}
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={isDefault}
          onClick={() => {
            setChatFontSize(DEFAULT_CHAT_FONT_SIZE)
            setShowChatTimestamps(DEFAULT_SHOW_CHAT_TIMESTAMPS)
            for (const k of providerKeys) setEmoteProvider(k, DEFAULT_EMOTE_PROVIDERS[k])
          }}
          className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          Reset
        </button>
      </div>
    </div>
  )
}

/** `catalog`: the emote catalog of the chat this control belongs to (drives the loaded counts). */
export function ChatSettingsControl({ catalog }: { catalog?: EmoteCatalog } = {}) {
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
        {tab === 'display' ? <DisplaySettings catalog={catalog} /> : tab === 'highlights' ? <ChatHighlightSettings /> : <ChatLinkSettings />}
      </PopoverContent>
    </Popover>
  )
}

/* ------------------------------------------------------------------ */
/* Connection status                                                   */
/* ------------------------------------------------------------------ */

function statusLabel(tone: ConnectionTone, channel: string): string {
  if (tone === 'demo') return 'Demo'
  if (tone === 'connecting') return channel ? `Connecting #${channel}…` : 'Connecting…'
  if (tone === 'live') return channel ? `#${channel}` : 'Chat'
  return channel ? 'Offline' : 'Chat'
}

function toneOf(status: ChatConnectionStatus | undefined): ConnectionTone {
  switch (status) {
    case 'live-readonly':
    case 'live-authenticated':
      return 'live'
    case 'connecting':
    case undefined:
      return 'connecting'
    case 'demo':
      return 'demo'
    default:
      return 'offline'
  }
}

/**
 * Connection status of every mounted creator chat tab, keyed by channel. The
 * tab body (`ChannelChatPanel`) owns the subscription and writes here so the
 * dock header (a sibling component) can show the same status dot.
 */
const channelStatusStore = (() => {
  const statuses = new Map<string, ChatConnectionStatus>()
  const listeners = new Set<() => void>()
  return {
    get: (channel: string) => statuses.get(channel),
    set(channel: string, status: ChatConnectionStatus | null) {
      if (status === null) statuses.delete(channel)
      else if (statuses.get(channel) !== status) statuses.set(channel, status)
      else return
      for (const l of listeners) l()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
})()

function useChannelStatus(channel: string): ChatConnectionStatus | undefined {
  return React.useSyncExternalStore(channelStatusStore.subscribe, () => channelStatusStore.get(channel))
}

/** Emote catalog of every mounted creator chat tab, so its header settings can show loaded counts. */
const channelEmoteStore = (() => {
  const catalogs = new Map<string, EmoteCatalog>()
  const listeners = new Set<() => void>()
  return {
    get: (channel: string) => catalogs.get(channel),
    set(channel: string, catalog: EmoteCatalog | null) {
      if (catalog === null) {
        if (!catalogs.delete(channel)) return
      } else if (catalogs.get(channel) !== catalog) catalogs.set(channel, catalog)
      else return
      for (const l of listeners) l()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
})()

function useChannelEmotes(channel: string): EmoteCatalog | undefined {
  return React.useSyncExternalStore(channelEmoteStore.subscribe, () => channelEmoteStore.get(channel))
}

/* ------------------------------------------------------------------ */
/* Open creator chat                                                   */
/* ------------------------------------------------------------------ */

const CHANNEL_LOGIN_RE = /^[a-z0-9_]{1,25}$/i

/** `@TheRsGuy` / `#thersguy` / ` thersguy ` → `thersguy`. */
function cleanChannelLogin(value: string): string {
  return value.trim().replace(/^[@#]/, '').toLowerCase()
}

function isValidChannelLogin(value: string): boolean {
  return CHANNEL_LOGIN_RE.test(value)
}

const HEADER_ICON_BTN =
  'flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors outline-none hover:bg-[#1f1f1d] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:bg-[#1f1f1d] data-popup-open:text-foreground'

/** Header button: opens another creator's chat (e.g. `#thersguy`) as its own dock tab. */
export function AddCreatorChatButton() {
  const { openPanel } = useLayout()
  const [open, setOpen] = React.useState(false)
  const [value, setValue] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  const clean = cleanChannelLogin(value)
  const valid = isValidChannelLogin(clean)
  const showError = value.trim().length > 0 && !valid

  const submit = () => {
    if (!valid) return
    openPanel(channelChatPanelId(clean))
    setOpen(false)
    setValue('')
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) setValue('')
      }}
    >
      <PopoverTrigger aria-label="Open creator chat" data-tooltip-title="Open creator chat" className={HEADER_ICON_BTN}>
        <IconMessagePlus className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent align="end" initialFocus={inputRef} className="w-64 rounded-[6px] border-[#2e2e2c] bg-[#151514] p-2.5">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <label htmlFor="open-creator-chat" className="text-[11px] font-medium text-foreground/85 select-none">
            Open creator chat
          </label>
          <div className="flex gap-1.5">
            <div className="relative min-w-0 flex-1">
              <span className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-[11.5px] text-muted-foreground/60">
                #
              </span>
              <input
                ref={inputRef}
                id="open-creator-chat"
                value={value}
                maxLength={27}
                onChange={(e) => setValue(e.target.value.replace(/\s/g, ''))}
                placeholder="Channel name"
                aria-label="Channel name"
                aria-invalid={showError || undefined}
                autoComplete="off"
                spellCheck={false}
                className="h-7 w-full rounded-[5px] border border-[#2e2e2c] bg-[#0c0c0b] pr-2 pl-5 text-[12px] text-foreground transition-[border-color,box-shadow] outline-none placeholder:text-muted-foreground/50 hover:border-[#363634] focus-visible:border-[#8a8880] focus-visible:ring-1 focus-visible:ring-[#8a8880]/40 aria-invalid:border-[#7a3a36]"
              />
            </div>
            <Button type="submit" size="xs" disabled={!valid} className="h-7 px-2.5">
              Open
            </Button>
          </div>
          {showError && (
            <p className="text-[10.5px] text-muted-foreground/70">Letters, numbers and underscores only (max 25).</p>
          )}
        </form>
      </PopoverContent>
    </Popover>
  )
}

/** Right-side dock header controls for Chat: connection status + creator chat + settings. */
export function ChatHeaderActions() {
  const { auth, emotes } = useDashboard()
  const conn = connectionView(auth)
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 pr-1 text-[11px] text-muted-foreground">
        <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[conn.tone])} />
        <span className="truncate">{statusLabel(conn.tone, conn.channel)}</span>
      </span>
      <AddCreatorChatButton />
      <ChatSettingsControl catalog={emotes} />
    </>
  )
}

/** Header controls for a `#creator` chat tab. */
export function ChannelChatHeaderActions({ channel }: { channel: string }) {
  const tone = toneOf(useChannelStatus(channel))
  const emotes = useChannelEmotes(channel)
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 pr-1 text-[11px] text-muted-foreground">
        <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[tone])} />
        <span className="truncate">{statusLabel(tone, channel)}</span>
      </span>
      <AddCreatorChatButton />
      <ChatSettingsControl catalog={emotes} />
    </>
  )
}

/* ------------------------------------------------------------------ */
/* Notices                                                             */
/* ------------------------------------------------------------------ */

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

function ChatNotice({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

/* ------------------------------------------------------------------ */
/* Shared chat view                                                    */
/* ------------------------------------------------------------------ */

const MAX_SLASH_SUGGESTIONS = 8

/** `/sh` → the slash command query `sh`; null when the draft is not a bare `/command` token. */
function slashCommandQuery(draft: string): string | null {
  return /^\/\S*$/.test(draft) ? draft.slice(1).toLowerCase() : null
}

/** Prefix matches first (list order), then substring matches. */
function suggestSlashCommands(
  query: string,
  commands: readonly SlashCommandSpec[] = CHAT_SLASH_COMMANDS,
  limit = MAX_SLASH_SUGGESTIONS
): SlashCommandSpec[] {
  const q = query.toLowerCase()
  const prefix = commands.filter((c) => c.name.startsWith(q))
  const contains = q ? commands.filter((c) => !c.name.startsWith(q) && c.name.includes(q)) : []
  return [...prefix, ...contains].slice(0, limit)
}

function SlashCommandList({
  id,
  commands,
  activeIndex,
  onHover,
  onPick
}: {
  id: string
  commands: readonly SlashCommandSpec[]
  activeIndex: number
  onHover: (index: number) => void
  onPick: (cmd: SlashCommandSpec) => void
}) {
  const listRef = React.useRef<HTMLDivElement>(null)

  React.useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  return (
    <div
      ref={listRef}
      id={id}
      role="listbox"
      aria-label="Chat commands"
      className="absolute right-2 bottom-full left-2 z-30 mb-1 max-h-60 overflow-y-auto rounded-md border border-[#3a3a38] bg-[#161615] p-1 shadow-2xl select-none animate-in fade-in-0 slide-in-from-bottom-1"
    >
      {commands.map((cmd, i) => (
        <div
          key={cmd.name}
          id={`${id}-${i}`}
          data-index={i}
          role="option"
          aria-selected={i === activeIndex}
          onMouseDown={(e) => {
            // Keep focus (and the caret) in the composer.
            e.preventDefault()
            onPick(cmd)
          }}
          onMouseMove={() => i !== activeIndex && onHover(i)}
          className={cn(
            'flex h-7 cursor-pointer items-center gap-2 rounded-[5px] px-2 text-[12px]',
            i === activeIndex ? 'bg-[#2a2927]' : ''
          )}
        >
          <span className="shrink-0 font-semibold text-[#faf9f5]">/{cmd.name}</span>
          {cmd.usage && (
            <span className="min-w-0 shrink truncate font-mono text-[10.5px] text-muted-foreground/70">{cmd.usage}</span>
          )}
          <span
            className={cn(
              'ml-auto min-w-0 shrink-[2] truncate pl-2 text-right text-[11px]',
              i === activeIndex ? 'text-muted-foreground' : 'text-muted-foreground/60'
            )}
          >
            {cmd.description}
          </span>
        </div>
      ))}
    </div>
  )
}

interface ChatViewProps {
  /** Accessible name of the chat region. */
  label: string
  messages: ChatMessage[]
  emoteMap: Record<string, EmoteInfo>
  /** Room login: drives "Mentions channel" highlights and the read-only footer. */
  channel: string
  /** No composer, reply or moderation tools (anonymous / demo watching). */
  readOnly: boolean
  /** Your own room: drag-to-moderate + delete. Off for other creators' rooms. */
  canModerate: boolean
  placeholder: string
  /** Shown while `messages` is empty. */
  empty: React.ReactNode
  /** Live session expired: show the Reconnect banner above the composer. */
  sessionExpired: boolean
  sessionError?: string
  sendMessage: (text: string, replyParentMessageId?: string) => Promise<ActionResult>
  onOpenUser: (msg: ChatMessage) => void
  /** Optimistically marks a message deleted after a successful mod delete. */
  onMessageDeleted?: (messageId: string) => void
}

/** Chat log + composer shared by primary `Chat` and every `#creator` tab. */
function ChatView({
  label,
  messages: chat,
  emoteMap,
  channel,
  readOnly,
  canModerate,
  placeholder,
  empty,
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
    <div ref={rootRef} aria-label={label} className="relative flex min-h-0 flex-1 flex-col bg-[#0b0b0b]">
      <div
        ref={logWrapRef}
        className={cn(
          'relative min-h-0 flex-1',
          // Rows always offer drag-to-moderate when writable; hide it outside our own room.
          !canModerate && '[&_button[aria-label^=Moderate]]:hidden!'
        )}
      >
        <div
          ref={scrollRef}
          onScroll={onScroll}
          className="absolute inset-0 overflow-y-auto [overflow-anchor:none]"
          style={{ fontSize: chatFontSize }}
          role="log"
          aria-live="off"
        >
          {chat.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">{empty}</div>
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
                      highlight={matchChatHighlight(msg, chatHighlightRules, channel)}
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

      {sessionExpired && <SessionExpiredBanner error={sessionError} />}

      {/* Composer */}
      {readOnly ? (
        <div className="flex h-9 shrink-0 items-center gap-1.5 border-t border-border bg-[#0d0d0d] px-3 text-[11.5px] text-muted-foreground/75">
          <span className="min-w-0 truncate">{channel ? `Read-only · #${channel}` : 'Read-only'}</span>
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
              placeholder={placeholder}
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

/* ------------------------------------------------------------------ */
/* Primary chat (your own channel)                                     */
/* ------------------------------------------------------------------ */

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
      readOnly={readOnly}
      canModerate
      placeholder={`Message as ${senderName}…`}
      empty={empty}
      sessionExpired={auth.mode === 'live' && auth.status === 'error'}
      sessionError={auth.error}
      sendMessage={sendPrimary}
      onOpenUser={onOpenUser}
      onMessageDeleted={markChatDeleted}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Creator chat (`chat:<channel>` tabs)                                */
/* ------------------------------------------------------------------ */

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
      readOnly={!signedIn}
      canModerate={false}
      placeholder={`Chat in #${channel}…`}
      empty={empty}
      sessionExpired={auth.mode === 'live' && auth.status === 'error'}
      sessionError={auth.error}
      sendMessage={sendMessage}
      onOpenUser={onOpenUser}
    />
  )
}
