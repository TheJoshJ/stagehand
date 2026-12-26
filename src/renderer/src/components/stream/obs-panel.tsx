import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconBroadcast,
  IconLayoutColumns,
  IconLayoutRows,
  IconPencil,
  IconPlayerStopFilled,
  IconPlugConnectedX,
  IconVolume,
  IconVolumeOff
} from '@tabler/icons-react'
import { OBS_OVERLAYS, type ObsCommand, type ObsInput, type ObsPanelId, type ObsState } from '@shared/obs'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/format'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Section } from '@/components/ui/panel'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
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
/** OBS timecodes look like `01:02:03.456`; the milliseconds are noise here. */
const clock = (timecode: string | undefined) => timecode?.split('.')[0] || '00:00:00'

export function ObsSettingsButton() {
  const { openSettings } = useShell()
  return (
    <Button variant="ghost" size="icon-xs" aria-label="OBS settings" title="OBS settings" onClick={openSettings}>
      <IconAdjustmentsHorizontal />
    </Button>
  )
}

export function ObsOverlayButtons({ id }: { id: string }) {
  const { obs } = useDashboard()
  if (obs?.status !== 'connected' || !obs.scene || !Object.hasOwn(OBS_OVERLAYS,id)) return null
  const routes = OBS_OVERLAYS[id]
  return <>{routes.map(route => <Button key={route.page} size="xs" variant="ghost"
    title={'Show ' + route.label + ' in ' + obs.scene}
    onClick={() => window.stagehand.obs.addOverlay(id,route.page).then(scene => toast.success(route.label + ' added to ' + scene)).catch(failure)}>
    {routes.length === 1 ? 'Add to OBS' : '+ ' + route.label + ' to OBS'}
  </Button>)}</>
}

/** Every start / stop takes a second click within 6 seconds. */
function useOutputAction(obs: ObsState) {
  const [confirm, setConfirm] = useState<ObsCommand['action']>()
  const [pending, setPending] = useState<ObsCommand['action']>()
  useEffect(() => {
    if (!confirm) return
    const timer = setTimeout(() => setConfirm(undefined), 6000)
    return () => clearTimeout(timer)
  }, [confirm])
  async function run(action: ObsCommand['action']) {
    if (confirm !== action) return setConfirm(action)
    setConfirm(undefined)
    setPending(action)
    try {
      await window.stagehand.obs.command({action})
      if (action === 'startStream' && obs.prefs.alsoRecord && !obs.telemetry?.recording) await window.stagehand.obs.command({action:'startRecord'})
    } catch (e) { failure(e) } finally { setPending(undefined) }
  }
  return { confirm, pending, run, cancel: () => setConfirm(undefined) }
}

