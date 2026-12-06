---
issue: 31
title: Live-update open pages when the page is saved elsewhere
type: feature
branch: feature/31-live-page-updates
status: filed
created: 2026-12-04
mode: automated
manual_review: deployed
workspace: in-place
pr: "https://github.com/AlexMason/worldnotes/pull/32"
---

# Live-update open pages when the page is saved elsewhere

Issue: #31

## Goal

An open page, in the editor or the reader, picks up saves, deletes and moves made from another device or session within about a second, without any user action. A page opened by link or by a normal refresh is never served from a stale browser copy. An editor holding unsaved changes is told about the remote change and never loses its text silently.

## Non-goals

- Multi-instance fan-out (Postgres LISTEN/NOTIFY, Redis). The server is single-instance by documented assumption (`src/server/cache.ts`); the event hub is in-process.
- Collaborative/merged editing (Yjs, OT). A remote change either replaces a clean buffer or raises the conflict toast.
- Live updates for non-article surfaces: the all-pages index, search results, admin pages, status pages, nav links, settings/theme chrome.
- Live updates for editor sessions other than the shown page (they revalidate when shown again; see Design).
- Per-IP connection limits or authentication beyond the existing read gate.
- Changing the existing 409 conflict policy of `api-page-store.ts`.

## Context

- **No push or poll exists.** The editor embeds `{content, version}` in the shell (`src/server/routes/pages-html.ts` `renderArticle`, editor branch, `cache-control: no-store`) and seeds the store and buffer from it (`src/client/main.ts`). The reader is zero-JS apart from inline `SEARCH_SCRIPT` / `SW_REGISTER_SCRIPT` (`src/server/render/layout.ts:335-338`).
- **Write hook.** Every page write already funnels through `deps.onWrite(slug, change)` in `src/server/routes/pages-api.ts` (create 238, blank-PUT delete 275, PUT 297, DELETE 307, moves 370 for every moved and rewritten slug), wired to `invalidate` in `src/server/app.ts:137`. No other route writes pages.
- **Repository.** `PagesRepository.get(slug)` → `PageRecord | null` (has `version`), `resolveAlias(slug)` → `string | null` (`src/server/db/repository.ts`).
- **Read gate.** `requireLoginJson(getSettings)` (`src/server/auth/login-gate.ts`) is the `readGate` used by `/api/pages-exist`, which sits outside the `/api/pages/*` wildcard for the same reason a new route must.
- **Caching today.** Reader article HTML `public, max-age=60, stale-while-revalidate=300` with ETag + 304 (`pages-html.ts:92-118`); `GET /api/pages/*` `public, max-age=60, stale-while-revalidate=300` with an ETag but no 304 path (`pages-api.ts:188-195`); both flip to `private` while login-only (`cacheControlFor`). Editor in-SPA navigation loads through `store.load` → that cached GET; the session cache in `src/core/editor-session-nav.ts` reuses an already-visited page's in-memory state without refetching.
- **Editor plumbing.** `instance.setContent(text)` dispatches a minimal change annotated `externalContent` (undoable, never schedules a save; `src/core/editor.ts:401`). `createEditorSave` (`src/core/editor-save.ts`) holds `pending` and `inflight`. `ApiPageStore` (`src/client/api-page-store.ts`) tracks per-page versions and aliases; `events.onSaved(page, content)` fires only for saves that really landed. The conflict toast with "Load theirs" lives in `createStoreEvents` (`src/client/chrome.ts:165`).
- **Production.** `wiki.alexmason.me` sits behind Cloudflare (`cf-cache-status: DYNAMIC`, HTTP/2, login-only). Cloudflare closes idle proxied connections after 100 s.
- **F5 repro.** On current `main`, locally, a soft reload after a remote save showed the new content (editor shell is `no-store`). The issue's F5 symptom did not reproduce; see Risks.
- **Tests.** Server route tests build the app with memory repos and `app.inject` (`src/server/__tests__/pages-api.test.ts`); client store tests stub `fetch` (`src/client/__tests__/api-page-store.test.ts`). No existing test opens a real socket; SSE needs `app.listen({ port: 0 })` + `fetch` streaming because `inject` cannot observe a hijacked stream.

