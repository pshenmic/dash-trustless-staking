import { GENERATIONS } from '../contracts'
import { COLLATERAL } from '../lib/consensus'
import { networkBenchmark, type Benchmark } from '../lib/economics'
import { latestJoins } from '../lib/joins'
import { withDisplayMeta, type DisplayPool } from '../lib/poolName'
import {
  earningsByAddress, payoutFeed, sharePayouts, stakerTotals,
  type AddressEarnings, type FeedPayout, type StakerShare, type StakerTotals
} from '../lib/staker'
import type { Duffs, Feedback, Join, Vote } from '../lib/types'
import { backend, platformFor } from '.'
import { dashscanHost, fetchAddressTransactions, fetchMasternodePayeeRows } from './dashscan'
import { fetchPoolState } from './queries'
import type { PlatformSource } from './types'

/*
 * A staker's page, read across both generations: a share lives in exactly one contract, and an
 * identity may hold shares in either. The documents half is Platform; the money half is Dashscan,
 * which is optional — a failed read answers "unknown", never zero.
 */

export interface StakerVote {
  vote: Vote
  poolId: string
  poolName: string
  generation: string
}

export interface StakerReview {
  feedback: Feedback
  poolName: string
  generation: string
}

export interface StakerEarningsView {
  total: Duffs
  apy: number | null
  days: number | null
  addresses: AddressEarnings[]
  feed: FeedPayout[]
}

export interface StakerProfile {
  identityId: string
  shares: StakerShare[]
  totals: StakerTotals
  /** null when the index could not be read — the page must say "unknown", not 0 */
  earnings: StakerEarningsView | null
  earningsUnavailable: boolean
  votes: StakerVote[]
  reviews: StakerReview[]
}

const BENCHMARK_SAMPLE = 8
/** 30 days at 2.5-minute blocks — the window the sampled payees are measured over */
const BENCHMARK_WINDOW_BLOCKS = Math.round((30 * 24 * 60) / 2.5)
const BENCHMARK_TTL_MS = 10 * 60_000

let benchmarkCache: { at: number, key: number, value: Benchmark | null } | null = null

/**
 * The network's per-node earning, sampled from payees that serve exactly one *enabled* node. A shared
 * payee collects several nodes' rewards and cannot be read as one node's income, and a banned node is
 * not paid at all — including either would drag the median toward zero.
 */
async function networkBenchmarkFor (host: string, bestHeight: number): Promise<Benchmark | null> {
  const sinceHeight = Math.max(0, bestHeight - BENCHMARK_WINDOW_BLOCKS)
  if (benchmarkCache != null && benchmarkCache.key === sinceHeight && Date.now() - benchmarkCache.at < BENCHMARK_TTL_MS) {
    return benchmarkCache.value
  }

  const rows = await fetchMasternodePayeeRows(host)
  if (rows == null) {
    benchmarkCache = { at: Date.now(), key: sinceHeight, value: null }
    return null
  }

  const uses = new Map<string, number>()
  for (const row of rows) {
    for (const address of row.payee.split(',').map(value => value.trim()).filter(Boolean)) {
      uses.set(address, (uses.get(address) ?? 0) + 1)
    }
  }
  const enabled = rows
    .filter(row => row.status === 'ENABLED')
    .map(row => row.payee.trim())
    .filter(address => address !== '' && uses.get(address) === 1)
  const unique = [...new Set(enabled)]
  if (unique.length === 0) {
    benchmarkCache = { at: Date.now(), key: sinceHeight, value: null }
    return null
  }
  // Evenly spread through the list, so the sample is not the first eight rows in whatever order Dashscan stores them
  const step = Math.max(1, Math.floor(unique.length / BENCHMARK_SAMPLE))
  const sample = unique.filter((_, index) => index % step === 0).slice(0, BENCHMARK_SAMPLE)

  const perNode: Array<{ rewards: Duffs, days: number }> = []
  try {
    for (const address of sample) {
      const transactions = await fetchAddressTransactions(host, address, sinceHeight, 3)
      const rewards = sharePayouts(transactions, address, sinceHeight).reduce((sum, payout) => sum + payout.amount, 0)
      perNode.push({ rewards, days: 30 })
    }
  } catch {
    benchmarkCache = { at: Date.now(), key: sinceHeight, value: null }
    return null
  }

  const value = networkBenchmark(perNode, COLLATERAL)
  benchmarkCache = { at: Date.now(), key: sinceHeight, value }
  return value
}

/**
 * The network yardstick on its own, so a staker page renders its shares and earnings before the
 * sample of other nodes has answered. Null when the index is unreachable.
 */
