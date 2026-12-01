import { describe, expect, it } from 'vitest'
import type { DashscanAddressTx } from './economics'
import type { DisplayPool } from './poolName'
import { earningsByAddress, payoutFeed, shareEarned, sharePayouts, stakerTotals, type StakerShare } from './staker'
import type { Join, PoolStatus } from './types'

const DASH = 100_000_000
const REGISTERED = 1_589_864
const ADDRESS = 'yLzmKvXK3dsopAQMYGafo1wZY3qGj4ku7S'

function pool (id: string, name: string): DisplayPool {
  return {
    id,
    ownerId: '9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj',
    createdAt: 1_764_000_000_000,
    name,
    description: '',
    archived: false,
    operatorPubKey: '8f2f6f4b6b0f5c0b2f2f0f0c0e0d0a0b0c0d0e0f0a1b2c3d4e5f60718293a4b5c6d7e8f90102030405060708090a0b0c0d0e0f',
    votingAddress: 'yPq8pejXNEF482tfDiPS3SE1v4NgVzSu8U',
    operatorReward: 500,
    earlyPeriodBlocks: 0,
    earlyPenalty: 0,
    fee: 20_000
  }
}

function join (id: string, poolId: string, amount: number): Join {
  return {
    id,
    ownerId: '9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj',
    createdAt: 1_764_000_000_000,
    poolId,
    amount,
    ownerAddress: 'yapjXGvfPw9PVXwegpwksaqzwc8Y1eob28',
    refundAddress: 'yNysVtcAimHDTBgQaeuvmWvH6iwTY54LFE',
    inputs: [{ txid: 'fcaf222418f9995a690b0853d68c153de3bb1380dff6aa9291479800b6361697', vout: 1 }],
    changeAddress: 'yX8dam3M9azouUTLadzvmZYitBK84ZLcJ8'
  }
}

function share (over: Partial<StakerShare> & { id?: string, amount?: number, poolId?: string, status?: PoolStatus } = {}): StakerShare {
  const poolId = over.poolId ?? 'GZJhyrvY8X5YQ4pqFeyRJ4xmCGLQHufRNpHVUq6DF5Xi'
  return {
    generation: 'v2',
    pool: over.pool ?? pool(poolId, 'NatPool'),
    join: over.join ?? join(over.id ?? 'join-1', poolId, over.amount ?? 120 * DASH),
    status: over.status ?? 'FORMED',
    selected: over.selected ?? true,
    registeredHeight: over.registeredHeight === undefined ? REGISTERED : over.registeredHeight,
    payee: over.payee ?? ADDRESS
  }
}

function coinbase (height: number, at: string, outputs: Array<{ address: string, value: number }>, type = 'COINBASE'): DashscanAddressTx {
  return { type, blockHeight: height, timestamp: at, vOut: outputs }
}

describe('sharePayouts', () => {
  const transactions: DashscanAddressTx[] = [
    // Before this share existed: a reused address must not hand this over
    coinbase(REGISTERED - 10, '2026-11-01T10:00:00.000Z', [{ address: ADDRESS, value: 50 * DASH }]),
    coinbase(REGISTERED, '2026-11-12T00:32:06.000Z', [{ address: ADDRESS, value: 12.5 * DASH }, { address: 'yOther', value: 3 * DASH }]),
    coinbase(REGISTERED + 100, '2026-11-12T04:44:23.000Z', [{ address: 'yOther', value: 99 * DASH }]),
    coinbase(REGISTERED + 200, '2026-11-13T00:00:00.000Z', [{ address: ADDRESS, value: 6 * DASH }]),
    coinbase(REGISTERED + 300, '2026-11-13T05:00:00.000Z', [{ address: ADDRESS, value: 4 * DASH }], 'TRANSFER')
  ]

  it('counts only coinbase outputs to the address, from the registration height on', () => {
    const payouts = sharePayouts(transactions, ADDRESS, REGISTERED)
    expect(payouts.map(p => p.amount)).toEqual([12.5 * DASH, 6 * DASH])
    expect(payouts[0].height).toBe(REGISTERED)
  })

  it('leaves out a payout mined before the pool registered', () => {
    expect(sharePayouts(transactions, ADDRESS, REGISTERED)).toHaveLength(2)
    expect(sharePayouts(transactions, ADDRESS, REGISTERED - 10)).toHaveLength(3)
  })
})

