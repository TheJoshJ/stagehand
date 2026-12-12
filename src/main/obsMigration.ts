import { WebContentsView, session } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defaultObsConfig, type ObsConfig, type ObsRule } from '@shared/obs'
import { writeFileAtomicSync } from './fsAtomic'
import type { AppStore } from './store'
import { localObsUrl, ruleCommand } from './obsService'
import type { PersistedPluginRecord } from './plugins/pluginInstaller'

const legacy = 'obs-controls'
const strings = (value: unknown) => Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : []

// Read the previous origin's local preferences without loading plugin code or a preload.
async function readPanelPrefs(): Promise<Record<string, unknown>> {
  const partition = 'persist:stagehand-plugin-obs-controls'
  const protocol = session.fromPartition(partition).protocol
  protocol.handle('stagehand-plugin', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }))
  const win = new WebContentsView({ webPreferences: { partition, sandbox: true, contextIsolation: true } })
  try {
    await win.webContents.loadURL('stagehand-plugin://obs-controls/migrate')
    return await win.webContents.executeJavaScript(`(() => {
      const prefs = {}
      for (const key of ['ui.layout','ui.audio','ui.scenes','obs.verticalMixer','obs.goLive.alsoRecord']) {
        try { prefs[key] = JSON.parse(localStorage.getItem(key)) } catch {}
      }
      return prefs
    })()`)
  } finally {
    win.webContents.close()
    protocol.unhandle('stagehand-plugin')
  }
}

export function convertObsSettings(enabled: boolean, settings: Record<string, unknown>,
  data: Record<string, unknown>, panel: Record<string, unknown>): ObsConfig {
  let url = defaultObsConfig.url
  let autoConnect = enabled && settings.autoConnect !== false
  try { url = localObsUrl(String(settings.wsUrl || url)) } catch { autoConnect = false }
  const mixer = data.obs_mixer_prefs_v1 as Record<string, unknown> | undefined
  const layout = panel['ui.layout'] as Record<string, unknown> | undefined
  const rules: ObsRule[] = Array.isArray(data.obs_rules_v1) ? data.obs_rules_v1.filter(r =>
    r && typeof r.rewardTitle === 'string' && r.rewardTitle.trim() &&
    ['switch_scene','mute_input','toggle_mute','save_replay'].includes(r.action)
  ).map(r => ({ ...r, enabled: enabled && r.enabled !== false })) : []
  return {
    configured: true, autoConnect, url, rules,
    prefs: {
      scope: mixer?.scope === 'all' ? 'all' : 'scene',
      pinned: strings(mixer?.pinned), hidden: strings(mixer?.hidden),
      vertical: !!panel['obs.verticalMixer'], alsoRecord: !!panel['obs.goLive.alsoRecord'],
      scenes: strings(panel['ui.scenes']), audio: strings(panel['ui.audio']),
      compact: !!layout?.compact,
      hideOutputs: ['stream','record','replay'].filter(k => layout?.[k] === false)
    }
  }
}

export async function migrateObs(store: AppStore, root: string) {
  const metaPath = join(root, 'plugins-meta.json')
  if (store.getConfig().obs || !existsSync(metaPath)) return
  try {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
    const old = meta.plugins?.find((p: PersistedPluginRecord) => p.id === legacy)
    if (!old) return
    const file = join(root, 'plugin-data', legacy + '.json')
    const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    const prefs = await readPanelPrefs().catch(() => ({}))
    const config = convertObsSettings(old.enabled, old.settingsValues ?? {}, data, prefs)
    const password = store.getPluginSecrets(legacy).password
    if (password) {
      store.updateSecrets({ obsPassword: password })
      if (store.canSaveObsPassword()) store.deletePluginSecret(legacy, 'password')
    }
    store.updateConfig({ obs: config })
    await store.flush()
  } catch (error) {
    console.error('OBS migration incomplete. Original plugin data retained.', error)
  }
}

// Transfer only after the user has approved the official Automations plugin's OBS permissions.
export function importObsRules(path: string, rules: ObsRule[]) {
  const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid Automations storage')
  data.rules ??= []
  if (!Array.isArray(data.rules)) throw new Error('Invalid Automations rules')
  for (const [index, rule] of rules.entries()) {
    const id = 'obs-import-' + (rule.id || index)
    if (data.rules.some((r: { id: string }) => r.id === id)) continue
    const { action, ...payload } = ruleCommand(rule)
    data.rules.push({
      id, enabled: rule.enabled !== false, name: 'OBS · ' + rule.rewardTitle, cooldownSec: 0,
      trigger: { type: 'twitch_event', eventType: 'redemption', rewardTitle: rule.rewardTitle },
      actions: [{ id: id + '-step', type: 'bus_invoke', targetPluginId: 'stagehand-obs', action, payloadJson: JSON.stringify(payload) }]
    })
  }
  writeFileAtomicSync(path, JSON.stringify(data), 'utf8')
}
