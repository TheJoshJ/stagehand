import type { StreamInfo } from './types'

export const VIEWER_CARD_VIEW_ID = '__twitch-viewer-card__'
export const TWITCH_PLAYER_VIEW_ID = '__twitch-player__'
export const PLUGIN_SETUP_SLOT_PREFIX = 'plugin-setup:'

export const TWITCH_REDIRECT_PORT = 38472
export const TWITCH_REDIRECT_URI = `http://localhost:${TWITCH_REDIRECT_PORT}/auth/twitch/callback`
export const GITHUB_REPO_OWNER = 'TheJoshJ'
export const GITHUB_REPO_NAME = 'stagehand'
export const LATEST_RELEASE_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`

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
