import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  session: {},
  shell: {}
}))

import { escapeHtml, renderCallbackHtml } from './authManager'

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
