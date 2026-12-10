import * as React from 'react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { Card, CardHeader } from '@/components/ui/panel'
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
      <SelectTrigger size="sm" className="h-6 w-[64px] px-2 text-[11px]" aria-label={label}>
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

function ModePill({
  label,
  checked,
  pending,
  disabled,
  onToggle
}: {
  label: string
  checked: boolean
  pending: boolean
  disabled: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'flex h-7 items-center justify-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:opacity-60',
        checked
          ? 'border-primary/50 bg-primary/14 text-foreground'
          : 'border-border bg-[#141414] text-muted-foreground hover:border-[#3a3a38] hover:text-foreground'
      )}
    >
      <span
        className={cn(
          'size-1.5 shrink-0 rounded-full transition-colors',
          pending ? 'animate-pulse bg-amber-300' : checked ? 'bg-primary' : 'bg-[#4a4945]'
        )}
      />
      {label}
    </button>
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

  const modes: Array<{ key: keyof ChatSettings; label: string; checked: boolean; change: (v: boolean) => Partial<ChatSettings> }> = [
    { key: 'slowMode', label: 'Slow', checked: s.slowMode, change: (v) => ({ slowMode: v, slowModeWaitTime: s.slowModeWaitTime || 30 }) },
    { key: 'followerMode', label: 'Followers', checked: s.followerMode, change: (v) => ({ followerMode: v, followerModeDuration: s.followerModeDuration }) },
    { key: 'subscriberMode', label: 'Sub-only', checked: s.subscriberMode, change: (v) => ({ subscriberMode: v }) },
    { key: 'emoteMode', label: 'Emote-only', checked: s.emoteMode, change: (v) => ({ emoteMode: v }) },
    { key: 'uniqueChatMode', label: 'Unique', checked: s.uniqueChatMode, change: (v) => ({ uniqueChatMode: v }) }
  ]

  return (
    <Card>
      <CardHeader
        title="Chat Modes"
        actions={
          activeCount ? (
            <span className="text-[10.5px] text-muted-foreground tabular-nums">{activeCount} on</span>
          ) : null
        }
      />
      <div className="flex flex-col gap-2 p-2.5">
        <div className="grid grid-cols-3 gap-1.5">
          {modes.map((m) => (
            <ModePill
              key={m.key}
              label={m.label}
              checked={m.checked}
              pending={pending === m.key}
              disabled={busy}
              onToggle={() => void patch(m.key, m.change(!m.checked), `${m.label} ${m.checked ? 'off' : 'on'}`)}
            />
          ))}
        </div>
        {(s.slowMode || s.followerMode) && (
          <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
            {s.slowMode && (
              <span className="flex items-center gap-1.5">
                Slow
                <DurationSelect
                  label="Slow mode wait time"
                  value={s.slowModeWaitTime || 30}
                  options={SLOW_OPTIONS}
                  disabled={busy}
                  onChange={(v) => void patch('slowModeWaitTime', { slowMode: true, slowModeWaitTime: v }, `Slow mode ${v}s`)}
                />
              </span>
            )}
            {s.followerMode && (
              <span className="flex items-center gap-1.5">
                Follow age
                <DurationSelect
                  label="Minimum follow age"
                  value={s.followerModeDuration}
                  options={FOLLOWER_OPTIONS}
                  disabled={busy}
                  onChange={(v) =>
                    void patch('followerModeDuration', { followerMode: true, followerModeDuration: v }, 'Follower age updated')
                  }
                />
              </span>
            )}
          </div>
        )}
      </div>
    </Card>
  )
}
