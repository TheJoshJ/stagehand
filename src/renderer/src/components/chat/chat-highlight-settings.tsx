import * as React from 'react'
import { IconPlus, IconX } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import {
  clampOpacity,
  DEFAULT_CHAT_HIGHLIGHT_RULES,
  DEFAULT_HIGHLIGHT_OPACITY,
  DEFAULT_MESSAGES_THRESHOLD,
  HIGHLIGHT_CONDITIONS,
  HIGHLIGHT_OPACITY_MAX,
  HIGHLIGHT_OPACITY_MIN,
  HIGHLIGHT_SWATCHES,
  hexToRgba,
  newRuleId,
  ruleLabel,
  type ChatHighlightRule,
  type HighlightConditionType
} from '@/lib/chat-highlights'
import { useShell } from '@/state/dashboard'
import { Switch } from '@/components/ui/switch'

const INLINE_INPUT =
  'h-5 rounded-[4px] border border-[#363634] bg-[#141413] px-1 text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground/50 hover:border-[#4a4945] focus-visible:border-[#5a5955] focus-visible:ring-1 focus-visible:ring-ring/40'

const MAX_THRESHOLD = 100000

function parseThreshold(raw: string): number | null {
  if (raw.trim() === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(MAX_THRESHOLD, Math.round(n)))
}

/** Number input that can be cleared while focused; empty/invalid commits 0 on blur. */
function ThresholdInput({
  value,
  onCommit,
  className
}: {
  value: number
  onCommit: (n: number) => void
  className?: string
}) {
  const [text, setText] = React.useState(String(value))
  const focused = React.useRef(false)
  React.useEffect(() => {
    if (!focused.current) setText(String(value))
  }, [value])
  return (
    <input
      type="number"
      min={0}
      max={MAX_THRESHOLD}
      value={text}
      onFocus={() => {
        focused.current = true
      }}
      onChange={(e) => {
        setText(e.target.value)
        const n = parseThreshold(e.target.value)
        if (n !== null) onCommit(n)
      }}
      onBlur={() => {
        focused.current = false
        const n = parseThreshold(text) ?? 0
        setText(String(n))
        onCommit(n)
      }}
      aria-label="Message threshold"
      className={className}
    />
  )
}

function Swatch({
  color,
  opacity,
  active,
  onClick,
  label
}: {
  color: string
  opacity?: number
  active?: boolean
  onClick: () => void
  label: string
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'size-4 shrink-0 rounded-[3px] outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring/60',
        active ? 'ring-1 ring-foreground/80 ring-offset-1 ring-offset-[#1f1f1d]' : 'hover:ring-1 hover:ring-foreground/40'
      )}
      style={
        opacity === undefined
          ? { background: color }
          : { background: hexToRgba(color, Math.min(1, opacity * 2.4)), boxShadow: `inset 2px 0 0 ${color}` }
      }
    />
  )
}

function ColorEditor({
  color,
  opacity,
  onChange
}: {
  color: string
  opacity?: number
  onChange: (patch: { color?: string; opacity?: number }) => void
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1">
        {HIGHLIGHT_SWATCHES.map((c) => (
          <Swatch key={c} color={c} label={c} active={c.toLowerCase() === color.toLowerCase()} onClick={() => onChange({ color: c })} />
        ))}
        <label
          title="Custom color"
          className="relative ml-auto flex size-4 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-[3px] border border-dashed border-[#5a5955] text-[10px] text-muted-foreground hover:border-foreground/60 hover:text-foreground"
        >
          +
          <input
            type="color"
            value={color}
            onChange={(e) => onChange({ color: e.target.value })}
            className="absolute inset-0 cursor-pointer opacity-0"
            aria-label="Custom color"
          />
        </label>
      </div>
      {opacity !== undefined && (
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={HIGHLIGHT_OPACITY_MIN}
            max={HIGHLIGHT_OPACITY_MAX}
            step={0.01}
            value={opacity}
            onChange={(e) => onChange({ opacity: clampOpacity(Number(e.target.value)) })}
            aria-label="Background strength"
            className="h-1 min-w-0 flex-1 cursor-pointer"
            style={{ accentColor: color }}
          />
          <span className="w-7 text-right text-[10.5px] text-muted-foreground tabular-nums">{Math.round(opacity * 100)}%</span>
        </div>
      )}
    </div>
  )
}

