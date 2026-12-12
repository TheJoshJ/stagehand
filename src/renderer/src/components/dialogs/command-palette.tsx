import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconBookmark,
  IconLayoutBoard,
  IconLock,
  IconLockOpen,
  IconMessagePlus,
  IconPictureInPictureTop,
  IconPin,
  IconPuzzle,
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
import {
  appPanelId,
  channelChatPanelId,
  channelOfPanel,
  isChannelChatPanel,
  type BuiltinPanelId,
  type DockPanelId
} from '@/lib/layout-tree'
import { playTestChime, useActivitySoundSettings } from '@/lib/activity-sound'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { PanelIcon } from '@/components/layout/panel-info'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

type GroupId = 'panels' | 'layouts' | 'actions' | 'plugin-commands'

const GROUPS: ReadonlyArray<{ id: GroupId; label: string }> = [
  { id: 'panels', label: 'Panels & Apps' },
  { id: 'layouts', label: 'Layout Presets' },
  { id: 'actions', label: 'Quick Actions' },
  { id: 'plugin-commands', label: 'Plugin Commands' }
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
  /** Always ranks first (query-derived commands such as `#channel`). */
  pinned?: boolean
}

const BUILTIN_COMMANDS: ReadonlyArray<{ id: BuiltinPanelId; label: string; keywords: string }> = [
  { id: 'chat', label: 'Chat', keywords: 'messages twitch' },
  { id: 'obs', label: 'OBS Studio', keywords: 'obs deck' },
  { id: 'obs-scenes', label: 'OBS Scenes', keywords: 'obs transition' },
  { id: 'obs-audio', label: 'OBS Audio Mixer', keywords: 'obs volume mute' },
  { id: 'obs-outputs', label: 'OBS Outputs', keywords: 'obs record replay camera stream' },
  { id: 'activity', label: 'Activity', keywords: 'events feed alerts follows subs' },
  { id: 'controls', label: 'Stream Controls', keywords: 'title category tags marker ads' },
  { id: 'player', label: 'Player', keywords: 'twitch player watch stream video embed follows subs live' },
  {
    id: 'stats',
    label: 'Stream Stats',
    keywords: 'stats viewers bitrate fps uptime dropped frames followers subs telemetry obs'
  }
]

