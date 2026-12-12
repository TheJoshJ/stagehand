import { ObsConnection } from './settings/obs-connection'
import { useDashboard } from '@/state/dashboard'
import * as React from 'react'
import { IconCheck, IconPlus } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BUILTIN_PANEL_LABELS, createStarterLayout, type BuiltinPanelId, type LayoutNode, type StarterLayout } from '@/lib/layout-tree'
import { cn } from '@/lib/utils'
import { useLayout } from '@/state/layout'

const choices = [
  { id: 'stream', name: 'Stream desk', hint: 'Manage your stream and follow chat.' },
  { id: 'watch', name: 'Watch along', hint: 'Keep chat beside the Twitch player.' },
  { id: 'compact', name: 'Portrait', hint: 'Keep the player and chat visible as you switch tools.' },
  { id: 'studio', name: 'OBS Studio', hint: 'Mix audio and switch scenes alongside chat and activity.' },
  { id: 'empty', name: 'Start from scratch', hint: 'Click or drag panels from the sidebar.' }
] as const

function Diagram({ node }: { node: LayoutNode }) {
  if (node.type === 'pane') {
    return (
      <span className={cn('flex size-full items-center justify-center rounded-[3px] text-[10px]',
        node.activeTab === 'chat' ? 'bg-[#522828] text-[#ffcac7]' : node.activeTab ? 'bg-[#292928] text-foreground/80' : 'border border-dashed border-[#434341] text-muted-foreground'
      )}>
        {node.tabs.length ? (
          node.tabs.map(tab => BUILTIN_PANEL_LABELS[tab as BuiltinPanelId]).join(' · ')
        ) : <IconPlus className="size-4" />}
      </span>
    )
  }
  return (
    <span className={cn('flex size-full gap-[3px]', node.direction === 'col' && 'flex-col')}>
      {node.children.map((child, i) => (
        <span key={child.id} style={{ flex: node.sizes[i] }} className="min-h-0 min-w-0">
          <Diagram node={child} />
        </span>
      ))}
    </span>
  )
}

export function LayoutPicker() {
  const { layoutPicker, setLayoutPicker, startLayout } = useLayout()
  if (!layoutPicker) return null
  return (
    <PickerContent
      mode={layoutPicker}
      cancel={() => setLayoutPicker(null)}
      apply={startLayout}
    />
  )
}

function PickerContent({ mode, cancel, apply }: {
  mode: 'welcome' | 'choose' | 'empty'
  cancel: () => void
  apply: (layout: StarterLayout) => void
}) {
  const { obs } = useDashboard()
  const [setup, setSetup] = React.useState(false)
  const welcome = mode === 'welcome'
  const clearing = mode === 'empty'
  const [selected, select] = React.useState<StarterLayout>(clearing ? 'empty' : 'stream')
  const previews = React.useMemo(() => choices.map(choice => ({ ...choice, tree: createStarterLayout(choice.id) })), [])
  return (
    <Dialog open onOpenChange={open => { if (!open && !welcome) cancel() }}>
      <DialogContent showCloseButton={!welcome} className={clearing ? 'sm:max-w-sm' : 'sm:max-w-[624px]'}>
        <DialogHeader>
          <DialogTitle>{welcome ? 'Welcome to Stagehand' : clearing ? 'Empty this workspace?' : 'Choose a starter layout'}</DialogTitle>
          <DialogDescription>
            {welcome ? 'Choose a starting layout. You can move panels or switch layouts at any time.'
              : 'This replaces your current layout, unlocks the workspace and closes popouts. Saved layouts and plugins stay available.'}
          </DialogDescription>
        </DialogHeader>
        {!clearing && (
          <DialogBody className="grid gap-3 sm:grid-cols-2">
            {welcome && <details className="sm:col-span-2 text-xs" onToggle={e => setSetup(e.currentTarget.open)}>
              <summary className="cursor-pointer py-1">{obs?.status === 'connected' ? 'OBS Studio connected' : 'Connect OBS Studio (optional)'}</summary>
              {setup && <ObsConnection onboarding />}
            </details>}
            {previews.filter(p => p.id !== 'studio' || obs?.configured || selected === 'studio').map(({ id, name, hint, tree }) => (
              <button
                type="button"
                key={id}
                aria-pressed={selected === id}
                onClick={() => select(id)}
                className={cn('flex flex-col gap-1 rounded-md border bg-background p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                  selected === id ? 'border-primary' : 'border-border hover:border-muted-foreground')}
              >
                <span aria-hidden className="mb-2 block h-24 w-full"><Diagram node={tree} /></span>
                <span className="flex w-full items-center justify-between text-[13px] font-semibold">
                  {name}
                  {selected === id && <IconCheck className="size-4 text-primary" />}
                </span>
                <span className="text-xs text-muted-foreground">{hint}</span>
              </button>
            ))}
          </DialogBody>
        )}
        <DialogFooter>
          {!welcome && <Button size="sm" variant="ghost" onClick={cancel}>Cancel</Button>}
          <Button size="sm" onClick={() => apply(selected)}>
            {welcome ? 'Start workspace' : selected === 'empty' ? 'Empty layout' : 'Apply layout'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