## Decisions

| # | Decision | Alternative considered | Reason |
| - | -------- | ---------------------- | ------ |
| 1 | Server-Sent Events, one stream per open page: `GET /api/page-events?slug=<slug>` | Polling every ~15 s + on focus | User wants realtime; SSE is plain HTTP, auto-reconnects, passes Cloudflare with heartbeats. |
| 2 | In-process event hub fed by the existing `invalidate` write hook | Postgres LISTEN/NOTIFY | Single-instance assumption is already documented; one hook covers every write kind. |
| 3 | Per-slug subscription, never a site-wide feed | One global stream filtered client-side | A global feed would leak the slugs of every write to anonymous readers, even with the all-pages listing disabled. |
| 4 | The hub sends *state*, not deltas: on connect and after every write it reads the page's current `{version}` / `{version:null}` / `{movedTo}` from the repository, serialized per slug | Pass version through `onWrite` | No `onWrite` signature change; moves' rewritten pages need a lookup anyway; the connect-time state doubles as catch-up after reconnects and SPA navigation. Per-slug serialization keeps events in commit order. |
| 5 | Heartbeat comment every 25 s; `retry: 5000` | No heartbeat | Cloudflare's 100 s idle timeout would otherwise cut quiet streams. |
| 6 | Hard cap of 1000 concurrent streams (constant `MAX_LIVE_STREAMS`); over the cap → `503`, the page stays static | Env-configurable cap; no cap | Bounds sockets an anonymous visitor population can hold; a constant avoids new config surface. EventSource does not retry a non-200, so a refused page degrades to today's behavior. |
| 7 | Reader: inline script swaps `article.wn-article`, `.wn-crumbs` and `document.title` in place from a `cache: 'no-cache'` fetch of the same URL; `movedTo` → `location.replace(new URL)`; `version: null` → `location.reload()` (renders the 404) | Full `location.reload()` on every change | User choice; keeps scroll and avoids a flash. Reload is kept only where the page's structure changes. |
| 8 | Clean editor (nothing pending or in flight, buffer equals the last server-confirmed text) applies the remote version via `setContent` and shows an info toast "Updated with changes from elsewhere" | Ask before applying | Matches the issue: a clean tab updates without user action; `setContent` is a minimal, undoable change that keeps the caret. |
| 9 | Dirty editor with no save pending/in flight shows the existing conflict toast immediately ("Someone else saved a newer version", "Load theirs") **without** adopting the server version; "Load theirs" adopts version + text | Wait for the next save's 409 | User choice; leaving the version untouched keeps the existing 409 check on the next save. |
| 10 | Event arriving while a save is pending or in flight is recorded, not acted on; after every save settles the client re-checks the last seen version | Act immediately | The pending save's own outcome (success, or 409 → existing conflict path) is authoritative; the re-check catches a remote save that landed right after ours. |
| 11 | Editor `movedTo` on a clean buffer → `location.replace(new URL)`; dirty → nothing (the pending save follows the move via the existing `409 {movedTo}` path) | Re-key in place via `pageMoved` | The store's alias map is private; a reload at the new address is the simplest correct state. |
| 12 | Editor `version: null` (deleted elsewhere) → warning toast "This page was deleted elsewhere."; buffer kept | Clear the buffer | The existing PUT-404 → recreate path already handles a later save. |
| 13 | Reader article HTML → `public, no-cache` (304 revalidation kept); `GET /api/pages/*` → `no-cache` (public/private via `cacheControlFor`) with **no** 304 path (amended 2026-12-05) | Keep `max-age=60, swr=300`; a 304 on the version ETag | User choice; link navigation and in-SPA loads never show a stale copy. The page API's ETag is the bare version, which restarts at 1 after delete + recreate, so a 304 could revive a deleted page's text under a valid version. |
| 14 | Reader ETag mixes in the page version | Content-only ETag | A version bump with identical bytes must still revalidate to the document that embeds the new version. |
| 15 | Live client logic in a new `src/client/live-sync.ts` with an injectable `EventSource` factory and navigation function; reader script is a hand-written string constant in `src/server/render/live-reader.ts` (like `SW_REGISTER_SCRIPT`) | `fn.toString()` of a TS function | Bundler/tsx transforms can rewrite function source; the existing inline scripts are hand-written strings. |
| 16 | The in-flight F5 symptom is not chased further; mitigations are Decision 13 plus the connect-time state check (Decision 4) | Further production forensics | Not reproducible on `main`; no production notes available. |

