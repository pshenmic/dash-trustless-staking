import { annualisedApy } from './economics'
import type { DashscanAddressTx } from './economics'
import type { DisplayPool } from './poolName'
import type { Duffs, Join, PoolStatus } from './types'

/*
 * What a staker holds and what it has paid them. The money half is measured, never modelled: a share
 * earns the coinbase outputs paid to the script Core pays it, from the block its pool registered at.
 *
 * Attribution is by payout address, because that is the only handle the chain gives: a share's reward
 * script (or its refund script when it names no reward). Two shares paying one address cannot be told
 * apart, so that address is marked `shared` and no single pool claims the total.
 */

export interface StakerShare {
  generation: string
  pool: DisplayPool
  join: Join
  status: PoolStatus
  /** named by the pool's active lock */
  selected: boolean
  /** the block the pool registered at, null while it has not registered */
  registeredHeight: number | null
  /** where Core pays this share: its reward script, or its refund script when it names none */
  payee: string
}

export interface Payout {
  /** Milliseconds since the epoch, from the coinbase timestamp */
  at: number
  height: number
  amount: Duffs
}

/** A pool that is actually serving — what earns, and what the realised rate is measured against */
export function isRunning (share: StakerShare): boolean {
  return share.status === 'FORMED' || share.status === 'DISSOLVING'
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Coinbase outputs paid to `address` at or after `sinceHeight`.
 *
 * A height, not a timestamp: an address reused across pools, or used for anything else before the
 * pool existed, must not have that history counted as this share's earnings.
 */
export function sharePayouts (transactions: DashscanAddressTx[], address: string, sinceHeight: number): Payout[] {
  const payouts: Payout[] = []
  for (const tx of transactions) {
    if (tx.type !== 'COINBASE' || tx.vOut == null) continue
    if (tx.blockHeight == null || tx.blockHeight < sinceHeight) continue
    const at = Date.parse(tx.timestamp)
    if (Number.isNaN(at)) continue
    let amount = 0
    for (const output of tx.vOut) {
      if (output.address === address) amount += Number(output.value ?? 0)
    }
    if (amount > 0) payouts.push({ at, height: tx.blockHeight, amount })
  }
  return payouts.sort((a, b) => a.at - b.at || a.height - b.height)
}

export interface AddressEarnings {
  address: string
  payouts: Payout[]
  rewards: Duffs
  firstAt: number | null
  lastAt: number | null
  /** pools whose shares this address pays */
  poolIds: string[]
  /** more than one registered share pays here, so the total belongs to all of them together */
  shared: boolean
}

/**
 * Per-address earnings for the shares that registered. The window opens at the earliest registration
 * that pays this address, so no share loses its first payout to a later neighbour.
 */
export function earningsByAddress (
  shares: StakerShare[],
  transactions: ReadonlyMap<string, DashscanAddressTx[]>
): AddressEarnings[] {
  const groups = new Map<string, StakerShare[]>()
  for (const share of shares) {
    if (share.registeredHeight == null) continue
    groups.set(share.payee, [...(groups.get(share.payee) ?? []), share])
  }

  return [...groups].map(([address, group]) => {
    const sinceHeight = Math.min(...group.map(share => share.registeredHeight ?? 0))
    const payouts = sharePayouts(transactions.get(address) ?? [], address, sinceHeight)
    return {
      address,
      payouts,
      rewards: payouts.reduce((sum, payout) => sum + payout.amount, 0),
      firstAt: payouts[0]?.at ?? null,
      lastAt: payouts.at(-1)?.at ?? null,
      poolIds: [...new Set(group.map(share => share.pool.id))],
      shared: group.length > 1
    }
  })
}

/** What one payout address has earned, or null when nothing was paid through it */
export function earnedForPayee (payee: string, earnings: AddressEarnings[]): { rewards: Duffs, shared: boolean } | null {
  const entry = earnings.find(item => item.address === payee)
  if (entry == null) return null
  return { rewards: entry.rewards, shared: entry.shared }
}

/** One share's earnings, or null when nothing has been paid (or the pool never registered) */
export function shareEarned (share: StakerShare, earnings: AddressEarnings[]): { rewards: Duffs, shared: boolean } | null {
  return earnedForPayee(share.payee, earnings)
}

export interface StakerCounts {
  open: number
  signing: number
  formed: number
  error: number
  dissolved: number
}

export interface StakerTotals {
  /** Every current share that was not refunded */
  committed: Duffs
  /** The shares sitting in a masternode that is serving */
  running: Duffs
  counts: StakerCounts
  earned: Duffs
  /** Realised over the window the payouts actually cover — never projected forward */
  apy: number | null
  days: number | null
}

export function stakerTotals (shares: StakerShare[], earnings: AddressEarnings[]): StakerTotals {
  const committed = shares
    .filter(share => share.status !== 'DISSOLVED')
    .reduce((sum, share) => sum + share.join.amount, 0)
  const running = shares
    .filter(isRunning)
    .reduce((sum, share) => sum + share.join.amount, 0)

  const counts: StakerCounts = { open: 0, signing: 0, formed: 0, error: 0, dissolved: 0 }
  for (const share of shares) {
    if (share.status === 'NEW') counts.open += 1
    else if (share.status === 'SIGNING') counts.signing += 1
    else if (share.status === 'ERROR') counts.error += 1
    else if (share.status === 'DISSOLVED') counts.dissolved += 1
    else counts.formed += 1
  }

  const earned = earnings.reduce((sum, entry) => sum + entry.rewards, 0)
  const first = earnings.map(entry => entry.firstAt).filter((at): at is number => at != null)
  const last = earnings.map(entry => entry.lastAt).filter((at): at is number => at != null)
  const days = first.length > 0 && last.length > 0
    ? Math.max(0, (Math.max(...last) - Math.min(...first)) / DAY_MS)
    : null
  return {
    committed,
    running,
    counts,
    earned,
    apy: days == null ? null : annualisedApy(earned, running, days),
    days
  }
}

export interface FeedPayout extends Payout {
  address: string
  /** the only pool that pays here, or null when several do */
  poolId: string | null
}

/** Every payout, newest first, with the pool it can be credited to when the address is not shared */
export function payoutFeed (earnings: AddressEarnings[]): FeedPayout[] {
  return earnings
    .flatMap(entry => entry.payouts.map(payout => ({
      ...payout,
      address: entry.address,
      poolId: entry.shared ? null : entry.poolIds[0] ?? null
    })))
    .sort((a, b) => b.at - a.at || b.height - a.height)
}