import { describe, expect, it } from 'vitest'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { base58 } from '@scure/base'
import { fromHex } from '../../lib/bytes'
import {
  KeyPurpose,
  KeySecurityLevel,
  KeyType,
  parseAppConnectUri,
  type AppConnectCandidate,
  type AppConnectIdentityKey
} from './index'
import { sealAppConnectPayload } from './crypto'
import {
  RequestExpired,
  WalletGrantRefused,
  awaitWalletGrant,
  newWalletRequest,
  toConnectKey,
  type ConnectPort,
  type ReadableIdentityKey,
  type WalletRequest
} from './connect'

const CONTRACT_ID = base58.encode(new Uint8Array(32).fill(7))
const CHAIN_NOW = 1_800_000_000_000
const OWNER = new Uint8Array(32).fill(9)
const OWNER_ID = base58.encode(OWNER)
const KEY_ID = 4
const KEY_PRIVATE = new Uint8Array(32).fill(3)
const EXPIRES_AT = CHAIN_NOW + 30 * 86_400_000

function key (overrides: Partial<AppConnectIdentityKey> = {}): AppConnectIdentityKey {
  return {
    id: KEY_ID,
    type: KeyType.ECDSA_SECP256K1,
    purpose: KeyPurpose.AUTHENTICATION,
    securityLevel: KeySecurityLevel.HIGH,
    data: secp256k1.getPublicKey(KEY_PRIVATE, true),
    bounds: { kind: 'singleContract', contractId: CONTRACT_ID },
    totalBudget: 20_000_000_000n,
    expiresAt: EXPIRES_AT,
    ...overrides
  }
}

function request (): WalletRequest {
  return newWalletRequest({
    contractId: CONTRACT_ID,
    connectionId: new Uint8Array(16).fill(2),
    chainNow: CHAIN_NOW,
    now: CHAIN_NOW
  })
}

/** The wallet's answer to `pending`: the granted private keys sealed to the request's key. */
async function answer (pending: WalletRequest, slots: Uint8Array[] = [KEY_PRIVATE]): Promise<AppConnectCandidate> {
  const sealed = await sealAppConnectPayload({
    appEphemeralPubKey: pending.request.appEphemeralPubKey,
    ownerId: OWNER,
    slots
  })
  return { ownerId: OWNER_ID, ...sealed }
}

function port (keys: AppConnectIdentityKey[], candidates: AppConnectCandidate[]): ConnectPort {
  return {
    getIdentityFresh: async id => id === OWNER_ID ? { id, publicKeys: keys } : null,
    remainingBudgets: async () => new Map(),
    contractKeys: async () => [],
    groupInfo: async () => null,
    listCandidates: async () => candidates,
    chainClock: async () => ({ timeMs: CHAIN_NOW, protocolVersion: 15 })
  }
}

describe('newWalletRequest', () => {
  it('asks the writable contract for one HIGH key with a budget and an expiry', () => {
    const pending = request()
    const parsed = parseAppConnectUri(pending.uri)
    expect(pending.uri.startsWith('dashpay://connect?v=2&n=t&r=')).toBe(true)
    expect(parsed.network).toBe('testnet')
    expect(base58.encode(parsed.request.appId)).toBe(CONTRACT_ID)
    expect(parsed.request.label).toBe('Trustless Staking')
    expect(parsed.request.createdAt).toBe(CHAIN_NOW)
    expect(parsed.request.connectionId).toEqual(new Uint8Array(16).fill(2))
    expect(parsed.request.authBindings).toEqual([{
      kind: 'singleContract',
      id: new Uint8Array(32).fill(7),
      securityLevel: KeySecurityLevel.HIGH,
      totalBudget: 20_000_000_000n,
      expiresAt: CHAIN_NOW + 90 * 86_400_000
    }])
    expect(parsed.request.encBindings).toEqual([])
  })

  it('does not date the request ahead of the chain by more than 90 seconds', () => {
    const pending = newWalletRequest({
      contractId: CONTRACT_ID,
      connectionId: new Uint8Array(16),
      chainNow: CHAIN_NOW,
      now: CHAIN_NOW + 10 * 60_000
    })
    expect(pending.request.createdAt).toBe(CHAIN_NOW + 90_000)
  })
})

