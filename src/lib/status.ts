import { REGISTRATION_GRACE_BLOCKS } from './consensus'
import { compareDocumentIds } from './documentId'
import type { ChainTx, Consent, Funding, Join, Lock, MasternodeEntry, Pool, PoolListStatus, PoolStatus, Release } from './types'

/*
 * Pool status is never stored; every client derives it (DESIGN.md §9).
 *   NEW         no lock by the pool owner
 *   SIGNING     locked, but not every consent/funding is in, or the tx is not in a block yet
 *   REGISTERED  mined and in the list, inactive because no service address is set yet, still inside
 *               the grace period after registration
 *   FORMED      the proTxHash is in the masternode list with isValid = true
 *   ERROR       in the list with isValid = false (PoSe-banned or revoked)
 *   DISSOLVING  a ProDisTx was broadcast from this browser and the chainlocked list has not
 *               dropped the entry yet
 *   DISSOLVED   the registration was mined but the masternode is gone from the list
 */

/**
 * Every lock the pool owner published for this pool, oldest first.
 *
 * `lock` is unique per (poolId, $ownerId), so there is at most one on a contract with that index;
 * `lock_v2` has no such index and a re-lock supersedes the earlier round.
 */
export function poolLocks (pool: Pool, locks: Lock[]): Lock[] {
  return locks
    .filter(l => l.poolId === pool.id && l.ownerId === pool.ownerId)
    .sort((a, b) => a.createdAt - b.createdAt || compareDocumentIds(a.id, b.id))
}

/** The active lock: the newest one, ties by document id, so two honest readers never disagree. */
export function findPoolLock (pool: Pool, locks: Lock[]): Lock | null {
  return poolLocks(pool, locks).at(-1) ?? null
}

/**
 * A lock's share ids with each one swapped for that member's newest join, in the same share order.
 *
 * A lock pins document ids, so a member who replaced their share — fresh UTXOs because the committed ones
 * moved, a fixed refund address — would otherwise stay pinned to the document the roster no longer shows.
 * A re-lock takes the shares as they are now; the current lock itself is untouched until it is superseded.
 */
export function sharesForRelock (lock: Lock, joins: Join[], allJoins: Join[]): string[] {
  return lock.joinIds.map(id => {
    const pinned = allJoins.find(j => j.id === id)
    if (pinned == null) return id
    return joins.find(j => j.ownerId === pinned.ownerId)?.id ?? id
  })
}

/**
 * The lock a pool owner has withdrawn, or null when it still counts.
 *
 * A release only counts when it names this pool and this lock **and was signed by the pool's own owner** —
 * the contract cannot express "only the creator", so anyone may publish a `release` document, and a
 * stranger's must never unlock someone else's pool.
 */
export function releasedLockFor (pool: Pool, lock: Lock | null, releases: Release[]): Lock | null {
  if (lock == null) return null
  const released = releases.some(r => r.poolId === pool.id && r.ownerId === pool.ownerId && r.lockId === lock.id)
  return released ? lock : null
}

export function listStatus (lock: Lock | null): PoolListStatus {
  return lock == null ? 'NEW' : 'LOCKED'
}

/** Joins of the lock in share order. Missing joins are returned as null. */
export function lockMembers (lock: Lock, joins: Join[]): Array<Join | null> {
  const byId = new Map(joins.map(j => [j.id, j]))
  return lock.joinIds.map(id => {
    const join = byId.get(id)
    return join != null && join.poolId === lock.poolId ? join : null
  })
}

/**
 * The document a member published for a lock, if any passes `isValid`. A member may publish
 * several (documents are immutable, so a wrong one can't be fixed); any valid one counts.
 */
export function memberDocument<T extends Consent | Funding> (
  docs: T[], lockId: string, memberId: string, isValid: (doc: T) => boolean
): T | null {
  return docs
    .filter(d => d.lockId === lockId && d.ownerId === memberId)
    .sort((a, b) => a.createdAt - b.createdAt)
    .find(isValid) ?? null
}

export type SigningStage = 'consent' | 'funding' | 'broadcast' | 'confirming'

