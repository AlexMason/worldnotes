// ─── Token ───────────────────────────────────────────────────────────────────

/**
 * A single matched unit of content produced by the tokenizer.
 *
 * @property type   - Unique string identifying the token kind (e.g. 'bold', 'wiki-link')
 * @property raw    - The full original matched string from source text
 * @property groups - Regex capture groups; index 0 is the first capturing group
 */
export interface Token {
  type: string
  raw: string
  groups: string[]
  /**
   * Non-serialized annotation emitted by BlockDef.parseLine for its own
   * render/renderToHTML pair (e.g. table cell alignments). NEVER part of the
   * source text: fidelity accounting uses `raw` only. Must not leak into
   * HTML output by anything but its owning plugin.
   */
  meta?: unknown
}

// ─── Token Definition ────────────────────────────────────────────────────────

/**
 * Describes how to detect a token type in raw text.
 *
 * @property type    - Token type name this definition produces
 * @property pattern - Regex used to find the token; must NOT use the 'g' flag
 */
export interface TokenDef {
  type: string
  pattern: RegExp
}

/**
 * Helpers a BlockDef matcher may consult, supplied by the document builder.
 */
export interface BlockHelpers {
  /**
   * True when the line matches NO registered line-level (`^`-anchored) token
   * def (headings, hr, blockquote, list items, …). Region starts are only
   * eligible on plain lines so the block pass can never swallow line-level
   * grammar (which it out-runs by scanning first).
   */
  isPlainLine(line: string): boolean
}

/**
 * Detection + declarative rendering metadata for a MULTI-LINE block region
 * (fenced code, tables). Deliberately DATA, not structural hooks: the two
 * renderers group region lines generically (wrapper element, per-line
 * classes, data-block attr), and region lines are tokenized by
 * `buildDocument` itself — so `data-line`/`<br>` emission lives in exactly
 * one place per surface and cross-surface parity is structural.
 *
 * @property type          - Region type id, emitted as data-block="<type>"
 * @property match         - Given all source lines and a candidate start
 *                           index, return the region's inclusive endLine plus
 *                           parsed state, or null. MUST return null unless
 *                           helpers.isPlainLine(lines[start]).
 * @property lineMode      - 'verbatim': the line renders as its raw text
 *                           (single text token — NO inline parsing, this is
 *                           what makes fences code-safe).
 *                           'token': buildDocument calls parseLine for the
 *                           line's tokens (e.g. table rows → cell groups).
 * @property parseLine     - Required for 'token' lines; returns tokens whose
 *                           raw concatenation EXACTLY equals the source line
 *                           (text-fidelity rule — data-raw stays a
 *                           token-span mechanism, never a line mechanism).
 * @property lineTokenType - Token type parseLine emits; registered in the
 *                           plugin map so normal render/renderToHTML handle it
 * @property wrapperClass  - Class for the generic wrapper div
 * @property lineClass     - Optional per-line class (fence vs content, header
 *                           vs separator vs body row)
 * @property inactiveLineClass - Optional editor-only per-line class applied
 *                           while the line is collapsed (table separator
 *                           zero-height); the reader never uses it
 */
export interface BlockDef {
  type: string
  match(
    lines: string[],
    start: number,
    helpers: BlockHelpers,
  ): { endLine: number; state?: unknown } | null
  lineMode(index: number, state?: unknown): 'verbatim' | 'token'
  parseLine?(index: number, state?: unknown): Token[]
  lineTokenType?: string
  wrapperClass: string
  lineClass?(index: number, state?: unknown): string | undefined
  inactiveLineClass?(index: number, state?: unknown): string | undefined
}

/**
 * A matched block region over source line indices (inclusive).
 */
export interface BlockRegion {
  type: string
  def: BlockDef
  plugin: ContentPlugin
  startLine: number
  endLine: number
  state?: unknown
}

/**
 * Document model produced by buildDocument: per-line tokens (region lines
 * carry block-emitted tokens, everything else is line-tokenized as usual)
 * plus the ordered, non-overlapping list of block regions.
 */
export interface DocModel {
  lines: Token[][]
  blocks: BlockRegion[]
}

// ─── Page Store ──────────────────────────────────────────────────────────────

