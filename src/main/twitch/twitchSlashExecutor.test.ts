import { describe, expect, it, vi } from 'vitest'
import { parseChatSlashCommand } from './twitchHelpers'
import { executeSlashCommand, type TwitchSlashActions } from './twitchSlashExecutor'

function makeActions(overrides: Partial<TwitchSlashActions> = {}): TwitchSlashActions {
  return {
    isDemoMode: () => false,
    findDemoChatUserId: () => undefined,
    shoutout: vi.fn().mockResolvedValue({ ok: true }),
    sendAnnouncement: vi.fn().mockResolvedValue({ ok: true }),
    createStreamMarker: vi.fn().mockResolvedValue({ ok: true }),
    runCommercial: vi.fn().mockResolvedValue({ ok: true }),
    updateChatSettings: vi.fn().mockResolvedValue({ ok: true }),
    banUser: vi.fn().mockResolvedValue({ ok: true }),
    unbanUser: vi.fn().mockResolvedValue({ ok: true }),
    clearChat: vi.fn().mockResolvedValue({ ok: true }),
    resolveLiveUserByLogin: vi
      .fn()
      .mockResolvedValue({ ok: true, data: { id: '999', name: 'troublemaker' } }),
    ...overrides
  }
}

describe('executeSlashCommand', () => {
  it('routes shoutout, announcement, marker, commercial, and chat settings commands', async () => {
    const actions = makeActions()

    await executeSlashCommand(parseChatSlashCommand('/shoutout friend')!, actions)
    expect(actions.shoutout).toHaveBeenCalledWith('friend')

    await executeSlashCommand(parseChatSlashCommand('/announceblue Hello chat!')!, actions)
    expect(actions.sendAnnouncement).toHaveBeenCalledWith('Hello chat!', 'blue')

    await executeSlashCommand(parseChatSlashCommand('/marker boss fight')!, actions)
    expect(actions.createStreamMarker).toHaveBeenCalledWith('boss fight')

    await executeSlashCommand(parseChatSlashCommand('/commercial 60')!, actions)
    expect(actions.runCommercial).toHaveBeenCalledWith(60)

    await executeSlashCommand(parseChatSlashCommand('/slow 15')!, actions)
    expect(actions.updateChatSettings).toHaveBeenCalledWith({
      slowMode: true,
      slowModeWaitTime: 15
    })

    await executeSlashCommand(parseChatSlashCommand('/clear')!, actions)
    expect(actions.clearChat).toHaveBeenCalled()
  })

  it('resolves live user before timeout/ban/unban and handles demo moderation', async () => {
    const liveActions = makeActions()
    await executeSlashCommand(parseChatSlashCommand('/timeout troublemaker 120 spam')!, liveActions)
    expect(liveActions.resolveLiveUserByLogin).toHaveBeenCalledWith('troublemaker')
    expect(liveActions.banUser).toHaveBeenCalledWith({
      userId: '999',
      userName: 'troublemaker',
      durationSeconds: 120,
      reason: 'spam'
    })

    await executeSlashCommand(parseChatSlashCommand('/unban troublemaker')!, liveActions)
    expect(liveActions.unbanUser).toHaveBeenCalledWith('999')

    const demoActions = makeActions({
      isDemoMode: () => true,
      findDemoChatUserId: () => 'demo-user-7'
    })
    await executeSlashCommand(parseChatSlashCommand('/ban someone rude')!, demoActions)
    expect(demoActions.banUser).toHaveBeenCalledWith({
      userId: 'demo-user-7',
      userName: 'someone',
      durationSeconds: undefined,
      reason: 'rude'
    })
  })
})
