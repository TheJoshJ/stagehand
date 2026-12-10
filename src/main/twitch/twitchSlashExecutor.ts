import type { ActionResult, AnnouncementColor, ChatSettings } from '@shared/types'
import type { parseChatSlashCommand } from './twitchHelpers'

export type ParsedSlashCommand = NonNullable<ReturnType<typeof parseChatSlashCommand>>

export interface TwitchSlashActions {
  isDemoMode: () => boolean
  findDemoChatUserId: (loginLower: string) => string | undefined
  shoutout: (targetLogin: string) => Promise<ActionResult>
  sendAnnouncement: (message: string, color?: AnnouncementColor) => Promise<ActionResult>
  createStreamMarker: (description?: string) => Promise<ActionResult>
  runCommercial: (length: 30 | 60 | 90 | 120 | 150 | 180) => Promise<ActionResult>
  updateChatSettings: (patch: Partial<ChatSettings>) => Promise<ActionResult<ChatSettings>>
  banUser: (input: {
    userId: string
    userName?: string
    durationSeconds?: number
    reason?: string
  }) => Promise<ActionResult>
  unbanUser: (userId: string) => Promise<ActionResult>
  clearChat: () => Promise<ActionResult>
  resolveLiveUserByLogin: (login: string) => Promise<ActionResult<{ id: string; name: string }>>
}

export async function executeSlashCommand(
  slash: ParsedSlashCommand,
  actions: TwitchSlashActions
): Promise<ActionResult> {
  switch (slash.type) {
    case 'shoutout':
      return actions.shoutout(slash.targetLogin)
    case 'announcement':
      return actions.sendAnnouncement(slash.message, slash.color)
    case 'marker':
      return actions.createStreamMarker(slash.description)
    case 'commercial':
      return actions.runCommercial(slash.length)
    case 'slow': {
      const res = await actions.updateChatSettings({
        slowMode: slash.enabled,
        ...(slash.waitTimeSeconds !== undefined ? { slowModeWaitTime: slash.waitTimeSeconds } : {})
      })
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    }
    case 'followers': {
      const res = await actions.updateChatSettings({
        followerMode: slash.enabled,
        ...(slash.durationMinutes !== undefined
          ? { followerModeDuration: slash.durationMinutes }
          : {})
      })
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    }
    case 'emoteonly': {
      const res = await actions.updateChatSettings({ emoteMode: slash.enabled })
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    }
    case 'subscribers': {
      const res = await actions.updateChatSettings({ subscriberMode: slash.enabled })
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    }
    case 'uniquechat': {
      const res = await actions.updateChatSettings({ uniqueChatMode: slash.enabled })
      return res.ok ? { ok: true } : { ok: false, error: res.error }
    }
    case 'clear':
      return actions.clearChat()
    case 'timeout':
    case 'ban':
    case 'unban': {
      if (!slash.targetLogin) {
        return { ok: false, error: `Enter a username for /${slash.type}.` }
      }
      if (actions.isDemoMode()) {
        if (slash.type === 'unban') return { ok: true }
        const matchedUserId = actions.findDemoChatUserId(slash.targetLogin)
        return actions.banUser({
          userId: matchedUserId ?? `demo-${slash.targetLogin}`,
          userName: slash.targetLogin,
          durationSeconds: slash.type === 'timeout' ? slash.durationSeconds : undefined,
          reason: slash.reason
        })
      }
      const resolved = await actions.resolveLiveUserByLogin(slash.targetLogin)
      if (!resolved.ok || !resolved.data) {
        return { ok: false, error: resolved.error }
      }
      if (slash.type === 'unban') {
        return actions.unbanUser(resolved.data.id)
      }
      return actions.banUser({
        userId: resolved.data.id,
        userName: resolved.data.name,
        durationSeconds: slash.type === 'timeout' ? slash.durationSeconds : undefined,
        reason: slash.reason
      })
    }
  }
}
