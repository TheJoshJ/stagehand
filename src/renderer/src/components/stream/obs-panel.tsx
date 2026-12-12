import { useEffect, useRef, useState } from 'react'
import { IconAdjustments, IconVolume, IconVolumeOff } from '@tabler/icons-react'
import { OBS_OVERLAYS, type ObsCommand, type ObsInput, type ObsPanelId, type ObsState } from '@shared/obs'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { toast } from '@/lib/toast'
import './obs-panel.css'

function failure(error: unknown) {
  toast.error('OBS Studio', error instanceof Error ? error.message : String(error))
}
const send = (cmd: ObsCommand) => window.stagehand.obs.command(cmd).catch(failure)
const prefs = (values: Partial<ObsState['prefs']>) => window.stagehand.obs.preferences(values).catch(failure)
const toggle = (list: string[], name: string) => list.includes(name) ? list.filter(v => v !== name) : [...list,name]
function rank(order: string[], name: string) {
  const index = order.indexOf(name)
  return index < 0 ? Infinity : index
}

export function ObsSettingsButton() {
  const { openSettings } = useShell()
  return <button className="p-1 text-muted-foreground hover:text-foreground" title="OBS settings" onClick={openSettings}><IconAdjustments size={15} /></button>
}

export function ObsOverlayButtons({ id }: { id: string }) {
  const { obs } = useDashboard()
  if (obs?.status !== 'connected' || !obs.scene || !Object.hasOwn(OBS_OVERLAYS,id)) return null
  const routes = OBS_OVERLAYS[id]
  return <>{routes.map(route => <Button key={route.page} size="sm" variant="ghost"
    title={'Show ' + route.label + ' in ' + obs.scene}
    onClick={() => window.stagehand.obs.addOverlay(id,route.page).then(scene => toast.success(route.label + ' added to ' + scene)).catch(failure)}>
    {routes.length === 1 ? 'Add to OBS' : '+ ' + route.label + ' to OBS'}
  </Button>)}</>
}

function Outputs({ obs }: { obs: ObsState }) {
  const [confirm, setConfirm] = useState<ObsCommand['action']>()
  const [pending,setPending] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setConfirm(undefined), 6000)
    return () => clearTimeout(timer)
  }, [confirm])
  const t = obs.telemetry
  if (!t) return null
  const rows = [
    ['stream','Stream',t.streaming,'startStream','stopStream',t.streamTimecode],
    ['record','Recording',t.recording,'startRecord','stopRecord',t.recordTimecode],
    ['replay','Replay buffer',obs.replay,'startReplay','stopReplay',''],
    ['camera','Virtual camera',obs.camera,'startCamera','stopCamera','']
  ] as const
  async function run(action: ObsCommand['action']) {
    if (confirm !== action) return setConfirm(action)
    setConfirm(undefined)
    setPending(true)
    try {
      await window.stagehand.obs.command({action})
      if (action === 'startStream' && obs.prefs.alsoRecord && !t?.recording) await window.stagehand.obs.command({action:'startRecord'})
    } catch (e) { failure(e) } finally { setPending(false) }
  }
  return <section>
    <header>Outputs
      {!!obs.prefs.hideOutputs.length && <button onClick={() => prefs({hideOutputs:[]})}>Show all</button>}
    </header>
    {rows.map(([key,label,on,start,stop,time]) => {
      if (!on && obs.prefs.hideOutputs.includes(key)) return null
      const action = on ? stop : start
      const verb = on ? 'Stop' : key === 'stream' ? 'Go live' : 'Start'
      return <div key={key} className="obs-row">
        <span className={on ? 'text-emerald-400' : ''}>{label}</span>
        <span className="mr-auto tabular-nums text-muted-foreground">{on && time?.split('.')[0]}</span>
        {on && key === 'record' && <button onClick={() => send({action:t.recordingPaused ? 'resumeRecord' : 'pauseRecord'})}>{t.recordingPaused ? 'Resume' : 'Pause'}</button>}
        {on && key === 'replay' && <button onClick={() => send({action:'saveReplay'})}>Save replay</button>}
        {confirm === action && <button onClick={() => setConfirm(undefined)}>Cancel</button>}
        <button disabled={pending} data-alert={confirm === action} onClick={() => run(action)}>{confirm === action ? 'Confirm ' + verb.toLowerCase() : verb + '…'}</button>
      </div>
    })}
    {!t.streaming && !t.recording && !obs.prefs.hideOutputs.includes('stream') && <label className="mt-2 flex items-center gap-2 text-muted-foreground">
      <input type="checkbox" checked={obs.prefs.alsoRecord} onChange={e => prefs({alsoRecord:e.target.checked})} />Record when going live
    </label>}
  </section>
}

