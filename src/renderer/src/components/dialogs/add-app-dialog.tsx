import * as React from 'react'
import { IconAlertCircle, IconCheck, IconPlus, IconRefresh, IconSearch, IconTrash, IconUpload } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView, HERO_ICON_LIST, searchHeroIcons } from '@/lib/app-icons'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { appPanelId } from '@/lib/layout-tree'
import { navigateChoices } from '@/components/ui/tab-navigation'
import { SubLabel } from './settings/general-section'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import type { AppIcon, LeftAppItem } from '@shared/types'

type IconMode = 'favicon' | 'heroicon' | 'image'

const ICON_MODES: Array<{ value: IconMode; label: string }> = [
  { value: 'favicon', label: 'Favicon' },
  { value: 'heroicon', label: 'Heroicons' },
  { value: 'image', label: 'Upload' }
]

const ACCEPTED_IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif'
const UPLOAD_SIZE = 96
const MAX_INLINE_SVG_BYTES = 24 * 1024
const DEFAULT_HERO_ICON = 'GlobeAltIcon'

function normalizeUrl(raw: string): string {
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
}

function isValidUrl(raw: string): boolean {
  if (!raw) return false
  try {
    const u = new URL(normalizeUrl(raw))
    return u.hostname.includes('.') || u.hostname === 'localhost'
  } catch {
    return false
  }
}

/** Public favicon service used when the main-process lookup is unavailable or finds nothing. */
function fallbackFaviconUrl(target: string): string | null {
  try {
    const { hostname } = new URL(target)
    // Skip local / IP hosts — a public favicon service can't see them.
    const isLocal =
      !hostname ||
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      /^[\d.]+$/.test(hostname) ||
      hostname.includes(':')
    if (isLocal) return null
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`
  } catch {
    return null
  }
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Unsupported image'))
    img.src = src
  })
}

/** Small SVGs are kept as-is; everything else is center-cropped to a 96×96 PNG. */
async function imageFileToIconDataUrl(file: File): Promise<string> {
  const source = await readAsDataUrl(file)
  if (file.type === 'image/svg+xml' && file.size <= MAX_INLINE_SVG_BYTES) return source

  const img = await loadImage(source)
  const w = img.naturalWidth || UPLOAD_SIZE
  const h = img.naturalHeight || UPLOAD_SIZE
  const side = Math.min(w, h)
  const canvas = document.createElement('canvas')
  canvas.width = UPLOAD_SIZE
  canvas.height = UPLOAD_SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, UPLOAD_SIZE, UPLOAD_SIZE)
  return canvas.toDataURL('image/png')
}

function IconPreview({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-field text-muted-foreground',
        className
      )}
    >
      {children}
    </span>
  )
}

function FaviconPicker({
  url,
  faviconUrl,
  loading,
  onRefresh
}: {
  url: string
  faviconUrl: string | null
  loading: boolean
  onRefresh: () => void
}) {
  const valid = isValidUrl(url.trim())
  return (
    <div className="flex h-8 items-center gap-2.5">
      <IconPreview>
        {loading ? <Spinner /> : <AppIconView icon={{ type: 'favicon', url: faviconUrl ?? undefined }} className="size-4" />}
      </IconPreview>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground select-none">
        {!valid ? 'Enter a URL first' : loading ? 'Fetching…' : faviconUrl ? new URL(normalizeUrl(url.trim())).hostname : 'No favicon found'}
      </span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label="Refresh favicon" title="Refresh" disabled={!valid || loading} onClick={onRefresh}>
        <IconRefresh className={cn(loading && 'animate-spin')} />
      </Button>
    </div>
  )
}

function HeroIconPicker({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const [query, setQuery] = React.useState('')
  const results = React.useMemo(() => searchHeroIcons(query), [query])

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <IconSearch className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search icons"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${Math.floor(HERO_ICON_LIST.length / 100) * 100}+ icons…`}
          className="pl-8"
        />
      </div>
      <div
        role="radiogroup"
        onKeyDown={navigateChoices}
        aria-label="Icon"
        className="grid max-h-[130px] auto-rows-9 grid-cols-12 gap-1 overflow-y-auto rounded-md border border-border bg-[#0f0f0f] p-1.5"
      >
        {results.map(({ name, searchLabel, Component }, i) => {
          const active = value === name
          return (
            <button
              key={name}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active || (i === 0 && !results.some(item => item.name === value)) ? 0 : -1}
              aria-label={searchLabel}
              title={searchLabel}
              onClick={() => onChange(name)}
              className={cn(
                'flex size-9 items-center justify-center rounded-[4px] border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                active
                  ? 'border-foreground bg-hover text-foreground'
                  : 'border-transparent text-muted-foreground hover:bg-[#1c1c1a] hover:text-foreground'
              )}
            >
              <Component className="size-[18px]" aria-hidden />
            </button>
          )
        })}
        {results.length === 0 && (
          <p className="col-span-8 py-4 text-center text-xs text-muted-foreground">No matches</p>
        )}
      </div>
    </div>
  )
}

