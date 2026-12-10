import * as React from 'react'
import {
  IconAd2,
  IconBookmark,
  IconSend,
  IconSpeakerphone,
  IconUserShare,
  IconX,
  type Icon
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { Card, CardHeader } from '@/components/ui/panel'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { ActionResult, AnnouncementColor } from '@shared/types'

const ANNOUNCEMENT_COLORS: Array<{ value: AnnouncementColor; label: string; swatch: string }> = [
  { value: 'primary', label: 'Primary', swatch: '#c83232' },
  { value: 'blue', label: 'Blue', swatch: '#3b82f6' },
  { value: 'green', label: 'Green', swatch: '#22c55e' },
  { value: 'orange', label: 'Orange', swatch: '#f59e0b' },
  { value: 'purple', label: 'Purple', swatch: '#9c87f5' }
]

const COMMERCIALS: Array<{ length: 30 | 60 | 90 | 180; label: string }> = [
  { length: 30, label: '30s' },
  { length: 60, label: '60s' },
  { length: 90, label: '90s' },
  { length: 180, label: '3m' }
]

type Panel = 'announce' | 'shoutout' | null

/** Runs an async action with a busy flag and standard toast reporting. */
function useAction() {
  const [busy, setBusy] = React.useState<string | null>(null)
  const run = React.useCallback(
    async (key: string, fn: () => Promise<ActionResult>, success: string, failure: string) => {
      setBusy(key)
      try {
        const result = await fn()
        if (result.ok) toast.success(success)
        else toast.error(failure, result.error)
        return result.ok
      } catch (err) {
        toast.error(failure, err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setBusy(null)
      }
    },
    []
  )
  return { busy, run }
}

function Tile({
  icon: TileIcon,
  label,
  active,
  busy,
  disabled,
  onClick
}: {
  icon: Icon
  label: string
  active?: boolean
  busy?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        'flex h-12 flex-col items-center justify-center gap-1 rounded-md border text-[11px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-45',
        active
          ? 'border-primary/50 bg-primary/12 text-foreground'
          : 'border-border bg-[#141414] text-muted-foreground hover:border-[#3a3a38] hover:bg-[#1c1c1a] hover:text-foreground'
      )}
    >
      {busy ? <Spinner /> : <TileIcon className={cn('size-4', active && 'text-primary')} />}
      {label}
    </button>
  )
}