function Scenes({ obs }: { obs: ObsState }) {
  const order = obs.prefs.scenes
  return <section>
    <header>Scenes
      <select aria-label="Scene transition" value={obs.transition} onChange={e => send({action:'transition',name:e.target.value})}>
        {obs.transitions.map(name => <option key={name}>{name}</option>)}
      </select>
    </header>
    <div className="obs-scenes">
      {[...obs.scenes].sort((a,b) => rank(order,a)-rank(order,b)).map(name =>
        <button key={name} title={name} aria-pressed={name === obs.scene} onClick={() => send({action:'scene',name})}>{name}</button>)}
    </div>
  </section>
}

function Channel({ input, vertical }: { input: ObsInput; vertical: boolean }) {
  const { name, muted, db } = input
  const [draft,setDraft] = useState<number>()
  const value = draft ?? db
  return <div className="obs-channel">
    <button title={(muted ? 'Unmute ' : 'Mute ') + name} data-alert={muted} onClick={() => send({action:'toggleMute',name})}>
      {muted ? <IconVolumeOff size={15} /> : <IconVolume size={15} />}
    </button>
    <strong className="truncate" title={name}>{name}</strong>
    <span className="tabular-nums">{value <= -100 ? '−∞' : value.toFixed(1)} dB</span>
    <div className="obs-fader">
      <div className="obs-meter"><i data-meter={name} /></div>
      <input type="range" aria-label={name + ' volume in dB'} aria-orientation={vertical ? 'vertical' : 'horizontal'}
        min="-100" max="0" step="0.5" value={value}
        onChange={e => {
          const next = e.target.valueAsNumber
          setDraft(next)
          void send({action:'volume',name,value:next}).then(() => setDraft(old => old === next ? undefined : old))
        }} />
    </div>
  </div>
}

function Mixer({ obs }: { obs: ObsState }) {
  const { vertical, pinned, hidden, scope, audio } = obs.prefs
  const box = useRef<HTMLDivElement>(null)
  const [edit,setEdit] = useState(false)
  useEffect(() => window.stagehand.obs.onMeters(levels => {
    box.current?.querySelectorAll<HTMLElement>('[data-meter]').forEach(bar => {
      bar.style.setProperty('--level', String(levels[bar.dataset.meter!] || 0))
    })
  }), [])
  const inputs = obs.inputs.filter(i => !hidden.includes(i.name) && (scope === 'all' || i.inScene || pinned.includes(i.name)))
    .sort((a,b) => Number(pinned.includes(b.name))-Number(pinned.includes(a.name)) || rank(audio,a.name)-rank(audio,b.name))
  return <section>
    <header>Audio
      <select aria-label="Audio scope" value={scope} onChange={e => prefs({scope:e.target.value === 'all' ? 'all' : 'scene'})}>
        <option value="scene">In scene</option><option value="all">All inputs</option>
      </select>
      <button onClick={() => prefs({vertical:!vertical})}>{vertical ? 'Vertical' : 'Horizontal'}</button>
      <button aria-pressed={edit} onClick={() => setEdit(!edit)}>{edit ? 'Done' : 'Edit'}</button>
    </header>
    {edit ? obs.inputs.map(({name}) => <div key={name} className="obs-row">
      <span className="mr-auto truncate">{name}</span>
      <button aria-pressed={pinned.includes(name)} onClick={() => prefs({pinned:toggle(pinned,name)})}>Pin</button>
      <button aria-pressed={hidden.includes(name)} onClick={() => prefs({hidden:toggle(hidden,name)})}>Hide</button>
    </div>) : <div ref={box} className={vertical ? 'obs-vertical' : 'obs-horizontal'}>
      {inputs.map(input => <Channel key={input.name} input={input} vertical={vertical} />)}
      {!inputs.length && <p className="text-muted-foreground">No visible audio inputs.</p>}
    </div>}
  </section>
}

export function ObsPanel({ panelId }: { panelId: ObsPanelId }) {
  const { obs } = useDashboard()
  const { openSettings } = useShell()
  if (obs?.status !== 'connected') return <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-xs">
    {obs?.error || (obs?.status === 'connecting' ? 'Connecting to OBS…' : 'OBS Studio is disconnected.')}
    {obs?.configured && obs.status !== 'connecting' && <Button size="sm" onClick={() => window.stagehand.obs.connect().catch(failure)}>Connect</Button>}
    <Button size="sm" variant="outline" onClick={openSettings}>Open settings</Button>
  </div>
  return <div className="obs-panel" data-compact={obs.prefs.compact}>
    {(panelId === 'obs' || panelId === 'obs-outputs') && <Outputs obs={obs} />}
    {(panelId === 'obs' || panelId === 'obs-scenes') && <Scenes obs={obs} />}
    {(panelId === 'obs' || panelId === 'obs-audio') && <Mixer obs={obs} />}
  </div>
}
