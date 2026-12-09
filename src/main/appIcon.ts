import { app } from 'electron'
import { existsSync } from 'fs'
import { join } from 'path'

let cachedIconPath: string | null | undefined

/**
 * Resolves Stagehand's window/taskbar icon path across dev and packaged builds.
 */
export function resolveAppIconPath(): string | undefined {
  if (cachedIconPath !== undefined) return cachedIconPath ?? undefined

  const names = process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico']
  const roots = [
    join(__dirname, '../../assets'),
    join(app.getAppPath(), 'assets'),
    ...(process.resourcesPath ? [join(process.resourcesPath, 'assets')] : []),
    join(process.cwd(), 'assets')
  ]

  for (const name of names) {
    for (const root of roots) {
      const candidate = join(root, name)
      if (existsSync(candidate)) {
        cachedIconPath = candidate
        return candidate
      }
    }
  }

  cachedIconPath = null
  return undefined
}
