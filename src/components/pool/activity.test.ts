import { describe, expect, test } from 'vitest'
import { poolEvents, poolMetaEvents, voteEvents } from './activity'
import type { Join, Lock, PoolMeta, Vote } from '../../lib/types'
import type { PoolState } from '../../data/queries'

const PROP = '5884221907e247d044102fbc3e20544b999ecbfc0fef3b4f8f4607da1f6f5abe'
const member = (ownerId: string): Join => ({
  id: `join-${ownerId}`, ownerId, createdAt: 0, poolId: 'pool', amount: 100_000_000,
  ownerAddress: 'yOwner', refundAddress: 'yRefund', inputs: [], changeAddress: 'yChange'
})
const vote = (ownerId: string, outcome: 1 | 2 | 3, createdAt: number): Vote =>
  ({ id: `v-${ownerId}-${createdAt}`, ownerId, createdAt, poolId: 'pool', proposalHash: PROP, outcome })
const voteOn = (proposalHash: string, ownerId: string, outcome: 1 | 2 | 3, createdAt: number): Vote =>
  ({ id: `v-${ownerId}-${proposalHash}-${createdAt}`, ownerId, createdAt, poolId: 'pool', proposalHash, outcome })

describe('voteEvents', () => {
  const members = [member('A'), member('B')]
  test('non-member votes are excluded', () => {
    expect(voteEvents([vote('A', 1, 1000), vote('D', 2, 2000)], members)).toHaveLength(1)
  })
  test('every member choice including a superseded one gets a line', () => {
    const events = voteEvents([vote('A', 1, 1000), vote('A', 2, 2000)], members)
    expect(events).toHaveLength(2)
    expect(events[0].text).toContain('YES')
    expect(events[1].text).toContain('NO')
  })
  test('event shape uses a short proposal hash', () => {
    const [e] = voteEvents([vote('A', 2, 2000)], members)
    expect(e).toEqual({ at: 2000, who: 'A', text: `recorded NO on proposal ${PROP.slice(0, 8)}…`, tone: 'mint' })
  })
  test('empty votes is empty', () => {
    expect(voteEvents([], members)).toEqual([])
  })

  // A member who records choices on the whole list in one sitting must not get one line per proposal
  test('choices recorded in one sitting are one line with its tally', () => {
    const events = voteEvents([
      voteOn('a'.repeat(64), 'A', 1, 1000),
      voteOn('b'.repeat(64), 'A', 2, 2000),
      voteOn('c'.repeat(64), 'A', 3, 3000)
    ], members)
    expect(events).toEqual([{ at: 3000, who: 'A', text: 'recorded choices on 3 proposals — 1 yes · 1 no · 1 abstain', tone: 'mint' }])
  })
  test('one outcome across a round names it once', () => {
    const events = voteEvents([voteOn('a'.repeat(64), 'A', 1, 1000), voteOn('b'.repeat(64), 'A', 1, 2000)], members)
    expect(events.map(e => e.text)).toEqual(['recorded YES on 2 proposals'])
  })
  test('a pause starts a new round', () => {
    const events = voteEvents([voteOn('a'.repeat(64), 'A', 1, 0), voteOn('b'.repeat(64), 'A', 2, 6 * 60_000)], members)
    expect(events).toHaveLength(2)
    expect(events[0].text).toBe(`recorded YES on proposal ${'a'.repeat(64).slice(0, 8)}…`)
  })
  test('each member has their own round, in time order', () => {
    const events = voteEvents([
      voteOn('a'.repeat(64), 'B', 2, 2000),
      voteOn('b'.repeat(64), 'A', 1, 1000),
      voteOn('c'.repeat(64), 'A', 3, 1500)
    ], members)
    expect(events.map(e => [e.who, e.at])).toEqual([['A', 1500], ['B', 2000]])
  })
})
describe('poolEvents — join history', () => {
  const join = (ownerId: string, createdAt: number): Join => ({
    id: `join-${createdAt}`, ownerId, createdAt, poolId: 'pool', amount: 100 * 100_000_000,
    ownerAddress: 'yOwner', refundAddress: 'yRefund', inputs: [], changeAddress: 'yChange'
  })
  const state = (joins: Join[]): PoolState => ({
    pool: { id: 'pool', ownerId: 'creator', createdAt: 0, name: 'Pool', description: '', archived: false },
    joins, allJoins: joins, lock: null, members: [], status: 'NEW', regTx: null
  }) as unknown as PoolState

  test('a top-up keeps the earlier join in the feed and reads as an update', () => {
    const texts = poolEvents(state([join('A', 1), join('A', 2)])).map(e => e.text)
    expect(texts[1]).toMatch(/^took a .* share$/)
    expect(texts[2]).toMatch(/^updated their share to /)
  })

  test('two identities each get a plain join line', () => {
    const texts = poolEvents(state([join('A', 1), join('B', 2)])).map(e => e.text)
    expect(texts[1]).toMatch(/^took a .* share$/)
    expect(texts[2]).toMatch(/^took a .* share$/)
  })
})

