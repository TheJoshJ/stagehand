import { IconVideo, IconAdjustments, IconBroadcast } from '@tabler/icons-react'
import * as React from 'react'
import {
  IconAdjustmentsHorizontal,
  IconBolt,
  IconDeviceTv,
  IconGauge,
  IconLayoutGrid,
  IconMessage,
  IconUser
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { appIdOf, BUILTIN_PANEL_LABELS, channelOfPanel, type BuiltinPanelId, type DockPanelId } from '@/lib/layout-tree'
import { useDashboard } from '@/state/dashboard'
import { useShell } from '@/state/shell'

const BUILTIN_ICONS: Record<BuiltinPanelId | 'apps-empty' | 'viewer', React.ComponentType<{ className?: string }>> = {
  activity: IconBolt,
  viewer: IconUser,
  controls: IconAdjustmentsHorizontal,
  chat: IconMessage,
  player: IconDeviceTv,
  stats: IconGauge,
  obs: IconVideo, 'obs-scenes': IconLayoutGrid, 'obs-audio': IconAdjustments, 'obs-outputs': IconBroadcast,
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
