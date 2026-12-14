import type {
  ChainTx, Consent, Duffs, Feedback, Funding, Join, Lock, MasternodeEntry, Message, Outpoint,
  Pool, PoolMeta, Prevout, Release, Vote
} from '../lib/types'
import type { DissolutionContext, DissolutionExpectation, DissolutionVerdict } from '../lib/dissolution'

/*
 * The UI talks to three sources. Today they are mocked (src/data/mock); the live versions are:
 *   PlatformSource  dash-platform-sdk document queries + dash-platform-extension signAndBroadcast
 *   ChainSource     DAPI Core gRPC (getTransaction, broadcastTransaction, subscribeToMasternodeList, ...)
 *   TxBuilder       dash-core-sdk (shared ProRegTx v3 payload, consent hash, signature checks)
 */

export type NewDocument<T> = Omit<T, 'id' | 'ownerId' | 'createdAt'>

export interface PlatformSource {
  listPools: () => Promise<Pool[]>
  getPool: (id: string) => Promise<Pool | null>
  listPoolsByOwner: (ownerId: string) => Promise<Pool[]>
  /** Pools using an operator BLS key (index operatorPubKey + $createdAt), oldest first */
  listPoolsByOperatorKey: (operatorPubKey: string) => Promise<Pool[]>
  listJoins: (poolId: string) => Promise<Join[]>
  listJoinsByOwner: (ownerId: string) => Promise<Join[]>
  /** Joins of several pools in one query (index poolId + $createdAt), oldest first */
  listJoinsByPools: (poolIds: string[]) => Promise<Join[]>
  /** Locks for the given pools (index poolId + $ownerId) */
  listLocks: (poolIds: string[]) => Promise<Lock[]>
  /**
   * Re-locks of one pool by its creator (`lock_v2`). Present only on a generation whose contract has
   * the type; the index needs both keys, so this cannot be batched like `listLocks`.
   */
  listPoolRelocks?: (poolId: string, ownerId: string) => Promise<Lock[]>
  /** The creator's releases for the given pools (index poolId + $createdAt) */
  listReleases?: (poolIds: string[]) => Promise<Release[]>
  listConsents: (lockId: string) => Promise<Consent[]>
  /** Consents for several locks in one query (index lockId + $ownerId) */
  listConsentsByLocks?: (lockIds: string[]) => Promise<Consent[]>
  listFundings: (lockId: string) => Promise<Funding[]>
  /** Fundings for several locks in one query (index lockId + $ownerId) */
  listFundingsByLocks?: (lockIds: string[]) => Promise<Funding[]>
  /** The creator's fee signatures for a lock, when the creator pays the registration fee */
  listFeeFundings: (lockId: string) => Promise<Funding[]>
  /** Fee fundings for several locks in one query (index lockId + $ownerId) */
  listFeeFundingsByLocks?: (lockIds: string[]) => Promise<Funding[]>
  listMessages: (channel: string) => Promise<Message[]>
  /** Messages of several channels in one query (index channel + $createdAt), oldest first */
  listMessagesByChannels?: (channels: string[]) => Promise<Message[]>
  listFeedback: (poolId: string) => Promise<Feedback[]>
  /** Reviews for several pools in one query (index poolId + $createdAt), oldest first */
  listFeedbackByPools?: (poolIds: string[]) => Promise<Feedback[]>
  /** Reviews written by an identity across pools (index $ownerId), newest first */
  listFeedbackByOwner: (ownerId: string) => Promise<Feedback[]>
  /** Vote documents of a pool, oldest first (index poolId + proposalHash + $createdAt) */
  /** Pool display metadata, oldest first (index poolId + $createdAt) */
  listPoolMetas: (poolId: string) => Promise<PoolMeta[]>
  listPoolMetasByPools: (poolIds: string[]) => Promise<PoolMeta[]>
  listVotes: (poolId: string) => Promise<Vote[]>
  /** The pool's newest votes, newest first (index poolId + $createdAt) */
  listVotesInPool: (poolId: string, limit?: number) => Promise<Vote[]>
  /** Vote documents this identity published across pools, newest first (index $ownerId) */
  listVotesByOwner: (ownerId: string) => Promise<Vote[]>
  /** Vote documents on a proposal across all pools, oldest first (index proposalHash + $createdAt) */
  listVotesByProposal: (proposalHash: string) => Promise<Vote[]>
  /** Most recent vote documents across all pools, newest first (index $createdAt) */
  listRecentVotes: (limit?: number) => Promise<Vote[]>
  /** Every vote document across all pools, oldest first (index $createdAt) */
  listAllVotes: () => Promise<Vote[]>
  /**
   * Identity keys others can encrypt to: enabled ECDSA_SECP256K1 keys with the ENCRYPTION or DECRYPTION
   * purpose, whose full public key is on Platform
   */
  /** DPNS username of an identity, if it has one */
  getUsername: (identityId: string) => Promise<string | null>

