import * as React from 'react'
import {
  IconAdjustmentsHorizontal, IconApps, IconBrandTwitch, IconBroadcast,
  IconRefresh, IconRestore, IconSettings
} from '@tabler/icons-react'

import { formatRelativeLong } from '@/lib/format'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { GeneralSection, Section, errMsg } from './settings/general-section'
import { ObsConnectionSection } from './settings/obs-connection'
import { RailAppsSection } from './settings/rail-apps-section'
import { TwitchAccountSection } from './settings/twitch-account-section'
import { ManualUpdateNotice, UpdateButton } from './settings/updates-section'

function Updates() {
  const { update } = useDashboard()
  return (
    <>
      <Section title="Updates">
        <div className="flex items-center justify-between gap-4">
          <div className="text-[13px]">
            Stagehand v{update.currentVersion || '—'}
            {update.lastCheckedAt && (
              <p className="mt-1 text-xs text-muted-foreground" title={new Date(update.lastCheckedAt).toLocaleString()}>
                Last checked {formatRelativeLong(update.lastCheckedAt, Date.now())}
              </p>
            )}
          </div>
          <UpdateButton />
        </div>
        {update.status === 'error' && !update.availableVersion && <p role="alert" className="text-xs text-[#ff9b93]">{update.error}</p>}
      </Section>
      <ManualUpdateNotice />
    </>
  )
}

function Reset() {
  return (
    <Section title="Reset Stagehand">
      <p className="text-[13px] leading-5 text-muted-foreground">
        Resetting signs you out and erases local settings, layouts, plugins and media.
        Stagehand will restart at first-time setup.
      </p>
      <Button
        className="self-start"
        variant="destructive"
        onClick={() => void window.stagehand.window.resetProfile().catch(err => toast.error('Reset failed', errMsg(err)))}
      >
        Reset Stagehand…
      </Button>
    </Section>
  )
}

const pages = [
  { title: 'Twitch', Icon: IconBrandTwitch, Page: TwitchAccountSection },
  { title: 'OBS Studio', Icon: IconBroadcast, Page: ObsConnectionSection },
  { title: 'Apps', Icon: IconApps, Page: RailAppsSection },
  { title: 'General', Icon: IconAdjustmentsHorizontal, Page: GeneralSection },
  { title: 'Updates', Icon: IconRefresh, Page: Updates },
  { title: 'Reset', Icon: IconRestore, Page: Reset }
]

function SettingsContent({ close }: { close: () => void }) {
  const { auth, obs, update } = useDashboard()
  const [active, setActive] = React.useState(0)
  const { settingsOpen } = useShell()
  React.useEffect(() => {
    if (!settingsOpen) setActive(0)
  }, [settingsOpen])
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
    <DialogContent className="h-[516px] sm:max-w-[760px]">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2"><IconSettings className="size-4" /> Settings</DialogTitle>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 grid-cols-[180px_minmax(0,1fr)] max-sm:grid-cols-[124px_minmax(0,1fr)]">
        <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={navigate}
          className="flex flex-col gap-1 overflow-y-auto border-r border-border bg-[#131312] p-3">
          {pages.map(({ title, Icon }, i) => (
            <button
              type="button" key={title} role="tab" id={`${id}-tab-${i}`} aria-controls={`${id}-page-${i}`}
              ref={el => { tabs.current[i] = el }}
              tabIndex={i === active ? 0 : -1} aria-selected={i === active}
              onClick={() => setActive(i)}
              className={cn(
                'flex h-9 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring',
                i === active ? 'bg-[#30302e] text-foreground' : 'text-muted-foreground hover:bg-[#222220] hover:text-foreground'
              )}
            >
              <Icon className="size-4 shrink-0 max-sm:hidden" />
              {title}
              {connected[i] && <span title="Connected" className="ml-auto size-1.5 rounded-full bg-emerald-400" />}
              {title === 'Updates' && hasUpdate && <span title="Update available" className="ml-auto size-1.5 rounded-full bg-amber-300" />}
            </button>
          ))}
        </div>
        {/* Preserve edits and in-progress connections while changing sections. */}
        {pages.map(({ title, Page }, i) => (
          <div key={title} role="tabpanel" id={`${id}-page-${i}`} aria-labelledby={`${id}-tab-${i}`}
            hidden={i !== active} tabIndex={0} className="overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            <Page />
          </div>
        ))}
      </div>
      <DialogFooter>
        <span className="mr-auto text-xs text-muted-foreground tabular-nums">Stagehand v{update.currentVersion || '—'}</span>
        <Button variant="outline" onClick={close}>Close</Button>
      </DialogFooter>
    </DialogContent>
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
