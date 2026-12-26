import { normalizeTwitchLogin, parseTwitchLogin } from '@shared/twitch'
import { readStorage, writeStorage } from '@/lib/storage'

/**
 * Immutable split-tree layout engine for the docking workspace.
 *
 * The workspace is a tree of `split` nodes (rows / columns with percentage
 * sizes) whose leaves are `pane` nodes. Every pane holds one or more tabs
 * (dock panels) and shows exactly one of them at a time.
 *
 * Every helper here is pure: it never mutates its input and always returns a
 * normalized tree (no single-child splits, no nested splits running in the
 * same direction as their parent, sizes summing to 100).
 *
 * Panes may be empty (`tabs: []`, `activeTab: null`): closing a pane's last
 * tab keeps the pane in place so the surrounding split spacing survives.
 * Empty panes are only removed explicitly (`closePane`) or when a drag moves
 * a pane's last tab elsewhere.
 */

/**
 * `player` is the built-in embedded Twitch Player and `stats` the Stream Stats
 * telemetry board (both opt-in; never part of the default layout).
 */
export type BuiltinPanelId = 'activity' | 'controls' | 'chat' | 'player' | 'stats' | import('@shared/obs').ObsPanelId
/** A native plugin / website panel, e.g. `app:plugin:nth-tracker`. */
export type AppPanelId = `app:${string}`
/** Placeholder launcher shown while no app/plugin is open yet. */
export type EmptyAppsPanelId = 'apps-empty'
/** Ephemeral viewer card (chatter history) — only docked while a chatter is selected. */
export type ViewerPanelId = 'viewer'
/** Another creator's chat room, e.g. `chat:thersguy` (primary `chat` stays on your own channel). */
export type ChannelChatPanelId = `chat:${string}`
export type DockPanelId = BuiltinPanelId | AppPanelId | EmptyAppsPanelId | ViewerPanelId | ChannelChatPanelId

export type SplitDirection = 'row' | 'col'
export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center'

export interface SplitNode {
  type: 'split'
  id: string
  direction: SplitDirection
  /** Percentages (sum = 100), one per child. */
  sizes: number[]
  children: LayoutNode[]
}

export interface PaneNode {
  type: 'pane'
  id: string
  tabs: DockPanelId[]
  /** `null` only while the pane is empty (`tabs.length === 0`). */
  activeTab: DockPanelId | null
}

export type LayoutNode = SplitNode | PaneNode

export const BUILTIN_PANELS: readonly BuiltinPanelId[] = ['activity', 'controls', 'chat', 'player', 'stats', 'obs', 'obs-scenes', 'obs-audio', 'obs-outputs']

/** The one name of each panel: rail, tabs, palette and menus all read it from here. */
export const BUILTIN_PANEL_LABELS: Record<BuiltinPanelId, string> = {
  activity: 'Activity',
  controls: 'Controls',
  chat: 'Chat',
  player: 'Player',
  stats: 'Stats',
  obs: 'OBS',
  'obs-scenes': 'Scenes',
  'obs-audio': 'Mixer',
  'obs-outputs': 'Outputs'
}

/**
 * Tab ids older builds persisted that are no longer dockable. Plugins is a
 * full-workspace view now, so `parseLayout` migrates its saved tab away.
 */
const RETIRED_PANEL_IDS: ReadonlySet<string> = new Set(['plugins'])

export const LAYOUT_STORAGE_KEY = 'stagehand.layout.v1'
export const LAYOUT_LOCKED_KEY = 'stagehand.layoutLocked'

/** Smallest share (in %) a split child may be resized down to. */
export const MIN_SPLIT_PCT = 12

