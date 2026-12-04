import { latestJoins } from './joins'
import type { AddressEarnings, StakerShare } from './staker'
import type { Consent, Duffs, Feedback, Funding, Join, Lock, Message, Pool, PoolMeta, Release, Vote } from './types'

/*
 * Who the stakers are, what they did and what they were paid.
 *
 * "Known stakers" are the identities holding a current share, across both contract generations. Their
 * activity is documents they published — pools, shares, locks, releases, signatures, metadata, votes
 * and reviews — plus chat messages, which the pool feed shows as its own kind of line.
 *
 * Everything here is a pure fold over documents, so the numbers can be recomputed from the same reads.
 * Earnings are separate: they need the chain (see stakerEarnings), and a failed read is unknown, never 0.
 */

export interface StakerDocuments {
  pools: Pool[]
  joins: Join[]
  locks: Lock[]
  releases: Release[]
  metas: PoolMeta[]
  votes: Vote[]
  reviews: Feedback[]
  messages: Message[]
  consents: Consent[]
  fundings: Funding[]
  feeFundings: Funding[]
}

export interface StakerActivity {
  identityId: string
  /** Distinct pools joined over the whole history — one current share per pool */
  pools: number
  votes: number
  reviews: number
  /** Documents published, excluding chat messages */
  actions: number
  /** Chat messages published, in pool channels and the community channel */
  messages: number
  /** actions + messages — what the rating ranks by */
  score: number
}

export interface StakerStats {
  /** Highest score first; ties broken by pools, then votes, then identity id */
  stakers: StakerActivity[]
  known: number
  /** Distinct (staker, pool) pairs over every join document */
  poolJoins: number
  /** Stakers with at least one vote document */
  votingStakers: number
  /** Vote documents published by known stakers */
  votes: number
  actions: number
  messages: number
}

/**
 * Fold the documents into one row per identity. An identity is a staker once it holds a current
 * share; a document published by anyone else is not counted, so a chat visitor cannot enter the rating.
 */
export function stakerStats (documents: StakerDocuments): StakerStats {
  const current = latestJoins(documents.joins)
  const rows = new Map<string, StakerActivity>()
  const row = (identityId: string): StakerActivity => {
    const existing = rows.get(identityId)
    if (existing != null) return existing
    const created: StakerActivity = { identityId, pools: 0, votes: 0, reviews: 0, actions: 0, messages: 0, score: 0 }
    rows.set(identityId, created)
    return created
  }

  // One current share per pool, so the current shares are the pools joined
  for (const join of current) row(join.ownerId).pools += 1

  // Every document below is one published act. Messages are counted apart so the rating can show the split.
  const count = (identityId: string): void => {
    const entry = rows.get(identityId)
    if (entry != null) entry.actions += 1
  }
  for (const pool of documents.pools) count(pool.ownerId)
  for (const join of documents.joins) count(join.ownerId)
  for (const lock of documents.locks) count(lock.ownerId)
  for (const release of documents.releases) count(release.ownerId)
  for (const meta of documents.metas) count(meta.ownerId)
  for (const consent of documents.consents) count(consent.ownerId)
  for (const funding of documents.fundings) count(funding.ownerId)
  for (const funding of documents.feeFundings) count(funding.ownerId)
  for (const vote of documents.votes) {
    const entry = rows.get(vote.ownerId)
    if (entry == null) continue
    entry.votes += 1
    entry.actions += 1
  }
  for (const review of documents.reviews) {
    const entry = rows.get(review.ownerId)
    if (entry == null) continue
    entry.reviews += 1
    entry.actions += 1
  }
  for (const message of documents.messages) {
    const entry = rows.get(message.ownerId)
    if (entry != null) entry.messages += 1
  }

  for (const entry of rows.values()) entry.score = entry.actions + entry.messages

  const stakers = [...rows.values()].sort((a, b) =>
    b.score - a.score || b.pools - a.pools || b.votes - a.votes || a.identityId.localeCompare(b.identityId))

  return {
    stakers,
    known: stakers.length,
    poolJoins: stakers.reduce((sum, entry) => sum + entry.pools, 0),
    votingStakers: stakers.filter(entry => entry.votes > 0).length,
    votes: stakers.reduce((sum, entry) => sum + entry.votes, 0),
    actions: stakers.reduce((sum, entry) => sum + entry.actions, 0),
    messages: stakers.reduce((sum, entry) => sum + entry.messages, 0)
  }
}

export interface StakerEarned {
  earned: Duffs
  /** More than one share pays this address, so the total belongs to all of them together */
  shared: boolean
}

export interface StakerEarnings {
  /** Every payout measured, counted once per address even when several shares pay it */
  total: Duffs
  byOwner: Map<string, StakerEarned>
  /** Distinct payout addresses that were measured */
  addresses: number
}

/**
 * Attribute measured address earnings to the identity that owns the share. A payout address shared
 * by two shares cannot be split, so it is marked shared and the whole total is shown to both owners —
 * it is counted once in the page total, never summed per owner.
 */
export function stakerEarnings (shares: StakerShare[], earnings: AddressEarnings[]): StakerEarnings {
  const entryByAddress = new Map(earnings.map(entry => [entry.address, entry]))
  const payeesByOwner = new Map<string, Set<string>>()
  for (const share of shares) {
    if (share.registeredHeight == null) continue
    const payees = payeesByOwner.get(share.join.ownerId) ?? new Set<string>()
    payees.add(share.payee)
    payeesByOwner.set(share.join.ownerId, payees)
  }

  const byOwner = new Map<string, StakerEarned>()
  const used = new Set<string>()
  for (const [identityId, payees] of payeesByOwner) {
    let earned = 0
    let shared = false
    for (const payee of payees) {
      const entry = entryByAddress.get(payee)
      if (entry == null) continue
      used.add(payee)
      earned += entry.rewards
      shared ||= entry.shared
    }
    byOwner.set(identityId, { earned, shared })
  }

  return {
    total: [...used].reduce((sum, address) => sum + (entryByAddress.get(address)?.rewards ?? 0), 0),
    byOwner,
    addresses: used.size
  }
}