import { describe, expect, it } from 'vitest'
import type { DashscanProposal } from '../data/dashscan'
import { orderProposals, proposalLabel, proposalPhase } from './proposals'

const NOW = 1_764_000_000

function proposal (hash: string, name: string, startEpoch: number, endEpoch: number): DashscanProposal {
  return {
    hash,
    name,
    paymentAddress: 'yPq8pejXNEF482tfDiPS3SE1v4NgVzSu8U',
    paymentAmount: 50_000_000_000,
    startEpoch,
    endEpoch,
    yesCount: 12,
    noCount: 3,
    abstainCount: 2,
    absoluteYesCount: 9,
    enoughVotes: true
  }
}

const openSoon = proposal('a'.repeat(64), 'Open soon', NOW - 100, NOW + 1_000)
const openLate = proposal('b'.repeat(64), 'Open late', NOW - 100, NOW + 9_000)
const upcoming = proposal('c'.repeat(64), 'Not started', NOW + 500, NOW + 5_000)
const endedOld = proposal('d'.repeat(64), 'Ended long ago', NOW - 9_000, NOW - 8_000)
const endedRecent = proposal('e'.repeat(64), 'Ended recently', NOW - 500, NOW - 100)

describe('proposalPhase', () => {
  it('reads the window from unix seconds', () => {
    expect(proposalPhase(NOW - 100, NOW + 100, NOW)).toBe('open')
    expect(proposalPhase(NOW + 100, NOW + 200, NOW)).toBe('upcoming')
    expect(proposalPhase(NOW - 200, NOW - 100, NOW)).toBe('ended')
  })
})

describe('orderProposals', () => {
  it('puts open proposals first with the soonest deadline leading', () => {
    expect(orderProposals([endedRecent, openLate, openSoon, upcoming, endedOld], NOW).map(p => p.name))
      .toEqual(['Open soon', 'Open late', 'Not started', 'Ended recently', 'Ended long ago'])
  })
})

describe('proposalLabel', () => {
  it('uses the name, falling back to the hash prefix when the index has none', () => {
    expect(proposalLabel({ hash: 'f'.repeat(64), name: 'Dash Treasury' })).toBe('Dash Treasury')
    expect(proposalLabel({ hash: 'f'.repeat(64), name: '   ' })).toBe('Proposal ffffffff…')
  })
})