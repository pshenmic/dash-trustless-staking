/** How an operator key reads for a pool that has not locked yet */
export type OperatorKeyStatus = 'available' | 'reserved' | 'in-use'

/** The two facts the app can know about a key: a masternode holds it, and other pools name it */
export interface OperatorKeyUsageLike {
  masternode: unknown | null
  otherPools: readonly unknown[]
}

/** null when the key's usage is not known yet, so a caller renders neither a free key nor a taken one */
export function operatorKeyStatus (usage: OperatorKeyUsageLike | null | undefined): OperatorKeyStatus | null {
  if (usage == null) return null
  if (usage.masternode != null) return 'in-use'
  if (usage.otherPools.length > 0) return 'reserved'
  return 'available'
}

/**
 * The keys a hosted operator can still offer. The hosting service no longer marks a key reserved, so a
 * key any pool already named is dropped here instead of being offered and failing at broadcast.
 */
export function availableOperatorKeys<T extends { pubKey: string }> (
  keys: readonly T[], usages: Map<string, OperatorKeyUsageLike> | undefined
): T[] {
  return keys.filter(key => operatorKeyStatus(usages?.get(key.pubKey.toLowerCase())) === 'available')
}
