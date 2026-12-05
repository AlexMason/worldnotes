// ─── Photo insertion helpers (paste / drop / picker) ────────────────────────
// Core never touches the network: the host supplies an `ImageUploader`
// (client: prepare + POST) and, for "Copy image" pastes, an `ImageFetcher`
// that retrieves the original animated GIF the clipboard only references.
// This module holds the pure decisions — WHEN a gesture is an image upload
// (clipboard rule), alt text and the `![alt](url)` source; the editor surface
// (cm6/images.ts) uploads and inserts.

/** Images accepted per paste/drop/pick gesture; extras are skipped with a notice. */
export const MAX_IMAGES_PER_GESTURE = 10

/** Names clipboards invent for pasted images; useless as alt text. */
const GENERIC_NAMES: Readonly<Record<string, true>> = {
  '': true,
  image: true,
  blob: true,
  photo: true,
}

/** Alt text for an inserted image: the filename without its extension, made
 *  safe for the `![alt](…)` grammar (`[^\]]*`), `photo` when nothing useful. */
export function imageAltFromFilename(name: string): string {
  const base = name.replace(/\.[^./\\]*$/, '')
  const alt = base.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim()
  return GENERIC_NAMES[alt.toLowerCase()] === true ? 'photo' : alt
}

export function imageMarkdown(alt: string, url: string): string {
  return `![${alt}](${url})`
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/')
}

/** What the paste handler reads from a ClipboardEvent's `clipboardData`. */
export interface ClipboardLike {
  types: readonly string[]
  files: ArrayLike<File>
  items?: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }>
  getData?(type: string): string
}

/**
 * Image files a paste should upload, or [] when the paste is a text paste.
 *
 * Image wins UNLESS the clipboard carries both `text/plain` and `text/html`:
 * Word/Excel/rich-text copies attach a rendered PNG next to real text and the
 * text must keep winning. This still covers screenshots (image only), a
 * browser's "Copy image" (html + image, no plain text) and file-manager
 * copies (plain filename + file, no html). `files` is read first; some
 * browsers only expose pasted images through `items`.
 */
export function clipboardImageFiles(data: ClipboardLike | null | undefined): File[] {
  if (!data) return []
  if (data.types.includes('text/plain') && data.types.includes('text/html')) return []

  const fromFiles = Array.from(data.files).filter(isImageFile)
  if (fromFiles.length > 0) return fromFiles

  const fromItems: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (file) fromItems.push(file)
  }
  return fromItems
}

/**
 * The animated original behind a browser "Copy image": Chrome/Brave put only a
 * decoded still PNG in `files` plus `text/html` naming the source, e.g.
 * `<img src="https://media.giphy.com/…/giphy.gif?cid=…">`. Returns the first
 * `<img>` whose absolute `https:` URL has a path ending in `.gif`, else null.
 * (DOMParser documents are inert: no script runs and no image loads.)
 */
export function gifUrlFromClipboardHtml(html: string): string | null {
  if (!html) return null
  const src = new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]')
  const raw = src?.getAttribute('src')
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return null
    return url.pathname.toLowerCase().endsWith('.gif') ? url.href : null
  } catch {
    return null
  }
}

/** One image to insert: the file to upload, an original to fetch first, or both
 *  (the file is then only the still the browser put on the clipboard). */
export interface ImageSource {
  file?: File
  originalUrl?: string
}

export type ImageInput = File | ImageSource

/**
 * Images a paste should insert ([] for a text paste; same rule as
 * `clipboardImageFiles`). With `withOriginals` (the host can fetch), a single
 * pasted image whose HTML names a `.gif` source carries that URL so the
 * animated original is used instead of the clipboard's still; with no still at
 * all the URL alone is enough.
 */
export function clipboardImages(
  data: ClipboardLike | null | undefined,
  withOriginals = false,
): ImageInput[] {
  if (!data) return []
  if (data.types.includes('text/plain') && data.types.includes('text/html')) return []

  const files = clipboardImageFiles(data)
  const originalUrl =
    withOriginals && files.length <= 1 && data.types.includes('text/html')
      ? gifUrlFromClipboardHtml(data.getData?.('text/html') ?? '')
      : null
  if (originalUrl) return [{ file: files[0], originalUrl }]
  return files
}
