import type { DashPlatformSDK } from 'dash-platform-sdk'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { base58, base64 } from '@scure/base'
import { dapiEndpoints, network } from '../../config'
import { fromHex, toHex } from '../../lib/bytes'
import {
  APP_CONNECT_MAX_REQUEST_AGE_MS,
  KeySecurityLevel,
  appConnectCandidateKey,
  appConnectPollDelayMs,
  appConnectRequestHash,
  appConnectSlotCount,
  buildAppConnectUri,
  listAppConnectCandidates,
  verifyAppConnectCandidate,
  type AppConnectCandidate,
  type AppConnectGrant,
  type AppConnectIdentityKey,
  type AppConnectIdentityPort,
  type AppConnectKeyBounds,
  type AppConnectRejectReason,
  type AppConnectRequest,
  type AppConnectResponsePort
} from './index'

/** The App Connect system contract: the same id on every network from protocol 14. */
export const APP_CONNECT_CONTRACT_ID = 'H8F9mP1BM55TE1ShsxPZHzhyinaMdY9bMmP85mkDhcJJ'
export const APP_CONNECT_MIN_PROTOCOL = 14
export const APP_CONNECT_LABEL = 'Trustless Staking'
/** What a request proposes; the wallet's owner sets the final figures on the approval sheet. */
export const WALLET_BUDGET_CREDITS = 20_000_000_000n // 0.2 DASH
export const WALLET_LIFETIME_MS = 90 * 86_400_000
/** Wallets refuse a request dated more than 2 minutes ahead of their clock. */
export const CREATED_AT_LEAD_MS = 90_000
const SETTLE_MS = 3000

export interface ChainClock {
  timeMs: number
  protocolVersion: number
}

export interface ConnectPort extends AppConnectIdentityPort, AppConnectResponsePort {
  /** Block time and protocol version, for dating the request and judging its expiry */
  chainClock(): Promise<ChainClock>
}

/** The parts of an identity key this module reads; `IdentityPublicKeyWASM` fits it as is. */
export interface ReadableIdentityKey {
  keyId: number
  keyTypeNumber: number
  purposeNumber: number
  securityLevelNumber: number
  /** Hex, as the SDK hands it over */
  data: string
  disabledAt?: bigint
  contractBounds?: {
    identifier: { base58: () => string }
    documentTypeName: string | null
    contractBoundsTypeNumber: number
  }
  totalBudget?: bigint
  expiresAt?: bigint
}

function keyBounds (key: ReadableIdentityKey): AppConnectKeyBounds | undefined | null {
  const bounds = key.contractBounds
  if (bounds == null) return undefined
  try {
    const contractId = bounds.identifier.base58()
    switch (bounds.contractBoundsTypeNumber) {
      case 0:
        return { kind: 'singleContract', contractId }
      case 1: {
        const documentTypeName = bounds.documentTypeName
        return documentTypeName == null ? null : { kind: 'documentType', contractId, documentTypeName }
      }
      case 2:
        return { kind: 'contractGroup', groupId: contractId }
      default:
        return null
    }
  } catch {
    return null
  }
}

/** Null for a key that cannot be read in full: an unreadable bound must never look unbound. */
export function toConnectKey (key: ReadableIdentityKey): AppConnectIdentityKey | null {
  const bounds = keyBounds(key)
  const data = /^(?:[0-9a-f]{2})*$/i.test(key.data) ? fromHex(key.data) : null
  if (bounds === null || data === null) return null
  return {
    id: key.keyId,
    type: key.keyTypeNumber,
    purpose: key.purposeNumber,
    securityLevel: key.securityLevelNumber,
    data,
    ...(key.disabledAt !== undefined ? { disabledAt: Number(key.disabledAt) } : {}),
    ...(bounds !== undefined ? { bounds } : {}),
    ...(key.totalBudget !== undefined ? { totalBudget: key.totalBudget } : {}),
    ...(key.expiresAt !== undefined ? { expiresAt: Number(key.expiresAt) } : {})
  }
}

function connectKeys (keys: ReadableIdentityKey[]): AppConnectIdentityKey[] {
  return keys.flatMap(key => {
    const mapped = toConnectKey(key)
    return mapped != null ? [mapped] : []
  })
}

function compareIds (a: string, b: string): number {
  const left = base58.decode(a)
  const right = base58.decode(b)
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0)
    if (difference !== 0) return difference
  }
  return left.length - right.length
}

function isIdentifier (value: string): boolean {
  try {
    return base58.decode(value).length === 32
  } catch {
    return false
  }
}

function bytesOf (value: unknown): Uint8Array {
  // The SDK hands byte fields over as Uint8Array; an array form appears when a document is rebuilt
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value as number[])
  return new Uint8Array(0)
}