describe('poolMetaEvents', () => {
  const meta = (createdAt: number, fields: Partial<PoolMeta>, ownerId = 'creator'): PoolMeta =>
    ({ id: `m-${createdAt}-${ownerId}`, ownerId, createdAt, poolId: 'pool', ...fields })
  const owner = { ownerId: 'creator', name: undefined, description: undefined }

  test('a stranger cannot put a line in the pool history', () => {
    expect(poolMetaEvents([meta(1000, { name: 'Hijack' }, 'stranger')], owner)).toEqual([])
  })
  test('one revision with two changes is two lines', () => {
    const events = poolMetaEvents([meta(1000, { name: 'Hyperwave', description: 'A node in Berlin' })], owner)
    expect(events).toEqual([
      { at: 1000, who: 'creator', text: 'renamed the pool to “Hyperwave”', tone: 'brand' },
      { at: 1000, who: 'creator', text: 'added a pool description', tone: 'brand' }
    ])
  })
  test('a save that repeats the values adds no line', () => {
    const revision = { name: 'Hyperwave', description: 'A node in Berlin' }
    expect(poolMetaEvents([meta(1000, revision), meta(2000, revision)], owner)).toHaveLength(2)
  })
  test('clearing every field returns the pool to anonymous and says so, change by change', () => {
    const events = poolMetaEvents([meta(1000, { name: 'Hyperwave', description: 'Text' }), meta(2000, {})], owner)
    expect(events.filter(e => e.at === 2000)).toEqual([
      { at: 2000, who: 'creator', text: 'removed the pool title', tone: 'brand' },
      { at: 2000, who: 'creator', text: 'removed the pool description', tone: 'brand' }
    ])
  })
  test('a generation 1 pool keeps its own name, so a description-only revision is not a rename', () => {
    const legacy = { ownerId: 'creator', name: 'Legacy Node #1', description: undefined }
    const events = poolMetaEvents([meta(1000, { description: 'Promo text' })], legacy)
    expect(events[0].text).toBe('added a pool description')
  })
})

describe('poolEvents — status is a state, not an act', () => {
  const state = (over: Partial<PoolState>): PoolState => ({
    pool: { id: 'pool', ownerId: 'creator', createdAt: 0, name: 'Pool', description: '', archived: false },
    joins: [], allJoins: [], lock: null, members: [], status: 'NEW', regTx: null,
    ...over
  }) as unknown as PoolState
  const texts = (over: Partial<PoolState>): string[] => poolEvents(state(over)).map(e => e.text)

  test('a grace-window pool logs no "waiting for the operator" line', () => {
    expect(texts({ status: 'REGISTERED' })).toEqual(['created the pool'])
  })

  test('an erroring pool logs nothing in the feed — the panel carries the status', () => {
    expect(texts({
      status: 'ERROR', masternode: { proTxHash: 'a'.repeat(64), isValid: false, service: '[::]:0' }
    })).toEqual(['created the pool'])
    expect(texts({ status: 'ERROR', masternode: null, lockProblems: ['Share 2 uses yOwner, already taken'] }))
      .toEqual(['created the pool'])
  })

  test('dissolution still logs, because it moved every member’s coins', () => {
    expect(texts({ status: 'DISSOLVED' })).toContain('Masternode dissolved')
  })
})

