import { app, protocol, type Session } from 'electron'
import { createReadStream, readFileSync, statSync } from 'fs'
import { extname, join } from 'path'
import { Readable } from 'stream'
import { isValidMediaAssetId } from './mediaManager'
import { isSafeRelativePath } from './permissions'
import { parseByteRange, resolveSafeFilePath } from './staticAssets'

export const PLUGIN_SCHEME = 'stagehand-plugin'

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/

const PLUGIN_HTML_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none';"

const WORKER_HTML_CSP = "default-src 'none'; script-src 'self'; connect-src 'none';"

const MEDIA_SANDBOX_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'"

function isSandboxMediaType(ext: string, mime: string): boolean {
  return (
    ext === '.svg' ||
    mime.startsWith('image/') ||
    mime.startsWith('audio/') ||
    mime.startsWith('video/')
  )
}

function textResponse(body: string, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      ...(extraHeaders ?? {})
    }
  })
}

/**
 * Must be called BEFORE `app.whenReady()`.
 */
export function registerPluginSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PLUGIN_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: false,
        corsEnabled: false,
        bypassCSP: false
      }
    }
  ])
}

export interface PluginProtocolResolver {
  getPluginDir: (pluginId: string) => string | null
  getPluginEntry: (pluginId: string) => string | null
  getPluginMediaDir?: (pluginId: string) => string | null
}

export type PluginProtocolRequest = Pick<GlobalRequest, 'url'> & {
  method?: string
  headers?: Pick<Headers, 'get'>
}

function servePluginMediaResponse(
  filePath: string,
  mime: string,
  request: PluginProtocolRequest
): Response {
  const totalSize = statSync(filePath).size
  const isHead = request.method?.toUpperCase() === 'HEAD'
  const rangeHeader = request.headers?.get?.('range') ?? null

  const baseHeaders: Record<string, string> = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': MEDIA_SANDBOX_CSP
  }

  if (rangeHeader) {
    const parsedRange = parseByteRange(rangeHeader, totalSize)
    if (!parsedRange.ok) {
      return textResponse('Range Not Satisfiable', 416, {
        'Content-Range': `bytes */${totalSize}`,
        'Accept-Ranges': 'bytes'
      })
    }
    const chunkLength = parsedRange.end - parsedRange.start + 1
    const headers: Record<string, string> = {
      ...baseHeaders,
      'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`,
      'Content-Length': String(chunkLength)
    }
    if (isHead) {
      return new Response(null, { status: 206, headers })
    }
    const stream = createReadStream(filePath, {
      start: parsedRange.start,
      end: parsedRange.end
    })
    return new Response(
      Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0],
      { status: 206, headers }
    )
  }

  const headers: Record<string, string> = {
    ...baseHeaders,
    'Content-Length': String(totalSize)
  }
  if (isHead || totalSize === 0) {
    return new Response(null, { status: 200, headers })
  }
  const stream = createReadStream(filePath)
  return new Response(
    Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0],
    { status: 200, headers }
  )
}