function RuleRow({
  rule,
  expanded,
  onToggleExpand,
  onChange,
  onDelete
}: {
  rule: ChatHighlightRule
  expanded: boolean
  onToggleExpand: () => void
  onChange: (patch: Partial<ChatHighlightRule>) => void
  onDelete: () => void
}) {
  let body: React.ReactNode
  if (rule.condition === 'messages_under') {
    const value = rule.threshold ?? DEFAULT_MESSAGES_THRESHOLD
    body = (
      <span className="flex items-center gap-1">
        First
        <ThresholdInput
          value={value}
          onCommit={(n) => onChange({ threshold: n, label: ruleLabel('messages_under', n) })}
          className={cn(INLINE_INPUT, 'w-12 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none')}
        />
        msgs
      </span>
    )
  } else if (rule.condition === 'keyword') {
    body = (
      <input
        value={rule.keywords ?? ''}
        onChange={(e) => onChange({ keywords: e.target.value, label: ruleLabel('keyword', undefined, e.target.value) })}
        placeholder="word, another"
        aria-label="Keywords (comma-separated)"
        className={cn(INLINE_INPUT, 'w-full min-w-0')}
      />
    )
  } else {
    body = <span className="truncate">{rule.label}</span>
  }

  return (
    <li className={cn('group/rule rounded-[5px] px-1.5 py-1', expanded && 'bg-[#181817]')}>
      <div className="flex min-w-0 items-center gap-2">
        <Switch
          size="sm"
          checked={rule.enabled}
          onCheckedChange={(v) => onChange({ enabled: v })}
          aria-label={`${rule.label} highlight`}
        />
        <Swatch
          color={rule.color}
          opacity={rule.opacity}
          active={expanded}
          onClick={onToggleExpand}
          label={expanded ? 'Close color picker' : 'Change color'}
        />
        <div className={cn('flex min-w-0 flex-1 items-center text-[12px]', rule.enabled ? 'text-foreground/90' : 'text-muted-foreground')}>
          {body}
        </div>
        <button
          type="button"
          aria-label={`Remove ${rule.label}`}
          title="Remove rule"
          onClick={onDelete}
          className="flex size-5 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground/0 transition-colors outline-none group-hover/rule:text-muted-foreground hover:bg-[#2a2a28] hover:text-foreground focus-visible:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
        >
          <IconX className="size-3" />
        </button>
      </div>
      {expanded && (
        <div className="mt-1.5 pb-0.5 pl-9">
          <ColorEditor color={rule.color} opacity={rule.opacity} onChange={onChange} />
        </div>
      )}
    </li>
  )
}

