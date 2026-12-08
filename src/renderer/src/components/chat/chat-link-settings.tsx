import * as React from 'react'
import { IconX } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import {
  DEFAULT_TRUSTED_PREVIEW_HOSTS,
  LINK_PREVIEW_MODES,
  normalizeHostInput,
  type LinkPreviewMode
} from '@/lib/chat-parser'
import { useShell } from '@/state/dashboard'
import { Switch } from '@/components/ui/switch'

const MODE_LABEL: Record<LinkPreviewMode, string> = { off: 'Off', trusted: 'Trusted', all: 'All' }

function sameHosts(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every((h) => set.has(h))
}

function TrustedSites() {
  const { trustedPreviewHosts, addTrustedPreviewHost, removeTrustedPreviewHost, resetTrustedPreviewHosts } = useShell()
  const [draft, setDraft] = React.useState('')
  const [error, setError] = React.useState<string | null>(null)
  const isDefault = sameHosts(trustedPreviewHosts, DEFAULT_TRUSTED_PREVIEW_HOSTS)

  const add = () => {
    if (!draft.trim()) return
    const host = normalizeHostInput(draft)
    if (!host) {
      setError('Enter a domain like imgur.com')
      return
    }
    if (trustedPreviewHosts.includes(host)) {
      setError(`${host} is already trusted`)
      return
    }
    addTrustedPreviewHost(host)
    setDraft('')
    setError(null)
  }

  return (
    <div className="space-y-1.5">
      <div className="text-[11px] text-muted-foreground">Trusted sites</div>
      <form
        className="flex gap-1"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <input
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            if (error) setError(null)
          }}
          placeholder="Add domain (e.g. imgur.com)"
          aria-label="Add trusted domain"
          aria-invalid={!!error}
          spellCheck={false}
          className={cn(
            'h-6 min-w-0 flex-1 rounded-[5px] border border-[#2e2e2c] bg-[#1c1c1a] px-2 text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground/50 hover:border-[#3a3a38] focus-visible:border-[#4a4945] focus-visible:ring-1 focus-visible:ring-ring/40',
            error && 'border-[#c83232]/60 hover:border-[#c83232]/70 focus-visible:border-[#c83232]/80'
          )}
        />
        <button
          type="submit"
          disabled={!draft.trim()}
          className="h-6 shrink-0 rounded-[5px] border border-[#2e2e2c] bg-[#1c1c1a] px-2 text-[11px] font-medium text-foreground/85 transition-colors outline-none hover:bg-[#262624] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          Add
        </button>
      </form>
      {error && <p className="text-[10.5px] text-[#ff8a80]">{error}</p>}
      {trustedPreviewHosts.length > 0 ? (
        <ul className="max-h-36 overflow-y-auto rounded-[5px] border border-[#2e2e2c] bg-[#141413] py-0.5">
          {trustedPreviewHosts.map((host) => (
            <li key={host} className="group/host flex h-6 items-center gap-1 pr-0.5 pl-2 hover:bg-[#1c1c1a]">
              <span className="min-w-0 flex-1 truncate text-[11.5px] text-foreground/85">{host}</span>
              <button
                type="button"
                aria-label={`Remove ${host}`}
                title={`Remove ${host}`}
                onClick={() => removeTrustedPreviewHost(host)}
                className="flex size-5 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground/60 transition-colors outline-none hover:bg-[#2a1716] hover:text-[#ff8a80] focus-visible:ring-1 focus-visible:ring-ring"
              >
                <IconX className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-[5px] border border-dashed border-[#2e2e2c] px-2 py-2 text-center text-[11px] text-muted-foreground/70">
          No trusted sites. Nothing will preview.
        </p>
      )}
      <div className="flex items-center justify-between">
        <span className="text-[10.5px] text-muted-foreground/60 tabular-nums">
          {trustedPreviewHosts.length} {trustedPreviewHosts.length === 1 ? 'domain' : 'domains'}
        </span>
        <button
          type="button"
          disabled={isDefault}
          onClick={() => {
            resetTrustedPreviewHosts()
            setError(null)
          }}
          className="rounded-[4px] px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          Reset defaults
        </button>
      </div>
    </div>
  )
}

/** Chat settings → Links tab: Safe Link Viewer, hover previews, trusted sites. */
export function ChatLinkSettings() {
  const { safeLinkViewer, setSafeLinkViewer, linkPreviewMode, setLinkPreviewMode } = useShell()

  return (
    <div className="space-y-3 p-3 select-none">
      <div className="space-y-1">
        <label className="flex cursor-pointer items-center justify-between gap-2">
          <span className="text-[11px] text-foreground/85">Safe Link Viewer</span>
          <Switch
            size="sm"
            checked={safeLinkViewer}
            onCheckedChange={(v) => setSafeLinkViewer(v)}
            aria-label="Open clicked links in the Safe Link Viewer"
          />
        </label>
        <p className="text-[10.5px] leading-snug text-muted-foreground/70">
          Open clicked links in an isolated, muted, no-cookie window. Ctrl+Click uses the other mode.
        </p>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-foreground/85">Hover previews</span>
          <div
            role="radiogroup"
            aria-label="Hover previews"
            className="flex h-6 items-stretch overflow-hidden rounded-[5px] border border-[#2e2e2c] bg-[#1c1c1a]"
          >
            {LINK_PREVIEW_MODES.map((m, i) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={linkPreviewMode === m}
                onClick={() => setLinkPreviewMode(m)}
                className={cn(
                  'px-2 text-[11px] font-medium transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset',
                  i > 0 && 'border-l border-[#2e2e2c]',
                  linkPreviewMode === m
                    ? 'bg-[#2c2c2a] text-foreground'
                    : 'text-muted-foreground hover:bg-[#262624] hover:text-foreground'
                )}
              >
                {MODE_LABEL[m]}
              </button>
            ))}
          </div>
        </div>
        {linkPreviewMode === 'all' && (
          <p className="text-[10.5px] leading-snug text-muted-foreground/70">
            Fetches page metadata directly from your connection.
          </p>
        )}
        {linkPreviewMode === 'off' && (
          <p className="text-[10.5px] leading-snug text-muted-foreground/70">No previews are fetched.</p>
        )}
      </div>

      {linkPreviewMode === 'trusted' && <TrustedSites />}
    </div>
  )
}