/**
 * Async source of page content — the boundary between the editor and its
 * persistence backend (HTTP API, in-memory store, test fixtures).
 *
 * Replaces the former StorageAdapter + Yjs-bridge persistence model.
 *
 * @method load        - Fetch raw Markdown for a page; null when it does not exist
 * @method save        - Persist raw Markdown for a page (whole-document write)
 * @method move        - Optional: move a page (and its subtree) to a new slug,
 *                       rewriting links everywhere. Without it the editor
 *                       offers no move affordance.
 * @method canonicalOf - Optional: the page a `load(page)` actually landed on
 *                       (a moved page's former slug resolves to its current
 *                       one); identity when unknown.
 * @method suggest     - Optional: pages whose NAME (slug or title) contains
 *                       `query`, for the link field's suggestions. Without it
 *                       the field simply offers none.
 */
export interface PageStore {
  load(page: string): Promise<string | null>
  save(page: string, content: string): Promise<void>
  move?(from: string, to: string): Promise<PageMoveResult>
  canonicalOf?(page: string): string
  suggest?(query: string, limit: number): Promise<PageSuggestion[]>
}

/** One page offered as a link target: its slug and display title. */
export interface PageSuggestion {
  slug: string
  title: string
}

/**
 * Outcome of `PageStore.move`. `moved` lists every relocated page (the page
 * itself first, then its subtree); `rewritten` the NEW slugs of pages whose
 * content changed because their links were rewritten.
 */
export type PageMoveResult =
  | { ok: true; moved: { from: string; to: string }[]; rewritten: string[] }
  | { ok: false; error: string }

/**
 * Optional transport for photos the user pastes, drops or picks. Receives the
 * raw file; the implementation (client: prepare + POST) returns the stored
 * image's URL, plus an optional `notice` for the user when something was lost
 * (e.g. an oversize animated GIF kept as a still). Rejects with an `Error`
 * whose message is shown to the user. Without one the editor offers no image
 * upload.
 */
export type ImageUploader = (file: File) => Promise<{ url: string; notice?: string }>

/**
 * Optional retriever for the ORIGINAL behind a pasted image: a browser's
 * "Copy image" puts only a still PNG on the clipboard plus the source URL in
 * `text/html`, so an animated GIF's frames are never on the clipboard. Given
 * that URL the host returns the original `File`, or rejects with an `Error`
 * whose message is shown to the user (the paste then inserts nothing). Without
 * one the pasted still is uploaded as is.
 */
export type ImageFetcher = (url: string) => Promise<File>

// ─── Page Existence ──────────────────────────────────────────────────────────

/**
 * Async-backed answer source for "does this page exist?" (link styling).
 * Core stays transport-agnostic: the client supplies a fetch-backed one.
 *
 * @method exists   - Cached answer: true/false, or undefined while unknown
 * @method request  - Ask for (re)resolution of slugs; idempotent, cheap to call on every render
 * @method onChange - Subscribe to answers that changed; returns an unsubscribe function
 */
export interface PageExistenceResolver {
  exists(slug: string): boolean | undefined
  request(slugs: readonly string[]): void
  onChange(listener: () => void): () => void
}

/**
 * Async source of stored page titles for breadcrumb crumbs of pages the
 * editor has not loaded (ancestors). Loaded pages are named from their
 * buffer. Same shape as {@link PageExistenceResolver}.
 *
 * @method title    - Cached title, or undefined while unknown (or missing page)
 * @method request  - Ask for slugs' titles; idempotent, cheap to call on every repaint
 * @method onChange - Subscribe to new answers; returns an unsubscribe function
 */
export interface PageTitleResolver {
  title(slug: string): string | undefined
  request(slugs: readonly string[]): void
  onChange(listener: () => void): () => void
}

/** Existence lookup: `false` = missing, `true` = exists, `undefined` = unknown. */
export type PageExists = (slug: string) => boolean | undefined

/**
 * Link state shared by both render surfaces (reader HTML + editor DOM).
 *
 * @property pageExists - Existence lookup for internal page links: `false` =
 *   the target page is known not to exist (link gets `wn-link-missing`),
 *   `true` = exists, `undefined` or absent = unknown (rendered like an
 *   existing page).
 * @property linkBase - Slug that relative wiki links (`[[beta]]`) resolve
 *   under — the page being rendered (see `wikiLinkBase`). Absent or null =
 *   site root.
 */
