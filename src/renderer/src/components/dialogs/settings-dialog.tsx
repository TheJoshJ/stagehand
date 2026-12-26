import * as React from 'react'
import {
  IconDeviceDesktop, IconAlertCircle, IconBrowser, IconBrandTwitch, IconVideo,
  IconDownload, IconKeyboard, IconRestore, IconSettings
} from '@tabler/icons-react'

import { formatRelativeLong } from '@/lib/format'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Section } from '@/components/ui/panel'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { ScrollThumb } from '@/components/ui/scroll-pane'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { GeneralSection, errMsg } from './settings/general-section'
import { ObsConnectionSection } from './settings/obs-connection'
import { RailAppsSection } from './settings/rail-apps-section'
import { TwitchAccountSection } from './settings/twitch-account-section'
import { ManualUpdateNotice, UpdateButton } from './settings/updates-section'

function Updates() {
  const { update } = useDashboard()
  return (
    <>
      <Section title="Updates" className="p-0">
        <div className="flex items-center justify-between gap-4">
          <div className="text-sm tabular-nums">
            Stagehand v{update.currentVersion || '—'}
            {update.lastCheckedAt && (
              <p className="mt-1 text-xs text-muted-foreground" title={new Date(update.lastCheckedAt).toLocaleString()}>
                Last checked {formatRelativeLong(update.lastCheckedAt, Date.now())}
              </p>
            )}
          </div>
          <UpdateButton />
        </div>
        {update.status === 'error' && !update.availableVersion && <p role="alert" className="mt-3 flex items-center gap-2 text-xs text-danger"><IconAlertCircle className="size-4" />{update.error}</p>}
      </Section>
      <ManualUpdateNotice />
    </>
  )
}

function Reset() {
  return (
    <Section title="Reset Stagehand" className="p-0">
      <p className="text-sm leading-5 text-muted-foreground">
        Resetting signs you out and erases local settings, layouts, plugins and media.
        Stagehand will restart at first-time setup.
      </p>
      <Button
        className="mt-4"
        variant="outline"
        onClick={() => void window.stagehand.window.resetProfile().catch(err => toast.error('Reset failed', errMsg(err)))}
      >
        Reset Stagehand…
      </Button>
    </Section>
  )
}

const modifier = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform) ? '⌘' : 'Ctrl'
const shortcuts = [
  { label: 'Open the command palette', keys: [modifier, 'K'] },
  { label: 'Open or focus a panel in sidebar order', keys: [modifier, '1–9'] },
  { label: 'Open Settings', keys: [modifier, ','] },
  { label: 'Close the focused workspace tab', keys: [modifier, 'W'] },
  { label: 'Undo the last activity dismissal when not typing', keys: [modifier, 'Z'] },
  { label: 'Save stream info while editing it', keys: [modifier, 'S'] },
  { label: 'Move through chat messages or events', keys: ['↑', '↓'] },
  { label: 'Reach the name, Delete and Reply on a chat message', keys: ['→'] },
  { label: 'Moderate or reply to the focused chat message', keys: ['Enter'] },
  { label: 'Resize panels when a divider is focused', keys: ['←', '→', '↑', '↓'] },
  { label: 'Go back in Plugins or close a dialog', keys: ['Esc'] }
]

