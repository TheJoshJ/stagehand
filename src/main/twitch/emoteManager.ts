import type { EmoteCatalog, EmoteInfo } from '@shared/types'

interface SevenTvEmoteEntry {
  id: string
  name: string
  flags?: number
  data?: {
    id?: string
    name?: string
    flags?: number
    host?: {
      url?: string
      files?: Array<{ name?: string; format?: string }>
    }
  }
}

interface SevenTvEmoteSet {
  id?: string
  emotes?: SevenTvEmoteEntry[]
}

interface SevenTvUserResponse {
  emote_set?: SevenTvEmoteSet | null
}

function buildSevenTvUrl(entry: SevenTvEmoteEntry): string {
  const hostUrl = entry.data?.host?.url
  const files = entry.data?.host?.files ?? []
  if (hostUrl) {
    const normalizedHost = hostUrl.startsWith('//') ? `https:${hostUrl}` : hostUrl
    const preferred =
      files.find((f) => f.name === '2x.webp') ??
      files.find((f) => f.name === '2x.avif') ??
      files.find((f) => f.name === '1x.webp') ??
      files.find((f) => f.name === '2x.png') ??
      files[0]
    if (preferred?.name) {
      return `${normalizedHost}/${preferred.name}`
    }
  }
  const id = entry.data?.id || entry.id
  return `https://cdn.7tv.app/emote/${id}/2x.webp`
}

function parseEmoteSet(set: SevenTvEmoteSet | null | undefined): Record<string, EmoteInfo> {
  const out: Record<string, EmoteInfo> = {}
  if (!set?.emotes || !Array.isArray(set.emotes)) return out

  for (const entry of set.emotes) {
    const name = (entry.name || entry.data?.name || '').trim()
    const id = entry.data?.id || entry.id
    if (!name || !id) continue
    // 7TV v3 active emote flag 1 or emote data flag 256 (1 << 8) denotes zero-width overlay
    const zeroWidth = Boolean(((entry.flags ?? 0) & 1) || ((entry.data?.flags ?? 0) & 256))
    out[name] = {
      id,
      name,
      url: buildSevenTvUrl(entry),
      zeroWidth,
      provider: '7tv'
    }
  }
  return out
}

export class EmoteManager {
  private onChanged: (catalog: EmoteCatalog) => void
  private globalEmotes: Record<string, EmoteInfo> = {}
  private channelEmotes: Record<string, EmoteInfo> = {}
  private activeChannelId: string | null = null
  private globalLoaded = false
  private loadingChannelId: string | null = null

  constructor(onChanged: (catalog: EmoteCatalog) => void) {
    this.onChanged = onChanged
  }

  getCatalog(): EmoteCatalog {
    return {
      channelId: this.activeChannelId,
      emotes: {
        ...this.globalEmotes,
        ...this.channelEmotes
      }
    }
  }

  async ensureGlobalLoaded(): Promise<void> {
    if (this.globalLoaded) return
    this.globalLoaded = true
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      const res = await fetch('https://7tv.io/v3/emote-sets/global', {
        signal: controller.signal,
        headers: { 'User-Agent': 'Stagehand-Emotes' }
      })
      clearTimeout(timer)
      if (!res.ok) return
      const json = (await res.json()) as SevenTvEmoteSet
      this.globalEmotes = parseEmoteSet(json)
      this.onChanged(this.getCatalog())
    } catch {
      this.globalLoaded = false
    }
  }

  async loadForChannel(channelId: string | null): Promise<void> {
    await this.ensureGlobalLoaded()

    if (!channelId) {
      if (this.activeChannelId !== null) {
        this.activeChannelId = null
        this.channelEmotes = {}
        this.onChanged(this.getCatalog())
      }
      return
    }

    if (this.activeChannelId === channelId && Object.keys(this.channelEmotes).length > 0) {
      return
    }
    if (this.loadingChannelId === channelId) return

    this.activeChannelId = channelId
    this.loadingChannelId = channelId
    this.channelEmotes = {}

    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 8000)
      const res = await fetch(
        `https://7tv.io/v3/users/twitch/${encodeURIComponent(channelId)}`,
        {
          signal: controller.signal,
          headers: { 'User-Agent': 'Stagehand-Emotes' }
        }
      )
      clearTimeout(timer)
      if (this.activeChannelId !== channelId) return
      if (res.ok) {
        const json = (await res.json()) as SevenTvUserResponse
        this.channelEmotes = parseEmoteSet(json.emote_set)
      }
    } catch {
      // Ignore network failure; global emotes still work
    } finally {
      if (this.loadingChannelId === channelId) {
        this.loadingChannelId = null
      }
      if (this.activeChannelId === channelId) {
        this.onChanged(this.getCatalog())
      }
    }
  }
}
