import type { ObsTelemetry } from './types'

export type ObsPanelId = 'obs' | 'obs-scenes' | 'obs-audio' | 'obs-outputs'
export type ObsAction = 'scene' | 'mute' | 'toggleMute' | 'volume' | 'startStream' | 'stopStream' |
  'startRecord' | 'stopRecord' | 'pauseRecord' | 'resumeRecord' | 'startReplay' | 'stopReplay' |
  'saveReplay' | 'startCamera' | 'stopCamera' | 'transition' | 'source'
export interface ObsCommand {
  action: ObsAction
  name?: string
  value?: boolean | number
  revertAfterSec?: number
}
export type ObsEvent = { topic: 'obs:scene' | 'obs:stream' | 'obs:record' | 'obs:replay' | 'obs:camera'; value: string }
export type ObsInput = { name: string; muted: boolean; db: number; inScene: boolean }
export interface ObsPrefs {
  vertical: boolean
  scope: 'all' | 'scene'
  pinned: string[]
  hidden: string[]
  scenes: string[]
  audio: string[]
  compact: boolean
  alsoRecord: boolean
  hideOutputs: string[]
}
export interface ObsRule {
  id: string
  rewardId?: string
  rewardTitle: string
  action: 'switch_scene' | 'save_replay' | 'mute_input' | 'toggle_mute'
  sceneName?: string
  inputName?: string
  revertAfterSec?: number
  enabled?: boolean
}
export interface ObsConfig {
  url: string
  autoConnect: boolean
  configured: boolean
  prefs: ObsPrefs
  rules: ObsRule[]
}
export interface ObsState extends ObsConfig {
  status: 'connecting' | 'connected' | 'disconnected' | 'error'
  error: string
  hasPassword: boolean
  canSavePassword: boolean
  scene: string
  scenes: string[]
  transition: string
  transitions: string[]
  sources: string[]
  inputs: ObsInput[]
  replay: boolean
  camera: boolean
  telemetry: ObsTelemetry | null
}
export interface ObsConnection { url: string; password?: string; autoConnect: boolean }
export const defaultObsConfig: ObsConfig = {
  url: 'ws://127.0.0.1:4455', autoConnect: true, configured: false, rules: [],
  prefs: { vertical: false, scope: 'all', pinned: [], hidden: [], scenes: [], audio: [], compact: false, alsoRecord: false, hideOutputs: [] }
}
export const obsPermissions = {
  scene: 'obs:scenes', transition: 'obs:scenes', source: 'obs:sources',
  mute: 'obs:audio', toggleMute: 'obs:audio', volume: 'obs:audio',
  startStream: 'obs:outputs', stopStream: 'obs:outputs', startRecord: 'obs:outputs', stopRecord: 'obs:outputs',
  pauseRecord: 'obs:outputs', resumeRecord: 'obs:outputs', startReplay: 'obs:outputs', stopReplay: 'obs:outputs',
  saveReplay: 'obs:outputs', startCamera: 'obs:outputs', stopCamera: 'obs:outputs'
} as const satisfies Record<ObsAction, string>

function overlay(label: string, width: number, height: number, page = '') {
  return { label, width, height, page }
}
export const OBS_OVERLAYS: Record<string, ReturnType<typeof overlay>[]> = {
  'chat-overlay': [overlay('Chat',450,800)],
  'now-playing': [overlay('Now playing',500,110)],
  'polls-giveaways': [overlay('Giveaway',600,360,'giveaway')],
  'rs3-tracker': [overlay('Collection log',600,400,'log'), overlay('Lives',450,100,'lives')],
  'sponsor-slideshow': [overlay('Sponsors',600,200)],
  'soundboard-tts': [overlay('Soundboard',1,1)],
  'stream-alerts': [overlay('Alerts',800,600,'alerts'), overlay('Goal',600,100,'goal')]
}
