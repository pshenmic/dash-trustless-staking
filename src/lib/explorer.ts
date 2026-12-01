import type { Network } from './types'

/**
 * The explorer page for a transaction. `/<network>/transactions/<txid>` — a Dashscan UI route, not the
 * JSON API the app reads, so it is the one place a full clickable hash may point.
 */
export function explorerTransactionUrl (txid: string, network: Network): string {
  const host = network === 'mainnet' ? 'https://dashscan.io' : 'https://testnet.dashscan.io'
  return `${host}/transactions/${txid}`
}
/**
 * The explorer page for an address. Dashscan answers `/address/<addr>` with a redirect to its paged view,
 * which is the canonical route — `/addresses/` is a 404.
 */
export function explorerAddressUrl (address: string, network: Network): string {
  const host = network === 'mainnet' ? 'https://dashscan.io' : 'https://testnet.dashscan.io'
  return `${host}/address/${address}`
}