  /** Every write is a state transition signed by `identity` through the extension */
  createPool: (identity: string, data: NewDocument<Pool>) => Promise<Pool>
  createJoin: (identity: string, data: NewDocument<Join>) => Promise<Join>
  createLock: (identity: string, data: NewDocument<Lock>) => Promise<Lock>
  /** Publish a second lock (`lock_v2`); present only on a generation whose contract has the type */
  createRelock?: (identity: string, data: NewDocument<Lock>) => Promise<Lock>
  /** Withdraw a lock so members can replace shares; present only on a contract with the type */
  createRelease?: (identity: string, data: NewDocument<Release>) => Promise<Release>
  createConsent: (identity: string, data: NewDocument<Consent>) => Promise<Consent>
  createFunding: (identity: string, data: NewDocument<Funding>) => Promise<Funding>
  createFeeFunding: (identity: string, data: NewDocument<Funding>) => Promise<Funding>
  sendMessage: (identity: string, data: NewDocument<Message>) => Promise<Message>
  createFeedback: (identity: string, data: NewDocument<Feedback>) => Promise<Feedback>
  createVote: (identity: string, data: NewDocument<Vote>) => Promise<Vote>
  createPoolMeta: (identity: string, data: NewDocument<PoolMeta>) => Promise<PoolMeta>
}

export interface ChainSource {
  getBestBlockHeight: () => Promise<number>
  /** Header time of a block in milliseconds since the epoch, so a chain event can carry a real moment */
  getBlockTime: (height: number) => Promise<number | null>
  getTransaction: (txid: string) => Promise<ChainTx | null>
  /** Value of a transaction output, read from the funding tx via getTransaction. null if not found. */
  getOutputValue: (outpoint: Outpoint) => Promise<Duffs | null>
  /** Script and value of a previous output, for checking funding signatures. null if not found. */
  getPrevout: (outpoint: Outpoint) => Promise<Prevout | null>
  /** Entry from the simplified masternode list; null when not in the list */
  getMasternode: (proTxHash: string) => Promise<MasternodeEntry | null>
  /**
   * The masternode holding an operator key, if any. Live: search the simplified masternode list under both
   * the legacy and basic BLS encodings, as Core does (HasOperatorKeyUnderAnyScheme).
   */
  getMasternodeByOperatorKey: (operatorPubKey: string) => Promise<MasternodeEntry | null>
  /** Height of the block that mined a transaction, for early-period math */
  getRegisteredHeight: (proTxHash: string) => Promise<number | null>
  /**
   * The block height of the merged simplified masternode list. null until the first full diff
   * arrives. Used to gate DISSOLVED/FORMED/ERROR behind a sufficiently current list.
   */
  getMasternodeListHeight: () => Promise<number | null>
  /** Throws with Core's rejection reason, e.g. when an input is already spent */
  broadcastTransaction: (hex: string) => Promise<string>
}

export interface RegistrationMember {
  join: Join
  feeShare: Duffs
  /** The entry fee this share pays to the creator; 0 when the pool charges none */
  entryFee: Duffs
  /** Sum of input values; null while any input value is unknown */
  inputTotal: Duffs | null
  /** What the transaction actually returns to this share's change address; 0 when nothing is paid out */
  change: Duffs | null
}

