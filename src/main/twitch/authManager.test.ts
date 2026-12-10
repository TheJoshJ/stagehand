import { createHash } from 'crypto'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  session: {},
  shell: { openExternal: vi.fn() }
}))

import {
  escapeHtml,
  generatePkcePair,
  isAllowedAuthNavigation,
  isValidCallbackHost,
  renderCallbackHtml,
  timingSafeStateEqual,
  TWITCH_REDIRECT_URI
} from './authManager'

describe('authManager callback HTML escaping', () => {
  it('escapes HTML special characters in escapeHtml', () => {
    expect(escapeHtml(`<script>alert("xss" & '1')</script>`)).toBe(
      '&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;1&#39;)&lt;/script&gt;'
    )
  })

  it('prevents script injection in renderCallbackHtml error messages', () => {
    const html = renderCallbackHtml(false, '<script>alert(1)</script>')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    expect(html).toContain('AUTH ERROR')
  })

  it('escapes quotes, ampersands, and angle brackets in broadcaster display names', () => {
    const html = renderCallbackHtml(
      true,
      `Signed in as <img src=x onerror="alert('pwn')"> & friends.`
    )
    expect(html).not.toContain('<img')
    expect(html).toContain(
      '&lt;img src=x onerror=&quot;alert(&#39;pwn&#39;)&quot;&gt; &amp; friends.'
    )
    expect(html).toContain('CONNECTED')
  })
})

describe('authManager OAuth hardening helpers', () => {
  it('generates RFC 7636 S256 PKCE verifier and challenge pairs', () => {
    const { codeVerifier, codeChallenge } = generatePkcePair()
    expect(codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const expectedChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
    expect(codeChallenge).toBe(expectedChallenge)
  })

  it('compares OAuth state strings safely across equal, mismatched, and differing lengths', () => {
    expect(timingSafeStateEqual('abcdef123456', 'abcdef123456')).toBe(true)
    expect(timingSafeStateEqual('abcdef123456', 'abcdef123457')).toBe(false)
    expect(timingSafeStateEqual('abcdef123456', 'short')).toBe(false)
    expect(timingSafeStateEqual('abcdef123456', null)).toBe(false)
    expect(timingSafeStateEqual('abcdef123456', '')).toBe(false)
  })

  it('validates loopback callback Host headers strictly', () => {
    expect(isValidCallbackHost('localhost:38472')).toBe(true)
    expect(isValidCallbackHost('127.0.0.1:38472')).toBe(true)
    expect(isValidCallbackHost('LOCALHOST:38472')).toBe(true)
    expect(isValidCallbackHost('evil.example:38472')).toBe(false)
    expect(isValidCallbackHost('localhost:9999')).toBe(false)
    expect(isValidCallbackHost(undefined)).toBe(false)
  })

  it('restricts auth window navigation to https or the exact loopback callback URL', () => {
    expect(isAllowedAuthNavigation('https://id.twitch.tv/oauth2/authorize')).toBe(true)
    expect(isAllowedAuthNavigation(`${TWITCH_REDIRECT_URI}?code=abc&state=xyz`)).toBe(true)
    expect(isAllowedAuthNavigation('http://localhost:38472/other')).toBe(false)
    expect(isAllowedAuthNavigation('http://example.com/login')).toBe(false)
    expect(isAllowedAuthNavigation('file:///C:/Windows/System32')).toBe(false)
    expect(isAllowedAuthNavigation('javascript:alert(1)')).toBe(false)
    expect(isAllowedAuthNavigation('https://user:pass@id.twitch.tv/')).toBe(false)
  })
})
