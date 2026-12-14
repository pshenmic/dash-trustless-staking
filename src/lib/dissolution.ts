import { ExtraPayload, Transaction } from 'dash-core-sdk'
import { network } from '../config'
import { addressToKeyId, addressToScript } from './address.js'
import { toHex } from './bytes.js'
import { verifyCompact } from './compactSignature.js'
import { MAX_DISSOLVE_FEE } from './consensus.js'
import { mulDiv } from './money.js'
import { rawDigest } from './registration.js'
import type { Duffs, Join } from './types.js'

/** Everything needed to check a pasted unilateral dissolution against the pool as it stands */
export interface DissolutionContext {
  proTxHash: string
  collateralIndex: number
  /** The share table in order: amounts, refund scripts and owner keys */
  members: Join[]
  earlyPeriodBlocks: number
  earlyPenalty: Duffs
  registeredHeight: number | null
  height: number
}

export interface DissolutionVerdict {
  ok: boolean
  findings: string[]
}

/** What the member chose in the dialog: the pasted transaction must be the same exit */
export interface DissolutionExpectation {
  actorIndex?: number
  fee?: Duffs
}

/**
 * Checks a ProDisTx built and signed in a wallet: it must spend this masternode's collateral, refund
 * every share in Core's order, keep the fee within the consensus cap, and carry a compact signature by
 * the actor (or by every share owner for a unanimous one) over the dissolve digest.
 *
 * The period is judged at the block the transaction would enter (`height + 1`), as Core does, and the
 * exiting share may pay the fee in either period — after the early period it pays nothing else.
 */
