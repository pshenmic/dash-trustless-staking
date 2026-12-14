import type { DashscanAddressTx } from './economics'

/** One coin a wallet can spend: the outpoint, and what it holds */
export interface AddressUtxo {
  txid: string
  vout: number
  value: number
}

/**
 * The unspent outputs paying `address`, out of that address's own transaction list.
 *
 * No `gettxout` exists on DAPI, so the only reading that answers "is it spent" is an address index. The
 * index marks a consumed output with `spentTxId`; when it does not carry that field, a later row's input
 * naming the outpoint is the fallback. The answer is a hint, not a proof: a page that was never read
 * proves nothing, so the join dialog still checks each coin before publishing.
 */
export function unspentOutputs (transactions: DashscanAddressTx[], address: string): AddressUtxo[] {
  const spent = new Set<string>()
  for (const tx of transactions) {
    for (const input of tx.vIn ?? []) {
      if (input.prevTxHash == null || input.vOutIndex == null) continue
      spent.add(`${input.prevTxHash}:${input.vOutIndex}`)
    }
  }

  const found = new Map<string, AddressUtxo>()
  for (const tx of transactions) {
    // A reorg or an overlapping page can repeat a transaction; the outpoint is the same coin
    if (tx.hash == null) continue
    for (const [vout, output] of (tx.vOut ?? []).entries()) {
      if (output.address !== address) continue
      if (output.spentTxId != null) continue
      const value = Number(output.value ?? 0)
      if (!Number.isFinite(value) || value <= 0) continue
      const key = `${tx.hash}:${vout}`
      if (spent.has(key) || found.has(key)) continue
      found.set(key, { txid: tx.hash, vout, value })
    }
  }

  // Largest first: a member funding a share reaches for the biggest coins
  return [...found.values()].sort((a, b) => b.value - a.value)
}
