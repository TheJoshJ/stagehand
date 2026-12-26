import * as React from 'react'
import { IconArrowsMove, IconLayoutDashboard, IconSearch } from '@tabler/icons-react'

import { ScrollPane } from '@/components/ui/scroll-pane'
import { cn } from '@/lib/utils'
import {
  BUILTIN_PANEL_LABELS,
  BUILTIN_PANELS,
  createStarterLayout,
  type LayoutNode,
  type StarterLayout
} from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { dragJustEnded, useLayout } from '@/state/layout'
import { PanelIcon } from '@/components/layout/panel-info'
import { COMMAND_PALETTE_SHORTCUT, openCommandPalette } from '@/components/dialogs/command-palette'

const STARTERS: ReadonlyArray<{ id: Exclude<StarterLayout, 'empty'>; name: string; hint: string }> = [
  { id: 'stream', name: 'Stream desk', hint: 'Controls, stats, activity and chat' },
  { id: 'studio', name: 'OBS Studio', hint: 'Scenes and audio beside chat' },
  { id: 'watch', name: 'Watch along', hint: 'Twitch player beside chat' },
  { id: 'compact', name: 'Portrait', hint: 'Stacked for a vertical monitor' }
]

function Diagram({ node }: { node: LayoutNode }) {
  if (node.type === 'pane') {
    const main = node.tabs[0]
    return (
      <span className="flex size-full items-center justify-center rounded-[3px] bg-strong text-muted-foreground">
        {main && <PanelIcon panelId={main} />}
      </span>
    )
  }
  return (
    <span className={cn('flex size-full gap-0.5', node.direction === 'col' && 'flex-col')}>
      {node.children.map((child, i) => (
        <span key={child.id} style={{ flex: `${node.sizes[i]} 1 0%` }} className="min-h-0 min-w-0">
          <Diagram node={child} />
        </span>
      ))}
    </span>
  )
}

const ROW =
  'flex w-full items-center rounded-md border border-border bg-panel text-left transition-colors outline-none hover:border-strong hover:bg-raised focus-visible:ring-2 focus-visible:ring-ring/80'

function Heading({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 text-xs font-semibold text-muted-foreground">{children}</h2>
}

/** The empty workspace: start from a layout, a saved layout, or a single panel. */
export function WorkspaceStart() {
  const { obs } = useDashboard()
  const { startLayout, setLayoutPicker, presets, applyPreset, openPanel, beginPanelDrag, poppedOutPanels } = useLayout()
  const starters = React.useMemo(
    () =>
      STARTERS.filter((s) => s.id !== 'studio' || obs?.configured).map((s) => ({ ...s, tree: createStarterLayout(s.id) })),
    [obs?.configured]
  )
  // Starting a layout closes popouts, so confirm through the picker while any are open.
  const start = (id: StarterLayout) =>
    Object.keys(poppedOutPanels).length ? setLayoutPicker('choose') : startLayout(id)

  return (
    <ScrollPane className="select-none">
      <div className="m-auto w-full max-w-[720px] px-6 py-8">
        <h1 className="text-lg font-semibold">Set up your workspace</h1>
        <p className="mt-1 text-sm text-muted-foreground">Start from a layout, or open one panel at a time.</p>

        <div className="mt-6 grid gap-x-8 gap-y-6 @[620px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <section>
            <Heading>Starter layouts</Heading>
            <div className="flex flex-col gap-2">
              {starters.map(({ id, name, hint, tree }) => (
                <button key={id} type="button" onClick={() => start(id)} className={cn(ROW, 'gap-3 p-2')}>
                  <span aria-hidden className="h-11 w-[72px] shrink-0">
                    <Diagram node={tree} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{name}</span>
                    <span className="block text-xs text-muted-foreground">{hint}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <div className="flex flex-col gap-6">
            {presets.length > 0 && (
              <section>
                <Heading>Your saved layouts</Heading>
                <div className="flex flex-col gap-2">
                  {presets.map((p) => (
                    <button key={p.id} type="button" onClick={() => applyPreset(p.id)} className={cn(ROW, 'h-9 gap-2.5 px-3 text-sm font-medium')}>
                      <IconLayoutDashboard className="size-4 shrink-0 text-muted-foreground" />
                      <span className="truncate">{p.name}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            <section>
              <Heading>Open a panel</Heading>
              <div className="grid grid-cols-2 gap-2">
                {BUILTIN_PANELS.filter((id) => !id.startsWith('obs') || obs?.configured).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onPointerDown={(e) => beginPanelDrag(e, id, BUILTIN_PANEL_LABELS[id])}
                    onClick={() => !dragJustEnded() && openPanel(id)}
                    className={cn(ROW, 'h-8 gap-2 px-2.5 text-xs font-medium')}
                  >
                    <PanelIcon panelId={id} className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate">{BUILTIN_PANEL_LABELS[id]}</span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-4 text-xs text-muted-foreground">
          <button
            type="button"
            onClick={openCommandPalette}
            className="flex h-6 items-center gap-1.5 rounded-[4px] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/80"
          >
            <IconSearch className="size-3.5" />
            Search everything
            <kbd className="rounded-[3px] border border-strong px-1 font-sans text-xs">{COMMAND_PALETTE_SHORTCUT}</kbd>
          </button>
          <span className="flex items-center gap-1.5">
            <IconArrowsMove className="size-3.5" />
            Drag any panel from the sidebar to place it
          </span>
        </div>
      </div>
    </ScrollPane>
  )
}
