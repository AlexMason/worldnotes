// ─── CM6 editor view — extension set, link clicks, paste/drop ───────────────
// Extensions live in EditorState config, so every page's state is built from
// ONE shared extension value (`createEditorExtensions`); host callbacks are
// reached through the mutable `callbacks` holder so `view.setState(other)`
// keeps working without rebuilding anything.

import { EditorState, Prec } from '@codemirror/state'
import type { Extension } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import type { ViewUpdate } from '@codemirror/view'
import { history } from '@codemirror/commands'
import type { ContentPlugin, LinkContext } from '../types'
import { decorateDocument } from '../decorate'
import { clipboardImages, isImageFile } from '../editor-image'
import type { ImageInput } from '../editor-image'
import { classifyLinkTarget, isSafeHref } from '../../shared/url-policy'
import { baseKeymap, insertIndentSpaces, pluginKeyBindings, worldnotesKeymap } from './commands'
import type { BlocksOf } from './commands'
import { livePreview, refreshDecorations } from './live-preview'
import type { LivePreview } from './live-preview'
import { tableControls } from './table-controls'

/** Host hooks; reassign fields at any time (read on every event). */
export interface EditorCallbacks {
  /** Document changed by a transaction (not by `setState`). */
  onDocChange?(update: ViewUpdate): void
  /** Selection moved (with or without a document change). */
  onSelectionChange?(update: ViewUpdate): void
  /** Internal page link activated (collapsed line click, or Mod-click). */
  onOpenPage?(page: string): void
  /** Mod-s. */
  onSave?(): void
  /** Mod-k. */
  onLinkField?(): void
  /** Image paste; `pos` is the selection head at paste time. */
  onPasteImages?(images: ImageInput[], pos: number): void
  /** File drop (always consumed): the image files (possibly none), the drop
   *  point or null when unresolvable, and how many files are not images. */
  onDropImages?(files: File[], pos: number | null, skipped: number): void
  /** Link state for decorations (relative wiki-link base, page existence). */
  linkContext?(): LinkContext
}

export interface EditorExtensionOptions {
  plugins: ContentPlugin[]
  callbacks: EditorCallbacks
  /** Undo depth (CM6 `history({ minDepth })`). */
  historyDepth?: number
  placeholder?: string
  /** The host can fetch a GIF original behind a clipboard still, so a paste
   *  carrying only its URL is an image paste (else it stays a text paste). */
  fetchOriginals?: boolean
  /** Further extensions (e.g. table controls), after live preview. */
  extra?: Extension[]
}

export interface EditorExtensions {
  extension: Extension
  preview: LivePreview
  callbacks: EditorCallbacks
  /** Block regions of a state's document (the walker's memoised pass). */
  blocksOf: BlocksOf
}

export const DEFAULT_PLACEHOLDER = 'Start writing… use [[page name]] to link deeper'

/** Link clicks (primary button only): navigate on collapsed lines or with
 *  Mod; external only with Mod. */
function linkClicks(preview: LivePreview, callbacks: EditorCallbacks): Extension {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const el = (event.target as Element | null)?.closest<HTMLElement>('[data-page], [data-href]')
      if (!el || event.button !== 0) return false
      const modified = event.ctrlKey || event.metaKey
      const page = el.dataset.page
      if (page !== undefined) {
        const line = view.state.doc.lineAt(view.posAtDOM(el)).number - 1
        if (!modified && preview.isLineActive(view, line)) return false // caret placement wins
        if (!callbacks.onOpenPage) return false
        event.preventDefault()
        callbacks.onOpenPage(page)
        return true
      }
      const href = el.dataset.href
      // Re-gated at click time: the attribute is DOM, the policy is ours.
      if (!modified || href === undefined) return false
      if (classifyLinkTarget(href) !== 'external' || !isSafeHref(href)) return false
      event.preventDefault()
      window.open(href, '_blank', 'noopener,noreferrer')
      return true
    },
  })
}

