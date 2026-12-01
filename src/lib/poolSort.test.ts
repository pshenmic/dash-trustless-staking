import { describe, expect, it } from 'vitest'
import type { PoolSummary } from '../data/queries'
import type { DisplayPool } from './poolName'
import { comparePools, nextSort, type TableSort } from './poolSort'

const DASH = 100_000_000

function summary (overrides: {
  id: string
  name: string
  createdAt: number
  joinedTotal?: number
  updatedAt?: number
  listStatus?: 'NEW' | 'LOCKED'
  operatorReward?: number
  entryFee?: number
  earlyPenalty?: number
}): PoolSummary {
  const pool: DisplayPool = {
    id: overrides.id,
    ownerId: '9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj',
    createdAt: overrides.createdAt,
    name: overrides.name,
    description: '',
    archived: false,
    operatorPubKey: '8f2f6f4b6b0f5c0b2f2f0f0c0e0d0a0b0c0d0e0f0a1b2c3d4e5f60718293a4b5c6d7e8f90102030405060708090a0b0c0d0e0f',
    votingAddress: 'yPq8pejXNEF482tfDiPS3SE1v4NgVzSu8U',
    operatorReward: overrides.operatorReward ?? 500,
    earlyPeriodBlocks: 0,
    earlyPenalty: overrides.earlyPenalty ?? 0,
    fee: 20_000,
    ...(overrides.entryFee != null ? { entryFee: overrides.entryFee } : {})
  }
  return {
    pool,
    lock: null,
    listStatus: overrides.listStatus ?? 'NEW',
    joinCount: 1,
    joinedTotal: overrides.joinedTotal ?? 0,
    updatedAt: overrides.updatedAt ?? overrides.createdAt + 60_000,
    ownerAddresses: [],
    running: false
  }
}

const natPool = summary({ id: 'GZJhyrvY', name: 'NatPool', createdAt: 1_764_000_000_000, joinedTotal: 1_000 * DASH, listStatus: 'LOCKED', earlyPenalty: 5 * DASH })
const smallPool = summary({ id: 'B1pLTkr8', name: 'alpha pool', createdAt: 1_764_100_000_000, joinedTotal: 120 * DASH, operatorReward: 250, entryFee: 1 * DASH })
const emptyPool = summary({ id: 'FnNR1G66', name: 'Zebra pool', createdAt: 1_764_200_000_000, joinedTotal: 0, listStatus: 'LOCKED' })

const ids = (sort: TableSort): string[] =>
  [natPool, smallPool, emptyPool].sort(comparePools(sort)).map(s => s.pool.id)

describe('comparePools', () => {
  it('opens on the newest pool when sorting by creation', () => {
    expect(ids({ column: 'created', direction: 'desc' })).toEqual(['FnNR1G66', 'B1pLTkr8', 'GZJhyrvY'])
    expect(ids({ column: 'created', direction: 'asc' })).toEqual(['GZJhyrvY', 'B1pLTkr8', 'FnNR1G66'])
  })

  it('sorts shares and fees numerically, not as text', () => {
    expect(ids({ column: 'shares', direction: 'desc' })).toEqual(['GZJhyrvY', 'B1pLTkr8', 'FnNR1G66'])
    expect(ids({ column: 'shares', direction: 'asc' })).toEqual(['FnNR1G66', 'B1pLTkr8', 'GZJhyrvY'])
    expect(ids({ column: 'fee', direction: 'asc' })).toEqual(['B1pLTkr8', 'FnNR1G66', 'GZJhyrvY'])
  })

  it('reads a missing entry fee as zero, so free pools lead', () => {
    expect(ids({ column: 'entry', direction: 'asc' })).toEqual(['FnNR1G66', 'GZJhyrvY', 'B1pLTkr8'])
    expect(ids({ column: 'penalty', direction: 'desc' })).toEqual(['GZJhyrvY', 'FnNR1G66', 'B1pLTkr8'])
  })

  it('puts Open pools before Locked ones ascending, and ignores name case', () => {
    expect(ids({ column: 'status', direction: 'asc' })).toEqual(['B1pLTkr8', 'FnNR1G66', 'GZJhyrvY'])
    expect(ids({ column: 'status', direction: 'desc' })).toEqual(['FnNR1G66', 'GZJhyrvY', 'B1pLTkr8'])
    expect(ids({ column: 'name', direction: 'asc' })).toEqual(['B1pLTkr8', 'GZJhyrvY', 'FnNR1G66'])
  })

  it('sorts by the last act on the pool, not by when it was created', () => {
    // The oldest pool is the one that was touched most recently
    const oldButTouched = summary({ id: 'old', name: 'old', createdAt: 1_764_000_000_000, updatedAt: 1_764_300_000_000 })
    const newAndQuiet = summary({ id: 'new', name: 'new', createdAt: 1_764_200_000_000, updatedAt: 1_764_200_000_000 })
    expect([newAndQuiet, oldButTouched].sort(comparePools({ column: 'updated', direction: 'desc' })).map(s => s.pool.id))
      .toEqual(['old', 'new'])
    expect([newAndQuiet, oldButTouched].sort(comparePools({ column: 'updated', direction: 'asc' })).map(s => s.pool.id))
      .toEqual(['new', 'old'])
  })

  it('falls back to the newest pool when two rows share a key', () => {
    const first = summary({ id: 'first', name: 'same', createdAt: 1, joinedTotal: 500 * DASH })
    const second = summary({ id: 'second', name: 'same', createdAt: 2, joinedTotal: 500 * DASH })
    expect([first, second].sort(comparePools({ column: 'shares', direction: 'asc' })).map(s => s.pool.id))
      .toEqual(['second', 'first'])
  })
})

describe('nextSort', () => {
  it('starts a new column at the direction that column reads', () => {
    expect(nextSort({ column: 'created', direction: 'desc' }, 'name')).toEqual({ column: 'name', direction: 'asc' })
    expect(nextSort({ column: 'name', direction: 'asc' }, 'shares')).toEqual({ column: 'shares', direction: 'desc' })
    expect(nextSort({ column: 'name', direction: 'asc' }, 'entry')).toEqual({ column: 'entry', direction: 'asc' })
  })

  it('flips the direction when the active column is clicked again', () => {
    expect(nextSort({ column: 'shares', direction: 'desc' }, 'shares')).toEqual({ column: 'shares', direction: 'asc' })
    expect(nextSort({ column: 'shares', direction: 'asc' }, 'shares')).toEqual({ column: 'shares', direction: 'desc' })
  })
})