export interface StatusInput {
  lock: Lock | null
  allConsented: boolean
  allFunded: boolean
  regTx: ChainTx | null
  masternode: MasternodeEntry | null
  masternodeListHeight: number | null
  /** Current chain height, for the post-registration grace period */
  height: number
  /** ProDisTx this browser broadcast for the pool; see pendingDissolution.ts */
  dissolutionTxid: string | null
  /**
   * The pool can never complete: a selected join is missing or invalid, or the assembled registration
   * fails its preflight. Without this the pool reads "Signing" forever while the page says it is dead.
   */
  blocked?: boolean
}

/** A masternode registered without an address reports `[::]:0` */
export function masternodeHasNoService (service: string): boolean {
  return service === '' || service === '[::]:0' || service === '0.0.0.0:0'
}

/**
 * Why a pool reads ERROR. Three causes are distinguishable from what the app holds, and they are not
 * interchangeable in copy: our own documents cannot build the registration, the node was registered
 * without a service address and the grace window closed, or the network marked an addressed node
 * invalid (PoSe). Core exposes no ban reason over DAPI, so this naming is the specific ceiling.
 */
export type PoolErrorCause =
  | { kind: 'blocked', problems: string[] }
  | { kind: 'no-service' }
  | { kind: 'invalid', service: string }

export interface ErrorCauseInput {
  status: PoolStatus
  masternode: MasternodeEntry | null
  lockProblems?: string[]
  broadcastProblems?: string[]
}

export function poolErrorCause ({ status, masternode, lockProblems = [], broadcastProblems = [] }: ErrorCauseInput): PoolErrorCause | null {
  if (status !== 'ERROR') return null
  // No entry and an error status means nothing was ever registered: the documents are the cause
  if (masternode == null) return { kind: 'blocked', problems: [...new Set([...lockProblems, ...broadcastProblems])] }
  if (masternode.isValid) return null
  if (masternodeHasNoService(masternode.service)) return { kind: 'no-service' }
  return { kind: 'invalid', service: masternode.service }
}

export function derivePoolStatus ({ lock, allConsented, allFunded, regTx, masternode, masternodeListHeight, height, dissolutionTxid, blocked = false }: StatusInput): PoolStatus {
  if (lock == null) return 'NEW'
  // A broken lock or a registration that cannot be broadcast never resolves: reporting Signing would
  // promise progress that cannot happen. Chain truth still wins — a mined registration means the
  // preflight complaints were wrong or already resolved.
  if (!allConsented || !allFunded) return blocked ? 'ERROR' : 'SIGNING'
  if (regTx == null || regTx.height == null) return blocked ? 'ERROR' : 'SIGNING'

  // A dissolution we broadcast outranks the list's pre-dissolution view of the masternode: the
  // chainlocked list trails the tip, so without this a dissolved pool reads as ERROR for a few
  // minutes and invites a second dissolve.
  if (dissolutionTxid != null) {
    const listCaughtUp = masternodeListHeight != null && masternodeListHeight >= regTx.height

    return masternode == null && listCaughtUp ? 'DISSOLVED' : 'DISSOLVING'
  }

  // An entry for this proTxHash proves the list already covers the registration, whatever its
  // reported height — the height comes from the diff's cbTx and can be missing on a live stream.
  if (masternode != null) {
    if (masternode.isValid) return 'FORMED'
    // An inactive node that never had an address is not broken yet: the operator has an hour to set
    // it with a ProUpServTx before PoSe treats it as a failure. Reporting ERROR during that window
    // reads as a failed registration to everyone who just paid into the pool.
    if (masternodeHasNoService(masternode.service) && height - regTx.height < REGISTRATION_GRACE_BLOCKS) return 'REGISTERED'
    return 'ERROR'
  }

  // The masternode list is a chainlocked snapshot that can lag the tip. Until it
  // catches up to the registration height, the absence of the entry does not mean
  // the pool was dissolved — it may just not have arrived yet.
  if (masternodeListHeight == null || masternodeListHeight < regTx.height) return 'SIGNING'

  return 'DISSOLVED'
}

export function signingStage ({ allConsented, allFunded, regTx }: StatusInput): SigningStage {
  if (!allConsented) return 'consent'
  if (!allFunded) return 'funding'
  if (regTx == null) return 'broadcast'
  return 'confirming'
}
