import { describe, expect, it } from 'vitest'
import {
  closePane,
  closePanel,
  createDefaultLayout,
  createPane,
  findPaneWithPanel,
  listPanes,
  moveOrInsertAtRootEdge,
  moveOrInsertPanel,
  openOrFocusPanel,
  parseLayout,
  resizeSplit,
  stripViewerPanel,
  type SplitNode
} from './layout-tree'

describe('layout-tree', () => {
  it('preserves split proportions when closing the last tab of a pane', () => {
    let tree = createDefaultLayout('plugin:nth-tracker')
    const leftPane = findPaneWithPanel(tree, 'app:plugin:nth-tracker')!
    tree = moveOrInsertPanel(tree, 'app:plugin:govee-lights', leftPane.id, 'bottom')

    // Resize the vertical split to 60 / 40
    const root = tree as SplitNode
    const vSplit = root.children[0] as SplitNode
    expect(vSplit.type).toBe('split')
    expect(vSplit.direction).toBe('col')
    tree = resizeSplit(tree, vSplit.id, 0, [60, 40])

    const nthPane = findPaneWithPanel(tree, 'app:plugin:nth-tracker')!
    tree = closePanel(tree, nthPane.id, 'app:plugin:nth-tracker')

    const updatedVSplit = (tree as SplitNode).children[0] as SplitNode
    expect(updatedVSplit.type).toBe('split')
    expect(updatedVSplit.sizes[0]).toBeCloseTo(60, 5)
    expect(updatedVSplit.sizes[1]).toBeCloseTo(40, 5)
    expect(updatedVSplit.children[0].type).toBe('pane')
    if (updatedVSplit.children[0].type === 'pane') {
      expect(updatedVSplit.children[0].tabs).toEqual([])
      expect(updatedVSplit.children[0].activeTab).toBeNull()
    }
  })

  it('fills an existing empty pane when opening a plugin', () => {
    let tree = createDefaultLayout('plugin:nth-tracker')
    const leftPane = findPaneWithPanel(tree, 'app:plugin:nth-tracker')!
    tree = closePanel(tree, leftPane.id, 'app:plugin:nth-tracker')
    expect(listPanes(tree)[0].tabs).toEqual([])

    tree = openOrFocusPanel(tree, 'app:plugin:govee-lights')
    expect(listPanes(tree)[0].tabs).toEqual(['app:plugin:govee-lights'])
    expect(listPanes(tree)[0].activeTab).toBe('app:plugin:govee-lights')
  })

  it('closePane removes only the targeted pane without touching unrelated empty panes', () => {
    let tree = createDefaultLayout('plugin:nth-tracker')
    const left = findPaneWithPanel(tree, 'app:plugin:nth-tracker')!
    const chat = findPaneWithPanel(tree, 'chat')!
    tree = closePanel(tree, left.id, 'app:plugin:nth-tracker')
    tree = closePanel(tree, chat.id, 'chat')

    // Close the right empty pane; left empty pane must stay
    tree = closePane(tree, chat.id)
    expect(listPanes(tree).length).toBe(2)
    expect(listPanes(tree)[0].tabs).toEqual([])
  })

  it('supports outer root-edge docking across vertically split columns', () => {
    let tree = createDefaultLayout('plugin:nth-tracker')
    const left = findPaneWithPanel(tree, 'app:plugin:nth-tracker')!
    tree = moveOrInsertPanel(tree, 'app:plugin:govee-lights', left.id, 'bottom')

    // Drag Activity to outer root left -> full-height leftmost column
    tree = moveOrInsertAtRootEdge(tree, 'activity', 'left')
    const root = tree as SplitNode
    expect(root.direction).toBe('row')
    expect(root.children[0].type).toBe('pane')
    if (root.children[0].type === 'pane') {
      expect(root.children[0].tabs).toEqual(['activity'])
    }
    // Second column is still the vertical split
    expect(root.children[1].type).toBe('split')

    // Dragging the lone leftmost tab to root left again is a no-op
    expect(moveOrInsertAtRootEdge(tree, 'activity', 'left')).toBe(tree)
  })

  it('round-trips empty panes through parseLayout and strips viewer on startup', () => {
    let tree = createDefaultLayout('plugin:nth-tracker')
    const left = findPaneWithPanel(tree, 'app:plugin:nth-tracker')!
    tree = closePanel(tree, left.id, 'app:plugin:nth-tracker')
    const chat = findPaneWithPanel(tree, 'chat')!
    tree = moveOrInsertPanel(tree, 'viewer', chat.id, 'right')

    const parsed = parseLayout(JSON.parse(JSON.stringify(tree)))
    expect(parsed).not.toBeNull()
    expect(listPanes(parsed!)[0].tabs).toEqual([])

    const stripped = stripViewerPanel(parsed!)
    expect(findPaneWithPanel(stripped, 'viewer')).toBeNull()
    expect(listPanes(stripped)[0].tabs).toEqual([])
  })

  it('migrates the retired Plugins tab out of saved layouts', () => {
    const pane = (id: string, tabs: string[]) => ({ type: 'pane', id, tabs, activeTab: tabs[tabs.length - 1] })
    const row = (...children: unknown[]) => ({
      type: 'split',
      id: 'root',
      direction: 'row',
      sizes: children.map(() => 100 / children.length),
      children
    })
    const tabsOf = (raw: unknown) => listPanes(parseLayout(raw)!).map((p) => p.tabs)

    // Sharing a pane: the tab is dropped and a neighbour becomes active.
    const shared = parseLayout(row(pane('a', ['app:x', 'plugins']), pane('b', ['chat'])))!
    expect(listPanes(shared).map((p) => p.tabs)).toEqual([['app:x'], ['chat']])
    expect(listPanes(shared)[0].activeTab).toBe('app:x')

    // Alone, with nothing else hosting apps: the launcher takes its slot back.
    expect(tabsOf(row(pane('a', ['plugins']), pane('b', ['activity']), pane('c', ['chat'])))).toEqual([
      ['apps-empty'],
      ['activity'],
      ['chat']
    ])

    // Alone, next to an app pane: the pane goes away instead of leaving a ghost slot.
    expect(tabsOf(row(pane('a', ['plugins']), pane('b', ['app:x']), pane('c', ['chat'])))).toEqual([['app:x'], ['chat']])

    // A whole layout that was only Plugins still restores to something usable.
    expect(tabsOf(pane('a', ['plugins']))).toEqual([['apps-empty']])

    // Deliberately empty panes are untouched.
    expect(tabsOf(row(pane('a', []), pane('b', ['chat'])))).toEqual([[], ['chat']])
  })

  it('refuses to close the last remaining pane', () => {
    const single = createPane([])
    expect(closePane(single, single.id)).toBe(single)
  })
})