interface ResponseDocument {
  ownerId: { base58: () => string }
  properties: Record<string, unknown>
}

/**
 * A row whose bytes do not read is kept with empty bytes, which the verifier refuses: dropping it
 * would shorten the page, and the poller takes a short page for the last one.
 */
function candidateOf (document: ResponseDocument): AppConnectCandidate {
  const ownerId = document.ownerId.base58()
  if (!isIdentifier(ownerId)) throw new Error('an App Connect answer has no readable owner')
  return {
    ownerId,
    walletEphemeralPubKey: bytesOf(document.properties.walletEphemeralPubKey),
    encryptedPayload: bytesOf(document.properties.encryptedPayload)
  }
}

/** The reads sign-in needs, over the app's dash-platform-sdk instance. */
export function connectPort (sdk: DashPlatformSDK): ConnectPort {
  return {
    async getIdentityFresh (identityId) {
      try {
        const identity = await sdk.identities.getIdentityByIdentifier(identityId)
        const keys = identity.getPublicKeys()
        const publicKeys = keys.length > 0 ? keys : await sdk.identities.getIdentityPublicKeys(identityId)
        return { id: identityId, publicKeys: connectKeys(publicKeys) }
      } catch {
        // Not found yet, or a failed read: both are retryable, never "this key is wrong"
        return null
      }
    },

    // dash-platform-sdk has no read for a key's remaining budget. The verifier leaves a budgeted
    // key unchecked when it is missing here; a spent key fails its first write instead.
    remainingBudgets: async () => new Map(),

    // No encryption binding is requested, so this is never reached for a grant; [] means no
    // encryption key can ever be taken as current.
    contractKeys: async () => [],

    // A contractGroup binding is never requested, so no group is ever resolved
    groupInfo: async () => null,

    async listCandidates (requestHash, _hint, startAfter, limit) {
      // The proof verifier reads the cursor's bytes, so the SDK needs its own identifier type.
      // Imported here so the dialog does not pull the WASM layer just to render the login buttons.
      const { IdentifierWASM } = await import('dash-platform-sdk/types')
      const rows = await sdk.documents.query(
        APP_CONNECT_CONTRACT_ID,
        'loginKeyResponse',
        [['appEphemeralPubKeyHash', '==', base64.encode(requestHash)]] as never,
        [['appEphemeralPubKeyHash', 'asc'], ['$ownerId', 'asc']] as never,
        limit,
        undefined,
        startAfter == null ? undefined : new IdentifierWASM(startAfter)
      ) as unknown as ResponseDocument[]
      return rows.map(candidateOf).sort((a, b) => compareIds(a.ownerId, b.ownerId))
    },

    async chainClock () {
      const status = await sdk.node.status()
      // `time.block` is a millisecond epoch, as a string
      const timeMs = Number(status.time?.block)
      const protocolVersion = status.version?.protocol?.drive?.current ?? 0
      if (!Number.isSafeInteger(timeMs) || timeMs <= 0) throw new Error('Dash Platform returned no block time')
      if (!Number.isSafeInteger(protocolVersion) || protocolVersion <= 0) throw new Error('Dash Platform returned no protocol version')
      return { timeMs, protocolVersion }
    }
  }
}

/** The device's clock, held between the chain's time and 90 seconds past it. */
export function requestCreatedAt (now: number, chainNow: number): number {
  return Math.min(Math.max(now, chainNow), chainNow + CREATED_AT_LEAD_MS)
}

const CONNECTION_KEY = 'dts:wallet-connection'

/**
 * 16 random bytes this browser keeps. A wallet that approves a sign-in disables the key it gave the
 * same connection before, so signing in again never leaves an old key live.
 */
export function walletConnectionId (): Uint8Array {
  try {
    const saved = localStorage.getItem(CONNECTION_KEY)
    if (saved != null && /^[0-9a-f]{32}$/.test(saved)) return fromHex(saved)
  } catch {
    // Storage unavailable: a fresh id leaves an earlier key live until it expires
  }
  const fresh = crypto.getRandomValues(new Uint8Array(16))
  try {
    localStorage.setItem(CONNECTION_KEY, toHex(fresh))
  } catch {
    // The in-memory id serves this attempt
  }
  return fresh
}

/** An SDK instance for the sign-in reads, on the same DAPI nodes as the rest of the app. */
export async function connectOverDapi (): Promise<ConnectPort> {
  const { DashPlatformSDK } = await import('dash-platform-sdk')
  const urls = dapiEndpoints()
  const sdk = new DashPlatformSDK(urls.length > 0 ? { network, dapiUrl: urls } as never : { network })
  return connectPort(sdk)
}