describe('poolEvents — a re-lock is an act too', () => {
  const state = (locks: Lock[]): PoolState => ({
    pool: { id: 'pool', ownerId: 'creator', createdAt: 0, name: 'Pool', description: '', archived: false },
    joins: [], allJoins: [], lock: locks.at(-1) ?? null, locks, members: [], status: 'SIGNING', regTx: null
  }) as unknown as PoolState
  const lock = (id: string, createdAt: number): Lock => ({
    id, poolId: 'pool', ownerId: 'creator', joinIds: [], createdAt
  })

  test('the superseded lock keeps its line and the new one reads as a re-lock', () => {
    const lines = poolEvents(state([lock('ab', 100), lock('ac', 200)])).map(e => e.text)
    expect(lines.filter(line => line.includes('locked the pool'))).toEqual([
      'locked the pool',
      're-locked the pool with 0 members'
    ])
  })

  test('a pool locked once still reads as a plain lock', () => {
    expect(poolEvents(state([lock('ab', 100)])).map(e => e.text)).toContain('locked the pool with 0 members')
  })
})

describe('poolEvents — the creator’s registration fee', () => {
  const pool = { id: 'pool', ownerId: 'creator', createdAt: 0, name: 'Pool', description: '', archived: false, fee: 20_000, feePayer: 'creator' as const }
  const state = (over: Partial<PoolState>): PoolState => ({
    pool, joins: [], allJoins: [], lock: null, members: [], status: 'NEW', regTx: null,
    ...over
  }) as unknown as PoolState

  test('signing the fee adds a line from the creator', () => {
    const feeFunding = { id: 'fee', ownerId: 'creator', createdAt: 3000, lockId: 'lock', scriptSigs: ['00'] }
    expect(poolEvents(state({ feeFunding } as Partial<PoolState>))).toContainEqual({
      at: 3000, who: 'creator', text: 'signed the 0.0002 DASH registration fee'
    })
  })

  test('no line before the creator has signed', () => {
    expect(poolEvents(state({})).map(e => e.text)).not.toContain('signed the 0.0002 DASH registration fee')
  })
})

describe('poolEvents — a release is an act', () => {
  const state = (over: Partial<PoolState> = {}): PoolState => ({
    pool: { id: 'pool', ownerId: 'creator', createdAt: 0, name: 'Pool', description: '', archived: false },
    joins: [], allJoins: [], lock: null, locks: [], releasedLock: null, releases: [], members: [],
    status: 'NEW', regTx: null,
    ...over
  }) as unknown as PoolState
  const release = { id: 'release', ownerId: 'creator', createdAt: 500, poolId: 'pool', lockId: 'lock' }

  test('the feed shows the release that let shares be replaced', () => {
    expect(poolEvents(state({ releases: [release] })).map(e => e.text))
      .toContain('released the pool so shares can be replaced')
  })

  test('a pool nobody released logs no release line', () => {
    expect(poolEvents(state()).map(e => e.text).join(' ')).not.toContain('released the pool')
  })
})

describe('poolEvents — the registration carries the block time', () => {
  const state = (over: Partial<PoolState> = {}): PoolState => ({
    pool: { id: 'pool', ownerId: 'creator', createdAt: 0, name: 'Pool', description: '', archived: false },
    joins: [], allJoins: [], lock: null, members: [], status: 'FORMED',
    regTx: { txid: 'a'.repeat(64), height: 1_602_689 }, registeredAt: 1_767_000_000_000,
    ...over
  }) as unknown as PoolState
  const registered = (s: PoolState): ReturnType<typeof poolEvents>[number] | undefined =>
    poolEvents(s).find(e => e.text.startsWith('Registered on chain'))

  test('the line sits at the block header time, so it sorts into the history', () => {
    const event = registered(state())
    expect(event?.text).toBe('Registered on chain at block 1,602,689')
    expect(event?.at).toBe(1_767_000_000_000)
  })

  test('an unreadable header still names the block, without a moment', () => {
    const event = registered(state({ registeredAt: null }))
    expect(event?.text).toBe('Registered on chain at block 1,602,689')
    expect(event?.at).toBeNull()
  })
})
