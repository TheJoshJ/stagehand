import { normalizeTwitchLogin } from '@shared/twitch'
import type { TwitchAuthState } from '@shared/types'

/** Virtual native view id of the embedded Twitch popout Viewer Card (shared with main). */
export { VIEWER_CARD_VIEW_ID } from '@shared/constants'

/**
 * Twitch's native popout Viewer Card for `userName` in the current channel
 * (or `channelOverride`, e.g. a creator chat tab's room), or `null` in Demo
 * Mode / without a channel (the React `<UserCard />` is used then).
 */
export function viewerCardUrlFor(
  auth: Pick<TwitchAuthState, 'mode' | 'watchChannel' | 'broadcaster'>,
  userName: string | null | undefined,
  channelOverride?: string | null
): string | null {
  const channel = normalizeTwitchLogin(channelOverride || auth.broadcaster?.login || auth.watchChannel || '')
  const user = (userName ?? '').trim()
  if (auth.mode === 'demo' || !channel || !user) return null
  return `https://www.twitch.tv/popout/${encodeURIComponent(channel)}/viewercard/${encodeURIComponent(user)}`
}