export interface WalletRequest {
  request: AppConnectRequest
  /** `dashpay://connect` link: shown as a QR code, or opened on a phone that has the wallet. */
  uri: string
  requestHash: Uint8Array
  /** This device's clock when the request was made. */
  createdAt: number
  expiresAt: number
  chainTimeAtCreation: number
  appEphemeralPriv: Uint8Array
}

export interface WalletRequestOptions {
  /** The contract the granted key may sign documents for: the generation the app writes to. */
  contractId: string
  /** 16 random bytes kept by this browser: the wallet disables its previous key for the same id. */
  connectionId: Uint8Array
  chainNow: number
  now?: number
}

/**
 * Asks a wallet for one key: AUTHENTICATION, HIGH, bound to the app's writable contract, with a
 * budget and an expiry. Such a key signs this app's documents and nothing else.
 */
export function newWalletRequest (options: WalletRequestOptions): WalletRequest {
  const now = options.now ?? Date.now()
  const contract = base58.decode(options.contractId)
  const appEphemeralPriv = secp256k1.utils.randomSecretKey()
  const request: AppConnectRequest = {
    appEphemeralPubKey: secp256k1.getPublicKey(appEphemeralPriv, true),
    appId: contract,
    label: APP_CONNECT_LABEL,
    authBindings: [
      {
        kind: 'singleContract',
        id: contract,
        securityLevel: KeySecurityLevel.HIGH,
        totalBudget: WALLET_BUDGET_CREDITS,
        expiresAt: options.chainNow + WALLET_LIFETIME_MS
      }
    ],
    encBindings: [],
    createdAt: requestCreatedAt(now, options.chainNow),
    connectionId: options.connectionId
  }
  return {
    request,
    uri: buildAppConnectUri(request, network),
    requestHash: appConnectRequestHash(request),
    createdAt: now,
    expiresAt: now + APP_CONNECT_MAX_REQUEST_AGE_MS,
    chainTimeAtCreation: options.chainNow,
    appEphemeralPriv
  }
}

export class AmbiguousWalletLogin extends Error {
  constructor (readonly identityIds: readonly string[]) {
    super('More than one identity answered this sign-in request, so someone else saw the code. Start again and keep the code private.')
    this.name = 'AmbiguousWalletLogin'
  }
}

export class RequestExpired extends Error {
  constructor () {
    super('This sign-in request expired. Start a new one.')
    this.name = 'RequestExpired'
  }
}

export class TooManyAnswers extends Error {
  constructor () {
    super('Too many answers reached this sign-in request to check them all. Start again and keep the code private.')
    this.name = 'TooManyAnswers'
  }
}

const REFUSED: Partial<Record<AppConnectRejectReason, string>> = {
  // The identity is read over this app's network, so a wallet on the other one lands here
  'identity-not-found': `This wallet's identity is not on ${network}. Check that the wallet is on ${network}, or that its identity has been created.`,
  'key-disabled': 'The key your wallet sent is already disabled.',
  'key-expired': 'The key your wallet sent expires within the hour.',
  'budget-exhausted': 'The key your wallet sent has no budget left.',
  'key-limits': 'The key your wallet sent has no spending limit or no expiry.',
  'key-level': 'The key your wallet sent can do more than this app asked for.',
  'key-master': 'Your wallet sent its master key.',
  'key-unmatched': 'The key your wallet sent is for something other than this app.',
  'key-unbound': 'The key your wallet sent is not limited to this app.'
}

export class WalletGrantRefused extends Error {
  constructor (readonly reason: AppConnectRejectReason) {
    super(`${REFUSED[reason] ?? "Your wallet's answer does not match what this app asked for."} It was not used. Start again.`)
    this.name = 'WalletGrantRefused'
  }
}

const cancelled = (): Error => new DOMException('cancelled', 'AbortError')

/** Cuts the poll's wait short, for when the tab is looked at again. */
export class PollTrigger {
  private wake: (() => void) | undefined
  private pending = false

  fire (): void {
    if (this.wake != null) this.wake()
    else this.pending = true
  }

  wait (ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted === true) return reject(cancelled())
      if (this.pending) {
        this.pending = false
        return resolve()
      }
      const end = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.wake = undefined
      }
      const onAbort = (): void => {
        end()
        reject(cancelled())
      }
      const done = (): void => {
        end()
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.wake = done
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}

/** A verified key from a wallet. Whose wallet answered is not proven: the user confirms the identity. */
export interface WalletGrant {
  identityId: string
  privateKey: Uint8Array
  keyId: number
  totalBudget?: bigint
  expiresAt: number
}

