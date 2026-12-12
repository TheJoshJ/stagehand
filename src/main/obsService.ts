import OBSWebSocket, { EventSubscription } from 'obs-websocket-js/json'
import { defaultObsConfig, type ObsState, type ObsConnection, type ObsCommand, type ObsPrefs, type ObsEvent, type ObsRule } from '@shared/obs'
import type { StreamEvent } from '@shared/types'
import type { AppStore } from './store'

const outputRequests = {
  startStream: 'StartStream', stopStream: 'StopStream', startRecord: 'StartRecord', stopRecord: 'StopRecord',
  pauseRecord: 'PauseRecord', resumeRecord: 'ResumeRecord', startReplay: 'StartReplayBuffer',
  stopReplay: 'StopReplayBuffer', saveReplay: 'SaveReplayBuffer', startCamera: 'StartVirtualCam', stopCamera: 'StopVirtualCam'
} as const

export function localObsUrl(raw: string) {
  const url = new URL(raw)
  if (url.protocol !== 'ws:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use a local OBS WebSocket address, such as ws://127.0.0.1:4455.')
  }
  return url.origin
}

const idle = {
  scene: '', scenes: [], transition: '', transitions: [], inputs: [], sources: [],
  replay: false, camera: false, telemetry: null
}

function deadline<T>(work: Promise<T>, ms = 7000) {
  let timer: NodeJS.Timeout
  return Promise.race([work, new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('OBS timed out. Check the WebSocket server.')), ms)
  })]).finally(() => clearTimeout(timer))
}

export class ObsService {
  private client?: OBSWebSocket
  private timer?: NodeJS.Timeout
  private refreshTimer?: NodeJS.Timeout
  private reverts = new Map<string, { timer: NodeJS.Timeout; original: string | boolean }>()
  private revision = 0
  private lastBytes?: { at: number; bytes: number }
  private state: ObsState
  constructor(
    private store: AppStore,
    private changed: (state: ObsState) => void,
    private meters: (data: Record<string, number>) => void,
    private event: (event: ObsEvent) => void
  ) {
    this.state = { ...idle, ...(store.getConfig().obs ?? defaultObsConfig), status: 'disconnected',
      canSavePassword: store.canSaveObsPassword(), hasPassword: Boolean(store.getSecrets().obsPassword), error: '' }
  }

  snapshot() { return this.state }
  publicState() {
    const { status, scene, scenes, sources, transition, transitions, inputs, telemetry, replay, camera } = this.state
    return { status, scene, scenes, sources, transition, transitions, inputs, telemetry, replay, camera }
  }
  private patch(patch: Partial<ObsState>) {
    this.state = { ...this.state, ...patch }
    this.changed(this.state)
  }
  private save() {
    const { configured, url, autoConnect, rules, prefs } = this.state
    this.store.updateConfig({ obs: { configured, url, autoConnect, rules, prefs } })
  }
  preferences(prefs: Partial<ObsPrefs>) {
    this.patch({ prefs: { ...this.state.prefs, ...prefs } })
    this.save()
  }
  setRules(rules: ObsRule[]) {
    this.patch({ rules })
    this.save()
  }
  start() {
    if (this.state.configured && this.state.autoConnect) void this.connect()
  }
  disconnect() {
    clearTimeout(this.timer)
    clearTimeout(this.refreshTimer)
    for (const { timer } of this.reverts.values()) clearTimeout(timer)
    this.reverts.clear()
    this.lastBytes = undefined
    this.revision++
    const previous = this.client
    this.client = undefined
    if (previous) void previous.disconnect().catch(() => {})
    this.patch({ ...idle, status: 'disconnected', error: '' })
  }
  forget() {
    this.disconnect()
    this.store.deletePluginSecret('obs-controls', 'password')
    this.store.updateSecrets({ obsPassword: undefined })
    this.patch({ configured: false, hasPassword: false, url: defaultObsConfig.url })
    this.save()
  }
  // A local Hello is enough for discovery. Never send a credential during detection.
  async detect() {
    if (this.state.configured) return false
    const socket = new WebSocket(defaultObsConfig.url, 'obswebsocket.json')
    try {
      return await deadline(new Promise<boolean>(resolve => {
        socket.onmessage = event => {
          try {
            const msg = JSON.parse(String(event.data))
            resolve(msg.op === 0 && msg.d?.rpcVersion >= 1)
          } catch { resolve(false) }
        }
        socket.onerror = socket.onclose = () => resolve(false)
      }), 1800)
    } catch { return false } finally { socket.close() }
  }

