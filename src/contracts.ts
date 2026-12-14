import generationOne from './data/generations/generation-1.json'
import { contractId, network } from './config'
import type { ContractSource } from './data/types'

/*
 * A "generation" is one deployed contract plus the app rules that read it. Pools live in exactly one
 * generation forever and document ids are globally unique, so routes and local bookkeeping can address
 * them without ambiguity. Declared here — not in generations.tsx — so the data layer can read the list
 * without importing React pages.
 *
 * Generations are per network: each network numbers its own contracts from 1, so a slug means nothing
 * across networks — testnet's `v1` and mainnet's `v1` are different contracts, and only the build's
 * VITE_NETWORK decides which list the app reads. Testnet is redeployed whenever a feature needs a new
 * contract; mainnet only when a new contract ships, and its generation list starts again at 1 with a
 * fresh schema version. The list, the routing, the per-generation platform sources and the capability
 * flags all stay as they are — this reset only emptied the lists down to one entry each.
 */
export interface ContractRef extends ContractSource {
  label: string
  /** Whether this generation accepts new pools and new joins */
  canWrite: boolean
  /**
   * Whether the deployed contract already has `poolMeta.archived`. The property is in the schema, but a
   * write against a contract without it fails validation, so the control stays hidden until a deploy.
   */
  archivedPool: boolean
  /**
   * Whether the deployed contract carries `pool.entryFee` / `pool.entryFeeAddress`. Both are in the schema,
   * but a write against a contract without them fails validation, so the create form stays hidden until
   * the deploy lands — flip this together with `deployedVersion` when it does.
   */
  entryFee: boolean
  /**
   * Whether the deployed contract carries the `lock_v2` type — a second lock, so a pool whose share
   * table can no longer register (a moved UTXO) can be re-locked instead of abandoned. The type is in
   * the schema now, but querying a type the contract does not have fails the whole query set, so this
   * stays false until version 3 is broadcast — flip it together with `deployedVersion`.
   */
  relock: boolean
  /** Whether the deployed contract has the `release` type — the flag mirrors `relock` */
  release: boolean
}

/**
 * The schema the current generation of each network is deployed with. Schemas live with their generation
 * under src/data/generations/, so a later generation adds `generation-2.json` and points its `schema` at
 * it; the read-side machinery (`schemaHasDocument`, `poolSupports`, `lockSupportsEntries`) already works
 * per generation.
 */
const currentSchema = generationOne as Record<string, unknown>

/**
 * Testnet: one generation, redeployed for each new feature, so its first entry takes new pools and
 * joins like any latest generation.
 */
const TESTNET_GENERATIONS: ContractRef[] = [
  {
    slug: 'v1',
    label: 'Version 1',
    contractId,
    schema: currentSchema,
    // The testnet contract carries the release type, added 2026-12-01
    deployedVersion: 4,
    canWrite: true,
    archivedPool: true,
    entryFee: true,
    relock: true,
    release: true
  }
]

/** Mainnet: one generation, its first contract, deployed with the same schema as testnet's current one */
const MAINNET_GENERATIONS: ContractRef[] = [
  {
    slug: 'v1',
    label: 'Version 1',
    contractId,
    schema: currentSchema,
    // A fresh mainnet contract starts at version 1
    deployedVersion: 1,
    canWrite: true,
    archivedPool: true,
    entryFee: true,
    relock: true,
    release: true
  }
]

/** Oldest first. The default generation is the last entry that accepts writes. */
export const GENERATIONS: ContractRef[] = network === 'mainnet' ? MAINNET_GENERATIONS : TESTNET_GENERATIONS

/** True when a generation's schema declares the document type — Drive rejects the query otherwise */
export function schemaHasDocument (schema: Record<string, unknown>, type: string): boolean {
  return schema[type] != null
}

/** True when this generation's pool document has the field (its schema decides, not the UI) */
export function poolSupports (ref: ContractRef, field: 'service'): boolean {
  const properties = (ref.schema.pool as { properties?: Record<string, unknown> } | undefined)?.properties
  return properties != null && field in properties
}

/**
 * True when this generation's lock stores the packed shares. Generation 1's lock has no `entries`, so
 * sending the property there fails validation — the shared lock UI has to ask the schema.
 */
export function lockSupportsEntries (ref: ContractRef): boolean {
  const properties = (ref.schema.lock as { properties?: Record<string, unknown> } | undefined)?.properties
  return properties != null && 'entries' in properties
}


export const defaultGeneration = [...GENERATIONS].reverse().find(g => g.canWrite) ?? GENERATIONS[0]

export function generationBySlug (slug: string | undefined): ContractRef | null {
  if (slug == null) return defaultGeneration
  return GENERATIONS.find(g => g.slug === slug) ?? null
}
