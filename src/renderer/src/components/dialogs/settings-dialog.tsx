import { ObsConnectionSection } from './settings/obs-connection'
import { formatRelativeLong } from '@/lib/format'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { toast } from '@/lib/toast'
import { GeneralSection, Section, errMsg } from '@/components/dialogs/settings/general-section'
import { RailAppsSection } from '@/components/dialogs/settings/rail-apps-section'
import { TwitchAccountSection } from '@/components/dialogs/settings/twitch-account-section'
import { ManualUpdateNotice, UpdateButton } from '@/components/dialogs/settings/updates-section'

export function SettingsDialog() {
  const { settingsOpen, setSettingsOpen } = useShell()
  const { update } = useDashboard()

  return (
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
      <DialogContent className="sm:max-w-[460px]">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
        </DialogHeader>
        <DialogBody className="divide-y divide-border p-0">
          <TwitchAccountSection />
          <ObsConnectionSection />
          <RailAppsSection />
          <GeneralSection />
          <ManualUpdateNotice />
          <Section title="Danger zone">
            <div className="flex items-center justify-between gap-4">
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                Sign out, erase local settings, layouts, plugins and media, then restart at first-time setup.
              </p>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void window.stagehand.window.resetProfile().catch(err => toast.error('Reset failed', errMsg(err)))}
              >
                Reset Stagehand…
              </Button>
            </div>
          </Section>
        </DialogBody>
        <DialogFooter className="justify-between py-2">
          <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-muted-foreground">
            <span className="font-mono">Stagehand v{update.currentVersion || '—'}</span>
            {update.lastCheckedAt ? (
              <span
                className="truncate text-[10.5px] text-muted-foreground/70"
                title={new Date(update.lastCheckedAt).toLocaleString()}
              >
                · Last checked {formatRelativeLong(update.lastCheckedAt, Date.now())}
              </span>
            ) : null}
          </span>
          <UpdateButton />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