/** The stream itself: state, elapsed time and the one Go live / End stream control. */
export function StreamOutput({ obs }: { obs: ObsState }) {
  const { confirm, pending, run, cancel } = useOutputAction(obs)
  const t = obs.telemetry
  if (!t) return null
  const action = t.streaming ? 'stopStream' : 'startStream'
  const armed = confirm === action
  const dropped = t.droppedFrames ?? 0
  const percent = t.totalFrames ? (dropped / t.totalFrames) * 100 : 0
  return (
    <section aria-label="Stream output" className="border-b border-border bg-panel p-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
        <div className="min-w-[150px] flex-1">
          <div className="flex items-center gap-2.5">
            <span className={cn('flex items-center gap-2 text-lg font-semibold', t.streaming ? 'text-live' : 'text-foreground')}>
              <span aria-hidden className={cn('size-2 rounded-full', t.streaming ? 'bg-live' : 'bg-[#7a7972]')} />
              {t.streaming ? 'Live' : 'Offline'}
            </span>
            {t.streaming && <span className="text-lg font-semibold text-foreground tabular-nums">{clock(t.streamTimecode)}</span>}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
            {t.streaming
              ? `${t.bitrateKbps == null ? 'Measuring bitrate' : formatNumber(Math.round(t.bitrateKbps)) + ' kbps'} · ${formatNumber(dropped)} dropped (${percent.toFixed(1)}%)`
              : obs.scene ? `Ready to start on ${obs.scene}` : 'Ready to start'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {armed && <Button size="lg" variant="ghost" onClick={cancel}>Cancel</Button>}
          <Button
            size="lg"
            className="min-w-32 font-semibold"
            variant={t.streaming ? 'destructive' : armed ? 'warning' : 'default'}
            disabled={pending !== undefined}
            onClick={() => void run(action)}
          >
            {pending ? <Spinner className="text-current" /> : t.streaming ? <IconPlayerStopFilled /> : <IconBroadcast />}
            {armed ? (t.streaming ? 'Confirm end' : 'Confirm go live') : t.streaming ? 'End stream' : 'Go live'}
          </Button>
        </div>
      </div>
      {!t.streaming && !t.recording && (
        <label className="mt-2.5 flex min-h-6 w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <Switch size="sm" checked={obs.prefs.alsoRecord} onCheckedChange={alsoRecord => void prefs({alsoRecord})} />
          Record when going live
        </label>
      )}
    </section>
  )
}

function Outputs({ obs }: { obs: ObsState }) {
  const { confirm, pending, run, cancel } = useOutputAction(obs)
  const t = obs.telemetry
  if (!t) return null
  const hidden = obs.prefs.hideOutputs
  const rows = [
    ['record','Recording',t.recording,'startRecord','stopRecord'],
    ['replay','Replay buffer',obs.replay,'startReplay','stopReplay'],
    ['camera','Virtual camera',obs.camera,'startCamera','stopCamera']
  ] as const
  const shown = rows.filter(([key,,on]) => on || !hidden.includes(key))
  return <>
    {(t.streaming || !hidden.includes('stream')) && <StreamOutput obs={obs} />}
    {(shown.length > 0 || hidden.length > 0) && (
      <Section
        title="Outputs"
        actions={hidden.length > 0 && <Button size="xs" variant="ghost" onClick={() => prefs({hideOutputs:[]})}>Show all</Button>}
      >
        <div className="grid grid-cols-1 gap-2 @[560px]:grid-cols-3">
          {shown.map(([key,label,on,start,stop]) => {
            const action = on ? stop : start
            const armed = confirm === action
            const paused = key === 'record' && on && t.recordingPaused
            return (
              <div key={key} className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-panel py-1.5 pr-1.5 pl-2.5 @[560px]:flex-col @[560px]:items-stretch @[560px]:pl-1.5">
                <div className="flex min-w-0 flex-1 items-center gap-2 @[560px]:h-6 @[560px]:flex-none @[560px]:px-1">
                  <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', paused ? 'bg-warn' : on ? 'bg-live' : 'bg-[#5a5955]')} />
                  <span className="truncate text-xs font-medium">{label}</span>
                  <span className={cn('ml-auto shrink-0 text-xs tabular-nums', paused ? 'text-warn' : on ? 'text-live' : 'text-muted-foreground')}>
                    {paused ? 'Paused' : on ? (key === 'record' ? clock(t.recordTimecode) : 'On') : 'Off'}
                  </span>
                </div>
                <div className="flex shrink-0 gap-1.5 @[560px]:*:flex-1">
                  {armed ? <Button size="sm" variant="ghost" onClick={cancel}>Cancel</Button>
                    : on && key === 'record' ? <Button size="sm" variant="outline" onClick={() => send({action:t.recordingPaused ? 'resumeRecord' : 'pauseRecord'})}>{t.recordingPaused ? 'Resume' : 'Pause'}</Button>
                    : on && key === 'replay' ? <Button size="sm" variant="outline" onClick={() => send({action:'saveReplay'})}>Save replay</Button>
                    : null}
                  <Button
                    size="sm"
                    variant={armed ? 'warning' : 'outline'}
                    disabled={pending !== undefined}
                    aria-label={`${armed ? 'Confirm ' : ''}${on ? 'stop' : 'start'} ${label.toLowerCase()}`}
                    onClick={() => void run(action)}
                  >
                    {armed ? 'Confirm' : on ? 'Stop' : 'Start'}
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      </Section>
    )}
  </>
}

function Scenes({ obs }: { obs: ObsState }) {
  const order = obs.prefs.scenes
  return (
    <Section
      title="Scenes"
      actions={
        <>
          <span className="text-xs text-muted-foreground">Transition</span>
          <Select<string> value={obs.transition} onValueChange={name => name && void send({action:'transition',name})}>
            <SelectTrigger size="sm" className="w-28" aria-label="Scene transition"><SelectValue /></SelectTrigger>
            <SelectContent align="end">
              {obs.transitions.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
            </SelectContent>
          </Select>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-2 @[480px]:grid-cols-3">
        {[...obs.scenes].sort((a,b) => rank(order,a)-rank(order,b)).map(name => {
          const current = name === obs.scene
          return (
            <button
              key={name}
              type="button"
              title={name}
              aria-pressed={current}
              onClick={() => send({action:'scene',name})}
              className={cn(
                'flex h-10 min-w-0 items-center gap-2 rounded-md border px-3 text-left text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/80',
                current
                  ? 'border-live/60 bg-live/12 text-foreground'
                  : 'border-border bg-raised text-foreground/85 hover:border-strong hover:bg-hover hover:text-foreground'
              )}
            >
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {current && <span className="flex shrink-0 items-center gap-1.5 text-2xs text-live"><span aria-hidden className="size-1.5 rounded-full bg-live" />Active</span>}
            </button>
          )
        })}
      </div>
    </Section>
  )
}

/** Bottom of the fader and meter scale. The lowest fader step sends OBS's silent value. */
const FLOOR_DB = -60
const SILENT_DB = -100
const TICKS = [-60,-50,-40,-30,-20,-9,0]
const at = (db: number) => ((db - FLOOR_DB) / -FLOOR_DB) * 100 + '%'

function Scale() {
  return <div aria-hidden className="obs-scale">
    {TICKS.map(db => <span key={db} style={{'--at': at(db)} as CSSProperties}>{db}</span>)}
  </div>
}

function Channel({ input, vertical }: { input: ObsInput; vertical: boolean }) {
  const { name, muted, db } = input
  const [draft,setDraft] = useState<number>()
  const value = draft ?? db
  const shown = Math.max(FLOOR_DB, value)
  const mute = (
    <Button
      size="icon-sm"
      variant={muted ? 'warning' : 'outline'}
      aria-pressed={muted}
      aria-label={(muted ? 'Unmute ' : 'Mute ') + name}
      title={(muted ? 'Unmute ' : 'Mute ') + name}
      onClick={() => send({action:'toggleMute',name})}
    >
      {muted ? <IconVolumeOff /> : <IconVolume />}
    </Button>
  )
  const label = <span className={cn('min-w-0 truncate text-xs font-medium', vertical && 'max-w-full')} title={name}>{name}</span>
  const readout = (
    <span className={cn('shrink-0 text-xs whitespace-nowrap tabular-nums', muted ? 'text-warn' : 'text-muted-foreground')}>
      {muted ? 'Muted' : (value <= SILENT_DB ? '−∞' : value.toFixed(1)) + ' dB'}
    </span>
  )
  const range = (
    <input
      type="range"
      className="obs-range"
      aria-label={name + ' volume in dB'}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      min={FLOOR_DB} max="0" step="0.5" value={shown}
      style={{'--fill': at(shown)} as CSSProperties}
      onChange={e => {
        const picked = e.target.valueAsNumber
        const next = picked <= FLOOR_DB ? SILENT_DB : picked
        setDraft(next)
        void send({action:'volume',name,value:next}).then(() => setDraft(old => old === next ? undefined : old))
      }}
    />
  )
  const meter = <div className="obs-meter"><i data-meter={name} /></div>
  if (vertical) return (
    <div className="obs-strip flex min-w-[92px] flex-1 flex-col items-center gap-1.5 rounded-md border border-border bg-panel p-2">
      {label}
      {readout}
      <div className="obs-fader" data-muted={muted}>{range}{meter}<Scale /></div>
      {mute}
    </div>
  )
  return (
    <div className="flex items-center gap-3 border-b border-border py-1.5 last:border-b-0">
      {mute}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">{label}{readout}</div>
        <div className="obs-fader mt-0.5" data-muted={muted}>{meter}<Scale />{range}</div>
      </div>
    </div>
  )
}

const SCOPES = [{value:'scene',label:'In scene'},{value:'all',label:'All inputs'}]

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
  return (
    <Section
      title="Audio mixer"
      meta={hidden.length > 0 && !edit ? `${hidden.length} hidden` : undefined}
      className="flex flex-1 flex-col"
      actions={
        <>
          <Select<string> value={scope} items={SCOPES} onValueChange={v => void prefs({scope:v === 'all' ? 'all' : 'scene'})}>
            <SelectTrigger size="sm" className="w-28" aria-label="Audio scope"><SelectValue /></SelectTrigger>
            <SelectContent align="end">
              {SCOPES.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
          <div role="group" aria-label="Mixer layout" className="flex h-7 items-center gap-0.5 rounded-md border border-border bg-field px-px">
            {([[false,'Rows',IconLayoutRows],[true,'Columns',IconLayoutColumns]] as const).map(([value,label,Icon]) => (
              <Button key={label} size="icon-xs" variant="ghost" aria-label={label} title={label} aria-pressed={vertical === value}
                className={cn(vertical === value && 'bg-strong text-foreground hover:bg-strong')}
                onClick={() => prefs({vertical:value})}><Icon /></Button>
            ))}
          </div>
          <Button size="sm" variant={edit ? 'subtle' : 'outline'} aria-pressed={edit} onClick={() => setEdit(!edit)}>
            {!edit && <IconPencil />}{edit ? 'Done' : 'Edit'}
          </Button>
        </>
      }
    >
      {edit ? obs.inputs.map(({name}) => (
        <div key={name} className="flex min-h-10 items-center gap-4 border-b border-border text-xs last:border-b-0">
          <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
          <label className="flex min-h-6 cursor-pointer items-center gap-2 text-muted-foreground">
            Pin first<Switch size="sm" checked={pinned.includes(name)} onCheckedChange={() => void prefs({pinned:toggle(pinned,name)})} aria-label={'Pin ' + name} />
          </label>
          <label className="flex min-h-6 cursor-pointer items-center gap-2 text-muted-foreground">
            Hide<Switch size="sm" checked={hidden.includes(name)} onCheckedChange={() => void prefs({hidden:toggle(hidden,name)})} aria-label={'Hide ' + name} />
          </label>
        </div>
      )) : (
        <div ref={box} className={cn(vertical && inputs.length > 0 ? 'flex max-h-[460px] min-h-[260px] flex-1 gap-2 overflow-x-auto' : 'flex flex-col')}>
          {inputs.map(input => <Channel key={input.name} input={input} vertical={vertical} />)}
          {!inputs.length && (
            <EmptyState
              inline
              title={obs.inputs.length ? 'No inputs to show' : 'No audio inputs in OBS'}
              description={obs.inputs.length ? 'Every input is hidden or outside the current scene.' : 'Add an audio source in OBS and it appears here.'}
              actions={obs.inputs.length > 0 && <Button size="sm" variant="outline" onClick={() => prefs({scope:'all',hidden:[]})}>Show all inputs</Button>}
            />
          )}
        </div>
      )}
    </Section>
  )
}

/** Shown wherever a panel needs OBS and it is not connected. */
export function ObsDisconnected({ inline }: { inline?: boolean }) {
  const { obs } = useDashboard()
  const { openSettings } = useShell()
  const connecting = obs?.status === 'connecting'
  const retry = Boolean(obs?.configured) && !connecting
  return (
    <EmptyState
      inline={inline}
      icon={inline ? undefined : <IconPlugConnectedX />}
      title={connecting ? 'Connecting to OBS Studio…' : 'OBS Studio is not connected'}
      description={obs?.error || (inline ? 'Connect it for bitrate, FPS and dropped frames.' : 'Connect it to go live, switch scenes and mix audio from here.')}
      actions={
        <>
          {retry && <Button size="sm" variant="outline" onClick={() => window.stagehand.obs.connect().catch(failure)}>Try again</Button>}
          <Button size="sm" variant={retry ? 'ghost' : 'outline'} onClick={openSettings}>{retry ? 'OBS settings' : 'Connect OBS'}</Button>
        </>
      }
    />
  )
}

export function ObsPanel({ panelId }: { panelId: ObsPanelId }) {
  const { obs } = useDashboard()
  if (obs?.status !== 'connected') return <ObsDisconnected />
  const all = panelId === 'obs'
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className={cn('flex min-h-full flex-col', obs.prefs.compact && '[&>section]:py-1.5')}>
        {(all || panelId === 'obs-outputs') && <Outputs obs={obs} />}
        {(all || panelId === 'obs-scenes') && <Scenes obs={obs} />}
        {(all || panelId === 'obs-audio') && <Mixer obs={obs} />}
      </div>
    </div>
  )
}