  async test(config: ObsConnection) {
    const url = localObsUrl(config.url)
    if (this.client) throw new Error('Disconnect OBS before testing another connection.')
    const client = new OBSWebSocket()
    try {
      await deadline(client.connect(url, config.password ?? this.store.getSecrets().obsPassword, { eventSubscriptions: 0 }))
      await deadline(client.call('GetVersion'))
    } catch (err) {
      throw new Error((err as {code?:number}).code === 4009 ? 'OBS rejected the password.' : 'Could not reach the OBS WebSocket server.')
    } finally {
      void client.disconnect().catch(() => {})
    }
  }

  async connect(config?: ObsConnection) {
    const url = localObsUrl(config?.url ?? this.state.url)
    this.disconnect()
    if (config) {
      if (config.password !== undefined) this.store.updateSecrets({ obsPassword: config.password || undefined })
      this.patch({ configured: true, url, autoConnect: config.autoConnect, hasPassword: Boolean(this.store.getSecrets().obsPassword) })
      this.save()
    }
    this.patch({ status: 'connecting' })
    const client = this.client = new OBSWebSocket()
    const fail = (error: unknown) => {
      if (this.client !== client) return
      this.disconnect()
      const auth = (error as {code?: number})?.code === 4009
      this.patch({ status: 'error', error: auth ? 'OBS rejected the password.' : 'Could not reach OBS. Check the address and WebSocket server.' })
      if (!auth && this.state.autoConnect) this.timer = setTimeout(() => void this.connect(), 5000)
    }
    client.on('ConnectionClosed', fail)
    try {
      await deadline(client.connect(url, this.store.getSecrets().obsPassword, {
        eventSubscriptions: EventSubscription.All | EventSubscription.InputVolumeMeters
      }))
      if (this.client !== client) return
      this.patch({ status: 'connected' })
      const schedule = () => {
        if (this.client !== client) return
        clearTimeout(this.refreshTimer)
        this.refreshTimer = setTimeout(() => void this.refresh().catch(fail), 120)
      }
      client.on('CurrentProgramSceneChanged', ({ sceneName }) => {
        if (this.client !== client) return
        this.patch({ scene: sceneName })
        this.event({ topic: 'obs:scene', value: sceneName })
        schedule()
      })
      for (const name of ['SceneListChanged','InputCreated','InputRemoved','InputNameChanged','SceneItemCreated',
        'SceneItemRemoved','SceneItemEnableStateChanged','CurrentSceneTransitionChanged'] as const) client.on(name, schedule)
      for (const [name, topic] of [['StreamStateChanged','obs:stream'], ['RecordStateChanged','obs:record'],
        ['ReplayBufferStateChanged','obs:replay'], ['VirtualcamStateChanged','obs:camera']] as const) {
        client.on(name, ({ outputState }) => {
          if (this.client !== client) return
          this.event({ topic, value: outputState })
        })
      }
      client.on('InputMuteStateChanged', e => {
        if (this.client === client) this.patch({ inputs: this.state.inputs.map(i => i.name === e.inputName ? { ...i, muted: e.inputMuted } : i) })
      })
      client.on('InputVolumeChanged', e => {
        if (this.client === client) this.patch({ inputs: this.state.inputs.map(i => i.name === e.inputName ? { ...i, db: e.inputVolumeDb } : i) })
      })
      let lastMeter = 0
      client.on('InputVolumeMeters', ({ inputs }) => {
        if (this.client !== client || Date.now() - lastMeter < 65) return
        lastMeter = Date.now()
        const levels: Record<string, number> = Object.create(null)
        for (const input of inputs) {
          const channels = input.inputLevelsMul
          if (!Array.isArray(channels)) continue
          const peak = Math.max(0.0001, ...channels.map(c => Array.isArray(c) ? Number(c[1]) || 0 : 0))
          levels[String(input.inputName)] = Math.min(1, Math.max(0, 1 + Math.log10(peak) / 3))
        }
        this.meters(levels)
      })
      const poll = async () => {
        if (this.client !== client) return
        try {
          await this.poll(client)
          if (this.client === client) this.timer = setTimeout(poll, 1000)
        } catch (err) { fail(err) }
      }
      void poll()
      await this.refresh()
    } catch (err) { fail(err) }
  }

