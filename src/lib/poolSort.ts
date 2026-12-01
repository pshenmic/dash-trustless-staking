import type { PoolSummary } from '../data/queries'

/*
 * Ordering for the pools table. Every key is already in PoolSummary, so a header click re-sorts what
 * the page holds — no query, and the same list the cards render.
 */

export type PoolColumn = 'name' | 'status' | 'shares' | 'fee' | 'entry' | 'penalty' | 'created' | 'updated'
export type SortDirection = 'asc' | 'desc'

export interface TableSort {
  column: PoolColumn
  direction: SortDirection
}

/** Open before Locked when ascending: the pools someone can still join come first */
const STATUS_RANK: Record<PoolSummary['listStatus'], number> = { NEW: 0, LOCKED: 1 }

const VALUE: Record<PoolColumn, (summary: PoolSummary) => number | string> = {
  name: s => s.pool.name.toLowerCase(),
  status: s => STATUS_RANK[s.listStatus],
  shares: s => s.joinedTotal,
  fee: s => s.pool.operatorReward,
  entry: s => s.pool.entryFee ?? 0,
  penalty: s => s.pool.earlyPenalty,
  created: s => s.pool.createdAt,
  updated: s => s.updatedAt
}

/** A column opens the way that column reads: names and fees low→high, money and dates newest first */
const OPENING: Record<PoolColumn, SortDirection> = {
  name: 'asc',
  status: 'asc',
  shares: 'desc',
  fee: 'asc',
  entry: 'asc',
  penalty: 'asc',
  created: 'desc',
  updated: 'desc'
}

/** Clicking the active column flips it; clicking another starts at that column's natural direction */
export function nextSort (current: TableSort, column: PoolColumn): TableSort {
  if (current.column !== column) return { column, direction: OPENING[column] }
  return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' }
}

export function comparePools (sort: TableSort): (a: PoolSummary, b: PoolSummary) => number {
  const direction = sort.direction === 'asc' ? 1 : -1
  const value = VALUE[sort.column]
  return (a, b) => {
    const left = value(a)
    const right = value(b)
    if (left === right) {
      // Equal keys keep a stable, meaningful order: the most recent pool leads
      return b.pool.createdAt - a.pool.createdAt
    }
    return typeof left === 'number' && typeof right === 'number'
      ? (left - right) * direction
      : String(left).localeCompare(String(right)) * direction
  }
}