let idCounter = 0
export function newNodeId(prefix: 'pane' | 'split'): string {
  idCounter += 1
  return `${prefix}-${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function isAppPanel(id: string): id is AppPanelId {
  return id.startsWith('app:') && id.length > 4
}

export function appPanelId(appId: string): AppPanelId {
  return `app:${appId}`
}

export function appIdOf(id: DockPanelId): string | null {
  return isAppPanel(id) ? id.slice(4) : null
}

export function isChannelChatPanel(id: string): id is ChannelChatPanelId {
  if (!id.startsWith('chat:')) return false
  const raw = id.slice(5)
  return parseTwitchLogin(raw) === raw
}

/** `chat:<login>` for a Twitch channel (`#TheRsGuy` / `@thersguy` → `chat:thersguy`). */
export function channelChatPanelId(channel: string): ChannelChatPanelId {
  return `chat:${normalizeTwitchLogin(channel)}`
}

/** Channel login of a creator chat panel, else `null`. */
export function channelOfPanel(id: DockPanelId): string | null {
  return isChannelChatPanel(id) ? id.slice(5) : null
}

export function isDockPanelId(value: unknown): value is DockPanelId {
  if (typeof value !== 'string') return false
  return (
    (BUILTIN_PANELS as readonly string[]).includes(value) ||
    value === 'apps-empty' ||
    value === 'viewer' ||
    isAppPanel(value) ||
    isChannelChatPanel(value)
  )
}

export function createPane(tabs: DockPanelId[], activeTab?: DockPanelId | null): PaneNode {
  return {
    type: 'pane',
    id: newNodeId('pane'),
    tabs,
    activeTab: activeTab && tabs.includes(activeTab) ? activeTab : (tabs[0] ?? null)
  }
}

function createSplit(direction: SplitDirection, children: LayoutNode[], sizes?: number[]): SplitNode {
  return {
    type: 'split',
    id: newNodeId('split'),
    direction,
    sizes: normalizeSizes(sizes ?? children.map(() => 100 / children.length), children.length),
    children
  }
}

export type StarterLayout = 'studio' | 'stream' | 'watch' | 'compact' | 'empty'

export const STARTER_NAMES: Readonly<Record<StarterLayout, string>> = {
  stream: 'Stream desk',
  studio: 'OBS Studio',
  watch: 'Watch along',
  compact: 'Portrait',
  empty: 'Empty layout'
}

/** Same splits holding the same tabs; sizes, ids and which tab is in front do not count. */
export function sameStructure(a: LayoutNode, b: LayoutNode): boolean {
  if (a.type === 'pane') {
    return b.type === 'pane' && a.tabs.length === b.tabs.length && a.tabs.every((tab, i) => tab === b.tabs[i])
  }
  return (
    b.type === 'split' &&
    a.direction === b.direction &&
    a.children.length === b.children.length &&
    a.children.every((child, i) => sameStructure(child, b.children[i]))
  )
}

export type CurrentLayout =
  | { kind: 'saved'; id: string; name: string }
  | { kind: 'starter'; name: string }
  | { kind: 'custom'; name: string }

/** Which saved or starter layout the workspace matches. The passing viewer card is ignored, as it is when saving. */
export function identifyLayout(tree: LayoutNode, presets: readonly LayoutPreset[]): CurrentLayout {
  const current = stripViewerPanel(tree)
  const saved = presets.find((p) => sameStructure(p.tree, current))
  if (saved) return { kind: 'saved', id: saved.id, name: saved.name }
  const starter = (Object.keys(STARTER_NAMES) as StarterLayout[]).find((id) => sameStructure(createStarterLayout(id), current))
  return starter ? { kind: 'starter', name: STARTER_NAMES[starter] } : { kind: 'custom', name: 'Custom' }
}

export function createStarterLayout(layout: StarterLayout): LayoutNode {
  switch (layout) {
    case 'studio':
      return createSplit('row', [createPane(['obs']), createSplit('col', [createPane(['controls','stats']), createPane(['activity'])], [33,67]), createPane(['chat'])], [44,28,28])
    case 'stream':
      return createSplit('row', [
        createPane(['controls']),
        createSplit('col', [createPane(['stats']), createPane(['activity'])], [31, 69]),
        createPane(['chat'])
      ], [38, 30, 32])
    case 'watch':
      return createSplit('row', [createPane(['player']), createPane(['chat'])], [68, 32])
    case 'compact':
      return createSplit('col', [
        createPane(['player']),
        createPane(['activity', 'controls', 'stats'], 'activity'),
        createPane(['chat'])
      ], [35, 23, 42])
    case 'empty':
      return createPane([])
  }
}

export function createDefaultLayout(initialAppId?: string | null): LayoutNode {
  return createSplit(
    'row',
    [
      createPane([initialAppId ? appPanelId(initialAppId) : 'apps-empty']),
      createPane(['activity', 'controls'], 'activity'),
      createPane(['chat'])
    ],
    [44, 28, 28]
  )
}

export function listPanes(node: LayoutNode): PaneNode[] {
  if (node.type === 'pane') return [node]
  return node.children.flatMap(listPanes)
}

export function listPanels(node: LayoutNode): DockPanelId[] {
  return listPanes(node).flatMap((p) => p.tabs)
}

/** The active tab of every non-empty pane (what is actually on screen). */
export function visiblePanels(node: LayoutNode): DockPanelId[] {
  return listPanes(node).flatMap((p) => (p.activeTab ? [p.activeTab] : []))
}

export function findPane(node: LayoutNode, paneId: string): PaneNode | null {
  return listPanes(node).find((p) => p.id === paneId) ?? null
}

export function findPaneWithPanel(node: LayoutNode, panelId: DockPanelId): PaneNode | null {
  return listPanes(node).find((p) => p.tabs.includes(panelId)) ?? null
}

function findSplit(node: LayoutNode, splitId: string): SplitNode | null {
  if (node.type === 'pane') return null
  if (node.id === splitId) return node
  for (const child of node.children) {
    const hit = findSplit(child, splitId)
    if (hit) return hit
  }
  return null
}

function mapNode(node: LayoutNode, fn: (n: LayoutNode) => LayoutNode): LayoutNode {
  const mapped = fn(node)
  if (mapped !== node || mapped.type === 'pane') return mapped
  let changed = false
  const children = mapped.children.map((c) => {
    const next = mapNode(c, fn)
    if (next !== c) changed = true
    return next
  })
  return changed ? { ...mapped, children } : mapped
}

function updatePane(tree: LayoutNode, paneId: string, fn: (p: PaneNode) => PaneNode): LayoutNode {
  return mapNode(tree, (n) => (n.type === 'pane' && n.id === paneId ? fn(n) : n))
}

/** Removes a tab from one pane, picking a neighbouring tab as the new active one. May leave the pane empty. */
function removeTab(tree: LayoutNode, paneId: string, panelId: DockPanelId): LayoutNode {
  return updatePane(tree, paneId, (p) => {
    const idx = p.tabs.indexOf(panelId)
    if (idx === -1) return p
    const tabs = p.tabs.filter((t) => t !== panelId)
    const activeTab = p.activeTab === panelId || p.activeTab === null ? (tabs[Math.max(0, idx - 1)] ?? null) : p.activeTab
    return { ...p, tabs, activeTab }
  })
}

/**
 * Removes exactly one pane from the tree: its parent split drops the child and
 * renormalizes the remaining siblings' sizes to 100, and a split left with a
 * single child collapses into that child. Other (empty) panes are untouched.
 * Returns `null` when the removed pane was the whole tree.
 */
function removePaneNode(node: LayoutNode, paneId: string): LayoutNode | null {
  if (node.type === 'pane') return node.id === paneId ? null : node
  const children: LayoutNode[] = []
  const sizes: number[] = []
  let changed = false
  node.children.forEach((child, i) => {
    const next = removePaneNode(child, paneId)
    if (next !== child) changed = true
    if (!next) return
    children.push(next)
    sizes.push(node.sizes[i])
  })
  if (!changed) return node
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  return { ...node, children, sizes: normalizeSizes(sizes, children.length) }
}

/** Wraps the target pane in a new split; normalization later flattens it into a same-direction parent. */
function splitPane(tree: LayoutNode, paneId: string, newPane: PaneNode, zone: Exclude<DropZone, 'center'>): LayoutNode {
  const direction: SplitDirection = zone === 'left' || zone === 'right' ? 'row' : 'col'
  const before = zone === 'left' || zone === 'top'
  return mapNode(tree, (n) =>
    n.type === 'pane' && n.id === paneId
      ? createSplit(direction, before ? [newPane, n] : [n, newPane], [50, 50])
      : n
  )
}

function addColumn(tree: LayoutNode, newPane: PaneNode, side: 'start' | 'end', pct: number): LayoutNode {
  if (tree.type === 'split' && tree.direction === 'row') {
    const scale = (100 - pct) / 100
    const scaled = tree.sizes.map((s) => s * scale)
    return side === 'start'
      ? { ...tree, children: [newPane, ...tree.children], sizes: [pct, ...scaled] }
      : { ...tree, children: [...tree.children, newPane], sizes: [...scaled, pct] }
  }
  return side === 'start'
    ? createSplit('row', [newPane, tree], [pct, 100 - pct])
    : createSplit('row', [tree, newPane], [100 - pct, pct])
}

function addRow(tree: LayoutNode, newPane: PaneNode, side: 'start' | 'end', pct: number): LayoutNode {
  if (tree.type === 'split' && tree.direction === 'col') {
    const scale = (100 - pct) / 100
    const scaled = tree.sizes.map((s) => s * scale)
    return side === 'start'
      ? { ...tree, children: [newPane, ...tree.children], sizes: [pct, ...scaled] }
      : { ...tree, children: [...tree.children, newPane], sizes: [...scaled, pct] }
  }
  return side === 'start'
    ? createSplit('col', [newPane, tree], [pct, 100 - pct])
    : createSplit('col', [tree, newPane], [100 - pct, pct])
}

function normalizeSizes(sizes: number[], count: number): number[] {
  if (count <= 0) return []
  const valid = sizes.length === count && sizes.every((s) => Number.isFinite(s) && s > 0)
  const base = valid ? sizes : Array.from({ length: count }, () => 1)
  const total = base.reduce((a, b) => a + b, 0)
  return base.map((s) => (s / total) * 100)
}

/**
 * Collapses single-child splits, flattens nested splits that run in the same
 * direction as their parent and renormalizes sizes. Empty panes are kept (as
 * `tabs: []`, `activeTab: null`) so closing a last tab never shifts the layout.
 * Returns `null` only for a split with no children at all.
 */
export function normalizeLayout(node: LayoutNode): LayoutNode | null {
  if (node.type === 'pane') {
    const tabs = Array.from(new Set(node.tabs))
    if (tabs.length === 0) {
      return node.tabs.length === 0 && node.activeTab === null ? node : { ...node, tabs: [], activeTab: null }
    }
    const activeTab = node.activeTab && tabs.includes(node.activeTab) ? node.activeTab : tabs[0]
    if (tabs.length === node.tabs.length && activeTab === node.activeTab) return node
    return { ...node, tabs, activeTab }
  }

  const sizes = normalizeSizes(node.sizes, node.children.length)
  const children: LayoutNode[] = []
  const nextSizes: number[] = []
  node.children.forEach((child, i) => {
    const normalized = normalizeLayout(child)
    if (!normalized) return
    if (normalized.type === 'split' && normalized.direction === node.direction) {
      // Flatten: splice grandchildren in, scaled by the child's share.
      normalized.children.forEach((grand, j) => {
        children.push(grand)
        nextSizes.push((sizes[i] * normalized.sizes[j]) / 100)
      })
    } else {
      children.push(normalized)
      nextSizes.push(sizes[i])
    }
  })

  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  return { ...node, children, sizes: normalizeSizes(nextSizes, children.length) }
}

function minPctFor(count: number): number {
  return Math.min(MIN_SPLIT_PCT, 50 / Math.max(1, count))
}

/** Returns sizes with `deltaPct` moved across divider `dividerIndex` (unclamped; `resizeSplit` clamps). */
export function shiftDivider(sizes: number[], dividerIndex: number, deltaPct: number): number[] {
  const next = [...sizes]
  if (dividerIndex < 0 || dividerIndex >= sizes.length - 1) return next
  next[dividerIndex] += deltaPct
  next[dividerIndex + 1] -= deltaPct
  return next
}

/**
 * Resizes the two children around `dividerIndex` of split `splitId`.
 * Their combined share is preserved and each side keeps at least the minimum share.
 */
export function resizeSplit(
  tree: LayoutNode,
  splitId: string,
  dividerIndex: number,
  nextSizes: number[]
): LayoutNode {
  const split = findSplit(tree, splitId)
  if (!split) return tree
  const i = dividerIndex
  if (i < 0 || i >= split.children.length - 1 || nextSizes.length !== split.children.length) return tree
  const pair = split.sizes[i] + split.sizes[i + 1]
  const min = minPctFor(split.children.length)
  if (pair < min * 2) return tree
  const wanted = Number.isFinite(nextSizes[i]) ? nextSizes[i] : split.sizes[i]
  const a = Math.min(pair - min, Math.max(min, wanted))
  if (Math.abs(a - split.sizes[i]) < 0.01) return tree
  const sizes = [...split.sizes]
  sizes[i] = a
  sizes[i + 1] = pair - a
  return mapNode(tree, (n) => (n.type === 'split' && n.id === splitId ? { ...n, sizes } : n))
}

/** Reorders a tab within its pane (`toIndex` is the final index). */
export function reorderTab(tree: LayoutNode, paneId: string, fromIndex: number, toIndex: number): LayoutNode {
  const pane = findPane(tree, paneId)
  if (!pane) return tree
  const from = fromIndex
  const to = Math.max(0, Math.min(pane.tabs.length - 1, toIndex))
  if (from < 0 || from >= pane.tabs.length) return tree
  const panel = pane.tabs[from]
  if (from === to) {
    return pane.activeTab === panel ? tree : updatePane(tree, paneId, (p) => ({ ...p, activeTab: panel }))
  }
  return updatePane(tree, paneId, (p) => {
    const tabs = [...p.tabs]
    tabs.splice(from, 1)
    tabs.splice(to, 0, panel)
    return { ...p, tabs, activeTab: panel }
  })
}

export function activateTab(tree: LayoutNode, paneId: string, panelId: DockPanelId): LayoutNode {
  const pane = findPane(tree, paneId)
  if (!pane || !pane.tabs.includes(panelId) || pane.activeTab === panelId) return tree
  return updatePane(tree, paneId, (p) => ({ ...p, activeTab: panelId }))
}

/**
 * Moves `panelId` (or inserts it, when it is not in the tree yet, e.g. dragged
 * fresh from the rail) next to / into `targetPaneId`.
 *
 * - `center` adds it as a tab of the target pane (optionally at `index`, an
 *   insertion index in the target's tab list) and activates it.
 * - `left` / `right` split horizontally, `top` / `bottom` split vertically.
 */
export function moveOrInsertPanel(
  tree: LayoutNode,
  panelId: DockPanelId,
  targetPaneId: string,
  zone: DropZone,
  index?: number
): LayoutNode {
  const target = findPane(tree, targetPaneId)
  if (!target) return tree
  const source = findPaneWithPanel(tree, panelId)

  if (source && source.id === target.id) {
    if (zone === 'center') {
      const from = source.tabs.indexOf(panelId)
      if (index === undefined) return activateTab(tree, source.id, panelId)
      const to = index > from ? index - 1 : index
      return reorderTab(tree, source.id, from, to)
    }
    // Splitting a pane with its own only tab would be a no-op.
    if (source.tabs.length === 1) return tree
  }

  let next = source ? removeTab(tree, source.id, panelId) : tree
  // Dragging a pane's last tab elsewhere removes that (now empty) pane rather
  // than leaving a ghost slot behind. Pre-existing empty panes are kept.
  const dropSource = source !== null && source.id !== target.id && source.tabs.length === 1

  if (zone === 'center') {
    next = updatePane(next, target.id, (p) => {
      // A real app replaces the empty-apps launcher it was dropped onto.
      const dropEmpty = isAppPanel(panelId)
      let insertAt = index ?? p.tabs.length
      const tabs: DockPanelId[] = []
      p.tabs.forEach((t, i) => {
        if (dropEmpty && t === 'apps-empty') {
          if (i < insertAt) insertAt -= 1
          return
        }
        tabs.push(t)
      })
      insertAt = Math.max(0, Math.min(tabs.length, insertAt))
      tabs.splice(insertAt, 0, panelId)
      return { ...p, tabs, activeTab: panelId }
    })
  } else {
    next = splitPane(next, target.id, createPane([panelId]), zone)
  }

  if (dropSource && source) next = removePaneNode(next, source.id) ?? next

  return normalizeLayout(next) ?? tree
}

export type RootEdge = 'left' | 'right' | 'top' | 'bottom'

/** Share (in %) a panel docked against an outer workspace edge starts with. */
const ROOT_EDGE_PCT = 25

function isSoloPane(node: LayoutNode | undefined, panelId: DockPanelId): boolean {
  return node?.type === 'pane' && node.tabs.length === 1 && node.tabs[0] === panelId
}

/**
 * Moves `panelId` (or inserts it, when it is not docked yet) against an outer
 * edge of the whole workspace: `left` / `right` create a full-height column,
 * `top` / `bottom` a full-width row, spanning past any nested splits.
 *
 * Returns the same `tree` when the panel already sits alone in a pane that
 * spans that exact edge (a no-op drop).
 */
export function moveOrInsertAtRootEdge(tree: LayoutNode, panelId: DockPanelId, edge: RootEdge): LayoutNode {
  if (isSoloPane(tree, panelId)) return tree
  if (tree.type === 'split') {
    const first = tree.children[0]
    const last = tree.children[tree.children.length - 1]
    if (tree.direction === 'row') {
      if (edge === 'left' && isSoloPane(first, panelId)) return tree
      if (edge === 'right' && isSoloPane(last, panelId)) return tree
    } else {
      if (edge === 'top' && isSoloPane(first, panelId)) return tree
      if (edge === 'bottom' && isSoloPane(last, panelId)) return tree
    }
  }

  const source = findPaneWithPanel(tree, panelId)
  let next: LayoutNode = tree
  if (source) {
    next = removeTab(next, source.id, panelId)
    // Drop the source pane it leaves empty; pre-existing empty panes are kept.
    if (source.tabs.length === 1) {
      const pruned = removePaneNode(next, source.id)
      if (!pruned) return tree
      next = pruned
    }
  }

  const newPane = createPane([panelId])
  const side = edge === 'left' || edge === 'top' ? 'start' : 'end'
  next =
    edge === 'left' || edge === 'right'
      ? addColumn(next, newPane, side, ROOT_EDGE_PCT)
      : addRow(next, newPane, side, ROOT_EDGE_PCT)

  return normalizeLayout(next) ?? tree
}

/**
 * Removes a tab. When it was the pane's last tab the pane stays in place as an
 * empty slot (split sizes untouched); use `closePane` to remove the slot.
 */
export function closePanel(tree: LayoutNode, paneId: string, panelId: DockPanelId): LayoutNode {
  const pane = findPane(tree, paneId)
  if (!pane || !pane.tabs.includes(panelId)) return tree
  return normalizeLayout(removeTab(tree, paneId, panelId)) ?? tree
}

/**
 * Removes a whole pane (and any tabs it still holds), collapsing / renormalizing
 * its parent split. Refuses to remove the workspace's last pane.
 */
export function closePane(tree: LayoutNode, paneId: string): LayoutNode {
  if (!findPane(tree, paneId) || listPanes(tree).length <= 1) return tree
  const next = removePaneNode(tree, paneId)
  return (next && normalizeLayout(next)) ?? tree
}

export function closePanelEverywhere(tree: LayoutNode, panelId: DockPanelId): LayoutNode {
  const pane = findPaneWithPanel(tree, panelId)
  return pane ? closePanel(tree, pane.id, panelId) : tree
}

/**
 * Removes `panelId` so it can be handed to another window (tear-off / cross-window dock).
 *
 * Unlike `closePanel`, a pane emptied this way is removed so its siblings take
 * the space (no ghost slot). When that pane was the whole tree the result is
 * `tree: null`: a popout window closes itself, the main window falls back to a
 * single empty pane.
 */
export function detachPanelForTransfer(
  tree: LayoutNode,
  panelId: DockPanelId
): { tree: LayoutNode | null; removed: boolean } {
  const pane = findPaneWithPanel(tree, panelId)
  if (!pane) return { tree, removed: false }
  const next = removeTab(tree, pane.id, panelId)
  if (pane.tabs.length > 1) return { tree: normalizeLayout(next) ?? next, removed: true }
  if (listPanes(tree).length <= 1) return { tree: null, removed: true }
  const pruned = removePaneNode(next, pane.id)
  return { tree: pruned ? (normalizeLayout(pruned) ?? pruned) : null, removed: true }
}

function firstPaneWhere(tree: LayoutNode, pred: (p: PaneNode) => boolean): PaneNode | null {
  return listPanes(tree).find(pred) ?? null
}

function addTabTo(tree: LayoutNode, paneId: string, panelId: DockPanelId): LayoutNode {
  return updatePane(tree, paneId, (p) => ({ ...p, tabs: [...p.tabs, panelId], activeTab: panelId }))
}

/**
 * Focuses `panelId` if it is already docked. Otherwise places it sensibly:
 * into the first empty pane (a slot whose last tab was closed), else apps
 * (and the Twitch Player) replace the empty-apps launcher, join a pane that
 * already hosts apps, or open a new column on the left. Stream Stats joins the
 * Activity / Controls utility pane, else splits off beside Chat (never into it).
 */
export function openOrFocusPanel(tree: LayoutNode, panelId: DockPanelId): LayoutNode {
  if (panelId === 'viewer') return openViewerPanel(tree)
  const existing = findPaneWithPanel(tree, panelId)
  if (existing) return activateTab(tree, existing.id, panelId)

  const emptyPane = firstPaneWhere(tree, (p) => p.tabs.length === 0)
  let next: LayoutNode
  if (emptyPane) {
    next = updatePane(tree, emptyPane.id, (p) => ({ ...p, tabs: [panelId], activeTab: panelId }))
  } else if (isAppPanel(panelId) || panelId.startsWith('obs')) {
    const empty = findPaneWithPanel(tree, 'apps-empty')
    const host = firstPaneWhere(tree, (p) => p.tabs.some(isAppPanel))
    if (empty) {
      next = updatePane(tree, empty.id, (p) => ({
        ...p,
        tabs: p.tabs.map((t) => (t === 'apps-empty' ? panelId : t)),
        activeTab: panelId
      }))
    } else if (host) {
      next = addTabTo(tree, host.id, panelId)
    } else {
      next = addColumn(tree, createPane([panelId]), 'start', 40)
    }
  } else if (panelId === 'apps-empty') {
    next = addColumn(tree, createPane([panelId]), 'start', 40)
  } else if (panelId === 'player') {
    // The player takes the main stage: it replaces the empty-apps launcher, joins
    // a pane that already hosts apps, or opens a new primary column on the left.
    // It never lands in Chat's pane, so chat tabs opened alongside stay visible.
    const empty = findPaneWithPanel(tree, 'apps-empty')
    const host = firstPaneWhere(tree, (p) => p.tabs.some(isAppPanel))
    if (empty) {
      next = updatePane(tree, empty.id, (p) => ({
        ...p,
        tabs: p.tabs.map((t) => (t === 'apps-empty' ? panelId : t)),
        activeTab: panelId
      }))
    } else if (host) {
      next = addTabTo(tree, host.id, panelId)
    } else {
      next = addColumn(tree, createPane([panelId]), 'start', 40)
    }
  } else if (panelId === 'activity' || panelId === 'controls') {
    const sibling = findPaneWithPanel(tree, panelId === 'activity' ? 'controls' : 'activity')
    const chatPane = findPaneWithPanel(tree, 'chat')
    if (sibling) next = addTabTo(tree, sibling.id, panelId)
    else if (chatPane) next = splitPane(tree, chatPane.id, createPane([panelId]), 'left')
    else next = addColumn(tree, createPane([panelId]), 'end', 30)
  } else if (panelId === 'stats') {
    // Stats is a utility board: it joins the Activity / Controls pane when one is
    // docked, otherwise stacks above Chat in its column (Chat stays visible).
    const utility = firstPaneWhere(tree, (p) => p.tabs.includes('activity') || p.tabs.includes('controls'))
    const chatPane = findPaneWithPanel(tree, 'chat')
    if (utility) next = addTabTo(tree, utility.id, panelId)
    else if (chatPane) next = splitPane(tree, chatPane.id, createPane([panelId]), 'top')
    else next = addColumn(tree, createPane([panelId]), 'end', 28)
  } else if (isChannelChatPanel(panelId)) {
    // Creator chats join a pane that already hosts chat (primary or another creator).
    const host =
      findPaneWithPanel(tree, 'chat') ?? firstPaneWhere(tree, (p) => p.tabs.some((t) => isChannelChatPanel(t)))
    next = host ? addTabTo(tree, host.id, panelId) : addColumn(tree, createPane([panelId]), 'end', 28)
  } else {
    next = addColumn(tree, createPane([panelId]), 'end', 28)
  }
  return normalizeLayout(next) ?? tree
}

/** Narrowest pane that still reads well. Dragging a divider may go below it. */
export const READABLE_PANE_PX = 280

/** Width a tree needs for every pane to be readable. */
function readableWidth(node: LayoutNode): number {
  if (node.type === 'pane') return READABLE_PANE_PX
  const widths = node.children.map(readableWidth)
  return node.direction === 'row' ? widths.reduce((a, b) => a + b, 0) : Math.max(...widths)
}

/** Widens the panes that would be too narrow in `width` px, taking the room from the wider ones. */
function widenNarrowPanes(node: LayoutNode, width: number): LayoutNode {
  if (node.type === 'pane') return node
  if (node.direction === 'col') return { ...node, children: node.children.map((c) => widenNarrowPanes(c, width)) }
  const needs = node.children.map(readableWidth)
  const px = node.sizes.map((s) => (s / 100) * width)
  const held = new Set<number>()
  for (;;) {
    const short = px.findIndex((w, i) => !held.has(i) && w < needs[i] - 0.5)
    if (short < 0) break
    held.add(short)
    const taken = [...held].reduce((sum, i) => sum + needs[i], 0)
    const free = node.sizes.reduce((sum, s, i) => (held.has(i) ? sum : sum + s), 0)
    node.sizes.forEach((s, i) => (px[i] = held.has(i) ? needs[i] : (s / free) * (width - taken)))
  }
  return {
    ...node,
    sizes: held.size ? px.map((w) => (w / width) * 100) : node.sizes,
    children: node.children.map((c, i) => widenNarrowPanes(c, px[i]))
  }
}

function widestPane(node: LayoutNode, width: number): { pane: PaneNode; width: number } {
  if (node.type === 'pane') return { pane: node, width }
  return node.children
    .map((c, i) => widestPane(c, node.direction === 'row' ? (width * node.sizes[i]) / 100 : width))
    .reduce((best, c) => (c.width > best.width ? c : best))
}

/**
 * `openOrFocusPanel` for a workspace `width` px wide: a panel only gets a column
 * of its own while every column stays readable. Otherwise it opens as a tab in
 * the pane used last, or in the widest one.
 */
export function openPanelInWidth(
  tree: LayoutNode,
  panelId: DockPanelId,
  { width, lastPaneId }: { width: number; lastPaneId?: string | null }
): LayoutNode {
  const next = openOrFocusPanel(tree, panelId)
  if (listPanes(next).length <= listPanes(tree).length) return next
  const needed = readableWidth(next)
  if (needed <= width) return widenNarrowPanes(next, width)
  // Stacking adds no column, so it is no worse than before.
  if (needed <= readableWidth(tree)) return next
  const host = (lastPaneId && findPane(tree, lastPaneId)) || widestPane(tree, width).pane
  return normalizeLayout(addTabTo(tree, host.id, panelId)) ?? tree
}

/**
 * Opens / focuses the ephemeral viewer card. If it is already docked it stays
 * where the user put it and is just activated; otherwise it joins Chat's pane
 * as a new tab (falling back to the rightmost pane when Chat is closed).
 */
export function openViewerPanel(tree: LayoutNode): LayoutNode {
  const existing = findPaneWithPanel(tree, 'viewer')
  if (existing) return activateTab(tree, existing.id, 'viewer')
  const panes = listPanes(tree)
  const host = findPaneWithPanel(tree, 'chat') ?? panes[panes.length - 1] ?? null
  if (!host) return tree
  return normalizeLayout(addTabTo(tree, host.id, 'viewer')) ?? tree
}

/**
 * Removes the ephemeral viewer tab (e.g. on restore, when no chatter is
 * selected). A pane that only held the viewer is removed too, unless it is the
 * workspace's only pane.
 */
export function stripViewerPanel(tree: LayoutNode): LayoutNode {
  const pane = findPaneWithPanel(tree, 'viewer')
  if (!pane) return tree
  let next = removeTab(tree, pane.id, 'viewer')
  if (pane.tabs.length === 1 && listPanes(tree).length > 1) next = removePaneNode(next, pane.id) ?? next
  return normalizeLayout(next) ?? createDefaultLayout(null)
}

/**
 * Drops `app:*` tabs whose app no longer exists. A pane emptied this way stays
 * in place as an empty slot so the layout keeps its shape.
 */
export function pruneMissingApps(tree: LayoutNode, validAppIds: Set<string>): LayoutNode {
  const isStale = (t: DockPanelId) => isAppPanel(t) && !validAppIds.has(t.slice(4))
  if (!listPanes(tree).some((p) => p.tabs.some(isStale))) return tree

  const next = mapNode(tree, (n) => {
    if (n.type !== 'pane' || !n.tabs.some(isStale)) return n
    const tabs = n.tabs.filter((t) => !isStale(t))
    const activeTab = n.activeTab && tabs.includes(n.activeTab) ? n.activeTab : (tabs[0] ?? null)
    return { ...n, tabs, activeTab }
  })
  return normalizeLayout(next) ?? createDefaultLayout(null)
}

const MAX_DEPTH = 12

/**
 * Resolves panes that held nothing but a retired tab (see `RETIRED_PANEL_IDS`).
 * The Plugins tab used to take over the apps launcher's slot, so the first such
 * pane becomes the launcher again when nothing else hosts apps; the rest are
 * removed so no ghost slots are left behind.
 */
function resolveRetiredPanes(tree: LayoutNode, paneIds: string[]): LayoutNode | null {
  if (paneIds.length === 0) return tree
  let next: LayoutNode | null = tree
  let drop = paneIds
  const hostsApps = listPanels(tree).some((t) => isAppPanel(t) || t === 'apps-empty')
  if (!hostsApps) {
    next = updatePane(tree, paneIds[0], (p) => ({ ...p, tabs: ['apps-empty'], activeTab: 'apps-empty' }))
    drop = paneIds.slice(1)
  }
  for (const id of drop) {
    if (!next) break
    next = removePaneNode(next, id)
  }
  return next
}

/**
 * Validates untrusted (persisted) data into a normalized layout, or `null`.
 * Also migrates layouts saved by older builds (retired tabs are dropped).
 */
export function parseLayout(raw: unknown): LayoutNode | null {
  const seenPanels = new Set<string>()
  const seenIds = new Set<string>()
  /** Panes left empty only because their tabs were retired. */
  const retiredPanes: string[] = []

  const uniqueId = (id: unknown, prefix: 'pane' | 'split'): string => {
    const ok = typeof id === 'string' && id.length > 0 && id.length < 80 && !seenIds.has(id)
    const out = ok ? (id as string) : newNodeId(prefix)
    seenIds.add(out)
    return out
  }

  const visit = (value: unknown, depth: number): LayoutNode | null => {
    if (depth > MAX_DEPTH || !value || typeof value !== 'object') return null
    const v = value as Record<string, unknown>
    if (v.type === 'pane') {
      if (!Array.isArray(v.tabs)) return null
      const tabs: DockPanelId[] = []
      let hadRetired = false
      const migrate = (id: unknown) => id === 'app:plugin:obs-controls' ? 'obs' : id
      for (const t of v.tabs.map(migrate)) {
        if (typeof t === 'string' && RETIRED_PANEL_IDS.has(t)) hadRetired = true
        else if (isDockPanelId(t) && !seenPanels.has(t)) {
          seenPanels.add(t)
          tabs.push(t)
        }
      }
      // Empty panes are valid: they keep a slot's split proportions across restarts.
      const active = migrate(v.activeTab)
      const activeTab = isDockPanelId(active) && tabs.includes(active) ? active : (tabs[0] ?? null)
      const id = uniqueId(v.id, 'pane')
      if (hadRetired && tabs.length === 0) retiredPanes.push(id)
      return { type: 'pane', id, tabs, activeTab }
    }
    if (v.type === 'split') {
      if ((v.direction !== 'row' && v.direction !== 'col') || !Array.isArray(v.children)) return null
      const rawSizes = Array.isArray(v.sizes) ? v.sizes : []
      const children: LayoutNode[] = []
      const sizes: number[] = []
      v.children.forEach((c, i) => {
        const child = visit(c, depth + 1)
        if (!child) return
        children.push(child)
        const s = rawSizes[i]
        sizes.push(typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : NaN)
      })
      if (children.length === 0) return null
      return {
        type: 'split',
        id: uniqueId(v.id, 'split'),
        direction: v.direction,
        sizes: normalizeSizes(sizes, children.length),
        children
      }
    }
    return null
  }

  const parsed = visit(raw, 0)
  const tree = parsed ? resolveRetiredPanes(parsed, retiredPanes) : null
  return tree ? normalizeLayout(tree) : null
}

export function loadLayout(): LayoutNode | null {
  try {
    const raw = readStorage(LAYOUT_STORAGE_KEY)
    const tree = raw ? parseLayout(JSON.parse(raw)) : null
    // No chatter is ever selected at startup, so never restore an empty viewer tab.
    return tree ? stripViewerPanel(tree) : null
  } catch {
    return null
  }
}

export function saveLayout(tree: LayoutNode): void {
  writeStorage(LAYOUT_STORAGE_KEY, JSON.stringify(tree))
}

export function loadLayoutLocked(): boolean {
  return readStorage(LAYOUT_LOCKED_KEY) === '1'
}

export function saveLayoutLocked(locked: boolean): void {
  writeStorage(LAYOUT_LOCKED_KEY, locked ? '1' : '0')
}

export interface LayoutPreset {
  id: string
  name: string
  tree: LayoutNode
}

export const LAYOUT_PRESETS_STORAGE_KEY = 'stagehand.layoutPresets.v1'
export const MAX_LAYOUT_PRESETS = 12
export const MAX_PRESET_NAME = 28

export function loadLayoutPresets(): LayoutPreset[] {
  try {
    const raw = readStorage(LAYOUT_PRESETS_STORAGE_KEY)
    const list: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(list)) return []
    const out: LayoutPreset[] = []
    const ids = new Set<string>()
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const v = item as Record<string, unknown>
      const name = typeof v.name === 'string' ? v.name.trim().slice(0, MAX_PRESET_NAME) : ''
      const id = typeof v.id === 'string' && v.id && !ids.has(v.id) ? v.id : `preset-${Math.random().toString(36).slice(2, 10)}`
      const tree = parseLayout(v.tree)
      if (!name || !tree) continue
      ids.add(id)
      out.push({ id, name, tree: stripViewerPanel(tree) })
      if (out.length >= MAX_LAYOUT_PRESETS) break
    }
    return out
  } catch {
    return []
  }
}

export function saveLayoutPresets(presets: LayoutPreset[]): void {
  writeStorage(LAYOUT_PRESETS_STORAGE_KEY, JSON.stringify(presets))
}