  private async poll(c: OBSWebSocket) {
    const [stream, record, stats, replay, camera] = await deadline(Promise.all([
      c.call('GetStreamStatus'), c.call('GetRecordStatus'), c.call('GetStats'),
      c.call('GetReplayBufferStatus').catch(() => null), c.call('GetVirtualCamStatus').catch(() => null)
    ]))
    if (this.client !== c) return
    const last = this.lastBytes
    const at = Date.now()
    const bytes = stream.outputBytes
    const bitrateKbps = stream.outputActive && last && bytes >= last.bytes && at > last.at
      ? Math.round((bytes - last.bytes) * 8 / (at - last.at)) : null
    this.lastBytes = stream.outputActive ? { at, bytes } : undefined
    this.patch({ replay: !!replay?.outputActive, camera: !!camera?.outputActive, telemetry: {
      connected: true, streaming: stream.outputActive, recording: record.outputActive, recordingPaused: record.outputPaused,
      streamTimecode: stream.outputTimecode, recordTimecode: record.outputTimecode, bitrateKbps,
      fps: stats.activeFps, cpuUsage: stats.cpuUsage, memoryMb: stats.memoryUsage,
      droppedFrames: stream.outputSkippedFrames, totalFrames: stream.outputTotalFrames,
      renderMissedFrames: stats.renderSkippedFrames, outputSkippedFrames: stats.outputSkippedFrames, updatedAt: at
    } })
  }

  async refresh() {
    const c = this.client
    if (!c || this.state.status !== 'connected') return
    const revision = ++this.revision
    const [list, transitions, inputs, special] = await deadline(Promise.all([
      c.call('GetSceneList'), c.call('GetSceneTransitionList'), c.call('GetInputList'), c.call('GetSpecialInputs')
    ]))
    const scene = list.currentProgramSceneName
    const { sceneItems } = await deadline(c.call('GetSceneItemList', { sceneName: scene }))
    const sources = sceneItems.map(i => String(i.sourceName))
    const active = new Set([...sceneItems.filter(i => i.sceneItemEnabled !== false).map(i => String(i.sourceName)), ...Object.values(special)])
    const groups = sceneItems.filter(i => i.isGroup && i.sceneItemEnabled !== false)
    await deadline(Promise.all(groups.map(async group => {
      const items = await c.call('GetGroupSceneItemList', { sceneName: String(group.sourceName) }).catch(() => null)
      for (const item of items?.sceneItems ?? []) if (item.sceneItemEnabled) active.add(String(item.sourceName))
    })))
    const audio = await deadline(Promise.all(inputs.inputs.map(async input => {
      const name = String(input.inputName)
      try {
        const [vol, mute] = await Promise.all([c.call('GetInputVolume', { inputName: name }), c.call('GetInputMute', { inputName: name })])
        return { name, db: vol.inputVolumeDb, muted: mute.inputMuted, inScene: active.has(name) }
      } catch { return null }
    })))
    if (this.client !== c || revision !== this.revision) return
    this.patch({ scene, scenes: list.scenes.map(s => String(s.sceneName)).reverse(), sources,
      transitions: transitions.transitions.map(t => String(t.transitionName)), transition: transitions.currentSceneTransitionName,
      inputs: audio.filter(i => i !== null) })
  }

  private connected() {
    if (!this.client || this.state.status !== 'connected') throw new Error('Connect OBS in Settings first.')
    return this.client
  }

