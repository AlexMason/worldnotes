import type {
  ContentPlugin,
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
import { createSessionNavigation } from './editor-session-nav'
import type { SessionNavHooks } from './editor-session-nav'
import { createNotificationSystem } from './notifications'
import { createEditorSave } from './editor-save'
import { createChromeSync } from './editor-chrome-sync'
import { createPageMover } from './editor-page-move'
import { decorateDocument } from './decorate'
import { pageTitle, titleOfDoc } from './page-title'
import { createEditorExtensions, createPageState, refreshLinks } from './cm6/view'
import type { EditorCallbacks } from './cm6/view'
import { createPageSessions } from './cm6/page-sessions'
import { insertImages } from './cm6/images'
import { formatAction } from './cm6/commands'
import type { ImageInput } from './editor-image'
import { minimalChange } from './text-edit'
import { createEditorToolbar } from './editor-toolbar'
import { createLinkController } from './editor-link'
import { wikiLinkBase } from '../shared/slug'
import { Annotation } from '@codemirror/state'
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

  const ext = createEditorExtensions({
    plugins: contentPlugins,
    callbacks: {},
    historyDepth: options.historyDepth,
    fetchOriginals: !!options.imageFetcher,
  })
  const { blocksOf } = ext
  const sessions = createPageSessions((doc) => createPageState(doc, ext))
  const nav = createSessionNavigation({ state, sessions, pageStore, notifications, options })
  const linkContext = (): LinkContext => ({
    linkBase: wikiLinkBase(nav.shown(), options.homeSlug),
    pageExists,
  })
  ext.callbacks.linkContext = linkContext

  // ── Initial page ───────────────────────────────────────────────────────
  const view = await nav.mount(dom.cmHost)

  const save = createEditorSave({
    store: pageStore,
    textOf: nav.textOf,
    currentPage: nav.shown,
    debounceMs: options.saveDebounceMs,
    onSave: options.onSave,
    onError: () => notifications.notify({ message: 'Failed to save page', type: 'error' }),
  })

  const chrome = createChromeSync({
    dom,
    state,
    options,
    loadedTitle(slug) {
      if (slug === nav.shown()) {
        return titleOfDoc(
          decorateDocument(view.state.doc.toString(), contentPlugins, linkContext()).doc,
          slug,
        )
      }
      const text = sessions.get(slug)?.doc.toString()
      return text === undefined ? undefined : pageTitle(text, slug, contentPlugins)
    },
    onCrumb: nav.open,
  })

  // ── Images ─────────────────────────────────────────────────────────────

  const upload = options.imageUploader
  const runImages = (inputs: readonly ImageInput[]): Promise<void> =>
    upload
      ? insertImages(inputs, {
          view,
          currentPage: nav.shown,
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
    currentPage: nav.shown,
    getLinkBase: () => wikiLinkBase(nav.shown(), options.homeSlug),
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

  // ── Chrome hooks ───────────────────────────────────────────────────────

  Object.assign(nav.hooks, {
    onShown: () => chrome.paint(),
    onSwapped() {
      link.check()
      toolbar.refresh()
    },
  } satisfies SessionNavHooks)

  // ── Page moves ─────────────────────────────────────────────────────────

  const mover = createPageMover({
    state,
    pageStore,
    notifications,
    options,
    flushSaves: () => save.flush(),
    retargetSave: (from, to) => save.retarget(from, to),
    renameSession: nav.rename,
    dropSession: (slug) => sessions.drop(slug),
    textOf: nav.textOf,
    reloadSession: nav.reload,
    refresh() {
      // The link base follows the page's new address.
      refreshLinks(view)
      chrome.paint()
      link.check()
    },
  })
  if (mover.canMove()) chrome.setMoveHandler((to) => mover.movePage(to))

  // ── View callbacks ─────────────────────────────────────────────────────

  Object.assign(ext.callbacks, {
    onDocChange(u) {
      if (!u.transactions.some((tr) => tr.annotation(externalContent))) {
        save.schedule(nav.shown())
      }
      chrome.docChanged()
      link.check()
      toolbar.schedule()
    },
    onSelectionChange: () => toolbar.schedule(),
    onLinkField: () => void link.open(),
    onOpenPage: nav.navigate,
    onSave: () => void save.saveNow(),
    ...(upload && {
      onPasteImages: (images: ImageInput[]) => void runImages(images),
      onDropImages(files: File[], pos: number | null, skipped: number) {
        if (skipped > 0) {
          notifications.notify({ message: 'Skipped files that are not images', type: 'warning' })
        }
        if (files.length === 0) return
        if (pos !== null) view.dispatch({ selection: { anchor: pos } })
        void runImages(files)
      },
    }),
  } satisfies EditorCallbacks)

  chrome.paint()
  options.onPageLoad?.(nav.shown(), view.state.doc.toString())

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

    navigate: nav.navigate,

    getCurrentPage: () => state.getCurrentPage(),

    getTrail: () => state.getTrail(),

    getContent: () => view.state.doc.toString(),

    setContent(content) {
      // Minimal change (Decision 9): the caret and decorations outside the
      // differing span stay put.
      view.dispatch({
        changes: minimalChange(view.state.doc.toString(), content),
        annotations: externalContent.of(true),
      })
    },

    isSaving: () => save.busy(),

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
