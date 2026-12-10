import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { createReadStream, readFileSync, statSync } from 'fs'
import { extname, resolve } from 'path'
import { isValidMediaAssetId } from './mediaManager'
import { parseByteRange, resolveSafeFilePath } from './staticAssets'

const DEFAULT_PORT = 47291
const MAX_PORT_ATTEMPTS = 9
export const MAX_OVERLAY_STATE_BYTES = 1 * 1024 * 1024
export const MAX_SSE_PER_PLUGIN = 16
export const MAX_SSE_TOTAL = 64

const OVERLAY_HTML_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'"

const MEDIA_SANDBOX_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'"

function isAllowedOverlayHost(hostHeader: string | undefined, boundPort: number | null): boolean {
  if (typeof hostHeader !== 'string') return false
  const normalized = hostHeader.trim().toLowerCase()
  if (!normalized) return false
  const allowed = new Set(['127.0.0.1', 'localhost', '[::1]'])
  if (boundPort !== null) {
    allowed.add(`127.0.0.1:${boundPort}`)
    allowed.add(`localhost:${boundPort}`)
    allowed.add(`[::1]:${boundPort}`)
  }
  return allowed.has(normalized)
}

function isSandboxMediaType(ext: string, mime: string): boolean {
  return (
    ext === '.svg' ||
    mime.startsWith('image/') ||
    mime.startsWith('audio/') ||
    mime.startsWith('video/')
  )
}

export interface OverlayPluginResolver {
  getOverlayPluginDir: (pluginId: string) => string | null
  getOverlayPluginMediaDir?: (pluginId: string) => string | null
}

/**
 * Lightweight, strictly localhost-only (`127.0.0.1`) HTTP + Server-Sent Events server
 * for sandboxed plugins granted the `overlay` permission.
 *
 * URL structure (stable port 47291 so OBS Browser Sources persist across restarts):
 *   GET /p/<pluginId>/state.json        -> latest JSON state published via stagehandPlugin.overlay.setState()
 *   GET /p/<pluginId>/events            -> SSE stream pushing real-time `state` events (<5ms latency)
 *   GET /p/<pluginId>/assets/<file>     -> static asset from <pluginDir>/assets/<file>
 *   GET /p/<pluginId>/<page>[.html]     -> overlay HTML from <pluginDir>/overlay/<page>.html
 *   GET /p/<pluginId>/                  -> <pluginDir>/overlay/index.html
 */
export class PluginOverlayServer {
  private server: Server | null = null
  private port: number | null = null
  private startPromise: Promise<number> | null = null
  private states = new Map<string, string>()
  private sseClients = new Map<string, Set<ServerResponse>>()
  private heartbeatTimer: NodeJS.Timeout | null = null

  constructor(private readonly resolver: OverlayPluginResolver) {}

  async ensureStarted(): Promise<number> {
    if (this.port !== null && this.server) return this.port
    if (this.startPromise) return this.startPromise

    this.startPromise = this.bindWithFallback().finally(() => {
      this.startPromise = null
    })
    return this.startPromise
  }

  private async bindWithFallback(): Promise<number> {
    for (let offset = 0; offset < MAX_PORT_ATTEMPTS; offset++) {
      const candidate = DEFAULT_PORT + offset
      try {
        const srv = createServer((req, res) => this.handleRequest(req, res))
        await new Promise<void>((resolveBind, rejectBind) => {
          srv.once('error', rejectBind)
          srv.listen(candidate, '127.0.0.1', () => {
            srv.off('error', rejectBind)
            resolveBind()
          })
        })
        this.server = srv
        this.port = candidate
        this.startHeartbeat()
        return candidate
      } catch {
        // Port busy, try next
      }
    }
    throw new Error('Could not bind local OBS overlay server on 127.0.0.1.')
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = setInterval(() => {
      for (const clients of this.sseClients.values()) {
        for (const res of Array.from(clients)) {
          try {
            res.write(': keepalive\n\n')
          } catch {
            clients.delete(res)
          }
        }
      }
    }, 25_000)
  }

