import { afterEach, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { prepareReset, resetOnStartup } from './profileReset'

const temporary: string[] = []
async function profile() {
  const path = await mkdtemp(join(tmpdir(), 'stagehand-reset-test-'))
  temporary.push(path)
  return path
}

afterEach(async () => {
  for (const path of temporary.splice(0)) await rm(path, { recursive: true, force: true })
})

it('clears only Stagehand-owned data and consumes its authorization exactly once', async () => {
  const dir = await profile()
  const sessions = join(dir, 'sessions')
  const owned = ['config.json', 'plugins-meta.json', 'plugins/sample/plugin.json', 'plugin-data/p.json',
    'plugins-media/p/sample.wav', 'secrets.enc', 'user-stats.json', 'sessions/Partitions/stagehand-apps/Cookies',
    'sessions/Partitions/stagehand-plugin-test/Local Storage/data']
  const unrelated = ['dev/sample/plugin.json', 'sessions/Partitions/unrelated/Cookies', 'other.json']
  for (const file of [...owned, ...unrelated]) {
    const path = join(dir, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, 'sample')
  }
  const clear = vi.fn(async () => {})
  const args = await prepareReset(dir, ['app', '--stagehand-reset=old'])
  expect(args).toHaveLength(2)
  expect(await resetOnStartup(dir, sessions, args, clear)).toBe(true)
  for (const file of owned) expect(existsSync(join(dir, file))).toBe(false)
  for (const file of unrelated) expect(existsSync(join(dir, file))).toBe(true)
  await writeFile(join(dir, 'config.json'), 'new')
  expect(await resetOnStartup(dir, sessions, args, clear)).toBe(false)
  expect(existsSync(join(dir, 'config.json'))).toBe(true)
  expect(clear).toHaveBeenCalledTimes(1)
})

it('leaves the profile intact on routine startup or with an invalid reset request', async () => {
  const dir = await profile()
  await writeFile(join(dir, 'config.json'), 'keep')
  const clear = vi.fn(async () => {})
  for (const args of [[], ['--stagehand-reset=../'], ['--stagehand-reset=' + 'a'.repeat(36)]]) {
    expect(await resetOnStartup(dir, dir, args, clear)).toBe(false)
  }
  expect(clear).not.toHaveBeenCalled()
  expect(existsSync(join(dir, 'config.json'))).toBe(true)
})