export type PollStatus = 'waiting' | 'answered' | 'incomplete-read'

export interface AwaitGrantOptions {
  signal?: AbortSignal
  trigger?: PollTrigger
  now?: () => number
  intervalMs?: number
  settleMs?: number
  onStatus?: (status: PollStatus) => void
}

/** A payload of the wrong length was never opened; one of the right length with too many keys was. */
function opened (reason: AppConnectRejectReason, candidate: AppConnectCandidate): boolean {
  return reason !== 'decrypt' && (reason !== 'framing' || appConnectSlotCount(candidate.encryptedPayload.length) !== null)
}

function grantOf (grant: AppConnectGrant): WalletGrant {
  const [main, ...others] = grant.authKeys
  if (
    main?.role !== 'singleContract' || others.length > 0 || grant.encryptionKeys.length > 0 ||
    main.key.expiresAt === undefined
  ) {
    for (const key of [...grant.authKeys, ...grant.encryptionKeys]) key.privateKey.fill(0)
    throw new WalletGrantRefused(main?.role !== 'singleContract' ? 'key-unmatched' : 'key-limits')
  }
  return {
    identityId: grant.identityId,
    privateKey: main.privateKey,
    keyId: main.key.id,
    totalBudget: main.key.totalBudget,
    expiresAt: main.key.expiresAt
  }
}

/**
 * Polls until one identity's answer verifies, then keeps reading for a few seconds in case a
 * second identity answers too. Every answer that opens with this request's key counts as a
 * responder, usable or not, so a quick stranger cannot win over the owner's slower wallet; a read
 * that fails never counts as "nobody else answered".
 */
export async function awaitWalletGrant (port: ConnectPort, pending: WalletRequest, options: AwaitGrantOptions = {}): Promise<WalletGrant> {
  const now = options.now ?? Date.now
  const settleMs = options.settleMs ?? SETTLE_MS
  const trigger = options.trigger ?? new PollTrigger()
  const answered = new Map<string, WalletGrant | WalletGrantRefused | null>()
  const notAnswers = new Set<string>()
  // A getter read each time: TS would otherwise narrow a second `=== true` to never
  const aborted = (): boolean => options.signal?.aborted === true
  let cleanSince = 0
  let firstAt = 0
  try {
    for (;;) {
      if (aborted()) throw cancelled()
      const readAt = now()
      const page = await listAppConnectCandidates(port, pending.requestHash).catch(() => null)
      if (page?.truncated === true) throw new TooManyAnswers()
      for (const candidate of page?.candidates ?? []) {
        if (answered.get(candidate.ownerId) != null) continue
        const contents = appConnectCandidateKey(candidate)
        if (notAnswers.has(contents)) continue
        let answer: WalletGrant | WalletGrantRefused | null = null
        try {
          const verdict = await verifyAppConnectCandidate({
            request: pending.request,
            appEphemeralPrivateKey: pending.appEphemeralPriv,
            candidate,
            identity: port,
            now: pending.chainTimeAtCreation + (now() - pending.createdAt)
          })
          if (!verdict.ok && !opened(verdict.reason, candidate)) {
            notAnswers.add(contents)
            continue
          }
          if (verdict.ok) answer = grantOf(verdict.grant)
          else if (!verdict.retryable) answer = new WalletGrantRefused(verdict.reason)
        } catch (error) {
          if (error instanceof WalletGrantRefused) answer = error
        }
        answered.set(candidate.ownerId, answer)
        if (answer !== null && firstAt === 0) firstAt = now()
      }
      if (answered.size > 1) throw new AmbiguousWalletLogin([...answered.keys()])
      const time = now()
      if (page === null) cleanSince = 0
      else if (cleanSince === 0) cleanSince = readAt
      options.onStatus?.(page === null ? 'incomplete-read' : answered.size > 0 ? 'answered' : 'waiting')
      const only = [...answered.values()].find(answer => answer !== null)
      if (only && cleanSince !== 0 && readAt - Math.max(firstAt, cleanSince) >= settleMs) {
        if (only instanceof WalletGrantRefused) throw only
        if (aborted()) throw cancelled()
        return only
      }
      const delay = options.intervalMs ?? appConnectPollDelayMs(time - pending.createdAt)
      if (time >= pending.expiresAt || delay === null) throw new RequestExpired()
      await trigger.wait(delay, options.signal)
    }
  } catch (error) {
    for (const answer of answered.values()) {
      if (answer != null && !(answer instanceof WalletGrantRefused)) answer.privateKey.fill(0)
    }
    throw error
  } finally {
    pending.appEphemeralPriv.fill(0)
  }
}
