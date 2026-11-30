import type { PoolStatus } from './types'

/**
 * Whether this pool can publish a second lock.
 *
 * Four things have to hold at once: the deployed contract has the `lock_v2` type (`supported`), the
 * caller is the creator — the only identity the lock index names — a lock already exists (otherwise
 * this is an ordinary lock), and the registration is not mined. Once a ProRegTx is in a block, a new
 * share table changes nothing: the transaction is fixed and the pool's fate is on chain.
 */
export interface RelockInput {
  supported: boolean
  isCreator: boolean
  hasLock: boolean
  /** Height of the mined registration, null while it is not in a block */
  registeredHeight: number | null
  status: PoolStatus
}

export function canRelock ({ supported, isCreator, hasLock, registeredHeight, status }: RelockInput): boolean {
  if (!supported || !isCreator || !hasLock) return false
  if (registeredHeight != null) return false
  return status !== 'DISSOLVING' && status !== 'DISSOLVED'
}