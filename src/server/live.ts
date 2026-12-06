// ─── Live page events: in-process hub ────────────────────────────────────────
// Fans page writes out to open `/api/page-events` streams. In-process only
// (single-instance deployment assumption, like the render cache). The hub
// sends STATE, never deltas: on subscribe and after every write it reads the
// page's current version (or where it moved, or that it is gone) from the
// repository, so a reconnect or a client that navigated catches up by
// construction. Lookups are serialized per slug: states reach subscribers in
// the order the writes committed.

import type { PagesRepository } from './db/repository'

export type LivePageState = { version: number } | { version: null; movedTo?: string }

export const MAX_LIVE_STREAMS = 1000

export interface LiveHubDeps {
  pages: Pick<PagesRepository, 'get' | 'resolveAlias'>
  /** Concurrent stream cap (default MAX_LIVE_STREAMS). */
  maxStreams?: number
  /** A failed lookup or send (skipped; the next write or reconnect corrects it). */
  log?: (err: unknown, slug: string) => void
}

export interface LiveHub {
  /**
   * Follow `slug`: `send` gets its current state first, then one state per
   * write. `close` ends the stream on `closeAll`. Returns the unsubscribe
   * function, or null at the cap (or after `closeAll`).
   */
  subscribe(
    slug: string,
    send: (state: LivePageState) => void,
    close?: () => void,
  ): (() => void) | null
  /** A write touched `slug`: read its state once and fan out (no-op without subscribers). */
  notify(slug: string): void
  /** Close every stream (server shutdown); later subscribes are refused. */
  closeAll(): void
  readonly size: number
}

interface Subscriber {
  send: (state: LivePageState) => void
  close?: () => void
}

export function createLiveHub(deps: LiveHubDeps): LiveHub {
  const max = deps.maxStreams ?? MAX_LIVE_STREAMS
  const log = (err: unknown, slug: string): void => deps.log?.(err, slug)
  const subscribers = new Map<string, Set<Subscriber>>()
  const chains = new Map<string, Promise<void>>()
  let size = 0
  let closed = false

  async function stateOf(slug: string): Promise<LivePageState> {
    const page = await deps.pages.get(slug)
    if (page) return { version: page.version }
    const movedTo = await deps.pages.resolveAlias(slug)
    return movedTo === null ? { version: null } : { version: null, movedTo }
  }

  function deliver(slug: string, targets: Iterable<Subscriber>, state: LivePageState): void {
    for (const sub of targets) {
      try {
        sub.send(state)
      } catch (err) {
        log(err, slug)
      }
    }
  }

  /** Run `task` after every earlier task for `slug` settled. */
  function enqueue(slug: string, task: () => Promise<void>): void {
    const next = (chains.get(slug) ?? Promise.resolve()).then(task).catch((err) => log(err, slug))
    chains.set(slug, next)
    void next.then(() => {
      if (chains.get(slug) === next) chains.delete(slug)
    })
  }

  return {
    subscribe(slug, send, close) {
      if (closed || size >= max) return null
      const sub: Subscriber = { send, close }
      let set = subscribers.get(slug)
      if (!set) subscribers.set(slug, (set = new Set()))
      set.add(sub)
      size++
      enqueue(slug, async () => {
        if (!subscribers.get(slug)?.has(sub)) return
        const state = await stateOf(slug)
        if (subscribers.get(slug)?.has(sub)) deliver(slug, [sub], state)
      })
      let active = true
      return () => {
        if (!active) return
        active = false
        const current = subscribers.get(slug)
        if (!current?.delete(sub)) return
        size--
        if (current.size === 0) subscribers.delete(slug)
      }
    },

    notify(slug) {
      if (!subscribers.has(slug)) return
      enqueue(slug, async () => {
        if (!subscribers.has(slug)) return
        const state = await stateOf(slug)
        const set = subscribers.get(slug)
        if (set) deliver(slug, [...set], state)
      })
    },

    closeAll() {
      closed = true
      const all = [...subscribers.values()].flatMap((set) => [...set])
      subscribers.clear()
      size = 0
      for (const sub of all) {
        try {
          sub.close?.()
        } catch (err) {
          log(err, '')
        }
      }
    },

    get size() {
      return size
    },
  }
}
