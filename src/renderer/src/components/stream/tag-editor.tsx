import * as React from 'react'
import { IconX } from '@tabler/icons-react'

import { cn } from '@/lib/utils'

export const MAX_TAGS = 10
const MAX_TAG_LENGTH = 25

/** Twitch tags: letters/numbers only, no spaces, ≤ 25 chars. */
function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#/, '')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .slice(0, MAX_TAG_LENGTH)
}

export function TagEditor({
  tags,
  onChange,
  id
}: {
  tags: string[]
  onChange: (tags: string[]) => void
  id?: string
}) {
  const [draft, setDraft] = React.useState('')
  const inputRef = React.useRef<HTMLInputElement>(null)
  const full = tags.length >= MAX_TAGS

  const commit = () => {
    const tag = normalizeTag(draft)
    if (!tag) {
      setDraft('')
      return
    }
    if (full || tags.some((t) => t.toLowerCase() === tag.toLowerCase())) {
      setDraft('')
      return
    }
    onChange([...tags, tag])
    setDraft('')
  }

  return (
    <div
      className="flex min-h-9 w-full cursor-text flex-wrap items-center gap-1 rounded-md border border-border bg-[#121212] p-1 transition-colors focus-within:border-[#4a4945] focus-within:ring-2 focus-within:ring-ring/35 hover:border-[#363634]"
      onClick={() => inputRef.current?.focus()}
    >
      {tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex h-6 items-center gap-1 rounded-[5px] border border-[#363634] bg-[#222220] pr-0.5 pl-2 text-[11px] font-medium text-foreground"
        >
          {tag}
          <button
            type="button"
            aria-label={`Remove tag ${tag}`}
            onClick={(e) => {
              e.stopPropagation()
              onChange(tags.filter((t) => t !== tag))
            }}
            className="flex size-4 items-center justify-center rounded-[3px] text-muted-foreground transition-colors outline-none hover:bg-primary/20 hover:text-[#ff8a80] focus-visible:ring-1 focus-visible:ring-ring"
          >
            <IconX className="size-3" />
          </button>
        </span>
      ))}
      <input
        id={id}
        ref={inputRef}
        value={draft}
        disabled={full}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault()
            commit()
          } else if (e.key === 'Backspace' && !draft && tags.length) {
            onChange(tags.slice(0, -1))
          }
        }}
        onBlur={() => draft && commit()}
        placeholder={full ? `${MAX_TAGS}/${MAX_TAGS}` : tags.length ? '+ tag' : 'Tags'}
        aria-label="Add tag"
        spellCheck={false}
        maxLength={MAX_TAG_LENGTH + 1}
        className={cn(
          'h-6 min-w-16 flex-1 bg-transparent px-1 text-[11px] outline-none placeholder:text-muted-foreground/55',
          full && 'cursor-not-allowed'
        )}
      />
    </div>
  )
}
