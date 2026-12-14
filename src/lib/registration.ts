import { CollateralShare, ExtNetInfo, ExtraPayload, Input, OutPoint, Output, Script, Transaction, TransactionType } from 'dash-core-sdk'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { ripemd160 } from '@noble/hashes/ripemd160'
import { sha256 } from '@noble/hashes/sha256'
import { base64 } from '@scure/base'
import { network } from '../config'
import { addressToScript } from './address.js'
import { concatBytes, fromHex, toHex } from './bytes.js'
import { verifyCompact } from './compactSignature.js'
import { SHARED_COLLATERAL_SCRIPT } from './consensus.js'
import { formatDash } from './format.js'
import { entryFeeProblems, memberFeeShares } from './rules.js'
import type { Duffs, Join, Outpoint, Pool, Prevout } from './types.js'

function doubleSHA256 (bytes: Uint8Array): Uint8Array {
  return sha256(sha256(bytes))
}

/**
 * CProRegTx::inputsHash is consensus-checked against CalcTxInputsHash: SHA256d over the serialized
 * prevouts (hash little-endian + vout), with no scripts or sequences.
 *
 * Returned in display order because the SDK treats this field as a uint256 and reverses it when
 * serializing (`hexToBytes(value).toReversed()`), which then matches the raw digest Core compares.
 */
export function inputsHashOf (tx: Transaction): string {
  const digest = doubleSHA256(concatBytes(...tx.inputs.map(input => new OutPoint(input.txId, input.vOut).bytes())))

  return toHex(Uint8Array.from(digest).reverse())
}

const DUST_THRESHOLD = 546
const COLLATERAL_DUFFS = 1000_00000000n
const ZERO_SIG = '00'.repeat(65)

function outpointKey (op: Outpoint): string { return `${op.txid}:${op.vout}` }

function toScript (addressOrScript: string): Script {
  if (/^76a914[a-fA-F0-9]{40}88ac$/.test(addressOrScript)) return Script.fromHex(addressOrScript)
  return Script.fromHex(toHex(addressToScript(addressOrScript, network)))
}

function ownerHex (addressOrScript: string): string { return toScript(addressOrScript).hex().slice(6, 46) }

// ---- funding tx ----

export interface FundingResult { hex: string; tx: Transaction; problems: string[]; members: FundingMember[] }

/** What one member's inputs and outputs are inside the funding transaction */
export interface FundingMember {
  joinId: string
  /** Sum of the share's input values; null while one of them is unknown */
  inputTotal: Duffs | null
  /** This share's part of the registration fee; 0 when the creator pays it */
  feeShare: Duffs
  /** The entry fee charged to this share; 0 when the pool charges none */
  entryFee: Duffs
  /** What the transaction returns to the share's change address; 0 when nothing is paid out */
  change: Duffs | null
}

