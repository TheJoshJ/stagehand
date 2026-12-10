import type { EmoteCatalog, EmoteInfo, ThirdPartyEmoteProvider } from '@shared/types'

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

interface BttvEmoteEntry {
  id?: string
  code?: string
  animated?: boolean
  imageType?: string
}

interface BttvUserResponse {
  channelEmotes?: BttvEmoteEntry[]
  sharedEmotes?: BttvEmoteEntry[]
}

interface FfzEmoteEntry {
  id?: number | string
  name?: string
  urls?: Record<string, string>
}

interface FfzSet {
  emoticons?: FfzEmoteEntry[]
}

interface FfzGlobalResponse {
  default_sets?: number[]
  sets?: Record<string, FfzSet>
}

interface FfzRoomResponse {
  sets?: Record<string, FfzSet>
}

type ProviderBucket = Record<ThirdPartyEmoteProvider, Record<string, EmoteInfo>>

function emptyBucket(): ProviderBucket {
  return { '7tv': {}, bttv: {}, ffz: {} }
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

export function parseSevenTvEmoteSet(
  set: SevenTvEmoteSet | null | undefined
): Record<string, EmoteInfo> {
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

export function parseBttvEmotes(list: BttvEmoteEntry[] | null | undefined): Record<string, EmoteInfo> {
  const out: Record<string, EmoteInfo> = {}
  if (!Array.isArray(list)) return out

  for (const entry of list) {
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const name = typeof entry.code === 'string' ? entry.code.trim() : ''
    if (!id || !name) continue
    out[name] = {
      id,
      name,
      url: `https://cdn.betterttv.net/emote/${encodeURIComponent(id)}/2x`,
      provider: 'bttv'
    }
  }
  return out
}

export function parseFfzSets(
  sets: Record<string, FfzSet> | null | undefined,
  allowedSetIds?: number[]
): Record<string, EmoteInfo> {
  const out: Record<string, EmoteInfo> = {}
  if (!sets || typeof sets !== 'object') return out

  const keys =
    allowedSetIds && allowedSetIds.length > 0
      ? allowedSetIds.map((n) => String(n))
      : Object.keys(sets)

  for (const key of keys) {
    const emoticons = sets[key]?.emoticons
    if (!Array.isArray(emoticons)) continue
    for (const entry of emoticons) {
      const id = entry.id !== undefined && entry.id !== null ? String(entry.id) : ''
      const name = typeof entry.name === 'string' ? entry.name.trim() : ''
      const urls = entry.urls ?? {}
      const rawUrl = urls['2'] || urls['4'] || urls['1'] || Object.values(urls)[0]
      if (!id || !name || !rawUrl) continue
      const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl
      if (!url.startsWith('https://')) continue
      out[name] = {
        id,
        name,
        url,
        provider: 'ffz'
      }
    }
  }
  return out
}

async function fetchJsonWithTimeout<T>(url: string, fetchImpl: typeof fetch): Promise<T | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Stagehand-Emotes' }
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export class EmoteManager {
  private onChanged: (catalog: EmoteCatalog) => void
  private fetchImpl: typeof fetch
  private globalByProvider: ProviderBucket = emptyBucket()
  private channelByProvider: ProviderBucket = emptyBucket()
  private activeChannelId: string | null = null
  private globalLoaded = false
  private globalInFlight: Promise<void> | null = null
  private loadingChannelId: string | null = null

  constructor(onChanged: (catalog: EmoteCatalog) => void, fetchImpl: typeof fetch = fetch) {
    this.onChanged = onChanged
    this.fetchImpl = fetchImpl
  }

  getCatalog(): EmoteCatalog {
    const sevenTv: Record<string, EmoteInfo> = {
      ...this.globalByProvider['7tv'],
      ...this.channelByProvider['7tv']
    }
    const bttv: Record<string, EmoteInfo> = {
      ...this.globalByProvider.bttv,
      ...this.channelByProvider.bttv
    }
    const ffz: Record<string, EmoteInfo> = {
      ...this.globalByProvider.ffz,
      ...this.channelByProvider.ffz
    }

    // Channel emotes win over global emotes across providers; 7TV has highest precedence
    // when the same code exists in multiple sets (preserving zero-width overlay flags).
    const emotes: Record<string, EmoteInfo> = {
      ...this.globalByProvider.ffz,
      ...this.globalByProvider.bttv,
      ...this.globalByProvider['7tv'],
      ...this.channelByProvider.ffz,
      ...this.channelByProvider.bttv,
      ...this.channelByProvider['7tv']
    }

    return {
      channelId: this.activeChannelId,
      emotes,
      byProvider: {
        '7tv': sevenTv,
        bttv,
        ffz
      }
    }
  }

  async ensureGlobalLoaded(): Promise<void> {
    if (this.globalLoaded) return
    if (this.globalInFlight) return this.globalInFlight

    const run = (async () => {
      const [sevenTvRes, bttvRes, ffzRes] = await Promise.all([
        fetchJsonWithTimeout<SevenTvEmoteSet>('https://7tv.io/v3/emote-sets/global', this.fetchImpl),
        fetchJsonWithTimeout<BttvEmoteEntry[]>(
          'https://api.betterttv.net/3/cached/emotes/global',
          this.fetchImpl
        ),
        fetchJsonWithTimeout<FfzGlobalResponse>(
          'https://api.frankerfacez.com/v1/set/global',
          this.fetchImpl
        )
      ])

      const anyLoaded = Boolean(sevenTvRes || bttvRes || ffzRes)
      if (sevenTvRes) {
        this.globalByProvider['7tv'] = parseSevenTvEmoteSet(sevenTvRes)
      }
      if (bttvRes) {
        this.globalByProvider.bttv = parseBttvEmotes(bttvRes)
      }
      if (ffzRes) {
        this.globalByProvider.ffz = parseFfzSets(ffzRes.sets, ffzRes.default_sets)
      }
      this.globalLoaded = anyLoaded
      if (anyLoaded) {
        this.onChanged(this.getCatalog())
      }
    })().finally(() => {
      if (this.globalInFlight === run) {
        this.globalInFlight = null
      }
    })

    this.globalInFlight = run
    return run
  }

  async loadForChannel(channelId: string | null): Promise<void> {
    await this.ensureGlobalLoaded()

    if (!channelId) {
      if (this.activeChannelId !== null) {
        this.activeChannelId = null
        this.channelByProvider = emptyBucket()
        this.onChanged(this.getCatalog())
      }
      return
    }

    const hasChannelEmotes =
      Object.keys(this.channelByProvider['7tv']).length > 0 ||
      Object.keys(this.channelByProvider.bttv).length > 0 ||
      Object.keys(this.channelByProvider.ffz).length > 0

    if (this.activeChannelId === channelId && hasChannelEmotes) {
      return
    }
    if (this.loadingChannelId === channelId) return

    this.activeChannelId = channelId
    this.loadingChannelId = channelId
    this.channelByProvider = emptyBucket()

    const encodedId = encodeURIComponent(channelId)
    try {
      const [sevenTvRes, bttvRes, ffzRes] = await Promise.all([
        fetchJsonWithTimeout<SevenTvUserResponse>(
          `https://7tv.io/v3/users/twitch/${encodedId}`,
          this.fetchImpl
        ),
        fetchJsonWithTimeout<BttvUserResponse>(
          `https://api.betterttv.net/3/cached/users/twitch/${encodedId}`,
          this.fetchImpl
        ),
        fetchJsonWithTimeout<FfzRoomResponse>(
          `https://api.frankerfacez.com/v1/room/id/${encodedId}`,
          this.fetchImpl
        )
      ])

      if (this.activeChannelId !== channelId) return

      if (sevenTvRes?.emote_set) {
        this.channelByProvider['7tv'] = parseSevenTvEmoteSet(sevenTvRes.emote_set)
      }
      if (bttvRes) {
        this.channelByProvider.bttv = {
          ...parseBttvEmotes(bttvRes.sharedEmotes),
          ...parseBttvEmotes(bttvRes.channelEmotes)
        }
      }
      if (ffzRes?.sets) {
        this.channelByProvider.ffz = parseFfzSets(ffzRes.sets)
      }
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