  async getBaseUrl(pluginId: string): Promise<string> {
    const port = await this.ensureStarted()
    return `http://127.0.0.1:${port}/p/${encodeURIComponent(pluginId.toLowerCase())}`
  }

  async setState(pluginId: string, state: unknown): Promise<{ ok: true; url: string }> {
    const serialized = JSON.stringify(state ?? null)
    if (Buffer.byteLength(serialized, 'utf-8') > MAX_OVERLAY_STATE_BYTES) {
      throw new Error('Overlay state payload exceeds 1 MB safety limit.')
    }

    const id = pluginId.toLowerCase()
    const baseUrl = await this.getBaseUrl(id)
    this.states.set(id, serialized)

    const clients = this.sseClients.get(id)
    if (clients && clients.size > 0) {
      const chunk = `event: state\ndata: ${serialized}\n\n`
      for (const res of Array.from(clients)) {
        try {
          res.write(chunk)
        } catch {
          clients.delete(res)
        }
      }
    }

    return { ok: true, url: baseUrl }
  }

  clearPlugin(pluginId: string): void {
    const id = pluginId.toLowerCase()
    this.states.delete(id)
    const clients = this.sseClients.get(id)
    if (clients) {
      for (const res of clients) {
        try {
          res.end()
        } catch {
          // ignore
        }
      }
      this.sseClients.delete(id)
    }
  }

  dispose(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    for (const id of Array.from(this.sseClients.keys())) {
      this.clearPlugin(id)
    }
    this.states.clear()
    if (this.server) {
      try {
        this.server.close()
        this.server.closeAllConnections?.()
      } catch {
        // ignore
      }
      this.server = null
    }
    this.port = null
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')

    if (!isAllowedOverlayHost(req.headers.host, this.port)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden Host')
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Method Not Allowed')
      return
    }

    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }

