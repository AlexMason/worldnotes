import { describe, it, expect } from 'vitest'
import { createEditorState } from '../editor-state'

describe('createEditorState', () => {
  it('roots the initial trail at home, one segment per path part', () => {
    const state = createEditorState({ initialPage: 'blog/real-url' })
    expect(state.getTrail()).toEqual(['home', 'blog', 'real-url'])
    expect(state.getCurrentPage()).toBe('blog/real-url')
  })

  it('collapses to the root when the initial page is the configured home slug', () => {
    const state = createEditorState({ initialPage: 'welcome', homeSlug: 'welcome' })
    expect(state.getTrail()).toEqual(['welcome'])
    expect(state.getCurrentPage()).toBe('welcome')
  })

  it('defaults to home when no initial page is given', () => {
    const state = createEditorState()
    expect(state.getTrail()).toEqual(['home'])
    expect(state.getCurrentPage()).toBe('home')
  })

  it('pushTrail extends and truncateTrail chops inclusively', () => {
    const state = createEditorState()
    state.pushTrail('projects')
    state.pushTrail('worldnotes')
    expect(state.getCurrentPage()).toBe('projects/worldnotes')
    state.truncateTrail(1)
    expect(state.getTrail()).toEqual(['home', 'projects'])
    state.truncateTrail(0)
    expect(state.getCurrentPage()).toBe('home')
  })

  it('getTrail returns a defensive copy', () => {
    const state = createEditorState({ initialPage: 'a' })
    state.getTrail().push('mutated')
    expect(state.getTrail()).toEqual(['home', 'a'])
  })
})
