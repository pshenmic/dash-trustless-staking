import { COLLATERAL, MIN_SHARES } from '../lib/consensus'
import { joinProblems, onchainOwnerProblems, poolTermProblems, selectionProblems, spentProblems } from '../lib/rules'
import { finalTxProblems } from '../lib/preflight'
import { clearDissolution, pendingDissolution } from '../lib/pendingDissolution'
import {
  derivePoolStatus, findPoolLock, listStatus, lockMembers, memberDocument, poolLocks, releasedLockFor, signingStage, type SigningStage
} from '../lib/status'
import type {
  ChainTx, Consent, Duffs, Feedback, Funding, Join, Lock, MasternodeEntry, Network, Outpoint, Pool, PoolListStatus, PoolStatus, Prevout, Release, Vote, VoteOutcome
} from '../lib/types'
import { latestJoins } from '../lib/joins'
import { entriesProblems } from '../lib/lockEntries'
import { homeStats, type HomeStats } from '../lib/homeStats'
import { withDisplayMeta, type DisplayPool } from '../lib/poolName'
import { groupVotesByPool, latestVotesPerProposal, poolVoteSummary } from '../lib/voting'
import {
  aggregateProposal, governanceOverview, poolLeaderboard, proposalParticipation, voteTrend,
  type GovernanceStats, type ProposalStats
} from '../lib/governanceStats'
import { HOSTING_VOTING_ADDRESS } from '../hosting'
import { dashscanHost, fetchAddressTransactions, fetchMasternodeOwnerRows } from './dashscan'
import { network as buildNetwork } from '../config'
import { scriptHexToAddress } from '../lib/address'
import { findSpends, type Spend } from '../lib/spent'
import { earningsByAddress, type AddressEarnings } from '../lib/staker'
import { GENERATIONS } from '../contracts'
import { backend, platformFor } from './index'
import { outpointKey, type PlatformSource, type RegistrationTx } from './types'

const { chain, tx: txBuilder } = backend

/**
 * A join is only counted when it can become a share. The refund and reward script rules need real
 * addresses, so they are applied to live data only — the mock backend seeds placeholders like `yRefund1`.
 */
function joinIsValid (join: Join, pool: Pool): boolean {
  return joinProblems(join, pool, backend.mode === 'live' ? buildNetwork : undefined).length === 0
}

export interface PoolSummary {
  pool: DisplayPool
  lock: Lock | null
  listStatus: PoolListStatus
  joinCount: number
  joinedTotal: Duffs
  /** Owner addresses the pool collects shares with — what its ProRegTx will name as share owners */
  ownerAddresses: string[]
  /** The newest document this pool owns: its creation, a share, a lock, a release or a metadata edit */
  updatedAt: number
  /** Its registration is a live masternode in the chainlocked list — the grid says "Running", not "Locked" */
  running: boolean
}

/**
 * Adds the creator's re-locks to a set of first locks.
 *
 * `lock_v2`'s index is (poolId, $ownerId, $createdAt) with `range_countable: false`, so the poolId
 * range `listLocks` uses is refused — each pool is asked with both keys instead. Only a pool that
 * already has a first lock can have a re-lock, which bounds this to the pools that are locked.
 */
async function withRelocks (platform: PlatformSource, pools: Pool[], locks: Lock[]): Promise<Lock[]> {
  if (platform.listPoolRelocks == null || locks.length === 0) return locks
  const owners = new Map(pools.map(p => [p.id, p.ownerId]))
  const relocks: Lock[] = []
  for (const poolId of new Set(locks.map(l => l.poolId))) {
    const ownerId = owners.get(poolId)
    if (ownerId != null) relocks.push(...await platform.listPoolRelocks(poolId, ownerId))
  }
  return [...locks, ...relocks]
}

/** Everything the pools list needs, from Platform only */
export async function fetchPoolSummaries (platform: PlatformSource = backend.platform): Promise<PoolSummary[]> {
  const pools = await platform.listPools()
  const poolIds = pools.map(p => p.id)
  const [firstLocks, allJoins, metas, releases] = await Promise.all([
    platform.listLocks(poolIds),
    platform.listJoinsByPools(poolIds),
    platform.listPoolMetasByPools(poolIds),
    platform.listReleases != null ? platform.listReleases(poolIds) : Promise.resolve([])
  ])
  const locks = await withRelocks(platform, pools, firstLocks)
  const summaries = pools.map(document => {
    const pool = withDisplayMeta(document, metas.filter(m => m.poolId === document.id))
    const newestLock = findPoolLock(pool, locks)
    // A release by the pool owner withdraws that lock, so the pool reads as open again
    const lock = releasedLockFor(pool, newestLock, releases) == null ? newestLock : null
    // A top-up is a newer join by the same identity: count only the current document per member
    const poolJoins = allJoins
      .filter(j => j.poolId === pool.id)
      .filter(j => joinIsValid(j, pool))
    const joins = latestJoins(poolJoins)
    const counted = lock == null ? joins : joins.filter(j => lock.joinIds.includes(j.id))
    // "Updated" is the last act on the pool, including one that no longer counts: a replaced share, a
    // superseded lock or a withdrawn one all happened, and the reader can see each of them
    const updatedAt = Math.max(
      pool.createdAt,
      ...poolJoins.map(j => j.createdAt),
      ...locks.filter(l => l.poolId === pool.id).map(l => l.createdAt),
      ...releases.filter(r => r.poolId === pool.id && r.ownerId === pool.ownerId).map(r => r.createdAt),
      ...metas.filter(m => m.poolId === pool.id).map(m => m.createdAt)
    )
    return {
      pool,
      lock,
      listStatus: listStatus(lock),
      joinCount: counted.length,
      joinedTotal: counted.reduce((s, j) => s + j.amount, 0),
      ownerAddresses: [...new Set(counted.map(j => j.ownerAddress))],
      updatedAt,
      running: false
    }
  })
  return withRunning(summaries)
}

