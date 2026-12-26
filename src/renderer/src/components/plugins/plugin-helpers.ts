import type * as React from 'react'
import type { IconBolt } from '@tabler/icons-react'

import { hostFromUrl } from '@/lib/format'
import type {
  InstalledPluginView,
  PluginFeed,
  PluginFeedEntry,
  PluginInstallPreview,
  PluginPermission,
  PluginRuntimeStatus,
  PluginSource
} from '@shared/plugin-types'
import type { ActionResult, AppIcon, PluginPageSection } from '@shared/types'

export const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

export type IconComponent = typeof IconBolt

export const PLUGIN_STATUS_STYLE: Record<PluginRuntimeStatus, { dot: string; label: string }> = {
  running: { dot: 'bg-emerald-400', label: 'Running' },
  starting: { dot: 'bg-amber-400', label: 'Starting' },
  error: { dot: 'bg-primary', label: 'Error' },
  stopped: { dot: 'bg-muted-foreground/40', label: 'Stopped' }
}

export function runtimeLabel(plugin: InstalledPluginView): string {
  return plugin.enabled ? PLUGIN_STATUS_STYLE[plugin.status].label : 'Disabled'
}

export function sourceSummary(source: PluginSource): string {
  switch (source.type) {
    case 'local':
      return 'Local folder'
    case 'github':
      return `GitHub ${source.repo}${source.tag ? ` @ ${source.tag}` : ''}`
    case 'feed':
      return hostFromUrl(source.feedUrl)
  }
}

export type PreviewFn = (fn: () => Promise<ActionResult<PluginInstallPreview>>) => Promise<void>
export type UpdateFn = (plugin: InstalledPluginView) => Promise<void>

/** One marketplace entry: a feed listing, an installed plugin, or both merged. */
export interface CatalogItem {
  id: string
  name: string
  version: string
  author?: string
  description?: string
  icon?: AppIcon
  bannerUrl?: string
  tags?: string[]
  /** Showcase screenshot URLs (installed manifest first, else the listing). */
  screenshots?: string[]
  /** Release notes for the version shown (or the pending update). */
  changelog?: string
  /** Version the changelog describes. */
  changelogVersion?: string
  /** Published in (or installed from) the built-in official collection. */
  official: boolean
  /** Feed listing (when the plugin is published in a subscribed collection). */
  entry?: PluginFeedEntry
  feed?: PluginFeed
  installed?: InstalledPluginView
}

