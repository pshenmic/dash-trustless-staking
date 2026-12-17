import { describe, expect, test } from 'vitest'
import { EMOJI_GROUPS, insertEmoji } from './emojis'

describe('insertEmoji', () => {
  test('inserts at the caret, not at the end', () => {
    expect(insertEmoji('gm frens', '👋', 2, 2, 1000)).toEqual({ text: 'gm👋 frens', caret: 4 })
  })

  test('replaces the selected text', () => {
    expect(insertEmoji('gm frens', '👋', 0, 2, 1000)).toEqual({ text: '👋 frens', caret: 2 })
  })

  test('appends when the caret is at the end', () => {
    expect(insertEmoji('nice', '🎉', 4, 4, 1000)).toEqual({ text: 'nice🎉', caret: 6 })
  })

  test('an out-of-range caret falls back to the end of the draft', () => {
    expect(insertEmoji('hi', '🔥', 9, 9, 1000)).toEqual({ text: 'hi🔥', caret: 4 })
  })

  test('a multi-unit emoji keeps the caret after the whole character', () => {
    const result = insertEmoji('', '❤️', 0, 0, 1000)
    expect(result.text).toBe('❤️')
    expect(result.caret).toBe('❤️'.length)
  })

  test('over the limit the tail is dropped, never the new emoji', () => {
    expect(insertEmoji('abc', '🚀', 0, 0, 4)).toEqual({ text: '🚀abc'.slice(0, 4), caret: 2 })
    expect(insertEmoji('abc', '🚀', 0, 0, 4).text.startsWith('🚀')).toBe(true)
  })

  test('a caret pushed past the limit is clamped back into the draft', () => {
    const result = insertEmoji('abcdef', '🚀', 6, 6, 4)
    expect(result.text).toBe('abcd')
    expect(result.caret).toBe(4)
  })
})

describe('EMOJI_GROUPS', () => {
  test('every emoji appears once across the picker', () => {
    const all = EMOJI_GROUPS.flatMap(group => group.emojis.map(([char]) => char))
    expect(new Set(all).size).toBe(all.length)
  })

  test('every emoji carries a name and a group label', () => {
    for (const group of EMOJI_GROUPS) {
      expect(group.label.trim()).not.toBe('')
      for (const [char, name] of group.emojis) {
        expect(char.length).toBeGreaterThan(0)
        expect(name.trim()).not.toBe('')
      }
    }
  })
})