/** A node's owner set is exactly its shares' owner keys, so a registered pool can be matched without a tx rebuild */
function ownerSignature (addresses: string[]): string {
  return [...addresses].map(address => address.toLowerCase()).sort().join(',')
}

/** A registration height never changes, so one confirmed read is kept for the session */
const registrationHeights = new Map<string, number>()
/** Pools whose node the index listed. Kept through a list reset so the badge does not blink. */
const seenRunning = new Set<string>()

/**
 * Mark pools whose registration is live. One Dashscan list plus lookups the app already holds — no
 * per-pool chain scan — and the index is allowed to speak first: its row means the registration is
 * mined, while our own chainlocked list lags a diff behind it.
 *
 * A pool is Running when its share owner set matches an indexed node that the chainlocked list calls
 * valid. Before that list has caught up (`listHeight` null, or below the registration block) the index
 * alone answers Running, so a mined pool does not flash Locked first. Once the list is at or past the
 * registration block and the node is absent or invalid, the badge goes back to Locked — that is a
 * dissolved or banned node, and the index keeps rows for those.
 */
async function withRunning (summaries: PoolSummary[]): Promise<PoolSummary[]> {
  const locked = summaries.filter(summary => summary.lock != null)
  if (locked.length === 0 || backend.mode !== 'live') return summaries

  const rows = await fetchMasternodeOwnerRows(dashscanHost(buildNetwork))
  if (rows == null) {
    // The index failed. Keep what was already established instead of calling the node gone.
    return summaries.map(summary =>
      summary.lock != null && seenRunning.has(summary.pool.id) ? { ...summary, running: true } : summary)
  }

  const byOwners = new Map(rows.map(row => [ownerSignature(row.owners), row.proTxHash]))
  const listHeight = await chain.getMasternodeListHeight()

  return await Promise.all(summaries.map(async summary => {
    if (summary.lock == null) return summary
    const proTxHash = byOwners.get(ownerSignature(summary.ownerAddresses))
    if (proTxHash == null) {
      seenRunning.delete(summary.pool.id)
      return summary
    }

    const entry = await chain.getMasternode(proTxHash)
    if (entry?.isValid === true) {
      seenRunning.add(summary.pool.id)
      return { ...summary, running: true }
    }

    let registered = registrationHeights.get(proTxHash)
    if (registered == null) {
      const height = await chain.getRegisteredHeight(proTxHash)
      if (height != null) {
        registered = height
        registrationHeights.set(proTxHash, height)
      }
    }

    // Our list cannot hold this registration yet, so the index is the better answer
    if (listHeight == null || registered == null || registered > listHeight) {
      seenRunning.add(summary.pool.id)
      return { ...summary, running: true }
    }

    // The list is at or past its registration block and has no valid node — dissolved or banned
    seenRunning.delete(summary.pool.id)
    return summary
  }))
}

/**
 * Landing-page totals. Three document queries (pools, locks, joins) — the same inputs the pools grid
 * needs anyway — folded by the pure `homeStats`. Shares are counted as stored: the contract already
 * bounds amount and inputs, so a current document is a real commitment.
 */
export async function fetchHomeStats (platform: PlatformSource = backend.platform): Promise<HomeStats> {
  const pools = await platform.listPools()
  const poolIds = pools.map(p => p.id)
  const [locks, joins] = await Promise.all([
    platform.listLocks(poolIds),
    platform.listJoinsByPools(poolIds)
  ])
  return homeStats(pools, await withRelocks(platform, pools, locks), joins)
}

export interface StatsSource {
  pools: Pool[]
  locks: Lock[]
  joins: Join[]
}

/** The stats page's raw documents: the same three queries the grid and the home page use */
export async function fetchStatsSource (platform: PlatformSource = backend.platform): Promise<StatsSource> {
  const pools = await platform.listPools()
  const poolIds = pools.map(p => p.id)
  const [locks, joins] = await Promise.all([
    platform.listLocks(poolIds),
    platform.listJoinsByPools(poolIds)
  ])
  return { pools, locks: await withRelocks(platform, pools, locks), joins }
}

export interface PoolSentiment {
  pool: DisplayPool
  choices: Vote[]
  tally: VoteOutcome | null
  votedStake: number
  totalStake: number
}

export interface ProposalSentiment {
  proposalHash: string
  pools: PoolSentiment[]
  /** How many pools lean each way (null tallies excluded) */
  overall: { yes: number, no: number, abstain: number }
  /** Hosted pools that hold a lock — the only ones that can cast a vote on this proposal */
  totalPools: number
  /** Hosted, locked pools with no member choice yet — a "no choice", which is not an abstention */
  undecided: number
}

/**
 * Cross-pool sentiment on a proposal, from Platform documents only (lock + joins + votes, no chain).
 *
 * The denominator is every hosted pool that holds a lock, not only the pools that already voted, so a
 * proposal that opened this cycle reads "0 of 6 decided" instead of an empty panel.
 */
