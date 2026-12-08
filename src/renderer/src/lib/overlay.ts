import { useEffect } from 'react'

/**
 * Electron's native WebContentsView always paints above the renderer DOM.
 * Any DOM overlay (dialogs, error cards, etc.) must therefore ask the main
 * process to temporarily detach the left-slot view.
 *
 * This is a tiny ref-counted lock: the view is hidden while at least one
 * overlay holds a lock, and restored once every lock is released.
 */

let lockCount = 0
let lastSent: boolean | null = null
let pendingRelease: ReturnType<typeof setTimeout> | null = null

/** Matches the dialog exit animation so the native view never pops in over a fading dialog. */
const RELEASE_DELAY_MS = 170

function sync(): void {
  const active = lockCount > 0
  if (active === lastSent) return
  lastSent = active
  void window.stagehand?.apps.setOverlayActive(active).catch(() => {
    lastSent = null
  })
}

export function acquireOverlayLock(): () => void {
  lockCount += 1
  if (pendingRelease) {
    clearTimeout(pendingRelease)
    pendingRelease = null
  }
  sync()

  let released = false
  return () => {
    if (released) return
    released = true
    lockCount = Math.max(0, lockCount - 1)
    if (lockCount === 0) {
      if (pendingRelease) clearTimeout(pendingRelease)
      pendingRelease = setTimeout(() => {
        pendingRelease = null
        sync()
      }, RELEASE_DELAY_MS)
    } else {
      sync()
    }
  }
}

/** Holds an overlay lock for as long as `active` is true. */
export function useOverlayLock(active: boolean): void {
  useEffect(() => {
    if (!active) return
    return acquireOverlayLock()
  }, [active])
}
