import type {
  ContentPlugin,
  BlockRegion,
  LinkContext,
  PageExists,
  UIPlugin,
  PluginManifest,
  PageStore,
  EditorOptions,
  EditorInstance,
} from './types'
import { createMemoryPageStore } from './memory-page-store'
import { defaultPlugins, defaultUiPlugins } from './plugins/defaults'
import { PluginRegistry } from './plugin-registry'
import type { EditorDOM } from './editor-dom'
import { createEditorDOM } from './editor-dom'
import { createEditorState } from './editor-state'
import { applyTrailNavigation, pageAddressToSlug, seedContentFor } from './editor-navigation'
import { createNotificationSystem } from './notifications'
import { createEditorSave } from './editor-save'
import { createChromeSync } from './editor-chrome-sync'
import { createPageMover } from './editor-page-move'
import { decorateDocument } from './decorate'
import { pageTitle, titleOfDoc } from './page-title'
import { createEditorExtensions, createPageState, refreshLinks } from './cm6/view'
import { createPageSessions } from './cm6/page-sessions'
import { insertImages } from './cm6/images'
import { formatAction } from './cm6/commands'
import type { ImageInput } from './editor-image'
import { createEditorToolbar } from './editor-toolbar'
import { createLinkController } from './editor-link'
import { wikiLinkBase } from '../shared/slug'
import { Annotation } from '@codemirror/state'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { ViewUpdate } from '@codemirror/view'
import { redo, redoDepth, undo, undoDepth } from '@codemirror/commands'

// ─── EditorBuilder ────────────────────────────────────────────────────────────

/**
 * Fluent builder returned by createEditor().
 * Chain .use(), .withStorage(), then call .mount() to get a live EditorInstance.
 */
export class EditorBuilder {
  private readonly el: HTMLElement
  private registry = new PluginRegistry()
  private pageStore: PageStore | null = null
  private options: EditorOptions = {}
  private _mounted = false
  private _slotElements: Record<string, HTMLElement> | null = null

  constructor(el: HTMLElement, options: EditorOptions = {}) {
    this.el = el
    this.options = options
    if (options.pageStore) this.pageStore = options.pageStore
    // Register default plugins via registry (D-09: order preserved, conflict-free)
    for (const plugin of defaultPlugins) {
      this.registry.register(plugin)
    }
    // Built-in UI plugins (shortcuts help overlay)
    for (const uiPlugin of defaultUiPlugins()) {
      this.registry.register(uiPlugin)
    }
  }

  /**
   * Register a plugin manifest (or replace a built-in by matching name).
   * Validates semver, detects conflicts, and fires lifecycle hooks.
   *
   * @param manifest - PluginManifest to register
   * @throws Error if version is invalid or a token/slot conflict is detected
   */
  use(manifest: PluginManifest): this {
    this.registry.register(manifest)

    // Post-mount: call onMount for UI plugins immediately (D-08)
    if (this._mounted && manifest.kind === 'ui' && this._slotElements) {
      for (const slot of manifest.slots) {
        const el = this._slotElements[slot]
        if (el) {
          manifest.onMount(el)
        }
      }
    }

    return this
  }

  /**
   * Remove all registered plugins and start fresh.
   * Note: does NOT call onDestroy on removed plugins.
   * Call mount() afterward to re-initialize the editor.
   */
  clearPlugins(): this {
    this.registry.clear()
    return this
  }

  /**
   * Replace the page store backend.
   *
   * @param store - Any object implementing PageStore
   */
  withPageStore(store: PageStore): this {
    this.pageStore = store
    return this
  }

  /**
   * Mount the editor into the provided element and return a live EditorInstance.
   * Injects required styles, sets up event listeners, and loads the initial page.
   */
  async mount(): Promise<EditorInstance> {
    const uiPlugins = this.registry
      .allUIPlugins()
      .sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))

    const instance = await mountEditor(
      this.el,
      this.registry.allContentPlugins(),
      uiPlugins,
      this.pageStore ?? createMemoryPageStore(),
      this.options,
    )

    // Store slot element references for post-mount plugin registration
    this._mounted = true
    this._slotElements = {
      'wn-header': this.el.querySelector('.wn-header') as HTMLElement,
      'wn-toolbar': this.el.querySelector('.wn-toolbar') as HTMLElement,
      'wn-overlay': this.el.querySelector('.wn-overlay') as HTMLElement,
      'wn-left-sidepanel': this.el.querySelector('.wn-left-sidepanel') as HTMLElement,
      'wn-right-sidepanel': this.el.querySelector('.wn-right-sidepanel') as HTMLElement,
      'wn-footer': this.el.querySelector('.wn-footer') as HTMLElement,
    }

    return instance
  }
}