  async command(cmd: ObsCommand) {
    if (!cmd || typeof cmd.action !== 'string') throw new Error('Invalid OBS command')
    const c = this.connected()
    const name = typeof cmd.name === 'string' ? cmd.name : ''
    const seconds = Math.min(3600, Math.max(0, Number(cmd.revertAfterSec) || 0))
    const key = cmd.action === 'scene' ? 'scene' : 'mute:' + name
    const revert = (original: boolean | string, expected: boolean | string) => {
      const pending = this.reverts.get(key)
      if (pending) clearTimeout(pending.timer)
      this.reverts.delete(key)
      if (!seconds) return
      const before = pending?.original ?? original
      this.reverts.set(key, { original: before, timer: setTimeout(() => {
        this.reverts.delete(key)
        if (c !== this.client) return
        if (typeof before === 'string' && this.state.scene === expected) {
          void this.command({ action: 'scene', name: before }).catch(() => {})
        } else if (typeof before === 'boolean' && this.state.inputs.find(i => i.name === name)?.muted === expected) {
          void this.command({ action: 'mute', name, value: before }).catch(() => {})
        }
      }, seconds * 1000) })
    }
    switch (cmd.action) {
      case 'scene': {
        if (this.state.scene === name && !this.reverts.has('scene')) return
        const previous = this.state.scene
        await deadline(c.call('SetCurrentProgramScene', { sceneName: name }))
        if (this.client === c) revert(previous, name)
        return
      }
      case 'transition':
        await deadline(c.call('SetCurrentSceneTransition', { transitionName: name }))
        return
      case 'mute':
      case 'toggleMute': {
        const input = this.state.inputs.find(i => i.name === name)
        if (!input) throw new Error('Unknown OBS audio input')
        const value = cmd.action === 'toggleMute' ? !input.muted : cmd.value
        if (typeof value !== 'boolean') throw new Error('Expected a mute state')
        await deadline(c.call('SetInputMute', { inputName: name, inputMuted: value }))
        if (this.client === c) revert(input.muted, value)
        return
      }
      case 'volume':
        if (typeof cmd.value !== 'number' || !Number.isFinite(cmd.value) || cmd.value < -100 || cmd.value > 0) throw new Error('Expected -100 to 0 dB')
        await deadline(c.call('SetInputVolume', { inputName: name, inputVolumeDb: cmd.value }))
        return
      case 'source': {
        if (typeof cmd.value !== 'boolean') throw new Error('Expected visibility')
        const sceneName = this.state.scene
        const { sceneItemId } = await deadline(c.call('GetSceneItemId', { sceneName, sourceName: name }))
        await deadline(c.call('SetSceneItemEnabled', { sceneName, sceneItemId, sceneItemEnabled: cmd.value }))
        return
      }
      default:
        if (!Object.hasOwn(outputRequests, cmd.action)) throw new Error('Unsupported OBS action')
        await deadline(c.call(outputRequests[cmd.action]))
    }
  }

  private adding = new Set<string>()
  async addBrowserSource(name: string, url: string, width: number, height: number) {
    const c = this.connected()
    const sceneName = this.state.scene
    if (!sceneName || this.adding.has(name)) throw new Error('Wait for the current OBS scene to finish loading.')
    this.adding.add(name)
    try {
      const { inputs } = await deadline(c.call('GetInputList'))
      if (inputs.some(i => i.inputName === name)) {
        const { inputSettings, inputKind } = await deadline(c.call('GetInputSettings', { inputName: name }))
        if (inputKind !== 'browser_source' || inputSettings.url !== url) throw new Error('A different OBS source already uses this name.')
        const { sceneItems } = await deadline(c.call('GetSceneItemList', { sceneName }))
        const existing = sceneItems.find(i => i.sourceName === name)
        if (!existing) {
          await deadline(c.call('CreateSceneItem', { sceneName, sourceName: name, sceneItemEnabled: true }))
        } else {
          await deadline(c.call('SetSceneItemEnabled', { sceneName, sceneItemId: Number(existing.sceneItemId), sceneItemEnabled: true }))
        }
      } else {
        await deadline(c.call('CreateInput', { sceneName, inputName: name, inputKind: 'browser_source',
          inputSettings: { url, width, height, shutdown: false }, sceneItemEnabled: true }))
      }
      return sceneName
    } finally { this.adding.delete(name) }
  }

  redemption(event: StreamEvent) {
    if (event.type !== 'redemption' || this.state.status !== 'connected') return
    for (const rule of this.state.rules) {
      if (!rule.enabled) continue
      const matches = rule.rewardTitle.toLowerCase() === String(event.meta?.rewardTitle || '').trim().toLowerCase()
      if (!matches) continue
      void this.command(ruleCommand(rule)).catch(err => console.warn('OBS reward action failed', err))
    }
  }
}

export function ruleCommand(rule: ObsRule): ObsCommand {
  switch (rule.action) {
    case 'switch_scene': return { action: 'scene', name: rule.sceneName, revertAfterSec: rule.revertAfterSec }
    case 'mute_input': return { action: 'mute', name: rule.inputName, value: true, revertAfterSec: rule.revertAfterSec }
    case 'toggle_mute': return { action: 'toggleMute', name: rule.inputName }
    case 'save_replay': return { action: 'saveReplay' }
    default: throw new Error('Unknown OBS reward action')
  }
}
