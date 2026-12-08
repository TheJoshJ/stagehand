import { useSyncExternalStore } from 'react'

export type ToastVariant = 'success' | 'error' | 'info'

export interface ToastItem {
  id: number
  variant: ToastVariant
  title: string
  description?: string
  duration: number
}

type Listener = () => void

let toasts: ToastItem[] = []
let nextId = 1
const listeners = new Set<Listener>()
const timers = new Map<number, ReturnType<typeof setTimeout>>()

const MAX_VISIBLE = 4

function emit(): void {
  for (const l of listeners) l()
}

export function dismissToast(id: number): void {
  const timer = timers.get(id)
  if (timer) clearTimeout(timer)
  timers.delete(id)
  const next = toasts.filter((t) => t.id !== id)
  if (next.length !== toasts.length) {
    toasts = next
    emit()
  }
}

function push(variant: ToastVariant, title: string, description?: string, duration?: number): number {
  const id = nextId++
  const item: ToastItem = {
    id,
    variant,
    title,
    description,
    duration: duration ?? (variant === 'error' ? 5200 : 2800)
  }
  toasts = [...toasts, item].slice(-MAX_VISIBLE)
  emit()
  timers.set(
    id,
    setTimeout(() => dismissToast(id), item.duration)
  )
  return id
}

export const toast = {
  success: (title: string, description?: string) => push('success', title, description),
  error: (title: string, description?: string) => push('error', title, description),
  info: (title: string, description?: string) => push('info', title, description)
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useToasts(): ToastItem[] {
  return useSyncExternalStore(subscribe, () => toasts)
}

/** Convenience: report an ActionResult with a success toast or an error toast. */
export function reportResult(
  result: { ok: boolean; error?: string },
  successTitle: string,
  failureTitle: string,
  successDescription?: string
): boolean {
  if (result.ok) {
    toast.success(successTitle, successDescription)
    return true
  }
  toast.error(failureTitle, result.error)
  return false
}
