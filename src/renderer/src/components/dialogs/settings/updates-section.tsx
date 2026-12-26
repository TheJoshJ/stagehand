import * as React from 'react'
import {
  IconDownload,
  IconBrandGithub,
  IconCheck,
  IconCloudDownload,
  IconRefresh,
  IconRocket
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { LATEST_RELEASE_URL } from '@shared/constants'
import type { UpdateState } from '@shared/types'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { errMsg } from './general-section'

/** An update exists but can't be installed automatically on this build. */
function needsManualUpdate(update: UpdateState): boolean {
  if (update.status === 'error') return Boolean(update.availableVersion)
  return update.status === 'available' && (update.canAutoUpdate === false || Boolean(update.error))
}

function openRelease(update: UpdateState) {
  void window.stagehand.window
    .openExternal(update.releaseUrl || LATEST_RELEASE_URL)
    .catch((err: unknown) => toast.error('Could not open link', errMsg(err)))
}

/** Amber notice shown above the footer when the update must be installed by hand. */
export function ManualUpdateNotice() {
  const { update } = useDashboard()
  if (!needsManualUpdate(update)) return null
  return (
    <section className="py-4">
      <div
        role="alert"
        className="flex items-start gap-2.5 rounded-[5px] border border-warn/30 bg-warn/[0.07] px-3 py-2.5"
      >
        <IconDownload className="mt-px size-3.5 shrink-0 text-warn" />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-col gap-0.5">
            <span className="text-xs font-medium text-warn tabular-nums">
              Stagehand v{update.availableVersion} is available
            </span>
            <span className="text-xs leading-[1.45] break-words text-muted-foreground">
              {update.error ||
                "Automatic update isn't available on this build — download the latest installer from GitHub."}
            </span>
          </div>
          <Button size="sm" variant="outline" className="self-start" onClick={() => openRelease(update)}>
            <IconBrandGithub />
            Open GitHub release
          </Button>
        </div>
      </div>
    </section>
  )
}

export function UpdateButton() {
  const { update, setUpdate } = useDashboard()
  const [checking, setChecking] = React.useState(false)

  const check = async () => {
    setChecking(true)
    try {
      setUpdate(await window.stagehand.updater.checkForUpdates())
    } catch (err) {
      toast.error('Update check failed', errMsg(err))
    } finally {
      setChecking(false)
    }
  }

  const download = async () => {
    const r = await window.stagehand.updater.downloadUpdate()
    if (!r.ok) toast.error('Download failed', r.error)
  }

  if (needsManualUpdate(update)) {
    return (
      <Button size="sm" variant="outline" onClick={() => openRelease(update)} className="text-warn tabular-nums">
        <IconBrandGithub />
        Get v{update.availableVersion}
      </Button>
    )
  }

  switch (update.status) {
    case 'downloaded':
      return (
        <Button size="sm" onClick={() => void window.stagehand.updater.quitAndInstall()}>
          <IconRocket />
          Restart to update
        </Button>
      )
    case 'available':
      return (
        <Button size="sm" variant="outline" className="tabular-nums" onClick={() => void download()}>
          <IconCloudDownload />
          Get v{update.availableVersion}
        </Button>
      )
    case 'downloading':
      return (
        <Button size="sm" variant="outline" disabled>
          <Spinner />
          {Math.round(update.progress ?? 0)}%
        </Button>
      )
    default: {
      const busy = checking || update.status === 'checking'
      const upToDate = update.status === 'not-available' && !busy
      return (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void check()}
          title={update.status === 'error' ? update.error : undefined}
          className={cn(update.status === 'error' && 'text-danger')}
        >
          {busy ? <Spinner /> : upToDate ? <IconCheck className="text-live" /> : <IconRefresh />}
          {busy ? 'Checking…' : upToDate ? 'Up to date' : update.status === 'error' ? 'Retry' : 'Check for updates'}
        </Button>
      )
    }
  }
}
