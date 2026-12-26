import type {
  ChatMessage,
  ChatSettings,
  StreamEvent,
  StreamEventType,
  StreamInfo,
  TwitchCategory
} from '@shared/types'

export const DEMO_CATEGORIES: TwitchCategory[] = [
  { id: '509658', name: 'Just Chatting' },
  { id: '1469308723', name: 'Software and Game Development' },
  { id: '29307', name: 'Path of Exile' },
  { id: '516575', name: 'VALORANT' },
  { id: '27471', name: 'Minecraft' },
  { id: '33214', name: 'Fortnite' }
]

export function createInitialDemoStreamInfo(): StreamInfo {
  return {
    isLive: true,
    title: 'Late-night ranked climb & community games | !discord !commands',
    categoryId: '509658',
    categoryName: 'Just Chatting',
    tags: ['English', 'Chill', 'Community', 'Interactive'],
    viewerCount: 842,
    startedAt: new Date(Date.now() - 2 * 60 * 60 * 1000 - 18 * 60 * 1000).toISOString(),
    followerCount: 24610,
    subscriberCount: 518
  }
}

export function createInitialDemoChatSettings(): ChatSettings {
  return {
    slowMode: false,
    slowModeWaitTime: 3,
    followerMode: true,
    followerModeDuration: 10,
    subscriberMode: false,
    emoteMode: false,
    uniqueChatMode: false
  }
}

const DEMO_GIFT_RECIPIENTS = ['Pixel_Fox', 'Cobalt_TV', 'sunny_day', 'Maple_Live', 'Lofi_Gamer'].map(
  (userDisplayName, i) => ({ userId: `u-gift-${i}`, userDisplayName })
)

export function createInitialDemoEvents(): StreamEvent[] {
  const now = Date.now()
  return [
    {
      id: 'demo-evt-1',
      type: 'resub',
      timestamp: now - 45_000,
      userId: 'u-101',
      userName: 'alex_plays',
      userDisplayName: 'Alex_Plays',
      headline: 'Resubscribed for 18 months (Tier 1)',
      message: 'Great stream today! That clutch round was wild.',
      meta: { tier: '1000', months: 18, streakMonths: 18 }
    },
    {
      id: 'demo-evt-2',
      type: 'redemption',
      timestamp: now - 2 * 60_000,
      userId: 'u-102',
      userName: 'pixel_fox',
      userDisplayName: 'Pixel_Fox',
      headline: 'Redeemed "Hydrate & Posture Check"',
      message: 'Drink water!',
      meta: { rewardTitle: 'Hydrate & Posture Check', rewardCost: 500 }
    },
    {
      id: 'demo-evt-3',
      type: 'gift_sub',
      timestamp: now - 5 * 60_000,
      userId: 'u-103',
      userName: 'night_owl',
      userDisplayName: 'Night_Owl',
      headline: 'Gifted 5 Tier 1 Subs to the community!',
      meta: { tier: '1000', giftCount: 5, giftRecipients: DEMO_GIFT_RECIPIENTS }
    },
    {
      id: 'demo-evt-4',
      type: 'cheer',
      timestamp: now - 11 * 60_000,
      userId: 'u-104',
      userName: 'cobalt_tv',
      userDisplayName: 'Cobalt_TV',
      headline: 'Cheered 1,000 Bits',
      message: 'Calling the win on this next match!',
      meta: { bits: 1000 }
    },
    {
      id: 'demo-evt-5',
      type: 'follow',
      timestamp: now - 16 * 60_000,
      userId: 'u-105',
      userName: 'sunny_day',
      userDisplayName: 'sunny_day',
      headline: 'Followed the channel'
    },
    {
      id: 'demo-evt-6',
      type: 'raid',
      timestamp: now - 28 * 60_000,
      userId: 'u-106',
      userName: 'maple_live',
      userDisplayName: 'Maple_Live',
      headline: 'Raided with 142 viewers!',
      meta: { viewers: 142 }
    }
  ]
}