export interface LinkContext {
  pageExists?: PageExists
  linkBase?: string | null
}

// ─── Editor Context ───────────────────────────────────────────────────────────

/**
 * Runtime context passed to plugins at render time and on navigation events.
 * Gives plugins read/write access to the editor's navigation and world state.
 *
 * @method navigate       - Push a new page onto the trail and navigate to it
 * @method getTrail       - Return the current breadcrumb trail (flat path segments)
 * @method getCurrentPage - Return the full current page name
 * @method getWorld       - Return a snapshot of all in-memory page content
 * @method getPageText    - Return raw Markdown for a page ('' if unknown)
 * @method setPageText    - Replace a page's whole content (undo-recorded)
 */
export interface EditorContext extends LinkContext {
  navigate(page: string): void
  getTrail(): string[]
  getCurrentPage(): string
  getWorld(): Record<string, string>
  getPageText(page: string): string
  setPageText(page: string, content: string): void
  /**
   * Render inline markdown text (tokenize + render through inline plugins).
   * Optional — plugins that need to render inline content within line-level
   * tokens (headings, blockquotes) should guard with optional chaining.
   * Falls back to plain textContent when not provided.
   */
  renderInline?(text: string): DocumentFragment
}

/**
 * Minimal context for DOM-free static HTML rendering.
 *
 * @method renderInline - Render inline markdown text as an HTML string
 */
export interface StaticRenderContext extends LinkContext {
  renderInline(text: string): string
}

// ─── Decorations (editor live preview, DOM-free) ─────────────────────────────

/**
 * - `line`    — class on the whole line (zero width; the walker anchors it at
 *               the line start).
 * - `mark`    — class/attrs on a source range, always visible.
 * - `hide`    — grammar punctuation: removed while the line is collapsed,
 *               dimmed (`wn-punct`) while the line is active.
 * - `replace` — like `hide`, but the collapsed state shows `widget`.
 * - `widget`  — zero-width widget at `from` (`widget` required).
 */
export type SpanKind = 'line' | 'mark' | 'hide' | 'replace' | 'widget'

export type WidgetSpec =
  | { type: 'text'; text: string; cls: string }
  | { type: 'image'; src: string; alt: string }
  | { type: 'cell-spacer'; width: string }

/** One decoration decision for a source range of a token. */
export interface DecorationSpan {
  kind: SpanKind
  /** Relative to the token start (the walker makes it absolute). */
  from: number
  to: number
  cls?: string
  /** Applied only while the line is collapsed. */
  inactiveCls?: string
  /** Applied only while the line is active. */
  activeCls?: string
  attrs?: Record<string, string>
  widget?: WidgetSpec
}

/** Context every plugin `decorate` receives. */
export interface DecorateContext extends LinkContext {
  /** Spans for inline content starting at `at` within the current token. */
  decorateInline(text: string, at: number): DecorationSpan[]
}

// ─── Pure key commands ─────────────────────────────────────────────────────────

/** Selection as source offsets (CM6 semantics: anchor stays, head moves). */
export interface TextSelection {
  anchor: number
  head: number
}

/** Replace `[from, to)` of the source with `insert`, then select `selection`. */
export interface TextEdit {
  from: number
  to: number
  insert: string
  selection: TextSelection
}

/**
 * A DOM- and CM6-free editing command over the page source. Returns null when
 * it does not apply (the next binding / default handling runs).
 */
export type TextCommand = (
  text: string,
  sel: TextSelection,
  ctx: { plugins: ContentPlugin[] },
) => TextEdit | null

/** A plugin key binding; `key` uses CM6 key names, e.g. 'Enter', 'Shift-Tab'. */
export interface PluginKeyBinding {
  key: string
  run: TextCommand
}

/**
 * Context for rewriting link SOURCE when pages move (src/core/link-rewrite.ts).
 * The linking page itself may be moving, so its link base is given both
 * before and after the move.
 *
 * @property oldBase - Link base of the linking page before the move (wikiLinkBase)
 * @property newBase - Link base of the linking page after the move
 * @method   moved   - New slug of a moved page; undefined when `slug` did not move
 */