export function verifyDissolution (ctx: DissolutionContext, signedHex: string, expected: DissolutionExpectation = {}): DissolutionVerdict {
  const findings: string[] = []
  let tx: Transaction

  try {
    tx = Transaction.fromHex(signedHex.trim())
  } catch {
    return { ok: false, findings: ['The pasted transaction cannot be parsed'] }
  }

  const payload = tx.extraPayload

  if (!(payload instanceof ExtraPayload.ProDisTx)) {
    return { ok: false, findings: ['That is not a provider dissolution transaction'] }
  }

  if (payload.proTxHash.toLowerCase() !== ctx.proTxHash.toLowerCase()) {
    findings.push('The dissolution is for a different masternode')
  }

  if (payload.actorIndex >= ctx.members.length) {
    findings.push(`The actor index ${payload.actorIndex} is outside the share table`)
  }
  if (expected.actorIndex != null && payload.actorIndex !== expected.actorIndex) {
    findings.push(`The dissolution exits share ${payload.actorIndex + 1}, not your share ${expected.actorIndex + 1}`)
  }

  if (tx.inputs.length !== 1) {
    findings.push(`A dissolution spends one input, this one has ${tx.inputs.length}`)
  } else {
    const [input] = tx.inputs
    if (input.txId.toLowerCase() !== ctx.proTxHash.toLowerCase() || input.vOut !== ctx.collateralIndex) {
      findings.push('The input does not spend this masternode’s collateral output')
    }
    if (input.scriptSig.hex() !== '') {
      findings.push('The input carries a scriptSig; a dissolution authorises through its payload signatures')
    }
  }

  const sigCount = payload.sigs.length
  if (sigCount !== 1 && sigCount !== ctx.members.length) {
    findings.push(`A dissolution carries 1 or ${ctx.members.length} signatures, this one has ${sigCount}`)
  } else {
    // Core signs hash.begin(), so the digest is the raw bytes of the displayed hash
    const digest = rawDigest(tx.dissolveSignHash())
    payload.sigs.forEach((signature, index) => {
      const shareIndex = sigCount === 1 ? payload.actorIndex : index
      const owner = ctx.members[shareIndex]?.ownerAddress
      if (owner == null || !verifyCompact(digest, signature, toHex(addressToKeyId(owner, network)))) {
        findings.push(`Signature ${index + 1} was not made by the share ${shareIndex + 1} owner key`)
      }
    })
  }

  const collateral = ctx.members.reduce((sum, member) => sum + member.amount, 0)
  const paidOut = tx.outputs.reduce((sum, output) => sum + Number(output.satoshis), 0)
  const fee = collateral - paidOut

  if (fee < 0) findings.push(`The outputs exceed the collateral by ${-fee} duffs`)
  if (fee > MAX_DISSOLVE_FEE) findings.push(`The fee ${fee} duffs is above the consensus cap of ${MAX_DISSOLVE_FEE} duffs`)
  if (expected.fee != null && fee !== expected.fee) {
    findings.push(`The dissolution pays ${fee} duffs of fee, not the ${expected.fee} duffs you entered`)
  }

  if (payload.actorIndex >= ctx.members.length) {
    return { ok: false, findings: [...new Set(findings)] }
  }

  const unanimous = sigCount === ctx.members.length
  // Core checks the block the transaction enters, not the tip it was built on
  const early = ctx.registeredHeight != null &&
    ctx.height + 1 - ctx.registeredHeight < ctx.earlyPeriodBlocks
  // A unanimous exit consents to its outputs, and after the early period nothing has to be paid to
  // the others — but Core's validity is monotone: the floor drops to zero while the bonus cap stays
  // at the configured penalty, so an exit that paid the penalty in the early period remains valid.
  const requiredPenalty = unanimous || !early ? 0 : ctx.earlyPenalty
  const feeShare = Math.max(0, fee)

  // Core pays the other shares in share order, then optionally the exiting share last — no other
  // outputs, and a present actor output must be non-zero
  const nonActors = ctx.members.map((_, index) => index).filter(index => index !== payload.actorIndex)
  const nonActorTotal = nonActors.reduce((sum, index) => sum + ctx.members[index].amount, 0)
  if (tx.outputs.length !== nonActors.length && tx.outputs.length !== nonActors.length + 1) {
    findings.push(`A dissolution pays ${nonActors.length} shares in order and optionally the exiting share last, ${tx.outputs.length} outputs found`)
  } else {
    let bonusTotal = 0
    nonActors.forEach((memberIndex, outIndex) => {
      const member = ctx.members[memberIndex]
      const output = tx.outputs[outIndex]
      if (output.script.hex() !== toHex(addressToScript(member.refundAddress, network))) {
        findings.push(`Output ${outIndex + 1} does not pay share ${memberIndex + 1}'s refund address`)
        return
      }
      const bonus = Number(output.satoshis) - member.amount
      bonusTotal += bonus
      const floor = mulDiv(requiredPenalty, member.amount, nonActorTotal)
      if (bonus < floor) {
        findings.push(`Share ${memberIndex + 1} is refunded ${Number(output.satoshis)} duffs, at least ${member.amount + floor} expected`)
      }
    })

    const actor = ctx.members[payload.actorIndex]
    // The fee comes out of the exiting share in either period. A unilateral exit can also leave the
    // others up to the configured penalty at any height (Core drops the floor but keeps the cap), so
    // its worst case is that penalty; a unanimous exit is bounded only by its signatures.
    const actorMinimum = actor.amount - (unanimous ? 0 : ctx.earlyPenalty) - feeShare
    const actorOutput = tx.outputs.length === nonActors.length + 1 ? tx.outputs[tx.outputs.length - 1] : null
    if (actorOutput != null) {
      if (actorOutput.script.hex() !== toHex(addressToScript(actor.refundAddress, network))) {
        findings.push('The last output does not pay the exiting share’s refund address')
      } else if (Number(actorOutput.satoshis) === 0) {
        findings.push('The exiting share’s output is zero; omit the output instead')
      } else if (Number(actorOutput.satoshis) < actorMinimum) {
        findings.push(`Share ${payload.actorIndex + 1} is refunded ${Number(actorOutput.satoshis)} duffs, at least ${actorMinimum} expected`)
      }
    } else if (actorMinimum > 0) {
      findings.push(`The exiting share is paid nothing, at least ${actorMinimum} duffs expected`)
    }

    if (bonusTotal < requiredPenalty) {
      findings.push(`The other shares receive ${bonusTotal} duffs of the ${requiredPenalty} duff penalty`)
    }
    if (!unanimous && bonusTotal > ctx.earlyPenalty) {
      findings.push(`The other shares receive ${bonusTotal} duffs, above the ${ctx.earlyPenalty} duff penalty`)
    }
  }

  return { ok: findings.length === 0, findings: [...new Set(findings)] }
}