import type { KeyboardEvent } from 'react'

/** Automatic activation for horizontal tabs and radio groups. */
export function navigateChoices(event: KeyboardEvent<HTMLElement>) {
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
  const current = buttons.findIndex(button => button === document.activeElement)
  if (current === -1) return
  const columns = event.currentTarget.getAttribute('role') === 'radiogroup'
    ? getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').length
    : 0
  let next: number
  switch (event.key) {
    case 'Home': next = 0; break
    case 'End': next = buttons.length - 1; break
    case 'ArrowLeft': next = (current + buttons.length - 1) % buttons.length; break
    case 'ArrowRight': next = (current + 1) % buttons.length; break
    case 'ArrowUp':
    case 'ArrowDown':
      if (!columns) return
      next = Math.max(0, Math.min(buttons.length - 1, current + (event.key === 'ArrowUp' ? -columns : columns)))
      break
    default: return
  }
  event.preventDefault()
  buttons[next].focus()
  buttons[next].click()
}
