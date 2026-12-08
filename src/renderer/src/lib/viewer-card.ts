import type { TwitchAuthState } from '@shared/types'

/** Virtual native view id of the embedded Twitch popout Viewer Card (mirrors main). */
export const VIEWER_CARD_VIEW_ID = '__twitch-viewer-card__'

/**
 * Twitch's native popout Viewer Card for `userName` in the current channel,
 * or `null` in Demo Mode / without a channel (the React `<UserCard />` is used then).
 */
export function viewerCardUrlFor(
  auth: Pick<TwitchAuthState, 'mode' | 'watchChannel' | 'broadcaster'>,
  userName: string | null | undefined
): string | null {
  const channel = (auth.broadcaster?.login || auth.watchChannel || '').trim().toLowerCase()
  const user = (userName ?? '').trim()
  if (auth.mode === 'demo' || !channel || !user) return null
  return `https://www.twitch.tv/popout/${encodeURIComponent(channel)}/viewercard/${encodeURIComponent(user)}`
}
