import type { PoolState } from '../../data/queries'
import { formatDash, pluralize } from '../../lib/format'
import type { Join, Pool, PoolMeta, Vote } from '../../lib/types'
import { outcomeLabel } from '../../lib/voting'

export interface PoolEvent {
  /** Milliseconds since the epoch, or null for chain state that has no single moment */
  at: number | null
  who?: string
  text: string
  tone?: 'brand' | 'mint' | 'red'
}

/**
 * Choices recorded this close together, by one member, are one round: they were published from a
 * single sitting. The feed carries one line per round so a member who records choices on every open
 * proposal does not bury the chat under one line per proposal.
 */
const VOTE_ROUND_MS = 5 * 60_000

function roundText (round: Vote[]): string {
  const [first] = round
  if (round.length === 1) return `recorded ${outcomeLabel(first.outcome)} on proposal ${first.proposalHash.slice(0, 8)}…`
  const proposals = new Set(round.map(v => v.proposalHash)).size
  const count = (outcome: Vote['outcome']): number => round.filter(v => v.outcome === outcome).length
  if (count(first.outcome) === round.length) return `recorded ${outcomeLabel(first.outcome)} on ${pluralize(proposals, 'proposal')}`
  const parts = [
    count(1) === 0 ? null : `${count(1)} yes`,
    count(2) === 0 ? null : `${count(2)} no`,
    count(3) === 0 ? null : `${count(3)} abstain`
  ].filter(part => part != null)
  return `recorded choices on ${pluralize(proposals, 'proposal')} — ${parts.join(' · ')}`
}

/**
 * Member vote choices as feed events. Members only (anyone can publish a vote naming any pool).
 * Choices from one sitting are one line; a pause, or a second choice on a proposal already in the
 * round, ends the round — a changed mind is its own act and keeps its own line, superseded or not.
 */
export function voteEvents (votes: Vote[], members: Join[]): PoolEvent[] {
  const memberIds = new Set(members.map(m => m.ownerId))
  const byMember = new Map<string, Vote[]>()
  for (const vote of votes) {
    if (!memberIds.has(vote.ownerId)) continue
    const list = byMember.get(vote.ownerId) ?? []
    list.push(vote)
    byMember.set(vote.ownerId, list)
  }

  const events: PoolEvent[] = []
  for (const [ownerId, list] of byMember) {
    list.sort((a, b) => a.createdAt - b.createdAt)
    let round: Vote[] = []
    const flush = (): void => {
      if (round.length === 0) return
      // The line sits where the round finished, so it reads after the choices it summarises
      events.push({ at: round[round.length - 1].createdAt, who: ownerId, text: roundText(round), tone: 'mint' })
      round = []
    }
    for (const vote of list) {
      const previous = round[round.length - 1]
      const repeated = round.some(v => v.proposalHash === vote.proposalHash)
      if (previous != null && (repeated || vote.createdAt - previous.createdAt > VOTE_ROUND_MS)) flush()
      round.push(vote)
    }
    flush()
  }
  return events.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
}

/**
 * Metadata changes are display-only, but they belong in the history: a rename is a public act.
 * Each document is compared with the value it replaces — the pool document's own fields for the first
 * one, the previous document after that — so a save that repeats a value adds no line.
 */
export function poolMetaEvents (metas: PoolMeta[], pool: Pick<Pool, 'ownerId' | 'name' | 'description'>): PoolEvent[] {
  const documents = metas
    .filter(meta => meta.ownerId === pool.ownerId)
    .sort((a, b) => a.createdAt - b.createdAt)
  const events: PoolEvent[] = []
  let name = pool.name ?? ''
  let description = pool.description ?? ''
  for (const meta of documents) {
    const at = meta.createdAt
    const who = meta.ownerId
    // A document without a field falls back to the pool document, so a partial revision can remove one
    const nextName = meta.name ?? pool.name ?? ''
    if (nextName !== name) {
      events.push({ at, who, text: nextName === '' ? 'removed the pool title' : `renamed the pool to “${nextName}”`, tone: 'brand' })
      name = nextName
    }
    const nextDescription = meta.description ?? pool.description ?? ''
    if (nextDescription !== description) {
      events.push({ at, who, text: description === '' ? 'added a pool description' : nextDescription === '' ? 'removed the pool description' : 'updated the pool description', tone: 'brand' })
      description = nextDescription
    }
  }
  return events
}

