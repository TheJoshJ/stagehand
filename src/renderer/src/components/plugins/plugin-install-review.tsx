import * as React from 'react'
import {
  IconBolt,
  IconBroadcast,
  IconGavel,
  IconKey,
  IconKeyboard,
  IconMessage,
  IconPencil,
  IconRefresh,
  IconSend,
  IconPlugConnected,
  IconShieldCheck,
  IconWorld
} from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { AppIconView } from '@/lib/app-icons'
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import type { PluginInstallPreview, PluginPermission } from '@shared/plugin-types'

import { permissionReviewRows, sourceSummary, type IconComponent } from './plugin-helpers'
import { SectionTitle } from './plugin-primitives'

const STATIC_PERMISSIONS: Record<string, { label: string; Icon: IconComponent; note?: string }> = {
  'twitch:events:read': { label: 'Read Twitch stream events (subs, redemptions, bits, raids)', Icon: IconBolt },
  'twitch:chat:read': { label: 'Read Twitch chat messages', Icon: IconMessage },
  'twitch:chat:send': { label: 'Send Twitch chat messages & announcements', Icon: IconSend },
  'twitch:stream:read': { label: 'Read stream title, category & live status', Icon: IconBroadcast },
  'twitch:stream:write': { label: 'Edit stream title, category, tags & markers', Icon: IconPencil },
  'twitch:mod': { label: 'Moderate chat (delete, timeout, ban, unban)', Icon: IconGavel },
  'activity:write': {
    label: 'Push events to Activity Feed',
    note: 'Add external events such as donations or custom alerts to Stagehand’s Activity Feed',
    Icon: IconBolt
  },
  secrets: { label: 'Access its own encrypted secrets', Icon: IconKey },
  overlay: { label: 'Serve local OBS browser source overlays (127.0.0.1)', Icon: IconBroadcast },
  hotkeys: {
    label: 'Global keyboard shortcuts',
    note: 'Register system-wide hotkeys that trigger plugin actions while other apps are focused',
    Icon: IconKeyboard
  },
  'obs:read': { label: 'Read OBS scenes, audio, outputs and events', Icon: IconBroadcast },
  'obs:scenes': { label: 'Change the live OBS scene and transition', Icon: IconBroadcast },
  'obs:audio': { label: 'Mute and adjust OBS audio inputs', Icon: IconBroadcast },
  'obs:outputs': { label: 'Start or stop broadcasts, recordings, replays and virtual camera', Icon: IconBroadcast },
  'obs:sources': { label: 'Add browser overlays and change OBS source visibility', Icon: IconBroadcast },
  'plugins:bus': {
    label: 'Cross-plugin automation',
    note: 'Listen for events from other plugins and invoke their exposed actions',
    Icon: IconPlugConnected
  }
}

export function PermissionLine({
  permission,
  isNew,
  compact
}: {
  permission: PluginPermission
  isNew?: boolean
  compact?: boolean
}) {
  let Icon: IconComponent = IconShieldCheck
  let label: React.ReactNode = permission
  let note: string | undefined
  if (permission.startsWith('network:')) {
    Icon = IconWorld
    label = (
      <>
        Outbound requests to{' '}
        <code className="font-mono text-[11px] text-foreground">{permission.slice('network:'.length)}</code>
      </>
    )
  } else if (STATIC_PERMISSIONS[permission]) {
    Icon = STATIC_PERMISSIONS[permission].Icon
    label = STATIC_PERMISSIONS[permission].label
    note = STATIC_PERMISSIONS[permission].note
  }
  return (
    <li
      className={cn(
        'flex items-center gap-2.5',
        compact ? 'py-1 text-[12px]' : 'px-3 py-2 text-xs',
        isNew && !compact && 'bg-amber-400/[0.07]'
      )}
    >
      <Icon className={cn('size-3.5 shrink-0', isNew ? 'text-amber-200' : 'text-muted-foreground')} />
      <span
        className={cn('min-w-0 flex-1 wrap-anywhere', compact ? 'text-foreground/80' : 'text-foreground/90')}
        title={compact ? note : undefined}
      >
        {label}
        {note && !compact && (
          <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{note}</span>
        )}
      </span>
      {isNew && <span className="shrink-0 text-[11px] font-medium text-amber-200">New</span>}
    </li>
  )
}

