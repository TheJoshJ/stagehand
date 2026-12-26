import type { TooltipPayload, TooltipSide } from '@shared/types'

/**
 * Global stylized tooltip controller.
 *
 * Replaces Chromium's native `title` tooltips (and DOM tooltips that would be clipped
 * behind native `WebContentsView`s) with the Stagehand overlay tooltip, rendered by the
 * main process in a transparent, click-through window above every native view.
 *
 * Opt in with rich attributes:
 *   data-tooltip-title, data-tooltip-desc?, data-tooltip-hint?, data-tooltip-keys?, data-tooltip-side?
 *   data-tooltip-focus="off"? (hover only: for controls whose visible text already names them)
 *   data-tooltip-delay? (ms, in place of the usual wait: long for large passive areas such as a chat row,
 *   short where the tooltip is the only name a control has, as in the sidebar)
 * or just use a plain `title` attribute — it is intercepted (moved to `data-st-title`)
 * the moment the element is hovered/focused, so the native tooltip never renders.
 */

const SHOW_DELAY_MS = 260
const WARM_DELAY_MS = 40
const WARM_WINDOW_MS = 350
const TOP_EDGE_PX = 48
const LIVENESS_INTERVAL_MS = 250

const SIDES: ReadonlySet<string> = new Set<TooltipSide>(['top', 'bottom', 'left', 'right'])

type Source = 'pointer' | 'focus'

interface State {
  /** Element currently hovered/focused that owns a tooltip. */
  active: HTMLElement | null
  source: Source
  /** True when the user interacted (click, key, wheel) — stay hidden until re-entry. */
  suppressed: boolean
  visible: boolean
  lastVisibleAt: number
  timer: ReturnType<typeof setTimeout> | null
  liveness: ReturnType<typeof setInterval> | null
}

const state: State = {
  active: null,
  source: 'pointer',
  suppressed: false,
  visible: false,
  lastVisibleAt: 0,
  timer: null,
  liveness: null
}

function bridge(): Window['stagehand']['tooltip'] | undefined {
  return typeof window !== 'undefined' ? window.stagehand?.tooltip : undefined
}

function nonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/**
 * Move a native `title` into `data-st-title` so Chromium never paints its gray tooltip.
 * Returns the (latest) title text, if any.
 */
function interceptTitle(el: HTMLElement): string | undefined {
  const raw = el.getAttribute('title')
  if (raw === null) return nonEmpty(el.getAttribute('data-st-title'))
  el.removeAttribute('title')
  const text = nonEmpty(raw)
  if (!text) {
    el.removeAttribute('data-st-title')
    return undefined
  }
  el.setAttribute('data-st-title', text)
  // Keep an accessible name for icon-only controls that relied on `title` for it.
  if (
    (el.dataset.stAria === '1' || !el.hasAttribute('aria-label')) &&
    !el.hasAttribute('aria-labelledby') &&
    !el.textContent?.trim()
  ) {
    el.setAttribute('aria-label', text)
    el.dataset.stAria = '1'
  }
  return text
}

function hasTooltip(el: HTMLElement): boolean {
  // Always strip a native `title` first (even on rich elements) so Chromium never shows it;
  // a fresh `title` (React prop update) always wins over the stashed copy.
  const plain = el.hasAttribute('title') ? interceptTitle(el) : nonEmpty(el.getAttribute('data-st-title'))
  return Boolean(nonEmpty(el.getAttribute('data-tooltip-title')) || plain)
}

/** Closest ancestor (inclusive) of `target` that owns a tooltip, stopping at <body>. */
function resolveTarget(target: EventTarget | null): HTMLElement | null {
  let node: Node | null = target instanceof Node ? target : null
  while (node && node !== document.body && node !== document.documentElement) {
    // SVG <title> children / SVG nodes are skipped; the owning HTML element handles it.
    if (node instanceof HTMLElement && hasTooltip(node)) return node
    node = node.parentNode
  }
  return null
}

function resolveSide(el: HTMLElement, rect: DOMRect): TooltipSide {
  const explicit = el.getAttribute('data-tooltip-side')
  if (explicit && SIDES.has(explicit)) return explicit as TooltipSide
  if (el.closest('nav[aria-label="Panels and apps"]')) return 'right'
  if (rect.top < TOP_EDGE_PX) return 'bottom'
  return 'top'
}

function buildPayload(el: HTMLElement): TooltipPayload | null {
  const plain = el.hasAttribute('title') ? interceptTitle(el) : nonEmpty(el.getAttribute('data-st-title'))
  const rich = nonEmpty(el.getAttribute('data-tooltip-title'))
  const title = rich ?? plain
  if (!title) return null
  const rect = el.getBoundingClientRect()
  if (!(rect.width > 0 && rect.height > 0)) return null
  return {
    title,
    description: rich ? nonEmpty(el.getAttribute('data-tooltip-desc')) : undefined,
    hint: rich ? nonEmpty(el.getAttribute('data-tooltip-hint')) : undefined,
    keys: rich ? nonEmpty(el.getAttribute('data-tooltip-keys')) : undefined,
    anchor: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
    side: resolveSide(el, rect)
  }
}

function isDockDragging(): boolean {
  return document.documentElement.classList.contains('dock-dragging')
}

function clearTimer(): void {
  if (state.timer !== null) {
    clearTimeout(state.timer)
    state.timer = null
  }
}

function stopLiveness(): void {
  if (state.liveness !== null) {
    clearInterval(state.liveness)
    state.liveness = null
  }
}

function hideVisible(): void {
  stopLiveness()
  if (!state.visible) return
  state.visible = false
  state.lastVisibleAt = performance.now()
  bridge()?.hide()
}

