import * as React from 'react'

import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { PreferenceToggle } from '@/components/ui/preference-toggle'

export const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err))

export function Section({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-4 p-6">
      <h3 className="text-[20px] leading-6 font-semibold select-none">{title}</h3>
      {children}
    </section>
  )
}

export function SubLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="text-[13px] font-semibold text-foreground select-none">
      {children}
    </label>
  )
}

/** One flat setting row: label (+ quiet hint) left, switch right. The whole row toggles. */
export function SwitchRow({
  id,
  label,
  hint,
  checked,
  disabled,
  onCheckedChange
}: {
  id: string
  label: string
  hint?: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (next: boolean) => void
}) {
  return (
    <label htmlFor={id} className="flex min-h-12 cursor-pointer items-center gap-2 select-none">
      <span className="text-[13px] text-foreground">{label}</span>
      {hint && <span className="min-w-0 truncate text-xs text-muted-foreground">{hint}</span>}
      <PreferenceToggle
        id={id}
        aria-label={label}
        className="ml-auto"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </label>
  )
}

function DemoSwitch() {
  const { auth, setAuth } = useDashboard()
  const [busy, setBusy] = React.useState(false)
  const isDemo = auth.mode === 'demo'

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      setAuth(await window.stagehand.twitch.setMode(next ? 'demo' : 'live'))
    } catch (err) {
      toast.error('Could not change mode', errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SwitchRow
      id="settings-demo-mode"
      label="Demo mode"
      hint="Simulated chat and events"
      checked={isDemo}
      disabled={busy}
      onCheckedChange={(v) => void toggle(v)}
    />
  )
}

function StartupSwitch() {
  const { windowState } = useDashboard()
  const [busy, setBusy] = React.useState(false)

  const toggle = async (next: boolean) => {
    setBusy(true)
    try {
      await window.stagehand.window.setOpenAtLogin(next)
    } catch (err) {
      toast.error('Could not change startup setting', errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SwitchRow
      id="settings-open-at-login"
      label="Launch on startup"
      checked={windowState.openAtLogin}
      disabled={busy}
      onCheckedChange={(v) => void toggle(v)}
    />
  )
}

export function GeneralSection() {
  return (
    <Section title="General">
      <div className="flex flex-col divide-y divide-border/70">
        <StartupSwitch />
        <DemoSwitch />
      </div>
    </Section>
  )
}
