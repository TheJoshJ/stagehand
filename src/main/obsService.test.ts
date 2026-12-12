import { describe, expect, it, vi, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { ObsService, localObsUrl } from './obsService'
import { importObsRules, convertObsSettings } from './obsMigration'
import type { AppStore } from './store'

const { call, connect } = vi.hoisted(() => ({ call: vi.fn(), connect: vi.fn() }))
vi.mock('electron', () => ({}))
vi.mock('obs-websocket-js/json', () => ({
  EventSubscription: { All: 1, InputVolumeMeters: 2 },
  default: class extends EventEmitter {
    call = call
    connect = connect
    async disconnect() {}
  }
}))

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks() })

function setup() {
  const secrets = {obsPassword:'hidden'}
  const store = {
    canSaveObsPassword: () => true, getConfig: () => ({}), updateConfig: vi.fn(),
    getSecrets: () => secrets, updateSecrets: (values: object) => Object.assign(secrets, values)
  } as unknown as AppStore
  const changed = vi.fn()
  const service = new ObsService(store, changed, vi.fn(), vi.fn())
  const replies: Record<string,unknown> = {
    GetSceneList: { currentProgramSceneName:'Game', scenes:[{sceneName:'Game'}] },
    GetSceneItemList: { sceneItems:[{sourceName:'Mic'}] },
    GetSceneTransitionList: { transitions:[],currentSceneTransitionName:'Cut' },
    GetInputList: { inputs:[{inputName:'Mic'}] },
    GetInputVolume: { inputVolumeDb:-12 }, GetInputMute: {inputMuted:false},
    GetStats: {activeFps:60}, GetStreamStatus: {outputActive:true,outputBytes:1000}
  }
  call.mockImplementation(async (method: string) => replies[method] ?? {})
  return { service, replies }
}

describe('native OBS', () => {
  it('restricts connections to loopback and never shares settings with plugins', async () => {
    for (const url of ['ws://example.org','ws://user@localhost','http://localhost','ws://127.0.0.1/foo']) {
      expect(() => localObsUrl(url)).toThrow()
    }
    const {service} = setup()
    await service.connect()
    expect(connect).toHaveBeenCalledWith('ws://127.0.0.1:4455','hidden',expect.anything())
    expect(service.publicState()).toMatchObject({scene:'Game',telemetry:{fps:60},inputs:[{name:'Mic',db:-12,inScene:true}]})
    for (const key of ['url','hasPassword','rules','prefs','password']) expect(service.publicState()).not.toHaveProperty(key)
    await service.command({action:'toggleMute',name:'Mic'})
    expect(call).toHaveBeenCalledWith('SetInputMute',{inputName:'Mic',inputMuted:true})
    await expect(service.command({action:'volume',value:42,name:'Mic'})).rejects.toThrow()
    service.disconnect()
    expect(service.snapshot().telemetry).toBeNull()
  })

  it('checks credentials without saving settings or opening the dashboard session', async () => {
    const { service } = setup()
    await service.test({url:'ws://localhost:4455',autoConnect:true,password:'trial'})
    expect(connect).toHaveBeenCalledWith('ws://localhost:4455','trial',{eventSubscriptions:0})
    expect(service.snapshot()).toMatchObject({configured:false,status:'disconnected'})
    expect(call).toHaveBeenCalledWith('GetVersion')
  })

  it('retries connection failures but stops on bad credentials and manual disconnect', async () => {
    vi.useFakeTimers()
    const {service} = setup()
    connect.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce({code:4009})
    await service.connect()
    await vi.advanceTimersByTimeAsync(11000)
    expect(connect).toHaveBeenCalledTimes(2)
    expect(service.snapshot().error).toMatch(/password/)
    connect.mockRejectedValueOnce(new Error('offline'))
    await service.connect()
    service.disconnect()
    await vi.advanceTimersByTimeAsync(6000)
    expect(connect).toHaveBeenCalledTimes(3)
  })

  it('creates and reuses owned browser sources and leaves name collisions alone', async () => {
    const {service,replies} = setup()
    await service.connect()
    const url = 'http://127.0.0.1:47291/p/chat-overlay/'
    const add = () => service.addBrowserSource('Chat',url,450,800)
    expect(await add()).toBe('Game')
    expect(call).toHaveBeenCalledWith('CreateInput',expect.objectContaining({
      inputSettings: { url,width:450,height:800,shutdown:false }, sceneName:'Game'
    }))
    replies.GetInputList = {inputs:[{inputName:'Chat'}]}
    replies.GetInputSettings = {inputKind:'browser_source',inputSettings:{url}}
    await add()
    expect(call).toHaveBeenCalledWith('CreateSceneItem',expect.objectContaining({sourceName:'Chat'}))
    replies.GetSceneItemList = {sceneItems:[{sourceName:'Chat',sceneItemId:3}]}
    await add()
    expect(call).toHaveBeenCalledWith('SetSceneItemEnabled',{sceneItemId:3,sceneName:'Game',sceneItemEnabled:true})
    replies.GetInputSettings = {inputKind:'other'}
    await expect(add()).rejects.toThrow(/different/)
    service.disconnect()
  })

  it('preserves mixer preferences and reward rules across repeated migration', () => {
    const config = convertObsSettings(true,{wsUrl:'ws://localhost:4466'},{
      obs_mixer_prefs_v1:{pinned:['Mic']},
      obs_rules_v1:[{id:'one',action:'switch_scene',sceneName:'Raid',rewardTitle:'Raid!',revertAfterSec:10}]
    },{'obs.verticalMixer':1})
    expect(config).toMatchObject({url:'ws://localhost:4466',prefs:{pinned:['Mic'],vertical:true}})
    const dir = mkdtempSync(join(tmpdir(),'obs-rules-'))
    try {
      const path = join(dir,'automations.json')
      writeFileSync(path,JSON.stringify({rules:[{id:'keep'}]}))
      importObsRules(path,config.rules)
      importObsRules(path,config.rules)
      const {rules} = JSON.parse(readFileSync(path,'utf8'))
      expect(rules).toHaveLength(2)
      expect(rules[1].actions[0]).toMatchObject({action:'scene',targetPluginId:'stagehand-obs'})
      expect(JSON.parse(rules[1].actions[0].payloadJson)).toEqual({name:'Raid',revertAfterSec:10})
    } finally { rmSync(dir,{recursive:true}) }
  })
})