export interface LinkRewriteContext {
  oldBase: string | null
  newBase: string | null
  moved(slug: string): string | undefined
}

// ─── Plugin Lifecycle ──────────────────────────────────────────────────────────

/**
 * Optional lifecycle hooks shared by all plugin categories.
 *
 * @method onInit    - Called immediately after successful registration
 * @method onDestroy - Called before plugin removal or replacement
 */
export interface PluginLifecycle {
  onInit?(): void
  onDestroy?(): void
}

// ─── Content Plugin ───────────────────────────────────────────────────────────

/**
 * A content plugin tokenizes and renders inline or line-level text patterns.
 *
 * @property kind       - Discriminant: 'content'
 * @property version    - Semver version string (validated at registration)
 * @property tokens     - TokenDef[] this plugin introduces
 * @property render     - Converts a matched Token into a DOM node
 * @property onNavigate - Optional: called when a token element is interacted with
 * @property onUpdate   - Optional: called after each render cycle (content-specific)
 */
export interface ContentPlugin extends PluginLifecycle {
  name: string
  version: string
  kind: 'content'
  tokens: TokenDef[]
  /** Optional multi-line block detectors (see BlockDef). */
  blocks?: BlockDef[]
  render(token: Token, context: EditorContext): HTMLElement | Text
  /**
   * Optional: DOM-free editor decorations for a token (offsets relative to
   * the token start). The ONE editor decision site per token — reuse the same
   * helpers `renderToHTML` uses (href/src safety, link class).
   */
  decorate?(token: Token, context: DecorateContext): DecorationSpan[]
  onNavigate?(token: Token, context: EditorContext): boolean | void
  onUpdate?(): void
  /** Optional: pure key commands (adapted by the editor surface). */
  keymap?: PluginKeyBinding[]
  /**
   * Optional: intercept keyboard events before default handling.
   * Called for each content plugin (in registration order) on keydown.
   * Return { cursorOffset: number } to signal the event was consumed and
   * provide the new cursor position after the operation.
   * Return false/void to let the next plugin or default handler run.
   *
   * IMPORTANT: The plugin must persist changes via `context.setPageText()`
   * (whole-document replacement, undo-recorded). DOM changes alone will not
   * persist since there is no extractContentText pass after plugin keydown
   * handling.
   *
   * @param event   - The raw KeyboardEvent
   * @param context - EditorContext for document access
   */
  onKeydown?(event: KeyboardEvent, context: EditorContext): { cursorOffset: number } | false | void
  /**
   * Optional: render a token as an HTML string for DOM-free static rendering.
   * When provided, this enables the `renderDocumentToHTML` pipeline.
   *
   * @param token   - The matched token from the tokenizer
   * @param context - Static render context with renderInline for nested tokens
   * @returns       - HTML string representation of the token
   */
  renderToHTML?(token: Token, context: StaticRenderContext): string
  /**
   * Optional (link plugins only): source rewrite for page moves. Returns the
   * token's replacement raw markdown, or null to keep it unchanged. Grammar
   * stays here — the generic walker never parses link syntax itself.
   */
  rewriteLink?(token: Token, context: LinkRewriteContext): string | null
}

// ─── UI Plugin ─────────────────────────────────────────────────────────────────

/**
 * A UI plugin mounts DOM into named slots (toolbars, sidebars, overlays).
 *
 * @property kind     - Discriminant: 'ui'
 * @property version  - Semver version string (validated at registration)
 * @property slots    - Slot names this plugin claims
 * @property priority - Ordering within a slot (default 0, lower = first)
 * @property onMount  - Called with the slot's DOM element for mounting
 */
export interface UIPlugin extends PluginLifecycle {
  name: string
  version: string
  kind: 'ui'
  slots: string[]
  priority?: number
  onMount(slotEl: HTMLElement): void
}

// ─── Plugin Manifest (Discriminated Union) ────────────────────────────────────────