function ImageUploadPicker({ value, onChange }: { value: string | null; onChange: (dataUrl: string) => void }) {
  const inputRef = React.useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = React.useState(false)
  const [busy, setBusy] = React.useState(false)

  const handleFile = async (file: File | undefined) => {
    if (!file) return
    if (!ACCEPTED_IMAGE_TYPES.split(',').includes(file.type)) {
      toast.error('Unsupported file', 'Use PNG, JPEG, WebP, SVG or GIF.')
      return
    }
    setBusy(true)
    try {
      onChange(await imageFileToIconDataUrl(file))
    } catch (err) {
      toast.error('Could not load image', err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      onClick={() => inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        void handleFile(e.dataTransfer.files[0])
      }}
      className={cn(
        'flex h-11 w-full items-center gap-2.5 rounded-md border border-dashed px-2.5 text-left transition-colors outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60',
        dragging ? 'border-foreground bg-hover' : 'border-[#363634] hover:border-[#4a4945]'
      )}
    >
      <span className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
        {busy ? (
          <Spinner />
        ) : value ? (
          <AppIconView icon={{ type: 'image', dataUrl: value }} className="size-6" />
        ) : (
          <IconUpload className="size-4" />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs font-medium">
        {value ? 'Replace image' : 'Choose or drop an image'}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">PNG · JPEG · WebP · SVG · GIF</span>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_IMAGE_TYPES}
        className="hidden"
        onChange={(e) => {
          void handleFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />
    </button>
  )
}

export function AddAppDialog() {
  const { apps, setApps } = useDashboard()
  const { addAppOpen, setAddAppOpen, editingApp } = useShell()
  const { openPanel } = useLayout()
  const isEdit = editingApp !== null

  const [name, setName] = React.useState('')
  const [url, setUrl] = React.useState('')
  const [description, setDescription] = React.useState('')
  const [keepAlive, setKeepAlive] = React.useState(false)
  const [iconMode, setIconMode] = React.useState<IconMode>('favicon')
  const [heroName, setHeroName] = React.useState(DEFAULT_HERO_ICON)
  const [imageDataUrl, setImageDataUrl] = React.useState<string | null>(null)
  const [faviconUrl, setFaviconUrl] = React.useState<string | null>(null)
  const [faviconLoading, setFaviconLoading] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [touched, setTouched] = React.useState(false)
  const [removeArmed, setRemoveArmed] = React.useState(false)
  const [removing, setRemoving] = React.useState(false)

  /** The (normalized) URL the current `faviconUrl` belongs to, so we don't refetch needlessly. */
  const faviconForRef = React.useRef<string | null>(null)
  const fetchSeqRef = React.useRef(0)

  React.useEffect(() => {
    if (!addAppOpen) return
    const app: LeftAppItem | null = editingApp
    setName(app?.name ?? '')
    setUrl(app?.url ?? '')
    setDescription(app?.description ?? '')
    setKeepAlive(app?.keepAlive ?? false)
    setIconMode(app?.icon.type ?? 'favicon')
    setHeroName(app?.icon.type === 'heroicon' ? app.icon.name : DEFAULT_HERO_ICON)
    setImageDataUrl(app?.icon.type === 'image' ? app.icon.dataUrl : null)
    const existingFavicon = app?.icon.type === 'favicon' ? (app.icon.url ?? null) : null
    setFaviconUrl(existingFavicon)
    faviconForRef.current = app && existingFavicon ? normalizeUrl(app.url) : null
    setFaviconLoading(false)
    setTouched(false)
    setRemoveArmed(false)
    setRemoving(false)
    fetchSeqRef.current += 1
  }, [addAppOpen, editingApp])

  const trimmedUrl = url.trim()
  const urlValid = isValidUrl(trimmedUrl)

  const fetchFavicon = React.useCallback(async (target: string) => {
    const seq = ++fetchSeqRef.current
    setFaviconLoading(true)
    try {
      let result: string | null = null
      try {
        result = await window.stagehand.apps.fetchFavicon(target)
      } catch {
        result = null
      }
      if (seq !== fetchSeqRef.current) return
      setFaviconUrl(result ?? fallbackFaviconUrl(target))
      faviconForRef.current = target
    } catch {
      if (seq !== fetchSeqRef.current) return
      setFaviconUrl(fallbackFaviconUrl(target))
      faviconForRef.current = target
    } finally {
      if (seq === fetchSeqRef.current) setFaviconLoading(false)
    }
  }, [])

  React.useEffect(() => {
    if (!addAppOpen || iconMode !== 'favicon' || !urlValid) return
    const target = normalizeUrl(trimmedUrl)
    if (faviconForRef.current === target) return
    const timer = setTimeout(() => void fetchFavicon(target), 400)
    return () => clearTimeout(timer)
  }, [addAppOpen, iconMode, trimmedUrl, urlValid, fetchFavicon])

  const icon: AppIcon | null =
    iconMode === 'favicon'
      ? { type: 'favicon', url: faviconUrl ?? undefined }
      : iconMode === 'heroicon'
        ? { type: 'heroicon', name: heroName }
        : imageDataUrl
          ? { type: 'image', dataUrl: imageDataUrl }
          : null

  const canSubmit = name.trim().length > 0 && urlValid && icon !== null && !submitting

  const submit = async () => {
    setTouched(true)
    if (!canSubmit || !icon) return
    setSubmitting(true)
    const label = isEdit ? 'save' : 'add'
    try {
      const r = editingApp
        ? await window.stagehand.apps.updateCustomApp({
            id: editingApp.id,
            name: name.trim(),
            url: trimmedUrl,
            icon,
            description: description.trim(),
            keepAlive
          })
        : await window.stagehand.apps.addCustomApp({
            name: name.trim(),
            url: trimmedUrl,
            icon,
            description: description.trim() || undefined,
            keepAlive
          })
      if (!r.ok) {
        toast.error(`Could not ${label} website`, r.error)
        return
      }
      if (r.data) {
        setApps(r.data)
        if (!isEdit) {
          const known = new Set(apps.apps.map((a) => a.id))
          const added = r.data.apps.find((a) => !known.has(a.id))
          if (added) openPanel(appPanelId(added.id))
        }
      }
      toast.success(isEdit ? `${name.trim()} updated` : `${name.trim()} added`)
      setAddAppOpen(false)
    } catch (err) {
      toast.error(`Could not ${label} website`, err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  React.useEffect(() => {
    if (!removeArmed) return
    const timer = setTimeout(() => setRemoveArmed(false), 3000)
    return () => clearTimeout(timer)
  }, [removeArmed])

  const remove = async () => {
    if (!editingApp || removing) return
    if (!removeArmed) {
      setRemoveArmed(true)
      return
    }
    setRemoveArmed(false)
    setRemoving(true)
    const appName = editingApp.name
    try {
      setApps(await window.stagehand.apps.removeCustomApp(editingApp.id))
      toast.info(`Removed ${appName}`)
      setAddAppOpen(false)
    } catch (err) {
      toast.error(`Could not remove ${appName}`, err instanceof Error ? err.message : String(err))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <Dialog open={addAppOpen} onOpenChange={setAddAppOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Edit website' : 'Add website'}</DialogTitle>
        </DialogHeader>
        <form
          id="add-app-form"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="contents"
        >
          <DialogBody className="flex flex-col gap-3 [&>div]:grid [&>div]:gap-1">
            <div>
              <SubLabel htmlFor="app-name">Name</SubLabel>
              <Input
                id="app-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Website name"
                maxLength={40}
                aria-invalid={touched && !name.trim()}
              />
            </div>
            <div>
              <SubLabel htmlFor="app-url">URL</SubLabel>
              <Input
                id="app-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com"
                className="font-mono text-xs"
                aria-invalid={touched && !urlValid}
              />
              {touched && !urlValid && <p role="alert" className="mt-1 flex items-center gap-1.5 text-xs text-danger"><IconAlertCircle className="size-4" />Enter a valid URL.</p>}
            </div>
            <div>
              <SubLabel htmlFor="app-desc">Description <span className="font-normal text-muted-foreground">(optional)</span></SubLabel>
              <Input
                id="app-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Shown on hover"
                maxLength={80}
              />
            </div>
            <div>
              <SubLabel>Icon</SubLabel>
              <div
                role="tablist"
                onKeyDown={navigateChoices}
                aria-label="Icon source"
                className="mb-2.5 flex items-stretch gap-4 border-b border-border select-none"
              >
                {ICON_MODES.map((mode) => {
                  const active = iconMode === mode.value
                  return (
                    <button
                      key={mode.value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      tabIndex={active ? 0 : -1}
                      onClick={() => setIconMode(mode.value)}
                      className={cn(
                        '-mb-px h-7 border-b-2 px-0.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:text-foreground',
                        active
                          ? 'border-foreground text-foreground'
                          : 'border-transparent text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {mode.label}
                    </button>
                  )
                })}
              </div>
              {iconMode === 'favicon' && (
                <FaviconPicker
                  url={url}
                  faviconUrl={faviconUrl}
                  loading={faviconLoading}
                  onRefresh={() => urlValid && void fetchFavicon(normalizeUrl(trimmedUrl))}
                />
              )}
              {iconMode === 'heroicon' && <HeroIconPicker value={heroName} onChange={setHeroName} />}
              {iconMode === 'image' && <ImageUploadPicker value={imageDataUrl} onChange={setImageDataUrl} />}
              {touched && iconMode === 'image' && !imageDataUrl && (
                <p role="alert" className="mt-1 flex items-center gap-1.5 text-xs text-danger"><IconAlertCircle className="size-4" />Choose an image.</p>
              )}
            </div>
            <label
              htmlFor="app-keepalive"
              className="-mb-1.5 flex h-9 cursor-pointer items-center gap-2 border-t border-border pt-1.5 select-none"
            >
              <span className="text-xs font-medium">Keep alive</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                Stays loaded in the background
              </span>
              <Switch id="app-keepalive" aria-label="Keep alive" checked={keepAlive} onCheckedChange={setKeepAlive} />
            </label>
          </DialogBody>
          <DialogFooter>
            {isEdit && (
              <Button
                type="button"
                variant={removeArmed ? 'destructive' : 'outline'}
                className="mr-auto"
                onClick={() => void remove()}
                disabled={removing || submitting}
              >
                {removing ? <Spinner className="text-current" /> : <IconTrash />}
                {removeArmed ? 'Confirm remove' : 'Remove'}
              </Button>
            )}
            <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
            <Button variant="default" type="submit" form="add-app-form" disabled={submitting || removing || (touched && !canSubmit)}>
              {submitting ? <Spinner className="text-current" /> : isEdit ? <IconCheck /> : <IconPlus />}
              {isEdit ? 'Save' : 'Add'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
