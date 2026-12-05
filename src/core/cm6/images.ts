// ─── Image insertion on the CM6 view ─────────────────────────────────────────
// Paste / drop / picker → upload → `![name](url)` at the caret. The clipboard
// rule, alt text and markdown live in `editor-image.ts` (pure); this module
// owns the gesture: refusal inside fences/tables, the per-gesture cap, GIF
// originals, toasts, and one undo step per inserted image.

import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { ImageFetcher, ImageUploader, ToastOptions } from '../types'
import { MAX_IMAGES_PER_GESTURE, imageAltFromFilename, imageMarkdown } from '../editor-image'
import type { ImageInput, ImageSource } from '../editor-image'
import { selectionInBlock } from './commands'
import type { BlocksOf } from './commands'

export interface ImageInsertDeps {
  view: EditorView
  /** The page the view shows now (insertion stops when it changes). */
  currentPage(): string
  blocksOf: BlocksOf
  upload: ImageUploader
  /** Retrieves an original image by URL (Copy image of a GIF); without it
   *  `originalUrl` is ignored and the pasted still is uploaded. */
  fetchOriginal?: ImageFetcher
  notify(options: ToastOptions): string
  dismiss(toastId: string): void
}

/** `![alt](src)` takes src as `[^)\s]+`; anything else would not parse back. */
const SAFE_URL = /^[^)\s]+$/

/**
 * Upload `inputs` one after another and insert each at the start of the
 * selection (nothing is deleted), later images on their own line. Refuses
 * inside fenced code/tables; stops when the page changes or the caret enters
 * a block while uploads are in flight (the uploaded file stays in storage;
 * the toast names its URL).
 */
export async function insertImages(
  inputs: readonly ImageInput[],
  deps: ImageInsertDeps,
): Promise<void> {
  if (inputs.length === 0) return
  const { view, notify, dismiss } = deps
  const page = deps.currentPage()
  const inBlock = (): boolean => selectionInBlock(view.state, deps.blocksOf(view.state))

  if (inBlock()) {
    notify({ message: 'Images cannot be inserted inside code or a table', type: 'error' })
    return
  }

  const batch = inputs.slice(0, MAX_IMAGES_PER_GESTURE)
  if (inputs.length > batch.length) {
    notify({
      message: `Only the first ${MAX_IMAGES_PER_GESTURE} images were uploaded`,
      type: 'warning',
    })
  }

  const canInsert = (): boolean => deps.currentPage() === page && !inBlock()

  let inserted = 0
  for (const input of batch) {
    if (inserted > 0 && !canInsert()) {
      notify({
        message: 'Stopped uploading: the caret moved somewhere images cannot go',
        type: 'warning',
      })
      return
    }

    const source: ImageSource = input instanceof File ? { file: input } : input
    let file = source.file
    if (source.originalUrl && deps.fetchOriginal) {
      const fetching = notify({ message: 'Fetching GIF...', duration: 0 })
      try {
        file = await deps.fetchOriginal(source.originalUrl)
      } catch (e) {
        dismiss(fetching)
        notify({
          message: e instanceof Error ? e.message : 'Could not fetch the original image',
          type: 'error',
        })
        continue
      }
      dismiss(fetching)
    }
    if (!file) continue

    const progress = notify({ message: `Uploading ${file.name || 'photo'}...`, duration: 0 })
    let url: string
    let notice: string | undefined
    try {
      const uploaded = await deps.upload(file)
      url = uploaded.url
      notice = uploaded.notice
      if (!SAFE_URL.test(url)) throw new Error('Upload failed: unexpected response')
    } catch (e) {
      dismiss(progress)
      notify({ message: e instanceof Error ? e.message : 'Upload failed', type: 'error' })
      continue
    }
    dismiss(progress)

    if (!canInsert()) {
      notify({ message: `Uploaded ${url} but could not insert it`, type: 'warning' })
      return
    }

    const at = view.state.selection.main.from
    const text = (inserted > 0 ? '\n' : '') + imageMarkdown(imageAltFromFilename(file.name), url)
    view.dispatch({
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.image',
      scrollIntoView: true,
    })
    inserted++
    if (notice) notify({ message: notice, type: 'warning' })
  }
}