export async function fetchProposalSentiment (proposalHash: string, platform: PlatformSource = backend.platform): Promise<ProposalSentiment> {
  const [votes, allPools] = await Promise.all([
    platform.listVotesByProposal(proposalHash),
    platform.listPools()
  ])
  const byPool = groupVotesByPool(votes)
  const hosted = allPools.filter(pool => pool.votingAddress === HOSTING_VOTING_ADDRESS)
  if (hosted.length === 0) {
    return { proposalHash, pools: [], overall: { yes: 0, no: 0, abstain: 0 }, totalPools: 0, undecided: 0 }
  }

  const firstLocks = await platform.listLocks(hosted.map(pool => pool.id))
  const locks = await withRelocks(platform, hosted, firstLocks)
  // A hosted pool without a lock has no member set to weigh, so it can never vote
  const votable = hosted.filter(pool => findPoolLock(pool, locks) != null)
  if (votable.length === 0) {
    return { proposalHash, pools: [], overall: { yes: 0, no: 0, abstain: 0 }, totalPools: 0, undecided: 0 }
  }

  const [allJoins, metas] = await Promise.all([
    platform.listJoinsByPools(votable.map(pool => pool.id)),
    platform.listPoolMetasByPools(votable.map(pool => pool.id))
  ])
  const poolMap = new Map(votable.map(pool => [pool.id, withDisplayMeta(pool, metas.filter(m => m.poolId === pool.id))]))

  const sentiments: PoolSentiment[] = []
  let undecided = 0
  for (const pool of votable) {
    const lock = findPoolLock(pool, locks)
    if (lock == null) continue
    const display = poolMap.get(pool.id)
    if (display == null) continue
    const joins = allJoins.filter(j => j.poolId === pool.id && joinIsValid(j, display))
    const members = lockMembers(lock, joins).filter((j): j is Join => j != null)
    const summary = poolVoteSummary(members, byPool.get(pool.id) ?? [])
    if (summary.choices.length === 0) {
      undecided += 1
      continue
    }
    sentiments.push({ pool: display, ...summary })
  }
  sentiments.sort((a, b) => b.totalStake - a.totalStake)
  const overall = { yes: 0, no: 0, abstain: 0 }
  for (const s of sentiments) {
    if (s.tally === 1) overall.yes++
    else if (s.tally === 2) overall.no++
    else if (s.tally === 3) overall.abstain++
  }
  return { proposalHash, pools: sentiments, overall, totalPools: votable.length, undecided }
}

export interface PoolSentiment {
  pool: DisplayPool
  choices: Vote[]
  tally: VoteOutcome | null
  votedStake: number
  totalStake: number
}

/** Network-wide governance dashboard stats over hosted pools that can actually vote (Platform-only, plus chain state) */
export async function fetchGovernanceStats (network: Network = buildNetwork, platform: PlatformSource = backend.platform): Promise<GovernanceStats> {
  const [votes, allPools, height] = await Promise.all([
    platform.listAllVotes(),
    platform.listPools(),
    chain.getBestBlockHeight()
  ])
  const hostedDocuments = allPools.filter(p => p.votingAddress === HOSTING_VOTING_ADDRESS)
  const hostedMetas = await platform.listPoolMetasByPools(hostedDocuments.map(p => p.id))
  const hosted = hostedDocuments.map(p => withDisplayMeta(p, hostedMetas.filter(m => m.poolId === p.id)))
  // A dissolved (or PoSe-banned) node can no longer produce a vote: `voteraw` refuses any outpoint
  // missing from the chain-tip list of valid masternodes, and Core gives a removed node's standing
  // votes no weight. The operator key identifies the entry without rebuilding each registration; the
  // chainlocked list can lag a fresh registration, but such a pool has no choices yet.
  const [votable, listHeight] = await Promise.all([
    Promise.all(hosted.map(async p => (await chain.getMasternodeByOperatorKey(p.operatorPubKey))?.isValid === true)),
    chain.getMasternodeListHeight()
  ])
  // An unsynced list makes every lookup miss: keep the pools instead of reporting an empty dashboard,
  // and let the next poll judge them
  const pools = listHeight == null ? hosted : hosted.filter((_, i) => votable[i])
  const poolIds = pools.map(p => p.id)
  const [firstLocks, allJoins] = await Promise.all([
    platform.listLocks(poolIds),
    platform.listJoinsByPools(poolIds)
  ])
  const locks = await withRelocks(platform, pools, firstLocks)
  const membersByPool = new Map<string, Join[]>()
  for (const pool of pools) {
    const lock = findPoolLock(pool, locks)
    if (lock == null) continue
    const joins = allJoins.filter(j => j.poolId === pool.id && joinIsValid(j, pool))
    membersByPool.set(pool.id, lockMembers(lock, joins).filter((j): j is Join => j != null))
  }
  const totalStake = pools.reduce((s, p) => s + (membersByPool.get(p.id) ?? []).reduce((a, j) => a + j.amount, 0), 0)
  const totalMembers = pools.reduce((s, p) => s + (membersByPool.get(p.id)?.length ?? 0), 0)

  const byProposal = new Map<string, Vote[]>()
  for (const v of votes) {
    const list = byProposal.get(v.proposalHash) ?? []
    list.push(v)
    byProposal.set(v.proposalHash, list)
  }
  const proposals: ProposalStats[] = []
  for (const [proposalHash, proposalVotes] of byProposal) {
    const byPool = groupVotesByPool(proposalVotes)
    const sentiments: PoolSentiment[] = []
    for (const pool of pools) {
      const members = membersByPool.get(pool.id)
      const poolVotes = byPool.get(pool.id)
      if (members == null || poolVotes == null) continue
      const summary = poolVoteSummary(members, poolVotes)
      if (summary.choices.length === 0) continue
      sentiments.push({ pool, ...summary })
    }
    if (sentiments.length === 0) continue // stranger-only proposal
    const { stake, count, margin, leading } = aggregateProposal(sentiments)
    proposals.push({
      proposalHash, pools: sentiments, stake, count, margin, leading,
      participation: proposalParticipation(sentiments, pools.length, totalStake, totalMembers),
      lastActivity: Math.max(...proposalVotes.map(v => v.createdAt))
    })
  }
  proposals.sort((a, b) => a.margin - b.margin)
  const memberVotes = votes.filter(v => (membersByPool.get(v.poolId) ?? []).some(m => m.ownerId === v.ownerId))
  return {
    overview: governanceOverview(pools, membersByPool, votes, height, network),
    proposals,
    leaderboard: poolLeaderboard(votes, pools, membersByPool),
    trend: voteTrend(memberVotes, 86_400_000, 30)
  }
}

