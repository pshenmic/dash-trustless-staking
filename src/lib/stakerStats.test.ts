import { base58 } from '@scure/base'
import { describe, expect, test } from 'vitest'
import { DUFFS_PER_DASH } from './consensus'
import { withDisplayMeta } from './poolName'
import type { AddressEarnings, StakerShare } from './staker'
import { stakerEarnings, stakerStats, type StakerDocuments } from './stakerStats'
import type { Consent, Feedback, Funding, Join, Lock, Message, Pool, PoolMeta, Release, Vote } from './types'

const idOf = (n: number): string => base58.encode(Uint8Array.from({ length: 32 }, (_, i) => i === 0 ? n : 0))
const DASH = DUFFS_PER_DASH
const AT = new Date(2026, 11, 1, 12).getTime()

const pool = (id: string, ownerId = 'creator-1'): Pool => ({
  id,
  ownerId,
  createdAt: AT,
  operatorPubKey: 'op-key',
  votingAddress: 'yVoting',
  operatorReward: 0,
  earlyPeriodBlocks: 0,
  earlyPenalty: 0,
  fee: 10_000_000
})

const join = (id: string, ownerId: string, poolId: string, dash = 250, createdAt = AT): Join => ({
  id,
  ownerId,
  poolId,
  createdAt,
  amount: dash * DASH,
  ownerAddress: `yOwner-${ownerId}`,
  refundAddress: `yRefund-${ownerId}`,
  inputs: [{ txid: 'ab'.repeat(32), vout: 0 }],
  changeAddress: `yChange-${ownerId}`
})

const lock = (poolId: string, ownerId: string, joinIds: string[] = []): Lock => ({ id: idOf(200), ownerId, poolId, createdAt: AT, joinIds })
const consent = (ownerId: string): Consent => ({ id: idOf(201), ownerId, createdAt: AT, lockId: idOf(200), signature: 'c2ln' })
const funding = (ownerId: string): Funding => ({ id: idOf(202), ownerId, createdAt: AT, lockId: idOf(200), scriptSigs: ['00'] })
const vote = (ownerId: string): Vote => ({ id: idOf(203), ownerId, createdAt: AT, poolId: idOf(1), proposalHash: 'ab'.repeat(32), outcome: 1 })
const review = (ownerId: string): Feedback => ({ id: idOf(204), ownerId, createdAt: AT, poolId: idOf(1), rating: 5, text: 'Reliable operator.' })
const message = (ownerId: string, id: number, channel = 'global'): Message => ({ id: idOf(id), ownerId, createdAt: AT, channel, text: 'Any pool forming?' })
const release = (ownerId: string): Release => ({ id: idOf(206), ownerId, createdAt: AT, poolId: idOf(1), lockId: idOf(200) })
const meta = (ownerId: string): PoolMeta => ({ id: idOf(207), ownerId, createdAt: AT, poolId: idOf(1), name: 'Pool One' })

const empty = (): StakerDocuments => ({
  pools: [], joins: [], locks: [], releases: [], metas: [], votes: [], reviews: [], messages: [], consents: [], fundings: [], feeFundings: []
})

