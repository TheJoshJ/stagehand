import { randomUUID } from 'node:crypto'
import { lstat, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'

const prefix = '--stagehand-reset='

// Only a relaunch paired with a one-use file created after native confirmation may clear data.
export async function prepareReset(userData: string, args: string[]): Promise<string[]> {
  const token = randomUUID()
  await writeFile(join(userData, '.reset-' + token), '', { flag: 'wx', mode: 0o600 })
  return [...args.filter(arg => !arg.startsWith(prefix)), prefix + token]
}

export async function resetOnStartup(
  userData: string,
  sessionData: string,
  args: string[],
  clearSession: () => Promise<void>
): Promise<boolean> {
  const token = args.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
  if (!token || !/^[a-f0-9-]{36}$/.test(token)) return false
  for (const path of [userData, sessionData]) {
    if (!isAbsolute(path) || path === parse(path).root) throw new Error('Invalid Stagehand profile directory.')
  }
  try {
    await unlink(join(userData, '.reset-' + token))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }

  // Run before the store, plugin workers and persistent browser partitions are opened.
  const partitions = join(sessionData, 'Partitions')
  const stats = await lstat(partitions).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err
    return null
  })
  if (stats?.isSymbolicLink()) throw new Error('Cannot reset a linked browser partition directory.')
  const names = stats ? await readdir(partitions) : []
  const remove = (path: string) => rm(path, { force: true, recursive: true, maxRetries: 3 })
  await clearSession()
  for (const name of names) {
    if (name === 'stagehand-apps' || name.startsWith('stagehand-plugin-')) await remove(join(partitions, name))
  }
  // Local development folders are referenced by metadata and never traversed.
  for (const name of ['plugins', 'plugin-data', 'plugins-media', 'plugins-meta.json', 'secrets.enc', 'user-stats.json', 'config.json']) {
    await remove(join(userData, name))
  }
  return true
}
