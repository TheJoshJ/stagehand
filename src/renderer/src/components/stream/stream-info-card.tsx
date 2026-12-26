import * as React from 'react'
import { IconArrowBackUp, IconCheck, IconDeviceFloppy } from '@tabler/icons-react'

import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { useDashboard } from '@/state/dashboard'
import { FieldLabel, Section } from '@/components/ui/panel'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { CategoryPicker } from '@/components/stream/category-picker'
import { TagEditor } from '@/components/stream/tag-editor'
import type { StreamInfo } from '@shared/types'

const MAX_TITLE = 140

/** Short panes set the label beside its field. */
const FIELD =
  'min-w-0 @[400px]:group-data-short/pane:grid @[400px]:group-data-short/pane:grid-cols-[56px_minmax(0,1fr)] @[400px]:group-data-short/pane:items-center @[400px]:group-data-short/pane:gap-2'
const FIELD_LABEL = '@[400px]:group-data-short/pane:mb-0'

interface Draft {
  title: string
  categoryId: string
  categoryName: string
  categoryBoxArtUrl?: string
  tags: string[]
}

function toDraft(info: StreamInfo): Draft {
  return {
    title: info.title,
    categoryId: info.categoryId,
    categoryName: info.categoryName,
    categoryBoxArtUrl: info.categoryBoxArtUrl,
    tags: [...info.tags]
  }
}

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i])
}

export function StreamInfoCard() {
  const { streamInfo, setStreamInfo } = useDashboard()
  const [draft, setDraft] = React.useState<Draft>(() => toDraft(streamInfo))
  const [saving, setSaving] = React.useState(false)
  const [justSaved, setJustSaved] = React.useState(false)

  const titleDirty = draft.title !== streamInfo.title
  const categoryDirty = draft.categoryId !== streamInfo.categoryId
  const tagsDirty = !sameTags(draft.tags, streamInfo.tags)
  const dirty = titleDirty || categoryDirty || tagsDirty

  // Follow external updates from Twitch for any field the user hasn't edited
  // relative to the previous streamInfo snapshot (fixes initial hydration staying blank).
  const prevInfoRef = React.useRef<StreamInfo>(streamInfo)
  React.useEffect(() => {
    const prev = prevInfoRef.current
    prevInfoRef.current = streamInfo
    if (prev === streamInfo) return
    setDraft((current) => {
      const wasTitleDirty = current.title !== prev.title
      const wasCategoryDirty = current.categoryId !== prev.categoryId
      const wasTagsDirty = !sameTags(current.tags, prev.tags)
      return {
        title: wasTitleDirty ? current.title : streamInfo.title,
        categoryId: wasCategoryDirty ? current.categoryId : streamInfo.categoryId,
        categoryName: wasCategoryDirty ? current.categoryName : streamInfo.categoryName,
        categoryBoxArtUrl: wasCategoryDirty ? current.categoryBoxArtUrl : streamInfo.categoryBoxArtUrl,
        tags: wasTagsDirty ? current.tags : [...streamInfo.tags]
      }
    })
  }, [streamInfo])

  React.useEffect(() => {
    if (!justSaved) return
    const t = setTimeout(() => setJustSaved(false), 1800)
    return () => clearTimeout(t)
  }, [justSaved])

  const save = async () => {
    if (!dirty || saving) return
    if (!draft.title.trim()) {
      toast.error('Title is required')
      return
    }
    setSaving(true)
    try {
      const result = await window.stagehand.twitch.updateStreamInfo({
        ...(titleDirty ? { title: draft.title.trim() } : {}),
        ...(categoryDirty ? { categoryId: draft.categoryId, categoryName: draft.categoryName } : {}),
        ...(tagsDirty ? { tags: draft.tags } : {})
      })
      if (result.ok) {
        if (result.data) {
          setStreamInfo(result.data)
          setDraft(toDraft(result.data))
        }
        setJustSaved(true)
        toast.success('Stream info updated')
      } else {
        toast.error('Could not update stream info', result.error)
      }
    } catch (err) {
      toast.error('Could not update stream info', err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const remaining = MAX_TITLE - draft.title.length

  return (
    <Section
      title="Stream info"
      actions={
          saving ? (
            <Spinner />
          ) : dirty ? (
            <>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Discard changes"
                title="Discard"
                onClick={() => setDraft(toDraft(streamInfo))}
              >
                <IconArrowBackUp />
              </Button>
              <Button size="xs" onClick={() => void save()} title="Save (Ctrl+S)">
                <IconDeviceFloppy />
                Save
              </Button>
            </>
          ) : justSaved ? (
            <span className="flex items-center gap-1 text-xs font-medium text-live">
              <IconCheck className="size-3" />
              Saved
            </span>
          ) : null
      }
    >
      <div
        className="grid grid-cols-[minmax(0,1fr)] gap-2.5 group-data-roomy/pane:gap-3 group-data-short/pane:gap-2"
        onKeyDown={(e: React.KeyboardEvent) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault()
            void save()
          }
        }}
      >
        <div className={FIELD}>
          <FieldLabel
            htmlFor="stream-title"
            // Beside the field, the count goes under the name.
            className={cn(FIELD_LABEL, '@[400px]:group-data-short/pane:flex-wrap @[400px]:group-data-short/pane:gap-0')}
            hint={remaining <= 20 ? <span className={cn(remaining <= 10 && 'text-warn')}>{remaining} left</span> : null}
          >
            Title
          </FieldLabel>
          <Textarea
            id="stream-title"
            value={draft.title}
            maxLength={MAX_TITLE}
            rows={2}
            placeholder="Stream title"
            onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value.replace(/\n/g, ' ') }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void save()
              }
            }}
            className={cn(
              'resize-none text-sm group-data-short/pane:no-scrollbar group-data-short/pane:h-9 group-data-short/pane:min-h-9 group-data-short/pane:overflow-y-hidden group-data-short/pane:py-[5px] group-data-short/pane:leading-6 group-data-short/pane:whitespace-pre',
              titleDirty && 'border-warn/50'
            )}
          />
        </div>

        <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5 group-data-roomy/pane:gap-3 group-data-short/pane:gap-2">
          <div className={FIELD}>
            <FieldLabel htmlFor="stream-category" className={FIELD_LABEL}>Category</FieldLabel>
            <CategoryPicker
              id="stream-category"
              value={{ id: draft.categoryId, name: draft.categoryName, boxArtUrl: draft.categoryBoxArtUrl }}
              onChange={(cat) =>
                setDraft((d) => ({
                  ...d,
                  categoryId: cat.id,
                  categoryName: cat.name,
                  categoryBoxArtUrl: cat.boxArtUrl
                }))
              }
            />
          </div>
          <div className={FIELD}>
            <FieldLabel htmlFor="stream-tags" className={FIELD_LABEL}>Tags</FieldLabel>
            <TagEditor id="stream-tags" tags={draft.tags} onChange={(tags) => setDraft((d) => ({ ...d, tags }))} />
          </div>
        </div>
      </div>
    </Section>
  )
}
