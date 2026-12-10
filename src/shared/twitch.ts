const TWITCH_LOGIN_RE = /^[a-z0-9_]{1,25}$/

export function normalizeTwitchLogin(raw: string): string {
  return raw.trim().toLowerCase().replace(/^[@#]+/, '')
}

export function isValidTwitchLogin(raw: string): boolean {
  return TWITCH_LOGIN_RE.test(normalizeTwitchLogin(raw))
}

export function parseTwitchLogin(raw: string): string | null {
  const clean = normalizeTwitchLogin(raw)
  return TWITCH_LOGIN_RE.test(clean) ? clean : null
}
