import dns from 'dns'
import net from 'net'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

function stripBracketsAndZone(raw: string): string {
  let value = raw.trim().toLowerCase()
  if (value.startsWith('[') && value.endsWith(']')) {
    value = value.slice(1, -1)
  }
  const zoneIdx = value.indexOf('%')
  if (zoneIdx !== -1) {
    value = value.slice(0, zoneIdx)
  }
  return value
}

function parseIpv4Octets(addr: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr)
  if (!m) return null
  if (
    (m[1].length > 1 && m[1].startsWith('0')) ||
    (m[2].length > 1 && m[2].startsWith('0')) ||
    (m[3].length > 1 && m[3].startsWith('0')) ||
    (m[4].length > 1 && m[4].startsWith('0'))
  ) {
    return null
  }
  const a = Number(m[1])
  const b = Number(m[2])
  const c = Number(m[3])
  const d = Number(m[4])
  if (a > 255 || b > 255 || c > 255 || d > 255) return null
  return [a, b, c, d]
}

function isPrivateIpv4Octets(a: number, b: number, c: number, _d: number): boolean {
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true // 169.254.0.0/16 (link-local)
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224 && a <= 239) return true // 224.0.0.0/4 (multicast)
  if (a >= 240) return true // 240.0.0.0/4 (reserved / broadcast)
  return false
}

function isNonCanonicalNumericHost(host: string): boolean {
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true
  }
  const parts = host.split('.')
  if (
    parts.length >= 2 &&
    parts.length <= 4 &&
    parts.every((part) => /^(?:\d+|0x[0-9a-f]+)$/i.test(part))
  ) {
    return !parseIpv4Octets(host)
  }
  return false
}

function parseIpv6Groups(raw: string): number[] | null {
  let addr = raw
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':')
    if (lastColon === -1) return null
    const v4Part = addr.slice(lastColon + 1)
    const octets = parseIpv4Octets(v4Part)
    if (!octets) return null
    const hi = (octets[0] << 8) | octets[1]
    const lo = (octets[2] << 8) | octets[3]
    addr = `${addr.slice(0, lastColon + 1)}${hi.toString(16)}:${lo.toString(16)}`
  }

  const doubleColonParts = addr.split('::')
  if (doubleColonParts.length > 2) return null

  let groups: string[]
  if (doubleColonParts.length === 2) {
    const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : []
    const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : []
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return null
    groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  } else {
    groups = addr.split(':')
    if (groups.length !== 8) return null
  }

  const parsed: number[] = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    parsed.push(parseInt(g, 16))
  }
  return parsed
}

export function isPrivateIpAddress(ip: string): boolean {
  const cleaned = stripBracketsAndZone(ip)
  if (!cleaned) return false

  const v4 = parseIpv4Octets(cleaned)
  if (v4) {
    return isPrivateIpv4Octets(v4[0], v4[1], v4[2], v4[3])
  }

  const g = parseIpv6Groups(cleaned)
  if (!g) return false

  // Unspecified (::)
  if (g.every((part) => part === 0)) return true

  // Loopback (::1)
  if (
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0 &&
    g[6] === 0 &&
    g[7] === 1
  ) {
    return true
  }

  // Unique local fc00::/7 (fc00..fdff)
  if ((g[0] & 0xfe00) === 0xfc00) return true

  // Link-local fe80::/10 (fe80..febf)
  if ((g[0] & 0xffc0) === 0xfe80) return true

  // Deprecated site-local fec0::/10 (fec0..feff)
  if ((g[0] & 0xffc0) === 0xfec0) return true

  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true

  // Discard-only prefix 100::/64 (RFC 6666)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true

  // Documentation prefix 2001:db8::/32 (RFC 3849)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true

  // 6to4 prefix 2002::/16 (RFC 3056)
  if (g[0] === 0x2002) return true

  // Local-use NAT64 prefix 64:ff9b:1::/48 (RFC 8215)
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true

  // IPv4-translated prefix ::ffff:0:0:0/96 (RFC 2765)
  if (
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0xffff &&
    g[5] === 0
  ) {
    return true
  }

  // IPv4-mapped IPv6 ::ffff:0:0/96 (both dotted and hex-normalized forms)
  if (
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0xffff
  ) {
    const a = (g[6] >>> 8) & 0xff
    const b = g[6] & 0xff
    const c = (g[7] >>> 8) & 0xff
    const d = g[7] & 0xff
    return isPrivateIpv4Octets(a, b, c, d)
  }

  // Deprecated IPv4-compatible IPv6 ::a.b.c.d
  if (
    g[0] === 0 &&
    g[1] === 0 &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0
  ) {
    const a = (g[6] >>> 8) & 0xff
    const b = g[6] & 0xff
    const c = (g[7] >>> 8) & 0xff
    const d = g[7] & 0xff
    return isPrivateIpv4Octets(a, b, c, d)
  }

  // NAT64 well-known prefix 64:ff9b::/96
  if (
    g[0] === 0x0064 &&
    g[1] === 0xff9b &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0
  ) {
    const a = (g[6] >>> 8) & 0xff
    const b = g[6] & 0xff
    const c = (g[7] >>> 8) & 0xff
    const d = g[7] & 0xff
    return isPrivateIpv4Octets(a, b, c, d)
  }

  return false
}