    const match = /^\/p\/([a-z0-9][a-z0-9_-]{1,47})(\/.*)?$/i.exec(url.pathname)
    if (!match) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return
    }

    const pluginId = match[1].toLowerCase()
    let subPath: string
    try {
      subPath = decodeURIComponent((match[2] ?? '/').replace(/^\/+/, ''))
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Bad Request')
      return
    }

    const pluginDir = this.resolver.getOverlayPluginDir(pluginId)
    if (!pluginDir) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Overlay plugin not active')
      return
    }

    // 1. Live JSON state endpoint
    if (subPath === 'state.json') {
      const json = this.states.get(pluginId) ?? 'null'
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      })
      res.end(json)
      return
    }

    // 2. Real-time Server-Sent Events stream
    if (subPath === 'events') {
      const existingClients = this.sseClients.get(pluginId)
      let totalClients = 0
      for (const set of this.sseClients.values()) {
        totalClients += set.size
      }
      if ((existingClients?.size ?? 0) >= MAX_SSE_PER_PLUGIN || totalClients >= MAX_SSE_TOTAL) {
        res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Too Many SSE Connections')
        return
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      let clients = existingClients
      if (!clients) {
        clients = new Set()
        this.sseClients.set(pluginId, clients)
      }
      clients.add(res)

      const current = this.states.get(pluginId)
      if (current !== undefined) {
        res.write(`event: state\ndata: ${current}\n\n`)
      } else {
        res.write(': connected\n\n')
      }

      const cleanupClient = () => {
        const set = this.sseClients.get(pluginId)
        if (!set) return
        set.delete(res)
        if (set.size === 0) {
          this.sseClients.delete(pluginId)
        }
      }
      req.on('close', cleanupClient)
      res.on('close', cleanupClient)
      return
    }

    // 3. Static plugin assets (/p/<id>/assets/...)
    if (subPath.startsWith('assets/')) {
      const assetsRoot = resolve(pluginDir, 'assets')
      const relAsset = subPath.slice('assets/'.length)
      this.serveSafeFile(assetsRoot, relAsset, res, 'public, max-age=3600')
      return
    }

    // 4. Per-plugin sandboxed media assets (/p/<id>/media/<assetId>) with HTTP Range support
    if (subPath === 'media' || subPath.startsWith('media/')) {
      const relMedia = subPath.startsWith('media/') ? subPath.slice('media/'.length) : ''
      if (!isValidMediaAssetId(relMedia)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }
      const mediaDir = this.resolver.getOverlayPluginMediaDir?.(pluginId) ?? null
      if (!mediaDir) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }
      this.serveMediaFile(mediaDir, relMedia, req, res)
      return
    }

    // 5. Overlay pages (/p/<id>/ -> overlay/index.html, /p/<id>/log -> overlay/log.html)
    const overlayRoot = resolve(pluginDir, 'overlay')
    let targetRel = subPath || 'index.html'
    if (!extname(targetRel)) {
      const withHtml = `${targetRel.replace(/\/+$/, '')}.html`
      const probe = resolveSafeFilePath(overlayRoot, withHtml)
      if (probe.ok) {
        targetRel = withHtml
      }
    }
    this.serveSafeFile(overlayRoot, targetRel, res, 'no-store, no-cache, must-revalidate')
  }

  private serveSafeFile(
    rootDir: string,
    relPath: string,
    res: ServerResponse,
    cacheControl: string
  ): void {
    const resolved = resolveSafeFilePath(rootDir, relPath)
    if (!resolved.ok) {
      res.writeHead(resolved.status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(resolved.status === 403 ? 'Forbidden' : 'Not Found')
      return
    }
    try {
      const body = readFileSync(resolved.filePath)
      const ext = extname(resolved.filePath).toLowerCase()
      const headers: Record<string, string> = {
        'Content-Type': resolved.mime,
        'Cache-Control': cacheControl
      }
      if (ext === '.html' || ext === '.htm') {
        headers['Content-Security-Policy'] = OVERLAY_HTML_CSP
      } else if (isSandboxMediaType(ext, resolved.mime)) {
        headers['Content-Security-Policy'] = MEDIA_SANDBOX_CSP
      }
      res.writeHead(200, headers)
      res.end(body)
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Read error')
    }
  }

  private serveMediaFile(
    rootDir: string,
    relPath: string,
    req: IncomingMessage,
    res: ServerResponse
  ): void {
    const resolved = resolveSafeFilePath(rootDir, relPath)
    if (!resolved.ok) {
      res.writeHead(resolved.status, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(resolved.status === 403 ? 'Forbidden' : 'Not Found')
      return
    }

    let totalSize: number
    try {
      totalSize = statSync(resolved.filePath).size
    } catch {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Read error')
      return
    }

    const isHead = req.method === 'HEAD'
    const rawRange = req.headers.range
    const rangeHeader = Array.isArray(rawRange) ? rawRange[0] : rawRange

    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, totalSize)
      if (!parsed.ok) {
        res.writeHead(416, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Content-Range': `bytes */${totalSize}`,
          'Accept-Ranges': 'bytes'
        })
        res.end(isHead ? undefined : 'Range Not Satisfiable')
        return
      }

      const chunkLength = parsed.end - parsed.start + 1
      res.writeHead(206, {
        'Content-Type': resolved.mime,
        'Content-Length': String(chunkLength),
        'Content-Range': `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': MEDIA_SANDBOX_CSP
      })
      if (isHead) {
        res.end()
        return
      }
      const stream = createReadStream(resolved.filePath, {
        start: parsed.start,
        end: parsed.end
      })
      stream.on('error', () => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
        }
        res.end()
      })
      res.on('close', () => {
        stream.destroy()
      })
      stream.pipe(res)
      return
    }

    res.writeHead(200, {
      'Content-Type': resolved.mime,
      'Content-Length': String(totalSize),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
      'Content-Security-Policy': MEDIA_SANDBOX_CSP
    })
    if (isHead || totalSize === 0) {
      res.end()
      return
    }
    const stream = createReadStream(resolved.filePath)
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      }
      res.end()
    })
    res.on('close', () => {
      stream.destroy()
    })
    stream.pipe(res)
  }
}
