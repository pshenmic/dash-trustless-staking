import encodeQR from 'qr'

/**
 * A QR code as one SVG path on a `size` by `size` grid, quiet zone included. Each row is written as
 * horizontal runs (`M x y h w v1 h -w z`) instead of one rect per module.
 */
export function qrShape (text: string): { size: number, path: string } {
  const rows = encodeQR(text, 'raw', { ecc: 'low', border: 4 })
  let path = ''
  rows.forEach((row, y) => {
    let x = 0
    while (x < row.length) {
      if (row[x] !== true) {
        x += 1
        continue
      }
      let end = x
      while (row[end] === true) end += 1
      path += `M${x} ${y}h${end - x}v1h${x - end}z`
      x = end
    }
  })
  return { size: rows.length, path }
}
