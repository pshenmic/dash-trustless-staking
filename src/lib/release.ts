/**
 * Whether the creator may withdraw this pool's lock.
 *
 * A release only makes sense while the lock is still the pool's fate: the contract has the `release`
 * type, the caller is the owner, a lock is live — and the registration has **not** been broadcast.
 * Once the ProRegTx is out, releasing would flip the page to "open" while a transaction naming those
 * shares is already in the mempool or in a block, so the control is withdrawn instead.
 */
export interface ReleaseInput {
  supported: boolean
  isCreator: boolean
  hasLock: boolean
  /** The registration transaction was seen on chain: in the mempool or mined */
  broadcast: boolean
}

export function canReleaseLock ({ supported, isCreator, hasLock, broadcast }: ReleaseInput): boolean {
  return supported && isCreator && hasLock && !broadcast
}