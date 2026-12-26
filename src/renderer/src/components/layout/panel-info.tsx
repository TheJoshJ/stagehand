import * as React from 'react'
import {
  IconActivity,
  IconAdjustmentsHorizontal,
  IconAperture,
  IconChartBar,
  IconDeviceTv,
  IconLayoutGrid,
  IconMessage,
  IconMovie,
  IconScreenShare,
  IconUser,
  IconVolume
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { connectionView } from '@/lib/connection'
import { appIdOf, BUILTIN_PANEL_LABELS, channelOfPanel, findPaneWithPanel, type BuiltinPanelId, type DockPanelId } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { useLayout } from '@/state/layout'
import { useShell } from '@/state/shell'

const BUILTIN_ICONS: Record<BuiltinPanelId | 'apps-empty' | 'viewer', React.ComponentType<{ className?: string }>> = {
  activity: IconActivity,
  viewer: IconUser,
  controls: IconAdjustmentsHorizontal,
  chat: IconMessage,
  player: IconDeviceTv,
  stats: IconChartBar,
  obs: IconAperture,
  'obs-scenes': IconMovie,
  'obs-audio': IconVolume,
  'obs-outputs': IconScreenShare,
  'apps-empty': IconLayoutGrid
}

/** Human label for a dock panel (app panels resolve to the app's name). */
export function usePanelLabel(panelId: DockPanelId): string {
  const { apps } = useDashboard()
  const { selectedUser } = useShell()
  const appId = appIdOf(panelId)
  if (appId) return apps.apps.find((a) => a.id === appId)?.name ?? 'Unavailable'
  const channel = channelOfPanel(panelId)
  if (channel) return `#${channel}`
  if (panelId === 'apps-empty') return 'Apps'
  if (panelId === 'viewer') return selectedUser ? `@${selectedUser.userName}` : 'Viewer'
  return BUILTIN_PANEL_LABELS[panelId as BuiltinPanelId]
}

/** Your own channel, when the Chat tab sits beside other channels and has to say which one it is. */
export function useChatTabChannel(): string | null {
  const { auth } = useDashboard()
  const { tree } = useLayout()
  const beside = findPaneWithPanel(tree, 'chat')?.tabs.some((tab) => channelOfPanel(tab))
  return (beside && connectionView(auth).channel) || null
}

export function PanelIcon({ panelId, className }: { panelId: DockPanelId; className?: string }) {
  const { apps } = useDashboard()
  const appId = appIdOf(panelId)
  if (appId) {
    const app = apps.apps.find((a) => a.id === appId)
    return app ? (
      <AppIconView icon={app.icon} className={cn('size-3.5', className)} />
    ) : (
      <IconLayoutGrid className={cn('size-3.5', className)} />
    )
  }
  if (channelOfPanel(panelId)) {
    const ChatIcon = BUILTIN_ICONS.chat
    return <ChatIcon className={cn('size-3.5', className)} />
  }
  const Icon = BUILTIN_ICONS[panelId as BuiltinPanelId | 'apps-empty' | 'viewer']
  return <Icon className={cn('size-3.5', className)} />
}
