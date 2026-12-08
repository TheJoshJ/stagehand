import * as React from 'react'
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconBolt,
  IconBrandGithub,
  IconBroadcast,
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
  IconExternalLink,
  IconFolderOpen,
  IconGavel,
  IconKey,
  IconMessage,
  IconPencil,
  IconPlus,
  IconPuzzle,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconSend,
  IconShieldCheck,
  IconTrash,
  IconWand,
  IconWorld,
  IconX
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { formatRelativeShort, hostFromUrl } from '@/lib/format'
import { appPanelId } from '@/lib/layout-tree'
import { toast } from '@/lib/toast'
import { useDashboard, useShell } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type {
  InstalledPluginView,
  PluginFeed,
  PluginFeedEntry,
  PluginInstallPreview,
  PluginLogEntry,
  PluginPermission,
  PluginRuntimeStatus,
  PluginSettingField,
  PluginSource,
  PluginsState
} from '@shared/plugin-types'
import type { ActionResult, AppIcon } from '@shared/types'

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

/* ------------------------------------------------------------------ */
/* Permission copy                                                     */
/* ------------------------------------------------------------------ */

type IconComponent = typeof IconBolt

const STATIC_PERMISSIONS: Record<string, { label: string; Icon: IconComponent }> = {
  'twitch:events:read': { label: 'Read Twitch stream events (subs, redemptions, bits, raids)', Icon: IconBolt },
  'twitch:chat:read': { label: 'Read Twitch chat messages', Icon: IconMessage },
  'twitch:chat:send': { label: 'Send Twitch chat messages & announcements', Icon: IconSend },
  'twitch:stream:read': { label: 'Read stream title, category & live status', Icon: IconBroadcast },
  'twitch:stream:write': { label: 'Edit stream title, category, tags & markers', Icon: IconPencil },
  'twitch:mod': { label: 'Moderate chat (delete, timeout, ban, unban)', Icon: IconGavel },
  secrets: { label: 'Access its own encrypted secrets', Icon: IconKey },
  overlay: { label: 'Serve local OBS browser source overlays (127.0.0.1)', Icon: IconBroadcast }
}

function PermissionLine({
  permission,
  isNew,
  compact
}: {
  permission: PluginPermission
  isNew?: boolean
  compact?: boolean
}) {
  let Icon: IconComponent = IconShieldCheck
  let label: React.ReactNode = permission
  if (permission.startsWith('network:')) {
    Icon = IconWorld
    label = (
      <>
        Outbound requests to{' '}
        <code className="font-mono text-[11px] text-foreground">{permission.slice('network:'.length)}</code>
      </>
    )
  } else if (STATIC_PERMISSIONS[permission]) {
    Icon = STATIC_PERMISSIONS[permission].Icon
    label = STATIC_PERMISSIONS[permission].label
  }
  return (
    <li
      className={cn(
        'flex items-center gap-2.5',
        compact ? 'py-1 text-[11.5px]' : 'px-3 py-2 text-xs',
        isNew && !compact && 'bg-primary/[0.07]'
      )}
    >
      <Icon className={cn('size-3.5 shrink-0', isNew ? 'text-primary' : 'text-muted-foreground')} />
      <span className={cn('min-w-0 flex-1', compact ? 'text-foreground/80' : 'text-foreground/90')}>{label}</span>
      {isNew && <span className="shrink-0 text-[10.5px] font-medium text-primary">New</span>}
    </li>
  )
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function sourceSummary(source: PluginSource): string {
  switch (source.type) {
    case 'local':
      return 'Local folder'
    case 'github':
      return `GitHub ${source.repo}${source.tag ? ` @ ${source.tag}` : ''}`
    case 'feed':
      return hostFromUrl(source.feedUrl)
  }
}

export const PLUGIN_STATUS_STYLE: Record<PluginRuntimeStatus, { dot: string; label: string }> = {
  running: { dot: 'bg-emerald-400', label: 'Running' },
  starting: { dot: 'bg-amber-400', label: 'Starting' },
  error: { dot: 'bg-primary', label: 'Error' },
  stopped: { dot: 'bg-muted-foreground/40', label: 'Stopped' }
}

function SectionTitle({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[12px] font-medium text-foreground/90">{children}</h3>
      {aside}
    </div>
  )
}

/** Two-click destructive confirm that disarms itself after 3s. */
function useArmed(): [boolean, () => boolean, () => void] {
  const [armed, setArmed] = React.useState(false)
  React.useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 3000)
    return () => clearTimeout(t)
  }, [armed])
  const trigger = React.useCallback(() => {
    if (armed) {
      setArmed(false)
      return true
    }
    setArmed(true)
    return false
  }, [armed])
  return [armed, trigger, () => setArmed(false)]
}

/* ------------------------------------------------------------------ */
/* Permission review (install / upgrade preview)                       */
/* ------------------------------------------------------------------ */

/** What the review screen shows: an install preview, or a pending update with new permissions. */
type ReviewData = Pick<PluginInstallPreview, 'manifest' | 'source' | 'alreadyInstalledVersion' | 'newPermissions' | 'sha256'>

