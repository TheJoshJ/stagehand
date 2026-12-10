import * as React from 'react'

import { cn } from '@/lib/utils'
import { CHAT_SLASH_COMMANDS, type SlashCommandSpec } from '@shared/slashCommands'

const MAX_SLASH_SUGGESTIONS = 8

/** `/sh` → the slash command query `sh`; null when the draft is not a bare `/command` token. */
export function slashCommandQuery(draft: string): string | null {
  return /^\/\S*$/.test(draft) ? draft.slice(1).toLowerCase() : null
}

/** Prefix matches first (list order), then substring matches. */
export function suggestSlashCommands(
  query: string,
  commands: readonly SlashCommandSpec[] = CHAT_SLASH_COMMANDS,
  limit = MAX_SLASH_SUGGESTIONS
): SlashCommandSpec[] {
  const q = query.toLowerCase()
  const prefix = commands.filter((c) => c.name.startsWith(q))
  const contains = q ? commands.filter((c) => !c.name.startsWith(q) && c.name.includes(q)) : []
  return [...prefix, ...contains].slice(0, limit)
}

export function SlashCommandList({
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