/** `owner/repo` for GitHub-hosted feeds, otherwise null. */
export function feedRepo(url: string): string | null {
  try {
    const u = new URL(url)
    const parts = u.pathname.split('/').filter(Boolean)
    if ((u.hostname === 'raw.githubusercontent.com' || u.hostname === 'github.com') && parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`
    }
  } catch {
    /* not a URL */
  }
  return null
}

export function feedLabel(feed: PluginFeed): string {
  if (feed.builtIn) return feed.name || 'Stagehand Plugins'
  return feed.name || feedRepo(feed.url) || hostFromUrl(feed.url)
}

/** Human label for where a plugin comes from (used on the detail page). */
export function sourceLabel(item: CatalogItem, feeds: PluginFeed[]): string {
  const feedText = (feed: PluginFeed | undefined, url: string) =>
    feed?.builtIn ? `Official · ${feedLabel(feed)}` : feed ? feedLabel(feed) : hostFromUrl(url)
  const source = item.installed?.source
  if (source) {
    if (source.type === 'local') return 'Local folder'
    if (source.type === 'github') return `GitHub ${source.repo}`
    return feedText(feeds.find((f) => f.url === source.feedUrl), source.feedUrl)
  }
  return item.feed ? feedText(item.feed, item.feed.url) : 'Unknown source'
}

function cleanScreenshots(urls: string[] | undefined): string[] | undefined {
  if (!Array.isArray(urls)) return undefined
  const out = [
    ...new Set(urls.filter((u): u is string => typeof u === 'string').map((u) => u.trim()).filter(Boolean))
  ]
  return out.length ? out : undefined
}

function cleanText(text: string | undefined): string | undefined {
  if (typeof text !== 'string') return undefined
  const t = text.replace(/\r\n?/g, '\n').trim()
  return t ? t : undefined
}

function cleanTags(tags: string[] | undefined): string[] | undefined {
  const out = [...new Set((tags ?? []).map((t) => t.trim()).filter(Boolean))]
  return out.length ? out : undefined
}

export function buildCatalog(feeds: PluginFeed[], installed: InstalledPluginView[]): CatalogItem[] {
  const byId = new Map<string, CatalogItem>()
  const order: string[] = []
  for (const feed of feeds) {
    for (const entry of feed.entries) {
      if (byId.has(entry.id)) continue
      order.push(entry.id)
      byId.set(entry.id, {
        id: entry.id,
        name: entry.name,
        version: entry.version,
        author: entry.author,
        description: entry.description,
        icon: entry.icon,
        bannerUrl: entry.bannerUrl,
        tags: cleanTags(entry.tags),
        screenshots: cleanScreenshots(entry.screenshots),
        changelog: cleanText(entry.changelog),
        changelogVersion: entry.version,
        official: Boolean(feed.builtIn),
        entry,
        feed
      })
    }
  }
  for (const plugin of installed) {
    const m = plugin.manifest
    let existing = byId.get(plugin.id)
    let official = false
    // Prefer the listing from the collection the plugin was actually installed from.
    if (plugin.source.type === 'feed') {
      const feedUrl = plugin.source.feedUrl
      const own = feeds.find((f) => f.url === feedUrl)
      official = Boolean(own?.builtIn)
      const ownEntry = own?.entries.find((e) => e.id === plugin.id)
      if (own && ownEntry && existing) existing = { ...existing, entry: ownEntry, feed: own }
    }
    if (!existing) order.push(plugin.id)
    // A pending update's notes describe what's coming; otherwise prefer the installed manifest.
    const listing = existing?.entry
    const updateNotes = plugin.pendingUpdate ? cleanText(listing?.changelog) : undefined
    const ownNotes = cleanText(m.changelog)
    const changelog = updateNotes ?? ownNotes ?? cleanText(listing?.changelog)
    const changelogVersion = updateNotes
      ? (listing?.version ?? plugin.pendingUpdate?.version)
      : ownNotes
        ? m.version
        : listing?.version
    byId.set(plugin.id, {
      ...existing,
      id: plugin.id,
      name: m.name,
      version: m.version,
      author: m.author ?? existing?.author,
      description: m.description ?? existing?.description,
      icon: m.icon ?? existing?.icon,
      bannerUrl: m.bannerUrl ?? existing?.entry?.bannerUrl,
      tags: cleanTags(m.tags) ?? cleanTags(existing?.entry?.tags),
      screenshots: cleanScreenshots(m.screenshots) ?? cleanScreenshots(listing?.screenshots),
      changelog,
      changelogVersion: changelog ? changelogVersion : undefined,
      official,
      installed: plugin
    })
  }
  return order.map((id) => byId.get(id)!)
}

/** Labels of the required settings that still have no value. */
export function missingSettings(plugin: InstalledPluginView): string[] {
  return (plugin.manifest.settings ?? [])
    .filter((field) => {
      if (!field.required || field.type === 'boolean') return false
      if (field.type === 'secret') return !plugin.configuredSecretKeys.includes(field.key)
      return !String(plugin.settingsValues[field.key] ?? field.default ?? '').trim()
    })
    .map((field) => field.label)
}

/** Installed and on, but not usable until its required settings are filled in. */
export function needsSetup(plugin: InstalledPluginView): boolean {
  return plugin.enabled && missingSettings(plugin).length > 0
}

/** True when the plugin's Settings screen has anything on it. */
export function hasSettings(plugin: InstalledPluginView): boolean {
  const { setupUi, settings, hotkeys } = plugin.manifest
  return Boolean(setupUi || settings?.length || hotkeys?.length)
}

/** Tab a plugin's page opens on when the caller has no preference. */
export function defaultSection(plugin: InstalledPluginView | undefined): PluginPageSection {
  return plugin && hasSettings(plugin) && !plugin.pendingUpdate ? 'settings' : 'about'
}

export function matchesQuery(item: CatalogItem, q: string): boolean {
  if (!q) return true
  return [item.name, item.description, item.author, item.id, ...(item.tags ?? [])].some((s) =>
    s?.toLowerCase().includes(q)
  )
}

const CAPABILITY_TAGS: Array<[(p: PluginPermission) => boolean, string]> = [
  [(p) => p === 'twitch:events:read', 'Twitch Events'],
  [(p) => p === 'activity:write', 'Activity Feed'],
  [(p) => p === 'twitch:chat:read' || p === 'twitch:chat:send', 'Twitch Chat'],
  [(p) => p === 'twitch:stream:read' || p === 'twitch:stream:write', 'Stream Controls'],
  [(p) => p === 'twitch:mod', 'Moderation'],
  [(p) => p === 'overlay', 'OBS Overlay'],
  [(p) => p === 'hotkeys', 'Global Hotkeys'],
  [(p) => p === 'plugins:bus', 'Automation'],
  [(p) => p.startsWith('network:'), 'Network']
]

/** Declared tags, or 1–2 concise inferred ones (Official + capabilities from permissions). */
export function itemTags(item: CatalogItem): string[] {
  if (item.tags) return item.tags
  const permissions = item.installed ? item.installed.manifest.permissions : item.entry?.permissions
  const inferred: string[] = item.official ? ['Official'] : []
  if (permissions) {
    if (permissions.length === 0) inferred.push('Isolated')
    for (const [match, label] of CAPABILITY_TAGS) {
      if (permissions.some(match) && !inferred.includes(label)) inferred.push(label)
    }
  }
  return inferred.slice(0, 2)
}

/** Only remote https images (or inline data images) are rendered as banners and screenshots. */
export function safeImageUrl(url: string | undefined): string | null {
  if (!url) return null
  if (url.startsWith('data:image/')) return url
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

/** FNV-1a — stable per plugin id so every plugin keeps the same artwork. */
function hashId(id: string): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const BANNER_HUES = [356, 14, 34, 152, 178, 204, 228, 262, 292, 326]

export function bannerArt(id: string) {
  const h = hashId(id)
  return {
    hue: BANNER_HUES[h % BANNER_HUES.length],
    x: 14 + ((h >>> 5) % 72),
    y: 6 + ((h >>> 12) % 52)
  }
}

export const GRID_TEXTURE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(to right, rgba(250,249,245,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(250,249,245,0.05) 1px, transparent 1px)',
  backgroundSize: '22px 22px',
  backgroundPosition: 'center center',
  maskImage: 'radial-gradient(ellipse 85% 80% at 50% 50%, #000 25%, transparent 100%)',
  WebkitMaskImage: 'radial-gradient(ellipse 85% 80% at 50% 50%, #000 25%, transparent 100%)'
}