function PermissionReview({ preview }: { preview: ReviewData }) {
  const { manifest } = preview
  const newSet = new Set(preview.alreadyInstalledVersion ? preview.newPermissions : [])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-[#121212] text-primary">
          <AppIconView icon={manifest.icon} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="truncate font-display text-[15px] font-medium tracking-wide">{manifest.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">v{manifest.version}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
            {manifest.author && <span>by {manifest.author}</span>}
            {manifest.author && <span aria-hidden>·</span>}
            <span className="truncate">{sourceSummary(preview.source)}</span>
          </div>
          {preview.sha256 && (
            <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground/70" title={preview.sha256}>
              sha256 {preview.sha256.slice(0, 16)}…
            </div>
          )}
        </div>
      </div>

      {manifest.description && <p className="text-xs leading-relaxed text-foreground/80">{manifest.description}</p>}

      {preview.alreadyInstalledVersion && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-[#141414] px-3 py-2 text-xs">
          <IconRefresh className="size-3.5 text-muted-foreground" />
          <span>
            Updating <span className="font-mono">v{preview.alreadyInstalledVersion}</span> →{' '}
            <span className="font-mono text-foreground">v{manifest.version}</span>
          </span>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <SectionTitle>Requested permissions</SectionTitle>
        {manifest.permissions.length === 0 ? (
          <p className="flex items-center gap-2 rounded-md border border-border bg-[#141414] px-3 py-2 text-xs text-muted-foreground">
            <IconShieldCheck className="size-3.5 text-emerald-400" />
            No external permissions requested (fully isolated)
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border bg-[#141414]">
            {manifest.permissions.map((p) => (
              <PermissionLine key={p} permission={p} isNew={newSet.has(p)} />
            ))}
          </ul>
        )}
        <p className="text-[11px] text-muted-foreground">
          Plugins run sandboxed and can only use what you approve here.
        </p>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Installed: settings form                                            */
/* ------------------------------------------------------------------ */

type DraftValue = string | boolean

function initialDraft(plugin: InstalledPluginView): Record<string, DraftValue> {
  const draft: Record<string, DraftValue> = {}
  for (const field of plugin.manifest.settings ?? []) {
    if (field.type === 'secret') continue
    const v = plugin.settingsValues[field.key] ?? field.default
    if (field.type === 'boolean') draft[field.key] = Boolean(v)
    else draft[field.key] = v === undefined || v === null ? '' : String(v)
  }
  return draft
}

/**
 * Settings form for one installed plugin. Shared by the Plugins browser and the
 * in-pane settings view so validation, secret handling and state updates live
 * in exactly one place.
 */
export function PluginSettingsForm({ plugin }: { plugin: InstalledPluginView }) {
  const { setPlugins } = useDashboard()
  const fields = plugin.manifest.settings ?? []
  const valuesKey = JSON.stringify(plugin.settingsValues)
  const [draft, setDraft] = React.useState(() => initialDraft(plugin))
  const [secrets, setSecrets] = React.useState<Record<string, string>>({})
  const [saving, setSaving] = React.useState(false)
  const [clearing, setClearing] = React.useState<string | null>(null)

  // Resync only when the persisted values change (log pushes must not wipe edits).
  React.useEffect(() => setDraft(initialDraft(plugin)), [plugin.id, valuesKey])

  if (fields.length === 0) {
    return <p className="text-[11.5px] text-muted-foreground">This plugin has no settings.</p>
  }

  const apply = (r: ActionResult<PluginsState>) => {
    if (r.ok && r.data) setPlugins(r.data)
    return r.ok
  }

  const save = async () => {
    const values: Record<string, string | number | boolean> = {}
    for (const field of fields) {
      if (field.type === 'secret') continue
      const v = draft[field.key]
      if (field.type === 'boolean') {
        values[field.key] = Boolean(v)
      } else if (field.type === 'number') {
        const raw = String(v ?? '').trim()
        if (raw === '') {
          if (field.required) return toast.error(`${field.label} is required`)
          continue
        }
        const n = Number(raw)
        if (!Number.isFinite(n)) return toast.error(`${field.label} must be a number`)
        values[field.key] = n
      } else {
        const s = String(v ?? '')
        if (field.required && !s.trim()) return toast.error(`${field.label} is required`)
        values[field.key] = s
      }
    }
    const secretPatch: Record<string, string> = {}
    for (const field of fields) {
      if (field.type !== 'secret') continue
      const typed = secrets[field.key]?.trim()
      if (typed) secretPatch[field.key] = typed
      else if (field.required && !plugin.configuredSecretKeys.includes(field.key))
        return toast.error(`${field.label} is required`)
    }

    setSaving(true)
    try {
      const r = await window.stagehand.plugins.saveSettings({
        pluginId: plugin.id,
        values,
        ...(Object.keys(secretPatch).length ? { secrets: secretPatch } : {})
      })
      if (apply(r)) {
        setSecrets({})
        toast.success('Settings saved', plugin.manifest.name)
      } else toast.error('Could not save settings', r.error)
    } catch (err) {
      toast.error('Could not save settings', errMsg(err))
    } finally {
      setSaving(false)
    }
  }

  const clearSecret = async (field: PluginSettingField) => {
    setClearing(field.key)
    try {
      const r = await window.stagehand.plugins.saveSettings({
        pluginId: plugin.id,
        values: plugin.settingsValues,
        secrets: { [field.key]: null }
      })
      if (apply(r)) {
        setSecrets((s) => ({ ...s, [field.key]: '' }))
        toast.info(`Cleared ${field.label}`)
      } else toast.error('Could not clear secret', r.error)
    } catch (err) {
      toast.error('Could not clear secret', errMsg(err))
    } finally {
      setClearing(null)
    }
  }

  const set = (key: string, value: DraftValue) => setDraft((d) => ({ ...d, [key]: value }))

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {fields.map((field) => {
        const id = `plugin-${plugin.id}-${field.key}`
        const label = (
          <label htmlFor={id} className="text-[11px] font-medium text-foreground/85">
            {field.label}
            {field.required && <span className="ml-0.5 text-primary">*</span>}
          </label>
        )
        const hint = field.description && (
          <p className="text-[10.5px] leading-snug text-muted-foreground">{field.description}</p>
        )

        if (field.type === 'boolean') {
          return (
            <div key={field.key} className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                {label}
                {hint}
              </div>
              <Switch
                id={id}
                size="sm"
                checked={Boolean(draft[field.key])}
                onCheckedChange={(v) => set(field.key, v)}
              />
            </div>
          )
        }

        let control: React.ReactNode
        if (field.type === 'select') {
          const items = field.options ?? []
          const current = String(draft[field.key] ?? '')
          control = (
            <Select<string>
              value={current || null}
              onValueChange={(v) => v !== null && set(field.key, v)}
              items={items}
            >
              <SelectTrigger id={id} className="w-full" aria-label={field.label}>
                <SelectValue placeholder={field.placeholder ?? 'Select…'} />
              </SelectTrigger>
              <SelectContent>
                {items.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        } else if (field.type === 'secret') {
          const saved = plugin.configuredSecretKeys.includes(field.key)
          control = (
            <div className="flex gap-1.5">
              <Input
                id={id}
                type="password"
                autoComplete="off"
                value={secrets[field.key] ?? ''}
                onChange={(e) => setSecrets((s) => ({ ...s, [field.key]: e.target.value }))}
                placeholder={saved ? 'Saved (leave blank to keep)' : (field.placeholder ?? '')}
                className="font-mono text-[11px]"
              />
              {saved && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={clearing === field.key}
                  onClick={() => void clearSecret(field)}
                  className="text-muted-foreground hover:text-[#ff7a70]"
                >
                  {clearing === field.key && <Spinner />}
                  Clear
                </Button>
              )}
            </div>
          )
        } else {
          control = (
            <Input
              id={id}
              type={field.type === 'number' ? 'number' : 'text'}
              value={String(draft[field.key] ?? '')}
              onChange={(e) => set(field.key, e.target.value)}
              placeholder={field.placeholder}
            />
          )
        }

        return (
          <div key={field.key} className="flex flex-col gap-1.5">
            {label}
            {control}
            {hint}
          </div>
        )
      })}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={saving}>
          {saving && <Spinner className="text-current" />}
          Save Settings
        </Button>
      </div>
    </form>
  )
}

/* ------------------------------------------------------------------ */
/* Installed: logs                                                     */
/* ------------------------------------------------------------------ */

function formatLogTime(ts: number) {
  const d = new Date(ts)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

const LOG_LEVEL_CLASS: Record<PluginLogEntry['level'], string> = {
  info: 'text-foreground/75',
  warn: 'text-amber-300',
  error: 'text-[#ff8a80]'
}

/** Scrollable, auto-tailing list of a plugin's most recent log lines. */
function PluginLogLines({ plugin, className }: { plugin: InstalledPluginView; className?: string }) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const logs = plugin.logs.slice(-200)
  const last = logs[logs.length - 1]?.timestamp ?? 0

  React.useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [last, logs.length])

  return (
    <div
      ref={scrollRef}
      className={cn(
        'overflow-y-auto rounded-md border border-border bg-[#0a0a0a] px-2 py-1.5 font-mono text-[10.5px] leading-relaxed select-text',
        className
      )}
    >
      {logs.length === 0 ? (
        <div className="text-muted-foreground/60">No log output yet.</div>
      ) : (
        logs.map((entry, i) => (
          <div key={`${entry.timestamp}-${i}`} className="flex gap-2">
            <span className="shrink-0 text-muted-foreground/50">{formatLogTime(entry.timestamp)}</span>
            <span className={cn('min-w-0 break-words whitespace-pre-wrap', LOG_LEVEL_CLASS[entry.level])}>
              {entry.message}
            </span>
          </div>
        ))
      )}
    </div>
  )
}

/** Full-height logs view (count + Clear, then the tailing list) for the in-pane plugin view. */
export function PluginLogsView({ plugin }: { plugin: InstalledPluginView }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-muted-foreground">
          {plugin.logs.length} {plugin.logs.length === 1 ? 'entry' : 'entries'}
        </span>
        {plugin.logs.length > 0 && (
          <Button variant="ghost" size="xs" onClick={() => void window.stagehand.plugins.clearLogs(plugin.id)}>
            Clear
          </Button>
        )}
      </div>
      <PluginLogLines plugin={plugin} className="min-h-0 flex-1" />
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Catalog model                                                       */
/* ------------------------------------------------------------------ */

type PreviewFn = (fn: () => Promise<ActionResult<PluginInstallPreview>>) => Promise<void>
type UpdateFn = (plugin: InstalledPluginView) => Promise<void>

/** One marketplace entry: a feed listing, an installed plugin, or both merged. */
interface CatalogItem {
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
function feedRepo(url: string): string | null {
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

function feedLabel(feed: PluginFeed): string {
  if (feed.builtIn) return feed.name || 'Stagehand Plugins'
  return feed.name || feedRepo(feed.url) || hostFromUrl(feed.url)
}

/** Human label for where a plugin comes from (used on the detail page). */
function sourceLabel(item: CatalogItem, feeds: PluginFeed[]): string {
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

function buildCatalog(feeds: PluginFeed[], installed: InstalledPluginView[]): CatalogItem[] {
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

function matchesQuery(item: CatalogItem, q: string): boolean {
  if (!q) return true
  return [item.name, item.description, item.author, item.id, ...(item.tags ?? [])].some((s) =>
    s?.toLowerCase().includes(q)
  )
}

/* ------------------------------------------------------------------ */
/* Tags                                                                */
/* ------------------------------------------------------------------ */

const CAPABILITY_TAGS: Array<[(p: PluginPermission) => boolean, string]> = [
  [(p) => p === 'twitch:events:read', 'Twitch Events'],
  [(p) => p === 'twitch:chat:read' || p === 'twitch:chat:send', 'Twitch Chat'],
  [(p) => p === 'twitch:stream:read' || p === 'twitch:stream:write', 'Stream Controls'],
  [(p) => p === 'twitch:mod', 'Moderation'],
  [(p) => p === 'overlay', 'OBS Overlay'],
  [(p) => p.startsWith('network:'), 'Network']
]

/** Declared tags, or 1–2 concise inferred ones (Official + capabilities from permissions). */
function itemTags(item: CatalogItem): string[] {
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

function TagPill({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'truncate rounded-[4px] border border-[#2a2a28] bg-[#1a1a18] px-2 py-0.5 text-[10.5px] leading-[1.35] text-muted-foreground',
        className
      )}
    >
      {children}
    </span>
  )
}

function TagRow({ tags, max = 2, className }: { tags: string[]; max?: number; className?: string }) {
  const shown = tags.slice(0, max)
  const more = tags.length - shown.length
  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      {shown.map((t) => (
        <TagPill key={t} className="max-w-[48%]">
          {t}
        </TagPill>
      ))}
      {more > 0 && (
        <span className="shrink-0 px-0.5 text-[10.5px] text-muted-foreground/70" title={tags.slice(max).join(', ')}>
          +{more} more
        </span>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Visual helpers                                                      */
/* ------------------------------------------------------------------ */

function PluginIcon({ icon, className }: { icon: PluginFeedEntry['icon']; className?: string }) {
  return icon ? <AppIconView icon={icon} className={className} /> : <IconPuzzle className={className} />
}

function StatusDot({ plugin }: { plugin: InstalledPluginView }) {
  const dot = plugin.enabled ? PLUGIN_STATUS_STYLE[plugin.status].dot : 'bg-muted-foreground/40'
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dot)} />
}

function runtimeLabel(plugin: InstalledPluginView): string {
  return plugin.enabled ? PLUGIN_STATUS_STYLE[plugin.status].label : 'Disabled'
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

function bannerArt(id: string) {
  const h = hashId(id)
  return {
    hue: BANNER_HUES[h % BANNER_HUES.length],
    x: 14 + ((h >>> 5) % 72),
    y: 6 + ((h >>> 12) % 52)
  }
}

const GRID_TEXTURE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(to right, rgba(250,249,245,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(250,249,245,0.05) 1px, transparent 1px)',
  backgroundSize: '22px 22px',
  backgroundPosition: 'center center',
  maskImage: 'radial-gradient(ellipse 85% 80% at 50% 50%, #000 25%, transparent 100%)',
  WebkitMaskImage: 'radial-gradient(ellipse 85% 80% at 50% 50%, #000 25%, transparent 100%)'
}

/** Generated obsidian artwork for plugins without a custom banner. */
function BannerArt({ id, icon, emblem }: { id: string; icon?: AppIcon; emblem: boolean }) {
  const { hue, x, y } = bannerArt(id)
  return (
    <div aria-hidden className="absolute inset-0 bg-[#0d0d0c]">
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(95% 130% at ${x}% ${y}%, hsl(${hue} 72% 46% / 0.26), transparent 62%), radial-gradient(70% 90% at ${100 - x}% 100%, hsl(${(hue + 36) % 360} 60% 42% / 0.09), transparent 70%)`
        }}
      />
      <div className="absolute inset-0" style={GRID_TEXTURE} />
      <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-[#0d0d0c]/70 to-transparent" />
      {emblem && (
        <span
          className="absolute top-1/2 left-1/2 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-xl border border-[#2e2e2c] bg-[#121211]/95 text-[#faf9f5]/90"
          style={{
            boxShadow: `0 10px 28px -10px rgba(0,0,0,0.9), 0 0 0 1px hsl(${hue} 70% 50% / 0.08), inset 0 1px 0 rgba(250,249,245,0.06)`
          }}
        >
          <PluginIcon icon={icon} className="size-6" />
        </span>
      )}
    </div>
  )
}

/** Only remote https images (or inline data images) are rendered as banners. */
function safeBannerUrl(url: string | undefined): string | null {
  if (!url) return null
  if (url.startsWith('data:image/')) return url
  try {
    return new URL(url).protocol === 'https:' ? url : null
  } catch {
    return null
  }
}

function PluginBanner({
  item,
  emblem = true,
  className,
  children
}: {
  item: CatalogItem
  emblem?: boolean
  className?: string
  children?: React.ReactNode
}) {
  const url = safeBannerUrl(item.bannerUrl)
  const [failed, setFailed] = React.useState<string | null>(null)
  const showImage = url !== null && failed !== url
  return (
    <div className={cn('relative overflow-hidden bg-[#0d0d0c]', className)}>
      {showImage ? (
        <img
          src={url}
          alt=""
          draggable={false}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(url)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <BannerArt id={item.id} icon={item.icon} emblem={emblem} />
      )}
      {children}
    </div>
  )
}

function BannerBadge({ tone, children }: { tone: 'update' | 'quiet'; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        'absolute top-2 right-2 flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[10px] leading-[1.35] font-medium',
        tone === 'update'
          ? 'bg-primary text-primary-foreground shadow-[0_4px_14px_-4px_rgba(200,50,50,0.7)]'
          : 'border border-white/10 bg-black/55 text-[#faf9f5]/85 backdrop-blur-sm'
      )}
    >
      {children}
    </span>
  )
}

function useFeedRefresh() {
  const { setPlugins } = useDashboard()
  const [refreshing, setRefreshing] = React.useState(false)

  const refresh = React.useCallback(async () => {
    setRefreshing(true)
    try {
      const r = await window.stagehand.plugins.refreshFeeds()
      if (!r.ok) {
        toast.error('Could not refresh collections', r.error)
        return
      }
      if (r.data) setPlugins(r.data)
      const u = await window.stagehand.plugins.checkUpdates()
      if (u.ok && u.data) setPlugins(u.data)
    } catch (err) {
      toast.error('Could not refresh collections', errMsg(err))
    } finally {
      setRefreshing(false)
    }
  }, [setPlugins])

  return { refresh, refreshing }
}

/* ------------------------------------------------------------------ */
/* Marketplace cards                                                   */
/* ------------------------------------------------------------------ */

type ListTab = 'browse' | 'installed'

function PluginCard({
  item,
  mode,
  onOpen,
  onPreview,
  onUpdate
}: {
  item: CatalogItem
  mode: ListTab
  onOpen: (id: string) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
}) {
  const { setPlugins } = useDashboard()
  const { openPanel } = useLayout()
  const [busy, setBusy] = React.useState<null | 'install' | 'update' | 'enable'>(null)
  const { installed, entry } = item
  const update = installed?.pendingUpdate
  const canOpen = Boolean(installed?.manifest.ui && installed.enabled)
  const tags = itemTags(item)

  const act = async (e: React.MouseEvent, key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    e.stopPropagation()
    if (busy) return
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const install = (e: React.MouseEvent) => {
    if (!entry) return
    void act(e, 'install', () =>
      onPreview(() => window.stagehand.plugins.previewFromFeed({ feedUrl: entry.feedUrl, pluginId: entry.id }))
    )
  }
  const doUpdate = (e: React.MouseEvent) => {
    if (!installed) return
    void act(e, 'update', () => onUpdate(installed))
  }
  const open = (e: React.MouseEvent) => {
    e.stopPropagation()
    openPanel(appPanelId(`plugin:${item.id}`))
  }
  const configure = (e: React.MouseEvent) => {
    e.stopPropagation()
    onOpen(item.id)
  }
  const setEnabled = async (v: boolean) => {
    if (!installed) return
    setBusy('enable')
    try {
      const r = await window.stagehand.plugins.setEnabled(installed.id, v)
      if (r.ok) {
        if (r.data) setPlugins(r.data)
      } else toast.error(`Could not ${v ? 'enable' : 'disable'} ${item.name}`, r.error)
    } catch (err) {
      toast.error(`Could not ${v ? 'enable' : 'disable'} ${item.name}`, errMsg(err))
    } finally {
      setBusy(null)
    }
  }

  const updateButton = (label: string, className?: string) => (
    <Button size="sm" className={className} disabled={busy !== null} onClick={doUpdate}>
      {busy === 'update' ? <Spinner className="text-current" /> : <IconDownload />}
      <span className="truncate">{label}</span>
    </Button>
  )
  const openButton = (variant: 'outline' | 'subtle', className?: string) => (
    <Button size="sm" variant={variant} className={className} onClick={open}>
      <IconExternalLink />
      Open
    </Button>
  )
  const configureButton = (className?: string) => (
    <Button size="sm" variant="outline" className={className} onClick={configure}>
      <IconSettings />
      Configure
    </Button>
  )

  let cta: React.ReactNode
  if (mode === 'browse') {
    if (!installed) {
      cta = (
        <Button size="sm" variant="subtle" className="w-full" disabled={busy !== null || !entry} onClick={install}>
          {busy === 'install' ? <Spinner /> : <IconDownload />}
          Install
        </Button>
      )
    } else if (update) cta = updateButton(`Update to v${update.version}`, 'w-full')
    else if (canOpen) cta = openButton('outline', 'w-full')
    else cta = configureButton('w-full')
  } else {
    cta = (
      <div className="flex gap-2">
        {update ? updateButton('Update', 'min-w-0 flex-1') : canOpen ? openButton('subtle', 'min-w-0 flex-1') : null}
        {configureButton('min-w-0 flex-1')}
      </div>
    )
  }

  let badge: React.ReactNode = null
  if (update) badge = <BannerBadge tone="update">Update</BannerBadge>
  else if (mode === 'browse' && installed)
    badge = <BannerBadge tone="quiet">{installed.enabled ? 'Installed' : 'Disabled'}</BannerBadge>

  return (
    <div
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-[#282826] bg-[#131312] transition-[border-color,background-color,box-shadow] duration-150',
        'hover:border-[#3a3a38] hover:bg-[#181817] hover:shadow-[0_14px_32px_-18px_rgba(0,0,0,0.95)]'
      )}
    >
      <PluginBanner item={item} className="aspect-[16/9] border-b border-[#232321]">
        {badge}
      </PluginBanner>

      <div className="flex flex-1 flex-col gap-2 p-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="min-w-0 flex-1 truncate font-display text-[14.5px] font-semibold text-[#faf9f5]">{item.name}</h3>
          {mode === 'installed' && installed && (
            <span className="relative z-[2] flex shrink-0" onClick={(e) => e.stopPropagation()}>
              <Switch
                size="sm"
                checked={installed.enabled}
                disabled={busy === 'enable'}
                aria-label={installed.enabled ? `Disable ${item.name}` : `Enable ${item.name}`}
                title={installed.enabled ? 'Disable' : 'Enable'}
                onCheckedChange={(v) => void setEnabled(v)}
              />
            </span>
          )}
        </div>

        <div className="-mt-1 flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {mode === 'installed' && installed && (
              <>
                <StatusDot plugin={installed} />
                <span className={cn('shrink-0', installed.enabled && installed.status === 'error' && 'text-[#ff9b93]')}>
                  {runtimeLabel(installed)}
                </span>
                {item.author && (
                  <span aria-hidden className="text-muted-foreground/40">
                    ·
                  </span>
                )}
              </>
            )}
            {item.author ? (
              <span className="truncate">{item.author}</span>
            ) : (
              mode === 'browse' && <span className="truncate text-muted-foreground/60">Unknown author</span>
            )}
          </div>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80">v{item.version}</span>
        </div>

        <p
          className={cn(
            'line-clamp-3 min-h-[4.35em] text-[12px] leading-[1.45]',
            item.description ? 'text-muted-foreground' : 'text-muted-foreground/50 italic'
          )}
        >
          {item.description || 'No description provided.'}
        </p>

        <TagRow tags={tags} className="min-h-[21px]" />

        <div className="relative z-[2] mt-auto pt-1">{cta}</div>
      </div>

      {/* Whole-card hit target (sits above content, below the interactive controls). */}
      <button
        type="button"
        onClick={() => onOpen(item.id)}
        aria-label={`${item.name} details`}
        className="absolute inset-0 z-[1] cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      />
    </div>
  )
}

function CardGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid [grid-template-columns:repeat(auto-fill,minmax(min(235px,100%),1fr))] gap-3.5">{children}</div>
  )
}

function EmptyState({
  title,
  hint,
  action
}: {
  title: string
  hint: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-[#2a2a28] px-4 py-14 text-center">
      <span className="flex size-10 items-center justify-center rounded-xl border border-[#2a2a28] bg-[#131312]">
        <IconPuzzle className="size-5 text-muted-foreground/70" />
      </span>
      <div className="flex flex-col gap-1">
        <span className="text-[12.5px] text-foreground/85">{title}</span>
        <span className="text-[11.5px] text-muted-foreground">{hint}</span>
      </div>
      {action}
    </div>
  )
}

function NoMatches({ query, onClear }: { query: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 py-14 text-center">
      <span className="text-xs text-muted-foreground">No plugins match “{query}”.</span>
      <Button variant="ghost" size="xs" onClick={onClear}>
        Clear search
      </Button>
    </div>
  )
}

function BrowseView({
  items,
  query,
  clearQuery,
  onOpen,
  onPreview,
  onUpdate,
  goSources
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  goSources: () => void
}) {
  const { plugins } = useDashboard()
  const failedFeeds = plugins.feeds.filter((f) => f.error)
  const q = query.trim().toLowerCase()
  const visible = items.filter((item) => matchesQuery(item, q))

  return (
    <div className="flex flex-col gap-3.5">
      {failedFeeds.length > 0 && (
        <button
          type="button"
          onClick={goSources}
          className="flex items-center gap-2 rounded-md border border-[#2a2a28] bg-[#131312] px-3 py-2 text-left text-[11.5px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <IconAlertTriangle className="size-3.5 shrink-0 text-amber-400" />
          <span className="flex-1">
            {failedFeeds.length === 1
              ? `Couldn't sync ${feedLabel(failedFeeds[0])}`
              : `${failedFeeds.length} collections couldn't sync`}
          </span>
          <span className="flex items-center gap-0.5">
            Sources
            <IconChevronRight className="size-3.5" />
          </span>
        </button>
      )}

      {items.length === 0 ? (
        <EmptyState
          title="No plugins available yet"
          hint={
            plugins.feeds.length === 0
              ? 'Add a collection or install a plugin directly.'
              : 'Refresh to sync collections, or install a plugin directly.'
          }
          action={
            <Button size="sm" variant="outline" onClick={goSources}>
              Manage Sources
            </Button>
          }
        />
      ) : visible.length === 0 ? (
        <NoMatches query={query.trim()} onClear={clearQuery} />
      ) : (
        <CardGrid>
          {visible.map((item) => (
            <PluginCard
              key={item.id}
              item={item}
              mode="browse"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </CardGrid>
      )}
    </div>
  )
}

function InstalledView({
  items,
  query,
  clearQuery,
  onOpen,
  onPreview,
  onUpdate,
  goBrowse
}: {
  items: CatalogItem[]
  query: string
  clearQuery: () => void
  onOpen: (id: string) => void
  onPreview: PreviewFn
  onUpdate: UpdateFn
  goBrowse: () => void
}) {
  const installed = React.useMemo(() => {
    const list = items.filter((i) => i.installed)
    // Pending updates float to the top; otherwise keep catalog order.
    return list
      .map((item, index) => ({ item, index }))
      .sort((a, b) => Number(Boolean(b.item.installed?.pendingUpdate)) - Number(Boolean(a.item.installed?.pendingUpdate)) || a.index - b.index)
      .map((x) => x.item)
  }, [items])
  const q = query.trim().toLowerCase()
  const visible = installed.filter((item) => matchesQuery(item, q))
  const updateCount = installed.filter((i) => i.installed?.pendingUpdate).length
  const runningCount = installed.filter((i) => i.installed?.enabled && i.installed.status === 'running').length

  if (installed.length === 0) {
    return (
      <EmptyState
        title="No plugins installed yet"
        hint="Browse the marketplace to find plugins for your stream."
        action={
          <Button size="sm" variant="outline" onClick={goBrowse}>
            Browse Plugins
          </Button>
        }
      />
    )
  }

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
        <span>
          {installed.length} installed
        </span>
        <span aria-hidden className="text-muted-foreground/40">
          ·
        </span>
        <span>{runningCount} running</span>
        {updateCount > 0 && (
          <>
            <span aria-hidden className="text-muted-foreground/40">
              ·
            </span>
            <span className="flex items-center gap-1.5 text-foreground/85">
              <span aria-hidden className="size-1.5 rounded-full bg-primary" />
              {updateCount} update{updateCount === 1 ? '' : 's'} available
            </span>
          </>
        )}
      </div>
      {visible.length === 0 ? (
        <NoMatches query={query.trim()} onClear={clearQuery} />
      ) : (
        <CardGrid>
          {visible.map((item) => (
            <PluginCard
              key={item.id}
              item={item}
              mode="installed"
              onOpen={onOpen}
              onPreview={onPreview}
              onUpdate={onUpdate}
            />
          ))}
        </CardGrid>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Plugin detail page                                                  */
/* ------------------------------------------------------------------ */

type DetailTab = 'settings' | 'permissions' | 'logs'

function SubTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'relative -mb-px flex h-9 items-center gap-1.5 border-b-2 px-0.5 text-[12.5px] font-medium transition-colors outline-none select-none focus-visible:text-foreground',
        active ? 'border-primary text-[#faf9f5]' : 'border-transparent text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}

function PermissionList({ permissions, empty }: { permissions: PluginPermission[]; empty: string }) {
  if (permissions.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-md border border-[#2a2a28] bg-[#131312] px-3 py-2 text-xs text-muted-foreground">
        <IconShieldCheck className="size-3.5 text-emerald-400" />
        {empty}
      </p>
    )
  }
  return (
    <ul className="flex flex-col divide-y divide-[#2a2a28] overflow-hidden rounded-md border border-[#2a2a28] bg-[#131312]">
      {permissions.map((p) => (
        <PermissionLine key={p} permission={p} />
      ))}
    </ul>
  )
}

function InstalledDetailBody({ plugin }: { plugin: InstalledPluginView }) {
  const hasSettings = (plugin.manifest.settings ?? []).length > 0
  const [tab, setTab] = React.useState<DetailTab>(() => (hasSettings ? 'settings' : 'permissions'))

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div role="tablist" aria-label="Plugin details" className="flex items-stretch gap-5 border-b border-[#282826]">
        <SubTab active={tab === 'settings'} onClick={() => setTab('settings')}>
          Settings
        </SubTab>
        <SubTab active={tab === 'permissions'} onClick={() => setTab('permissions')}>
          Permissions <span className="font-normal text-muted-foreground">{plugin.grantedPermissions.length}</span>
        </SubTab>
        <SubTab active={tab === 'logs'} onClick={() => setTab('logs')}>
          Logs <span className="font-normal text-muted-foreground">{plugin.logs.length}</span>
          {plugin.status === 'error' && <span aria-hidden className="size-1.5 rounded-full bg-primary" />}
        </SubTab>
      </div>

      {tab === 'settings' && (
        <div className="flex max-w-2xl flex-col gap-3">
          {plugin.status === 'error' && plugin.error && (
            <div className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/[0.07] px-3 py-2 text-[11.5px] text-[#ff9b93]">
              <IconAlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words select-text">{plugin.error}</span>
            </div>
          )}
          <PluginSettingsForm plugin={plugin} />
        </div>
      )}
      {tab === 'permissions' && (
        <div className="flex max-w-3xl flex-col gap-2">
          <PermissionList permissions={plugin.grantedPermissions} empty="No external permissions (fully isolated)" />
          <p className="text-[11px] text-muted-foreground">
            Plugins run sandboxed and can only use the permissions you approved.
          </p>
        </div>
      )}
      {tab === 'logs' && (
        <div className="flex h-[440px] flex-col">
          <PluginLogsView plugin={plugin} />
        </div>
      )}
    </div>
  )
}

/** Lightbox for one screenshot; arrows step through the set. */
function ScreenshotLightbox({
  urls,
  index,
  name,
  onIndexChange,
  onClose
}: {
  urls: string[]
  index: number | null
  name: string
  onIndexChange: (index: number) => void
  onClose: () => void
}) {
  const open = index !== null
  const [shown, setShown] = React.useState(index ?? 0)
  React.useEffect(() => {
    if (index !== null) setShown(index)
  }, [index])
  const count = urls.length
  const step = React.useCallback(
    (d: number) => {
      if (index === null || count < 2) return
      onIndexChange((index + d + count) % count)
    },
    [index, count, onIndexChange]
  )

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            e.preventDefault()
            step(e.key === 'ArrowRight' ? 1 : -1)
          }
        }}
        className="w-[min(1120px,calc(100vw-4rem))] max-w-none gap-0 overflow-hidden border-[#2a2a2a] bg-[#0a0a0a] p-0 select-none sm:max-w-none"
      >
        <DialogTitle className="sr-only">
          {name} screenshot {shown + 1} of {count}
        </DialogTitle>
        <div className="relative aspect-video max-h-[calc(100vh-7rem)] w-full bg-[#0a0a0a]">
          {urls[shown] && (
            <img
              key={urls[shown]}
              src={urls[shown]}
              alt=""
              draggable={false}
              referrerPolicy="no-referrer"
              className="absolute inset-0 size-full object-contain animate-in fade-in-0 duration-150"
            />
          )}
          {count > 1 && (
            <>
              <button
                type="button"
                aria-label="Previous screenshot"
                onClick={() => step(-1)}
                className="absolute top-1/2 left-3 flex size-8 -translate-y-1/2 items-center justify-center rounded-full border border-[#2a2a2a] bg-[#131312]/85 text-[#faf9f5]/80 transition-colors outline-none hover:bg-[#1c1c1a] hover:text-[#faf9f5] focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <IconChevronLeft className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Next screenshot"
                onClick={() => step(1)}
                className="absolute top-1/2 right-3 flex size-8 -translate-y-1/2 items-center justify-center rounded-full border border-[#2a2a2a] bg-[#131312]/85 text-[#faf9f5]/80 transition-colors outline-none hover:bg-[#1c1c1a] hover:text-[#faf9f5] focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <IconChevronRight className="size-4" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="Close preview"
            onClick={onClose}
            className="absolute top-3 right-3 flex size-8 items-center justify-center rounded-full border border-[#2a2a2a] bg-[#131312]/85 text-[#faf9f5]/80 transition-colors outline-none hover:bg-[#1c1c1a] hover:text-[#faf9f5] focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <IconX className="size-4" />
          </button>
          {count > 1 && (
            <span className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-[#131312]/85 px-2.5 py-0.5 text-[11px] text-[#faf9f5]/75 tabular-nums">
              {shown + 1} / {count}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

function ScreenshotThumb({ url, label, onOpen }: { url: string; label: string; onOpen: () => void }) {
  const [failed, setFailed] = React.useState(false)
  if (failed) return null
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className="group/shot relative aspect-video w-[220px] shrink-0 snap-start overflow-hidden rounded-lg border border-[#2a2a2a] bg-[#0d0d0c] outline-none transition-colors hover:border-[#3a3a38] focus-visible:ring-2 focus-visible:ring-ring/50 @2xl:w-[260px]"
    >
      <img
        src={url}
        alt=""
        draggable={false}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="absolute inset-0 size-full object-cover transition-transform duration-300 group-hover/shot:scale-[1.03]"
      />
    </button>
  )
}

/** Horizontal 16:9 screenshot strip with a lightbox. */
function ScreenshotGallery({ item }: { item: CatalogItem }) {
  const urls = React.useMemo(
    () => (item.screenshots ?? []).map(safeBannerUrl).filter((u): u is string => u !== null),
    [item.screenshots]
  )
  const [openIndex, setOpenIndex] = React.useState<number | null>(null)
  const close = React.useCallback(() => setOpenIndex(null), [])
  if (urls.length === 0) return null
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <SectionTitle
        aside={urls.length > 1 ? <span className="text-[11px] text-muted-foreground tabular-nums">{urls.length}</span> : undefined}
      >
        Screenshots
      </SectionTitle>
      <div className="-mx-1 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]">
        {urls.map((url, i) => (
          <ScreenshotThumb
            key={url}
            url={url}
            label={`Open ${item.name} screenshot ${i + 1}`}
            onOpen={() => setOpenIndex(i)}
          />
        ))}
      </div>
      <ScreenshotLightbox urls={urls} index={openIndex} name={item.name} onIndexChange={setOpenIndex} onClose={close} />
    </section>
  )
}

function ChangelogCard({ item }: { item: CatalogItem }) {
  if (!item.changelog) return null
  return (
    <section className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-[#282826] bg-[#131312] p-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-[12px] font-medium text-foreground/90">What's New</h3>
        {item.changelogVersion && (
          <span className="font-mono text-[11px] text-muted-foreground">v{item.changelogVersion}</span>
        )}
      </div>
      <p className="max-h-72 overflow-y-auto text-[12px] leading-relaxed break-words whitespace-pre-wrap text-foreground/80 select-text [scrollbar-width:thin]">
        {item.changelog}
      </p>
    </section>
  )
}

function AboutRow({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 truncate text-right text-foreground/90', mono && 'font-mono text-[11px]')}>{children}</dd>
    </>
  )
}

function AboutCard({ item, feeds }: { item: CatalogItem; feeds: PluginFeed[] }) {
  const plugin = item.installed
  const tags = itemTags(item)
  return (
    <aside className="flex min-w-0 flex-col gap-3 rounded-lg border border-[#282826] bg-[#131312] p-3.5">
      <h3 className="text-[12px] font-medium text-foreground/90">About</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[11.5px]">
        <AboutRow label="Version" mono>
          v{item.version}
        </AboutRow>
        {plugin?.pendingUpdate && (
          <AboutRow label="Latest" mono>
            v{plugin.pendingUpdate.version}
          </AboutRow>
        )}
        {item.author && <AboutRow label="Author">{item.author}</AboutRow>}
        <AboutRow label="Source">
          <span title={sourceLabel(item, feeds)}>{sourceLabel(item, feeds)}</span>
        </AboutRow>
        {plugin && (
          <AboutRow label="Status">
            <span className="inline-flex items-center gap-1.5">
              <StatusDot plugin={plugin} />
              {runtimeLabel(plugin)}
            </span>
          </AboutRow>
        )}
        {plugin && <AboutRow label="Panel">{plugin.manifest.ui ? 'Yes' : 'Background only'}</AboutRow>}
        <AboutRow label="Plugin ID" mono>
          <span title={item.id}>{item.id}</span>
        </AboutRow>
      </dl>
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-1 border-t border-[#232321] pt-3">
          {tags.map((t) => (
            <TagPill key={t}>{t}</TagPill>
          ))}
        </div>
      )}
    </aside>
  )
}

function PluginDetail({
  item,
  feeds,
  onPreview,
  onUpdate
}: {
  item: CatalogItem
  feeds: PluginFeed[]
  onPreview: PreviewFn
  onUpdate: UpdateFn
}) {
  const { setPlugins } = useDashboard()
  const { openPanel } = useLayout()
  const [busy, setBusy] = React.useState<null | 'install' | 'enable' | 'reload' | 'uninstall' | 'update'>(null)
  const [armed, trigger] = useArmed()
  const { installed: plugin, entry } = item
  const name = item.name

  const run = async (
    key: NonNullable<typeof busy>,
    fn: () => Promise<ActionResult<PluginsState>>,
    success: string,
    failure: string
  ) => {
    setBusy(key)
    try {
      const r = await fn()
      if (r.ok) {
        if (r.data) setPlugins(r.data)
        if (success) toast.success(success)
      } else toast.error(failure, r.error)
    } catch (err) {
      toast.error(failure, errMsg(err))
    } finally {
      setBusy(null)
    }
  }

  const withBusy = async (key: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const install = () => {
    if (!entry) return
    void withBusy('install', () =>
      onPreview(() => window.stagehand.plugins.previewFromFeed({ feedUrl: entry.feedUrl, pluginId: entry.id }))
    )
  }

  const uninstall = () => {
    if (!plugin || !trigger()) return
    void run('uninstall', () => window.stagehand.plugins.uninstall(plugin.id), `Uninstalled ${name}`, `Could not uninstall ${name}`)
  }

  const update = plugin?.pendingUpdate
  const canOpen = Boolean(plugin?.manifest.ui && plugin.enabled)
  const canSetup = Boolean(plugin?.manifest.setupUi && plugin.enabled)

  const openSetup = async () => {
    if (!plugin) return
    try {
      const r = await window.stagehand.plugins.openSetup(plugin.id)
      if (!r.ok) toast.error(`Could not open ${name} setup`, r.error)
    } catch (err) {
      toast.error(`Could not open ${name} setup`, errMsg(err))
    }
  }

  return (
    <div className="flex w-full flex-col gap-5">
      {/* Hero */}
      <section className="overflow-hidden rounded-xl border border-[#282826] bg-[#131312]">
        <PluginBanner item={item} emblem={false} className="h-[112px] border-b border-[#232321] @2xl:h-[168px]">
          {update && <BannerBadge tone="update">Update available</BannerBadge>}
        </PluginBanner>
        <div className="flex flex-col gap-3 px-4 pt-3 pb-4 @2xl:flex-row @2xl:items-start @2xl:gap-4 @2xl:px-5">
          <span className="relative -mt-11 flex size-16 shrink-0 items-center justify-center rounded-2xl border border-[#2f2f2d] bg-[#0d0d0c] text-[#faf9f5] shadow-[0_12px_30px_-12px_rgba(0,0,0,0.95)] ring-4 ring-[#131312]">
            <PluginIcon icon={item.icon} className="size-7" />
          </span>

          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <h2 className="min-w-0 truncate font-display text-[19px] font-semibold tracking-wide text-[#faf9f5]">{name}</h2>
              <span className="shrink-0 font-mono text-[11.5px] text-muted-foreground">v{item.version}</span>
            </div>
            <div className="flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-muted-foreground">
              {item.author && <span>by {item.author}</span>}
              {item.author && (
                <span aria-hidden className="text-muted-foreground/40">
                  ·
                </span>
              )}
              <span className="truncate">{sourceLabel(item, feeds)}</span>
              {plugin && (
                <>
                  <span aria-hidden className="text-muted-foreground/40">
                    ·
                  </span>
                  <span className="flex items-center gap-1.5">
                    <StatusDot plugin={plugin} />
                    {runtimeLabel(plugin)}
                  </span>
                </>
              )}
            </div>
            {item.description && (
              <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-foreground/80">{item.description}</p>
            )}
          </div>

          {/* Actions */}
          {plugin ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 @2xl:max-w-[50%] @2xl:justify-end">
              {canOpen && (
                <Button size="sm" onClick={() => openPanel(appPanelId(`plugin:${plugin.id}`))}>
                  <IconExternalLink />
                  Open
                </Button>
              )}
              {update && (
                <Button
                  size="sm"
                  variant={canOpen ? 'outline' : 'default'}
                  disabled={busy !== null}
                  onClick={() => void withBusy('update', () => onUpdate(plugin))}
                >
                  {busy === 'update' ? <Spinner className="text-current" /> : <IconDownload />}
                  Update to v{update.version}
                </Button>
              )}
              <label className="flex h-7 items-center gap-2 rounded-md border border-[#2a2a28] px-2.5 text-[11.5px] text-foreground/85">
                <Switch
                  size="sm"
                  checked={plugin.enabled}
                  disabled={busy === 'enable'}
                  aria-label={plugin.enabled ? `Disable ${name}` : `Enable ${name}`}
                  onCheckedChange={(v) =>
                    void run(
                      'enable',
                      () => window.stagehand.plugins.setEnabled(plugin.id, v),
                      '',
                      `Could not ${v ? 'enable' : 'disable'} ${name}`
                    )
                  }
                />
                Enabled
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null || !plugin.enabled}
                onClick={() =>
                  void run('reload', () => window.stagehand.plugins.reload(plugin.id), `Reloaded ${name}`, `Could not reload ${name}`)
                }
              >
                <IconRefresh className={cn(busy === 'reload' && 'animate-spin')} />
                Reload
              </Button>
              {canSetup && (
                <Button size="sm" variant="outline" onClick={() => void openSetup()} title="Open this plugin's setup window">
                  <IconWand />
                  Setup
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy === 'uninstall'}
                onClick={uninstall}
                aria-label={armed ? `Click again to uninstall ${name}` : `Uninstall ${name}`}
                className={cn('hover:text-[#ff7a70]', armed && 'bg-destructive/15 text-[#ff7a70] hover:bg-destructive/25')}
              >
                {busy === 'uninstall' ? <Spinner /> : <IconTrash />}
                {armed ? 'Confirm Uninstall' : 'Uninstall'}
              </Button>
            </div>
          ) : (
            <div className="flex shrink-0 flex-col gap-1.5 @2xl:items-end">
              <Button size="sm" disabled={busy !== null || !entry} onClick={install}>
                {busy === 'install' ? <Spinner className="text-current" /> : <IconDownload />}
                Install
              </Button>
              <span className="text-[11px] text-muted-foreground">You'll review permissions first.</span>
            </div>
          )}
        </div>
      </section>

      {update && update.newPermissions.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-primary/30 bg-primary/[0.06] px-3.5 py-2.5">
          <span className="text-[11.5px] text-foreground/85">
            v{update.version} requests new permissions — you'll review them before updating:
          </span>
          <ul className="flex flex-col">
            {update.newPermissions.map((p) => (
              <PermissionLine key={p} permission={p} isNew compact />
            ))}
          </ul>
        </div>
      )}

      <ScreenshotGallery item={item} />

      {/* Body + about */}
      <div className="grid gap-5 @4xl:grid-cols-[minmax(0,1fr)_300px]">
        {plugin ? (
          <InstalledDetailBody key={plugin.id} plugin={plugin} />
        ) : (
          <div className="flex min-w-0 flex-col gap-5">
            <section className="flex max-w-3xl flex-col gap-2">
              <SectionTitle>Permissions</SectionTitle>
              {entry?.permissions ? (
                <PermissionList permissions={entry.permissions} empty="No external permissions (fully isolated)" />
              ) : (
                <p className="text-[11.5px] text-muted-foreground">No special permissions listed.</p>
              )}
              <p className="text-[11px] text-muted-foreground">
                The exact permissions are confirmed from the plugin's manifest before install.
              </p>
            </section>
            {item.feed && (
              <section className="flex max-w-3xl flex-col gap-2">
                <SectionTitle>Collection</SectionTitle>
                <div className="flex items-center gap-2.5 rounded-md border border-[#2a2a28] bg-[#131312] px-3 py-2">
                  <IconWorld className="size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[12px] text-foreground/90">
                      {feedLabel(item.feed)}
                      {item.feed.builtIn && <BuiltInPill />}
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-muted-foreground/70" title={item.feed.url}>
                      {item.feed.url}
                    </div>
                  </div>
                </div>
              </section>
            )}
          </div>
        )}
        <div className="flex min-w-0 flex-col gap-5 self-start">
          <ChangelogCard item={item} />
          <AboutCard item={item} feeds={feeds} />
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Sources                                                             */
/* ------------------------------------------------------------------ */

function BuiltInPill() {
  return (
    <span className="rounded-full border border-[#2a2a28] bg-[#181817] px-1.5 py-px text-[9.5px] font-medium tracking-wide text-muted-foreground uppercase">
      Built-in
    </span>
  )
}

function SourceCard({
  Icon,
  title,
  description,
  highlight,
  ref,
  className,
  children
}: {
  Icon: IconComponent
  title: string
  description: React.ReactNode
  highlight?: boolean
  ref?: React.Ref<HTMLElement>
  className?: string
  children: React.ReactNode
}) {
  return (
    <section
      ref={ref}
      className={cn(
        'flex min-w-0 scroll-mt-4 flex-col gap-3 rounded-lg border border-[#282826] bg-[#131312] p-4 transition-[border-color,box-shadow] duration-500',
        highlight && 'border-primary/50 shadow-[0_0_0_3px_rgba(200,50,50,0.12)]',
        className
      )}
    >
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[#2a2a28] bg-[#0a0a0a] text-foreground/85">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium text-[#faf9f5]">{title}</h3>
          <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{description}</p>
        </div>
      </div>
      {children}
    </section>
  )
}

function FeedRow({ feed }: { feed: PluginFeed }) {
  const { setPlugins } = useDashboard()
  const [busy, setBusy] = React.useState(false)
  const count = feed.entries.length
  const synced = feed.lastSyncedAt
    ? (() => {
        const rel = formatRelativeShort(feed.lastSyncedAt, Date.now())
        return rel === 'now' ? 'synced just now' : `synced ${rel} ago`
      })()
    : 'not synced yet'

  const remove = async () => {
    setBusy(true)
    try {
      setPlugins(await window.stagehand.plugins.removeFeed(feed.url))
      toast.info('Collection removed', feedLabel(feed))
    } catch (err) {
      toast.error('Could not remove collection', errMsg(err))
      setBusy(false)
    }
  }

  return (
    <li className="flex items-center gap-3 bg-[#0a0a0a] py-2.5 pr-2 pl-3">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-[#2a2a28] bg-[#131312] text-muted-foreground">
        {feed.builtIn ? <IconShieldCheck className="size-3.5 text-foreground/80" /> : <IconWorld className="size-3.5" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12.5px] font-medium text-foreground/90">{feedLabel(feed)}</span>
          {feed.builtIn && <BuiltInPill />}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground">
          {!feed.builtIn && (
            <>
              <span className="truncate font-mono text-muted-foreground/70" title={feed.url}>
                {feedRepo(feed.url) ?? hostFromUrl(feed.url)}
              </span>
              <span aria-hidden className="text-muted-foreground/40">
                ·
              </span>
            </>
          )}
          <span className="shrink-0">
            {count} plugin{count === 1 ? '' : 's'}
          </span>
          <span aria-hidden className="text-muted-foreground/40">
            ·
          </span>
          <span className="shrink-0">{synced}</span>
        </div>
        {feed.error && (
          <div className="truncate text-[10.5px] text-[#ff9b93]/85" title={feed.error}>
            {feed.error}
          </div>
        )}
      </div>
      {!feed.builtIn && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Remove ${feedLabel(feed)}`}
          title="Remove collection"
          disabled={busy}
          className="hover:text-[#ff7a70]"
          onClick={() => void remove()}
        >
          {busy ? <Spinner /> : <IconX />}
        </Button>
      )}
    </li>
  )
}

type SourcesTarget = 'github' | 'collection'
interface SourcesFocus {
  target: SourcesTarget
  nonce: number
}

function SourcesTab({ onPreview, focus }: { onPreview: PreviewFn; focus: SourcesFocus | null }) {
  const { plugins, setPlugins } = useDashboard()
  const [repo, setRepo] = React.useState('')
  const [inspecting, setInspecting] = React.useState(false)
  const [loadingLocal, setLoadingLocal] = React.useState(false)
  const [feedInput, setFeedInput] = React.useState('')
  const [adding, setAdding] = React.useState(false)
  const [autoBusy, setAutoBusy] = React.useState(false)
  const [highlight, setHighlight] = React.useState<SourcesTarget | null>(null)
  const githubCardRef = React.useRef<HTMLElement>(null)
  const githubInputRef = React.useRef<HTMLInputElement>(null)
  const collectionCardRef = React.useRef<HTMLElement>(null)
  const feedInputRef = React.useRef<HTMLInputElement>(null)

  // Built-in collection always first.
  const feeds = React.useMemo(
    () => [...plugins.feeds].sort((a, b) => Number(Boolean(b.builtIn)) - Number(Boolean(a.builtIn))),
    [plugins.feeds]
  )

  // Jump from the "+ Add" menu: scroll the card into view, focus its input, flash it.
  React.useEffect(() => {
    if (!focus) return
    const card = focus.target === 'github' ? githubCardRef.current : collectionCardRef.current
    const input = focus.target === 'github' ? githubInputRef.current : feedInputRef.current
    const frame = requestAnimationFrame(() => {
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      input?.focus({ preventScroll: true })
    })
    setHighlight(focus.target)
    const t = setTimeout(() => setHighlight(null), 1400)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(t)
    }
  }, [focus])

  const inspectGithub = async () => {
    const value = repo.trim()
    if (!value) return
    setInspecting(true)
    try {
      await onPreview(() => window.stagehand.plugins.previewFromGithub(value))
    } finally {
      setInspecting(false)
    }
  }

  const loadLocal = async () => {
    setLoadingLocal(true)
    try {
      await onPreview(() => window.stagehand.plugins.previewFromLocalFolder())
    } finally {
      setLoadingLocal(false)
    }
  }

  const addFeed = async () => {
    const value = feedInput.trim()
    if (!value) return
    setAdding(true)
    try {
      const r = await window.stagehand.plugins.addFeed(value)
      if (r.ok) {
        if (r.data) setPlugins(r.data)
        setFeedInput('')
        toast.success('Collection added', value)
      } else toast.error('Could not add collection', r.error)
    } catch (err) {
      toast.error('Could not add collection', errMsg(err))
    } finally {
      setAdding(false)
    }
  }

  const setAuto = async (v: boolean) => {
    setAutoBusy(true)
    try {
      setPlugins(await window.stagehand.plugins.setAutoUpdate(v))
    } catch (err) {
      toast.error('Could not change auto-update', errMsg(err))
    } finally {
      setAutoBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3.5">
      <p className="text-[12px] leading-relaxed text-muted-foreground">
        Stagehand includes the official <span className="text-foreground/85">Stagehand Plugins</span> collection
        automatically. You can also install individual plugins from GitHub or a local folder, or subscribe to
        third-party collections.
      </p>

      <div className="grid grid-cols-1 gap-3.5 @2xl:grid-cols-2">
        <SourceCard
          ref={githubCardRef}
          highlight={highlight === 'github'}
          Icon={IconBrandGithub}
          title="Install from GitHub"
          description="Install a single plugin directly from any public GitHub repository that publishes a Stagehand release."
        >
          <form
            className="mt-auto flex gap-1.5"
            onSubmit={(e) => {
              e.preventDefault()
              void inspectGithub()
            }}
          >
            <Input
              ref={githubInputRef}
              aria-label="GitHub plugin repository"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="owner/repo, e.g. TheJoshJ/my-plugin"
              className="font-mono text-[11px]"
            />
            <Button type="submit" variant="outline" disabled={!repo.trim() || inspecting}>
              {inspecting ? <Spinner /> : <IconDownload />}
              Install
            </Button>
          </form>
        </SourceCard>

        <SourceCard
          Icon={IconFolderOpen}
          title="Load from Local Folder"
          description="Load a plugin folder straight from your computer — ideal for building or testing your own plugins."
        >
          <div className="mt-auto">
            <Button variant="outline" disabled={loadingLocal} onClick={() => void loadLocal()}>
              {loadingLocal ? <Spinner /> : <IconFolderOpen />}
              Choose Folder…
            </Button>
          </div>
        </SourceCard>
      </div>

      <SourceCard
        ref={collectionCardRef}
        highlight={highlight === 'collection'}
        Icon={IconWorld}
        title="Plugin Collections"
        description={
          <>
            Collections are community plugin repositories (<code className="font-mono text-[10.5px]">plugins.json</code>
            ). Adding one lets you browse its plugins in the marketplace and checks for updates automatically.
          </>
        }
      >
        {feeds.length > 0 && (
          <ul className="flex flex-col divide-y divide-[#2a2a28] overflow-hidden rounded-md border border-[#2a2a28]">
            {feeds.map((feed) => (
              <FeedRow key={feed.url} feed={feed} />
            ))}
          </ul>
        )}
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            void addFeed()
          }}
        >
          <Input
            ref={feedInputRef}
            aria-label="Collection repository or URL"
            value={feedInput}
            onChange={(e) => setFeedInput(e.target.value)}
            placeholder="owner/repo or https://…/plugins.json"
            className="font-mono text-[11px]"
          />
          <Button type="submit" variant="outline" disabled={!feedInput.trim() || adding}>
            {adding ? <Spinner /> : <IconPlus />}
            Add Collection
          </Button>
        </form>
      </SourceCard>

      <section className="flex items-center gap-3 rounded-lg border border-[#282826] bg-[#131312] px-4 py-3.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[#2a2a28] bg-[#0a0a0a] text-foreground/85">
          <IconRefresh className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-[#faf9f5]">Automatically install compatible updates</div>
          <p className="mt-0.5 text-[11.5px] text-muted-foreground">
            Updates that request new permissions always wait for your approval.
          </p>
        </div>
        <Switch
          checked={plugins.autoUpdateEnabled}
          disabled={autoBusy}
          aria-label="Automatically install compatible updates"
          onCheckedChange={(v) => void setAuto(v)}
        />
      </section>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Top bar pieces                                                      */
/* ------------------------------------------------------------------ */

function FlatTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={cn(
        'relative -mb-px flex shrink-0 items-center gap-1 border-b-2 px-0.5 text-[12.5px] font-medium whitespace-nowrap transition-colors outline-none select-none focus-visible:text-foreground',
        active ? 'border-primary text-[#faf9f5]' : 'border-transparent text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  )
}

const ADD_ROW =
  'flex w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-[#2a2927] focus-visible:bg-[#2a2927]'

function AddMenu({
  onGithub,
  onLocal,
  onCollection
}: {
  onGithub: () => void
  onLocal: () => void
  onCollection: () => void
}) {
  const [open, setOpen] = React.useState(false)
  const skipReturnFocus = React.useRef(false)
  const pick = (fn: () => void) => () => {
    skipReturnFocus.current = true
    setOpen(false)
    fn()
  }
  const rows: Array<{ Icon: IconComponent; label: string; hint: string; onClick: () => void }> = [
    { Icon: IconBrandGithub, label: 'Install from GitHub…', hint: 'A public repo with a Stagehand release', onClick: onGithub },
    { Icon: IconFolderOpen, label: 'Load local folder…', hint: 'Pick a plugin folder on this computer', onClick: onLocal },
    { Icon: IconWorld, label: 'Add plugin collection…', hint: 'Subscribe to a plugins.json catalog', onClick: onCollection }
  ]

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) skipReturnFocus.current = false
        setOpen(next)
      }}
    >
      <PopoverTrigger
        aria-label="Add plugin"
        title="Add a plugin or collection"
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[#2f2f2d] bg-[#1a1a18] px-2 text-[11.5px] font-medium text-[#faf9f5] transition-colors outline-none hover:border-[#3a3a38] hover:bg-[#222220] focus-visible:ring-2 focus-visible:ring-ring/50 data-popup-open:border-[#3a3a38] data-popup-open:bg-[#222220]"
      >
        <IconPlus className="size-3.5" />
        <span className="hidden @lg:inline">Add</span>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-64 p-1 select-none"
        finalFocus={() => !skipReturnFocus.current}
      >
        {rows.map(({ Icon, label, hint, onClick }) => (
          <button key={label} type="button" className={ADD_ROW} onClick={pick(onClick)}>
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="text-[12px] text-[#faf9f5]">{label}</span>
              <span className="text-[10.5px] text-muted-foreground">{hint}</span>
            </span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}

/* ------------------------------------------------------------------ */
/* Panel (docked as the `plugins` panel)                               */
/* ------------------------------------------------------------------ */

type TabKey = ListTab | 'sources'

/** What the permission review screen is confirming. */
type Review =
  | { kind: 'install'; preview: PluginInstallPreview }
  | { kind: 'update'; plugin: InstalledPluginView; data: ReviewData }

/**
 * Plugin marketplace, docked as the `plugins` panel. The dock pane supplies the
 * title header; this renders the Browse / Installed / Sources bar, the card
 * grids, drill-in plugin pages and the permission review screen.
 * Unmounting (closing the panel) discards any pending install preview.
 */
export function PluginsPanel() {
  const { focusedPluginId, settingsOpen, addAppOpen } = useShell()
  const { plugins, setPlugins } = useDashboard()
  const { visiblePanels } = useLayout()
  const visible = visiblePanels.has('plugins')
  const [tab, setTab] = React.useState<TabKey>(() =>
    focusedPluginId && plugins.plugins.some((p) => p.id === focusedPluginId) ? 'installed' : 'browse'
  )
  const [detailId, setDetailId] = React.useState<string | null>(focusedPluginId)
  const [query, setQuery] = React.useState('')
  const [review, setReview] = React.useState<Review | null>(null)
  const [confirming, setConfirming] = React.useState(false)
  const [sourcesFocus, setSourcesFocus] = React.useState<SourcesFocus | null>(null)
  const reviewRef = React.useRef(review)
  reviewRef.current = review
  const bodyRef = React.useRef<HTMLDivElement>(null)
  const listScrollRef = React.useRef<Partial<Record<TabKey, number>>>({})
  const { refresh, refreshing } = useFeedRefresh()
  const busyRefreshing = refreshing || plugins.checkingUpdates

  const catalog = React.useMemo(() => buildCatalog(plugins.feeds, plugins.plugins), [plugins.feeds, plugins.plugins])
  const detailItem = detailId ? (catalog.find((i) => i.id === detailId) ?? null) : null
  const installedCount = plugins.plugins.length
  const updateCount = plugins.plugins.filter((p) => p.pendingUpdate).length

  /** Show a plugin page, staying on Browse/Installed (Sources falls back to Installed). */
  const showPlugin = React.useCallback((id: string) => {
    setTab((t) => (t === 'sources' ? 'installed' : t))
    setDetailId(id)
  }, [])

  // Opening on a specific plugin jumps straight to its page.
  React.useEffect(() => {
    if (focusedPluginId) showPlugin(focusedPluginId)
  }, [focusedPluginId, showPlugin])

  // A plugin page whose plugin disappeared entirely (standalone uninstall) falls back to the list.
  React.useEffect(() => {
    if (detailId && !detailItem) setDetailId(null)
  }, [detailId, detailItem])

  const discardPreview = (r: Review | null) => {
    if (r?.kind === 'install') void window.stagehand.plugins.cancelPreview(r.preview.previewId).catch(() => {})
  }

  const cancelReview = React.useCallback(() => {
    discardPreview(reviewRef.current)
    setReview(null)
  }, [])

  // Discard any pending preview when the panel unmounts.
  React.useEffect(() => () => discardPreview(reviewRef.current), [])

  const openDetail = React.useCallback(
    (id: string) => {
      listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
      setDetailId(id)
    },
    [tab]
  )

  const backToList = React.useCallback(() => setDetailId(null), [])

  const switchTab = (next: TabKey) => {
    if (!detailId) listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
    setDetailId(null)
    setTab(next)
  }

  // Reset scroll when switching views; restore a list's position when coming back to it.
  const showDetail = !review && tab !== 'sources' && Boolean(detailItem)
  const viewKey = review ? `review:${review.kind}` : showDetail ? `detail:${detailId}` : `list:${tab}`
  React.useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = viewKey.startsWith('list:') ? (listScrollRef.current[tab] ?? 0) : 0
  }, [viewKey, tab])

  // Escape: leave the review screen, or return from a plugin page to its tab.
  React.useEffect(() => {
    if (!visible || settingsOpen || addAppOpen) return
    if (!review && !showDetail) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (document.querySelector('[data-slot="select-content"], [data-slot="popover-content"], [data-slot="dialog-content"]'))
        return
      e.preventDefault()
      if (reviewRef.current) {
        if (!confirming) cancelReview()
      } else backToList()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, settingsOpen, addAppOpen, review, showDetail, confirming, cancelReview, backToList])

  const onPreview = React.useCallback<PreviewFn>(async (fn) => {
    try {
      const r = await fn()
      if (r.ok && r.data) {
        discardPreview(reviewRef.current)
        setReview({ kind: 'install', preview: r.data })
      } else if (r.error !== 'cancelled') {
        toast.error('Could not inspect plugin', r.error)
      }
    } catch (err) {
      toast.error('Could not inspect plugin', errMsg(err))
    }
  }, [])

  const approveUpdate = React.useCallback(
    async (plugin: InstalledPluginView): Promise<boolean> => {
      const update = plugin.pendingUpdate
      if (!update) return false
      try {
        const r = await window.stagehand.plugins.approveUpdate(plugin.id)
        if (r.ok) {
          if (r.data) setPlugins(r.data)
          toast.success(`Updated ${plugin.manifest.name}`, `v${update.version}`)
          return true
        }
        toast.error(`Could not update ${plugin.manifest.name}`, r.error)
      } catch (err) {
        toast.error(`Could not update ${plugin.manifest.name}`, errMsg(err))
      }
      return false
    },
    [setPlugins]
  )

  // Updates that ask for new permissions go through the review screen first.
  const onUpdate = React.useCallback<UpdateFn>(
    async (plugin) => {
      const update = plugin.pendingUpdate
      if (!update) return
      if (update.newPermissions.length === 0) {
        await approveUpdate(plugin)
        return
      }
      discardPreview(reviewRef.current)
      setReview({
        kind: 'update',
        plugin,
        data: {
          manifest: update.manifest,
          source: plugin.source,
          alreadyInstalledVersion: plugin.manifest.version,
          newPermissions: update.newPermissions,
          sha256: update.sha256
        }
      })
    },
    [approveUpdate]
  )

  const confirmReview = async () => {
    if (!review) return
    setConfirming(true)
    try {
      if (review.kind === 'update') {
        if (!(await approveUpdate(review.plugin))) return
        setReview(null)
        showPlugin(review.plugin.id)
        return
      }
      const { manifest, alreadyInstalledVersion, previewId } = review.preview
      const r = await window.stagehand.plugins.confirmInstall(previewId)
      if (r.ok) {
        if (r.data) setPlugins(r.data)
        setReview(null)
        showPlugin(manifest.id)
        toast.success(
          alreadyInstalledVersion ? `Updated ${manifest.name}` : `Installed ${manifest.name}`,
          `v${manifest.version}`
        )
      } else toast.error('Install failed', r.error)
    } catch (err) {
      toast.error('Install failed', errMsg(err))
    } finally {
      setConfirming(false)
    }
  }

  const jumpToSources = (target: SourcesTarget) => {
    if (!detailId) listScrollRef.current[tab] = bodyRef.current?.scrollTop ?? 0
    setDetailId(null)
    setTab('sources')
    setSourcesFocus({ target, nonce: Date.now() })
  }

  const reviewData: ReviewData | null = review ? (review.kind === 'install' ? review.preview : review.data) : null
  const clearQuery = () => setQuery('')

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#0a0a0a] select-none">
      <div className="@container flex h-10 shrink-0 items-stretch gap-3 border-b border-[#282826] bg-[#0d0d0c] px-3">
        {reviewData ? (
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="xs"
              disabled={confirming}
              onClick={cancelReview}
              className="-ml-1.5 text-muted-foreground hover:text-foreground"
            >
              <IconArrowLeft />
              Back
            </Button>
            <span className="truncate font-display text-[13px] font-medium tracking-wide">
              {reviewData.alreadyInstalledVersion ? 'Review Update' : 'Review Permissions'}
            </span>
          </div>
        ) : showDetail && detailItem ? (
          <div className="flex min-w-0 items-center gap-1.5">
            <Button
              variant="ghost"
              size="xs"
              onClick={backToList}
              title={`Back to ${tab === 'installed' ? 'Installed' : 'Browse'} (Esc)`}
              className="-ml-1.5 text-muted-foreground hover:text-foreground"
            >
              <IconArrowLeft />
              Back
            </Button>
            <span aria-hidden className="text-[12px] text-muted-foreground/40">
              /
            </span>
            <span className="truncate text-[12px] text-muted-foreground">
              {tab === 'installed' ? 'Installed' : 'Browse'}
            </span>
            <IconChevronRight aria-hidden className="size-3 shrink-0 text-muted-foreground/50" />
            <span className="truncate text-[12px] font-medium text-foreground/90">{detailItem.name}</span>
          </div>
        ) : (
          <>
            <div role="tablist" aria-label="Plugins" className="flex shrink-0 items-stretch gap-4">
              <FlatTab active={tab === 'browse'} onClick={() => switchTab('browse')}>
                Browse
              </FlatTab>
              <FlatTab active={tab === 'installed'} onClick={() => switchTab('installed')}>
                Installed
                <span className="font-normal text-muted-foreground">({installedCount})</span>
                {updateCount > 0 && (
                  <span
                    aria-label={`${updateCount} update${updateCount === 1 ? '' : 's'} available`}
                    title={`${updateCount} update${updateCount === 1 ? '' : 's'} available`}
                    className="ml-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9.5px] font-semibold text-primary-foreground"
                  >
                    {updateCount}
                  </span>
                )}
              </FlatTab>
              <FlatTab active={tab === 'sources'} onClick={() => switchTab('sources')}>
                Sources
              </FlatTab>
            </div>
            <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5">
              {tab !== 'sources' && (
                <div className="relative w-full max-w-[240px] min-w-[96px]">
                  <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/70" />
                  <Input
                    aria-label={tab === 'installed' ? 'Search installed plugins' : 'Search plugins'}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && query) {
                        e.preventDefault()
                        setQuery('')
                      }
                    }}
                    placeholder="Search plugins…"
                    className="h-7 pr-7 pl-7 text-[12px]"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={clearQuery}
                      className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <IconX className="size-3" />
                    </button>
                  )}
                </div>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Refresh collections and check for updates"
                title="Refresh collections & check for updates"
                disabled={busyRefreshing}
                onClick={() => void refresh()}
                className="shrink-0"
              >
                <IconRefresh className={cn(busyRefreshing && 'animate-spin')} />
              </Button>
              <AddMenu
                onGithub={() => jumpToSources('github')}
                onLocal={() => void onPreview(() => window.stagehand.plugins.previewFromLocalFolder())}
                onCollection={() => jumpToSources('collection')}
              />
            </div>
          </>
        )}
      </div>

      <div ref={bodyRef} className="@container min-h-0 flex-1 overflow-y-auto">
        {reviewData ? (
          <div className="mx-auto flex w-full max-w-[680px] flex-col gap-5 px-4 py-5">
            <PermissionReview preview={reviewData} />
            <div className="flex justify-end gap-2 border-t border-[#282826] pt-4">
              <Button variant="ghost" size="sm" disabled={confirming} onClick={cancelReview}>
                Cancel
              </Button>
              <Button size="sm" disabled={confirming} onClick={() => void confirmReview()}>
                {confirming && <Spinner className="text-current" />}
                {reviewData.alreadyInstalledVersion ? 'Approve & Update' : 'Approve & Install'}
              </Button>
            </div>
          </div>
        ) : (
          <div className="w-full px-4 py-4">
            {tab === 'sources' ? (
              <SourcesTab onPreview={onPreview} focus={sourcesFocus} />
            ) : showDetail && detailItem ? (
              <PluginDetail
                key={detailItem.id}
                item={detailItem}
                feeds={plugins.feeds}
                onPreview={onPreview}
                onUpdate={onUpdate}
              />
            ) : tab === 'installed' ? (
              <InstalledView
                items={catalog}
                query={query}
                clearQuery={clearQuery}
                onOpen={openDetail}
                onPreview={onPreview}
                onUpdate={onUpdate}
                goBrowse={() => switchTab('browse')}
              />
            ) : (
              <BrowseView
                items={catalog}
                query={query}
                clearQuery={clearQuery}
                onOpen={openDetail}
                onPreview={onPreview}
                onUpdate={onUpdate}
                goSources={() => switchTab('sources')}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
