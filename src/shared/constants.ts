import type { StreamInfo } from './types'

export const VIEWER_CARD_VIEW_ID = '__twitch-viewer-card__'
export const TWITCH_PLAYER_VIEW_ID = '__twitch-player__'
export const PLUGIN_SETUP_SLOT_PREFIX = 'plugin-setup:'

export const EMPTY_STREAM_INFO: StreamInfo = {
  isLive: false,
  title: '',
  categoryId: '',
  categoryName: '',
  tags: [],
  viewerCount: 0,
  startedAt: null,
  followerCount: 0,
  subscriberCount: 0
}