export function buildFundingTx (
  pool: Pool,
  members: Join[],
  inputValues: Map<string, Duffs | null>,
  feeInputs: Outpoint[] = [],
  feeChangeAddress?: string
): FundingResult {
  const problems: string[] = []
  const inputs: Input[] = []
  // One outpoint can only be spent once: a join naming the same UTXO twice, or two members committing
  // it, builds a transaction Core rejects as bad-txns-inputs-duplicate
  const committed = new Map<string, string>()
  const commit = (op: Outpoint, who: string): void => {
    const key = outpointKey(op)
    const first = committed.get(key)
    if (first != null) problems.push(`${key.slice(0, 8)}…:${op.vout} is committed twice (${first} and ${who})`)
    else committed.set(key, who)
  }
  members.forEach((member, index) => {
    for (const op of member.inputs) {
      commit(op, `share ${index + 1}`)
      inputs.push(new Input(op.txid, op.vout, new Script(), 0xffffffff))
    }
  })
  for (const op of feeInputs) {
    commit(op, 'the creator fee input')
    inputs.push(new Input(op.txid, op.vout, new Script(), 0xffffffff))
  }
  if (members.length === 0) return { hex: '', tx: new Transaction([], [], 0, 3, TransactionType.TRANSACTION_NORMAL), problems: ['No members'], members: [] }

  const fee = pool.fee ?? 0
  const payer = pool.feePayer ?? 'members'
  const feeShares = memberFeeShares(fee, members.length, payer)
  const outputs: Output[] = []
  const ledger: FundingMember[] = []

  // The creator's entry fee leaves as one output of this transaction, funded by every share. It is part
  // of the consented output set, so it is paid if and only if the registration is mined.
  const entryFee = pool.entryFee ?? 0
  const entryFeeAddress = pool.entryFeeAddress ?? ''
  const entryFeeIssues = entryFeeProblems(pool)
  problems.push(...entryFeeIssues)
  const chargeEntryFee = entryFee > 0 && entryFeeIssues.length === 0
  if (chargeEntryFee) outputs.push(new Output(BigInt(entryFee * members.length), toScript(entryFeeAddress)))

  for (let i = 0; i < members.length; i++) {
    const member = members[i]
    let memberTotal = 0
    let known = true
    for (const op of member.inputs) {
      const value = inputValues.get(outpointKey(op))
      if (value != null) memberTotal += Number(value)
      else {
        known = false
        problems.push(`missing-input-value:${member.id}/${outpointKey(op)}`)
      }
    }
    const feeShare = feeShares[i] ?? 0
    const amount = member.amount ?? 0
    const change = memberTotal - amount - feeShare - (chargeEntryFee ? entryFee : 0)
    // A share whose inputs are worth less than the share plus its fees can never be built: the outputs
    // would exceed the inputs. Catch it while the creator is still choosing, not after everyone signed.
    if (known && change < 0) {
      const needs = [`its ${formatDash(amount)} share`]
      if (feeShare > 0) needs.push(`the ${formatDash(feeShare)} fee share`)
      if (chargeEntryFee) needs.push(`the ${formatDash(entryFee)} entry fee`)
      problems.push(`Share ${i + 1} is ${formatDash(-change)} short of ${needs.length === 1 ? needs[0] : `${needs.slice(0, -1).join(', ')} and ${needs[needs.length - 1]}`}`)
    } else if (change > 0 && change >= DUST_THRESHOLD) outputs.push(new Output(BigInt(change), toScript(member.changeAddress)))
    else if (change > 0) problems.push(`dust-change-dropped:${member.id}/${change}`)
    ledger.push({
      joinId: member.id,
      inputTotal: known ? memberTotal : null,
      feeShare,
      entryFee: chargeEntryFee ? entryFee : 0,
      // What actually leaves as an output: a dust remainder is dropped, never returned
      change: !known ? null : change >= DUST_THRESHOLD ? change : change < 0 ? change : 0
    })
  }

  if (payer === 'creator') {
    if (feeInputs.length === 0) problems.push('The creator fee input is missing')
    let feeTotal = 0
    for (const op of feeInputs) {
      const value = inputValues.get(outpointKey(op))
      if (value != null) feeTotal += Number(value)
      else problems.push(`missing-fee-input-value:${outpointKey(op)}`)
    }
    const change = feeTotal - fee
    if (change < 0) {
      problems.push(`The creator fee inputs cover ${feeTotal} of ${fee} duffs`)
    } else if (change > 0 && change >= DUST_THRESHOLD) {
      if (feeChangeAddress == null || feeChangeAddress === '') problems.push('The creator fee inputs leave change; enter a change address')
      else outputs.push(new Output(BigInt(change), toScript(feeChangeAddress)))
    }
    // Change below dust is dropped; the transaction then pays a few duffs more than pool.fee.
  } else if (feeInputs.length > 0) {
    problems.push('Fee inputs are only used when the creator pays the registration fee')
  }

  const tx = new Transaction(inputs, outputs, 0, 3, TransactionType.TRANSACTION_NORMAL)
  return { hex: tx.hex(), tx, problems, members: ledger }
}

// ---- registration tx ----

export interface RegistrationTx {
  fundingHex: string; unsignedHex: string; consentHash: string
  collateralIndex: number; members: RegistrationMemberData[]; tx: Transaction; problems: string[]
  feeInputs: Outpoint[]; feeChangeAddress?: string
}
export interface RegistrationMemberData extends FundingMember { shareIndex: number; inputCount: number }

function parseService (service: string): ExtNetInfo {
  const net = new ExtNetInfo()
  if (!service) return net
  const [host, portStr] = service.split(':')
  const port = Number.parseInt(portStr ?? '19999', 10)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) net.entries.set(0, [{ type: 0, network: 1, address: host, port }])
  return net
}