function showActive(): void {
  state.timer = null
  const el = state.active
  if (!el || state.suppressed || !el.isConnected || isDockDragging()) {
    hideVisible()
    return
  }
  const payload = buildPayload(el)
  const api = bridge()
  if (!payload || !api) {
    hideVisible()
    return
  }
  api.show(payload)
  state.visible = true
  state.lastVisibleAt = performance.now()
  if (state.liveness === null) {
    // Catch targets that vanish or get disabled without a mouseout (dialogs closing, etc.).
    state.liveness = setInterval(() => {
      const current = state.active
      if (!current || !current.isConnected || isDockDragging()) deactivate()
    }, LIVENESS_INTERVAL_MS)
  }
}

function activate(el: HTMLElement, source: Source): void {
  if (state.active === el && state.source === source) return
  clearTimer()
  const warm = state.visible || performance.now() - state.lastVisibleAt < WARM_WINDOW_MS
  state.active = el
  state.source = source
  state.suppressed = false
  // While warm the previous tooltip stays up and is swapped in place — no flicker.
  const own = Number(el.getAttribute('data-tooltip-delay'))
  // A slow target must not keep its neighbour's tooltip up while it waits.
  if (own > SHOW_DELAY_MS) hideVisible()
  state.timer = setTimeout(showActive, own || (warm ? WARM_DELAY_MS : SHOW_DELAY_MS))
}

function deactivate(): void {
  clearTimer()
  state.active = null
  state.suppressed = false
  hideVisible()
}

/** Hide but stay "inside" the active target so it doesn't re-show until re-entry. */
function suppress(): void {
  clearTimer()
  if (state.active) state.suppressed = true
  hideVisible()
}

let installs = 0
let teardown: (() => void) | null = null

/**
 * Install the global delegated listeners. Idempotent / ref-counted; returns a disposer.
 */
export function installStagehandTooltips(): () => void {
  if (typeof document === 'undefined' || !bridge()) return () => {}
  installs += 1
  if (installs === 1) teardown = attach()
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    installs -= 1
    if (installs === 0) {
      teardown?.()
      teardown = null
    }
  }
}

function attach(): () => void {
  const root = document.documentElement
  const capture = { capture: true } as const
  const passiveCapture = { capture: true, passive: true } as const

  const onMouseOver = (ev: MouseEvent): void => {
    if (ev.buttons !== 0 || isDockDragging()) {
      suppress()
      return
    }
    const target = resolveTarget(ev.target)
    if (!target) {
      if (state.active) deactivate()
      return
    }
    if (target === state.active) return
    activate(target, 'pointer')
  }

  const onMouseOut = (ev: MouseEvent): void => {
    const active = state.active
    if (!active || state.source !== 'pointer') return
    const next = ev.relatedTarget
    if (next instanceof Node && active.contains(next)) return
    deactivate()
  }

  const onFocusIn = (ev: FocusEvent): void => {
    const el = ev.target
    if (!(el instanceof HTMLElement)) return
    // Only keyboard focus shows a tooltip; mouse clicks focus too and shouldn't.
    let focusVisible = false
    try {
      focusVisible = el.matches(':focus-visible')
    } catch {
      focusVisible = false
    }
    if (!focusVisible || isDockDragging()) return
    const target = resolveTarget(el)
    if (!target || target.dataset.tooltipFocus === 'off') {
      if (state.source === 'focus') deactivate()
      return
    }
    activate(target, 'focus')
  }

  const onFocusOut = (ev: FocusEvent): void => {
    const active = state.active
    if (!active || state.source !== 'focus') return
    const next = ev.relatedTarget
    if (next instanceof Node && active.contains(next)) return
    deactivate()
  }

  const onSuppress = (): void => suppress()
  const onDeactivate = (): void => deactivate()

  // Live-update the visible tooltip if its text changes (e.g. "Lock layout" → "Unlock layout").
  const observer = new MutationObserver((records) => {
    const active = state.active
    if (!active) return
    let touched = false
    for (const r of records) {
      if (r.target !== active) continue
      touched = true
      if (r.attributeName === 'title' && active.hasAttribute('title')) interceptTitle(active)
    }
    if (touched && state.visible && !state.suppressed) showActive()
  })
  observer.observe(root, {
    subtree: true,
    attributes: true,
    attributeFilter: ['title', 'data-tooltip-title', 'data-tooltip-desc', 'data-tooltip-hint', 'data-tooltip-keys', 'data-tooltip-side']
  })

  document.addEventListener('mouseover', onMouseOver, passiveCapture)
  document.addEventListener('mouseout', onMouseOut, passiveCapture)
  document.addEventListener('focusin', onFocusIn, capture)
  document.addEventListener('focusout', onFocusOut, capture)
  document.addEventListener('pointerdown', onSuppress, passiveCapture)
  document.addEventListener('wheel', onSuppress, passiveCapture)
  document.addEventListener('keydown', onSuppress, capture)
  document.addEventListener('dragstart', onDeactivate, capture)
  window.addEventListener('blur', onDeactivate)
  root.addEventListener('mouseleave', onDeactivate)

  return () => {
    observer.disconnect()
    document.removeEventListener('mouseover', onMouseOver, passiveCapture)
    document.removeEventListener('mouseout', onMouseOut, passiveCapture)
    document.removeEventListener('focusin', onFocusIn, capture)
    document.removeEventListener('focusout', onFocusOut, capture)
    document.removeEventListener('pointerdown', onSuppress, passiveCapture)
    document.removeEventListener('wheel', onSuppress, passiveCapture)
    document.removeEventListener('keydown', onSuppress, capture)
    document.removeEventListener('dragstart', onDeactivate, capture)
    window.removeEventListener('blur', onDeactivate)
    root.removeEventListener('mouseleave', onDeactivate)
    deactivate()
  }
}
