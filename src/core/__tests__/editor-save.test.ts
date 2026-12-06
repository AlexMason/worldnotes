// ─── Autosave scheduler (Decision 10) ────────────────────────────────────────
// Pure: a fake store, a page→text map standing in for the editor, fake timers.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { createEditorSave } from '../editor-save'
import type { PageStore } from '../types'

function setup(texts: Record<string, string>) {
  const pages = new Map(Object.entries(texts))
  let current = Object.keys(texts)[0]!
  const save = vi.fn<PageStore['save']>(async () => undefined)
  const store: PageStore = { load: async () => null, save }
  const onError = vi.fn()
  const onSave = vi.fn()
  const saver = createEditorSave({
    store,
    textOf: (page) => pages.get(page),
    currentPage: () => current,
    debounceMs: 100,
    onSave,
    onError,
  })
  return {
    saver,
    save,
    pages,
    onError,
    onSave,
    show: (page: string) => {
      current = page
    },
  }
}

/** A save the test settles by hand (the core tsconfig predates
 *  Promise.withResolvers). */
function deferredSave() {
  let resolve!: () => void
  let reject!: (e: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Drain the microtask queue (no timers involved). */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('createEditorSave', () => {
  it('captures the page at schedule time, not when the debounce fires', async () => {
    vi.useFakeTimers()
    const { saver, save, show } = setup({ a: 'typed into a', b: 'seed of b' })
    saver.schedule('a')
    show('b') // the user navigated before the debounce fired
    await vi.advanceTimersByTimeAsync(100)
    expect(save).toHaveBeenCalledExactlyOnceWith('a', 'typed into a')
  })

  it('saveNow for a page the editor no longer holds never calls the store', async () => {
    const { saver, save, pages } = setup({ a: 'x' })
    pages.delete('a') // re-keyed by a move
    await expect(saver.saveNow('a')).resolves.toBe(true)
    expect(save).not.toHaveBeenCalled()
  })

  it('flush() waits for a save already in flight', async () => {
    const { saver, save } = setup({ a: 'x' })
    const pending = deferredSave()
    save.mockReturnValueOnce(pending.promise)
    void saver.saveNow('a')
    let flushed: boolean | undefined
    const flushing = saver.flush().then((ok) => (flushed = ok))
    await settle()
    expect(flushed).toBeUndefined()
    pending.resolve()
    await flushing
    expect(flushed).toBe(true)
  })

  it('flush() resolves false when the in-flight save rejects', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { saver, save, onError } = setup({ a: 'x' })
    const pending = deferredSave()
    save.mockReturnValueOnce(pending.promise)
    const first = saver.saveNow('a')
    const flushing = saver.flush()
    pending.reject(new Error('offline'))
    await expect(flushing).resolves.toBe(false)
    await expect(first).resolves.toBe(false)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('flush() runs a pending debounce at once', async () => {
    vi.useFakeTimers()
    const { saver, save } = setup({ a: 'x' })
    saver.schedule('a')
    await expect(saver.flush()).resolves.toBe(true)
    expect(save).toHaveBeenCalledExactlyOnceWith('a', 'x')
    await vi.advanceTimersByTimeAsync(1000)
    expect(save).toHaveBeenCalledOnce()
  })

  it('retarget moves a pending save to the new address and leaves other pages alone', async () => {
    vi.useFakeTimers()
    const { saver, save, pages } = setup({ a: 'moved text', c: 'other' })
    saver.schedule('a')
    pages.set('b', pages.get('a')!)
    pages.delete('a')
    saver.retarget('a', 'b')
    await vi.advanceTimersByTimeAsync(100)
    expect(save).toHaveBeenCalledExactlyOnceWith('b', 'moved text')

    save.mockClear()
    saver.schedule('c')
    saver.retarget('a', 'b') // not the pending page: untouched
    await vi.advanceTimersByTimeAsync(100)
    expect(save).toHaveBeenCalledExactlyOnceWith('c', 'other')
  })

  it('a failed save reports through onError (the toast) and not onSave', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { saver, save, onError, onSave } = setup({ a: 'x' })
    save.mockRejectedValueOnce(new Error('500'))
    await expect(saver.saveNow()).resolves.toBe(false)
    expect(onError).toHaveBeenCalledOnce()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('busy() covers a pending debounce and a save in flight, and is clear by onSave', async () => {
    vi.useFakeTimers()
    const { saver, save, onSave } = setup({ a: 'x' })
    expect(saver.busy()).toBe(false)
    saver.schedule('a')
    expect(saver.busy()).toBe(true) // debounce pending
    const pending = deferredSave()
    save.mockReturnValueOnce(pending.promise)
    let busyAtOnSave: boolean | undefined
    onSave.mockImplementation(() => (busyAtOnSave = saver.busy()))
    await vi.advanceTimersByTimeAsync(100)
    expect(saver.busy()).toBe(true) // in flight
    pending.resolve()
    await settle()
    expect(onSave).toHaveBeenCalledOnce()
    expect(busyAtOnSave).toBe(false)
    expect(saver.busy()).toBe(false)
  })

  it('busy() clears after a failed save too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { saver, save } = setup({ a: 'x' })
    save.mockRejectedValueOnce(new Error('500'))
    await saver.saveNow('a')
    expect(saver.busy()).toBe(false)
  })

  it('a throwing onSave neither fails the save nor escapes saveNow', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { saver, onSave, onError } = setup({ a: 'x' })
    onSave.mockImplementation(() => {
      throw new Error('callback bug')
    })
    await expect(saver.saveNow('a')).resolves.toBe(true)
    expect(onError).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledOnce()
  })
})