export interface MemberState {
  join: Join
  shareIndex: number
  consent: Consent | null
  funding: Funding | null
}

export interface PoolState {
  pool: DisplayPool
  /** The current join per identity (newest), oldest first — what totals, roles and the lock use */
  joins: Join[]
  /** Every valid join document, oldest first. The activity feed reads this so a superseded join stays in the history */
  allJoins: Join[]
  lock: Lock | null
  /** Every lock the creator published, oldest first. More than one means the pool was re-locked */
  locks: Lock[]
  /** The lock the creator withdrew with a release, if one voids the newest lock */
  releasedLock: Lock | null
  /** Releases signed by the pool owner, oldest first — one per withdrawn lock, for the activity feed */
  releases: Release[]
  /** Lock members in share order (only when a lock exists) */
  members: MemberState[]
  /** The creator's fee signatures, when the creator pays the registration fee */
  feeFunding: Funding | null
  /** Why the lock can never form, if it can't */
  lockProblems: string[]
  registration: RegistrationTx | null
  /** Final signed tx, once every consent and funding is in */
  finalTx: { hex: string, txid: string } | null
  regTx: ChainTx | null
  masternode: MasternodeEntry | null
  registeredHeight: number | null
  /** Header time of the registration block in ms, so the activity line carries a real moment */
  registeredAt: number | null
  height: number
  status: PoolStatus
  /** The dissolution this browser broadcast, until the chainlocked list catches up */
  dissolutionTxid: string | null
  stage: SigningStage | null
  consentCount: number
  fundingCount: number
  /** Before registration: who else uses this pool's operator key */
  operatorKey: OperatorKeyUsage
  /** Prevout scripts and values of every member input, for checking and making funding signatures */
  prevouts: Map<string, Prevout | null>
  /** Committed outpoints the address index has seen spent, by `txid:vout` — a lock naming one can never register */
  spentInputs: Map<string, Spend>
  /** Blocks broadcasting: unsigned inputs, wrong collateral, uncovered outputs */
  broadcastProblems: string[]
  /** What this page wanted to read and could not, so its status may be incomplete */
  dataGaps: string[]
}

export interface OperatorKeyUsage {
  /** A masternode already holding the key: this pool's registration would be rejected */
  masternode: MasternodeEntry | null
  /** Other pools using the key; only one of them can ever register */
  otherPools: Pool[]
}

/** Where an operator key is already used, excluding one pool (and its own masternode) */
export async function fetchOperatorKeyUsage (operatorPubKey: string, excludePoolId?: string, ownProTxHash?: string, platform: PlatformSource = backend.platform): Promise<OperatorKeyUsage> {
  const [masternode, pools] = await Promise.all([
    chain.getMasternodeByOperatorKey(operatorPubKey),
    platform.listPoolsByOperatorKey(operatorPubKey)
  ])
  return {
    masternode: masternode != null && masternode.proTxHash !== ownProTxHash ? masternode : null,
    otherPools: pools.filter(p => p.id !== excludePoolId)
  }
}

/**
 * Usage for many keys at once, for a provider's whole server list. The hosting service no longer marks a
 * key reserved, so the app decides by reading the pools it already shows elsewhere: one read per
 * generation instead of one Platform query per key, plus a local masternode-list lookup per key.
 */
export async function fetchOperatorKeyUsages (operatorPubKeys: string[]): Promise<Map<string, OperatorKeyUsage>> {
  const wanted = new Set(operatorPubKeys.map(key => key.toLowerCase()))
  if (wanted.size === 0) return new Map()

  const pools = (await Promise.all(GENERATIONS.map(async generation => await platformFor(generation).listPools()))).flat()
  const named = new Map<string, Pool[]>()
  for (const pool of pools) {
    const key = pool.operatorPubKey.toLowerCase()
    if (!wanted.has(key)) continue
    named.set(key, [...(named.get(key) ?? []), pool])
  }

  const entries = await Promise.all([...wanted].map(async key => [
    key,
    { masternode: await chain.getMasternodeByOperatorKey(key), otherPools: named.get(key) ?? [] }
  ] as const))
  return new Map(entries)
}

const ONCHAIN_OWNERS_TTL_MS = 5 * 60_000
/** A failed probe is remembered briefly, so a pool page polling every few seconds does not hammer it */
const ONCHAIN_OWNERS_FAILURE_TTL_MS = 30_000

/**
 * `loading` means the chainlocked list is still arriving — normal for the first seconds of a session
 * and not a gap. `list` means it has been missing long enough to be a problem. `index` is the provider.
 */
export type OnchainOwnersResult =
  | { ok: true, owners: Map<string, string> }
  | { ok: false, reason: 'loading' | 'list' | 'index' }

let onchainOwners: { at: number, result: OnchainOwnersResult, ttl: number } | null = null
/** When the chainlocked list was first seen empty; the stream needs a few seconds for its full diff */
const LIST_GRACE_MS = 15_000
let listMissingSince: number | null = null

