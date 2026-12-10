import * as React from 'react'
import { IconAdjustmentsHorizontal, IconMessagePlus, IconMinus, IconPlus } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { connectionView, TONE_DOT, type ConnectionTone } from '@/lib/connection'
import { channelChatPanelId } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import {
  CHAT_FONT_SIZES,
  DEFAULT_CHAT_FONT_SIZE,
  DEFAULT_EMOTE_PROVIDERS,
  DEFAULT_SHOW_CHAT_TIMESTAMPS,
  EMOTE_PROVIDER_PREF,
  useShell,
  type EmoteProviderPrefs
} from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Switch } from '@/components/ui/switch'
import { ChatHighlightSettings } from '@/components/chat/chat-highlight-settings'
import { ChatLinkSettings } from '@/components/chat/chat-link-settings'
import { isValidTwitchLogin, normalizeTwitchLogin } from '@shared/twitch'
import type { ChatConnectionStatus, EmoteCatalog, ThirdPartyEmoteProvider } from '@shared/types'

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
export function enabledProviderList(prefs: EmoteProviderPrefs): ThirdPartyEmoteProvider[] {
  return EMOTE_PROVIDER_ROWS.map((r) => r.id).filter((id) => prefs[EMOTE_PROVIDER_PREF[id]])
}

export function DisplaySettings({ catalog }: { catalog?: EmoteCatalog }) {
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

function statusLabel(tone: ConnectionTone, channel: string): string {
  if (tone === 'demo') return 'Demo'
  if (tone === 'connecting') return channel ? `Connecting #${channel}…` : 'Connecting…'
  if (tone === 'live') return channel ? `#${channel}` : 'Chat'
  return channel ? 'Offline' : 'Chat'
}

export function toneOf(status: ChatConnectionStatus | undefined): ConnectionTone {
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
export const channelStatusStore = (() => {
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

export function useChannelStatus(channel: string): ChatConnectionStatus | undefined {
  return React.useSyncExternalStore(channelStatusStore.subscribe, () => channelStatusStore.get(channel))
}

/** Emote catalog of every mounted creator chat tab, so its header settings can show loaded counts. */
export const channelEmoteStore = (() => {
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

export function useChannelEmotes(channel: string): EmoteCatalog | undefined {
  return React.useSyncExternalStore(channelEmoteStore.subscribe, () => channelEmoteStore.get(channel))
}

const HEADER_ICON_BTN =
  'flex size-6 items-center justify-center rounded-[5px] text-muted-foreground transition-colors outline-none hover:bg-[#1f1f1d] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:bg-[#1f1f1d] data-popup-open:text-foreground'

export function AddCreatorChatButton() {
  const { openPanel } = useLayout()
  const [open, setOpen] = React.useState(false)
  const [value, setValue] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  const clean = normalizeTwitchLogin(value)
  const valid = isValidTwitchLogin(clean)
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