/** Paste: images to the host, uri-list fallback; text/plain stays CM6-native.
 *  File drops never reach CM6 (it would insert the files' raw bytes): images
 *  go to the host, other files are only counted, and without a host handler
 *  the drop is refused. */
function pasteAndDrop(callbacks: EditorCallbacks, fetchOriginals: boolean): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      const data = event.clipboardData
      if (callbacks.onPasteImages) {
        const images = clipboardImages(data, fetchOriginals)
        if (images.length > 0) {
          event.preventDefault()
          callbacks.onPasteImages(images, view.state.selection.main.head)
          return true
        }
      }
      if (!data || data.getData('text/plain')) return false
      // File managers: one URI per line, `#` lines are comments (RFC 2483).
      const text = data
        .getData('text/uri-list')
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith('#'))
        .join('\n')
      if (!text) return false
      event.preventDefault()
      view.dispatch(view.state.replaceSelection(text), {
        userEvent: 'input.paste',
        scrollIntoView: true,
      })
      return true
    },
    dragover(event) {
      if (!callbacks.onDropImages || !event.dataTransfer?.types.includes('Files')) return false
      event.preventDefault()
      return true
    },
    drop(event, view) {
      const dt = event.dataTransfer
      if (!dt?.types.includes('Files')) return false
      event.preventDefault()
      if (!callbacks.onDropImages) return true
      const all = Array.from(dt.files)
      const files = all.filter(isImageFile)
      const pos = files.length > 0 ? view.posAtCoords({ x: event.clientX, y: event.clientY }) : null
      callbacks.onDropImages(files, pos, all.length - files.length)
      return true
    },
  })
}

/** The shared extension set every page state is created with. */
export function createEditorExtensions(opts: EditorExtensionOptions): EditorExtensions {
  const { plugins, callbacks } = opts
  const links = (): LinkContext => callbacks.linkContext?.() ?? {}
  // Same arguments as live preview → the walker's memo answers block checks.
  const blocksOf: BlocksOf = (state) =>
    decorateDocument(state.doc.toString(), plugins, links()).blocks
  const preview = livePreview(plugins, links)
  const text = opts.placeholder ?? DEFAULT_PLACEHOLDER

  const extension: Extension = [
    Prec.high(
      keymap.of(
        worldnotesKeymap({
          blocksOf,
          onLinkField: () => callbacks.onLinkField?.(),
          onSave: () => callbacks.onSave?.(),
        }),
      ),
    ),
    keymap.of(pluginKeyBindings(plugins)),
    // After the plugins (list/table Tab), before the CM6 defaults.
    keymap.of([{ key: 'Tab', run: insertIndentSpaces, preventDefault: true }]),
    keymap.of(baseKeymap),
    history(opts.historyDepth === undefined ? {} : { minDepth: opts.historyDepth }),
    EditorView.lineWrapping,
    placeholder(() => {
      const el = document.createElement('span')
      el.className = 'wn-placeholder'
      el.textContent = text
      return el
    }),
    preview.extension,
    tableControls(plugins),
    opts.extra ?? [],
    linkClicks(preview, callbacks),
    pasteAndDrop(callbacks, opts.fetchOriginals ?? false),
    EditorView.contentAttributes.of({
      class: 'wn-editor',
      'aria-label': 'Page editor',
      spellcheck: 'true',
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) callbacks.onDocChange?.(u)
      if (u.selectionSet) callbacks.onSelectionChange?.(u)
    }),
  ]
  return { extension, preview, callbacks, blocksOf }
}

/** A fresh page state (empty history) over the shared extension set. */
export function createPageState(doc: string, ext: EditorExtensions): EditorState {
  return EditorState.create({ doc, extensions: ext.extension })
}

/** Re-run decorations after link state (existence, base) changed. */
export function refreshLinks(view: EditorView): void {
  view.dispatch({ effects: refreshDecorations.of(null) })
}
