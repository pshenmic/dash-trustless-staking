import { describe, expect, test } from 'vitest'
import { mulDiv } from './money'

describe('mulDiv', () => {
  test('keeps the exact floor where a double loses a duff', () => {
    // issue #40: 500/300/200 DASH pool, the 300 share's early-exit bonus
    expect(mulDiv(307_446_335, 30_000_000_000, 50_000_000_000)).toBe(184_467_801)
    expect(Math.floor((307_446_335 * 30_000_000_000) / 50_000_000_000)).toBe(184_467_800)
  })

  test('floors, and answers zero for a zero weight', () => {
    expect(mulDiv(10, 1, 3)).toBe(3)
    expect(mulDiv(10, 0, 3)).toBe(0)
    expect(mulDiv(10, 1, 0)).toBe(0)
  })
})