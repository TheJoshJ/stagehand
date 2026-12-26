import * as React from 'react'
import { IconPencil, IconRefresh, IconX } from '@tabler/icons-react'

import { AppIconView } from '@/lib/app-icons'
import { hostFromUrl } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { errMsg, Section } from './general-section'

export function RailAppsSection() {
  const { apps, setApps } = useDashboard()
  const { syncManifest, manifestSyncing, openEditApp } = useShell()
  const [url, setUrl] = React.useState(apps.manifestUrl)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => setUrl(apps.manifestUrl), [apps.manifestUrl])

  const dirty = url.trim() !== apps.manifestUrl
  const busy = saving || manifestSyncing
  const custom = apps.apps.filter((a) => a.source === 'custom')

  const sync = async () => {
    if (!dirty) {
      await syncManifest()
      return
    }
    setSaving(true)
    try {
      const r = await window.stagehand.apps.setManifestUrl(url.trim())
      if (r.ok) {
        if (r.data) setApps(r.data)
        toast.success(url.trim() ? 'Manifest synced' : 'Manifest cleared')
      } else toast.error('Manifest sync failed', r.error)
    } catch (err) {
      toast.error('Manifest sync failed', errMsg(err))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string, name: string) => {
    setApps(await window.stagehand.apps.removeCustomApp(id))
    toast.info(`Removed ${name}`)
  }

  return (
    <Section title="Apps">
      <label htmlFor="apps-manifest" className="text-[13px] font-medium">App manifest URL</label>
      <form
        className="-mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void sync()
        }}
      >
        <Input
          id="apps-manifest" aria-label="Manifest URL"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Manifest URL (apps.manifest.json)"
          className="font-mono text-[11px]"
        />
        <Button
          type="submit"
          variant={dirty ? 'default' : 'outline'}
          size="default"
          disabled={busy || (!dirty && !apps.manifestUrl)}
          aria-label={dirty ? 'Save and sync manifest' : 'Sync manifest'}
          title={dirty ? 'Save & sync' : 'Sync now'}
        >
          {busy ? <Spinner className="text-current" /> : <IconRefresh />}
          {dirty ? 'Save & sync' : 'Sync'}
        </Button>
      </form>

      {custom.length > 0 && (
        <ul className="flex flex-col divide-y divide-border/70">
          <li className="py-2 text-[13px] font-medium">Custom websites</li>
          {custom.map((app) => (
            <li key={app.id} className="flex h-10 items-center gap-2 select-none">
              <AppIconView icon={app.icon} className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs font-medium">{app.name}</span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{hostFromUrl(app.url)}</span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Edit ${app.name}`}
                title="Edit"
                onClick={() => openEditApp(app)}
              >
                <IconPencil />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Remove ${app.name}`}
                title="Remove"
                className="hover:text-[#ff7a70]"
                onClick={() => void remove(app.id, app.name)}
              >
                <IconX />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