export function isPrivateOrLocalHost(hostname: string): boolean {
  const stripped = stripBracketsAndZone(hostname).replace(/\.+$/, '')
  if (
    !stripped ||
    stripped === 'localhost' ||
    stripped.endsWith('.localhost') ||
    stripped.endsWith('.local') ||
    stripped.endsWith('.internal') ||
    isNonCanonicalNumericHost(stripped)
  ) {
    return true
  }
  return isPrivateIpAddress(stripped)
}

export function validatePublicHttpUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    if (isPrivateOrLocalHost(parsed.hostname)) return null
    return parsed
  } catch {
    return null
  }
}

export async function assertPublicDnsResolution(hostname: string): Promise<void> {
  const stripped = stripBracketsAndZone(hostname)
  if (!stripped) {
    throw new Error('Blocked empty hostname')
  }

  if (net.isIP(stripped) !== 0) {
    if (isPrivateIpAddress(stripped)) {
      throw new Error(`Blocked private IP address: ${stripped}`)
    }
    return
  }

  if (isPrivateOrLocalHost(stripped)) {
    throw new Error(`Blocked private or local hostname: ${stripped}`)
  }

  const records = await dns.promises.lookup(stripped, { all: true })
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution returned no addresses for ${stripped}`)
  }

  for (const record of records) {
    if (isPrivateIpAddress(record.address)) {
      throw new Error(`Blocked hostname resolving to private address: ${stripped}`)
    }
  }
}

export interface SafeRedirectFetchOptions {
  method?: string
  headers?: Record<string, string>
  body?: RequestInit['body']
  signal?: AbortSignal
  maxRedirects?: number
  validateUrl: (url: URL, hopIndex: number) => Promise<void> | void
  onCrossOriginRedirect?: (headers: Record<string, string>) => Record<string, string>
}

export interface SafeRedirectFetchResult {
  response: Response
  finalUrl: string
  redirected: boolean
}

function stripBodyHeaders(headers: Record<string, string>): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase()
    if (lower === 'content-type' || lower === 'content-length') continue
    next[k] = v
  }
  return next
}

export async function fetchWithSafeRedirects(
  rawUrl: string,
  options: SafeRedirectFetchOptions
): Promise<SafeRedirectFetchResult> {
  let currentUrl: URL
  try {
    currentUrl = new URL(rawUrl)
  } catch {
    throw new Error('Invalid URL')
  }

  const maxRedirects = options.maxRedirects ?? 5
  let method = (options.method ?? 'GET').toUpperCase()
  let headers: Record<string, string> = options.headers ? { ...options.headers } : {}
  let body: RequestInit['body'] = options.body
  let redirected = false

  for (let hop = 0; ; hop++) {
    await options.validateUrl(currentUrl, hop)

    const response = await fetch(currentUrl.toString(), {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      signal: options.signal,
      redirect: 'manual'
    })

    const location = response.headers.get('location')
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return {
        response,
        finalUrl: currentUrl.toString(),
        redirected
      }
    }

    try {
      await response.body?.cancel()
    } catch {
      // ignore
    }

    if (hop >= maxRedirects) {
      throw new Error(`Too many redirects (max ${maxRedirects})`)
    }

    let nextUrl: URL
    try {
      nextUrl = new URL(location, currentUrl)
    } catch {
      throw new Error('Invalid redirect Location URL')
    }

    if (nextUrl.origin !== currentUrl.origin && options.onCrossOriginRedirect) {
      headers = options.onCrossOriginRedirect({ ...headers })
    }

    if (
      (response.status === 303 && method !== 'GET' && method !== 'HEAD') ||
      ((response.status === 301 || response.status === 302) && method === 'POST')
    ) {
      method = 'GET'
      body = undefined
      headers = stripBodyHeaders(headers)
    }

    currentUrl = nextUrl
    redirected = true
  }
}