export function PermissionList({ permissions, empty }: { permissions: PluginPermission[]; empty: string }) {
  if (permissions.length === 0) {
    return (
      <p className="flex items-center gap-2 rounded-md border border-[#2a2a28] bg-[#131312] px-3 py-2 text-xs text-muted-foreground">
        <IconShieldCheck className="size-3.5 text-emerald-400" />
        {empty}
      </p>
    )
  }
  return (
    <ul className="flex flex-col divide-y divide-[#2a2a28] overflow-hidden rounded-md border border-[#2a2a28] bg-[#131312]">
      {permissions.map((p) => (
        <PermissionLine key={p} permission={p} />
      ))}
    </ul>
  )
}

/** What the review screen shows: an install preview, or a pending update with new permissions. */
export type ReviewData = Pick<PluginInstallPreview, 'manifest' | 'source' | 'alreadyInstalledVersion' | 'newPermissions' | 'sha256'>

function PermissionReview({ preview }: { preview: ReviewData }) {
  const { manifest } = preview
  const permissions = permissionReviewRows(manifest.permissions, preview.alreadyInstalledVersion ? preview.newPermissions : [])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-[#121212] text-foreground">
          <AppIconView icon={manifest.icon} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="truncate text-[15px] font-medium tracking-wide">{manifest.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">v{manifest.version}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
            {manifest.author && <span>by {manifest.author}</span>}
            {manifest.author && <span aria-hidden>·</span>}
            <span className="wrap-anywhere">{sourceSummary(preview.source)}</span>
          </div>
          {preview.sha256 && (
            <div className="mt-0.5 font-mono text-[11px] wrap-anywhere text-muted-foreground select-text" title={preview.sha256}>
              SHA-256 {preview.sha256}
            </div>
          )}
        </div>
      </div>

      {manifest.description && <p className="text-xs leading-relaxed text-foreground/80">{manifest.description}</p>}

      {preview.alreadyInstalledVersion && (
        <div className="flex items-center gap-2 rounded-md border border-border bg-[#141414] px-3 py-2 text-xs">
          <IconRefresh className="size-3.5 text-muted-foreground" />
          <span>
            Updating <span className="font-mono">v{preview.alreadyInstalledVersion}</span> →{' '}
            <span className="font-mono text-foreground">v{manifest.version}</span>
          </span>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <SectionTitle>Requested permissions</SectionTitle>
        {permissions.length === 0 ? (
          <p className="flex items-center gap-2 rounded-md border border-border bg-[#141414] px-3 py-2 text-xs text-muted-foreground">
            <IconShieldCheck className="size-3.5 text-emerald-400" />
            No external permissions requested (fully isolated)
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-md border border-border bg-[#141414]">
            {permissions.map(({ permission, isNew }) => (
              <PermissionLine key={permission} permission={permission} isNew={isNew} />
            ))}
          </ul>
        )}
        <p className="text-[11px] text-muted-foreground">Sandboxed. Limited to what you approve here.</p>
      </div>
    </div>
  )
}

/** Full review step: the permission summary plus Cancel / Approve actions. */
export function InstallReviewScreen({
  preview,
  confirming,
  onCancel,
  onConfirm
}: {
  preview: ReviewData
  confirming: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <Dialog open onOpenChange={open => { if (!open && !confirming) onCancel() }}>
      <DialogContent showCloseButton={!confirming} finalFocus={false}>
        <DialogHeader>
          <DialogTitle>{preview.alreadyInstalledVersion ? 'Review update' : 'Review permissions'}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <PermissionReview preview={preview} />
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={confirming} onClick={onCancel}>Cancel</Button>
          <Button disabled={confirming} onClick={onConfirm}>
            {confirming && <Spinner className="text-current" />}
            {preview.alreadyInstalledVersion ? 'Approve & update' : 'Approve & install'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