describe('awaitWalletGrant', () => {
  it('accepts one contract-bound key and hands back its private key', async () => {
    const pending = request()
    const grant = await awaitWalletGrant(port([key()], [await answer(pending)]), pending, {
      now: () => CHAIN_NOW + 60_000,
      settleMs: 0
    })
    expect(grant.identityId).toBe(OWNER_ID)
    expect(grant.keyId).toBe(KEY_ID)
    expect(grant.privateKey).toEqual(KEY_PRIVATE)
    expect(grant.totalBudget).toBe(20_000_000_000n)
    expect(grant.expiresAt).toBe(EXPIRES_AT)
  })

  it('refuses an answer carrying a key the request did not ask for', async () => {
    const pending = request()
    const candidates = [await answer(pending, [KEY_PRIVATE, new Uint8Array(32).fill(8)])]
    const attempt = awaitWalletGrant(port([key()], candidates), pending, { now: () => CHAIN_NOW + 60_000, settleMs: 0 })
    await expect(attempt).rejects.toBeInstanceOf(WalletGrantRefused)
  })

  it('expires when the ten-minute window passes unanswered', async () => {
    const pending = request()
    const attempt = awaitWalletGrant(port([key()], []), pending, { now: () => CHAIN_NOW + 11 * 60_000, settleMs: 0 })
    await expect(attempt).rejects.toBeInstanceOf(RequestExpired)
  })
})

describe('toConnectKey', () => {
  const boundsOf = (type: number, documentTypeName: string | null = null): ReadableIdentityKey['contractBounds'] => ({
    identifier: { base58: () => CONTRACT_ID },
    documentTypeName,
    contractBoundsTypeNumber: type
  })

  const readable = (bounds: ReadableIdentityKey['contractBounds']): ReadableIdentityKey => ({
    keyId: KEY_ID,
    keyTypeNumber: KeyType.ECDSA_SECP256K1,
    purposeNumber: KeyPurpose.AUTHENTICATION,
    securityLevelNumber: KeySecurityLevel.HIGH,
    data: `02${'ab'.repeat(32)}`,
    contractBounds: bounds,
    totalBudget: 20_000_000_000n,
    expiresAt: BigInt(EXPIRES_AT)
  })

  it('reads a contract-bound key with its limits', () => {
    expect(toConnectKey(readable(boundsOf(0)))).toEqual({
      id: KEY_ID,
      type: KeyType.ECDSA_SECP256K1,
      purpose: KeyPurpose.AUTHENTICATION,
      securityLevel: KeySecurityLevel.HIGH,
      data: fromHex(`02${'ab'.repeat(32)}`),
      bounds: { kind: 'singleContract', contractId: CONTRACT_ID },
      totalBudget: 20_000_000_000n,
      expiresAt: EXPIRES_AT
    })
  })

  it('maps every bounds kind the verifier knows', () => {
    expect(toConnectKey(readable(boundsOf(1, 'join')))?.bounds)
      .toEqual({ kind: 'documentType', contractId: CONTRACT_ID, documentTypeName: 'join' })
    expect(toConnectKey(readable(boundsOf(2)))?.bounds)
      .toEqual({ kind: 'contractGroup', groupId: CONTRACT_ID })
  })

  it('refuses a bound it cannot read instead of treating the key as unbound', () => {
    expect(toConnectKey(readable(boundsOf(9)))).toBeNull()
  })

  it('refuses key data that is not hex', () => {
    expect(toConnectKey({ ...readable(undefined), data: 'not hex' })).toBeNull()
  })
})

describe('refusal messages', () => {
  it('names the app network when the wallet identity is not on it', () => {
    expect(new WalletGrantRefused('identity-not-found').message).toMatch(/not on testnet/)
  })
})
