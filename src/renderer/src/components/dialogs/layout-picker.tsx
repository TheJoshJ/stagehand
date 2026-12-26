import { BroadcasterLogin } from './settings/twitch-account-section'
import { ObsConnection } from './settings/obs-connection'
import { useDashboard } from '@/state/dashboard'
import * as React from 'react'
import { IconBrandTwitch, IconAperture, IconCheck, IconPlus } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { BUILTIN_PANEL_LABELS, createStarterLayout, type BuiltinPanelId, type LayoutNode, type StarterLayout } from '@/lib/layout-tree'
import { cn } from '@/lib/utils'
import { useLayout } from '@/state/layout'

const choices = [
  { id: 'stream', name: 'Stream desk', hint: 'Manage your stream and follow chat.' },
  { id: 'watch', name: 'Watch along', hint: 'Keep chat beside the Twitch player.' },
  { id: 'compact', name: 'Portrait', hint: 'Stack the player, tools and chat vertically.' },
  { id: 'studio', name: 'OBS Studio', hint: 'Mix audio and switch scenes beside chat.' },
  { id: 'empty', name: 'Start from scratch', hint: 'Click or drag panels from the sidebar.' }
] as const

function Diagram({ node }: { node: LayoutNode }) {
  if (node.type === 'pane') {
    return (
      <span className={cn('flex size-full items-center justify-center rounded-[3px] text-center text-xs font-medium',
        node.activeTab ? 'bg-strong text-foreground' : 'border border-dashed border-strong text-muted-foreground'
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
  const { obs, auth } = useDashboard()
  const [setup, setSetup] = React.useState<'twitch' | 'obs' | null>(null)
  const firstChoice = React.useRef<HTMLButtonElement>(null)
  const previousSetup = React.useRef(setup)
  const twitchButton = React.useRef<HTMLButtonElement>(null)
  const obsButton = React.useRef<HTMLButtonElement>(null)
  const accountBody = React.useRef<HTMLDivElement>(null)
  React.useLayoutEffect(() => {
    if (setup) {
      accountBody.current?.querySelector<HTMLElement>('input, button:not(:disabled)')?.focus()
    } else if (previousSetup.current) {
      const trigger = previousSetup.current === 'twitch' ? twitchButton : obsButton
      trigger.current?.focus()
    }
    previousSetup.current = setup
  }, [setup])
  const accountTitle = setup === 'twitch' ? 'Twitch account' : 'OBS Studio'
  const welcome = mode === 'welcome'
  const clearing = mode === 'empty'
  const [selected, select] = React.useState<StarterLayout>(clearing ? 'empty' : 'stream')
  const previews = React.useMemo(() => choices.map(choice => ({ ...choice, tree: createStarterLayout(choice.id) })), [])
  return (
    <Dialog open onOpenChange={open => {
      if (open) return
      if (setup) setSetup(null)
      else if (!welcome) cancel()
    }}>
      <DialogContent showCloseButton={!welcome} initialFocus={clearing ? undefined : firstChoice}
        className={clearing ? undefined : 'sm:max-w-[760px]'}>
        <DialogHeader>
          <DialogTitle>{setup ? accountTitle : welcome ? 'Welcome to Stagehand' : clearing ? 'Empty this workspace?' : 'Choose a starter layout'}</DialogTitle>
          <DialogDescription>
            {setup ? 'You can also connect later in Settings.' : welcome ? 'Choose a starting layout. You can move panels or switch layouts at any time.'
              : 'This replaces your current layout, unlocks the workspace and closes popouts. Saved layouts and plugins stay available.'}
          </DialogDescription>
        </DialogHeader>
        {setup ? (
          <DialogBody ref={accountBody}>{setup === 'twitch' ? <BroadcasterLogin /> : <ObsConnection onboarding />}</DialogBody>
        ) : !clearing && (
          <DialogBody className="grid gap-3 sm:grid-cols-2">
            {previews.filter(p => p.id !== 'studio' || obs?.configured || selected === 'studio').map(({ id, name, hint, tree }) => (
              <button
                type="button"
                key={id}
                ref={id === 'stream' ? firstChoice : undefined}
                aria-pressed={selected === id}
                onClick={() => select(id)}
                className={cn('flex flex-col gap-1 rounded-md border bg-background p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                  selected === id ? 'border-foreground bg-raised' : 'border-border hover:border-muted-foreground')}
              >
                <span aria-hidden className="mb-1 block h-24 w-full"><Diagram node={tree} /></span>
                <span className="flex w-full items-center justify-between text-sm font-semibold">
                  {name}
                  {selected === id && <IconCheck className="size-4 text-foreground" />}
                </span>
                <span className="text-xs text-muted-foreground">{hint}</span>
              </button>
            ))}
          </DialogBody>
        )}
        <DialogFooter className="flex-wrap">
          {setup ? (
            <Button variant="outline" onClick={() => setSetup(null)}>Back to layouts</Button>
          ) : (
            <>
              {welcome && (
                <div className="mr-auto flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">Optional</span>
                  <Button ref={twitchButton} variant="outline" onClick={() => setSetup('twitch')}>
                    <IconBrandTwitch />{auth.status === 'connected' ? 'Twitch connected' : 'Connect Twitch'}
                  </Button>
                  <Button ref={obsButton} variant="outline" onClick={() => setSetup('obs')}>
                    <IconAperture />{obs?.status === 'connected' ? 'OBS connected' : 'Connect OBS'}
                  </Button>
                </div>
              )}
              {!welcome && <Button variant="ghost" onClick={cancel}>Cancel</Button>}
              <Button variant="default" onClick={() => apply(selected)}>
                {welcome ? 'Start workspace' : selected === 'empty' ? 'Empty layout' : 'Apply layout'}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
