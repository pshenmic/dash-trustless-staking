import type { DashscanAddressTx } from './economics'
import type { Outpoint } from './types'

/*
 * A committed coin that was spent is the one thing no document can reveal: `getPrevout` reads the
 * funding transaction, so the spend is invisible to DAPI. An address index does answer it — its
 * transactions name the outpoint each input consumes — and that is what this reads.
 *
 * Only "spent" is a finding. An outpoint older than the pages that were read proves nothing, so the
 * caller must never treat an empty answer as confirmation that the coins are still there.
 */

export interface Spend {
  /** The transaction that consumed the outpoint */
  txid: string
  height: number
  at: number
}

export function findSpends (transactions: DashscanAddressTx[], outpoints: Outpoint[]): Map<string, Spend> {
  const wanted = new Set(outpoints.map(outpoint => `${outpoint.txid}:${outpoint.vout}`))
  const spends = new Map<string, Spend>()
  for (const tx of transactions) {
    for (const input of tx.vIn ?? []) {
      if (input.prevTxHash == null || input.vOutIndex == null) continue
      const key = `${input.prevTxHash}:${input.vOutIndex}`
      if (!wanted.has(key)) continue
      const at = Date.parse(tx.timestamp)
      const spend: Spend = {
        txid: tx.hash ?? '',
        height: tx.blockHeight ?? 0,
        at: Number.isNaN(at) ? 0 : at
      }
      const known = spends.get(key)
      // The earliest spend is the one that took the coin; a later row would be a reorg artefact
      if (known == null || spend.height < known.height) spends.set(key, spend)
    }
  }
  return spends
}