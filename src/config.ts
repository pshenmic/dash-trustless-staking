import { parseDash } from './lib/format'
import type { Duffs, Network } from './lib/types'

const DEFAULT_REGISTRATION_FEE: Duffs = 20_000 // 0.0002 DASH

/**
 * The network this build talks to. One build per network: the deployed app sets VITE_NETWORK=mainnet,
 * and every SDK instance, address helper and explorer link follows this value. There is no runtime
 * switch — Settings' network chip only moves the mock backend.
 */
export const network: Network = import.meta.env?.VITE_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'

/**
 * Browser settings are stored per network. A DAPI list saved while the app was on the other network must
 * never drive this build: the SDK would read that network's proofs and then ask this one's explorer and
 * quorum service for a quorum it has never heard of.
 */
export const settingsStorageKey = `dts:settings:${network}`

/**
 * The current generation's contract on this network. Each network numbers its own generations from 1, so
 * this is one variable with one meaning on both: testnet's deployed contract, or mainnet's once it exists.
 */
export const contractId = import.meta.env?.VITE_CONTRACT_ID ?? ''

/**
 * Owner identity and creation nonce of the current pool contract, per network. A contract id is derived from
 * owner + nonce + schema, so with these three the client rebuilds the contract locally and `documents.query`
 * never has to fetch it from DAPI — that fetch is proof-verified and costs seconds on mainnet. A later
 * redeploy at another nonce fails the id comparison and is fetched once, so a stale pair here degrades to
 * the old behaviour rather than reading the wrong contract.
 */
export const contractDeploy: { owner: string, nonce: bigint } =
  network === 'mainnet'
    // Mainnet's v1, created 2026-12-14 at identity nonce 4
    ? { owner: 'BjixEUbqeUZK7BRdqtLgjzwFBovx4BRwS2iwhMriiYqp', nonce: 4n }
    : { owner: '9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj', nonce: 9n }

/** Custom DAPI addresses from Settings, with a scheme added; empty means the SDK's default seeds */
export function dapiEndpoints (): string[] {
  try {
    const raw = localStorage.getItem(settingsStorageKey)
    const endpoints = (JSON.parse(raw ?? '{}') as { dapiEndpoints?: string[] }).dapiEndpoints ?? []
    return endpoints.map(url => url.startsWith('http') ? url : `https://${url}`)
  } catch {
    return []
  }
}

function registrationFee (): Duffs {
  const raw = import.meta.env?.VITE_REGISTRATION_FEE
  if (raw == null || raw.trim() === '') return DEFAULT_REGISTRATION_FEE
  const fee = parseDash(raw)
  if (fee == null || fee <= 0) {
    console.warn(`Invalid VITE_REGISTRATION_FEE "${raw}", using ${DEFAULT_REGISTRATION_FEE} duffs`)
    return DEFAULT_REGISTRATION_FEE
  }
  return fee
}

export const config = {
  /**
   * Fee for the shared registration transaction, written into each new pool document. Pools keep their
   * own value, so every client builds the same transaction whatever its configuration.
   */
  registrationFee: registrationFee()
}
