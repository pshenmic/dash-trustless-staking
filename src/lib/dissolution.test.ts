import { describe, expect, test } from 'vitest'
import {
  ExtraPayload, Input, Network, Output, PrivateKey, Script, Transaction, TransactionType
} from 'dash-core-sdk'
import { randomBytes } from '@noble/hashes/utils'
import { signCompact } from './compactSignature'
import { MAX_DISSOLVE_FEE } from './consensus'
import { rawDigest } from './registration'
import { verifyDissolution, type DissolutionContext } from './dissolution'
import { previewUnilateralDissolve } from './rules'
import { signDissolutionWithKey } from './signDissolution'
import type { Join } from './types'

const PRO_TX_HASH = 'ab'.repeat(32)
const COLLATERAL_INDEX = 3
const PENALTY = 500_000_000
const FEE = 100_000
const REGISTERED_HEIGHT = 500
const EARLY_BLOCKS = 17_280
const HEIGHT = 510

const keys = Array.from({ length: 3 }, () => new PrivateKey(randomBytes(32), Network.Testnet, true))
const amounts = [50_000_000_000, 30_000_000_000, 20_000_000_000]

function p2pkh (key: PrivateKey): Script {
  return Script.fromHex('76a914' + key.getPublicKey().getPublicKeyHash() + '88ac')
}

const members = keys.map((key, index) => ({
  id: `join-${index}`,
  amount: amounts[index],
  refundAddress: key.getPublicKey().getAddress(Network.Testnet),
  ownerAddress: key.getPublicKey().getAddress(Network.Testnet)
})) as unknown as Join[]

const ctx: DissolutionContext = {
  proTxHash: PRO_TX_HASH,
  collateralIndex: COLLATERAL_INDEX,
  members,
  earlyPeriodBlocks: EARLY_BLOCKS,
  earlyPenalty: PENALTY,
  registeredHeight: REGISTERED_HEIGHT,
  height: HEIGHT
}

const ctxAt = (height: number): DissolutionContext => ({ ...ctx, height })

interface BuildOptions {
  actorIndex?: number
  scriptSig?: Script
  /** Positive keeps the fee, negative pays out more than the collateral */
  fee?: number
  /** Added to the actor's refund after the tx is signed, to test tampering */
  actorDelta?: number
}

/** Core pays the non-actor shares in order, then the actor last — never the actor first */
function buildAt (height: number, options: BuildOptions = {}): Transaction {
  const actorIndex = options.actorIndex ?? 0
  const fee = options.fee ?? FEE
  const preview = previewUnilateralDissolve(
    amounts, actorIndex, EARLY_BLOCKS, PENALTY, REGISTERED_HEIGHT, height, fee
  )
  const values = [...preview.refunds]
  values[actorIndex] += options.actorDelta ?? 0

  const outputs: Output[] = []
  ctx.members.forEach((_, index) => {
    if (index !== actorIndex) outputs.push(new Output(BigInt(values[index]), p2pkh(keys[index])))
  })
  outputs.push(new Output(BigInt(values[actorIndex]), p2pkh(keys[actorIndex])))

  return new Transaction(
    [new Input(PRO_TX_HASH, COLLATERAL_INDEX, options.scriptSig ?? new Script(), 0xffffffff)],
    outputs,
    0, 3, TransactionType.TRANSACTION_PROVIDER_DISSOLVE,
    new ExtraPayload.ProDisTx(1, PRO_TX_HASH, actorIndex, ['00'.repeat(65)])
  )
}

const build = (options: BuildOptions = {}): Transaction => buildAt(HEIGHT, options)

function sign (tx: Transaction, signerIndex = 0): string {
  const digest = rawDigest(tx.dissolveSignHash())
  const signature = signCompact(digest, keys[signerIndex])
  if (!(tx.extraPayload instanceof ExtraPayload.ProDisTx)) throw new Error('Expected a ProDisTx payload')
  tx.extraPayload.sigs = [signature]

  return tx.hex()
}

