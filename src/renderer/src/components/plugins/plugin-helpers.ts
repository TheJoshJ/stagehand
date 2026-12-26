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

type InstalledStatus = PluginRuntimeStatus | 'disabled' | 'setup'

export const PLUGIN_STATUS_STYLE: Record<InstalledStatus, { dot?: string; label: string }> = {
  disabled: { dot: 'bg-muted-foreground/40', label: 'Disabled' },
  setup: { label: 'Needs setup' },
  running: { dot: 'bg-live', label: 'Running' },
  starting: { dot: 'bg-warn', label: 'Starting' },
  error: { dot: 'bg-danger', label: 'Error' },
  stopped: { dot: 'bg-muted-foreground/40', label: 'Stopped' }
}

/** One status per installed plugin, shared by the summary and rows. */
export function installedStatus(plugin: InstalledPluginView): InstalledStatus {
  if (!plugin.enabled) return 'disabled'
  if (plugin.status === 'error') return 'error'
  return needsSetup(plugin) ? 'setup' : plugin.status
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

type ChangelogBlock =
  | { kind: 'version' | 'paragraph'; text: string }
  | { kind: 'list'; items: string[] }

/** Only recognize plain version headings and bullet lists. Treat other feed text as prose. */
export function changelogBlocks(notes: string) {
  const blocks: ChangelogBlock[] = []
  let current: ChangelogBlock | undefined
  for (const raw of notes.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) {
      current = undefined
      continue
    }
    const bullet = /^[-*•]\s+(.+)$/.exec(line)
    if (bullet) {
      if (current?.kind !== 'list') {
        current = { kind: 'list', items: [] }
        blocks.push(current)
      }
      current.items.push(bullet[1])
    } else if (/^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/i.test(line)) {
      current = { kind: 'version', text: line }
      blocks.push(current)
    } else if (current?.kind === 'list' && /^\s/.test(raw)) {
      current.items[current.items.length - 1] += ' ' + line
    } else if (current?.kind === 'paragraph') {
      current.text += '\n' + line
    } else {
      current = { kind: 'paragraph', text: line }
      blocks.push(current)
    }
  }
  return blocks
}

function cleanTags(tags: string[] | undefined): string[] | undefined {
  const out = [...new Set((tags ?? []).map((t) => t.trim()).filter(Boolean))]
  return out.length ? out : undefined
}

// OBS is built in. Keep stale collections consistent with PluginManager and the installer.
export function isCatalogPlugin({ id }: { id: string }) {
  return id !== 'obs-controls'
}

export function buildCatalog(feeds: PluginFeed[], installed: InstalledPluginView[]): CatalogItem[] {
  const byId = new Map<string, CatalogItem>()
  const order: string[] = []
  for (const feed of feeds) {
    for (const entry of feed.entries) {
      if (!isCatalogPlugin(entry) || byId.has(entry.id)) continue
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
    if (!isCatalogPlugin(plugin)) continue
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
  return plugin && needsSetup(plugin) ? 'settings' : 'about'
}

// Updates may report new grants separately from the manifest. Show each grant once, additions first.
export function permissionReviewRows(manifest: PluginPermission[], additions: PluginPermission[]) {
  const added = new Set(additions)
  return [...new Set([...added, ...manifest])].map(permission => ({ permission, isNew: added.has(permission) }))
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
