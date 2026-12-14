import encodeQR from 'qr'
import { describe, expect, it } from 'vitest'
import { qrShape } from './qr'

/** Expands the run-length path back into a grid, so the test checks pixels rather than strings */
function pixelsOf (path: string): Set<string> {
  const pixels = new Set<string>()
  for (const [, x, y, width] of path.matchAll(/M(\d+) (\d+)h(-?\d+)v1h-?\d+z/g)) {
    if (x == null || y == null || width == null) continue
    for (let i = 0; i < Number(width); i++) pixels.add(`${Number(x) + i},${y}`)
  }
  return pixels
}

function pixelsOfQr (text: string): { size: number, pixels: Set<string> } {
  const rows = encodeQR(text, 'raw', { ecc: 'low', border: 4 })
  const pixels = new Set<string>()
  rows.forEach((row, y) => {
    row.forEach((filled, x) => {
      if (filled) pixels.add(`${x},${y}`)
    })
  })
  return { size: rows.length, pixels }
}

describe('qrShape', () => {
  it('draws exactly the modules the QR encoder returns', () => {
    const text = 'dashpay://connect?v=2&n=t&r=AgKc4Q'
    const expected = pixelsOfQr(text)
    const { size, path } = qrShape(text)
    expect(size).toBe(expected.size)
    expect(pixelsOf(path)).toEqual(expected.pixels)
  })
})