describe('earningsByAddress', () => {
  const transactions = new Map([
    [ADDRESS, [
      coinbase(REGISTERED, '2026-11-12T00:32:06.000Z', [{ address: ADDRESS, value: 12.5 * DASH }]),
      coinbase(REGISTERED + 40, '2026-11-13T00:32:06.000Z', [{ address: ADDRESS, value: 7.5 * DASH }])
    ]]
  ])

  it('credits a single-share address to its pool', () => {
    const [entry] = earningsByAddress([share()], transactions)
    expect(entry).toMatchObject({ address: ADDRESS, rewards: 20 * DASH, shared: false })
    expect(entry.poolIds).toEqual(['GZJhyrvY8X5YQ4pqFeyRJ4xmCGLQHufRNpHVUq6DF5Xi'])
  })

  it('marks an address that pays two shares as shared and opens at the earlier registration', () => {
    const older = share({ poolId: '7SeEseR6', registeredHeight: REGISTERED - 40, pool: pool('7SeEseR6', 'Test pool') })
    const [entry] = earningsByAddress([older, share()], transactions)
    expect(entry.shared).toBe(true)
    expect(entry.poolIds).toHaveLength(2)
    expect(entry.payouts).toHaveLength(2)
    expect(shareEarned(older, [entry])).toEqual({ rewards: 20 * DASH, shared: true })
  })

  it('ignores shares that never registered', () => {
    expect(earningsByAddress([share({ registeredHeight: null })], transactions)).toEqual([])
  })
})

describe('stakerTotals', () => {
  it('counts committed money without the refunded pool, and running money only where it serves', () => {
    const totals = stakerTotals([
      share({ id: 'a', amount: 500 * DASH, status: 'FORMED' }),
      share({ id: 'b', amount: 280 * DASH, status: 'SIGNING' }),
      share({ id: 'c', amount: 120 * DASH, status: 'DISSOLVED' })
    ], [])
    expect(totals.committed).toBe(780 * DASH)
    expect(totals.running).toBe(500 * DASH)
    expect(totals.counts).toEqual({ open: 0, signing: 1, formed: 1, error: 0, dissolved: 1 })
    expect(totals.apy).toBeNull()
  })

  it('realises a rate over the payout window, against what is running', () => {
    const earnings = earningsByAddress([share({ amount: 500 * DASH })], new Map([[ADDRESS, [
      coinbase(REGISTERED, '2026-11-12T00:00:00.000Z', [{ address: ADDRESS, value: 10 * DASH }]),
      coinbase(REGISTERED + 576, '2026-11-13T00:00:00.000Z', [{ address: ADDRESS, value: 10 * DASH }])
    ]]]))
    const totals = stakerTotals([share({ amount: 500 * DASH })], earnings)
    expect(totals.earned).toBe(20 * DASH)
    expect(totals.days).toBe(1)
    // 20 DASH on 500 DASH in one day, annualised
    expect(totals.apy).toBeCloseTo(1460, 0)
  })
})

describe('payoutFeed', () => {
  it('reads newest first and only names a pool when one pays the address', () => {
    const single = earningsByAddress([share()], new Map([[ADDRESS, [
      coinbase(REGISTERED, '2026-11-12T00:00:00.000Z', [{ address: ADDRESS, value: 5 * DASH }]),
      coinbase(REGISTERED + 40, '2026-11-13T00:00:00.000Z', [{ address: ADDRESS, value: 6 * DASH }])
    ]]]))
    const feed = payoutFeed(single)
    expect(feed[0].amount).toBe(6 * DASH)
    expect(feed[0].poolId).toBe('GZJhyrvY8X5YQ4pqFeyRJ4xmCGLQHufRNpHVUq6DF5Xi')

    const shared = earningsByAddress([
      share({ poolId: 'GZJhyrvY', pool: pool('GZJhyrvY', 'NatPool') }),
      share({ poolId: '7SeEseR6', pool: pool('7SeEseR6', 'Test pool') })
    ], new Map([[ADDRESS, [coinbase(REGISTERED, '2026-11-12T00:00:00.000Z', [{ address: ADDRESS, value: 5 * DASH }])]]]))
    expect(payoutFeed(shared)[0].poolId).toBeNull()
  })
})