## Design

### Event flow

```mermaid
sequenceDiagram
  participant B as Device B (editor)
  participant S as Server
  participant H as LiveHub
  participant A as Device A (editor/reader)
  A->>S: GET /api/page-events?slug=x
  S->>H: subscribe(x)
  H-->>A: event: page {version: 3}
  B->>S: PUT /api/pages/x (If-Match "3")
  S->>H: onWrite → notify(x)
  H->>H: pages.get(x) (serialized per slug)
  H-->>A: event: page {version: 4}
  A->>S: GET /api/pages/x (no-cache) or GET /x
  A->>A: apply if clean / conflict toast if dirty / swap article (reader)
```

### Server: `src/server/live.ts`

```ts
export type LivePageState = { version: number } | { version: null; movedTo?: string }
export const MAX_LIVE_STREAMS = 1000
export interface LiveHub {
  /** null when at the cap. Sends the current state to `send` first. */
  subscribe(slug: string, send: (state: LivePageState) => void): (() => void) | null
  /** A write touched `slug`: read its state once and fan out (no-op without subscribers). */
  notify(slug: string): void
  /** Close every stream (server shutdown). */
  closeAll(): void
  readonly size: number
}
export function createLiveHub(deps: { pages: Pick<PagesRepository, 'get' | 'resolveAlias'>; log?: (err: unknown) => void }): LiveHub
```

- State lookup: `get(slug)` → `{version}`; else `resolveAlias(slug)` → `{version:null, movedTo}`; else `{version:null}`.
- Per-slug promise chain: `notify` and the initial send of `subscribe` append to `chains.get(slug)` so states are delivered in lookup order. A lookup failure is logged and skipped (the next write or reconnect corrects it); it never rejects the chain.
- Subscribers: `Map<slug, Set<send>>`, plus a closer set for `closeAll`. Unsubscribe removes and drops empty sets and finished chains.

### Server: `src/server/routes/page-events.ts`

`registerPageEventRoutes(app, { hub, getSettings })`:

- `GET /api/page-events`, `preHandler: [requireLoginJson(getSettings)]`.
- `slug` query param: `validateSlug` → `400 {error}` on failure; missing → 400.
- `hub.subscribe` returns null → `503 {error: 'too many live connections'}` with `cache-control: no-store`.
- Otherwise `reply.hijack()`; `reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' })`; write `retry: 5000\n\n`; each state → `event: page\ndata: <JSON>\n\n`; heartbeat `: ping\n\n` every 25 s (`HEARTBEAT_MS`, exported for tests); `req.raw.on('close')` → clear interval + unsubscribe. Subscribe happens after hijack so the initial state is written to an open stream.
- Wiring in `app.ts`: `const live = createLiveHub({ pages: deps.pages, log })`; `invalidate` calls `live.notify(slug)`; `app.addHook('preClose', () => live.closeAll())` so `app.close()` never hangs on open streams; route registered before the SSR catch-all.

### Server: caching (Decision 13/14)

- `pages-html.ts`: `MAX_AGE` → `'public, no-cache'`; the `respond` 304 shortcut is unchanged. Reader ETag input gains `page.version` (`PageCacheValue` gains `version: number`).
- `pages-api.ts` `GET /api/pages/*`: `cache-control` → `cacheControlFor(gated, 'public, no-cache')`; no 304 path (Decision 13): the full body is returned on every request.

