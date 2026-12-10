import * as React from 'react'

/**
 * Subtle, synthesized activity chimes (Web Audio API, no audio files).
 *
 * Every chime is a handful of soft sine/triangle partials with a fast attack
 * and a long exponential tail, played through one quiet master gain so a
 * busy stream never becomes fatiguing. Settings persist in localStorage and
 * are shared through a tiny external store so every toggle stays in sync.
 */

const ENABLED_KEY = 'stagehand:activity-sound:enabled'
const VOLUME_KEY = 'stagehand:activity-sound:volume'

export const DEFAULT_ACTIVITY_SOUND_ENABLED = true
export const DEFAULT_ACTIVITY_SOUND_VOLUME = 0.35
/** Master gain at volume = 1. Keeps even a full-volume chime well under clipping. */
const MAX_MASTER_GAIN = 0.25
/** Minimum spacing between chimes so gift bombs / raid bursts never stack up. */
const MIN_INTERVAL_MS = 300

/* ------------------------------------------------------------------ */
/* Settings store                                                      */
/* ------------------------------------------------------------------ */

export interface ActivitySoundSettings {
  enabled: boolean
  /** 0..1 user volume (mapped onto a quiet master gain). */
  volume: number
}

function clampVolume(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_ACTIVITY_SOUND_VOLUME
}

function readSettings(): ActivitySoundSettings {
  let enabled = DEFAULT_ACTIVITY_SOUND_ENABLED
  let volume = DEFAULT_ACTIVITY_SOUND_VOLUME
  try {
    const rawEnabled = localStorage.getItem(ENABLED_KEY)
    if (rawEnabled !== null) enabled = rawEnabled !== 'false' && rawEnabled !== '0'
    const rawVolume = localStorage.getItem(VOLUME_KEY)
    if (rawVolume !== null) volume = clampVolume(Number(rawVolume))
  } catch {
    // storage unavailable: defaults
  }
  return { enabled, volume }
}

let settings: ActivitySoundSettings = readSettings()
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getActivitySoundSettings(): ActivitySoundSettings {
  return settings
}

export function setActivitySoundEnabled(enabled: boolean): void {
  if (settings.enabled === enabled) return
  settings = { ...settings, enabled }
  try {
    localStorage.setItem(ENABLED_KEY, String(enabled))
  } catch {
    // ignore storage failures
  }
  emit()
}

export function setActivitySoundVolume(volume: number): void {
  const v = clampVolume(volume)
  if (settings.volume === v) return
  settings = { ...settings, volume: v }
  try {
    localStorage.setItem(VOLUME_KEY, String(v))
  } catch {
    // ignore storage failures
  }
  if (master && ctx) master.gain.setTargetAtTime(masterGainFor(v), ctx.currentTime, 0.02)
  emit()
}

export function toggleActivitySound(): boolean {
  const next = !settings.enabled
  setActivitySoundEnabled(next)
  return next
}

// Another window (or devtools) changed the keys: follow along.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== ENABLED_KEY && e.key !== VOLUME_KEY) return
    settings = readSettings()
    emit()
  })
}

/** Live activity-sound settings + setters; every caller stays in sync. */
export function useActivitySoundSettings() {
  const value = React.useSyncExternalStore(subscribe, getActivitySoundSettings)
  return {
    ...value,
    setEnabled: setActivitySoundEnabled,
    setVolume: setActivitySoundVolume,
    toggle: toggleActivitySound
  }
}

/* ------------------------------------------------------------------ */
/* Synthesis                                                           */
/* ------------------------------------------------------------------ */

let ctx: AudioContext | null = null
let master: GainNode | null = null
let lastPlayedAt = 0

function masterGainFor(volume: number): number {
  return clampVolume(volume) * MAX_MASTER_GAIN
}

function audio(): { ctx: AudioContext; out: GainNode } | null {
  try {
    if (!ctx) {
      const Ctor =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) return null
      ctx = new Ctor()
      // Gentle low-pass + compressor keep bright partials soft and peaks tame.
      const tone = ctx.createBiquadFilter()
      tone.type = 'lowpass'
      tone.frequency.value = 5200
      tone.Q.value = 0.4
      const comp = ctx.createDynamicsCompressor()
      comp.threshold.value = -18
      comp.knee.value = 12
      comp.ratio.value = 4
      comp.attack.value = 0.003
      comp.release.value = 0.2
      master = ctx.createGain()
      master.gain.value = masterGainFor(settings.volume)
      master.connect(tone)
      tone.connect(comp)
      comp.connect(ctx.destination)
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    return master ? { ctx, out: master } : null
  } catch {
    return null
  }
}

interface NoteOpts {
  /** Hz */
  freq: number
  /** Seconds after the chime starts. */
  at?: number
  /** Decay time (seconds) to near silence. */
  decay?: number
  /** Peak level (relative, pre-master). */
  level?: number
  /** Attack time in seconds. */
  attack?: number
  type?: OscillatorType
  /** Adds a quiet octave partial for a bell-like shimmer. */
  shimmer?: number
  /** Slight detune (cents) for warmth. */
  detune?: number
}

