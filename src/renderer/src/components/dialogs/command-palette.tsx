import * as React from 'react'
import {
  IconBookmark,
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
  IconStar,
  IconVolume,
  IconVolumeOff
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { AppIconView } from '@/lib/app-icons'
import {
  appPanelId,
  BUILTIN_PANEL_LABELS,
  channelChatPanelId,
  channelOfPanel,
  isChannelChatPanel,
  type BuiltinPanelId,
  type DockPanelId
} from '@/lib/layout-tree'
import { matchedAlias, matchParts } from '@/lib/match-parts'
import { playTestChime, useActivitySoundSettings } from '@/lib/activity-sound'
import { Kbd } from '@/components/ui/kbd'
import { panelFocusTarget, railShortcut, SETTINGS_SHORTCUT, useRailPanels } from '@/components/rail/rail-panels'
import { useDashboard, useIsLive } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'
import { hasSettings, needsSetup } from '@/components/plugins/plugin-helpers'
import { formatAccelerator } from '@/components/plugins/plugin-settings-form'
import { PanelIcon } from '@/components/layout/panel-info'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { ScrollThumb } from '@/components/ui/scroll-pane'

type GroupId = 'panels' | 'layouts' | 'actions' | 'plugin-commands'

const GROUPS: ReadonlyArray<{ id: GroupId; label: string }> = [
  { id: 'panels', label: 'Panels, plugins & sidebar apps' },
  { id: 'layouts', label: 'Saved layouts' },
  { id: 'actions', label: 'Quick actions' },
  { id: 'plugin-commands', label: 'Plugin commands' }
]

interface Command {
  id: string
  group: GroupId
  label: string
  /** Extra search terms. */
  keywords?: string
  /** Right-aligned hint (kind / state). */
  hint?: string
  shortcut?: string
  icon: React.ReactNode
  run: () => void
  /** Always ranks first (query-derived commands such as `#channel`). */
  pinned?: boolean
}

/** In rail order, so the Ctrl+1 to 9 keycaps count up. Search still finds the names panels used to have. */
const PANEL_KEYWORDS: ReadonlyArray<[id: BuiltinPanelId, keywords: string]> = [
  ['activity', 'events feed alerts follows subs'],
  ['controls', 'stream controls title category tags marker ads'],
  ['chat', 'messages twitch'],
  ['player', 'twitch player watch stream video embed follows subs live'],
  ['stats', 'stream stats viewers bitrate fps uptime dropped frames followers subs telemetry obs'],
  ['obs', 'obs studio deck'],
  ['obs-scenes', 'obs scenes transition'],
  ['obs-audio', 'obs audio mixer volume mute'],
  ['obs-outputs', 'obs outputs record replay camera stream']
]

const ICON = 'size-4'

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** `text` with what the search matched marked. */
function Matched({ text, query }: { text: string; query: string }) {
  return matchParts(text, query).map((part, i) =>
    part.hit ? <mark key={i} className="rounded-[2px] bg-white/20 text-foreground">{part.text}</mark> : part.text
  )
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

type OpenPanel = (panelId: DockPanelId) => void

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

function useCommands(close: () => void, openPanel: OpenPanel): Command[] {
  const { apps, plugins, windowState, setPlugins } = useDashboard()
  const live = useIsLive()
  const { openSettings, openPlugins, showPluginSettings, pluginsOpen } = useShell()
  const { panelsInTree, poppedOutPanels, popoutPanel, presets, applyPreset, locked, setLocked, setLayoutPicker } =
    useLayout()
  const { enabled: soundOn, toggle: toggleSound } = useActivitySoundSettings()
  const rail = useRailPanels()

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
        hint: 'Open separate window',
        icon: <IconPictureInPictureTop className={ICON} />,
        run: () => popoutPanel(panelId)
      })

    for (const [id, keywords] of PANEL_KEYWORDS) {
      const label = BUILTIN_PANEL_LABELS[id]
      const poppedOut = isPoppedOut(id)
      cmds.push({
        id: `panel:${id}`,
        group: 'panels',
        label,
        keywords,
        // Running a popped-out panel focuses its window.
        hint: poppedOut ? 'Switch to window' : panelsInTree.has(id) ? 'Switch to panel' : 'Open panel',
        shortcut: railShortcut(rail, id),
        icon: <PanelIcon panelId={id} className={ICON} />,
        run: () => openPanel(id)
      })
      if (!poppedOut) addPopout(id, label)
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
        hint: poppedOut ? 'Switch to window' : 'Switch to panel',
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
      hint: pluginsOpen ? 'Already open' : 'Manage plugins',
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
          ? 'Switch to window'
          : panelsInTree.has(panelId)
            ? 'Switch to panel'
            : app.source === 'plugin'
              ? 'Open plugin panel'
              : 'Open website',
        shortcut: railShortcut(rail, panelId),
        icon: <AppIconView icon={app.icon} className={ICON} />,
        run: () => openPanel(panelId)
      })
      // Only apps that are open here can be popped out.
      if (panelsInTree.has(panelId)) addPopout(panelId, app.name)
    }

    for (const plugin of plugins.plugins) {
      if (!plugin.enabled || !hasSettings(plugin)) continue
      cmds.push({
        id: `plugin-settings:${plugin.id}`,
        group: 'panels',
        label: `${plugin.manifest.name} settings`,
        keywords: 'plugin setup configure customize window open',
        hint: needsSetup(plugin) ? 'Finish setup' : 'Configure plugin',
        icon: <IconSettings className={ICON} />,
        run: () => showPluginSettings(plugin.id)
      })
    }

    for (const p of presets) {
      cmds.push({
        id: `preset:${p.id}`,
        group: 'layouts',
        label: p.name,
        keywords: 'layout preset workspace apply',
        hint: 'Apply layout',
        icon: <IconStar className={ICON} />,
        run: () => {
          applyPreset(p.id)
          toast.success('Layout applied', p.name)
        }
      })
    }

    cmds.push(...popouts)

    if (live) {
      cmds.push({
        id: 'action:marker',
        group: 'actions',
        label: 'Drop stream marker',
        keywords: 'bookmark highlight vod',
        icon: <IconBookmark className={ICON} />,
        run: () => {
          void api.twitch
            .createMarker()
            .then((r) => (r.ok ? toast.success('Marker created') : toast.error('Could not create marker', r.error)))
            .catch((err) => toast.error('Could not create marker', errText(err)))
        }
      })
    }

    cmds.push(
      {
        id: 'action:lock',
        group: 'actions',
        label: locked ? 'Unlock layout' : 'Lock layout',
        keywords: 'lock unlock layout panes drag',
        hint: locked ? 'Locked' : 'Unlocked',
        icon: locked ? <IconLockOpen className={ICON} /> : <IconLock className={ICON} />,
        run: () => setLocked(!locked)
      },
      {
        id: 'action:on-top',
        group: 'actions',
        label: 'Toggle always on top',
        keywords: 'pin window float',
        hint: windowState.alwaysOnTop ? 'On' : 'Off',
        icon: <IconPin className={ICON} />,
        run: () => void api.window.setAlwaysOnTop(!windowState.alwaysOnTop).catch(() => {})
      },
      {
        id: 'action:sound',
        group: 'actions',
        label: soundOn ? 'Mute activity sounds' : 'Unmute activity sounds',
        keywords: 'sound audio chime volume mute unmute alerts',
        hint: soundOn ? 'On' : 'Muted',
        icon: soundOn ? <IconVolume className={ICON} /> : <IconVolumeOff className={ICON} />,
        run: () => {
          if (toggleSound()) playTestChime()
        }
      },
      {
        id: 'action:settings',
        group: 'actions',
        label: 'Open settings',
        keywords: 'preferences twitch account updates',
        shortcut: SETTINGS_SHORTCUT,
        icon: <IconSettings className={ICON} />,
        run: () => openSettings()
      },
      {
        id: 'action:plugin-updates',
        group: 'actions',
        label: 'Check for plugin updates',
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
        label: 'Empty layout…',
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
        // Commands and hotkeys have independent IDs. Only show a unique, active label match.
        const bindings = plugin.hotkeyBindings?.filter(b => b.active && b.label === cmd.label)
        const shortcut = bindings?.length === 1 ? bindings[0].accelerator : null
        cmds.push({
          id: `plugin-cmd:${plugin.id}:${cmd.id}`,
          group: 'plugin-commands',
          label: cmd.label,
          keywords: `${cmd.keywords ?? ''} ${cmd.description ?? ''} plugin command`,
          hint: pluginName,
          shortcut: shortcut ? formatAccelerator(shortcut) : undefined,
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
    live,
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
    rail,
    close
  ])
}

function FooterHint({ keys, children }: { keys: string; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <Kbd keys={keys} />
      {children}
    </span>
  )
}

function PaletteBody({
  onClose,
  openPanel,
  inputRef
}: {
  onClose: () => void
  openPanel: OpenPanel
  inputRef: React.RefObject<HTMLInputElement | null>
}) {
  const baseCommands = useCommands(onClose, openPanel)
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
          label: 'Open creator chat…',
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
    if (activeIndex === 0 && listRef.current) listRef.current.scrollTop = 0
    else el?.scrollIntoView({ block: 'nearest' })
  }, [activeId, activeIndex])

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
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border px-3.5">
        <IconSearch className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search panels, apps and actions"
          aria-label="Search commands"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={activeId ? `${listId}-${activeId}` : undefined}
          autoComplete="off"
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent text-sm select-text text-foreground outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div className="relative flex min-h-0 flex-col">
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Commands"
          className="max-h-[414px] min-h-0 no-scrollbar overflow-y-auto py-1.5 pr-3 pl-1.5"
        >
          {sections.length === 0 ? (
            <p className="px-3 py-8 text-center text-xs text-muted-foreground">No matches for “{query.trim()}”</p>
          ) : (
            sections.map((section) => (
              <div key={section.id} role="group" aria-label={section.label} className="pb-1 last:pb-0">
                <div className="flex h-6 items-center px-2 text-xs font-medium text-muted-foreground">
                  {section.label}
                </div>
                {section.items.map((cmd) => {
                  row += 1
                  const index = row
                  const selected = index === activeIndex
                  // Found by a word that is not on the row: show it.
                  const alias = matchedAlias(`${cmd.label} ${cmd.hint ?? ''}`, cmd.keywords ?? '', query)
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
                        'flex h-8 cursor-default items-center gap-2.5 rounded-[4px] px-2 text-sm',
                        selected ? 'bg-strong text-foreground shadow-[inset_3px_0_0_var(--foreground)]' : 'text-foreground'
                      )}
                    >
                      <span
                        className={cn(
                          'flex size-4 shrink-0 items-center justify-center',
                          selected ? 'text-foreground' : 'text-muted-foreground'
                        )}
                      >
                        {cmd.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium"><Matched text={cmd.label} query={query} />{alias && <span className="text-xs font-normal text-muted-foreground">{' '}<span className="ml-2">matches <Matched text={alias} query={query} /></span></span>}</span>
                      {cmd.hint && (
                        <span className="max-w-[42%] truncate text-xs text-muted-foreground"><Matched text={cmd.hint} query={query} /></span>
                      )}
                      {/* A column of its own, wide enough for three keys, so hints and keycaps each keep one edge. */}
                      <span className="flex w-24 shrink-0 justify-end">{cmd.shortcut && <Kbd keys={cmd.shortcut} />}</span>
                    </div>
                  )
                })}
              </div>
            ))
          )}
        </div>
        <ScrollThumb box={listRef} />
      </div>
      <div className="flex h-10 shrink-0 items-center gap-4 border-t border-border bg-field px-3.5 text-xs text-muted-foreground">
        <span className="mr-auto text-xs tabular-nums" aria-live="polite">
          {activeIndex + 1} of {flat.length} command{flat.length === 1 ? '' : 's'}
        </span>
        <FooterHint keys="↑ ↓">Navigate</FooterHint>
        <FooterHint keys="↵">Run</FooterHint>
        <FooterHint keys="Esc">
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
  const { openPanel: showPanel } = useLayout()
  // The panel this visit opened takes the keyboard; otherwise it goes back where it was.
  const openedPanel = React.useRef<DockPanelId | null>(null)
  const openPanel = React.useCallback((panelId: DockPanelId) => {
    openedPanel.current = panelId
    showPanel(panelId)
  }, [showPanel])
  React.useEffect(() => {
    if (open) openedPanel.current = null
  }, [open])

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
        finalFocus={() => (openedPanel.current && panelFocusTarget(openedPanel.current)) || true}
        className="top-[14vh] translate-y-0 gap-0 overflow-hidden border-border bg-panel p-0 select-none sm:max-w-[600px]"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <PaletteBody onClose={close} openPanel={openPanel} inputRef={inputRef} />
      </DialogContent>
    </Dialog>
  )
}