function AddRuleForm({ onAdd, usedColors }: { onAdd: (rule: ChatHighlightRule) => void; usedColors: Set<string> }) {
  const [condition, setCondition] = React.useState<HighlightConditionType>('keyword')
  const [threshold, setThreshold] = React.useState(DEFAULT_MESSAGES_THRESHOLD)
  const [keywords, setKeywords] = React.useState('')
  const pickColor = React.useCallback(
    () => HIGHLIGHT_SWATCHES.find((c) => !usedColors.has(c.toLowerCase())) ?? HIGHLIGHT_SWATCHES[6],
    [usedColors]
  )
  const [color, setColor] = React.useState<string>(pickColor)
  const [picking, setPicking] = React.useState(false)

  const needsKeywords = condition === 'keyword'
  const canAdd = !needsKeywords || keywords.trim().length > 0

  const add = () => {
    if (!canAdd) return
    onAdd({
      id: newRuleId(),
      label: ruleLabel(condition, threshold, keywords),
      enabled: true,
      condition,
      threshold: condition === 'messages_under' ? threshold : undefined,
      keywords: needsKeywords ? keywords.trim() : undefined,
      color,
      opacity: DEFAULT_HIGHLIGHT_OPACITY
    })
    setKeywords('')
    setPicking(false)
    setColor(pickColor())
  }

  return (
    <form
      className="space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault()
        add()
      }}
    >
      <div className="flex items-center gap-1.5">
        <select
          value={condition}
          onChange={(e) => setCondition(e.target.value as HighlightConditionType)}
          aria-label="Condition"
          className="h-6 min-w-0 flex-1 rounded-[4px] border border-[#363634] bg-[#141413] px-1 text-[11.5px] text-foreground [color-scheme:dark] outline-none hover:border-[#4a4945] focus-visible:ring-1 focus-visible:ring-ring/40"
        >
          {HIGHLIGHT_CONDITIONS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
        {condition === 'messages_under' && (
          <ThresholdInput
            value={threshold}
            onCommit={setThreshold}
            className={cn(INLINE_INPUT, 'h-6 w-12 tabular-nums')}
          />
        )}
        <Swatch color={color} active={picking} onClick={() => setPicking((v) => !v)} label="Rule color" />
        <button
          type="submit"
          disabled={!canAdd}
          className="flex h-6 shrink-0 items-center gap-0.5 rounded-[4px] px-1.5 text-[11.5px] text-foreground/85 transition-colors outline-none hover:bg-[#2a2a28] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          <IconPlus className="size-3" />
          Add
        </button>
      </div>
      {needsKeywords && (
        <input
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
          placeholder="Keywords, comma-separated"
          aria-label="Keywords"
          className={cn(INLINE_INPUT, 'h-6 w-full')}
        />
      )}
      {picking && <ColorEditor color={color} onChange={(p) => p.color && setColor(p.color)} />}
    </form>
  )
}

function rulesEqualDefaults(rules: ChatHighlightRule[]): boolean {
  return JSON.stringify(rules) === JSON.stringify(DEFAULT_CHAT_HIGHLIGHT_RULES)
}

/** Highlights tab of the chat settings popover. */
export function ChatHighlightSettings() {
  const { chatHighlightRules: rules, setChatHighlightRules, resetChatHighlightRules } = useShell()
  const [expandedId, setExpandedId] = React.useState<string | null>(null)

  const update = (id: string, patch: Partial<ChatHighlightRule>) =>
    setChatHighlightRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const remove = (id: string) => setChatHighlightRules((prev) => prev.filter((r) => r.id !== id))
  const usedColors = React.useMemo(() => new Set(rules.map((r) => r.color.toLowerCase())), [rules])

  return (
    <div className="flex flex-col">
      <p className="px-3 pt-2 pb-1 text-[11px] leading-snug text-muted-foreground/80">
        First matching rule wins, top to bottom.
      </p>
      {rules.length === 0 ? (
        <p className="px-3 py-3 text-[11.5px] text-muted-foreground">No rules.</p>
      ) : (
        <ul className="max-h-[260px] space-y-px overflow-y-auto px-1.5 pb-1.5">
          {rules.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              expanded={expandedId === rule.id}
              onToggleExpand={() => setExpandedId((cur) => (cur === rule.id ? null : rule.id))}
              onChange={(patch) => update(rule.id, patch)}
              onDelete={() => remove(rule.id)}
            />
          ))}
        </ul>
      )}
      <div className="border-t border-[#2e2e2c] px-3 py-2">
        <AddRuleForm onAdd={(r) => setChatHighlightRules((prev) => [...prev, r])} usedColors={usedColors} />
      </div>
      <div className="flex justify-end border-t border-[#2e2e2c] px-2 py-1">
        <button
          type="button"
          disabled={rulesEqualDefaults(rules)}
          onClick={() => {
            setExpandedId(null)
            resetChatHighlightRules()
          }}
          className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          Reset
        </button>
      </div>
    </div>
  )
}
