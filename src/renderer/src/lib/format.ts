const compactFormatter = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1
})
const fullFormatter = new Intl.NumberFormat('en-US')

export function formatCompact(value: number): string {
  if (!Number.isFinite(value)) return '—'
  return value < 10_000 ? fullFormatter.format(value) : compactFormatter.format(value)
}

export function formatNumber(value: number): string {
  return Number.isFinite(value) ? fullFormatter.format(value) : '—'
}

/** "2:18:04" style uptime from an ISO start timestamp. */
export function formatUptime(startedAt: string | null, now: number): string {
  if (!startedAt) return '0:00:00'
  const start = Date.parse(startedAt)
  if (Number.isNaN(start)) return '0:00:00'
  const total = Math.max(0, Math.floor((now - start) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** Short relative time: "now", "42s", "5m", "3h", "2d". */
export function formatRelativeShort(timestamp: number, now: number): string {
  const diff = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diff < 10) return 'now'
  if (diff < 60) return `${diff}s`
  if (diff < 3600) return `${Math.floor(diff / 60)}m`
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h`
  return `${Math.floor(diff / 86_400)}d`
}

/** Long relative description, e.g. "in 3h 12m" / "4m ago". */
export function formatRelativeLong(timestamp: number, now: number): string {
  const diffMs = timestamp - now
  const abs = Math.abs(diffMs)
  const minutes = Math.round(abs / 60_000)
  let label: string
  if (minutes < 1) label = 'less than a minute'
  else if (minutes < 60) label = `${minutes}m`
  else if (minutes < 60 * 24) label = `${Math.floor(minutes / 60)}h ${minutes % 60}m`
  else label = `${Math.floor(minutes / 1440)}d ${Math.floor((minutes % 1440) / 60)}h`
  return diffMs >= 0 ? `in ${label}` : `${label} ago`
}

export function formatClock(timestamp: number): string {
  const d = new Date(timestamp)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function formatDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

export function hostFromUrl(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * Twitch lets users pick very dark name colors that disappear on an obsidian
 * background. Lift dark colors towards a readable lightness.
 */
export function readableNameColor(color: string | undefined): string {
  const fallback = '#b7b5a9'
  if (!color) return fallback
  const hex = color.trim().replace('#', '')
  if (!/^[0-9a-f]{6}$/i.test(hex)) return color || fallback
  let r = parseInt(hex.slice(0, 2), 16)
  let g = parseInt(hex.slice(2, 4), 16)
  let b = parseInt(hex.slice(4, 6), 16)
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (luminance >= 0.42) return `#${hex}`
  const mix = Math.min(0.7, 0.42 - luminance + 0.25)
  r = Math.round(r + (255 - r) * mix)
  g = Math.round(g + (255 - g) * mix)
  b = Math.round(b + (255 - b) * mix)
  return `rgb(${r}, ${g}, ${b})`
}

/** Compact moderation duration: 60 → "1m", 600 → "10m", 3600 → "1h", 86400 → "24h". */
export function formatDurationShort(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  if (seconds < 86_400 * 2) return `${Math.round(seconds / 3600)}h`
  return `${Math.round(seconds / 86_400)}d`
}

/** "Mar 12, 2019" style date from an ISO string; empty string when invalid. */
export function formatDateShort(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

/** Coarse age, e.g. "4y", "7mo", "12d" since an ISO date. */
export function formatAge(iso: string, now: number): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const days = Math.max(0, Math.floor((now - t) / 86_400_000))
  if (days >= 365) return `${Math.floor(days / 365)}y`
  if (days >= 30) return `${Math.floor(days / 30)}mo`
  return `${days}d`
}
