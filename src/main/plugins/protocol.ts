import { protocol, type Session } from 'electron'
import { readFileSync } from 'fs'
import { extname } from 'path'
import { isSafeRelativePath } from './permissions'
import { resolveSafeFilePath } from './staticAssets'

export const PLUGIN_SCHEME = 'stagehand-plugin'

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/

const PLUGIN_HTML_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none';"

const WORKER_HTML_CSP = "default-src 'none'; script-src 'self'; connect-src 'none';"

function textResponse(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff'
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
}

export function createPluginProtocolHandler(
  resolver: PluginProtocolResolver
): (request: Pick<GlobalRequest, 'url'>) => Response {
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
      }

      return new Response(body, { status: 200, headers })
    } catch (err) {
      console.error('[plugin-protocol] Error serving request:', err)
      return textResponse('Internal plugin protocol error', 500)
    }
  }
}

/**
 * Registers the `stagehand-plugin://<pluginId>/<file>` protocol handler on the default session.
 */
export function registerPluginProtocolHandler(resolver: PluginProtocolResolver): void {
  protocol.handle(PLUGIN_SCHEME, createPluginProtocolHandler(resolver))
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