export async function fetchStakerBenchmark (): Promise<Benchmark | null> {
  if (backend.mode !== 'live') return null
  try {
    const height = await backend.chain.getBestBlockHeight()
    return await networkBenchmarkFor(dashscanHost('testnet'), height)
  } catch {
    return null
  }
}

export async function fetchStakerProfile (identityId: string): Promise<StakerProfile> {
  const sources: Array<{ slug: string, platform: PlatformSource }> = GENERATIONS
    .map(ref => ({ slug: ref.slug, platform: platformFor(ref) }))

  const [poolsPerGeneration, joinsPerGeneration, votesPerGeneration, reviewsPerGeneration] = await Promise.all([
    Promise.all(sources.map(async source => await source.platform.listPools())),
    Promise.all(sources.map(async source => await source.platform.listJoinsByOwner(identityId))),
    Promise.all(sources.map(async source => await source.platform.listVotesByOwner(identityId))),
    Promise.all(sources.map(async source => await source.platform.listFeedbackByOwner(identityId)))
  ])
  // Display names come from the creator's poolMeta, so they are read once per generation for every pool
  const metasPerGeneration = await Promise.all(sources.map(async (source, index) =>
    await source.platform.listPoolMetasByPools(poolsPerGeneration[index].map(pool => pool.id))))

  const pools = new Map<string, { pool: DisplayPool, generation: string, platform: PlatformSource }>()
  poolsPerGeneration.forEach((documents, index) => {
    const generation = sources[index].slug
    const metas = metasPerGeneration[index]
    for (const document of documents) {
      pools.set(document.id, {
        pool: withDisplayMeta(document, metas.filter(meta => meta.poolId === document.id)),
        generation,
        platform: sources[index].platform
      })
    }
  })

  // One share per pool: a top-up replaces the earlier document, exactly as the grid reads it
  const myJoins: Array<{ generation: string, join: Join, platform: PlatformSource }> = joinsPerGeneration.flatMap((joins, index) =>
    latestJoins(joins).map(join => ({ generation: sources[index].slug, join, platform: sources[index].platform }))
  )

  const states = await Promise.all(myJoins.map(async entry => {
    try {
      return await fetchPoolState(entry.join.poolId, pools.get(entry.join.poolId)?.pool ?? undefined, entry.platform)
    } catch {
      return null
    }
  }))

  const shares: StakerShare[] = []
  myJoins.forEach((entry, index) => {
    const state = states[index]
    if (state == null) return
    const join = state.joins.find(candidate => candidate.id === entry.join.id) ?? entry.join
    shares.push({
      generation: entry.generation,
      pool: state.pool,
      join,
      status: state.status,
      selected: state.lock?.joinIds.includes(join.id) === true,
      registeredHeight: state.regTx?.height ?? null,
      payee: join.rewardAddress ?? join.refundAddress
    })
  })
  shares.sort((a, b) => b.join.amount - a.join.amount)

  // One address read per distinct payee, opened at the earliest registration that pays it
  const payees = new Map<string, number>()
  for (const share of shares) {
    if (share.registeredHeight == null) continue
    payees.set(share.payee, Math.min(payees.get(share.payee) ?? Infinity, share.registeredHeight))
  }

  let earnings: StakerEarningsView | null = null
  let earningsUnavailable = false
  if (payees.size > 0 && backend.mode === 'live') {
    const host = dashscanHost('testnet')
    try {
      const entries = await Promise.all([...payees].map(async ([address, height]) =>
        [address, await fetchAddressTransactions(host, address, height)] as const))
      const addresses = earningsByAddress(shares, new Map(entries))
      const earned = stakerTotals(shares, addresses)
      earnings = { total: earned.earned, apy: earned.apy, days: earned.days, addresses, feed: payoutFeed(addresses) }
    } catch {
      earningsUnavailable = true
    }
  }

  const totals = stakerTotals(shares, earnings?.addresses ?? [])

  const votes: StakerVote[] = votesPerGeneration.flatMap((documents, index) =>
    documents.map(vote => {
      const pool = pools.get(vote.poolId)
      return {
        vote,
        poolId: vote.poolId,
        poolName: pool?.pool.name ?? '',
        generation: sources[index].slug
      }
    })
  )

  const reviews: StakerReview[] = reviewsPerGeneration.flatMap((documents, index) =>
    documents.map(feedback => ({
      feedback,
      poolName: pools.get(feedback.poolId)?.pool.name ?? '',
      generation: sources[index].slug
    }))
  )

  return { identityId, shares, totals, earnings, earningsUnavailable, votes, reviews }
}