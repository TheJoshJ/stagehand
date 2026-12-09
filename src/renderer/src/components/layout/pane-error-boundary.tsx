import * as React from 'react'
import { IconAlertTriangle, IconCheck, IconCopy, IconRefresh } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

/* ------------------------------------------------------------------ */
/* Shared fallback                                                     */
/* ------------------------------------------------------------------ */

function errorDetails(error: Error): string {
  return error.stack || error.message || String(error)
}

function CopyDetailsButton({ error }: { error: Error }) {
  const [copied, setCopied] = React.useState(false)
  const timer = React.useRef<number | undefined>(undefined)
  React.useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(errorDetails(error))
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch (err) {
      console.error('[Stagehand] Failed to copy error details', err)
    }
  }

  return (
    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => void copy()}>
      {copied ? <IconCheck /> : <IconCopy />}
      {copied ? 'Copied' : 'Copy details'}
    </Button>
  )
}

function ErrorFallback({
  title,
  error,
  action,
  className
}: {
  title: string
  error: Error
  action: React.ReactNode
  className?: string
}) {
  const message = error.message || 'Unknown error'
  return (
    <div
      role="alert"
      className={cn(
        'flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[#0b0b0b] px-6 text-center',
        className
      )}
    >
      <IconAlertTriangle className="size-5 text-[#ff7a70]" />
      <div className="space-y-1">
        <p className="text-[12.5px] font-medium text-foreground">{title}</p>
        <p className="line-clamp-1 max-w-xs text-[11.5px] break-words text-muted-foreground" title={message}>
          {message}
        </p>
      </div>
      <div className="flex items-center gap-1.5">
        {action}
        <CopyDetailsButton error={error} />
      </div>
    </div>
  )
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(typeof value === 'string' ? value : String(value))
}

/* ------------------------------------------------------------------ */
/* Pane boundary                                                       */
/* ------------------------------------------------------------------ */

type PaneErrorBoundaryProps = {
  /** Changing this clears a caught error (e.g. switching tabs). */
  resetKey?: string
  label?: string
  children: React.ReactNode
}

type BoundaryState = { error: Error | null }

/**
 * Contains a render crash to one dock pane: the failing panel shows a compact
 * recovery card while every other pane keeps running live.
 */
export class PaneErrorBoundary extends React.Component<PaneErrorBoundaryProps, BoundaryState> {
  state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: toError(error) }
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error(`[Stagehand] ${this.props.label ?? 'Panel'} crashed`, error, info.componentStack)
  }

  componentDidUpdate(prev: PaneErrorBoundaryProps) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.reset()
  }

  reset = () => this.setState({ error: null })

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const { label } = this.props
    return (
      <ErrorFallback
        title={label ? `${label} ran into an error` : 'Panel ran into an error'}
        error={error}
        action={
          <Button variant="outline" size="sm" onClick={this.reset}>
            <IconRefresh />
            Retry
          </Button>
        }
      />
    )
  }
}

/* ------------------------------------------------------------------ */
/* App boundary                                                        */
/* ------------------------------------------------------------------ */

/** Last-resort safety net around the whole window. */
export class AppErrorBoundary extends React.Component<{ children: React.ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error: toError(error) }
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error('[Stagehand] App crashed', error, info.componentStack)
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <ErrorFallback
        className="h-full"
        title="Stagehand ran into an error"
        error={error}
        action={
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            <IconRefresh />
            Reload Stagehand
          </Button>
        }
      />
    )
  }
}