export function createInitialDemoChat(): ChatMessage[] {
  const now = Date.now()
  return [
    {
      id: 'demo-msg-1',
      timestamp: now - 90_000,
      userId: 'u-201',
      userName: 'mod_sam',
      userDisplayName: 'ModSam',
      color: '#22c55e',
      badges: [
        { id: 'moderator', version: '1', label: 'MOD', color: '#22c55e' },
        { id: 'subscriber', version: '12', label: 'SUB', color: '#9c87f5' }
      ],
      text: 'Welcome in everyone! Remember to keep chat chill and have fun.',
      isBroadcaster: false,
      isMod: true,
      isVip: false,
      isSubscriber: true,
      userMessageCount: 240
    },
    {
      id: 'demo-msg-2',
      timestamp: now - 62_000,
      userId: 'u-202',
      userName: 'alex_plays',
      userDisplayName: 'Alex_Plays',
      color: '#9c87f5',
      badges: [{ id: 'subscriber', version: '18', label: 'SUB', color: '#9c87f5' }],
      text: 'That setup looks way cleaner today — audio levels are super crisp too',
      isBroadcaster: false,
      isMod: false,
      isVip: false,
      isSubscriber: true,
      userMessageCount: 2
    },
    {
      id: 'demo-msg-3',
      timestamp: now - 40_000,
      userId: 'u-203',
      userName: 'starlight_gg',
      userDisplayName: 'Starlight_GG',
      color: '#f59e0b',
      badges: [{ id: 'vip', version: '1', label: 'VIP', color: '#ec4899' }],
      text: 'Are we doing viewer games after this set or staying in ranked?',
      isBroadcaster: false,
      isMod: false,
      isVip: true,
      isSubscriber: true,
      userMessageCount: 68
    },
    {
      id: 'demo-msg-4',
      timestamp: now - 22_000,
      userId: 'u-204',
      userName: 'new_viewer',
      userDisplayName: 'New_Viewer',
      color: '#38bdf8',
      badges: [],
      text: 'First time catching the stream live! Really enjoying the chill vibes here.',
      isBroadcaster: false,
      isMod: false,
      isVip: false,
      isSubscriber: false,
      isFirstMessage: true,
      userMessageCount: 1
    },
    {
      id: 'demo-msg-5',
      timestamp: now - 8_000,
      userId: 'broadcaster-demo',
      userName: 'stagehand_demo',
      userDisplayName: 'Broadcaster',
      color: '#c83232',
      badges: [{ id: 'broadcaster', version: '1', label: 'LIVE', color: '#c83232' }],
      text: 'Welcome in @New_Viewer! Glad you could make it tonight!',
      isBroadcaster: true,
      isMod: true,
      isVip: false,
      isSubscriber: true,
      userMessageCount: 999
    }
  ]
}

const DEMO_USERS = [
  { id: 'u-301', login: 'ember_cast', display: 'Ember_Cast' },
  { id: 'u-302', login: 'drift_king', display: 'Drift_King' },
  { id: 'u-303', login: 'lofi_gamer', display: 'Lofi_Gamer' },
  { id: 'u-304', login: 'arcade_echo', display: 'Arcade_Echo' }
]

export function createSimulatedDemoEvent(forcedType?: StreamEventType): StreamEvent {
  const types: StreamEventType[] = ['sub', 'resub', 'gift_sub', 'redemption', 'cheer', 'follow', 'raid']
  const type = forcedType ?? types[Math.floor(Math.random() * types.length)]
  const user = DEMO_USERS[Math.floor(Math.random() * DEMO_USERS.length)]
  const id = `demo-evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`

  switch (type) {
    case 'sub':
      return {
        id,
        type,
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Subscribed at Tier 1!',
        meta: { tier: '1000', months: 1 }
      }
    case 'resub':
      return {
        id,
        type,
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Resubscribed for 12 months (Tier 1)',
        message: 'One full year hanging out with this community!',
        meta: { tier: '1000', months: 12, streakMonths: 12 }
      }
    case 'gift_sub':
      return {
        id,
        type,
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Gifted 5 Tier 1 Subs!',
        meta: { tier: '1000', giftCount: 5, giftRecipients: DEMO_GIFT_RECIPIENTS }
      }
    case 'redemption':
      return {
        id,
        type,
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Redeemed "Change Lights"',
        message: 'crimson',
        meta: { rewardTitle: 'Change Lights', rewardCost: 1500 }
      }
    case 'cheer':
      return {
        id,
        type,
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Cheered 500 Bits',
        message: 'Keep up the awesome streams!',
        meta: { bits: 500 }
      }
    case 'raid':
      return {
        id,
        type,
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Raided with 86 viewers!',
        meta: { viewers: 86 }
      }
    case 'follow':
    default:
      return {
        id,
        type: 'follow',
        timestamp: Date.now(),
        userId: user.id,
        userName: user.login,
        userDisplayName: user.display,
        headline: 'Followed the channel'
      }
  }
}
