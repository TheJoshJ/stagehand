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
      className="flex min-h-9 w-full cursor-text flex-wrap items-center gap-1 group-data-roomy/pane:min-h-10 rounded-md border border-input bg-field p-1 transition-colors focus-within:border-muted-foreground focus-within:ring-2 focus-within:ring-ring/35 hover:border-muted-foreground/70"
      onClick={() => inputRef.current?.focus()}
    >
      {tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex h-6 items-center rounded-[5px] border border-strong bg-hover pl-2 text-xs group-data-short/pane:pl-1.5 font-medium text-foreground"
        >
          {tag}
          <button
            type="button"
            aria-label={`Remove tag ${tag}`}
            onClick={(e) => {
              e.stopPropagation()
              onChange(tags.filter((t) => t !== tag))
            }}
            className="-my-px flex size-6 items-center group-data-short/pane:-ml-1 group-data-short/pane:pl-1 justify-center rounded-[3px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"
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
        placeholder={full ? `${MAX_TAGS}/${MAX_TAGS}` : tags.length ? 'Add tag' : 'Tags'}
        aria-label="Tags: add tag"
        spellCheck={false}
        maxLength={MAX_TAG_LENGTH + 1}
        className={cn(
          'h-6 min-w-16 flex-1 bg-transparent px-1 text-xs group-data-short/pane:min-w-[50px] group-data-short/pane:px-0.5 outline-none placeholder:text-muted-foreground/80',
          full && 'cursor-not-allowed'
        )}
      />
    </div>
  )
}
