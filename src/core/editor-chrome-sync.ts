// ─── Editor chrome sync — breadcrumb, titles, move field ────────────────────
// Paints the header trail for the CM6 editor and keeps it (and the host's tab
// title via `onTitleChange`) in step with the page: titles come from the
// page's first H1, read off the walker's cached document model for the page
// in the view and from a title-only pass for other loaded pages; crumbs of
// pages this editor never loaded use the stored-title resolver.

import type { EditorOptions } from './types'
import type { EditorStateAPI } from './editor-state'
import type { EditorDOM } from './editor-dom'
import { renderBreadcrumb } from './breadcrumb'
import { openPageMoveField } from './page-move-field'
import { slugDisplayName } from '../shared/slug'

export interface ChromeSyncDeps {
  dom: EditorDOM
  state: EditorStateAPI
  options: Pick<EditorOptions, 'homeLabel' | 'pageTitles' | 'onTrailChange' | 'onTitleChange'>
  /** Live title of a page the editor holds, or undefined when it holds none. */
  loadedTitle(slug: string): string | undefined
  /** A non-active crumb was activated (the trail is already truncated). */
  onCrumb(page: string): void
}

export interface ChromeSync {
  /** Repaint after the trail changed (fires `onTrailChange`, then the title). */
  paint(): void
  /** Repaint labels in place (title answers arrived, H1 edited); skipped while
   *  the move field occupies the breadcrumb. */
  refreshTitles(): void
  /** The current page's text changed: repaint only if its title did. */
  docChanged(): void
  /** Enable the move affordance with the handler that performs a move. */
  setMoveHandler(handler: (to: string) => Promise<string | null>): void
  /** Open the inline move field; no-op without a handler. */
  openMoveField(): void
}

export function createChromeSync(deps: ChromeSyncDeps): ChromeSync {
  const { dom, state, options } = deps
  let moveHandler: ((to: string) => Promise<string | null>) | null = null
  let moveFieldOpen = false
  let paintedPage: string | null = null
  let paintedTitle: string | null = null
  let reportedTitle: string | null = null

  function titleOf(slug: string, unknown?: string[]): string {
    const live = deps.loadedTitle(slug)
    if (live !== undefined) return live
    const stored = options.pageTitles?.title(slug)
    if (stored === undefined) unknown?.push(slug)
    return stored ?? slugDisplayName(slug)
  }

  function paintCrumbs(): void {
    moveFieldOpen = false
    const trail = state.getTrail()
    const unknown: string[] = []
    renderBreadcrumb(dom.breadcrumb, dom.container, trail, {
      homeLabel: options.homeLabel,
      // Crumb i addresses the page at the joined trail prefix.
      label: (i) => titleOf(trail.slice(1, i + 1).join('/'), unknown),
      onCrumb: (i) => {
        state.truncateTrail(i)
        deps.onCrumb(state.getCurrentPage())
      },
      ...(moveHandler ? { onEditActive: openMoveField } : {}),
    })
    if (unknown.length > 0) options.pageTitles?.request(unknown)
    paintedPage = state.getCurrentPage()
    paintedTitle = titleOf(paintedPage)
  }

  function reportTitle(): void {
    if (paintedTitle === null || paintedTitle === reportedTitle) return
    reportedTitle = paintedTitle
    options.onTitleChange?.(paintedTitle)
  }

  function paint(): void {
    paintCrumbs()
    options.onTrailChange?.(state.getTrail())
    reportTitle()
  }

  function refreshTitles(): void {
    if (moveFieldOpen) return
    paintCrumbs()
    reportTitle()
  }

  function docChanged(): void {
    const page = state.getCurrentPage()
    if (page === paintedPage && titleOf(page) !== paintedTitle) refreshTitles()
  }

  function openMoveField(): void {
    const submit = moveHandler
    if (!submit) return
    dom.container.querySelectorAll('details[open]').forEach((open) => {
      ;(open as HTMLDetailsElement).open = false
    })
    moveFieldOpen = true
    openPageMoveField(dom.breadcrumb, {
      current: state.getCurrentPage(),
      submit,
      close: paint,
    })
  }

  return {
    paint,
    refreshTitles,
    docChanged,
    setMoveHandler: (handler) => {
      moveHandler = handler
    },
    openMoveField,
  }
}