function note(a: { ctx: AudioContext; out: GainNode }, t0: number, o: NoteOpts): void {
  const { ctx: c, out } = a
  const start = t0 + (o.at ?? 0)
  const decay = o.decay ?? 0.9
  const attack = o.attack ?? 0.008
  const level = o.level ?? 0.5
  const end = start + attack + decay + 0.05

  const env = c.createGain()
  env.gain.setValueAtTime(0.0001, start)
  env.gain.exponentialRampToValueAtTime(level, start + attack)
  env.gain.exponentialRampToValueAtTime(0.0001, start + attack + decay)
  env.connect(out)

  const osc = c.createOscillator()
  osc.type = o.type ?? 'sine'
  osc.frequency.setValueAtTime(o.freq, start)
  if (o.detune) osc.detune.setValueAtTime(o.detune, start)
  osc.connect(env)
  osc.start(start)
  osc.stop(end)

  if (o.shimmer) {
    const sEnv = c.createGain()
    sEnv.gain.setValueAtTime(0.0001, start)
    sEnv.gain.exponentialRampToValueAtTime(level * o.shimmer, start + attack)
    sEnv.gain.exponentialRampToValueAtTime(0.0001, start + attack + decay * 0.55)
    sEnv.connect(out)
    const s = c.createOscillator()
    s.type = 'sine'
    s.frequency.setValueAtTime(o.freq * 2, start)
    s.connect(sEnv)
    s.start(start)
    s.stop(end)
  }
}

type Chime = (a: { ctx: AudioContext; out: GainNode }, t: number) => void

// Pitches (Hz), roughly around a warm C/G major palette.
const C5 = 523.25
const E5 = 659.25
const G5 = 783.99
const A4 = 440
const C6 = 1046.5
const E6 = 1318.51
const G6 = 1567.98
const C4 = 261.63
const E4 = 329.63
const G4 = 392

const CHIMES: Record<string, Chime> = {
  /** Soft ascending fifth. */
  follow: (a, t) => {
    note(a, t, { freq: C5, decay: 0.55, level: 0.45, shimmer: 0.12 })
    note(a, t, { freq: G5, at: 0.11, decay: 0.8, level: 0.42, shimmer: 0.12 })
  },
  /** Warm major triad arpeggio. */
  sub: (a, t) => {
    note(a, t, { freq: C5, decay: 0.9, level: 0.38, shimmer: 0.15 })
    note(a, t, { freq: E5, at: 0.09, decay: 0.9, level: 0.36, shimmer: 0.15 })
    note(a, t, { freq: G5, at: 0.18, decay: 1.1, level: 0.36, shimmer: 0.15 })
    note(a, t, { freq: C4, decay: 1.2, level: 0.16, type: 'triangle' })
  },
  /** Bright, high sparkle pair. */
  cheer: (a, t) => {
    note(a, t, { freq: E6, decay: 0.35, level: 0.22, attack: 0.004, shimmer: 0.08 })
    note(a, t, { freq: G6, at: 0.075, decay: 0.5, level: 0.2, attack: 0.004, shimmer: 0.08 })
  },
  /** Rich warm chord swell. */
  raid: (a, t) => {
    const attack = 0.18
    note(a, t, { freq: C4, decay: 1.6, level: 0.22, attack, type: 'triangle' })
    note(a, t, { freq: E4, decay: 1.6, level: 0.2, attack, detune: -4 })
    note(a, t, { freq: G4, decay: 1.6, level: 0.2, attack, detune: 4 })
    note(a, t, { freq: C5, at: 0.05, decay: 1.5, level: 0.2, attack, shimmer: 0.1 })
    note(a, t, { freq: E5, at: 0.1, decay: 1.4, level: 0.14, attack })
  },
  /** Gentle marimba pop (fast decay, woody low partial). */
  redemption: (a, t) => {
    note(a, t, { freq: A4, decay: 0.28, level: 0.5, attack: 0.003 })
    note(a, t, { freq: A4 * 4, decay: 0.08, level: 0.08, attack: 0.002 })
    note(a, t, { freq: E5, at: 0.085, decay: 0.32, level: 0.38, attack: 0.003 })
  },
  /** Soft double chime for everything else. */
  other: (a, t) => {
    note(a, t, { freq: G5, decay: 0.5, level: 0.34, shimmer: 0.1 })
    note(a, t, { freq: G5, at: 0.16, decay: 0.7, level: 0.28, shimmer: 0.1 })
  },
  /** Settings preview: a short, friendly arpeggio. */
  test: (a, t) => {
    note(a, t, { freq: C5, decay: 0.5, level: 0.34, shimmer: 0.12 })
    note(a, t, { freq: E5, at: 0.08, decay: 0.55, level: 0.32, shimmer: 0.12 })
    note(a, t, { freq: C6, at: 0.16, decay: 0.8, level: 0.24, shimmer: 0.1 })
  }
}

const ALIASES: Record<string, keyof typeof CHIMES> = {
  follow: 'follow',
  sub: 'sub',
  resub: 'sub',
  gift: 'sub',
  gift_sub: 'sub',
  giftsub: 'sub',
  cheer: 'cheer',
  bits: 'cheer',
  tip: 'cheer',
  donation: 'cheer',
  raid: 'raid',
  redemption: 'redemption',
  channel_points: 'redemption',
  reward: 'redemption',
  custom: 'other'
}

export function chimeKindFor(eventType: string): keyof typeof CHIMES {
  return ALIASES[eventType.toLowerCase()] ?? 'other'
}

function play(kind: keyof typeof CHIMES, force: boolean): boolean {
  if (!force && !settings.enabled) return false
  if (settings.volume <= 0 && !force) return false
  const now = performance.now()
  if (now - lastPlayedAt < MIN_INTERVAL_MS) return false
  const a = audio()
  if (!a) return false
  lastPlayedAt = now
  try {
    CHIMES[kind](a, a.ctx.currentTime + 0.01)
    return true
  } catch {
    return false
  }
}

/** Plays the chime for a newly arrived Twitch event (respects mute + throttle). */
export function playActivityChime(eventType: string): boolean {
  return play(chimeKindFor(eventType), false)
}

/** Plays a short preview chime regardless of the mute toggle. */
export function playTestChime(): boolean {
  return play('test', true)
}