describe('stakerStats', () => {
  test('a topped-up share is one pool, counted as two acts', () => {
    const documents = {
      ...empty(),
      joins: [
        join(idOf(1), 'A', idOf(10), 250, AT),
        join(idOf(2), 'A', idOf(10), 500, AT + 60_000)
      ]
    }
    const stats = stakerStats(documents)
    expect(stats.known).toBe(1)
    expect(stats.poolJoins).toBe(1)
    expect(stats.stakers[0]).toMatchObject({ identityId: 'A', pools: 1, actions: 2, messages: 0, score: 2 })
  })

  test('pools joined are counted per identity across the history', () => {
    const documents = {
      ...empty(),
      pools: [pool(idOf(10)), pool(idOf(11))],
      joins: [
        join(idOf(1), 'A', idOf(10)),
        join(idOf(2), 'A', idOf(11)),
        join(idOf(3), 'B', idOf(10))
      ]
    }
    const stats = stakerStats(documents)
    expect(stats.known).toBe(2)
    expect(stats.poolJoins).toBe(3)
    expect(stats.stakers.find(row => row.identityId === 'A')?.pools).toBe(2)
    expect(stats.stakers.find(row => row.identityId === 'B')?.pools).toBe(1)
  })

  test('a chat visitor is not a staker and their message is not counted', () => {
    const documents = {
      ...empty(),
      joins: [join(idOf(1), 'A', idOf(10))],
      messages: [message('visitor', 301), message('A', 302, idOf(10)), message('A', 303)]
    }
    const stats = stakerStats(documents)
    expect(stats.stakers.map(row => row.identityId)).toEqual(['A'])
    expect(stats.messages).toBe(2)
    expect(stats.stakers[0].score).toBe(1 + 2)
  })

  test('votes, reviews and messages add to the score and are totalled', () => {
    const documents = {
      ...empty(),
      joins: [join(idOf(1), 'A', idOf(10))],
      votes: [vote('A'), vote('A')],
      reviews: [review('A')],
      messages: [message('A', 304, idOf(10))]
    }
    const stats = stakerStats(documents)
    // one join + two votes + one review, plus one chat message
    expect(stats.stakers[0]).toMatchObject({ actions: 4, messages: 1, votes: 2, reviews: 1, score: 5 })
    expect(stats.votingStakers).toBe(1)
    expect(stats.votes).toBe(2)
  })

  test('a creator who never joined does not enter the rating or the totals', () => {
    const documents = {
      ...empty(),
      pools: [pool(idOf(10), 'creator-1')],
      joins: [join(idOf(1), 'A', idOf(10))],
      locks: [lock(idOf(10), 'creator-1', [idOf(1)])],
      releases: [release('creator-1')],
      metas: [meta('creator-1')],
      feeFundings: [funding('creator-1')]
    }
    const stats = stakerStats(documents)
    expect(stats.known).toBe(1)
    expect(stats.stakers[0]).toMatchObject({ identityId: 'A', actions: 1 })
    expect(stats.actions).toBe(1)
  })

  test('a creator who is also a staker is charged with their pool, lock, metadata and release', () => {
    const documents = {
      ...empty(),
      pools: [pool(idOf(10), 'A')],
      joins: [join(idOf(1), 'A', idOf(10))],
      locks: [lock(idOf(10), 'A', [idOf(1)])],
      releases: [release('A')],
      metas: [meta('A')]
    }
    const stats = stakerStats(documents)
    // pool + join + lock + release + metadata
    expect(stats.stakers[0]).toMatchObject({ actions: 5, score: 5 })
  })

  test('signatures are acts for the member who published them', () => {
    const documents = {
      ...empty(),
      joins: [join(idOf(1), 'A', idOf(10))],
      locks: [lock(idOf(10), 'creator-1', [idOf(1)])],
      consents: [consent('A')],
      fundings: [funding('A')]
    }
    const stats = stakerStats(documents)
    expect(stats.stakers[0]).toMatchObject({ actions: 3, score: 3 })
  })

  test('the rating sorts by score, then pools, then identity id', () => {
    const documents = {
      ...empty(),
      joins: [
        join(idOf(1), 'b', idOf(10)),
        join(idOf(2), 'a', idOf(10)),
        join(idOf(3), 'c', idOf(10)),
        join(idOf(4), 'd', idOf(10)),
        join(idOf(5), 'd', idOf(11))
      ],
      votes: [vote('c')]
    }
    const stats = stakerStats(documents)
    // d and c tie on score; d has two pools and takes the tie-break, a and b fall back to the id
    expect(stats.stakers.map(row => row.identityId)).toEqual(['d', 'c', 'a', 'b'])
  })
})

const share = (ownerId: string, payee: string, registeredHeight: number | null = 100): StakerShare => ({
  generation: 'v2',
  pool: withDisplayMeta(pool(idOf(10))),
  join: join(idOf(1), ownerId, idOf(10)),
  status: 'FORMED',
  selected: true,
  registeredHeight,
  payee
})

const address = (payee: string, dash: number, shared = false): AddressEarnings => ({
  address: payee,
  payouts: [],
  rewards: dash * DASH,
  firstAt: null,
  lastAt: null,
  poolIds: [idOf(10)],
  shared
})

describe('stakerEarnings', () => {
  test('an identity earns its payout addresses once, however many shares pay them', () => {
    const shares = [share('A', 'yAddr1'), share('A', 'yAddr1')]
    const earnings = stakerEarnings(shares, [address('yAddr1', 120.5)])
    expect(earnings.total).toBe(120.5 * DASH)
    expect(earnings.addresses).toBe(1)
    expect(earnings.byOwner.get('A')).toEqual({ earned: 120.5 * DASH, shared: false })
  })

  test('a shared payout address is marked and counted once in the total', () => {
    const shares = [share('A', 'yShared'), share('B', 'yShared')]
    const earnings = stakerEarnings(shares, [address('yShared', 42, true)])
    expect(earnings.total).toBe(42 * DASH)
    expect(earnings.byOwner.get('A')).toEqual({ earned: 42 * DASH, shared: true })
    expect(earnings.byOwner.get('B')).toEqual({ earned: 42 * DASH, shared: true })
  })

  test('a share whose pool never registered earns nothing and adds no address', () => {
    const shares = [share('A', 'yAddr1'), share('C', 'yUnregistered', null)]
    const earnings = stakerEarnings(shares, [address('yAddr1', 10), address('yUnregistered', 999)])
    expect(earnings.total).toBe(10 * DASH)
    expect(earnings.addresses).toBe(1)
    expect(earnings.byOwner.has('C')).toBe(false)
  })

  test('two payees of one identity are summed', () => {
    const shares = [share('A', 'yAddr1'), share('A', 'yAddr2')]
    const earnings = stakerEarnings(shares, [address('yAddr1', 10.25), address('yAddr2', 4.75)])
    expect(earnings.byOwner.get('A')).toEqual({ earned: 15 * DASH, shared: false })
  })
})