export function buildRegistration (
  pool: Pool,
  members: Join[],
  inputValues: Map<string, Duffs | null>,
  feeInputs: Outpoint[] = [],
  feeChangeAddress?: string
): RegistrationTx {
  const funding = buildFundingTx(pool, members, inputValues, feeInputs, feeChangeAddress)
  const problems = [...funding.problems]
  const tx = funding.tx

  const collateralIndex = tx.outputs.length
  tx.outputs.push(new Output(COLLATERAL_DUFFS, Script.fromHex(SHARED_COLLATERAL_SCRIPT)))
  tx.type = TransactionType.TRANSACTION_PROVIDER_REGISTER

  const shares = members.map(m => new CollateralShare(BigInt(m.amount), toScript(m.refundAddress), m.rewardAddress == null ? new Script() : toScript(m.rewardAddress), ownerHex(m.ownerAddress)))

  // Use ExtraPayload.ProRegTX constructor — it's a value, not a namespace
  const ProRegTX = (ExtraPayload as any).ProRegTX as new (...args: any[]) => any

  const payload = new ProRegTX(
    // A shared registration has an internal collateral and no owner key: the share table replaces it
    // (CProRegTx::IsTriviallyValid rejects a non-null collateral hash or owner key for shared regs).
    // The outpoint's `n` is the *output index* of the collateral: Core's standardness exemption for the
    // nonstandard DSHC script only fires when `collateralOutpoint.n == i` (policy.cpp).
    3, 0, 0, new OutPoint('00'.repeat(32), collateralIndex), undefined as any, undefined as any,
    '00'.repeat(20),
    pool.operatorPubKey,
    ownerHex(pool.votingAddress),
    pool.operatorReward ?? 0,
    new Script(),
    inputsHashOf(tx),
    undefined, undefined, undefined, '',
    { netInfo: parseService(pool.service ?? ''), payouts: [], shares, joinSigs: shares.map(() => ZERO_SIG), earlyPeriodBlocks: pool.earlyPeriodBlocks, earlyPenalty: BigInt(pool.earlyPenalty) }
  )
  ;(tx as any).extraPayload = payload

  const hash = tx.consentHash()
  return {
    fundingHex: funding.hex, unsignedHex: tx.hex(), consentHash: hash,
    collateralIndex, tx,
    members: funding.members.map((member, i) => ({
      ...member,
      shareIndex: i,
      inputCount: members[i].inputs.length
    })),
    problems, feeInputs, feeChangeAddress
  }
}

// ---- signatures ----

/** Consents are stored base64; the payload serializes join signatures as hex */
function signatureToHex (signature: string): string {
  return /^[0-9a-fA-F]{130}$/.test(signature) ? signature.toLowerCase() : toHex(base64.decode(signature))
}

export function withJoinSignatures (reg: RegistrationTx, signatures: string[]): string {
  const ext = ((reg.tx as any).extraPayload?.joinSigs as string[] | undefined)
  if (ext) ext.splice(0, ext.length, ...signatures.map(signatureToHex))
  return reg.tx.hex()
}

/**
 * A wallet may sign every input it controls, not just the member's funding inputs. Those extra
 * signatures (for example the creator fee input) must not make the member's own result unusable:
 * signatures are per input and every other input is blanked in the digest. Compare the transaction
 * body with all scriptSigs removed, then take only the member's inputs.
 */
function withoutScriptSigs (hex: string): string {
  const tx = Transaction.fromHex(hex)
  for (const input of tx.inputs) input.scriptSig = new Script()
  return tx.hex()
}

export function extractScriptSigs (joinedHex: string, members: Join[], shareIndex: number, signedHex: string): string[] | null {
  try {
    const signed = Transaction.fromHex(signedHex)
    const joined = Transaction.fromHex(joinedHex)
    if (joined.inputs.length !== signed.inputs.length) return null
    if (withoutScriptSigs(joinedHex) !== withoutScriptSigs(signedHex)) return null

    const offset = members.slice(0, shareIndex).reduce((s, m) => s + m.inputs.length, 0)
    const count = members[shareIndex]?.inputs.length ?? 0
    const scriptSigs = Array.from({ length: count }, (_, k) => signed.inputs[offset + k]?.scriptSig.hex() ?? '')
    return scriptSigs.some(s => s === '') ? null : scriptSigs
  } catch { return null }
}

/**
 * Core returns the consent digest as a uint256 and signs `hash.begin()` — the raw bytes. The hex we
 * display (and that Core prints as `consentHash`) is that digest reversed, so a signature must be
 * made and checked over the reversed bytes, not over the displayed value.
 */
export function rawDigest (displayHash: string): string {
  return toHex(Uint8Array.from(fromHex(displayHash)).reverse())
}

export function verifyConsent (reg: RegistrationTx, members: Join[], shareIndex: number, signatureBase64: string): boolean {
  const member = members[shareIndex]
  if (member == null) return false
  try {
    return verifyCompact(rawDigest(reg.consentHash), toHex(base64.decode(signatureBase64)), ownerHex(member.ownerAddress))
  } catch { return false }
}