/**
 * Owner key → proTxHash for every masternode still in the chainlocked list: Dashscan's rows
 * intersected with the live `proTxHash` set, because the index also keeps deleted registrations.
 *
 * Optional by design. A caller must skip the check unless `ok`, and never read a failure as
 * "nothing is taken".
 */
export async function fetchOnchainShareOwners (): Promise<OnchainOwnersResult> {
  const now = Date.now()
  if (onchainOwners != null && now - onchainOwners.at < onchainOwners.ttl) return onchainOwners.result

  const remember = (result: OnchainOwnersResult, ttl: number): OnchainOwnersResult => {
    onchainOwners = { at: Date.now(), result, ttl }
    return result
  }

  if (backend.mode !== 'live') return { ok: false, reason: 'index' }
  // The list starts empty and lags the tip. This is local and cheap to re-read, so it is not cached:
  // the next poll resolves it as soon as the first full diff lands.
  if ((await chain.getMasternodeListHeight()) == null) {
    listMissingSince ??= Date.now()
    const missing = Date.now() - listMissingSince
    return { ok: false, reason: missing < LIST_GRACE_MS ? 'loading' : 'list' }
  }
  listMissingSince = null

  // Live reads the build's network, as the chain layer does
  const rows = await fetchMasternodeOwnerRows(dashscanHost(buildNetwork))
  if (rows == null) return remember({ ok: false, reason: 'index' }, ONCHAIN_OWNERS_FAILURE_TTL_MS)

  const resolved = await Promise.all(rows.map(async row => ({ row, masternode: await chain.getMasternode(row.proTxHash) })))
  const owners = new Map<string, string>()
  for (const { row, masternode } of resolved) {
    if (masternode == null) continue
    for (const address of row.owners) if (!owners.has(address)) owners.set(address, row.proTxHash)
  }
  return remember({ ok: true, owners }, ONCHAIN_OWNERS_TTL_MS)
}

