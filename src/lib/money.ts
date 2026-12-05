import type { Duffs } from './types'

/**
 * floor(total * part / whole), computed exactly.
 *
 * Two duff amounts multiply to about 10^18, past Number's 2^53 exact range, so the product and the
 * division happen in BigInt and only the floor comes back. This is the shape of Core's ProRataFloor,
 * whose 256-bit intermediate exists for the same reason.
 */
export function mulDiv (total: Duffs, part: Duffs, whole: Duffs): Duffs {
  if (whole === 0) return 0
  return Number((BigInt(total) * BigInt(part)) / BigInt(whole))
}