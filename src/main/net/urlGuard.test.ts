import dns from 'dns'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assertPublicDnsResolution,
  fetchWithSafeRedirects,
  isPrivateIpAddress,
  isPrivateOrLocalHost,
  validatePublicHttpUrl
} from './urlGuard'

describe('urlGuard IP and host checks', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('detects private, CGNAT, loopback, link-local, unspecified, multicast, and reserved IPv4 addresses', () => {
    expect(isPrivateIpAddress('0.0.0.0')).toBe(true)
    expect(isPrivateIpAddress('0.1.2.3')).toBe(true)
    expect(isPrivateIpAddress('10.0.0.1')).toBe(true)
    expect(isPrivateIpAddress('10.255.255.254')).toBe(true)
    expect(isPrivateIpAddress('100.64.0.1')).toBe(true)
    expect(isPrivateIpAddress('100.127.255.254')).toBe(true)
    expect(isPrivateIpAddress('127.0.0.1')).toBe(true)
    expect(isPrivateIpAddress('127.255.255.254')).toBe(true)
    expect(isPrivateIpAddress('169.254.169.254')).toBe(true)
    expect(isPrivateIpAddress('172.16.0.1')).toBe(true)
    expect(isPrivateIpAddress('172.31.255.254')).toBe(true)
    expect(isPrivateIpAddress('192.168.0.1')).toBe(true)
    expect(isPrivateIpAddress('224.0.0.1')).toBe(true)
    expect(isPrivateIpAddress('240.0.0.1')).toBe(true)
    expect(isPrivateIpAddress('255.255.255.255')).toBe(true)

    // Boundaries just outside private ranges
    expect(isPrivateIpAddress('100.63.255.255')).toBe(false)
    expect(isPrivateIpAddress('100.128.0.1')).toBe(false)
    expect(isPrivateIpAddress('172.15.255.255')).toBe(false)
    expect(isPrivateIpAddress('172.32.0.1')).toBe(false)
  })

  it('detects private, loopback, link-local, unique-local, multicast, and unspecified IPv6 addresses', () => {
    expect(isPrivateIpAddress('::')).toBe(true)
    expect(isPrivateIpAddress('::1')).toBe(true)
    expect(isPrivateIpAddress('[::1]')).toBe(true)
    expect(isPrivateIpAddress('fc00::1')).toBe(true)
    expect(isPrivateIpAddress('fd12:3456:789a::1')).toBe(true)
    expect(isPrivateIpAddress('fe80::1')).toBe(true)
    expect(isPrivateIpAddress('fe80::1%eth0')).toBe(true)
    expect(isPrivateIpAddress('febf::1')).toBe(true)
    expect(isPrivateIpAddress('ff02::1')).toBe(true)
  })

  it('detects IPv4-mapped IPv6 in both dotted and WHATWG-normalized hex forms', () => {
    expect(isPrivateIpAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:127.0.0.1]')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:7f00:1]')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:a9fe:a9fe]')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:c0a8:101]')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:6440:1]')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:0a00:0001]')).toBe(true)
    expect(isPrivateIpAddress('[::ffff:ac10:0001]')).toBe(true)
    expect(isPrivateIpAddress('0:0:0:0:0:ffff:7f00:1')).toBe(true)

    // Verify end-to-end with WHATWG URL normalization
    expect(validatePublicHttpUrl('http://[::ffff:127.0.0.1]/')).toBeNull()
    expect(validatePublicHttpUrl('http://[::ffff:169.254.169.254]/latest/meta-data/')).toBeNull()
    expect(validatePublicHttpUrl('http://[::ffff:192.168.1.1]/')).toBeNull()
    expect(validatePublicHttpUrl('http://[::ffff:100.64.0.1]/')).toBeNull()
  })

  it('allows public IPv4 and IPv6 addresses', () => {
    expect(isPrivateIpAddress('8.8.8.8')).toBe(false)
    expect(isPrivateIpAddress('1.1.1.1')).toBe(false)
    expect(isPrivateIpAddress('2606:4700:4700::1111')).toBe(false)
    expect(isPrivateIpAddress('::ffff:8.8.8.8')).toBe(false)
    expect(isPrivateIpAddress('[::ffff:808:808]')).toBe(false)
  })

  it('checks local hostnames and schemes', () => {
    expect(isPrivateOrLocalHost('')).toBe(true)
    expect(isPrivateOrLocalHost('localhost')).toBe(true)
    expect(isPrivateOrLocalHost('sub.localhost')).toBe(true)
    expect(isPrivateOrLocalHost('nas.local')).toBe(true)
    expect(isPrivateOrLocalHost('metadata.google.internal')).toBe(true)
    expect(isPrivateOrLocalHost('example.com')).toBe(false)

    expect(validatePublicHttpUrl('https://example.com/path')?.hostname).toBe('example.com')
    expect(validatePublicHttpUrl('ftp://example.com/file')).toBeNull()
    expect(validatePublicHttpUrl('http://metadata.google.internal/computeMetadata')).toBeNull()
  })

  it('validates DNS resolution and rejects hosts resolving to private IPs', async () => {
    await expect(assertPublicDnsResolution('127.0.0.1')).rejects.toThrow(/private/i)
    await expect(assertPublicDnsResolution('[::ffff:7f00:1]')).rejects.toThrow(/private/i)
    await expect(assertPublicDnsResolution('8.8.8.8')).resolves.toBeUndefined()

    const lookupSpy = vi.spyOn(dns.promises, 'lookup')
    lookupSpy.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 }
    ] as unknown as dns.LookupAddress)
    await expect(assertPublicDnsResolution('rebind.example')).rejects.toThrow(/private/i)

    lookupSpy.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 }
    ] as unknown as dns.LookupAddress)
    await expect(assertPublicDnsResolution('public.example')).resolves.toBeUndefined()
  })
})