export async function fetchPoolState (poolId: string, preloaded?: Pool | null, platform: PlatformSource = backend.platform): Promise<PoolState | null> {
  if (preloaded === null) return null
  // joins, locks and height are keyed by poolId, so they don't need to wait for the pool document
  const [document, allJoins, firstLocks, releases, height, metas] = await Promise.all([
    preloaded ?? platform.getPool(poolId),
    platform.listJoins(poolId),
    platform.listLocks([poolId]),
    platform.listReleases != null ? platform.listReleases([poolId]) : Promise.resolve([]),
    chain.getBestBlockHeight(),
    platform.listPoolMetas(poolId)
  ])
  if (document == null) return null
  const pool = withDisplayMeta(document, metas)
  // A re-lock is asked for by (poolId, $ownerId); the creator is only known from the document
  const locks = await withRelocks(platform, [pool], firstLocks)
  const validJoins = allJoins.filter(j => joinIsValid(j, pool))
  // The pool page, the member's own row and the vote weights all read the current join per identity.
  // Lock resolution below still uses `validJoins`: a lock names document ids, and it must resolve even
  // when the creator selected an older version of someone's join.
  const joins = latestJoins(validJoins)
  // The lock stays authoritative after a member replaces their share: the pinned ids are what will
  // register, and only a newer lock (lock_v2) changes the share table. A release by the pool owner is
  // the one thing that withdraws it — then the pool reads as forming again and members may replace shares.
  const newestLock = findPoolLock(pool, locks)
  // Only the owner's releases are the pool's actions; a stranger's may be published but counts for nothing
  const ownerReleases = releases.filter(r => r.poolId === pool.id && r.ownerId === pool.ownerId)
  const releasedLock = releasedLockFor(pool, newestLock, releases)
  const lock = releasedLock == null ? newestLock : null
  // The contract cannot bound these, so the terms are re-checked on every read — live only: a mock pool
  // is seeded by this app and carries placeholder keys, while these rules exist to distrust someone
  // else's document. Live reads the build's network.
  const termProblems = backend.mode === 'live' ? poolTermProblems(pool, buildNetwork) : []

  const base: PoolState = {
    pool, joins, allJoins: validJoins, lock, locks: poolLocks(pool, locks), releasedLock, releases: ownerReleases, members: [], feeFunding: null, lockProblems: termProblems, registration: null, finalTx: null,
    regTx: null, masternode: null, registeredHeight: null, registeredAt: null, height, status: 'NEW', dissolutionTxid: null, stage: null,
    consentCount: 0, fundingCount: 0, operatorKey: { masternode: null, otherPools: [] }, prevouts: new Map(), spentInputs: new Map(), broadcastProblems: [], dataGaps: []
  }
  if (lock == null) {
    // A released pool is back to taking shares, and the coins that just failed the round must stay
    // flagged — replacing them is the whole reason the lock was withdrawn. A pool that never locked
    // pays nothing for this: commitment only happens at a lock, and this costs a read per coin.
    const released = releasedLock != null
    const prevouts = released ? await fetchPrevouts(joins) : new Map<string, Prevout | null>()
    const spentInputs = released ? await spentFromPrevouts(prevouts) : new Map<string, Spend>()
    return {
      ...base,
      operatorKey: await fetchOperatorKeyUsage(pool.operatorPubKey, pool.id, undefined, platform),
      prevouts,
      spentInputs: spentInputs ?? new Map(),
      dataGaps: spentInputs == null ? ['Dashscan could not be read, so spent coins were not checked.'] : []
    }
  }

  const feeInputs = pool.feePayer === 'creator' ? lock.feeInputs ?? [] : []
  const resolved = lockMembers(lock, validJoins)
  const present = resolved.filter((j): j is Join => j != null)
  const lockProblems = [
    ...termProblems,
    ...(present.length < resolved.length ? ['A selected join is missing or invalid'] : []),
    ...selectionProblems(pool, present),
    ...entriesProblems(lock, validJoins)
  ]

  const [consents, fundings, feeFundings, inputValues, prevouts, onchain] = await Promise.all([
    platform.listConsents(lock.id),
    platform.listFundings(lock.id),
    platform.listFeeFundings(lock.id),
    fetchInputValues(present, feeInputs),
    fetchPrevouts(present, feeInputs),
    // Optional: a failed read skips the check and only marks the page as incomplete
    present.length > 0 ? fetchOnchainShareOwners() : Promise.resolve(null)
  ])
  // The owner-key check has to wait for `finalTx`: a pool that already registered owns its own
  // shares' keys in the masternode list, and only its registration txid tells that apart from a
  // genuine conflict with someone else's node.
  const dataGaps = backend.mode === 'live' && onchain != null && !onchain.ok && onchain.reason !== 'loading'
    ? [onchain.reason === 'list'
        ? 'The masternode list never finished syncing, so share owner keys were not checked.'
        : 'Dashscan could not be read, so share owner keys were not checked.']
    : []

  // A spent committed coin is invisible to DAPI, so the address index is the only early warning.
  // A failed read is a gap, never a clean bill of health.
  const spentInputs = await spentFromPrevouts(prevouts)
  if (spentInputs == null) dataGaps.push('Dashscan could not be read, so spent coins were not checked.')

  // A lock that selected no valid join has no shared ProRegTx to build; consentHash() is only defined
  // for one, so leave the registration absent and let lockProblems explain the state.
  const registration = present.length === 0
    ? null
    : txBuilder.buildRegistration(pool, present, inputValues, feeInputs, lock.feeChangeAddress)
  if (registration != null) lockProblems.push(...registration.problems)

  // Anyone can publish a document naming this lockId, so a signature only counts when its owner is a
  // member of the lock (and the fee one only from the pool owner). Everything else is ignored.
  const memberIds = new Set(present.map(join => join.ownerId))
  const memberConsents = consents.filter(c => memberIds.has(c.ownerId))
  const memberFundings = fundings.filter(f => memberIds.has(f.ownerId))
  const ownerFeeFundings = feeFundings.filter(f => f.ownerId === pool.ownerId)

  const members: MemberState[] = present.map((join, shareIndex) => ({
    join,
    shareIndex,
    consent: registration == null
      ? null
      : memberDocument(memberConsents, lock.id, join.ownerId, c => txBuilder.verifyConsent(registration, shareIndex, c.signature)),
    funding: null
  }))
  // A lock with no usable members has nothing to sign: "every member" must not hold vacuously
  const allConsented = members.length > 0 && members.every(m => m.consent != null)
  // Funding signatures cover the join signatures too, so they are checked against the join-signed tx
  const joinedHex = allConsented && registration != null
    ? txBuilder.withJoinSignatures(registration, members.map(m => m.consent?.signature ?? ''))
    : ''
  // Funding signatures only mean something once every consent is in
  if (allConsented && registration != null) {
    for (const m of members) {
      m.funding = memberDocument(memberFundings, lock.id, m.join.ownerId, f => txBuilder.verifyScriptSigs(registration, m.shareIndex, f.scriptSigs, prevouts, joinedHex))
    }
  }
  const feeFunding = registration != null && pool.feePayer === 'creator' && allConsented
    ? memberDocument(ownerFeeFundings, lock.id, pool.ownerId, f => txBuilder.verifyFeeScriptSigs(registration, f.scriptSigs, prevouts, joinedHex))
    : null
  const allFunded = allConsented && members.every(m => m.funding != null) && (pool.feePayer !== 'creator' || feeFunding != null)

  let finalTx: PoolState['finalTx'] = null
  let regTx: ChainTx | null = null
  let masternode: MasternodeEntry | null = null
  let registeredHeight: number | null = null
  let registeredAt: number | null = null
  let masternodeListHeight: number | null = null
  let broadcastProblems: string[] = []
  if (allFunded && registration != null) {
    finalTx = txBuilder.combine(
      registration,
      members.map(m => m.consent?.signature ?? ''),
      members.map(m => m.funding?.scriptSigs ?? []),
      feeFunding?.scriptSigs ?? []
    )
    // Its own registration is not a conflict: skip this pool's keys in the masternode list
    if (onchain?.ok === true) lockProblems.push(...onchainOwnerProblems(present, onchain.owners, finalTx.txid))
    // Nothing is broadcast that has not been re-checked against the final bytes, and a pool that
    // already carries a lock problem is not offered a broadcast verdict it cannot act on
    broadcastProblems = lockProblems.length === 0
      ? finalTxProblems(
        { hex: finalTx.hex, collateralIndex: registration.collateralIndex },
        present,
        inputValues,
        feeInputs,
        pool.fee
      )
      : []
    regTx = await chain.getTransaction(finalTx.txid)
    if (regTx?.height != null) {
      ;[masternode, registeredHeight, masternodeListHeight, registeredAt] = await Promise.all([
        chain.getMasternode(finalTx.txid),
        chain.getRegisteredHeight(finalTx.txid),
        chain.getMasternodeListHeight(),
        chain.getBlockTime(regTx.height)
      ])
    }
  } else if (onchain?.ok === true) {
    // No final transaction yet, so there is no own registration to exclude
    lockProblems.push(...onchainOwnerProblems(present, onchain.owners))
  }

  // Judged after `finalTx`: a registered pool's own transaction is what spent the committed coins, and
  // that spend is the registration working, not a member moving a coin
  if (spentInputs != null) lockProblems.push(...spentProblems(present, spentInputs, finalTx?.txid))

  const dissolutionTxid = pendingDissolution(pool.id)
  const blocked = lockProblems.length > 0 || broadcastProblems.length > 0
  const statusInput = { lock, allConsented, allFunded, regTx, masternode, masternodeListHeight, height, dissolutionTxid, blocked }
  const status = derivePoolStatus(statusInput)
  // The list has dropped the entry: the chain itself now says dissolved, so the local note is done
  if (status === 'DISSOLVED') clearDissolution(pool.id)
  // A key outlives the pool's own registration: a newer pool naming the same key is a real conflict, and
  // its page is not the only place that has to say so. The pool's own node is excluded by its proTxHash.
  const ownProTxHash = finalTx?.txid ?? regTx?.txid ?? masternode?.proTxHash
  const operatorKey = await fetchOperatorKeyUsage(pool.operatorPubKey, pool.id, ownProTxHash, platform)
  return {
    ...base,
    members,
    feeFunding,
    lockProblems: [...new Set(lockProblems)],
    registration,
    finalTx,
    regTx,
    masternode,
    registeredHeight,
    registeredAt,
    status,
    dissolutionTxid,
    // Kept for ERROR as well: the action panel explains a blocked registration at the broadcast stage,
    // and a null stage would hide that explanation behind the error badge
    stage: lock == null ? null : signingStage(statusInput),
    consentCount: members.filter(m => m.consent != null).length,
    fundingCount: members.filter(m => m.funding != null).length,
    operatorKey,
    prevouts,
    spentInputs: spentInputs ?? new Map(),
    broadcastProblems,
    dataGaps
  }
}

