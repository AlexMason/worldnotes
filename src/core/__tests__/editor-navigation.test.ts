import { describe, it, expect } from 'vitest'
import { applyTrailNavigation, pageAddressToSlug, seedContentFor } from '../editor-navigation'
import { createEditorState } from '../editor-state'

describe('pageAddressToSlug', () => {
  it('folds every spelling of a page onto one canonical slug', () => {
    expect(pageAddressToSlug('blog/first-post')).toBe('blog/first-post')
    expect(pageAddressToSlug('/blog/first-post')).toBe('blog/first-post')
    expect(pageAddressToSlug('/blog//first-post/')).toBe('blog/first-post')
    expect(pageAddressToSlug('Some Page')).toBe('some-page')
  })

  const refused = [
    ['', 'empty'],
    ['中文', 'non-latin'],
    ['api/x', 'reserved route'],
    ['/all', 'reserved route'],
    ['/search/hi', 'app route'],
    ['https://example.com/y', 'absolute URL'],
  ] as const
  for (const [target, why] of refused) {
    it(`refuses "${target || '(empty)'}" (${why})`, () => {
      expect(pageAddressToSlug(target)).toBeNull()
    })
  }
})

describe('seedContentFor', () => {
  it('seeds the home page with the welcome text', () => {
    expect(seedContentFor('home', undefined)).toContain('Welcome to your world')
    expect(seedContentFor('welcome', 'welcome')).toContain('Welcome to your world')
  })

  it('seeds any other page with a title from its last slug segment', () => {
    expect(seedContentFor('blog/first-post', undefined)).toBe('# First Post\n\n')
    expect(seedContentFor('home', 'welcome')).toBe('# Home\n\n')
  })
})

describe('applyTrailNavigation', () => {
  function trailAfter(from: string, to: string, homeSlug?: string): string[] {
    const state = createEditorState({ initialPage: from, homeSlug })
    applyTrailNavigation(state, to)
    return state.getTrail()
  }

  it('truncates to the root when navigating home', () => {
    expect(trailAfter('blog/about', 'home')).toEqual(['home'])
    expect(trailAfter('blog', 'welcome', 'welcome')).toEqual(['welcome'])
  })

  it('replaces the hierarchy for a page outside the current path', () => {
    expect(trailAfter('blog', 'about')).toEqual(['home', 'about'])
  })

  it('pushes every segment of a nested page', () => {
    expect(trailAfter('home', 'a/b/c')).toEqual(['home', 'a', 'b', 'c'])
  })

  it('keeps the matching prefix and pushes only the rest', () => {
    expect(trailAfter('projects', 'projects/worldnotes')).toEqual([
      'home',
      'projects',
      'worldnotes',
    ])
  })

  it('truncates to an ancestor path', () => {
    expect(trailAfter('projects/worldnotes', 'projects')).toEqual(['home', 'projects'])
  })
})
