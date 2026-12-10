import { describe, expect, it } from 'vitest'
import { isPrivateOrLocalHost, validatePublicHttpUrl } from './linkPreview'

describe('linkPreview SSRF guards', () => {
  it('blocks loopback, RFC1918 private IPs, link-local, and local domains', () => {
    expect(isPrivateOrLocalHost('localhost')).toBe(true)
    expect(isPrivateOrLocalHost('127.0.0.1')).toBe(true)
    expect(isPrivateOrLocalHost('10.0.0.5')).toBe(true)
    expect(isPrivateOrLocalHost('192.168.1.1')).toBe(true)
    expect(isPrivateOrLocalHost('172.16.0.1')).toBe(true)
    expect(isPrivateOrLocalHost('169.254.169.254')).toBe(true)
    expect(isPrivateOrLocalHost('::1')).toBe(true)
    expect(isPrivateOrLocalHost('printer.local')).toBe(true)
  })

  it('allows public hosts and rejects non-HTTP(S) schemes', () => {
    expect(isPrivateOrLocalHost('imgur.com')).toBe(false)
    expect(validatePublicHttpUrl('https://imgur.com/abc')?.hostname).toBe('imgur.com')
    expect(validatePublicHttpUrl('http://127.0.0.1:8080/admin')).toBeNull()
    expect(validatePublicHttpUrl('file:///C:/Windows/System32')).toBeNull()
    expect(validatePublicHttpUrl('javascript:alert(1)')).toBeNull()
  })

  it('rejects IPv4-mapped IPv6 and CGNAT addresses', () => {
    expect(isPrivateOrLocalHost('::ffff:127.0.0.1')).toBe(true)
    expect(isPrivateOrLocalHost('[::ffff:7f00:1]')).toBe(true)
    expect(isPrivateOrLocalHost('[::ffff:a9fe:a9fe]')).toBe(true)
    expect(isPrivateOrLocalHost('100.64.0.1')).toBe(true)
    expect(isPrivateOrLocalHost('100.127.255.254')).toBe(true)

    expect(validatePublicHttpUrl('http://[::ffff:127.0.0.1]/secret')).toBeNull()
    expect(validatePublicHttpUrl('http://[::ffff:169.254.169.254]/latest/meta-data/')).toBeNull()
    expect(validatePublicHttpUrl('http://100.64.0.1/internal')).toBeNull()
  })
})
