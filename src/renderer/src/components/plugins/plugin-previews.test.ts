import { expect, it } from 'vitest'
import { pluginPreviews } from './plugin-previews'

const official = { id: 'automations', official: true }

it('prefers published screenshots and falls back to local examples after a load failure', () => {
  const url = 'https://example.org/preview.png'
  const item = { ...official, screenshots: ['file:///private.png', url, url] }
  expect(pluginPreviews(item, new Set()).shots.map(shot => shot.url)).toEqual([url])
  const fallback = pluginPreviews(item, new Set([url]))
  expect(fallback.bundled).toBe(true)
  expect(fallback.shots).toHaveLength(3)
  expect(new Set(fallback.shots.map(shot => shot.url)).size).toBe(3)
})

it('never attributes official screenshots to an unrelated listing', () => {
  expect(pluginPreviews({ ...official, official: false }, new Set()).shots).toEqual([])
  expect(pluginPreviews({ ...official, id: 'unknown' }, new Set()).shots).toEqual([])
})
