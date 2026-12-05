// ─── Core ─────────────────────────────────────────────────────────────────────
export { createEditor, EditorBuilder } from './editor'

// ─── Tokenizer ────────────────────────────────────────────────────────────────
export { tokenizeLine, scanInline, tokenizeDocument } from './tokenizer'

// ─── Document model (block pass) ──────────────────────────────────────────
export { buildDocument, regionAt } from './document'

// ─── Editor decorations (DOM-free walker over plugin `decorate`) ────────────
export { decorateDocument } from './decorate'
export type { DecoratedDocument, PlacedSpan } from './decorate'

// ─── Static HTML Renderer (reader engine — DOM-free) ─────────────────────────
export {
  renderLineToHTML,
  renderInlineHTML,
  renderDocumentToHTML,
  renderDocumentHtml,
} from './static-renderer'

// ─── Types ────────────────────────────────────────────────────────────────────
export type {
  Token,
  TokenDef,
  BlockDef,
  BlockRegion,
  BlockHelpers,
  DocModel,
  PluginManifest,
  ContentPlugin,
  UIPlugin,
  PageStore,
  PageSuggestion,
  PageMoveResult,
  ImageUploader,
  ImageFetcher,
  PageExistenceResolver,
  PageTitleResolver,
  LinkContext,
  StaticRenderContext,
  DecorateContext,
  DecorationSpan,
  WidgetSpec,
  TextSelection,
  TextEdit,
  TextCommand,
  PluginKeyBinding,
  EditorOptions,
  EditorInstance,
  ToastType,
  ToastPosition,
  ToastAction,
  ToastOptions,
} from './types'

// ─── Page store ───────────────────────────────────────────────────────────────
export { createMemoryPageStore } from './memory-page-store'
export type { MemoryPageStore } from './memory-page-store'

// ─── Built-in plugins ─────────────────────────────────────────────────────────
export { defaultPlugins, defaultUiPlugins } from './plugins/defaults'
export { PluginRegistry } from './plugin-registry'
export { wikiLinkPlugin } from './plugins/wikiLink'
export { headingsPlugin } from './plugins/headings'
export {
  boldPlugin,
  italicPlugin,
  inlineCodePlugin,
  blockquotePlugin,
  hrPlugin,
} from './plugins/inline'
export { strikethroughPlugin } from './plugins/strikethrough'
export { underlinePlugin } from './plugins/underline'
export { linkPlugin } from './plugins/link'
export { imagePlugin } from './plugins/image'
export { listItemPlugin } from './plugins/listItem'
export { codeBlockPlugin } from './plugins/codeBlock'
export { tablePlugin } from './plugins/table'

// ─── Notifications ────────────────────────────────────────────────────────────
export { createNotificationSystem } from './notifications'
export type { NotificationSystem } from './notifications'
