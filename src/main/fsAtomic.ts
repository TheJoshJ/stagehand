import { renameSync, unlinkSync, writeFileSync, type WriteFileOptions } from 'fs'
import { randomUUID } from 'crypto'

export function writeFileAtomicSync(
  filePath: string,
  data: string | NodeJS.ArrayBufferView,
  options?: WriteFileOptions
): void {
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    writeFileSync(tmpPath, data, options)
    renameSync(tmpPath, filePath)
  } catch (err) {
    try {
      unlinkSync(tmpPath)
    } catch {
      // best-effort temp cleanup
    }
    throw err
  }
}