describe('fetchWithSafeRedirects', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('blocks a redirect to a private URL before performing the second fetch', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: 'http://127.0.0.1:8080/secret' }
      })
    )
    vi.stubGlobal('fetch', mockFetch)

    await expect(
      fetchWithSafeRedirects('https://public.example/start', {
        validateUrl: (url) => {
          if (!validatePublicHttpUrl(url.toString())) {
            throw new Error(`Blocked unsafe URL: ${url.toString()}`)
          }
        }
      })
    ).rejects.toThrow(/Blocked unsafe URL/)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    expect(mockFetch).toHaveBeenCalledWith(
      'https://public.example/start',
      expect.objectContaining({ redirect: 'manual' })
    )
  })

  it('invokes onCrossOriginRedirect when origin changes and downgrades POST to GET on 303', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: { location: 'https://other.example/final' }
        })
      )
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', mockFetch)

    const onCrossOriginRedirect = vi.fn((headers: Record<string, string>) => {
      const next = { ...headers }
      delete next.Authorization
      return next
    })

    const result = await fetchWithSafeRedirects('https://origin.example/submit', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret-token',
        'Content-Type': 'application/json',
        'X-Keep': 'yes'
      },
      body: JSON.stringify({ hello: 'world' }),
      validateUrl: (url) => {
        if (!validatePublicHttpUrl(url.toString())) {
          throw new Error('Blocked')
        }
      },
      onCrossOriginRedirect
    })

    expect(result.redirected).toBe(true)
    expect(result.finalUrl).toBe('https://other.example/final')
    expect(await result.response.text()).toBe('ok')
    expect(onCrossOriginRedirect).toHaveBeenCalledTimes(1)

    expect(mockFetch).toHaveBeenCalledTimes(2)
    const secondCallInit = mockFetch.mock.calls[1][1] as RequestInit
    expect(secondCallInit.method).toBe('GET')
    expect(secondCallInit.body).toBeUndefined()
    expect(secondCallInit.headers).toEqual({ 'X-Keep': 'yes' })
  })

  it('enforces maxRedirects limit', async () => {
    const mockFetch = vi.fn().mockImplementation(
      () =>
        Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: 'https://public.example/next' }
          })
        )
    )
    vi.stubGlobal('fetch', mockFetch)

    await expect(
      fetchWithSafeRedirects('https://public.example/start', {
        maxRedirects: 2,
        validateUrl: () => {}
      })
    ).rejects.toThrow(/Too many redirects/)

    expect(mockFetch).toHaveBeenCalledTimes(3)
  })
})
