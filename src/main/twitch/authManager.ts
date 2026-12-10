import { createServer, type Server } from 'http'
import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { BrowserWindow, session } from 'electron'
import { TWITCH_REDIRECT_PORT, TWITCH_REDIRECT_URI } from '@shared/constants'
import { normalizeTwitchLogin } from '@shared/twitch'
import type {
  ActionResult,
  ChatConnectionStatus,
  TwitchAuthMethod,
  TwitchAuthState,
  TwitchBroadcasterInfo,
  TwitchClientConfigInput,
  TwitchDeviceAuthState
} from '@shared/types'
import { resolveAppIconPath } from '../appIcon'
import { openSafeExternal } from '../net/safeExternal'
import type { AppStore, PersistedTokenData } from '../store'

export { TWITCH_REDIRECT_URI }

export const STAGEHAND_PUBLIC_CLIENT_ID = 'iwcpbd6dig8j0m6ujbxkgtt27q0jkg'
const SHARED_APPS_PARTITION = 'persist:stagehand-apps'
const ALLOWED_CALLBACK_HOSTS = new Set([
  `localhost:${TWITCH_REDIRECT_PORT}`,
  `127.0.0.1:${TWITCH_REDIRECT_PORT}`
])

export function isValidCallbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  return ALLOWED_CALLBACK_HOSTS.has(hostHeader.trim().toLowerCase())
}

export function timingSafeStateEqual(expected: string, actual: string | null): boolean {
  if (!actual) return false
  const a = Buffer.from(expected, 'utf-8')
  const b = Buffer.from(actual, 'utf-8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  return { codeVerifier, codeChallenge }
}

export function isAllowedAuthNavigation(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.username || parsed.password) return false
    if (parsed.protocol === 'https:') return true
    if (
      parsed.protocol === 'http:' &&
      parsed.hostname.toLowerCase() === 'localhost' &&
      parsed.port === String(TWITCH_REDIRECT_PORT) &&
      parsed.pathname === '/auth/twitch/callback'
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

export const REQUIRED_TWITCH_SCOPES = [
  'user:read:chat',
  'user:write:chat',
  'user:read:follows',
  'user:read:subscriptions',
  'channel:read:subscriptions',
  'channel:read:redemptions',
  'channel:manage:redemptions',
  'channel:manage:polls',
  'channel:manage:predictions',
  'clips:edit',
  'channel:edit:commercial',
  'bits:read',
  'moderator:read:followers',
  'channel:manage:broadcast',
  'moderator:manage:banned_users',
  'moderator:manage:chat_messages',
  'moderator:manage:chat_settings',
  'moderator:manage:announcements',
  'moderator:manage:shoutouts'
]

interface TwitchTokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
  scope?: string[]
  token_type: string
}

interface TwitchDeviceCodeResponse {
  device_code: string
  user_code: string
  verification_uri: string
  expires_in: number
  interval?: number
}

interface TwitchUserResponse {
  data: Array<{
    id: string
    login: string
    display_name: string
    profile_image_url?: string
  }>
}

const CALLBACK_HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff'
} as const

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function renderCallbackHtml(success: boolean, message: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Stagehand — Twitch Auth</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #0a0a0a;
      color: #faf9f5;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .card {
      background: #1a1a1a;
      border: 1px solid #2a2a2a;
      border-radius: 12px;
      padding: 32px 36px;
      max-width: 440px;
      text-align: center;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      margin-bottom: 14px;
      background: ${success ? '#166534' : '#7f1d1d'};
      color: #faf9f5;
    }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0; color: #b7b5a9; font-size: 14px; line-height: 1.5; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${success ? 'CONNECTED' : 'AUTH ERROR'}</div>
    <h1>${success ? 'Twitch Connected!' : 'Authentication Failed'}</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</body>
