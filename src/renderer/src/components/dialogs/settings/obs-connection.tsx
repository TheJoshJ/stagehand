import { useEffect, useState } from 'react'
import { defaultObsConfig } from '@shared/obs'
import { useDashboard } from '@/state/dashboard'
import { Button } from '@/components/ui/button'
import { PreferenceToggle } from '@/components/ui/preference-toggle'
import { Input } from '@/components/ui/input'
import { toast } from '@/lib/toast'
import { Section, errMsg } from './general-section'

export function ObsConnectionSection() {
  return <Section title="OBS Studio"><ObsConnection /></Section>
}

export function ObsConnection({ onboarding = false }: { onboarding?: boolean }) {
  const { obs } = useDashboard()
  const [address, setAddress] = useState<string>()
  const [password, setPassword] = useState('')
  const [auto, setAuto] = useState<boolean>()
  const [testing,setTesting] = useState(false)
  const [detected,setDetected] = useState(false)
  const discover = obs?.configured === false && (address ?? obs.url) === defaultObsConfig.url
  useEffect(() => {
    let active = true
    if (discover) void window.stagehand.obs.detect().then(found => { if (active) setDetected(found) }).catch(() => {})
    return () => { active = false }
  }, [discover])
  if (!obs) return null
  const api = window.stagehand.obs
  const connected = obs.status === 'connected'
  const busy = obs.status === 'connecting'
  const connection = { url: address ?? obs.url, password: password || undefined, autoConnect: auto ?? obs.autoConnect }
  const test = async () => {
    setTesting(true)
    try {
      await api.test(connection)
      toast.success('OBS connection verified')
    } catch (e) { toast.error('Connection failed', errMsg(e)) } finally { setTesting(false) }
  }
  const connect = async () => {
    try {
      await api.connect(connection)
      setPassword('')
    } catch (e) { toast.error('Check your OBS settings', errMsg(e)) }
  }
  return (
    <div className="grid gap-3 text-[13px]">
      {discover && detected && <p className="text-emerald-400">Found OBS on this computer.</p>}
      {!obs.canSavePassword && <p>The system keychain is unavailable. Your password will only be used for this session.</p>}
      <p className="text-muted-foreground">
        In OBS, open Tools → WebSocket Server Settings. Enable the server and copy the password from Show Connect Info.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">Local server
          <Input value={address ?? obs.url} placeholder={defaultObsConfig.url} onChange={e => setAddress(e.target.value)} />
        </label>
        <label className="grid gap-1">Password
          <Input type="password" autoComplete="off" placeholder={obs.hasPassword ? (obs.canSavePassword ? 'Saved password' : 'Session password') : 'If enabled'} value={password} onChange={e => setPassword(e.target.value)} />
        </label>
      </div>
      <label className="flex cursor-pointer items-center gap-1">
        <PreferenceToggle checkbox aria-label="Connect at startup and retry if OBS closes" checked={auto ?? obs.autoConnect} onCheckedChange={setAuto} />
        Connect at startup and retry if OBS closes
      </label>
      <div role="status" className={obs.error ? 'text-[#ff9b93]' : connected ? 'text-emerald-400' : 'text-muted-foreground'}>
        {obs.error || (connected ? `Connected${obs.scene ? ' · ' + obs.scene : ''}` : busy ? 'Connecting…' : 'Disconnected')}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {obs.configured && <Button size="sm" variant="ghost" className="mr-auto" onClick={() => { setAddress(undefined); setPassword(''); setAuto(undefined); void api.forget() }}>Forget connection</Button>}
        {(connected || busy || obs.error) && <Button size="sm" variant="outline" onClick={() => api.disconnect()}>Disconnect</Button>}
        {!connected && !busy && <Button size="sm" variant="outline" disabled={testing} onClick={test}>{testing ? 'Checking…' : 'Test connection'}</Button>}
        <Button size="sm" disabled={busy || testing} onClick={connect}>{connected ? 'Save & reconnect' : busy ? 'Connecting…' : 'Connect OBS'}</Button>
      </div>
      {!onboarding && obs.configured && (
        <fieldset className="grid gap-2 border-t border-border pt-2">
          <legend className="pr-3 font-semibold">Panel preferences</legend>
          <label className="flex cursor-pointer items-center gap-1">
            <PreferenceToggle checkbox aria-label="Compact spacing" checked={obs.prefs.compact}
              onCheckedChange={compact => void api.preferences({ compact })} />
            Compact spacing
          </label>
          <div className="flex flex-wrap gap-x-4">
            {Object.entries({stream: 'Stream', record: 'Recording', replay: 'Replay buffer', camera: 'Camera'}).map(([id, label]) =>
              <label className="flex cursor-pointer items-center gap-1" key={id}>
                <PreferenceToggle checkbox aria-label={`Show ${label}`} checked={!obs.prefs.hideOutputs.includes(id)}
                  onCheckedChange={show => void api.preferences({hideOutputs: show ? obs.prefs.hideOutputs.filter(k => k !== id) : [...obs.prefs.hideOutputs, id]})} />
                {label}
              </label>)}
          </div>
          <p className="text-xs text-muted-foreground">Active outputs always remain visible.</p>
        </fieldset>
      )}
      {!onboarding && !!obs.rules.length && <>
        <p>Imported rewards are active here until you enable the updated Automations plugin and approve OBS access.</p>
        {obs.rules.map((rule,i) => <label key={i} className="flex cursor-pointer gap-2">
          <PreferenceToggle checkbox aria-label={rule.rewardTitle} checked={!!rule.enabled}
            onCheckedChange={enabled => void api.setRules(obs.rules.map(r => r === rule ? {...r, enabled} : r))} />
          {rule.rewardTitle} → {rule.action.replaceAll('_',' ')} {rule.sceneName || rule.inputName}
        </label>)}
      </>}
    </div>
  )
}