export function QuickActionsCard() {
  const { busy, run } = useAction()
  const [panel, setPanel] = React.useState<Panel>(null)
  const [text, setText] = React.useState('')
  const [colorIdx, setColorIdx] = React.useState(0)
  const [armedAd, setArmedAd] = React.useState<number | null>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    if (armedAd === null) return
    const t = setTimeout(() => setArmedAd(null), 3500)
    return () => clearTimeout(t)
  }, [armedAd])

  React.useEffect(() => {
    if (panel) inputRef.current?.focus()
  }, [panel])

  const api = window.stagehand.twitch
  const color = ANNOUNCEMENT_COLORS[colorIdx]

  const toggle = (next: Exclude<Panel, null>) => {
    setPanel((p) => (p === next ? null : next))
    setText('')
  }

  const createMarker = () => void run('marker', () => api.createMarker(), 'Marker created', 'Could not create marker')

  const submit = async () => {
    if (panel === 'announce') {
      const msg = text.trim()
      if (!msg) return
      const ok = await run('announce', () => api.sendAnnouncement(msg, color.value), 'Announcement sent', 'Could not send announcement')
      if (ok) {
        setText('')
        setPanel(null)
      }
    } else if (panel === 'shoutout') {
      const login = text.trim().replace(/^@/, '')
      if (!login) return
      const ok = await run('shoutout', () => api.shoutout(login), `Shoutout to @${login}`, 'Could not send shoutout')
      if (ok) {
        setText('')
        setPanel(null)
      }
    }
  }

  const runCommercial = async (length: 30 | 60 | 90 | 180, label: string) => {
    if (armedAd !== length) {
      setArmedAd(length)
      return
    }
    setArmedAd(null)
    await run(`ad-${length}`, () => api.runCommercial(length), `${label} ad started`, 'Could not run ad')
  }

  const panelBusy = busy === 'announce' || busy === 'shoutout'

  return (
    <Card>
      <CardHeader title="Controls" />
      <div className="flex flex-col gap-2 p-2.5">
        <div className="grid grid-cols-3 gap-1.5">
          <Tile icon={IconBookmark} label="Marker" busy={busy === 'marker'} disabled={busy === 'marker'} onClick={createMarker} />
          <Tile icon={IconSpeakerphone} label="Announce" active={panel === 'announce'} onClick={() => toggle('announce')} />
          <Tile icon={IconUserShare} label="Shoutout" active={panel === 'shoutout'} onClick={() => toggle('shoutout')} />
        </div>

        {panel && (
          <form
            className="flex gap-1.5 animate-in fade-in-0 slide-in-from-top-1 duration-150"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <div
              className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border bg-[#121212] pr-1 pl-2 transition-colors focus-within:border-[#4a4945] focus-within:ring-2 focus-within:ring-ring/35"
              style={panel === 'announce' ? { borderLeftColor: color.swatch, borderLeftWidth: 2 } : undefined}
            >
              {panel === 'announce' ? (
                <button
                  type="button"
                  onClick={() => setColorIdx((i) => (i + 1) % ANNOUNCEMENT_COLORS.length)}
                  aria-label={`Announcement color: ${color.label}. Click to change.`}
                  data-tooltip-title={`Color: ${color.label}`}
                  data-tooltip-hint="Click to change"
                  className="flex size-5 shrink-0 items-center justify-center rounded-[4px] outline-none hover:bg-[#222220] focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <span className="size-2.5 rounded-[2px]" style={{ background: color.swatch }} />
                </button>
              ) : (
                <span className="shrink-0 text-xs text-muted-foreground/70">@</span>
              )}
              <input
                ref={inputRef}
                value={text}
                maxLength={panel === 'announce' ? 500 : 26}
                onChange={(e) => setText(panel === 'shoutout' ? e.target.value.replace(/\s/g, '') : e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setPanel(null)
                  }
                }}
                placeholder={panel === 'announce' ? 'Announcement' : 'username'}
                aria-label={panel === 'announce' ? 'Announcement message' : 'Shoutout username'}
                spellCheck={panel === 'announce'}
                className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/55"
              />
              <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={() => setPanel(null)}>
                <IconX />
              </Button>
            </div>
            <Button type="submit" size="icon" disabled={!text.trim() || panelBusy} aria-label="Send">
              {panelBusy ? <Spinner className="text-current" /> : <IconSend />}
            </Button>
          </form>
        )}

        <div className="flex items-center gap-1.5">
          <span
            className={cn(
              'flex w-9 shrink-0 items-center gap-1 text-[11.5px]',
              armedAd ? 'text-amber-300' : 'text-muted-foreground'
            )}
            title="Run an ad break (click twice to confirm)"
          >
            <IconAd2 className="size-3.5" />
            Ad
          </span>
          <div className="grid flex-1 grid-cols-4 gap-1">
            {COMMERCIALS.map(({ length, label }) => {
              const armed = armedAd === length
              const loading = busy === `ad-${length}`
              return (
                <Button
                  key={length}
                  size="sm"
                  variant={armed ? 'default' : 'outline'}
                  disabled={busy !== null && busy.startsWith('ad-')}
                  onClick={() => void runCommercial(length, label)}
                  aria-label={armed ? `Confirm ${label} ad` : `Run ${label} ad`}
                  title={armed ? 'Click again to confirm' : undefined}
                  className={cn('px-0 tabular-nums', armed && 'animate-pulse')}
                >
                  {loading ? <Spinner className="text-current" /> : armed ? 'Sure?' : label}
                </Button>
              )
            })}
          </div>
        </div>
      </div>
    </Card>
  )
}
