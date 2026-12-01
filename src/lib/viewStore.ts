/*
 * The pools view this browser used last. Client-side only, per origin and best effort, exactly like the
 * hidden set: a blocked localStorage simply means the grid opens as cards again.
 */

const KEY = 'dts:pools-view:v1'

export type PoolView = 'cards' | 'table'

export function readPoolView (): PoolView {
  try {
    return localStorage.getItem(KEY) === 'table' ? 'table' : 'cards'
  } catch {
    return 'cards'
  }
}

export function writePoolView (view: PoolView): void {
  try {
    localStorage.setItem(KEY, view)
  } catch {
    // Storage unavailable: the next load opens as cards
  }
}