const ICON = 'size-3.5'

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 0 = no match; higher is better. */
function score(cmd: Command, q: string): number {
  if (cmd.pinned) return 1000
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

/** Display form of the palette shortcut (`Ctrl K` / `⌘ K`). */
export const COMMAND_PALETTE_SHORTCUT = `${MOD_LABEL} K`

const OPEN_EVENT = 'stagehand:command-palette'

/**
 * Channel login typed as a creator chat query: `#thersguy`, or
 * `creator chat thersguy` / `open creator chat @thersguy`. `null` otherwise.
 */
function creatorChatQuery(query: string): string | null {
  const q = query.trim().toLowerCase()
  const m = /^#([a-z0-9_]{1,25})$/.exec(q) ?? /^(?:open\s+)?creator\s+chat\s+[#@]?([a-z0-9_]{1,25})$/.exec(q)
  return m ? m[1] : null
}

/** Opens the command palette from anywhere in the shell (title bar, empty panes). */
export function openCommandPalette(): void {
  window.dispatchEvent(new Event(OPEN_EVENT))
}

function useCommands(close: () => void): Command[] {
  const { apps, plugins, windowState, setPlugins } = useDashboard()
  const { openSettings, openPlugins, pluginsOpen } = useShell()
  const { panelsInTree, poppedOutPanels, openPanel, popoutPanel, presets, applyPreset, locked, setLocked, setLayoutPicker } =
    useLayout()
  const { enabled: soundOn, toggle: toggleSound } = useActivitySoundSettings()

  return React.useMemo(() => {
    const api = window.stagehand
    const cmds: Command[] = []
    // "Pop out <Panel>" quick actions, collected while walking panels and apps.
    const popouts: Command[] = []
    const isPoppedOut = (panelId: DockPanelId) => !panelsInTree.has(panelId) && Boolean(poppedOutPanels[panelId])
    const addPopout = (panelId: DockPanelId, label: string) =>
      popouts.push({
        id: `popout:${panelId}`,
        group: 'actions',
        label: `Pop out ${label}`,
        keywords: 'window detach tear off float separate monitor undock',
        hint: 'Window',
        icon: <IconPictureInPictureTop className={ICON} />,
        run: () => popoutPanel(panelId)
      })

    for (const b of BUILTIN_COMMANDS) {
      const poppedOut = isPoppedOut(b.id)
      cmds.push({
        id: `panel:${b.id}`,
        group: 'panels',
        label: b.label,
        keywords: b.keywords,
        // Running a popped-out panel focuses its window.
        hint: poppedOut ? 'Popped out' : panelsInTree.has(b.id) ? 'Focus' : 'Panel',
        icon: <PanelIcon panelId={b.id} className={ICON} />,
        run: () => openPanel(b.id)
      })
      if (!poppedOut) addPopout(b.id, b.label)
    }
    // Creator chat tabs that are open here or in a popout window.
    const creatorPanels = new Set<DockPanelId>(
      [...panelsInTree, ...(Object.keys(poppedOutPanels) as DockPanelId[])].filter((id) => isChannelChatPanel(id))
    )
    for (const panelId of [...creatorPanels].sort()) {
      const channel = channelOfPanel(panelId)!
      const poppedOut = isPoppedOut(panelId)
      cmds.push({
        id: `panel:${panelId}`,
        group: 'panels',
        label: `#${channel}`,
        keywords: `${channel} creator chat channel twitch`,
        hint: poppedOut ? 'Popped out' : 'Focus',
        icon: <PanelIcon panelId={panelId} className={ICON} />,
        run: () => openPanel(panelId)
      })
      if (!poppedOut) addPopout(panelId, `#${channel}`)
    }
    // Not a dock panel: Plugins takes over the whole workspace.
    cmds.push({
      id: 'view:plugins',
      group: 'panels',
      label: 'Plugins',
      keywords: 'marketplace extensions install browse manage sources',
      hint: pluginsOpen ? 'Open' : 'Full view',
      icon: <IconPuzzle className={ICON} />,
      run: () => openPlugins()
    })
    for (const app of apps.apps) {
      const panelId = appPanelId(app.id)
      cmds.push({
        id: `app:${app.id}`,
        group: 'panels',
        label: app.name,
        keywords: `${app.description ?? ''} ${app.source === 'plugin' ? 'plugin' : 'app'}`,
        hint: isPoppedOut(panelId)
          ? 'Popped out'
          : panelsInTree.has(panelId)
            ? 'Focus'
            : app.source === 'plugin'
              ? 'Plugin'
              : 'App',
        icon: <AppIconView icon={app.icon} className={ICON} />,
        run: () => openPanel(panelId)
      })
      // Only apps that are open here can be popped out.
      if (panelsInTree.has(panelId)) addPopout(panelId, app.name)
    }

    // Dedicated setup windows (`manifest.setupUi`) of enabled plugins.
    for (const plugin of plugins.plugins) {
      if (!plugin.enabled || !plugin.manifest.setupUi) continue
      const name = plugin.manifest.name
      cmds.push({
        id: `setup:${plugin.id}`,
        group: 'panels',
        label: `${name} Setup`,
        keywords: 'plugin setup configure customize window open',
        hint: 'Window',
        icon: <IconAdjustmentsHorizontal className={ICON} />,
        run: () => {
          void api.plugins
            .openSetup(plugin.id)
            .then((r) => {
              if (!r.ok) toast.error(`Could not open ${name} setup`, r.error)
            })
            .catch((err) => toast.error(`Could not open ${name} setup`, errText(err)))
        }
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

    cmds.push(...popouts)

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
        label: 'Empty Layout…',
        keywords: 'reset clear scratch workspace panes',
        icon: <IconRestore className={ICON} />,
        run: () => setLayoutPicker('empty')
      }
    )

    // Commands registered by enabled plugins (`stagehand.commands.register`).
    for (const plugin of plugins.plugins) {
      if (!plugin.enabled || !plugin.paletteCommands?.length) continue
      const icon = plugin.manifest.icon
      for (const cmd of plugin.paletteCommands) {
        const pluginName = cmd.pluginName || plugin.manifest.name
        cmds.push({
          id: `plugin-cmd:${plugin.id}:${cmd.id}`,
          group: 'plugin-commands',
          label: cmd.label,
          keywords: `${cmd.keywords ?? ''} ${cmd.description ?? ''} plugin command`,
          hint: pluginName,
          icon: icon ? <AppIconView icon={icon} className={ICON} /> : <IconPuzzle className={ICON} />,
          run: () => {
            void api.plugins
              .invokePaletteCommand(cmd.pluginId || plugin.id, cmd.id)
              .then((r) => {
                if (!r.ok) toast.error(`${pluginName}: ${cmd.label} failed`, r.error)
              })
              .catch((err) => toast.error(`${pluginName}: ${cmd.label} failed`, errText(err)))
          }
        })
      }
    }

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
    plugins.plugins,
    windowState.alwaysOnTop,
    setPlugins,
    openSettings,
    openPlugins,
    pluginsOpen,
    panelsInTree,
    poppedOutPanels,
    openPanel,
    popoutPanel,
    presets,
    applyPreset,
    locked,
    setLocked,
    setLayoutPicker,
    soundOn,
    toggleSound,
    close
  ])
}

function FooterHint({ keys, children, className }: { keys: string; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('flex items-center gap-1.5', className)}>
      <kbd className="font-sans text-muted-foreground/90">{keys}</kbd>
      {children}
    </span>
  )
}

function PaletteBody({
  onClose,
  inputRef
}: {
  onClose: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  const baseCommands = useCommands(onClose)
  const { openPanel } = useLayout()
  const [query, setQuery] = React.useState('')
  const creatorChannel = creatorChatQuery(query)

  // `#channel` opens that creator's chat in one Enter; otherwise offer a starter.
  const commands = React.useMemo<Command[]>(() => {
    const extra: Command = creatorChannel
      ? {
          id: `creator-chat:${creatorChannel}`,
          group: 'panels',
          label: `Open #${creatorChannel} chat`,
          keywords: 'open creator chat channel tab twitch',
          hint: 'Creator chat',
          icon: <IconMessagePlus className={ICON} />,
          pinned: true,
          run: () => {
            onClose()
            openPanel(channelChatPanelId(creatorChannel))
          }
        }
      : {
          id: 'action:creator-chat',
          group: 'actions',
          label: 'Open Creator Chat…',
          keywords: 'channel creator streamer chat tab twitch watch #',
          hint: 'Type #channel',
          icon: <IconMessagePlus className={ICON} />,
          run: () => {
            setQuery('#')
            inputRef.current?.focus()
          }
        }
    return [extra, ...baseCommands]
  }, [creatorChannel, baseCommands, onClose, openPanel, inputRef])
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
      <div className="flex h-11 shrink-0 items-center gap-2.5 border-b border-[#2a2a2a] px-3.5">
        <IconSearch className="size-4 shrink-0 text-muted-foreground/70" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search panels, plugins, layouts, commands…"
          aria-label="Search commands"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={activeId ? `${listId}-${activeId}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] select-text text-[#faf9f5] outline-none placeholder:text-muted-foreground/55"
        />
      </div>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Commands"
        className="max-h-[min(420px,60vh)] min-h-0 overflow-y-auto p-1.5 [scrollbar-width:thin]"
      >
        {sections.length === 0 ? (
          <p className="px-3 py-8 text-center text-[12px] text-muted-foreground">No matches for “{query.trim()}”</p>
        ) : (
          sections.map((section) => (
            <div key={section.id} role="group" aria-label={section.label} className="pb-1 last:pb-0">
              <div className="px-2 pt-2 pb-1 text-[10.5px] font-medium tracking-[0.08em] text-muted-foreground/70 uppercase">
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
                      'flex h-8 cursor-default items-center gap-2.5 rounded-[4px] px-2 text-[12.5px]',
                      selected ? 'bg-[#222220] text-[#faf9f5]' : 'text-foreground/80'
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center',
                        selected ? 'text-[#faf9f5]' : 'text-muted-foreground/80'
                      )}
                    >
                      {cmd.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{cmd.label}</span>
                    {cmd.hint && (
                      <span
                        className={cn(
                          'shrink-0 text-[10.5px]',
                          selected ? 'text-muted-foreground' : 'text-muted-foreground/55'
                        )}
                      >
                        {cmd.hint}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          ))
        )}
      </div>
      <div className="flex h-7 shrink-0 items-center gap-3.5 border-t border-[#2a2a2a] bg-[#0f0f0e] px-3.5 text-[10.5px] text-muted-foreground/55">
        <FooterHint keys="↑↓">Navigate</FooterHint>
        <FooterHint keys="↵">Run</FooterHint>
        <FooterHint keys="Esc" className="ml-auto">
          Close
        </FooterHint>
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
      // A plugin hotkey recorder owns the keyboard while it listens.
      if (document.activeElement?.closest('[data-hotkey-recording]')) return
      e.preventDefault()
      if (e.repeat) return
      setOpen((o) => !o)
    }
    const onOpen = () => setOpen(true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener(OPEN_EVENT, onOpen)
    }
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