/** Legacy SIGHASH_ALL preimage: the tx with every scriptSig blanked except this one, plus the hashtype. */
export function legacySighash (tx: Transaction, inputIndex: number, prevoutScript: string): Uint8Array {
  const copy = Transaction.fromHex(tx.hex())
  for (const input of copy.inputs) input.scriptSig = new Script()
  copy.inputs[inputIndex].scriptSig = Script.fromHex(prevoutScript)
  return doubleSHA256(concatBytes(fromHex(copy.hex()), Uint8Array.of(1, 0, 0, 0)))
}

/** P2PKH scriptSig pushes: <sig with hashtype byte> <pubkey> */
function parseP2pkhScriptSig (scriptSig: string): { signature: Uint8Array, publicKey: Uint8Array } | null {
  try {
    const bytes = fromHex(scriptSig)
    const sigLength = bytes[0]
    if (sigLength < 9 || sigLength > 73) return null
    const signature = bytes.slice(1, 1 + sigLength)
    const pubLength = bytes[1 + sigLength]
    if (pubLength !== 33 && pubLength !== 65) return null
    return { signature, publicKey: bytes.slice(2 + sigLength, 2 + sigLength + pubLength) }
  } catch { return null }
}

function hash160 (bytes: Uint8Array): string {
  return toHex(ripemd160(sha256(bytes)))
}

function verifyInputSignatures (tx: Transaction, inputs: Outpoint[], offset: number, scriptSigs: string[], prevouts: Map<string, Prevout | null>): boolean {
  if (scriptSigs.length !== inputs.length) return false
  for (let k = 0; k < inputs.length; k++) {
    const prevout = prevouts.get(outpointKey(inputs[k]))
    if (prevout == null) return false
    if (!/^76a914[a-fA-F0-9]{40}88ac$/.test(prevout.script)) return false // P2PKH only
    const parsed = parseP2pkhScriptSig(scriptSigs[k])
    if (parsed == null) return false
    if (hash160(parsed.publicKey) !== prevout.script.slice(6, 46)) return false
    const signature = secp256k1.Signature.fromBytes(parsed.signature.slice(0, -1), 'der').toBytes('compact')
    const digest = legacySighash(tx, offset + k, prevout.script)
    // prehash: false — the digest is already double-SHA256, and plain verify() would hash it again
    if (!secp256k1.verify(signature, digest, parsed.publicKey, { prehash: false })) return false
  }
  return true
}

export function verifyScriptSigs (joinedHex: string, members: Join[], shareIndex: number, scriptSigs: string[], prevouts: Map<string, Prevout | null>): boolean {
  const member = members[shareIndex]
  if (member == null) return false
  try {
    const tx = Transaction.fromHex(joinedHex)
    const offset = members.slice(0, shareIndex).reduce((s, m) => s + m.inputs.length, 0)
    return verifyInputSignatures(tx, member.inputs, offset, scriptSigs, prevouts)
  } catch { return false }
}

export function verifyFeeScriptSigs (joinedHex: string, members: Join[], feeInputs: Outpoint[], scriptSigs: string[], prevouts: Map<string, Prevout | null>): boolean {
  if (feeInputs.length === 0) return false
  try {
    const tx = Transaction.fromHex(joinedHex)
    const offset = members.reduce((s, m) => s + m.inputs.length, 0)
    return verifyInputSignatures(tx, feeInputs, offset, scriptSigs, prevouts)
  } catch { return false }
}

export function extractFeeScriptSigs (joinedHex: string, members: Join[], feeInputs: Outpoint[], signedHex: string): string[] | null {
  try {
    const joined = Transaction.fromHex(joinedHex)
    const signed = Transaction.fromHex(signedHex)
    if (joined.inputs.length !== signed.inputs.length || feeInputs.length === 0) return null
    if (withoutScriptSigs(joinedHex) !== withoutScriptSigs(signedHex)) return null
    const offset = members.reduce((s, m) => s + m.inputs.length, 0)
    const scriptSigs = feeInputs.map((_, k) => signed.inputs[offset + k]?.scriptSig.hex() ?? '')
    return scriptSigs.some(s => s === '') ? null : scriptSigs
  } catch { return null }
}

export function combine (reg: RegistrationTx, signatures: string[], scriptSigs: string[][], feeScriptSigs: string[] = []): { hex: string, txid: string } {
  const joined = withJoinSignatures(reg, signatures)
  const tx = Transaction.fromHex(joined)
  let index = 0
  for (const memberSigs of scriptSigs) {
    for (const scriptSig of memberSigs) {
      if (index >= tx.inputs.length) break
      tx.inputs[index++].scriptSig = Script.fromHex(scriptSig)
    }
  }
  for (const scriptSig of feeScriptSigs) {
    if (index >= tx.inputs.length) break
    tx.inputs[index++].scriptSig = Script.fromHex(scriptSig)
  }
  return { hex: tx.hex(), txid: tx.hash() }
}