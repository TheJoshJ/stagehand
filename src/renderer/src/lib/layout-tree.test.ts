import { describe, expect, it } from 'vitest'
import {
  channelChatPanelId,
  channelOfPanel,
  closePane,
  closePanel,
  createDefaultLayout,
  createStarterLayout,
  createPane,
  detachPanelForTransfer,
  findPaneWithPanel,
  identifyLayout,
  isChannelChatPanel,
  isDockPanelId,
  listPanels,
  listPanes,
  moveOrInsertAtRootEdge,
  moveOrInsertPanel,
  openOrFocusPanel,
  openPanelInWidth,
  parseLayout,
  resizeSplit,
  stripViewerPanel,
  READABLE_PANE_PX,
  type LayoutNode,
  type SplitNode
} from './layout-tree'

describe('layout-tree', () => {
  it('names the current layout by structure, whatever its sizes', () => {
    const split = createStarterLayout('stream') as SplitNode
    const resized = { ...split, sizes: [20, 40, 40] }
    expect(identifyLayout(resized, [])).toEqual({ kind: 'starter', name: 'Stream desk' })
    expect(identifyLayout(resized, [{ id: 'a', name: 'Ranked night', tree: split }])).toEqual({ kind: 'saved', id: 'a', name: 'Ranked night' })
    expect(identifyLayout(openOrFocusPanel(split, 'viewer'), []).name).toBe('Stream desk')
    expect(identifyLayout(openOrFocusPanel(split, 'player'), []).kind).toBe('custom')
    expect(identifyLayout(createPane([]), []).name).toBe('Empty layout')
  })

  describe('opening a panel in a given width', () => {
    /** Every pane's width in px. */
    const widths = (node: LayoutNode, width: number): number[] =>
      node.type === 'pane'
        ? [width]
        : node.children.flatMap((c, i) => widths(c, node.direction === 'row' ? (width * node.sizes[i]) / 100 : width))

    it('opens a tab in the pane used last when a column would not be readable', () => {
      const tree = createStarterLayout('stream')
      const activity = findPaneWithPanel(tree, 'activity')!
      const next = openPanelInWidth(tree, 'player', { width: 1088, lastPaneId: activity.id })
      expect(listPanes(next)).toHaveLength(4)
      expect(findPaneWithPanel(next, 'player')).toMatchObject({ id: activity.id, tabs: ['activity', 'player'], activeTab: 'player' })
      const third = openPanelInWidth(next, 'app:site', { width: 1088, lastPaneId: activity.id })
      expect(widths(third, 1088)).toEqual(widths(tree, 1088))
    })

    it('falls back to the widest pane when the last one is gone', () => {
      const next = openPanelInWidth(createStarterLayout('stream'), 'player', { width: 1088, lastPaneId: 'gone' })
      expect(findPaneWithPanel(next, 'player')!.tabs).toEqual(['controls', 'player'])
    })

    it('adds a column when there is room, with no pane below the readable width', () => {
      const next = openPanelInWidth(createStarterLayout('stream'), 'player', { width: 1200 })
      expect(findPaneWithPanel(next, 'player')!.tabs).toEqual(['player'])
      expect(Math.min(...widths(next, 1200))).toBeGreaterThanOrEqual(READABLE_PANE_PX - 1)
      expect((next as SplitNode).sizes.reduce((a, b) => a + b)).toBeCloseTo(100)
    })

    it('leaves sizes alone when everything is wide enough', () => {
      const tree = createStarterLayout('stream')
      expect(widths(openPanelInWidth(tree, 'player', { width: 2400 }), 2400)).toEqual(widths(openOrFocusPanel(tree, 'player'), 2400))
    })

    it('still focuses a docked panel and stacks Stats above Chat in a narrow window', () => {
      const tree = createStarterLayout('watch')
      expect(listPanes(openPanelInWidth(tree, 'chat', { width: 400 }))).toHaveLength(2)
      expect(findPaneWithPanel(openPanelInWidth(tree, 'stats', { width: 400 }), 'stats')!.tabs).toEqual(['stats'])
    })
  })

  it('migrates docked OBS tabs without losing focus', () => {
    const old = 'app:plugin:obs-controls'
    expect(parseLayout({type:'pane',id:'p',tabs:['chat',old],activeTab:old})).toMatchObject({tabs:['chat','obs'],activeTab:'obs'})
  })

  it('preserves every starter, including an intentionally blank workspace', () => {
    for (const id of ['stream', 'watch', 'compact', 'empty'] as const) {
      const tree = createStarterLayout(id)
      expect(parseLayout(JSON.parse(JSON.stringify(tree)))).toEqual(tree)
      expect(new Set(listPanels(tree)).size).toBe(listPanels(tree).length)
    }
    expect(listPanels(createStarterLayout('stream'))).toEqual(['controls', 'stats', 'activity', 'chat'])
    expect(listPanels(createStarterLayout('watch'))).toEqual(['player', 'chat'])
    expect(createStarterLayout('compact')).toMatchObject({
      type: 'split',
      direction: 'col',
      sizes: [35, 23, 42],
      children: [
        { tabs: ['player'], activeTab: 'player' },
        { tabs: ['activity', 'controls', 'stats'], activeTab: 'activity' },
        { tabs: ['chat'], activeTab: 'chat' }
      ]
    })
    expect(listPanels(createStarterLayout('empty'))).toEqual([])
  })

  it('fills the workspace on first click and focuses an existing panel on repeated clicks', () => {
    const empty = createStarterLayout('empty')
    const chat = openOrFocusPanel(empty, 'chat')
    expect(listPanes(chat)).toHaveLength(1)
    expect(listPanels(chat)).toEqual(['chat'])
    const split = openOrFocusPanel(chat, 'activity')
    expect(listPanes(split)).toHaveLength(2)
    expect(listPanels(openOrFocusPanel(split, 'chat'))).toEqual(['activity', 'chat'])
  })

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

  it('detachPanelForTransfer keeps a multi-tab pane and activates the neighbour', () => {
    const tree = createDefaultLayout(null)
    const pane = findPaneWithPanel(tree, 'controls')!
    expect(pane.tabs).toEqual(['activity', 'controls'])

    const res = detachPanelForTransfer(tree, 'controls')
    expect(res.removed).toBe(true)
    expect(listPanes(res.tree!)).toHaveLength(3)
    const after = listPanes(res.tree!).find((p) => p.id === pane.id)!
    expect(after.tabs).toEqual(['activity'])
    expect(after.activeTab).toBe('activity')

    // Detaching the active tab hands focus to its neighbour.
    const res2 = detachPanelForTransfer(tree, 'activity')
    const after2 = listPanes(res2.tree!).find((p) => p.id === pane.id)!
    expect(after2.tabs).toEqual(['controls'])
    expect(after2.activeTab).toBe('controls')

    // Unknown panels are a no-op that returns the same tree.
    expect(detachPanelForTransfer(tree, 'app:nope')).toEqual({ tree, removed: false })
  })

  it('detachPanelForTransfer drops a pane emptied in a multi-pane split and renormalizes sizes', () => {
    const tree = createDefaultLayout(null) // [44, 28, 28]: apps-empty | activity+controls | chat
    const res = detachPanelForTransfer(tree, 'chat')
    expect(res.removed).toBe(true)
    const root = res.tree as SplitNode
    expect(root.type).toBe('split')
    expect(root.children).toHaveLength(2)
    expect(listPanes(root).map((p) => p.tabs)).toEqual([['apps-empty'], ['activity', 'controls']])
    expect(root.sizes[0]).toBeCloseTo((44 / 72) * 100, 5)
    expect(root.sizes[1]).toBeCloseTo((28 / 72) * 100, 5)
    expect(root.sizes[0] + root.sizes[1]).toBeCloseTo(100, 5)

    // A two-pane split collapses into the remaining pane.
    const single = createPane(['chat'])
    const split = moveOrInsertPanel(single, 'activity', single.id, 'left')
    const collapsed = detachPanelForTransfer(split, 'activity')
    expect(collapsed.tree?.type).toBe('pane')
    expect(listPanes(collapsed.tree!).map((p) => p.tabs)).toEqual([['chat']])
  })

  it('detachPanelForTransfer returns a null tree when the only tab of the only pane leaves', () => {
    const tree = createPane(['chat'])
    expect(detachPanelForTransfer(tree, 'chat')).toEqual({ tree: null, removed: true })
  })

  describe('creator chat panels', () => {
    it('normalizes channel names into chat:<login> ids', () => {
      expect(channelChatPanelId('thersguy')).toBe('chat:thersguy')
      expect(channelChatPanelId('  #TheRsGuy ')).toBe('chat:thersguy')
      expect(channelChatPanelId('@TheRsGuy')).toBe('chat:thersguy')
    })

    it('recognizes only valid creator chat ids', () => {
      expect(isChannelChatPanel('chat:thersguy')).toBe(true)
      expect(isChannelChatPanel('chat:the_rs_guy_42')).toBe(true)
      expect(isChannelChatPanel('chat')).toBe(false)
      expect(isChannelChatPanel('chat:')).toBe(false)
      expect(isChannelChatPanel('chat:TheRsGuy')).toBe(false)
      expect(isChannelChatPanel('chat:bad-name')).toBe(false)
      expect(isChannelChatPanel(`chat:${'a'.repeat(26)}`)).toBe(false)
      expect(isChannelChatPanel('app:chat:thersguy')).toBe(false)
    })

    it('resolves the channel of a creator chat panel', () => {
      expect(channelOfPanel('chat:thersguy')).toBe('thersguy')
      expect(channelOfPanel('chat')).toBeNull()
      expect(channelOfPanel('app:plugin:nth-tracker')).toBeNull()
    })

    it('treats creator chats as dock panel ids', () => {
      expect(isDockPanelId('chat:thersguy')).toBe(true)
      expect(isDockPanelId('chat:')).toBe(false)
      expect(isDockPanelId('chat:Nope!')).toBe(false)
    })

    it('round-trips creator chat tabs through saved layouts', () => {
      const tree = createPane(['chat', 'chat:thersguy', 'chat:BAD!' as never], 'chat:thersguy')
      const parsed = parseLayout(JSON.parse(JSON.stringify(tree)))
      expect(parsed?.type).toBe('pane')
      expect(listPanes(parsed!)[0].tabs).toEqual(['chat', 'chat:thersguy'])
      expect(listPanes(parsed!)[0].activeTab).toBe('chat:thersguy')
    })

    it('opens a creator chat as a tab beside primary Chat and focuses it', () => {
      const tree = openOrFocusPanel(createDefaultLayout(null), 'chat:thersguy')
      const pane = findPaneWithPanel(tree, 'chat:thersguy')!
      expect(pane.tabs).toEqual(['chat', 'chat:thersguy'])
      expect(pane.activeTab).toBe('chat:thersguy')
      expect(listPanes(tree)).toHaveLength(3)

      // Re-opening focuses the existing tab instead of duplicating it.
      const again = openOrFocusPanel(tree, 'chat:thersguy')
      expect(findPaneWithPanel(again, 'chat:thersguy')!.tabs).toEqual(['chat', 'chat:thersguy'])
    })

    it('joins another creator chat when primary Chat is closed', () => {
      let tree = openOrFocusPanel(createDefaultLayout(null), 'chat:thersguy')
      const pane = findPaneWithPanel(tree, 'chat')!
      tree = closePanel(tree, pane.id, 'chat')
      tree = openOrFocusPanel(tree, 'chat:other_creator')
      expect(findPaneWithPanel(tree, 'chat:other_creator')!.tabs).toEqual(['chat:thersguy', 'chat:other_creator'])
    })
  })
  describe('twitch player panel', () => {
    it('is a dock panel id but never part of the default layout', () => {
      expect(isDockPanelId('player')).toBe(true)
      expect(listPanels(createDefaultLayout(null))).not.toContain('player')
      expect(listPanels(createDefaultLayout('plugin:nth-tracker'))).not.toContain('player')
    })

    it('replaces the empty apps launcher when opened, leaving Chat alone', () => {
      const base = createDefaultLayout(null)
      const tree = openOrFocusPanel(base, 'player')
      const pane = findPaneWithPanel(tree, 'player')!
      expect(pane.tabs).toEqual(['player'])
      expect(pane.activeTab).toBe('player')
      expect(listPanes(tree)).toHaveLength(3)
      expect(findPaneWithPanel(tree, 'chat')!.tabs).toEqual(['chat'])
      expect(findPaneWithPanel(tree, 'chat')!.activeTab).toBe('chat')
    })

    it('joins the pane that hosts apps as a focused tab', () => {
      const tree = openOrFocusPanel(createDefaultLayout('plugin:nth-tracker'), 'player')
      const pane = findPaneWithPanel(tree, 'player')!
      expect(pane.tabs).toEqual(['app:plugin:nth-tracker', 'player'])
      expect(pane.activeTab).toBe('player')
    })

    it('opens a new primary column when nothing hosts apps', () => {
      const tree = openOrFocusPanel(createPane(['chat']), 'player')
      expect(tree.type).toBe('split')
      const root = tree as SplitNode
      expect(root.direction).toBe('row')
      expect(listPanes(root.children[0])[0].tabs).toEqual(['player'])
      expect(root.sizes[0]).toBeCloseTo(40, 5)
      expect(findPaneWithPanel(tree, 'chat')!.tabs).toEqual(['chat'])
    })

    it('fills an empty slot first', () => {
      let tree = createDefaultLayout(null)
      const activityPane = findPaneWithPanel(tree, 'activity')!
      tree = closePanel(tree, activityPane.id, 'activity')
      tree = closePanel(tree, activityPane.id, 'controls')
      tree = openOrFocusPanel(tree, 'player')
      expect(findPaneWithPanel(tree, 'player')!.id).toBe(activityPane.id)
      expect(findPaneWithPanel(tree, 'apps-empty')).not.toBeNull()
    })

    it('keeps the player visible when a creator chat is opened alongside it', () => {
      let tree = openOrFocusPanel(createDefaultLayout(null), 'player')
      tree = openOrFocusPanel(tree, 'chat:thersguy')
      const playerPane = findPaneWithPanel(tree, 'player')!
      const chatPane = findPaneWithPanel(tree, 'chat:thersguy')!
      expect(chatPane.id).not.toBe(playerPane.id)
      expect(playerPane.activeTab).toBe('player')
      expect(chatPane.tabs).toEqual(['chat', 'chat:thersguy'])
      expect(chatPane.activeTab).toBe('chat:thersguy')
    })

    it('focuses the existing player tab instead of duplicating it', () => {
      let tree = openOrFocusPanel(createDefaultLayout('plugin:nth-tracker'), 'player')
      const pane = findPaneWithPanel(tree, 'player')!
      tree = moveOrInsertPanel(tree, 'app:plugin:nth-tracker', pane.id, 'center')
      expect(findPaneWithPanel(tree, 'player')!.activeTab).toBe('app:plugin:nth-tracker')
      tree = openOrFocusPanel(tree, 'player')
      expect(listPanels(tree).filter((p) => p === 'player')).toHaveLength(1)
      expect(findPaneWithPanel(tree, 'player')!.activeTab).toBe('player')
    })

    it('round-trips through saved layouts', () => {
      const tree = openOrFocusPanel(createDefaultLayout(null), 'player')
      const parsed = parseLayout(JSON.parse(JSON.stringify(tree)))!
      expect(findPaneWithPanel(parsed, 'player')!.activeTab).toBe('player')
      expect(listPanels(parsed)).toEqual(listPanels(tree))
    })
  })
  describe('stream stats panel', () => {
    it('is a dock panel id but never part of the default layout', () => {
      expect(isDockPanelId('stats')).toBe(true)
      expect(listPanels(createDefaultLayout(null))).not.toContain('stats')
      expect(listPanels(createDefaultLayout('plugin:nth-tracker'))).not.toContain('stats')
    })

    it('joins the Activity / Controls pane as a focused tab, leaving Chat alone', () => {
      const tree = openOrFocusPanel(createDefaultLayout(null), 'stats')
      const pane = findPaneWithPanel(tree, 'stats')!
      expect(pane.tabs).toEqual(['activity', 'controls', 'stats'])
      expect(pane.activeTab).toBe('stats')
      expect(listPanes(tree)).toHaveLength(3)
      expect(findPaneWithPanel(tree, 'chat')!.tabs).toEqual(['chat'])
      expect(findPaneWithPanel(tree, 'chat')!.activeTab).toBe('chat')
    })

    it('joins a pane holding only Controls', () => {
      let tree = createDefaultLayout(null)
      const utility = findPaneWithPanel(tree, 'activity')!
      tree = closePanel(tree, utility.id, 'activity')
      tree = openOrFocusPanel(tree, 'stats')
      expect(findPaneWithPanel(tree, 'stats')!.tabs).toEqual(['controls', 'stats'])
    })

    it('stacks above Chat (never inside it) when no utility pane is docked', () => {
      let tree = createDefaultLayout(null)
      const utility = findPaneWithPanel(tree, 'activity')!
      tree = closePane(tree, utility.id)
      tree = openOrFocusPanel(tree, 'stats')
      const statsPane = findPaneWithPanel(tree, 'stats')!
      const chatPane = findPaneWithPanel(tree, 'chat')!
      expect(statsPane.id).not.toBe(chatPane.id)
      expect(statsPane.tabs).toEqual(['stats'])
      expect(chatPane.tabs).toEqual(['chat'])
      const root = tree as SplitNode
      const column = root.children[root.children.length - 1] as SplitNode
      expect(column.type).toBe('split')
      expect(column.direction).toBe('col')
      expect(listPanes(column).map((p) => p.tabs)).toEqual([['stats'], ['chat']])
    })

    it('fills an empty slot first', () => {
      let tree = createDefaultLayout(null)
      const utility = findPaneWithPanel(tree, 'activity')!
      tree = closePanel(tree, utility.id, 'activity')
      tree = closePanel(tree, utility.id, 'controls')
      tree = openOrFocusPanel(tree, 'stats')
      expect(findPaneWithPanel(tree, 'stats')!.id).toBe(utility.id)
      expect(listPanes(tree)).toHaveLength(3)
    })

    it('opens a new column when neither a utility pane nor Chat is docked', () => {
      const tree = openOrFocusPanel(createPane(['apps-empty']), 'stats')
      const root = tree as SplitNode
      expect(root.direction).toBe('row')
      expect(listPanes(root)[1].tabs).toEqual(['stats'])
      expect(root.sizes[1]).toBeCloseTo(28, 5)
    })

    it('focuses the existing stats tab instead of duplicating it', () => {
      let tree = openOrFocusPanel(createDefaultLayout(null), 'stats')
      tree = openOrFocusPanel(tree, 'activity')
      expect(findPaneWithPanel(tree, 'stats')!.activeTab).toBe('activity')
      tree = openOrFocusPanel(tree, 'stats')
      expect(listPanels(tree).filter((p) => p === 'stats')).toHaveLength(1)
      expect(findPaneWithPanel(tree, 'stats')!.activeTab).toBe('stats')
    })

    it('round-trips through saved layouts', () => {
      const tree = openOrFocusPanel(createDefaultLayout(null), 'stats')
      const parsed = parseLayout(JSON.parse(JSON.stringify(tree)))!
      expect(findPaneWithPanel(parsed, 'stats')!.activeTab).toBe('stats')
      expect(listPanels(parsed)).toEqual(listPanels(tree))
    })
  })
})
