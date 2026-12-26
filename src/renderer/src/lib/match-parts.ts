export interface TextPart {
  text: string
  hit: boolean
}

/** Where `needle` is found: the start of a word if there is one, else its first occurrence. */
function find(text: string, needle: string): number {
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    if (at === 0 || /[\s/#]/.test(text[at - 1])) return at
  }
  return text.indexOf(needle)
}

/** Splits `text` around what a search matched: the whole query, or else each of its words. */
export function matchParts(text: string, query: string): TextPart[] {
  const lower = text.toLowerCase()
  const q = query.trim().toLowerCase()
  // Rare letters change length in lower case, which would shift every position.
  if (!q || lower.length !== text.length) return [{ text, hit: false }]
  const hits = new Set<number>()
  for (const needle of lower.includes(q) ? [q] : q.split(/\s+/)) {
    const at = find(lower, needle)
    for (let i = 0; at >= 0 && i < needle.length; i++) hits.add(at + i)
  }
  const parts: TextPart[] = []
  for (let i = 0; i < text.length; i++) {
    const last = parts.at(-1)
    if (last && last.hit === hits.has(i)) last.text += text[i]
    else parts.push({ text: text[i], hit: hits.has(i) })
  }
  return parts
}

/** The search words of a row that matched but are not in its visible `text`, whole, for showing beside it. */
export function matchedAlias(text: string, keywords: string, query: string): string {
  const q = query.trim().toLowerCase()
  const visible = text.toLowerCase()
  const hidden = keywords.toLowerCase()
  if (!q || visible.includes(q)) return ''
  const missing = q.split(/\s+/).filter((w) => !visible.includes(w))
  const found = (hidden.includes(q) && missing.length === q.split(/\s+/).length ? [q] : missing).map((needle) => {
    const at = find(hidden, needle)
    if (at < 0) return ''
    const start = hidden.lastIndexOf(' ', at) + 1
    const end = hidden.indexOf(' ', at + needle.length)
    return keywords.slice(start, end < 0 ? undefined : end).replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu, '')
  })
  return [...new Set(found)].filter(Boolean).join(' ')
}