/** Every owner signs and no penalty is owed: the exiting share pays only the fee */
function unanimous (): Transaction {
  const values = [...amounts]
  values[0] -= FEE
  const outputs: Output[] = []
  ctx.members.forEach((_, index) => {
    if (index !== 0) outputs.push(new Output(BigInt(values[index]), p2pkh(keys[index])))
  })
  outputs.push(new Output(BigInt(values[0]), p2pkh(keys[0])))

  const tx = new Transaction(
    [new Input(PRO_TX_HASH, COLLATERAL_INDEX, new Script(), 0xffffffff)],
    outputs,
    0, 3, TransactionType.TRANSACTION_PROVIDER_DISSOLVE,
    new ExtraPayload.ProDisTx(1, PRO_TX_HASH, 0, Array.from({ length: keys.length }, () => '00'.repeat(65)))
  )
  // The sign hash commits to the signature count, so it must be computed with all three slots in place
  const digest = rawDigest(tx.dissolveSignHash())
  if (tx.extraPayload instanceof ExtraPayload.ProDisTx) {
    tx.extraPayload.sigs = keys.map(key => signCompact(digest, key))
  }
  return tx
}

describe('verifyDissolution', () => {
  test('accepts a unilateral dissolution signed by the actor', () => {
    const verdict = verifyDissolution(ctx, sign(build()))

    expect(verdict.findings).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  test('accepts a late exit where the fee comes out of the exiting share', () => {
    // Well past the early period: the actor pays the fee, the others get their principal back
    const height = REGISTERED_HEIGHT + EARLY_BLOCKS + 1_000
    const verdict = verifyDissolution(ctxAt(height), sign(buildAt(height)))

    expect(verdict.findings).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  test('a penalty-paying exit signed in the early period stays valid after it', () => {
    // One signed standby, verified unchanged on both sides of the boundary (Core: once valid, always valid)
    const standby = sign(build())
    const boundary = REGISTERED_HEIGHT + EARLY_BLOCKS - 1

    expect(verifyDissolution(ctx, standby).findings).toEqual([])
    expect(verifyDissolution(ctxAt(boundary), standby).findings).toEqual([])
    expect(verifyDissolution(ctxAt(boundary + 10_000), standby).findings).toEqual([])
  })

  test('a unilateral exit cannot pay the others more than the configured penalty', () => {
    // One duff moved from the actor to the first non-actor, on top of the full penalty already paid
    const tx = build()
    tx.outputs[0].satoshis += 1n
    tx.outputs[2].satoshis -= 1n

    expect(verifyDissolution(ctx, sign(tx)).findings)
      .toContain(`The other shares receive ${PENALTY + 1} duffs, above the ${PENALTY} duff penalty`)
  })

  test('the first penalty-free block is judged at the block the transaction enters', () => {
    // At this tip the spend height is exactly registeredHeight + earlyPeriodBlocks: no penalty.
    // Judging the tip instead of tip+1 would still call this an early exit.
    const height = REGISTERED_HEIGHT + EARLY_BLOCKS - 1
    const verdict = verifyDissolution(ctxAt(height), sign(buildAt(height)))

    expect(verdict.findings).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  test('accepts the mined 600/400 late exit with a 0.001 DASH fee', () => {
    const share = (key: PrivateKey, amount: number): Join => ({
      id: `join-${amount}`,
      amount,
      refundAddress: key.getPublicKey().getAddress(Network.Testnet),
      ownerAddress: key.getPublicKey().getAddress(Network.Testnet)
    }) as unknown as Join
    const late: DissolutionContext = {
      ...ctx,
      members: [share(keys[0], 600_00000000), share(keys[1], 400_00000000)],
      height: REGISTERED_HEIGHT + EARLY_BLOCKS + 5
    }

    // The 400 DASH share exits: 600 DASH to the other member, 399.999 back — the fee is theirs to pay
    const tx = new Transaction(
      [new Input(PRO_TX_HASH, COLLATERAL_INDEX, new Script(), 0xffffffff)],
      [
        new Output(600_00000000n, p2pkh(keys[0])),
        new Output(400_00000000n - 100_000n, p2pkh(keys[1]))
      ],
      0, 3, TransactionType.TRANSACTION_PROVIDER_DISSOLVE,
      new ExtraPayload.ProDisTx(1, PRO_TX_HASH, 1, ['00'.repeat(65)])
    )
    const digest = rawDigest(tx.dissolveSignHash())
    if (tx.extraPayload instanceof ExtraPayload.ProDisTx) tx.extraPayload.sigs = [signCompact(digest, keys[1])]

    expect(verifyDissolution(late, tx.hex()).findings).toEqual([])
  })

  test('a unanimous exit needs no penalty in the early period', () => {
    expect(verifyDissolution(ctx, unanimous().hex()).findings).toEqual([])
  })

  test('rejects an output changed after signing', () => {
    const signed = sign(build())
    const tampered = Transaction.fromHex(signed)
    tampered.outputs[0].satoshis += 1_000_000n

    expect(verifyDissolution(ctx, tampered.hex()).findings)
      .toContain('Signature 1 was not made by the share 1 owner key')
  })

  test('rejects a signature from another share owner', () => {
    expect(verifyDissolution(ctx, sign(build(), 1)).findings)
      .toContain('Signature 1 was not made by the share 1 owner key')
  })

  test('rejects an actor index the signature does not belong to', () => {
    expect(verifyDissolution(ctx, sign(build({ actorIndex: 1 }), 0)).findings)
      .toContain('Signature 1 was not made by the share 2 owner key')
  })

  test('rejects a pasted exit that is not the one the member chose', () => {
    const other = sign(build({ actorIndex: 1 }), 1)

    expect(verifyDissolution(ctx, other, { actorIndex: 0 }).findings)
      .toContain('The dissolution exits share 2, not your share 1')
    expect(verifyDissolution(ctx, sign(build()), { fee: FEE + 1 }).findings)
      .toContain(`The dissolution pays ${FEE} duffs of fee, not the ${FEE + 1} duffs you entered`)
  })

  test('rejects refunds out of share order, as Core does', () => {
    const tx = build()
    const [first, second] = tx.outputs
    tx.outputs[0] = second
    tx.outputs[1] = first

    expect(verifyDissolution(ctx, sign(tx)).findings)
      .toContain('Output 1 does not pay share 2\'s refund address')
  })

  test('rejects an input that carries a scriptSig or spends something else', () => {
    expect(verifyDissolution(ctx, sign(build({ scriptSig: Script.fromHex('51') }))).findings)
      .toContain('The input carries a scriptSig; a dissolution authorises through its payload signatures')
  })

  test('rejects a fee above the consensus cap and outputs above the collateral', () => {
    expect(verifyDissolution(ctx, sign(build({ fee: MAX_DISSOLVE_FEE + 1 }))).findings[0])
      .toContain('above the consensus cap')
    expect(verifyDissolution(ctx, sign(build({ fee: -1_000_000 }))).findings)
      .toContain('The outputs exceed the collateral by 1000000 duffs')
  })

  test('rejects a refund below what the share is owed', () => {
    // Move one duff from the second share's bonus into the actor's output: total and signature stay valid
    const tx = build()
    tx.outputs[0].satoshis -= 1n
    tx.outputs[2].satoshis += 1n

    expect(verifyDissolution(ctx, sign(tx)).findings)
      .toContain('Share 2 is refunded 30299999999 duffs, at least 30300000000 expected')
  })

  test('rejects input that is not the collateral and a non-dissolve payload', () => {
    const wrongInput = sign(new Transaction(
      [new Input(PRO_TX_HASH, 0, new Script(), 0xffffffff)],
      amounts.map((value, index) => new Output(BigInt(value), p2pkh(keys[index]))),
      0, 3, TransactionType.TRANSACTION_PROVIDER_DISSOLVE,
      new ExtraPayload.ProDisTx(1, PRO_TX_HASH, 0, ['00'.repeat(65)])
    ))

    expect(verifyDissolution(ctx, wrongInput).findings).toContain('The input does not spend this masternode’s collateral output')
    expect(verifyDissolution(ctx, 'deadbeef').findings).toEqual(['The pasted transaction cannot be parsed'])
  })

  test('a dissolution signed in the app with the actor key passes the verifier', () => {
    const signed = signDissolutionWithKey(ctx, 0, FEE, keys[0].toWIF())

    expect(signed.ok).toBe(true)
    if (!signed.ok) return
    expect(verifyDissolution(ctx, signed.hex)).toEqual({ ok: true, findings: [] })
  })

  test('the app refuses a key that does not own the acting share', () => {
    const signed = signDissolutionWithKey(ctx, 0, FEE, keys[1].toWIF())

    expect(signed.ok).toBe(false)
    if (signed.ok) return
    expect(signed.error).toContain('not your share owner')
  })
})