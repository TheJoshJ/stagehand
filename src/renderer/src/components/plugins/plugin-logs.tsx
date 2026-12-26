import * as React from 'react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import type { InstalledPluginView, PluginLogEntry } from '@shared/plugin-types'

function formatLogTime(ts: number) {
  const d = new Date(ts)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

const LOG_LEVEL_CLASS: Record<PluginLogEntry['level'], string> = {
  info: 'text-foreground/75',
  warn: 'text-amber-300',
  error: 'text-[#ff8a80]'
}

function PluginLogLines({ plugin, className }: { plugin: InstalledPluginView; className?: string }) {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const logs = plugin.logs.slice(-200)
  const last = logs[logs.length - 1]?.timestamp ?? 0

  React.useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [last, logs.length])

  return (
    <div
      ref={scrollRef}
      className={cn(
        'overflow-y-auto rounded-md border border-border bg-[#0a0a0a] px-3 py-2 font-mono text-[12px] leading-relaxed select-text',
        className
      )}
    >
      {logs.length === 0 ? (
        <div className="text-muted-foreground">No log output yet.</div>
      ) : (
        logs.map((entry, i) => (
          <div key={`${entry.timestamp}-${i}`} className="flex gap-3 py-0.5">
            <span className="shrink-0 text-muted-foreground">{formatLogTime(entry.timestamp)}</span>
            <span className={cn('w-10 shrink-0 uppercase', LOG_LEVEL_CLASS[entry.level])}>{entry.level}</span>
            <span className={cn('min-w-0 break-words whitespace-pre-wrap', LOG_LEVEL_CLASS[entry.level])}>
              {entry.message}
            </span>
          </div>
        ))
      )}
    </div>
  )
}

/** Full-height logs view (count + Clear, then the tailing list) for the in-pane plugin view. */
export function PluginLogsView({ plugin }: { plugin: InstalledPluginView }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-muted-foreground">
          {plugin.logs.length} {plugin.logs.length === 1 ? 'entry' : 'entries'}
        </span>
        {plugin.logs.length > 0 && (
          <Button variant="ghost" size="xs" onClick={() => void window.stagehand.plugins.clearLogs(plugin.id)}>
            Clear
          </Button>
        )}
      </div>
      <PluginLogLines plugin={plugin} className="min-h-0 flex-1" />
    </div>
  )
}