export async function fetchInputValues (joins: Join[], extra: Outpoint[] = []): Promise<Map<string, Duffs | null>> {
  const outpoints = [...joins.flatMap(j => j.inputs), ...extra]
  const values = await Promise.all(outpoints.map(async o => await chain.getOutputValue(o)))
  return new Map(outpoints.map((o, i) => [outpointKey(o), values[i]]))
}

/** Scripts and values of the joins' funding outputs, for checking P2PKH funding signatures */
export async function fetchPrevouts (joins: Join[], extra: Outpoint[] = []): Promise<Map<string, Prevout | null>> {
  const outpoints = [...joins.flatMap(j => j.inputs), ...extra]
  const prevouts = await Promise.all(outpoints.map(async o => await chain.getPrevout(o)))
  return new Map(outpoints.map((o, i) => [outpointKey(o), prevouts[i]]))
}

/**
 * Which committed outpoints the address index has seen spent. Null when the index could not be read —
 * the caller must say so instead of leaving the coins looking fine.
 *
 * One read per distinct funding address, newest 400 transactions each; a spend older than that on a
 * very busy address is missed, which is why the answer is only ever used to *report* a spend.
 */
async function spentFromPrevouts (prevouts: Map<string, Prevout | null>): Promise<Map<string, Spend> | null> {
  if (backend.mode !== 'live' || prevouts.size === 0) return new Map()

  const byAddress = new Map<string, Outpoint[]>()
  for (const [key, prevout] of prevouts) {
    if (prevout == null) continue
    const address = scriptHexToAddress(prevout.script, buildNetwork)
    if (address == null) continue
    const [txid, vout] = key.split(':')
    byAddress.set(address, [...(byAddress.get(address) ?? []), { txid, vout: Number(vout) }])
  }
  if (byAddress.size === 0) return new Map()

  const host = dashscanHost(buildNetwork)
  try {
    const results = await Promise.all([...byAddress].map(async ([address, outpoints]) =>
      findSpends(await fetchAddressTransactions(host, address, 0, 4), outpoints)))
    const spent = new Map<string, Spend>()
    for (const result of results) for (const [key, spend] of result) spent.set(key, spend)
    return spent
  } catch {
    return null
  }
}

/**
 * The same answer for coins that are not committed yet — a share being taken or replaced. The join
 * dialog asks before publishing, so a spent coin never becomes a share.
 */
/**
 * What a registered pool has paid out: the coinbase outputs to each share's payout address from the
 * registration block on. Null when the address index could not be read, so a caller never reads a
 * failure as "earned nothing".
 *
 * Five address reads for a full pool, all in parallel, and only asked for by the pool page.
 */
export async function fetchPoolEarnings (
  pool: DisplayPool,
  joins: Join[],
  registeredHeight: number
): Promise<AddressEarnings[] | null> {
  if (backend.mode !== 'live' || joins.length === 0) return null

  const payees = new Map<string, number>()
  for (const join of joins) {
    const payee = join.rewardAddress ?? join.refundAddress
    payees.set(payee, Math.min(payees.get(payee) ?? Infinity, registeredHeight))
  }

  try {
    const host = dashscanHost(buildNetwork)
    const entries = await Promise.all([...payees].map(async ([address, sinceHeight]) =>
      [address, await fetchAddressTransactions(host, address, sinceHeight)] as const))
    const shares = joins.map(join => ({
      generation: '',
      pool,
      join,
      status: 'FORMED' as const,
      selected: true,
      registeredHeight,
      payee: join.rewardAddress ?? join.refundAddress
    }))
    return earningsByAddress(shares, new Map(entries))
  } catch {
    return null
  }
}

export async function fetchSpentOutpoints (outpoints: Outpoint[]): Promise<Map<string, Spend> | null> {
  if (backend.mode !== 'live' || outpoints.length === 0) return new Map()
  const prevouts = new Map(await Promise.all(outpoints.map(async outpoint =>
    [outpointKey(outpoint), await chain.getPrevout(outpoint)] as const)))
  return await spentFromPrevouts(prevouts)
}

