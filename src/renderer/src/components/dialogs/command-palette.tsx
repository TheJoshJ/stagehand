import * as React from 'react'
import {
  IconBookmark,
  IconLayoutBoard,
  IconLock,
  IconLockOpen,
  IconPin,
  IconRefresh,
  IconRestore,
  IconSearch,
  IconSettings,
  IconVolume,
  IconVolumeOff
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { AppIconView } from '@/lib/app-icons'
import { appPanelId, type BuiltinPanelId } from '@/lib/layout-tree'
import { playTestChime, useActivitySoundSettings } from '@/lib/activity-sound'
import { useDashboard, useShell } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { PanelIcon } from '@/components/layout/panel-info'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

type GroupId = 'panels' | 'layouts' | 'actions'

const GROUPS: ReadonlyArray<{ id: GroupId; label: string }> = [
  { id: 'panels', label: 'Panels & Apps' },
  { id: 'layouts', label: 'Layout Presets' },
  { id: 'actions', label: 'Quick Actions' }
]

interface Command {
  id: string
  group: GroupId
  label: string
  /** Extra search terms. */
  keywords?: string
  /** Right-aligned hint (kind / state). */
  hint?: string
  icon: React.ReactNode
  run: () => void
}

const BUILTIN_COMMANDS: ReadonlyArray<{ id: BuiltinPanelId; label: string; keywords: string }> = [
  { id: 'chat', label: 'Chat', keywords: 'messages twitch' },
  { id: 'activity', label: 'Activity', keywords: 'events feed alerts follows subs' },
  { id: 'controls', label: 'Stream Controls', keywords: 'title category tags marker ads' },
  { id: 'plugins', label: 'Plugins', keywords: 'marketplace extensions install' }
]

const ICON = 'size-3.5'

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 0 = no match; higher is better. */
function score(cmd: Command, q: string): number {
  if (!q) return 1
  const label = cmd.label.toLowerCase()
  if (label === q) return 100
  if (label.startsWith(q)) return 80
  if (label.split(/[\s/]+/).some((w) => w.startsWith(q))) return 60
  if (label.includes(q)) return 40
  const extra = `${cmd.keywords ?? ''} ${cmd.hint ?? ''}`.toLowerCase()
  if (extra.split(/\s+/).some((w) => w.startsWith(q))) return 20
  if (extra.includes(q)) return 10
  // Every query word somewhere in label/keywords.
  const words = q.split(/\s+/).filter(Boolean)
  if (words.length > 1 && words.every((w) => label.includes(w) || extra.includes(w))) return 5
  return 0
}

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
const MOD_LABEL = isMac ? '⌘' : 'Ctrl'

function useCommands(close: () => void): Command[] {
  const { apps, windowState, setPlugins } = useDashboard()
  const { openSettings, openPlugins } = useShell()
  const { panelsInTree, openPanel, presets, applyPreset, locked, setLocked, resetLayout } = useLayout()
  const { enabled: soundOn, toggle: toggleSound } = useActivitySoundSettings()

  return React.useMemo(() => {
    const api = window.stagehand
    const cmds: Command[] = []

    for (const b of BUILTIN_COMMANDS) {
      cmds.push({
        id: `panel:${b.id}`,
        group: 'panels',
        label: b.label,
        keywords: b.keywords,
        hint: panelsInTree.has(b.id) ? 'Focus' : 'Panel',
        icon: <PanelIcon panelId={b.id} className={ICON} />,
        run: () => (b.id === 'plugins' ? openPlugins() : openPanel(b.id))
      })
    }
    for (const app of apps.apps) {
      const panelId = appPanelId(app.id)
      cmds.push({
        id: `app:${app.id}`,
        group: 'panels',
        label: app.name,
        keywords: `${app.description ?? ''} ${app.source === 'plugin' ? 'plugin' : 'app'}`,
        hint: panelsInTree.has(panelId) ? 'Focus' : app.source === 'plugin' ? 'Plugin' : 'App',
        icon: <AppIconView icon={app.icon} className={ICON} />,
        run: () => openPanel(panelId)
      })
    }

    for (const p of presets) {
      cmds.push({
        id: `preset:${p.id}`,
        group: 'layouts',
        label: p.name,
        keywords: 'layout preset workspace apply',
        hint: 'Layout',
        icon: <IconLayoutBoard className={ICON} />,
        run: () => {
          applyPreset(p.id)
          toast.success('Layout applied', p.name)
        }
      })
    }

    cmds.push(
      {
        id: 'action:marker',
        group: 'actions',
        label: 'Drop Stream Marker',
        keywords: 'bookmark highlight vod',
        icon: <IconBookmark className={ICON} />,
        run: () => {
          void api.twitch
            .createMarker()
            .then((r) => (r.ok ? toast.success('Marker created') : toast.error('Could not create marker', r.error)))
            .catch((err) => toast.error('Could not create marker', errText(err)))
        }
      },
      {
        id: 'action:lock',
        group: 'actions',
        label: locked ? 'Unlock Layout' : 'Lock Layout',
        keywords: 'lock unlock layout panes drag',
        hint: locked ? 'Locked' : 'Unlocked',
        icon: locked ? <IconLockOpen className={ICON} /> : <IconLock className={ICON} />,
        run: () => setLocked(!locked)
      },
      {
        id: 'action:on-top',
        group: 'actions',
        label: 'Toggle Always on Top',
        keywords: 'pin window float',
        hint: windowState.alwaysOnTop ? 'On' : 'Off',
        icon: <IconPin className={ICON} />,
        run: () => void api.window.setAlwaysOnTop(!windowState.alwaysOnTop).catch(() => {})
      },
      {
        id: 'action:sound',
        group: 'actions',
        label: soundOn ? 'Mute Activity Sounds' : 'Unmute Activity Sounds',
        keywords: 'sound audio chime volume mute unmute alerts',
        hint: soundOn ? 'On' : 'Muted',
        icon: soundOn ? <IconVolumeOff className={ICON} /> : <IconVolume className={ICON} />,
        run: () => {
          if (toggleSound()) playTestChime()
        }
      },
      {
        id: 'action:settings',
        group: 'actions',
        label: 'Open Settings',
        keywords: 'preferences twitch account updates',
        icon: <IconSettings className={ICON} />,
        run: () => openSettings()
      },
      {
        id: 'action:plugin-updates',
        group: 'actions',
        label: 'Check for Plugin Updates',
        keywords: 'plugins upgrade refresh',
        icon: <IconRefresh className={ICON} />,
        run: () => {
          void api.plugins
            .checkUpdates()
            .then((r) => {
              if (!r.ok) return void toast.error('Update check failed', r.error)
              if (r.data) setPlugins(r.data)
              const n = r.data?.plugins.filter((p) => p.pendingUpdate).length ?? 0
              if (n > 0) toast.info(`${n} plugin update${n === 1 ? '' : 's'} available`)
              else toast.success('Plugins are up to date')
            })
            .catch((err) => toast.error('Update check failed', errText(err)))
        }
      },
      {
        id: 'action:reset-layout',
        group: 'actions',
        label: 'Reset Layout to Default',
        keywords: 'restore default workspace panes',
        icon: <IconRestore className={ICON} />,
        run: () => {
          resetLayout()
          toast.info('Layout reset')
        }
      }
    )

    // Close first so the palette's overlay lock releases before the action runs.
    return cmds.map((c) => ({
      ...c,
      run: () => {
        close()
        c.run()
      }
    }))
  }, [
    apps.apps,
    windowState.alwaysOnTop,
    setPlugins,
    openSettings,
    openPlugins,
    panelsInTree,
    openPanel,
    presets,
    applyPreset,
    locked,
    setLocked,
    resetLayout,
    soundOn,
    toggleSound,
    close
  ])
}

function PaletteBody({
  onClose,
  inputRef
}: {
  onClose: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  const commands = useCommands(onClose)
  const [query, setQuery] = React.useState('')
  const [active, setActive] = React.useState(0)
  const listRef = React.useRef<HTMLDivElement>(null)
  const listId = React.useId()

  const sections = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return GROUPS.map((g) => ({
      ...g,
      items: commands
        .filter((c) => c.group === g.id)
        .map((c, i) => ({ c, s: score(c, q), i }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.i - b.i)
        .map((x) => x.c)
    })).filter((g) => g.items.length > 0)
  }, [commands, query])

  const flat = React.useMemo(() => sections.flatMap((s) => s.items), [sections])
  const activeIndex = flat.length ? Math.min(active, flat.length - 1) : -1
  const activeId = activeIndex >= 0 ? flat[activeIndex].id : null

  React.useEffect(() => setActive(0), [query])

  // Keep the highlighted row in view while navigating with the keyboard.
  React.useLayoutEffect(() => {
    if (!activeId) return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-command-id="${CSS.escape(activeId)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    const n = flat.length
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!n) return
      setActive((i) => (Math.min(i, n - 1) + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
    } else if (e.key === 'Home' && n) {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End' && n) {
      e.preventDefault()
      setActive(n - 1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (activeIndex >= 0) flat[activeIndex].run()
    }
  }

  let row = -1
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-[#2a2a2a] px-4">
        <IconSearch className="size-4 shrink-0 text-muted-foreground/70" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search panels, apps, layouts, actions…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={activeId ? `${listId}-${activeId}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] select-text text-[#faf9f5] outline-none placeholder:text-muted-foreground/55"
        />
        <kbd className="shrink-0 rounded border border-[#2a2a2a] bg-[#1c1c1a] px-1.5 py-px font-sans text-[10px] text-muted-foreground">
          Esc
        </kbd>
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Commands"
        className="max-h-[min(420px,60vh)] min-h-0 overflow-y-auto p-1.5 [scrollbar-width:thin]"
      >
        {sections.length === 0 ? (
          <p className="px-3 py-8 text-center text-[12px] text-muted-foreground">No commands match “{query.trim()}”.</p>
        ) : (
          sections.map((section) => (
            <div key={section.id} role="group" aria-label={section.label} className="pb-1 last:pb-0">
              <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-medium tracking-[0.08em] text-muted-foreground/70 uppercase">
                {section.label}
              </div>
              {section.items.map((cmd) => {
                row += 1
                const index = row
                const selected = index === activeIndex
                return (
                  <div
                    key={cmd.id}
                    id={`${listId}-${cmd.id}`}
                    data-command-id={cmd.id}
                    role="option"
                    aria-selected={selected}
                    onMouseMove={() => index !== activeIndex && setActive(index)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => cmd.run()}
                    className={cn(
                      'flex h-8 cursor-default items-center gap-2.5 rounded-md px-2.5 text-[12.5px] transition-colors',
                      selected ? 'bg-[#1c1c1a] text-[#faf9f5]' : 'text-foreground/85'
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center',
                        selected ? 'text-[#faf9f5]' : 'text-muted-foreground'
                      )}
                    >
                      {cmd.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                    {cmd.hint && (
                      <span className="shrink-0 text-[10.5px] text-muted-foreground/65">{cmd.hint}</span>
                    )}
                    {selected && <span aria-hidden className="h-3.5 w-px shrink-0 rounded-full bg-[#c83232]" />}
                  </div>
                )
              })}
            </div>
          ))
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-3 rounded-b-xl border-t border-[#2a2a2a] bg-[#0f0f0e] px-4 text-[10.5px] text-muted-foreground/60">
        <span>↑↓ navigate</span>
        <span>↵ run</span>
        <span className="ml-auto">{MOD_LABEL} K</span>
      </div>
    </>
  )
}

/** Global `Ctrl/Cmd+K` command palette. */
export function CommandPalette() {
  const [open, setOpen] = React.useState(false)
  const close = React.useCallback(() => setOpen(false), [])
  const inputRef = React.useRef<HTMLInputElement>(null)

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'k') return
      e.preventDefault()
      if (e.repeat) return
      setOpen((o) => !o)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        initialFocus={inputRef}
        className="top-[14vh] translate-y-0 gap-0 overflow-hidden border-[#2a2a2a] bg-[#131312] p-0 select-none sm:max-w-[560px]"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <PaletteBody onClose={close} inputRef={inputRef} />
      </DialogContent>
    </Dialog>
  )
}