/**
 * A plugin manifest — the unified plugin registration type.
 *
 * Use discriminated union narrowing via `switch (manifest.kind)` for
 * exhaustiveness checking and type-safe field access.
 */
export type PluginManifest = ContentPlugin | UIPlugin

// ─── Editor Options ───────────────────────────────────────────────────────────

/**
 * Configuration passed to createEditor().
 *
 * @property pageStore      - PageStore backend for loading/saving pages (defaults to in-memory)
 * @property initialPage     - Page name to load on mount (defaults to 'home')
 * @property saveDebounceMs  - Milliseconds to debounce saves after input (default 600)
 * @property theme           - Optional CSS string that replaces the entire default stylesheet.
 *                            When provided, the injected <style id="worldnotes-styles"> element
 *                            contains this CSS instead of the default token-driven stylesheet.
 *                            When omitted (default), the --wn-* design token stylesheet is used.
 * @property onTrailChange   - Called whenever the breadcrumb trail changes
 * @property onPageLoad      - Called after a page is loaded into the editor
 * @property onSave          - Called after a page is successfully persisted
 */
export interface EditorOptions {
  pageStore?: PageStore
  /**
   * Photo upload transport. When present, pasting/dropping image files into
   * the editor (and the toolbar's Image button) uploads them through this and
   * inserts `![name](url)` at the caret. Omitted = paste/drop behave as plain
   * text editing and no image affordance is offered. See {@link ImageUploader}.
   */
  imageUploader?: ImageUploader
  /**
   * Original-image retriever for "Copy image" pastes (see {@link ImageFetcher}).
   * Only consulted when `imageUploader` is also set.
   */
  imageFetcher?: ImageFetcher
  initialPage?: string
  /**
   * Raw markdown for the initial page, already known to the client (SSR-embedded
   * in the shell). Seeding the buffer with it lets the editor paint the loaded
   * page synchronously instead of fetching it on mount. When omitted, the first
   * load falls back to the PageStore (and to the seeded defaults for new pages).
   */
  initialContent?: string
  /**
   * Source of page-existence answers for internal-link styling. Optional:
   * without it every link looks like an existing page. See
   * {@link PageExistenceResolver}.
   */
  pageExists?: PageExistenceResolver
  /**
   * Source of stored titles for breadcrumb crumbs of pages not loaded in
   * this editor. Optional: without it such crumbs show humanized slugs. See
   * {@link PageTitleResolver}.
   */
  pageTitles?: PageTitleResolver
  /**
   * The wiki's home page slug (server-configured), used as the breadcrumb
   * trail root. Defaults to 'home'. Navigation to any other page builds the
   * trail as [homeSlug, ...pathSegments] so the root crumb always points at
   * the real home page.
   */
  homeSlug?: string | null
  /**
   * Label for the breadcrumb root crumb (the site name, when branded).
   * Defaults to 'Home'.
   */
  homeLabel?: string
  saveDebounceMs?: number
  /**
   * Maximum number of undo states per page (default 50).
   * Older states are evicted via FIFO when the limit is reached.
   */
  historyDepth?: number
  /**
   * Optional CSS string that replaces the entire default stylesheet.
   * When provided, the injected <style id="worldnotes-styles"> element
   * contains this CSS instead of the default token-driven stylesheet.
   * When omitted (default), the --wn-* design token stylesheet is used.
   *
   * Use this for complete visual customization when token overrides
   * are insufficient.
   *
   * @example
   * // Replace the entire stylesheet with a custom theme
   * createEditor(el, {
   *   theme: '.wn-root { --wn-color-bg: #fff; --wn-color-fg: #111; } ...'
   * })
   */
  theme?: string
  /**
   * Optional CSS appended AFTER the stylesheet in its own
   * <style id="worldnotes-theme">. Unlike `theme`, the defaults stay in place
   * and this layer overrides them (tokens or rules) through the cascade —
   * the hook the server's admin theme gallery uses. `''` removes a
   * previously appended theme.
   *
   * @example
   * createEditor(el, { themeAppend: ':root { --wn-palette-accent: #b00; }' })
   */
  themeAppend?: string
  onTrailChange?: (trail: string[]) => void
  /**
   * The current page's title (first H1, else humanized slug) changed — on
   * mount, navigation, moves, and live as the H1 is edited. Fires after
   * `onTrailChange`.
   */
  onTitleChange?: (title: string) => void
  onPageLoad?: (page: string, content: string) => void
  onSave?: (page: string, content: string) => void
  /**
   * The current page moved (this editor's own move, or a store-detected move
   * from elsewhere when `result` is absent). Fires BEFORE the breadcrumb
   * repaints, so `onTrailChange` already sees the page at its new slug —
   * hosts update their URL (replaceState) and bookkeeping here.
   */
  onPageMoved?: (from: string, to: string, result?: PageMoveResult) => void
}