// ─── createEditor ─────────────────────────────────────────────────────────────

/**
 * Entry point. Returns an EditorBuilder for the given element.
 *
 * @param el      - The container element; will be replaced with the editor DOM
 * @param options - Optional configuration (storage, initialPage, callbacks, etc.)
 *
 * @example
 * const editor = createEditor(document.getElementById('app'))
 *   .use(myCustomPlugin)
 *   .withPageStore(myStore)
 *   .mount()
 */
export function createEditor(el: HTMLElement, options: EditorOptions = {}): EditorBuilder {
  return new EditorBuilder(el, options)
}

/** Marks `setContent` (server text): undoable, but never schedules a save. */
const externalContent = Annotation.define<boolean>()

/** UI plugin slot elements of the shell. */
function slotElements(dom: EditorDOM): Record<string, HTMLElement> {
  return {
    'wn-header': dom.header,
    'wn-toolbar': dom.toolbar,
    'wn-overlay': dom.overlay,
    'wn-left-sidepanel': dom.leftSidepanel,
    'wn-right-sidepanel': dom.rightSidepanel,
    'wn-footer': dom.footer,
  }
}

async function mountEditor(
  container: HTMLElement,
  contentPlugins: ContentPlugin[],
  uiPlugins: UIPlugin[],
  pageStore: PageStore,
  options: EditorOptions,
): Promise<EditorInstance> {
  const state = createEditorState(options)
  const dom = createEditorDOM(container, options.theme, options.themeAppend)
  const notifications = createNotificationSystem(dom.container)

  // The CM6 view replaces the contenteditable surface inside the column;
  // CM6 shows its own `.wn-placeholder` inside the empty document.
  const host = document.createElement('div')
  host.className = 'wn-cm-host'
  dom.editorDiv.replaceWith(host)
  dom.placeholder.remove()

  // ── Link state ────────────────────────────────────────────────────────
  // A fresh `pageExists` identity per existence answer: the walker memoises
  // on it, so a new identity is what makes the refresh re-class links.
  const resolver = options.pageExists
  const makePageExists = (): PageExists | undefined =>
    resolver &&
    ((slug) => {
      resolver.request([slug])
      return resolver.exists(slug)
    })
  let pageExists = makePageExists()
  /** The page whose state the view shows. */
  let shown = state.getCurrentPage()
  const linkContext = (): LinkContext => ({
    linkBase: wikiLinkBase(shown, options.homeSlug),
    pageExists,
  })

  const ext = createEditorExtensions({
    plugins: contentPlugins,
    callbacks: { linkContext },
    historyDepth: options.historyDepth,
  })
  const blocksOf = (s: EditorState): BlockRegion[] =>
    decorateDocument(s.doc.toString(), contentPlugins, linkContext()).blocks
  const sessions = createPageSessions((doc) => createPageState(doc, ext))
  const seed = (page: string): string => seedContentFor(page, options.homeSlug)

  // ── Initial page (before the view exists: one paint) ───────────────────
  const initialText =
    options.initialContent ?? (await pageStore.load(shown)) ?? seed(shown)
  const view = new EditorView({ parent: host, state: sessions.fresh(shown, initialText) })

  /** The live state of `page`: the view's for the shown page, else its session. */
  const stateOf = (page: string): EditorState | undefined =>
    page === shown ? view.state : sessions.get(page)
  const textOf = (page: string): string | undefined => stateOf(page)?.doc.toString()

  const save = createEditorSave({
    store: pageStore,
    textOf,
    currentPage: () => shown,
    debounceMs: options.saveDebounceMs,
    onSave: options.onSave,
    onError: () => notifications.notify({ message: 'Failed to save page', type: 'error' }),
  })

  const chrome = createChromeSync({
    dom,
    state,
    options,
    loadedTitle(slug) {
      if (slug === shown) {
        return titleOfDoc(
          decorateDocument(view.state.doc.toString(), contentPlugins, linkContext()).doc,
          slug,
        )
      }
      const text = sessions.get(slug)?.doc.toString()
      return text === undefined ? undefined : pageTitle(text, slug, contentPlugins)
    },
    onCrumb: (page) => void open(page).catch(reportLoadFailure),
  })

  // ── Navigation ─────────────────────────────────────────────────────────

  /** Swap the view to `page`'s session (already present), caret at the start. */
  function show(page: string): void {
    sessions.set(shown, view.state)
    shown = page
    view.setState(sessions.get(page)!)
    view.dispatch({ selection: { anchor: 0 } })
    chrome.paint()
    swapped()
    options.onPageLoad?.(page, view.state.doc.toString())
  }

  /** `setState` fires no view callbacks: re-sync the toolbar and the link field. */
  function swapped(): void {
    link.check()
    toolbar.refresh()
  }

  /** Session hit (undo kept), else load from the store or seed. */
  async function ensureSession(page: string): Promise<string> {
    let target = pageStore.canonicalOf?.(page) ?? page
    if (stateOf(target)) return target
    const stored = await pageStore.load(target)
    // Moved pages: the load may have learned where the page lives now.
    target = pageStore.canonicalOf?.(target) ?? target
    if (!stateOf(target)) sessions.fresh(target, stored ?? seed(target))
    return target
  }

  /** Show `page` at the current trail (breadcrumb crumbs). */
  async function open(page: string): Promise<void> {
    const target = await ensureSession(page)
    show(target)
  }

  async function navigateTo(page: string): Promise<void> {
    const canonical = pageAddressToSlug(page)
    if (canonical === null) {
      notifications.notify({
        id: 'wn-nav',
        message: `"${page}" is not a valid page address.`,
        type: 'warning',
        duration: 3000,
      })
      return
    }
    // Load BEFORE touching the trail: a rejecting store leaves the editor
    // exactly as it was.
    const target = await ensureSession(canonical)
    if (target !== canonical) {
      notifications.notify({
        id: 'wn-nav',
        message: `/${canonical} moved to /${target}`,
        type: 'info',
        duration: 3000,
      })
    }
    applyTrailNavigation(state, target)
    show(target)
  }

  function reportLoadFailure(e: unknown): void {
    console.error('worldnotes: navigation failed', e)
    notifications.notify({
      id: 'wn-nav',
      message: 'Failed to load the page — you are still on the previous one.',
      type: 'error',
      duration: 3000,
    })
  }

  const navigate = (page: string): void => void navigateTo(page).catch(reportLoadFailure)

  // ── Page moves ─────────────────────────────────────────────────────────

  const mover = createPageMover({
    state,
    pageStore,
    notifications,
    options,
    flushSaves: () => save.flush(),
    retargetSave: (from, to) => save.retarget(from, to),
    renameSession(from, to) {
      if (from === shown) {
        sessions.set(shown, view.state)
        shown = to
      }
      sessions.rename(from, to)
    },
    dropSession: (slug) => sessions.drop(slug),
    textOf,
    reloadSession(slug, text) {
      const fresh = sessions.fresh(slug, text)
      if (slug === shown) {
        view.setState(fresh)
        swapped()
      }
    },
    refresh() {
      // The link base follows the page's new address.
      refreshLinks(view)
      chrome.paint()
      link.check()
    },
  })
  if (mover.canMove()) chrome.setMoveHandler((to) => mover.movePage(to))

  // ── Images ─────────────────────────────────────────────────────────────

  const upload = options.imageUploader
  const runImages = (inputs: readonly ImageInput[]): Promise<void> =>
    upload
      ? insertImages(inputs, {
          view,
          currentPage: () => shown,
          blocksOf,
          upload,
          fetchOriginal: options.imageFetcher,
          notify: (o) => notifications.notify(o),
          dismiss: (id) => notifications.dismiss(id),
        })
      : Promise.resolve()

  // ── Toolbar and link field ─────────────────────────────────────────────
  // The link field takes the toolbar row while open (buttons hidden); the
  // Link button and Ctrl+K both open it.

  const tokenDefs = contentPlugins.flatMap((p) => p.tokens)
  const link = createLinkController({
    host: dom.toolbar,
    view,
    defs: tokenDefs,
    blocksOf,
    currentPage: () => shown,
    getLinkBase: () => wikiLinkBase(shown, options.homeSlug),
    suggest: pageStore.suggest?.bind(pageStore),
    onOpenChange: (isOpen) => toolbar.setHidden(isOpen),
    onDropped: () =>
      notifications.notify({ message: 'The page changed: link not added.', type: 'warning' }),
  })
  const toolbar = createEditorToolbar({
    host: dom.toolbar,
    view,
    defs: tokenDefs,
    blocksOf,
    format: (action) => formatAction(view, action, blocksOf, contentPlugins),
    openLink: () => link.open(),
    insertImages: upload ? (files) => runImages(files) : undefined,
  })

  // ── View callbacks ─────────────────────────────────────────────────────

  Object.assign(ext.callbacks, {
    onDocChange(u: ViewUpdate) {
      if (!u.transactions.some((tr) => tr.annotation(externalContent))) save.schedule(shown)
      chrome.docChanged()
      link.check()
      toolbar.schedule()
    },
    onSelectionChange: () => toolbar.schedule(),
    onLinkField: () => void link.open(),
    onNavigate: navigate,
    onSave: () => void save.saveNow(),
    ...(upload && {
      onPasteImages: (images: ImageInput[]) => void runImages(images),
      onDropImages(files: File[], pos: number | null, skipped: number) {
        if (pos !== null) view.dispatch({ selection: { anchor: pos } })
        if (skipped > 0) {
          notifications.notify({ message: 'Skipped files that are not images', type: 'warning' })
        }
        void runImages(files)
      },
    }),
  })

  chrome.paint()
  options.onPageLoad?.(shown, initialText)

  // ── UI plugins ─────────────────────────────────────────────────────────

  const slots = slotElements(dom)
  for (const plugin of uiPlugins) {
    for (const slot of plugin.slots) {
      const el = slots[slot]
      if (el) plugin.onMount(el)
    }
  }

  // ── Resolver subscriptions ─────────────────────────────────────────────

  const stopExistenceSync = resolver?.onChange(() => {
    pageExists = makePageExists()
    refreshLinks(view)
  })
  const stopTitleSync = options.pageTitles?.onChange(() => chrome.refreshTitles())

  // ── Public instance ────────────────────────────────────────────────────

  return {
    destroy() {
      stopExistenceSync?.()
      stopTitleSync?.()
      save.cancel()
      link.destroy()
      toolbar.destroy()
      view.destroy()
      notifications.destroy()
      for (const plugin of contentPlugins) {
        try {
          plugin.onDestroy?.()
        } catch (e) {
          console.error(`Plugin "${plugin.name}" onDestroy failed:`, e)
        }
      }
      for (const plugin of uiPlugins) {
        try {
          plugin.onDestroy?.()
        } catch (e) {
          console.error(`UI plugin "${plugin.name}" onDestroy failed:`, e)
        }
      }
      dom.container.innerHTML = ''
    },

    navigate,

    getCurrentPage: () => state.getCurrentPage(),

    getTrail: () => state.getTrail(),

    getContent: () => view.state.doc.toString(),

    setContent(content) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: content },
        annotations: externalContent.of(true),
      })
    },

    undo: () => undo(view),

    redo: () => redo(view),

    canUndo: () => undoDepth(view.state) > 0,

    canRedo: () => redoDepth(view.state) > 0,

    getSelection() {
      const { from, to } = view.state.selection.main
      return { text: view.state.sliceDoc(from, to), start: from, end: to }
    },

    notify: (opts) => notifications.notify(opts),

    dismiss: (toastId) => notifications.dismiss(toastId),

    pageMoved: (from, to) => mover.pageMoved(from, to),

    beginMovePage: () => chrome.openMoveField(),

    async insertImages(files) {
      if (!upload) {
        notifications.notify({ message: 'Image upload is not available', type: 'error' })
        return
      }
      await runImages(files)
    },
  }
}
