import { normalizeTwitchLogin } from '@shared/twitch'
import type { TwitchAuthState } from '@shared/types'

export type ConnectionTone = 'live' | 'connecting' | 'demo' | 'offline'

export interface ConnectionView {
  isDemo: boolean
  /** Signed in as broadcaster in live mode: full chat + moderation. */
  isAuthed: boolean
  /** Live mode without OAuth: anonymous, watch-only chat. */
  readOnly: boolean
  tone: ConnectionTone
  channel: string
}

export function connectionView(auth: TwitchAuthState): ConnectionView {
  const isDemo = auth.mode === 'demo'
  const isAuthed = !isDemo && auth.status === 'connected'
  const channel = normalizeTwitchLogin(auth.watchChannel || '')
  let tone: ConnectionTone
  switch (auth.chatConnection) {
    case 'live-readonly':
    case 'live-authenticated':
      tone = 'live'
      break
    case 'connecting':
      tone = 'connecting'
      break
    case 'demo':
      tone = 'demo'
      break
    default:
      tone = isDemo ? 'demo' : 'offline'
  }
  return { isDemo, isAuthed, readOnly: !isDemo && !isAuthed, tone, channel }
}

export const TONE_DOT: Record<ConnectionTone, string> = {
  live: 'bg-emerald-400',
  connecting: 'animate-pulse bg-amber-300',
  demo: 'bg-amber-300',
  offline: 'bg-[#5a5955]'
}