### Server: reader live script `src/server/render/live-reader.ts`

`liveReaderScript(slug: string, version: number): string` returns an IIFE string with the slug JSON-encoded and `<` escaped (`\u003c`). Behavior:

1. No `EventSource` → return.
2. `new EventSource('/api/page-events?slug=' + encodeURIComponent(slug))`.
3. On `page` event: `movedTo` → `location.replace('/' + movedTo.split('/').map(encodeURIComponent).join('/'))`; `version === null` → `location.reload()`; `version === current` → ignore; else set `current = version`, `fetch(location.href.split('#')[0], { cache: 'no-cache', credentials: 'same-origin' })`; on a 200 parse with `DOMParser`, replace `article.wn-article` and `.wn-crumbs` with the fetched ones (only when both exist in both documents) and set `document.title`; any failure → leave the page as is.

`renderArticle`'s reader branch passes it through `layout({ scripts })` for 200 article responses, theme previews included; never for 404/status pages, the index or search.

### Client: store (`src/client/api-page-store.ts`)

- `synced: Map<slug, string>` = last text known equal to the server: set by `load`, the seed (`PageVersionSeed` gains `content`), every landed save (`onSaved` sites), `adopt`; deleted on blank-delete 204, `move` rewrites, re-keyed with versions in `followMove`/`move`. The 409 conflict path records the fetched server text (buffer stays dirty).
- New `ApiPageStore` members: `syncedText(page): string | null`, `snapshot(page): Promise<PageSnapshotDto | null>` (the existing GET, no bookkeeping), `adopt(snapshot)` (version + synced, keyed by `snapshot.slug`).
- `createStoreEvents` hook `loadServerContent(content)` becomes `loadServer(snapshot: PageSnapshotDto)`; `main.ts` implements it as `store.adopt(s); instance.setContent(s.content)`.

### Core: editor

- `EditorSave` gains `busy(): boolean` (`pending !== null || inflight.size > 0`).
- `EditorInstance` gains `isSaving(): boolean` → `save.busy()` (documented in `src/core/types.ts`).
- `EditorOptions.onSave(page, content)` already fires after every settled save; `main.ts` uses it for the re-check.

### Client: `src/client/live-sync.ts`

```ts
export interface LiveSyncDeps {
  store: Pick<ApiPageStore, 'versionOf' | 'syncedText' | 'snapshot' | 'adopt'>
  editor: () => Pick<EditorInstance, 'getContent' | 'setContent' | 'isSaving' | 'notify'> | null
  conflict(snapshot: PageSnapshotDto): void      // the existing conflict toast (events.onConflict)
  goTo(slug: string): void                       // location.replace(pageUrlPath(slug))
  eventSource?: (url: string) => EventSource      // injectable for tests
}
export interface LiveSync { follow(slug: string): void; recheck(): void; close(): void }
```

- `follow(slug)`: no-op when unchanged; closes the previous stream, resets `lastSeen`, opens a new one. Called with the initial slug, from `onTrailChange` when `currentSlug` changes, and from `onPageMoved`.
- On state `s` for the followed slug: `lastSeen = s`, then `evaluate()`.
- `evaluate()`:
  - editor missing or `isSaving()` → return (Decision 10).
  - `movedTo`: clean → `goTo(movedTo)`; dirty → return.
  - `version: null`: if `store.versionOf(slug) !== null` → warning toast `id: 'wn-live'` "This page was deleted elsewhere." once per stream state.
  - `version === store.versionOf(slug)` → return.
  - else `snap = await store.snapshot(slug)`; null → return; `snap.version === store.versionOf(slug)` → return; re-check `isSaving()` after the await (return if so); clean → `store.adopt(snap)`, `setContent(snap.content)`, info toast `id: 'wn-live'` "Updated with changes from elsewhere" (2 s); dirty → `conflict(snap)` (no adopt).
  - clean ≔ `getContent() === store.syncedText(slug)`.
  - Concurrent evaluations are coalesced: one in flight at a time, re-run once if a newer state arrived meanwhile.
