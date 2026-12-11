/// <reference types="vite/client" />

import { safeImageUrl, type CatalogItem } from './plugin-helpers'

// Offline examples from official panels using simulated events and accounts.
const images = import.meta.glob<string>('./previews/*.png', { eager: true, query: '?url', import: 'default' })

const captions = new Map<string, string[]>([
  ['automations', ['Rules', 'Preview a raid response', 'Starter recipes']],
  ['chat-commands', ['Command list', 'Edit a counter']],
  ['chat-timers', ['Live countdowns', 'Add a timer']],
  ['govee-lights', ['Light controls', 'Save a lighting scene']],
  ['now-playing', ['Track and history', 'Set a track manually']],
  ['obs-controls', ['Scenes and vertical mixer', 'Horizontal mixer']],
  ['polls-giveaways', ['Live poll', 'Giveaway winner']],
  ['rs3-tracker', ['Collection log', 'Find a boss']],
  ['soundboard-tts', ['Soundboard', 'Text to speech']],
  ['sponsor-slideshow', ['Slide rotation', 'Schedule and transitions']],
  ['stream-alerts', ['Alert queue and goals', 'Test events']],
  ['streamelements', ['Tips this session', 'Loyalty points']],
  ['chat-overlay', ['Chat preview', 'Appearance and filters']]
])

export function pluginPreviews(
  item: Pick<CatalogItem, 'id' | 'official' | 'screenshots'>,
  failed: ReadonlySet<string>
) {
  const remote = Array.from(new Set((item.screenshots ?? []).map(safeImageUrl)))
    .filter((url): url is string => Boolean(url && !failed.has(url)))
  if (remote.length) {
    return {
      bundled: false,
      shots: remote.map((url, i) => ({ url, label: `Screenshot ${i + 1}` }))
    }
  }

  // Other collections can use the same IDs as the official catalog.
  const labels = item.official ? captions.get(item.id) : undefined
  const shots = (labels ?? [])
    .map((label, i) => ({ label, url: images[`./previews/${item.id}-${i}.png`] }))
    .filter(shot => shot.url && !failed.has(shot.url))
  return { bundled: true, shots }
}
