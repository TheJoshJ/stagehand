import * as React from 'react'
import { IconPencil, IconPlus, IconRefresh, IconX } from '@tabler/icons-react'

import { AppIconView } from '@/lib/app-icons'
import { hostFromUrl } from '@/lib/format'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Section } from '@/components/ui/panel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { errMsg } from './general-section'

export function RailAppsSection() {
  const { apps, setApps } = useDashboard()
  const { syncManifest, manifestSyncing, openAddApp, openEditApp } = useShell()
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
    <Section title="Sidebar apps" className="p-0">
      <p className="text-sm text-muted-foreground">
        Sync a list of websites to the sidebar using a manifest URL.
      </p>
      <label htmlFor="apps-manifest" className="mt-3 mb-1.5 block text-sm font-semibold">Manifest URL</label>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void sync()
        }}
      >
        <Input
          id="apps-manifest"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/apps.manifest.json"
          className="font-mono text-xs"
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

      <div className="mt-5 flex items-center justify-between border-b border-border pb-2">
        <h3 className="text-sm font-semibold">Custom websites</h3>
        <Button variant="outline" size="sm" onClick={openAddApp}>
          <IconPlus /> Add website
        </Button>
      </div>
      {custom.length > 0 && (
        <ul className="flex flex-col divide-y divide-border/70">
          {custom.map((app) => (
            <li key={app.id} className="flex h-10 items-center gap-2 select-none">
              <AppIconView icon={app.icon} className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs font-medium">{app.name}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{hostFromUrl(app.url)}</span>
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
                className="hover:text-danger"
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
