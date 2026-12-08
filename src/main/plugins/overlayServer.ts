import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { existsSync, readFileSync, statSync } from 'fs'
import { extname, isAbsolute, relative, resolve } from 'path'

const DEFAULT_PORT = 47291
const MAX_PORT_ATTEMPTS = 9

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ico': 'image/x-icon'
}

export interface OverlayPluginResolver {
  getOverlayPluginDir: (pluginId: string) => string | null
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
    const id = pluginId.toLowerCase()
    const baseUrl = await this.getBaseUrl(id)
    const serialized = JSON.stringify(state ?? null)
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
      } catch {
        // ignore
      }
      this.server = null
    }
    this.port = null
  }

  private handleRequest(req: IncomingMessage, res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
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
      res.writeHead(400)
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
    const subPath = decodeURIComponent((match[2] ?? '/').replace(/^\/+/, ''))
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
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      let clients = this.sseClients.get(pluginId)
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

      req.on('close', () => {
        this.sseClients.get(pluginId)?.delete(res)
      })
      return
    }

    // 3. Static plugin assets (/p/<id>/assets/...)
    if (subPath.startsWith('assets/')) {
      const assetsRoot = resolve(pluginDir, 'assets')
      const relAsset = subPath.slice('assets/'.length)
      this.serveSafeFile(assetsRoot, relAsset, res, 'public, max-age=3600')
      return
    }

    // 4. Overlay pages (/p/<id>/ -> overlay/index.html, /p/<id>/log -> overlay/log.html)
    const overlayRoot = resolve(pluginDir, 'overlay')
    let targetRel = subPath || 'index.html'
    if (!extname(targetRel)) {
      const withHtml = `${targetRel.replace(/\/+$/, '')}.html`
      const candidate = resolve(overlayRoot, withHtml)
      const relCheck = relative(overlayRoot, candidate)
      if (!relCheck.startsWith('..') && !isAbsolute(relCheck) && existsSync(candidate)) {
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
    const resolvedRoot = resolve(rootDir)
    const targetFile = resolve(resolvedRoot, relPath)
    const rel = relative(resolvedRoot, targetFile)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden')
      return
    }
    if (!existsSync(targetFile) || !statSync(targetFile).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return
    }
    const ext = extname(targetFile).toLowerCase()
    const mime = MIME_TYPES[ext] ?? 'application/octet-stream'
    try {
      const body = readFileSync(targetFile)
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': cacheControl
      })
      res.end(body)
    } catch {
      res.writeHead(500)
      res.end('Read error')
    }
  }
}
