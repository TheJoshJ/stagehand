import { isDockPanelId, type DockPanelId } from '@/lib/layout-tree'

/**
 * Which Stagehand window this renderer is: the main window, or a torn-off
 * popout (`?windowId=popout-…&initialPanel=chat`, set by the main process).
 * Read once, synchronously, so providers can branch on their first render.
 */
const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search)

export const windowId: string = params.get('windowId') || 'main'

export const isMainWindow: boolean = windowId === 'main'

const rawInitialPanel = params.get('initialPanel')

/** Panel a freshly torn-off popout window starts with (restored popouts get a whole tree instead). */
export const initialPanelParam: DockPanelId | null = isDockPanelId(rawInitialPanel) ? rawInitialPanel : null
