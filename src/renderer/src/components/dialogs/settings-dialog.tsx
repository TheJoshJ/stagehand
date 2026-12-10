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
import { GeneralSection } from '@/components/dialogs/settings/general-section'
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
          <RailAppsSection />
          <GeneralSection />
          <ManualUpdateNotice />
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