/**
 * The pool's lifecycle events, in the order they happened. The registration carries its block's
 * header time; a dissolution is inferred from absence, so it has no single moment and reads last.
 */
/** First document reads "took a … share", later ones from the same identity read as an update */
function joinEvents (joins: Join[]): PoolEvent[] {
  const seen = new Set<string>()
  return joins.map(join => {
    const first = !seen.has(join.ownerId)
    seen.add(join.ownerId)
    return {
      at: join.createdAt,
      who: join.ownerId,
      text: first ? `took a ${formatDash(join.amount)} share` : `updated their share to ${formatDash(join.amount)}`
    }
  })
}

/**
 * One line per lock document: publishing a re-lock is an act too, and the superseded round stays in
 * the history. Only the active (newest) lock still describes the pool, so only it carries the count.
 */
function lockEvents (state: PoolState): PoolEvent[] {
  const locks = state.locks ?? (state.lock == null ? [] : [state.lock])
  return locks.map((lock, index) => ({
    at: lock.createdAt,
    who: lock.ownerId,
    text: index === locks.length - 1
      ? `${index === 0 ? 'locked' : 're-locked'} the pool with ${state.members.length} members`
      : 'locked the pool',
    tone: 'brand' as const
  }))
}

/**
 * One line per release the owner published: withdrawing a lock is an act, and it is what lets members
 * replace their shares before the next lock.
 */
function releaseEvents (state: PoolState): PoolEvent[] {
  return (state.releases ?? []).map(release => ({
    at: release.createdAt,
    who: release.ownerId,
    text: 'released the pool so shares can be replaced',
    tone: 'brand' as const
  }))
}

export function poolEvents (state: PoolState, metas: PoolMeta[] = []): PoolEvent[] {
  const documents: PoolEvent[] = [
    { at: state.pool.createdAt, who: state.pool.ownerId, text: 'created the pool', tone: 'brand' },
    // Every join document is an event: a top-up replaces the member's earlier join but must not erase it
    ...joinEvents(state.allJoins),
    // One line per lock: publishing a re-lock is an act too, and the earlier round stays in the history
    ...lockEvents(state),
    ...releaseEvents(state),
    ...state.members.flatMap(m => [
      ...(m.consent == null ? [] : [{ at: m.consent.createdAt, who: m.join.ownerId, text: 'signed their consent' }]),
      ...(m.funding == null ? [] : [{ at: m.funding.createdAt, who: m.join.ownerId, text: 'signed their coins' }])
    ]),
    // The creator's fee is a pool-level feeFunding document, not one of the members' fundings
    ...(state.feeFunding == null ? [] : [{ at: state.feeFunding.createdAt, who: state.pool.ownerId, text: `signed the ${formatDash(state.pool.fee)} registration fee` }]),
    // The history starts from the pool document, not the enriched pool: its fields are already the
    // newest metadata, which would make every revision look like a no-op
    ...poolMetaEvents(metas, { ownerId: state.pool.ownerId, name: state.pool.documentName, description: state.pool.documentDescription })
  ]

  const chain: PoolEvent[] = []
  if (state.regTx != null) {
    chain.push(state.regTx.height == null
      ? { at: null, text: 'Registration broadcast, waiting for a block' }
      : { at: state.registeredAt, text: `Registered on chain at block ${state.regTx.height.toLocaleString('en-US')}`, tone: 'mint' })
  }
  // Status is a state, not an act. ERROR and REGISTERED add no line: the panel explains them, and an
  // activity row nobody caused reads as an action that never happened. Dissolution is different — it
  // moved every member's coins, so it stays.
  if (state.status === 'DISSOLVED') chain.push({ at: null, text: 'Masternode dissolved', tone: 'red' })

  return [...documents, ...chain]
}