function KeyboardShortcuts() {
  return (
    <Section title="Keyboard shortcuts" className="p-0">
      <dl className="divide-y divide-border">
        {shortcuts.map(({ label, keys }) => (
          <div key={label} className="flex min-h-11 items-center justify-between gap-4 py-2">
            <dt className="text-sm">{label}</dt>
            <dd className="flex shrink-0 gap-1">
              {keys.map(key => <Kbd key={key} keys={key} />)}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

const pages = [
  { title: 'Twitch', Icon: IconBrandTwitch, Page: TwitchAccountSection },
  { title: 'OBS Studio', Icon: IconVideo, Page: ObsConnectionSection },
  { title: 'Sidebar apps', Icon: IconBrowser, Page: RailAppsSection },
  { title: 'General', Icon: IconDeviceDesktop, Page: GeneralSection },
  { title: 'Keyboard shortcuts', Icon: IconKeyboard, Page: KeyboardShortcuts },
  { title: 'Updates', Icon: IconDownload, Page: Updates },
  { title: 'Reset', Icon: IconRestore, Page: Reset }
]

function SettingsContent({ close }: { close: () => void }) {
  const { auth, obs, update } = useDashboard()
  const [active, setActive] = React.useState(0)
  const tabs = React.useRef<Array<HTMLButtonElement | null>>([])
  const id = React.useId()
  const connected = [auth.status === 'connected', obs?.status === 'connected']
  const hasUpdate = ['available', 'downloaded', 'downloading'].includes(update.status)

  const navigate = (e: React.KeyboardEvent) => {
    const next = {
      ArrowDown: (active + 1) % pages.length,
      ArrowUp: (active + pages.length - 1) % pages.length,
      Home: 0,
      End: pages.length - 1
    }[e.key]
    if (next === undefined) return
    e.preventDefault()
    setActive(next)
    tabs.current[next]?.focus()
  }

  return (
    <DialogContent
      className="h-[468px] sm:max-w-[816px]"
      initialFocus={() => {
        const requested = document.activeElement?.getAttribute('data-settings-page')
        const index = Math.max(0, pages.findIndex(page => page.title === requested))
        setActive(index)
        return tabs.current[index]
      }}
    >
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><IconSettings className="size-4" /> Settings</DialogTitle>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 grid-cols-[236px_minmax(0,1fr)] max-sm:grid-cols-[152px_minmax(0,1fr)]">
        <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={navigate}
          className="flex flex-col gap-1 overflow-y-auto border-r border-border bg-panel p-3">
          {pages.map(({ title, Icon }, i) => (
            <button
              type="button" key={title} role="tab" id={`${id}-tab-${i}`} aria-controls={`${id}-page-${i}`}
              ref={el => { tabs.current[i] = el }}
              tabIndex={i === active ? 0 : -1} aria-selected={i === active}
              onClick={() => setActive(i)}
              className={cn(
                'flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
                i === active ? 'bg-hover text-foreground' : 'text-muted-foreground hover:bg-hover hover:text-foreground'
              )}
            >
              <Icon className="size-4 shrink-0 max-sm:hidden" />
              {title}
              {connected[i] && (
                <span className="ml-auto flex items-center gap-1.5 text-xs font-normal text-muted-foreground max-sm:sr-only">
                  <span aria-hidden className="size-1.5 rounded-full bg-live" />
                  Connected
                </span>
              )}
              {title === 'Updates' && hasUpdate && <span title="Update available" className="ml-auto size-1.5 rounded-full bg-warn" />}
            </button>
          ))}
        </div>
        {/* Preserve edits and in-progress connections while changing sections. */}
        {pages.map(({ title, Page }, i) => (
          <SettingsPage key={title} role="tabpanel" id={`${id}-page-${i}`} aria-labelledby={`${id}-tab-${i}`} hidden={i !== active}>
            <Page />
          </SettingsPage>
        ))}
      </div>
      <DialogFooter>
        <span className="mr-auto text-xs text-muted-foreground tabular-nums">Stagehand v{update.currentVersion || '—'}</span>
        <Button variant="outline" onClick={close}>Close</Button>
      </DialogFooter>
    </DialogContent>
  )
}

function SettingsPage({ hidden, children, ...props }: React.ComponentProps<'div'>) {
  const box = React.useRef<HTMLDivElement>(null)
  return (
    <div hidden={hidden} className={cn('relative min-h-0', !hidden && 'flex flex-col')}>
      <div ref={box} tabIndex={0} {...props}
        className="no-scrollbar min-h-0 flex-1 overflow-y-auto px-5 py-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        {children}
      </div>
      <ScrollThumb box={box} watch={hidden} />
    </div>
  )
}

export function SettingsDialog() {
  const { settingsOpen, setSettingsOpen } = useShell()
  return (
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <SettingsContent close={() => setSettingsOpen(false)} />
    </Dialog>
  )
}