// ─── Toast Notifications ─────────────────────────────────────────────────────

/** Toast variant types. */
export type ToastType = 'info' | 'success' | 'warning' | 'error'

/** Screen corner for toast stacking. */
export type ToastPosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'

/** Optional action button on a toast. */
export interface ToastAction {
  label: string
  onClick: () => void
}

/** Configuration for a single toast notification. */
export interface ToastOptions {
  /** Fixed ID for idempotent toasts (e.g., "wn-save", "wn-nav"). Auto-generated if omitted. */
  id?: string
  message: string
  /** Default: 'info' */
  type?: ToastType
  /** Duration in ms. Default: 4000. Set 0 for persistent. */
  duration?: number
  action?: ToastAction
  /** Default: 'top-right' */
  position?: ToastPosition
}

// ─── Editor Instance ──────────────────────────────────────────────────────────

/**
 * The live editor returned by EditorBuilder.mount().
 *
 * @method destroy        - Tears down the editor and removes all event listeners
 * @method navigate       - Programmatically navigate to a page
 * @method getCurrentPage - Returns the name of the currently displayed page
 * @method getTrail       - Returns the current breadcrumb trail
 * @method getContent     - Returns the current raw text content
 * @method setContent     - Programmatically set raw content for the current page
 */
export interface EditorInstance {
  destroy(): void
  navigate(page: string): void
  getCurrentPage(): string
  getTrail(): string[]
  getContent(): string
  setContent(content: string): void
  /**
   * Undo the last change and restore the previous content.
   * @returns true if an undo was performed
   */
  undo(): boolean
  /**
   * Redo the last undone change.
   * @returns true if a redo was performed
   */
  redo(): boolean
  /** Returns true if there is at least one undoable state */
  canUndo(): boolean
  /** Returns true if there is at least one redoable state */
  canRedo(): boolean
  /**
   * Insert plain text at the current cursor position, replacing any selection.
   * Dispatches an 'input' event so the render pipeline and history tracking fire.
   *
   * @param text - Plain text to insert at the caret position
   */
  insertText(text: string): void
  /**
   * Delete one character after the cursor, or delete the current selection
   * if one exists. Behaves like the Delete key. Dispatches 'input' event.
   */
  deleteForward(): void
  /**
   * Delete one character before the cursor, or delete the current selection
   * if one exists. Behaves like the Backspace key. Dispatches 'input' event.
   */
  deleteBackward(): void
  /**
   * Get the current selection range as raw-text offsets and selected text.
   * Offsets are in the same coordinate space as getContent().
   *
   * @returns Selection info, or null if there is no selection/caret
   */
  getSelection(): { text: string; start: number; end: number } | null
  /**
   * Show a toast notification. Returns the toast ID. If an id is
   * provided and a toast with that id is already visible, the call
   * is a no-op (idempotent).
   */
  notify(options: ToastOptions): string
  /** Dismiss a specific toast by ID. */
  dismiss(toastId: string): void
  /**
   * The store learned that `from` was moved to `to` elsewhere (another tab or
   * editor): re-key it, and follow it when it is the current page.
   */
  pageMoved(from: string, to: string): void
  /**
   * Open the inline "move page" field in the breadcrumb (the same field the
   * active crumb opens). No-op when the page store cannot move pages.
   */
  beginMovePage(): void
  /**
   * Upload `files` (images) through the configured `imageUploader` and insert
   * each as `![name](url)` at the caret. Same path as paste/drop. Shows an
   * error toast and does nothing when no uploader is configured.
   */
  insertImages(files: readonly File[]): Promise<void>
}