export interface RegistrationTx {
  /** Unsigned shared ProRegTx with empty join signatures (what members consent to) */
  unsignedHex: string
  consentHash: string
  collateralIndex: number
  members: RegistrationMember[]
  /** Creator fee inputs, at the end of the transaction when the creator pays */
  feeInputs: Outpoint[]
  feeChangeAddress?: string
  /** Reasons the tx can't be completed, e.g. a member's inputs don't cover their share */
  problems: string[]
}

export interface TxBuilder {
  /** Deterministic build from documents + input values (DESIGN.md §6) */
  buildRegistration: (pool: Pool, members: Join[], inputValues: Map<string, Duffs | null>, feeInputs?: Outpoint[], feeChangeAddress?: string) => RegistrationTx
  /** Checks that the signature recovers to the member's owner key over the consent hash */
  verifyConsent: (tx: RegistrationTx, shareIndex: number, signatureBase64: string) => boolean
  /** Unsigned tx with all join signatures inserted: what members sign their inputs on */
  withJoinSignatures: (tx: RegistrationTx, signatures: string[]) => string
  /** Checks published scriptSigs against the member's inputs in the join-signed tx */
  verifyScriptSigs: (tx: RegistrationTx, shareIndex: number, scriptSigs: string[], prevouts: Map<string, Prevout | null>, joinedHex: string) => boolean
  /** Pulls the member's scriptSigs out of a partially signed tx they pasted; null if they don't verify */
  extractScriptSigs: (tx: RegistrationTx, shareIndex: number, signedHex: string, joinedHex: string) => string[] | null
  /** Checks the creator's fee signatures against the joined tx */
  verifyFeeScriptSigs: (tx: RegistrationTx, scriptSigs: string[], prevouts: Map<string, Prevout | null>, joinedHex: string) => boolean
  /** Pulls the creator fee scriptSigs out of a signed tx */
  extractFeeScriptSigs: (tx: RegistrationTx, signedHex: string, joinedHex: string) => string[] | null
  /** The final tx with all join signatures and scriptSigs, and its txid (= proTxHash) */
  combine: (tx: RegistrationTx, signatures: string[], scriptSigs: string[][], feeScriptSigs?: string[]) => { hex: string, txid: string }
  /** Checks a pasted unilateral ProDisTx: signed, spends this masternode's collateral, refunds every share */
  verifyDissolution: (ctx: DissolutionContext, signedHex: string, expected?: DissolutionExpectation) => DissolutionVerdict
}

export interface HostingTerms {
  /** Minimum operator reward, in basis points, a hosted pool must register with */
  operatorRewardMin: number
  description: string
  url: string
}

/** What a server row may say for a server a creator can still pick: ready, or still being set up */
export type HostingServerStatus = 'AVAILABLE' | 'PROVISIONING'

export interface HostingServer {
  name: string
  region: string
  /** BLS operator public key, 96 hex characters */
  operatorPubKey: string
  status: HostingServerStatus
}

export interface HostingOptions {
  terms: HostingTerms | null
  servers: HostingServer[]
}

/** The pshenmic.dev hosting contract: terms and servers available for a new pool */
export interface HostingSource {
  getOptions: () => Promise<HostingOptions>
}

export interface BackendFeatures {
  /** Signing, broadcasting and masternode status: on once the live registration builder is wired */
  registration: boolean
}

/** One deployed contract plus the schema its client-side instance is built from */
export interface ContractSource {
  slug: string
  contractId: string
  schema: Record<string, unknown>
  /** Version of the deployed contract itself, not of the app generation */
  deployedVersion: number
  /**
   * Whether the deployed contract has the `lock_v2` type. The schema carries it as soon as it is
   * written, but querying a type the contract does not have fails, so this flips with the deploy.
   */
  relock?: boolean
  /** Whether the deployed contract has the  type (version 4) */
  release?: boolean
}

export interface Backend {
  mode: 'mock' | 'live'
  features: BackendFeatures
  platform: PlatformSource
  /** The platform source for one generation; the mock backend serves the same data for every slug */
  platformFor: (slug: string) => PlatformSource
  chain: ChainSource
  tx: TxBuilder
  hosting: HostingSource
}

export function outpointKey (outpoint: Outpoint): string {
  return `${outpoint.txid}:${outpoint.vout}`
}