export interface CreatorProfile {
  ownerId: string
  pools: PoolState[]
  stats: {
    created: number
    formed: number
    active: number
    error: number
    dissolved: number
    signing: number
    open: number
    /** Average hours from the pool first having enough joins to its lock */
    avgLockHours: number | null
    rating: number | null
    ratingCount: number
  }
  feedback: Array<Feedback & { poolName: string }>
}

export async function fetchCreatorProfile (ownerId: string, platform: PlatformSource = backend.platform): Promise<CreatorProfile> {
  const pools = await platform.listPoolsByOwner(ownerId)
  const states = (await Promise.all(pools.map(async p => await fetchPoolState(p.id, undefined, platform)))).filter((s): s is PoolState => s != null)
  const feedbackLists = await Promise.all(states.map(async s => await platform.listFeedback(s.pool.id)))
  const feedback = states.flatMap((s, i) => eligibleFeedback(s, feedbackLists[i]).map(f => ({ ...f, poolName: s.pool.name })))

  const lockHours = states.flatMap(s => {
    if (s.lock == null) return []
    const ready = readySince(s.joins)
    return ready == null || ready > s.lock.createdAt ? [] : [(s.lock.createdAt - ready) / 3_600_000]
  })
  const count = (...statuses: PoolStatus[]): number => states.filter(s => statuses.includes(s.status)).length
  return {
    ownerId,
    pools: states,
    stats: {
      created: states.length,
      formed: count('FORMED', 'ERROR', 'DISSOLVED'),
      active: count('FORMED'),
      error: count('ERROR'),
      dissolved: count('DISSOLVED'),
      signing: count('SIGNING'),
      open: count('NEW'),
      avgLockHours: lockHours.length > 0 ? lockHours.reduce((a, b) => a + b, 0) / lockHours.length : null,
      rating: feedback.length > 0 ? feedback.reduce((s, f) => s + f.rating, 0) / feedback.length : null,
      ratingCount: feedback.length
    },
    feedback
  }
}

/** When the pool's joins first added up to the collateral (the lock could have happened from then on) */
function readySince (joins: Join[]): number | null {
  let total = 0
  for (const join of [...joins].sort((a, b) => a.createdAt - b.createdAt)) {
    total += join.amount
    if (total >= COLLATERAL) return join.createdAt
  }
  return null
}

/** Feedback counts only from members of the lock of a pool that reached FORMED (DESIGN.md §11) */
export function eligibleFeedback (state: PoolState, feedback: Feedback[]): Feedback[] {
  if (!['FORMED', 'ERROR', 'DISSOLVED'].includes(state.status)) return []
  const members = new Set(state.members.map(m => m.join.ownerId))
  const seen = new Set<string>()
  return feedback.filter(f => {
    if (!members.has(f.ownerId) || seen.has(f.ownerId) || f.rating < 1 || f.rating > 5) return false
    seen.add(f.ownerId)
    return true
  })
}

export type ActionKind = 'consent' | 'funding' | 'lock' | 'broadcast'

export interface ActionItem {
  kind: ActionKind
  pool: Pool
}

export interface MyActivity {
  created: PoolState[]
  joined: Array<{ state: PoolState, join: Join, selected: boolean }>
  actions: ActionItem[]
  /** Current choice per proposal this identity voted on (index vote.$ownerId) */
  votes: Array<{ vote: Vote, pool: Pool | null }>
  /** Reviews this identity wrote (index feedback.$ownerId) */
  reviews: Array<{ feedback: Feedback, pool: Pool | null }>
}

export async function fetchMyActivity (identity: string, platform: PlatformSource = backend.platform): Promise<MyActivity> {
  const [ownPools, myJoins, myVotes, myFeedback] = await Promise.all([
    platform.listPoolsByOwner(identity),
    platform.listJoinsByOwner(identity),
    platform.listVotesByOwner(identity),
    platform.listFeedbackByOwner(identity)
  ])
  const poolIds = [...new Set([...ownPools.map(p => p.id), ...myJoins.map(j => j.poolId)])]
  const states = new Map(
    (await Promise.all(poolIds.map(async id => await fetchPoolState(id, undefined, platform))))
      .filter((s): s is PoolState => s != null)
      .map(s => [s.pool.id, s])
  )

  const created = ownPools.map(p => states.get(p.id)).filter((s): s is PoolState => s != null)
  const joined = myJoins.flatMap(join => {
    const state = states.get(join.poolId)
    if (state == null) return []
    return [{ state, join, selected: state.members.some(m => m.join.id === join.id) }]
  })

  const actions: ActionItem[] = []
  for (const { state } of joined) {
    const me = state.members.find(m => m.join.ownerId === identity)
    if (me == null || state.status !== 'SIGNING') continue
    if (state.stage === 'consent' && me.consent == null) actions.push({ kind: 'consent', pool: state.pool })
    if (state.stage === 'funding' && me.funding == null) actions.push({ kind: 'funding', pool: state.pool })
  }
  for (const state of created) {
    const total = state.joins.reduce((s, j) => s + j.amount, 0)
    if (state.status === 'NEW' && state.joins.length >= MIN_SHARES && total >= COLLATERAL) actions.push({ kind: 'lock', pool: state.pool })
    if (state.stage === 'broadcast' && state.lockProblems.length === 0) actions.push({ kind: 'broadcast', pool: state.pool })
  }
  return {
    created,
    joined,
    actions,
    // One row per proposal, newest choice wins: a changed vote must not show twice
    votes: latestVotesPerProposal(myVotes).map(vote => ({ vote, pool: states.get(vote.poolId)?.pool ?? null })),
    reviews: myFeedback.map(feedback => ({ feedback, pool: states.get(feedback.poolId)?.pool ?? null }))
  }
}