</html>`
}

function resolveTokenAuthMethod(token?: PersistedTokenData): TwitchAuthMethod | null {
  if (!token?.accessToken) return null
  if (token.authMethod) return token.authMethod
  if (token.clientId === STAGEHAND_PUBLIC_CLIENT_ID) return 'stagehand'
  return 'custom'
}

export class TwitchAuthManager {
  private store: AppStore
  private onAuthChanged: (state: TwitchAuthState) => void
  private status: TwitchAuthState['status'] = 'disconnected'
  private chatConnection: ChatConnectionStatus = 'disconnected'
  private deviceAuth: TwitchDeviceAuthState | null = null
  private connectingMethod: TwitchAuthMethod | null = null
  private error?: string
  private lastRefreshedAt: number | null = null
  private activeServer: Server | null = null
  private activeAuthWindow: BrowserWindow | null = null
  private activeAuthUrl: string | null = null
  private activeCancel: (() => void) | null = null

  constructor(store: AppStore, onAuthChanged: (state: TwitchAuthState) => void) {
    this.store = store
    this.onAuthChanged = onAuthChanged

    const secrets = this.store.getSecrets()
    if (secrets.twitchToken?.accessToken && secrets.twitchBroadcaster) {
      this.status = 'connected'
    }
  }

  getAuthState(): TwitchAuthState {
    const config = this.store.getConfig()
    const secrets = this.store.getSecrets()
    const token = secrets.twitchToken

    const tokenExpiresAt =
      token && token.expiresIn
        ? token.obtainmentTimestamp + token.expiresIn * 1000
        : null

    return {
      status: this.status,
      mode: config.dashboardMode,
      watchChannel: config.watchChannel || '',
      chatConnection: this.chatConnection,
      authMethod:
        this.status === 'connected'
          ? resolveTokenAuthMethod(token)
          : this.status === 'connecting'
            ? this.connectingMethod
            : null,
      deviceAuth: this.deviceAuth,
      hasClientConfig: Boolean(config.twitchClientId && secrets.twitchClientSecret),
      clientId: config.twitchClientId,
      hasClientSecret: Boolean(secrets.twitchClientSecret),
      redirectUri: TWITCH_REDIRECT_URI,
      broadcaster: secrets.twitchBroadcaster ?? null,
      tokenExpiresAt,
      hasRefreshToken: Boolean(token?.refreshToken),
      lastRefreshedAt: this.lastRefreshedAt,
      scopes: token?.scope ?? [],
      error: this.error
    }
  }

  setChatConnection(next: ChatConnectionStatus): void {
    if (this.chatConnection === next) return
    this.chatConnection = next
    this.emit()
  }

  setWatchChannel(channel: string): TwitchAuthState {
    const clean = normalizeTwitchLogin(channel)
    this.store.updateConfig({ watchChannel: clean, dashboardMode: 'live' })
    this.emit()
    return this.getAuthState()
  }

  private emit(): void {
    this.onAuthChanged(this.getAuthState())
  }

  saveClientConfig(input: TwitchClientConfigInput): ActionResult<TwitchAuthState> {
    const clientId = input.clientId.trim()
    if (!clientId) {
      return { ok: false, error: 'Twitch Client ID is required.' }
    }

    this.store.updateConfig({ twitchClientId: clientId })
    if (input.clientSecret && input.clientSecret.trim()) {
      this.store.updateSecrets({ twitchClientSecret: input.clientSecret.trim() })
    }
    this.error = undefined
    this.emit()
    return { ok: true, data: this.getAuthState() }
  }

  setMode(mode: TwitchAuthState['mode']): TwitchAuthState {
    this.store.updateConfig({ dashboardMode: mode })
    this.emit()
    return this.getAuthState()
  }

  getCredentials(): {
    clientId: string
    clientSecret?: string
    authMethod: TwitchAuthMethod
    token: PersistedTokenData
    broadcaster: TwitchBroadcasterInfo
  } | null {
    const config = this.store.getConfig()
    const secrets = this.store.getSecrets()
    const token = secrets.twitchToken
    const broadcaster = secrets.twitchBroadcaster
    if (!token || !broadcaster) return null

    const authMethod = resolveTokenAuthMethod(token)
    if (authMethod === 'stagehand') {
      return {
        clientId: token.clientId || STAGEHAND_PUBLIC_CLIENT_ID,
        authMethod: 'stagehand',
        token,
        broadcaster
      }
    }

    const customClientId = token.clientId || config.twitchClientId
    if (!customClientId || !secrets.twitchClientSecret) {
      return null
    }
    return {
      clientId: customClientId,
      clientSecret: secrets.twitchClientSecret,
      authMethod: 'custom',
      token,
      broadcaster
    }
  }

  saveRotatedToken(token: PersistedTokenData): void {
    const prev = this.store.getSecrets().twitchToken
    const merged: PersistedTokenData = {
      ...token,
      authMethod: token.authMethod ?? prev?.authMethod,
      clientId: token.clientId ?? prev?.clientId
    }
    this.store.updateSecrets({ twitchToken: merged })
    this.lastRefreshedAt = Date.now()
    this.status = 'connected'
    this.error = undefined
    this.emit()
  }

  markRefreshFailed(message: string): void {
    this.status = 'error'
    this.error = message
    this.emit()
  }

  cancelConnect(): TwitchAuthState {
    if (this.activeCancel) {
      const cancel = this.activeCancel
      this.activeCancel = null
      cancel()
    }
    this.closeActiveServer()
    this.closeActiveAuthWindow()
    this.deviceAuth = null
    const secrets = this.store.getSecrets()
    this.status =
      secrets.twitchToken?.accessToken && secrets.twitchBroadcaster ? 'connected' : 'disconnected'
    this.error = undefined
    this.emit()
    return this.getAuthState()
  }

  /** Focuses (or re-opens) the in-app Twitch sign-in window while a login is in progress. */
  focusAuthWindow(): void {
    if (this.activeAuthWindow && !this.activeAuthWindow.isDestroyed()) {
      if (this.activeAuthWindow.isMinimized()) this.activeAuthWindow.restore()
      this.activeAuthWindow.focus()
      return
    }
    const url = this.activeAuthUrl || this.deviceAuth?.verificationUri
    if (url) {
      this.openAuthWindow(url)
    }
  }

  private openAuthWindow(
    url: string,
    hooks?: { onActivity?: () => void; onClosed?: () => void }
  ): void {
    if (!isAllowedAuthNavigation(url)) {
      return
    }
    this.closeActiveAuthWindow()
    this.activeAuthUrl = url

    const ses = session.fromPartition(SHARED_APPS_PARTITION)
    const currentUa = ses.getUserAgent()
    if (/Electron\/|stagehand\//i.test(currentUa)) {
      const cleanUa = currentUa
        .replace(/\s*Electron\/\S+/gi, '')
        .replace(/\s*stagehand\/\S+/gi, '')
        .trim()
      if (cleanUa) ses.setUserAgent(cleanUa)
    }

    const win = new BrowserWindow({
      width: 520,
      height: 740,
      minWidth: 420,
      minHeight: 560,
      backgroundColor: '#0e0e10',
      icon: resolveAppIconPath(),
      autoHideMenuBar: true,
      title: 'Connect with Twitch — Stagehand',
      webPreferences: {
        partition: SHARED_APPS_PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    this.activeAuthWindow = win

    win.webContents.setWindowOpenHandler(({ url: nextUrl }) => {
      openSafeExternal(nextUrl)
      return { action: 'deny' }
    })

    win.webContents.on('will-navigate', (event, navUrl) => {
      if (!isAllowedAuthNavigation(navUrl)) {
        event.preventDefault()
      }
    })

    if (hooks?.onActivity) {
      win.webContents.on('did-navigate', () => hooks.onActivity?.())
      win.webContents.on('did-navigate-in-page', () => hooks.onActivity?.())
    }

    win.on('closed', () => {
      if (this.activeAuthWindow === win) {
        this.activeAuthWindow = null
      }
      hooks?.onClosed?.()
    })

    void win.loadURL(url)
  }

  private closeActiveAuthWindow(): void {
    this.activeAuthUrl = null
    if (this.activeAuthWindow && !this.activeAuthWindow.isDestroyed()) {
      try {
        this.activeAuthWindow.close()
      } catch {}
    }
    this.activeAuthWindow = null
  }

  async connect(method: TwitchAuthMethod = 'stagehand'): Promise<ActionResult<TwitchAuthState>> {
    this.connectingMethod = method
    try {
      if (method === 'custom') {
        return await this.connectCustomOAuth()
      }
      return await this.connectDeviceCode()
    } finally {
      this.connectingMethod = null
    }
  }

  private async connectDeviceCode(): Promise<ActionResult<TwitchAuthState>> {
    if (this.activeCancel) {
      this.activeCancel()
      this.activeCancel = null
    }
    this.closeActiveServer()

    this.status = 'connecting'
    this.deviceAuth = null
    this.error = undefined
    this.emit()

    let cancelled = false
    let pollTimer: ReturnType<typeof setTimeout> | null = null
    let activeAbort: AbortController | null = null

    try {
      activeAbort = new AbortController()
      const initParams = new URLSearchParams({
        client_id: STAGEHAND_PUBLIC_CLIENT_ID,
        scopes: REQUIRED_TWITCH_SCOPES.join(' ')
      })

      const initRes = await fetch('https://id.twitch.tv/oauth2/device', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: initParams,
        signal: activeAbort.signal
      })

      if (!initRes.ok) {
        const body = await initRes.text()
        throw new Error(`Could not start Twitch login (${initRes.status}): ${body}`)
      }

      const initData = (await initRes.json()) as TwitchDeviceCodeResponse
      const expiresAt = Date.now() + (initData.expires_in || 1800) * 1000
      let intervalMs = Math.max(initData.interval ?? 5, 5) * 1000

      this.deviceAuth = {
        userCode: initData.user_code,
        verificationUri: initData.verification_uri,
        expiresAt
      }
      this.emit()

      return await new Promise<ActionResult<TwitchAuthState>>((resolve) => {
        let settled = false
        let pollingInFlight = false
        const finish = (result: ActionResult<TwitchAuthState>) => {
          if (settled) return
          settled = true
          if (pollTimer) {
            clearTimeout(pollTimer)
            pollTimer = null
          }
          this.activeCancel = null
          this.deviceAuth = null
          this.closeActiveAuthWindow()
          resolve(result)
        }

        this.activeCancel = () => {
          cancelled = true
          activeAbort?.abort()
          if (pollTimer) {
            clearTimeout(pollTimer)
            pollTimer = null
          }
          finish({ ok: false, error: 'Login cancelled.', data: this.getAuthState() })
        }

        const schedulePoll = (delayMs = intervalMs) => {
          if (cancelled || settled) return
          if (pollTimer) {
            clearTimeout(pollTimer)
            pollTimer = null
          }
          if (Date.now() >= expiresAt) {
            this.status = 'error'
            this.error = 'Twitch activation code expired. Try connecting again.'
            this.deviceAuth = null
            this.emit()
            finish({ ok: false, error: this.error, data: this.getAuthState() })
            return
          }
          pollTimer = setTimeout(() => {
            pollTimer = null
            void pollOnce()
          }, delayMs)
        }

        const nudgePoll = () => {
          if (cancelled || settled || pollingInFlight) return
          schedulePoll(600)
        }

        const pollOnce = async () => {
          if (cancelled || settled || pollingInFlight) return
          pollingInFlight = true
          try {
            activeAbort = new AbortController()
            const tokenParams = new URLSearchParams({
              client_id: STAGEHAND_PUBLIC_CLIENT_ID,
              scopes: REQUIRED_TWITCH_SCOPES.join(' '),
              device_code: initData.device_code,
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
            })

            const res = await fetch('https://id.twitch.tv/oauth2/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: tokenParams,
              signal: activeAbort.signal
            })

            if (cancelled || settled) return

            if (res.ok) {
              const json = (await res.json()) as TwitchTokenResponse
              const tokenData: PersistedTokenData = {
                accessToken: json.access_token,
                refreshToken: json.refresh_token ?? null,
                expiresIn: json.expires_in ?? 14400,
                obtainmentTimestamp: Date.now(),
                scope: json.scope ?? REQUIRED_TWITCH_SCOPES,
                authMethod: 'stagehand',
                clientId: STAGEHAND_PUBLIC_CLIENT_ID
              }

              const broadcaster = await this.fetchBroadcasterProfile(
                STAGEHAND_PUBLIC_CLIENT_ID,
                tokenData.accessToken
              )

              if (cancelled || settled) return

              this.store.updateSecrets({
                twitchToken: tokenData,
                twitchBroadcaster: broadcaster
              })
              this.store.updateConfig({ dashboardMode: 'live', watchChannel: broadcaster.login })
              this.lastRefreshedAt = Date.now()
              this.deviceAuth = null
              this.status = 'connected'
              this.error = undefined
              this.emit()
              finish({ ok: true, data: this.getAuthState() })
              return
            }

            let errMessage = ''
            try {
              const errJson = (await res.json()) as { message?: string; error?: string }
              errMessage = (errJson.message || errJson.error || '').toLowerCase()
            } catch {
              errMessage = (await res.text().catch(() => '')).toLowerCase()
            }

            if (errMessage.includes('authorization_pending')) {
              schedulePoll()
              return
            }
            if (errMessage.includes('slow_down')) {
              intervalMs = Math.min(intervalMs + 2000, 15_000)
              schedulePoll()
              return
            }

            const friendly = errMessage.includes('access_denied')
              ? 'Twitch authorization was declined.'
              : errMessage.includes('invalid device code') || errMessage.includes('expired')
                ? 'Twitch activation code expired. Try connecting again.'
                : `Twitch login failed (${res.status}): ${errMessage || 'Unknown error'}`

            this.status = 'error'
            this.error = friendly
            this.deviceAuth = null
            this.emit()
            finish({ ok: false, error: friendly, data: this.getAuthState() })
          } catch (err) {
            if (cancelled || settled) return
            // Transient network error while polling: keep trying until code expires
            if (Date.now() < expiresAt) {
              schedulePoll()
              return
            }
            const msg = err instanceof Error ? err.message : String(err)
            this.status = 'error'
            this.error = msg
            this.deviceAuth = null
            this.emit()
            finish({ ok: false, error: msg, data: this.getAuthState() })
          } finally {
            pollingInFlight = false
          }
        }

        // Open inside Stagehand's shared `persist:stagehand-apps` session so a single login
        // authorizes both Twitch OAuth API and embedded Twitch pages (Viewer Card, Stream).
        this.openAuthWindow(initData.verification_uri, {
          onActivity: nudgePoll,
          onClosed: nudgePoll
        })
        schedulePoll()
      })
    } catch (err) {
      this.activeCancel = null
      this.deviceAuth = null
      const msg = err instanceof Error ? err.message : String(err)
      this.status = 'error'
      this.error = msg
      this.emit()
      return { ok: false, error: msg, data: this.getAuthState() }
    }
  }

  private async connectCustomOAuth(): Promise<ActionResult<TwitchAuthState>> {
    const clientId = this.store.getConfig().twitchClientId.trim()
    const clientSecret = this.store.getSecrets().twitchClientSecret?.trim()

    if (!clientId || !clientSecret) {
      return {
        ok: false,
        error: 'Save your Twitch Client ID and Client Secret first before connecting.'
      }
    }

    if (this.activeCancel) {
      this.activeCancel()
      this.activeCancel = null
    }
    this.closeActiveServer()
    this.closeActiveAuthWindow()
    this.deviceAuth = null
    this.status = 'connecting'
    this.error = undefined
    this.emit()

    const stateParam = randomBytes(20).toString('hex')
    const { codeVerifier, codeChallenge } = generatePkcePair()

    return new Promise((resolve) => {
      let settled = false
      let handlingValidCallback = false
      const finish = (result: ActionResult<TwitchAuthState>) => {
        if (settled) return
        settled = true
        this.activeCancel = null
        this.closeActiveServer()
        this.closeActiveAuthWindow()
        resolve(result)
      }

      const timeout = setTimeout(() => {
        this.status = 'error'
        this.error = 'Twitch login timed out after 3 minutes.'
        this.emit()
        finish({ ok: false, error: this.error, data: this.getAuthState() })
      }, 180_000)

      this.activeCancel = () => {
        clearTimeout(timeout)
        finish({ ok: false, error: 'Login cancelled.', data: this.getAuthState() })
      }

      const server = createServer(async (req, res) => {
        try {
          if (req.method !== 'GET') {
            res.writeHead(405, {
              Allow: 'GET',
              'Content-Type': 'text/plain; charset=utf-8',
              'X-Content-Type-Options': 'nosniff'
            })
            res.end('Method not allowed')
            return
          }

          if (!isValidCallbackHost(req.headers.host)) {
            res.writeHead(400, {
              'Content-Type': 'text/plain; charset=utf-8',
              'X-Content-Type-Options': 'nosniff'
            })
            res.end('Invalid Host header')
            return
          }

          const reqUrl = new URL(req.url ?? '/', `http://localhost:${TWITCH_REDIRECT_PORT}`)
          if (reqUrl.pathname !== '/auth/twitch/callback') {
            res.writeHead(404, {
              'Content-Type': 'text/plain; charset=utf-8',
              'X-Content-Type-Options': 'nosniff'
            })
            res.end('Not found')
            return
          }

          const returnedState = reqUrl.searchParams.get('state')
          if (!timingSafeStateEqual(stateParam, returnedState)) {
            const msg = 'OAuth state mismatch.'
            res.writeHead(400, CALLBACK_HTML_HEADERS)
            res.end(renderCallbackHtml(false, msg))
            // Keep listening so a bogus/mismatched callback cannot abort the pending login
            return
          }

          const errParam = reqUrl.searchParams.get('error')
          const errDesc = reqUrl.searchParams.get('error_description')
          if (errParam) {
            clearTimeout(timeout)
            const msg = errDesc || errParam
            res.writeHead(400, CALLBACK_HTML_HEADERS)
            res.end(renderCallbackHtml(false, msg))
            this.status = 'error'
            this.error = msg
            this.emit()
            finish({ ok: false, error: msg, data: this.getAuthState() })
            return
          }

          const code = reqUrl.searchParams.get('code')
          if (!code) {
            const msg = 'Missing authorization code.'
            res.writeHead(400, CALLBACK_HTML_HEADERS)
            res.end(renderCallbackHtml(false, msg))
            // Keep listening until a valid callback arrives or timeout expires
            return
          }

          if (handlingValidCallback || settled) {
            res.writeHead(409, CALLBACK_HTML_HEADERS)
            res.end(renderCallbackHtml(false, 'Authorization already in progress.'))
            return
          }
          handlingValidCallback = true
          clearTimeout(timeout)

          const tokenData = await this.exchangeCodeForToken(
            clientId,
            clientSecret,
            code,
            codeVerifier
          )
          const broadcaster = await this.fetchBroadcasterProfile(clientId, tokenData.accessToken)

          this.store.updateSecrets({
            twitchToken: tokenData,
            twitchBroadcaster: broadcaster
          })
          this.store.updateConfig({ dashboardMode: 'live', watchChannel: broadcaster.login })
          this.lastRefreshedAt = Date.now()
          this.status = 'connected'
          this.error = undefined
          this.emit()

          res.writeHead(200, CALLBACK_HTML_HEADERS)
          res.end(
            renderCallbackHtml(
              true,
              `Signed in as ${broadcaster.displayName}. Your long-lived refresh token is safely encrypted locally—you can close this tab.`
            )
          )
          finish({ ok: true, data: this.getAuthState() })
        } catch (err) {
          clearTimeout(timeout)
          const msg = err instanceof Error ? err.message : String(err)
          res.writeHead(500, CALLBACK_HTML_HEADERS)
          res.end(renderCallbackHtml(false, msg))
          this.status = 'error'
          this.error = msg
          this.emit()
          finish({ ok: false, error: msg, data: this.getAuthState() })
        }
      })

      server.on('error', (err) => {
        clearTimeout(timeout)
        const msg = `Could not start local OAuth callback server on port ${TWITCH_REDIRECT_PORT}: ${err.message}`
        this.status = 'error'
        this.error = msg
        this.emit()
        finish({ ok: false, error: msg, data: this.getAuthState() })
      })

      server.listen(TWITCH_REDIRECT_PORT, '127.0.0.1', () => {
        this.activeServer = server
        const authUrl = new URL('https://id.twitch.tv/oauth2/authorize')
        authUrl.searchParams.set('response_type', 'code')
        authUrl.searchParams.set('client_id', clientId)
        authUrl.searchParams.set('redirect_uri', TWITCH_REDIRECT_URI)
        authUrl.searchParams.set('scope', REQUIRED_TWITCH_SCOPES.join(' '))
        authUrl.searchParams.set('state', stateParam)
        authUrl.searchParams.set('code_challenge', codeChallenge)
        authUrl.searchParams.set('code_challenge_method', 'S256')
        authUrl.searchParams.set('force_verify', 'false')

        this.openAuthWindow(authUrl.toString())
      })
    })
  }

  async refreshTokenManually(): Promise<ActionResult<TwitchAuthState>> {
    const creds = this.getCredentials()
    if (!creds || !creds.token.refreshToken) {
      return { ok: false, error: 'No stored refresh token available.' }
    }

    try {
      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: creds.token.refreshToken,
        client_id: creds.clientId
      })
      // Public clients (Device Code Flow) must omit client_secret when refreshing
      if (creds.clientSecret) {
        params.set('client_secret', creds.clientSecret)
      }

      const res = await fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: params
      })

      if (!res.ok) {
        const errBody = await res.text()
        throw new Error(`Twitch refresh failed (${res.status}): ${errBody}`)
      }

      const json = (await res.json()) as TwitchTokenResponse
      const updated: PersistedTokenData = {
        accessToken: json.access_token,
        refreshToken: json.refresh_token ?? creds.token.refreshToken,
        expiresIn: json.expires_in ?? 14400,
        obtainmentTimestamp: Date.now(),
        scope: json.scope ?? creds.token.scope,
        authMethod: creds.authMethod,
        clientId: creds.clientId
      }

      this.saveRotatedToken(updated)
      return { ok: true, data: this.getAuthState() }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.status = 'error'
      this.error = msg
      this.emit()
      return { ok: false, error: msg, data: this.getAuthState() }
    }
  }

  disconnect(): TwitchAuthState {
    if (this.activeCancel) {
      const cancel = this.activeCancel
      this.activeCancel = null
      cancel()
    }
    this.closeActiveServer()
    this.closeActiveAuthWindow()
    this.deviceAuth = null
    this.store.clearTwitchTokens()
    this.status = 'disconnected'
    this.error = undefined
    this.lastRefreshedAt = null
    this.emit()
    return this.getAuthState()
  }

  private closeActiveServer(): void {
    if (this.activeServer) {
      try {
        this.activeServer.close()
      } catch {}
      this.activeServer = null
    }
  }

  private async exchangeCodeForToken(
    clientId: string,
    clientSecret: string,
    code: string,
    codeVerifier: string
  ): Promise<PersistedTokenData> {
    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: codeVerifier,
      grant_type: 'authorization_code',
      redirect_uri: TWITCH_REDIRECT_URI
    })

    const res = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params
    })

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`Token exchange failed (${res.status}): ${text}`)
    }

    const json = (await res.json()) as TwitchTokenResponse
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? null,
      expiresIn: json.expires_in ?? 14400,
      obtainmentTimestamp: Date.now(),
      scope: json.scope ?? REQUIRED_TWITCH_SCOPES,
      authMethod: 'custom',
      clientId
    }
  }

  private async fetchBroadcasterProfile(
    clientId: string,
    accessToken: string
  ): Promise<TwitchBroadcasterInfo> {
    const res = await fetch('https://api.twitch.tv/helix/users', {
      headers: {
        'Client-Id': clientId,
        Authorization: `Bearer ${accessToken}`
      }
    })
    if (!res.ok) {
      throw new Error(`Failed to fetch Twitch user profile (${res.status})`)
    }
    const json = (await res.json()) as TwitchUserResponse
    const user = json.data?.[0]
    if (!user) {
      throw new Error('Twitch returned no user profile for token')
    }
    return {
      id: user.id,
      login: user.login,
      displayName: user.display_name,
      profileImageUrl: user.profile_image_url
    }
  }
}
