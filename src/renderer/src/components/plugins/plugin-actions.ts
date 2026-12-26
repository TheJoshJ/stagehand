import { toast } from '@/lib/toast'
import type { InstalledPluginView, PluginsState } from '@shared/plugin-types'

import { errMsg } from './plugin-helpers'

/** Installs a plugin's pending update and reports the outcome. Resolves to true on success. */
export async function applyPluginUpdate(
  plugin: InstalledPluginView,
  setPlugins: (state: PluginsState) => void
): Promise<boolean> {
  const update = plugin.pendingUpdate
  if (!update) return false
  try {
    const r = await window.stagehand.plugins.approveUpdate(plugin.id)
    if (r.ok) {
      if (r.data) setPlugins(r.data)
      toast.success(`Updated ${plugin.manifest.name}`, `v${update.version}`)
      return true
    }
    toast.error(`Could not update ${plugin.manifest.name}`, r.error)
  } catch (err) {
    toast.error(`Could not update ${plugin.manifest.name}`, errMsg(err))
  }
  return false
}
