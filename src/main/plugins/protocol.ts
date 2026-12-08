import { protocol, type Session } from 'electron'
import { existsSync, readFileSync, statSync } from 'fs'
import { extname, isAbsolute, relative, resolve } from 'path'

export const PLUGIN_SCHEME = 'stagehand-plugin'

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

function createPluginProtocolHandler(
  resolver: PluginProtocolResolver
): (request: GlobalRequest) => Response {
  return (request) => {
    try {
      const parsed = new URL(request.url)
      const pluginId = parsed.hostname.toLowerCase()
      const pluginDir = resolver.getPluginDir(pluginId)
      if (!pluginDir) {
        return new Response('Plugin not found', { status: 404 })
      }

      const rawPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '')

      // Synthetic minimal HTML host for hidden background plugin workers
      if (rawPath === '__worker__.html') {
        const entry = resolver.getPluginEntry(pluginId)
        if (!entry) {
          return new Response('Plugin has no entry script', { status: 404 })
        }
        const safeEntry = encodeURI(entry.replace(/^\/+/, ''))
        const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; connect-src 'none';" />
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
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; connect-src 'none';"
          }
        })
      }

      if (!rawPath) {
        return new Response('Missing file path', { status: 400 })
      }

      const resolvedRoot = resolve(pluginDir)
      const targetFile = resolve(resolvedRoot, rawPath)
      const rel = relative(resolvedRoot, targetFile)
      if (rel.startsWith('..') || isAbsolute(rel)) {
        return new Response('Forbidden path', { status: 403 })
      }

      if (!existsSync(targetFile) || !statSync(targetFile).isFile()) {
        return new Response('Not found', { status: 404 })
      }

      const ext = extname(targetFile).toLowerCase()
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream'
      const body = readFileSync(targetFile)
      const isHtml = ext === '.html' || ext === '.htm'

      const headers: Record<string, string> = {
        'Content-Type': mime,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      }

      if (isHtml) {
        // Strict CSP: block all direct fetch/XHR/WS so every outbound call MUST pass through stagehandPlugin.http.fetch
        headers['Content-Security-Policy'] =
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none';"
      }

      return new Response(body, { status: 200, headers })
    } catch (err) {
      console.error('[plugin-protocol] Error serving request:', err)
      return new Response('Internal plugin protocol error', { status: 500 })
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
