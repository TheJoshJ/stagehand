import * as React from 'react'

import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Section } from '@/components/ui/panel'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ChatSettings } from '@shared/types'

const SLOW_OPTIONS = [3, 5, 10, 20, 30, 60, 120].map((s) => ({
  value: s,
  label: s < 60 ? `${s}s` : `${s / 60}m`
}))

const FOLLOWER_OPTIONS = [
  { value: 0, label: 'Any' },
  { value: 10, label: '10m' },
  { value: 30, label: '30m' },
  { value: 60, label: '1h' },
  { value: 1440, label: '1d' },
  { value: 10080, label: '1w' },
  { value: 43200, label: '1mo' }
]

function DurationSelect({
  value,
  options,
  disabled,
  onChange,
  label
}: {
  value: number
  options: Array<{ value: number; label: string }>
  disabled?: boolean
  onChange: (value: number) => void
  label: string
}) {
  const items = options.some((o) => o.value === value)
    ? options
    : [...options, { value, label: `${value}` }].sort((a, b) => a.value - b.value)
  return (
    <Select<number>
      value={value}
      onValueChange={(v) => v !== null && onChange(v)}
      items={items}
      disabled={disabled}
    >
      <SelectTrigger size="sm" className="w-[72px]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {items.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ChatModesCard() {
  const { chatSettings, setChatSettings } = useDashboard()
  const [pending, setPending] = React.useState<keyof ChatSettings | null>(null)

  const patch = async (key: keyof ChatSettings, change: Partial<ChatSettings>, label: string) => {
    const previous = chatSettings
    setChatSettings({ ...chatSettings, ...change })
    setPending(key)
    try {
      const result = await window.stagehand.twitch.updateChatSettings(change)
      if (result.ok) {
        if (result.data) setChatSettings(result.data)
        toast.success(label)
      } else {
        setChatSettings(previous)
        toast.error('Could not update chat modes', result.error)
      }
    } catch (err) {
      setChatSettings(previous)
      toast.error('Could not update chat modes', err instanceof Error ? err.message : String(err))
    } finally {
      setPending(null)
    }
  }

  const s = chatSettings
  const busy = pending !== null
  const activeCount = [s.slowMode, s.followerMode, s.subscriberMode, s.emoteMode, s.uniqueChatMode].filter(Boolean).length

  const modes: Array<{
    key: keyof ChatSettings
    label: string
    hint: string
    checked: boolean
    change: (v: boolean) => Partial<ChatSettings>
    extra?: React.ReactNode
  }> = [
    {
      key: 'slowMode',
      label: 'Slow mode',
      hint: 'Wait between messages',
      checked: s.slowMode,
      change: (v) => ({ slowMode: v, slowModeWaitTime: s.slowModeWaitTime || 30 }),
      extra: (
        <DurationSelect
          label="Slow mode wait time"
          value={s.slowModeWaitTime || 30}
          options={SLOW_OPTIONS}
          disabled={busy}
          onChange={(v) => void patch('slowModeWaitTime', { slowMode: true, slowModeWaitTime: v }, `Slow mode ${v}s`)}
        />
      )
    },
    {
      key: 'followerMode',
      label: 'Followers only',
      hint: 'Minimum follow age',
      checked: s.followerMode,
      change: (v) => ({ followerMode: v, followerModeDuration: s.followerModeDuration }),
      extra: (
        <DurationSelect
          label="Minimum follow age"
          value={s.followerModeDuration}
          options={FOLLOWER_OPTIONS}
          disabled={busy}
          onChange={(v) =>
            void patch('followerModeDuration', { followerMode: true, followerModeDuration: v }, 'Follower age updated')
          }
        />
      )
    },
    {
      key: 'subscriberMode',
      label: 'Subscribers only',
      hint: 'Subscribers, VIPs and mods',
      checked: s.subscriberMode,
      change: (v) => ({ subscriberMode: v })
    },
    { key: 'emoteMode', label: 'Emotes only', hint: 'No text messages', checked: s.emoteMode, change: (v) => ({ emoteMode: v }) },
    {
      key: 'uniqueChatMode',
      label: 'Unique chat',
      hint: 'Blocks repeated messages',
      checked: s.uniqueChatMode,
      change: (v) => ({ uniqueChatMode: v })
    }
  ]

  return (
    <Section title="Chat modes" meta={activeCount ? `${activeCount} on` : 'All off'}>
      <div className="flex flex-col">
        {modes.map((m) => (
          <div key={m.key} className="flex min-h-10 items-center gap-3 border-b group-data-roomy/pane:min-h-[50px] border-border last:border-b-0">
            <label className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 self-stretch py-2.5 group-data-roomy/pane:flex-col group-data-roomy/pane:justify-center group-data-roomy/pane:gap-0 group-data-roomy/pane:py-1.5" htmlFor={`chat-mode-${m.key}`}>
              <span className="shrink-0 text-xs font-medium text-foreground">{m.label}</span>
              <span className="hidden max-w-full truncate text-xs text-muted-foreground @[360px]:inline group-data-roomy/pane:inline">{m.hint}</span>
            </label>
            {m.checked && m.extra}
            <Switch
              id={`chat-mode-${m.key}`}
              aria-label={m.label}
              checked={m.checked}
              disabled={busy}
              className={pending === m.key ? 'animate-pulse' : undefined}
              onCheckedChange={(v) => void patch(m.key, m.change(v), `${m.label} ${v ? 'on' : 'off'}`)}
            />
          </div>
        ))}
      </div>
    </Section>
  )
}
