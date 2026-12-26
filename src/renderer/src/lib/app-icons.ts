import * as React from 'react'
import * as HeroOutline from '@heroicons/react/24/outline'
import { GlobeAltIcon } from '@heroicons/react/24/outline'

import { cn } from '@/lib/utils'
import type { AppIcon } from '@shared/types'

type HeroIconComponent = typeof GlobeAltIcon

interface HeroIconEntry {
  /** Export name, e.g. `AcademicCapIcon` (persisted in `AppIcon.name`). */
  name: string
  /** Lowercase words for searching, e.g. `academic cap`. */
  searchLabel: string
  Component: HeroIconComponent
}

function toSearchLabel(name: string): string {
  return name
    .replace(/Icon$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
}

/** Heroicons are drawn lighter than the Tabler icons they sit beside; this matches them. */
const LINE_ICON = { strokeWidth: 2, 'aria-hidden': true } as const

const HERO_ICON_MAP = HeroOutline as unknown as Record<string, HeroIconComponent>

export const HERO_ICON_LIST: HeroIconEntry[] = Object.keys(HERO_ICON_MAP)
  .filter((name) => name.endsWith('Icon') && HERO_ICON_MAP[name] != null)
  .sort()
  .map((name) => ({ name, searchLabel: toSearchLabel(name), Component: HERO_ICON_MAP[name] }))

function getHeroIcon(name: string | undefined): HeroIconComponent {
  return (name && HERO_ICON_MAP[name]) || GlobeAltIcon
}

export function searchHeroIcons(query: string): HeroIconEntry[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return HERO_ICON_LIST
  return HERO_ICON_LIST.filter((entry) => terms.every((t) => entry.searchLabel.includes(t)))
}

/** Favicons must be remote http(s) images — never `file:`, `javascript:`, `data:` etc. */
const SAFE_FAVICON_URL = /^https?:\/\//i
/** Uploaded icons must be inline raster images (no SVG, which can carry script). */
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i

function FaviconImage({ url, className }: { url?: string; className?: string }) {
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => setFailed(false), [url])

  if (!url || failed || !SAFE_FAVICON_URL.test(url)) {
    return React.createElement(GlobeAltIcon, { ...LINE_ICON, className })
  }
  return React.createElement('img', {
    src: url,
    alt: '',
    draggable: false,
    referrerPolicy: 'no-referrer',
    onError: () => setFailed(true),
    className: cn('rounded-[3px] object-contain', className)
  })
}

/** Renders any plugin icon (site favicon, Heroicon, or uploaded image). */
export function AppIconView({ icon, className }: { icon: AppIcon | undefined; className?: string }) {
  if (!icon) return React.createElement(GlobeAltIcon, { ...LINE_ICON, className })

  switch (icon.type) {
    case 'favicon':
      return React.createElement(FaviconImage, { url: icon.url, className })
    case 'image':
      if (typeof icon.dataUrl !== 'string' || !SAFE_IMAGE_DATA_URL.test(icon.dataUrl)) {
        return React.createElement(GlobeAltIcon, { ...LINE_ICON, className })
      }
      return React.createElement('img', {
        src: icon.dataUrl,
        alt: '',
        draggable: false,
        className: cn('rounded-[4px] object-cover', className)
      })
    case 'heroicon':
    default:
      return React.createElement(getHeroIcon(icon.type === 'heroicon' ? icon.name : undefined), {
        ...LINE_ICON,
        className
      })
  }
}