- `recheck()` → `evaluate()`; wired from `onSave` in `main.ts`.

## Testing

Unit and integration via Vitest (`npm test`); coverage via `npm run test:coverage` (80% thresholds).

- `src/server/__tests__/live.test.ts` (node): initial state on subscribe (`{version}`, `{version:null}`, `{version:null,movedTo}`); notify fans out to all subscribers of the slug only; notify without subscribers does no lookup; per-slug ordering with a deliberately slow first lookup; cap returns null at `MAX_LIVE_STREAMS` (cap injectable for the test); unsubscribe; `closeAll`; lookup failure logged, chain continues.
- `src/server/__tests__/page-events.test.ts` (node, `app.listen({ port: 0 })` + streaming `fetch`): headers (`text/event-stream`, `no-store, no-transform`); initial event; PUT → new version; DELETE → `version:null`; move → `movedTo` on the old slug and a new version on a rewritten page; invalid slug → 400; login-only + anonymous → 403; over cap → 503; `app.close()` resolves with a stream open; heartbeat with a shortened `HEARTBEAT_MS` (fake timers not used across a socket; the interval is a dependency).
- `pages-html.test.ts` / `pages-api.test.ts`: update `max-age=60` assertions to `no-cache`; new: reader 200 embeds the live script with slug + version (step 4); reader ETag changes when only the version changes; `GET /api/pages/*` answers 200 with the full body even when `If-None-Match` matches.
- `src/client/__tests__/live-reader-script.test.ts` (dom project: the script needs `DOMParser`/`EventSource`; it imports the DOM-free `src/server/render/live-reader.ts`): evaluates the script string with a fake `EventSource` and stubbed `fetch`; asserts article/crumbs/title swap, same-version no-op, `movedTo` → `location.replace` target, `null` → reload, failed fetch leaves the DOM intact. A node assertion checks the returned string escapes `<` in the embedded slug.
- `api-page-store.test.ts`: `syncedText` after load/seed/save/conflict/blank-delete/move; `adopt`; `snapshot` leaves versions untouched.
- `chrome.test.ts`: "Load theirs" calls `loadServer` with the snapshot.
- `editor-save.test.ts`: `busy()` across schedule / in-flight / settled; `editor.test.ts`: `isSaving()` exposed.
- `src/client/__tests__/live-sync.test.ts` (dom, fake EventSource + fake store/editor): clean apply (adopt + setContent + toast); own echo (equal version) does nothing; dirty → `conflict` without adopt; saving → deferred, `recheck` after save applies; `movedTo` clean → `goTo`, dirty → nothing; `null` → toast once; `follow` closes the old stream and opens the new URL; snapshot version equal to store version → no-op.

Manual test steps (after deploy, `manual_review: deployed`):
1. Open the same page logged in on two devices (A, B). Edit on B; within ~2 s A shows the change and an "Updated with changes from elsewhere" toast, caret kept.
2. Type on A without waiting, then save on B quickly: A shows the conflict toast; "Load theirs" replaces A's text.
3. Open the page logged out (or as a viewer) on A; edit on B; A's article updates in place with scroll kept.
4. Move the page on B; A (reader and clean editor) lands on the new URL.
5. Leave A idle for >2 minutes, then edit on B: A still updates (heartbeat kept the stream through Cloudflare).
6. DevTools → Network: `/api/page-events` is a single long-lived `text/event-stream`; normal reload of a page returns 200/304, never "(disk cache)".

## Steps

