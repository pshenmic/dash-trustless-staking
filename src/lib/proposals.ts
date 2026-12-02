import type { DashscanProposal } from '../data/dashscan'

/*
 * Proposal ordering and lifecycle for the vote picker. Pure, so the list reads the same everywhere:
 * what can be voted on now first, then what already closed, soonest deadline leading.
 */

export type ProposalPhase = 'upcoming' | 'open' | 'ended'

/** Unix seconds, the unit the index reports epochs in */
export function proposalPhase (startEpoch: number, endEpoch: number, nowSeconds: number): ProposalPhase {
  if (nowSeconds < startEpoch) return 'upcoming'
  if (nowSeconds > endEpoch) return 'ended'
  return 'open'
}

const RANK: Record<ProposalPhase, number> = { open: 0, upcoming: 1, ended: 2 }

/**
 * Open proposals first, soonest deadline leading; then upcoming ones; then closed ones, most recently
 * closed first — the list answers "what can I vote on" before "what did I miss".
 */
export function orderProposals (rows: DashscanProposal[], nowSeconds: number): DashscanProposal[] {
  return [...rows].sort((a, b) => {
    const left = RANK[proposalPhase(a.startEpoch, a.endEpoch, nowSeconds)]
    const right = RANK[proposalPhase(b.startEpoch, b.endEpoch, nowSeconds)]
    if (left !== right) return left - right
    return left === 2 ? b.endEpoch - a.endEpoch : a.endEpoch - b.endEpoch
  })
}

/** A proposal as a human reads it — the name when the index has one, the hash prefix otherwise */
export function proposalLabel (proposal: Pick<DashscanProposal, 'hash' | 'name'>): string {
  const name = (proposal.name ?? '').trim()
  return name === '' ? `Proposal ${proposal.hash.slice(0, 8)}…` : name
}