export function createPluginProtocolHandler(
  resolver: PluginProtocolResolver
): (request: PluginProtocolRequest) => Response {
  return (request) => {
    try {
      const parsed = new URL(request.url)
      const pluginId = parsed.hostname.toLowerCase()
      if (!PLUGIN_ID_RE.test(pluginId)) {
        return textResponse('Invalid plugin ID', 400)
      }
      const pluginDir = resolver.getPluginDir(pluginId)
      if (!pluginDir) {
        return textResponse('Plugin not found', 404)
      }

      let rawPath: string
      try {
        rawPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')
      } catch {
        return textResponse('Bad Request', 400)
      }

      // Only published SDK files belong to the host. Keep the demo and app files private.
      if (rawPath.startsWith('__ui__/')) {
        const match = /^__ui__\/v1\/(stagehand\.css|plugins\.css|icons\.js|stagehand\.js|figtree\.woff2)$/.exec(rawPath)
        if (!match) return textResponse('Unknown UI asset', 404)
        const file = match[1]
        const mime = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'font/woff2'
        return new Response(readFileSync(join(app.getAppPath(), 'plugin-ui', 'v1', file)), {
          headers: {
            'Content-Type': mime,
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff'
          }
        })
      }

      // Per-plugin sandboxed media asset library (/ __media__ / <assetId>)
      if (rawPath === '__media__' || rawPath.startsWith('__media__/')) {
        const mediaRel = rawPath.startsWith('__media__/') ? rawPath.slice('__media__/'.length) : ''
        if (!isValidMediaAssetId(mediaRel)) {
          return textResponse('Forbidden media path', 403)
        }
        const mediaDir = resolver.getPluginMediaDir?.(pluginId) ?? null
        if (!mediaDir) {
          return textResponse('Not found', 404)
        }
        const resolvedMedia = resolveSafeFilePath(mediaDir, mediaRel)
        if (!resolvedMedia.ok) {
          return textResponse(
            resolvedMedia.status === 403 ? 'Forbidden path' : 'Not found',
            resolvedMedia.status
          )
        }
        return servePluginMediaResponse(resolvedMedia.filePath, resolvedMedia.mime, request)
      }

      // Synthetic minimal HTML host for hidden background plugin workers
      if (rawPath === '__worker__.html') {
        const entry = resolver.getPluginEntry(pluginId)
        if (!entry) {
          return textResponse('Plugin has no entry script', 404)
        }
        const trimmedEntry = entry.trim()
        if (!isSafeRelativePath(trimmedEntry)) {
          return textResponse('Invalid plugin entry script path', 403)
        }
        const safeEntry = trimmedEntry
          .replace(/\\/g, '/')
          .split('/')
          .map((segment) => encodeURIComponent(segment))
          .join('/')
        const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="${WORKER_HTML_CSP}" />
</head>
<body>
  <script src="${PLUGIN_SCHEME}://${pluginId}/${safeEntry}"></script>
</body>
</html>`
        return new Response(html, {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Content-Security-Policy': WORKER_HTML_CSP,
            'X-Content-Type-Options': 'nosniff'
          }
        })
      }

      if (!rawPath) {
        return textResponse('Missing file path', 400)
      }

      const resolved = resolveSafeFilePath(pluginDir, rawPath)
      if (!resolved.ok) {
        return textResponse(resolved.status === 403 ? 'Forbidden path' : 'Not found', resolved.status)
      }

      const body = readFileSync(resolved.filePath)
      const ext = extname(resolved.filePath).toLowerCase()
      const isHtml = ext === '.html' || ext === '.htm'

      const headers: Record<string, string> = {
        'Content-Type': resolved.mime,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Content-Type-Options': 'nosniff'
      }

      if (isHtml) {
        // Strict CSP: block all direct fetch/XHR/WS and remote images so no exfiltration can bypass the host proxy
        headers['Content-Security-Policy'] = PLUGIN_HTML_CSP
      } else if (isSandboxMediaType(ext, resolved.mime)) {
        headers['Content-Security-Policy'] = MEDIA_SANDBOX_CSP
      }

      return new Response(body, { status: 200, headers })
    } catch (err) {
      console.error('[plugin-protocol] Error serving request:', err)
      return textResponse('Internal plugin protocol error', 500)
    }
  }
}

/**
 * Registers the `stagehand-plugin://` protocol handler on a custom isolated plugin partition session.
 * Required in Electron because `protocol.handle()` only applies to `session.defaultSession`.
 */
export function registerPluginProtocolOnSession(
  targetSession: Session,
  resolver: PluginProtocolResolver
): void {
  if (!targetSession.protocol.isProtocolHandled(PLUGIN_SCHEME)) {
    targetSession.protocol.handle(PLUGIN_SCHEME, createPluginProtocolHandler(resolver))
  }
}