- [x] 1. Add the in-process live hub `src/server/live.ts` with its unit tests.
- [x] 2. Add `GET /api/page-events` (`src/server/routes/page-events.ts`), wire the hub into `app.ts` (`invalidate` → `notify`, `preClose` → `closeAll`), with integration tests over a real socket.
- [x] 3. Switch reader article HTML and `GET /api/pages/*` to `no-cache` (no 304 on the page API), mix the version into the reader ETag; update and extend the route tests.
- [x] 4. Add the reader live script (`src/server/render/live-reader.ts`), embed it on reader article pages, with node assertions and happy-dom behavior tests.
- [x] 5. Store bookkeeping: `syncedText`, `snapshot`, `adopt`, seed content; `createStoreEvents` "Load theirs" passes the snapshot; update `main.ts` hook; tests.
- [x] 6. Editor: `EditorSave.busy()` and `EditorInstance.isSaving()`, with tests.
- [x] 7. Client live sync `src/client/live-sync.ts` wired into `main.ts` (`follow` on mount/navigation/move, `recheck` on save), with tests.
- [x] 8. Docs: `docs/api.md` (`/api/page-events`, cache-control changes), `docs/architecture.md` (live updates flow, Caching section).

## Risks & open questions

- *Accepted:* the issue's "normal refresh still stale" symptom did not reproduce on `main` locally; production details were not available. Decisions 4 and 13 cover every stale path found in code (HTTP-cached page GET, in-memory editor sessions, missed events while disconnected).
- *Accepted:* in-process hub only; a second server instance would not see the other's writes (same as the render cache).
- *Accepted:* each open page holds one connection. On HTTP/1.1 (local dev without a proxy) browsers allow 6 per origin, so more than ~5 tabs of the site in one browser can starve requests. Production is HTTP/2 via Cloudflare.
- *Accepted:* a stream opened while logged in keeps delivering version numbers (never content) after the session expires, until it reconnects; content fetches stay gated.
- *Accepted:* delete-then-recreate restarts versions at 1; an editor's later save then 409s into the existing conflict path rather than auto-applying.
- *Accepted:* other editor sessions (pages visited earlier in the SPA) are refreshed only when shown again, via the connect-time state.

## Implementation notes

- 2026-12-05 (minor): `LiveHub.subscribe` takes an optional third argument `close` — the hub has to end each stream itself for `closeAll` to close every stream as designed. `LiveHubDeps` also takes `maxStreams` (default `MAX_LIVE_STREAMS`), the injection point the Testing section asks for.
- 2026-12-05 (minor): the route subscribes *before* hijacking (not after) so a full hub can still answer a normal `503`; the hub delivers the initial state asynchronously, after the stream head is written.
- 2026-12-05 (amendment, agreed with the user): dropped the `GET /api/pages/*` 304 path from Decision 13, Design, Testing and steps 3 and 8. The endpoint's ETag is the bare version, which restarts at 1 when a page is deleted and recreated; a 304 could then hand a browser's cached copy of the deleted page to the editor under a valid version, and its next save would silently overwrite the new page.
- 2026-12-05 (minor): `createEditorSave` now calls `onSave` after the finished save leaves the in-flight set (it used to run inside it), so `isSaving()` is already false when the live-sync re-check runs from `onSave`. An exception thrown by `onSave` no longer counts as a failed save.
- 2026-12-05 (minor): `LivePageState` lives in `src/shared/dto.ts` (wire format shared by the server hub/route and `live-sync.ts`) instead of `src/server/live.ts`, so the client does not import server code.
- 2026-12-05 (minor, review): `LiveSync.close()` was removed from the designed interface: nothing called it (`main.ts` never tears the editor down). The editor slice type is named `LiveEditor`.
- 2026-12-05 (minor, review): Decision 10's "re-check after every save settles" is done in two ways. A save that lands calls `recheck` from `onSave`; a save that fails calls nothing, so a state deferred because a save was pending is also re-checked by a 2 s timer. An exception thrown by `onSave` is now logged rather than escaping `saveNow`.
- 2026-12-05 (minor, review): Decision 11 detail. Before reloading for `movedTo`, a clean editor makes one `snapshot` round trip and then checks that it still follows the slug. This lets the editor's *own* move response arrive first, so that move is not thrown away by a reload.
- 2026-12-05 (minor, review): Decision 12 detail. The "deleted elsewhere" warning has its own toast id (`wn-live-deleted`) and lasts 6 s instead of staying until dismissed, so it cannot hide, or outlive, an "Updated" toast.
- 2026-12-05 (minor, review): Reader script, two details.
  - The shown version `v` advances only after a successful swap, so a failed fetch is retried when the stream sends that state again.
  - Each refetch waits a random delay of up to `JITTER_MS` (1 s). The first refetch re-fills the render cache and later ones hit it, so N open readers do not cause N concurrent renders per save.
- 2026-12-05 (minor, review): `createStoreEvents.onConflict` dismisses `wn-conflict` before showing it again, so "Load theirs" always holds the newest snapshot. `main.ts`'s `loadServer` re-checks live state afterwards.

## Review

Mode: sub-agents

Reviewers: Lens A (plan conformance & correctness), Lens B (code quality), Lens C (security & scalability), each with a fresh context.

### Fixed (related)

| Finding | Lens | Severity | Fix |
| ------- | ---- | -------- | --- |
| A client that disconnects while its request waits in the async `onRequest` hooks (session/role lookup) never released its stream slot or heartbeat timer. Reproduced by A and C, and confirmed by a new test that fails without the fix. | A, C | major | `b6d1779` |
| "Load theirs" kept the first conflict's snapshot, because `notify()` ignores an id still on screen, so it loaded an old version and nothing corrected it. | A | major | `45b4d07` |
| No log when the stream cap refuses a connection. | B | minor | `a40a4d0` |
| Unused `LiveSync.close()`. | B | minor | `5f3f05d` |
| `step()` mixed guards, the gone/moved branch and fetch-then-apply. | B | minor | `940564f` |
| The "deleted" and "updated" toasts shared an id and could hide each other; the sticky deleted warning outlived a recreation. | A | minor | `53192ee` |
| The editor's own move could reload the page if its event arrived before the move response (traced in code, not reproduced). | A | minor | `1b9deb1` |
| A state deferred during a save that then failed was never re-checked. | A | minor | `ea8d526` |
| The reader recorded the new version before its fetch succeeded, so a failed fetch left the page stale even after a reconnect. | A | minor | `629e84d` |
| Every open reader re-rendered the page at once after each save, while the render cache was freshly evicted. | C | minor | `862b046` |
| `versions` and `synced` were updated by hand in pairs at about ten sites. | B | minor | `b981c32` |
| An exception thrown by `onSave` escaped `saveNow` (an unhandled rejection from the debounce timer). | B | minor | `cb713f0` |
| Untested branches: coalescing, navigating away mid-fetch, a redirected snapshot, the deleted warning re-arming, the reader's mid-fetch re-pull, the synced text following `followMove`. | B | minor | `4e7c0a3` (reader tests in `629e84d`) |

After the fixes, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:coverage` (with `WN_TEST_PG_URL`; 86 files, 1494 tests, 94.9% statements and 89.3% branches) and `npm run build` all pass. A browser smoke test of the editor showed a remote save applied in place, the conflict toast with "Load theirs", a remote move followed, and the deleted warning.

### Deferred (nits, automated mode)

- B7: `MAX_AGE` in `pages-html.ts` now holds `'public, no-cache'`; rename it to e.g. `ARTICLE_CACHE_CONTROL`.
- B8: `LiveHub.closeAll` logs close failures with an empty slug.
- B9: `pages-html.test.ts` pins the inline-script call syntax (`("live/page",1)`); it could compare against `liveReaderScript('live/page', 1)` instead.
- B10: the 503 test's retry loop in `page-events.test.ts` has no cap on attempts.
- B11: the inline reader script is compact ES5 with one-letter names; `SEARCH_SCRIPT` is indented and readable.

### Dismissed

- C (not a finding by its own account): one `stateOf` lookup per subscriber when many clients reconnect at once. The cost is bounded by the 1000-stream cap; sharing lookups would be an optimisation, not a fix.

### Unrelated

None found.

Sign-off: given at plan approval (manual_review: deployed)
