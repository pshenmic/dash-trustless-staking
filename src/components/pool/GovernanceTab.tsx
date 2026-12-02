import { Input } from 'dash-ui-kit/react'
import { useState, type ReactNode } from 'react'
import { backend } from '../../data'
import { createTestVotes } from '../../data/mock/mockBackend'
import type { PoolState } from '../../data/queries'
import { useProposalSentiment, useProposals, useVotes, useWrite } from '../../hooks/data'
import { HOSTING_VOTING_ADDRESS } from '../../hosting'
import { blocksToDuration, formatDash, relativeTime } from '../../lib/format'
import { useNetwork } from '../../lib/network'
import type { Join, Vote, VoteOutcome } from '../../lib/types'
import type { DashscanProposal } from '../../data/dashscan'
import { cycleLocked, isProposalHash, latestMemberChoices, lockHeight, tally } from '../../lib/voting'
import { orderProposals, proposalLabel, proposalPhase, type ProposalPhase } from '../../lib/proposals'
import { useWallet } from '../../wallet/WalletContext'
import { IdentityChip } from '../bits'
import { Button } from '../Button'
import { NetworkPanel } from '../governance/NetworkPanel'
import { SentimentView } from '../governance/SentimentView'
import { errorMessage, useToast } from '../Toast'
import { Chip, cn, EmptyState, IdentifierValue, Loading } from '../ui'
import { poolRole } from './role'

const OUTCOMES: Array<{ value: VoteOutcome, label: string }> = [
  { value: 1, label: 'YES' },
  { value: 2, label: 'NO' },
  { value: 3, label: 'ABSTAIN' }
]
const outcomeLabel = (outcome: VoteOutcome | null | undefined): string =>
  outcome == null ? 'No choice' : OUTCOMES.find(o => o.value === outcome)?.label ?? 'No choice'

export function GovernanceTab ({ state }: { state: PoolState }): ReactNode {
  const { data, isLoading, error } = useVotes(state.pool.id, state.pool.votingAddress === HOSTING_VOTING_ADDRESS)
  const { data: proposals } = useProposals()
  const { activeIdentity } = useWallet()
  const { network } = useNetwork()
  const role = poolRole(state, activeIdentity)
  const members = state.members.map(m => m.join)
  const latest = latestMemberChoices(data ?? [], members)
  const byProposal = new Map<string, Vote[]>()
  for (const v of latest) {
    const list = byProposal.get(v.proposalHash) ?? []
    list.push(v)
    byProposal.set(v.proposalHash, list)
  }
  const totalStake = members.reduce((s, j) => s + j.amount, 0)
  const locked = cycleLocked(state.height, network)
  const lock = lockHeight(state.height, network)
  const testVotes = useWrite(async () => createTestVotes(state.pool.id))

  // A custom voting address means the key is held outside the voting service: no shared voting
  if (state.pool.votingAddress !== HOSTING_VOTING_ADDRESS) {
    return (
      <div className='flex flex-col gap-4'>
        <EmptyState title='This pool can’t participate in shared voting'>
          A custom voting address is set, so its key is held outside the voting service and member choices can’t be cast as the pool’s vote.
        </EmptyState>
        <IdentifierValue value={state.pool.votingAddress} label='Voting address' />
      </div>
    )
  }

  if (isLoading) return <Loading />
  if (error != null) return <EmptyState title='Could not load votes'>{String(error)}</EmptyState>

  return (
    <div className='flex flex-col gap-6'>
      {backend.mode === 'mock' && (
        <div className='self-start'>
          <Button size='sm' colorScheme='mint' disabled={testVotes.isPending} onClick={() => testVotes.mutate(undefined)}>
            {testVotes.isPending ? 'Adding…' : 'Add test votes'}
          </Button>
        </div>
      )}
      {role.myMember != null && <VoteForm poolId={state.pool.id} latest={latest} proposals={proposals} members={members} />}

      {byProposal.size === 0 && (
        <EmptyState title='No choices yet'>Pick a proposal from the list above, or paste its hash — proposals are found by the choices members record.</EmptyState>
      )}

      {[...byProposal.entries()].map(([hash, choices]) => {
        const result = tally(choices, members)
        const votedStake = choices.reduce((s, c) => s + (members.find(j => j.ownerId === c.ownerId)?.amount ?? 0), 0)
        return (
          <section key={hash} className='flex flex-col gap-3 rounded-2xl bg-surface-2 p-4'>
            <h3 className='text-small font-bold'>
              {proposals?.find(p => p.hash.toLowerCase() === hash) != null
                ? proposalLabel(proposals.find(p => p.hash.toLowerCase() === hash)!)
                : 'Proposal'}
            </h3>
            <IdentifierValue value={hash} label='Proposal' />
            <ul className='flex flex-col gap-2'>
              {members.map(j => {
                const choice = choices.find(c => c.ownerId === j.ownerId)
                return (
                  <li key={j.id} className='flex flex-wrap items-center justify-between gap-2 text-small'>
                    <IdentityChip id={j.ownerId} size='sm' />
                    <span className='flex items-center gap-3'>
                      <span className='font-bold'>{outcomeLabel(choice?.outcome)}</span>
                      <span className='text-muted'>{formatDash(j.amount)}</span>
                    </span>
                  </li>
                )
              })}
            </ul>
            <div className='flex flex-wrap items-center gap-x-4 gap-y-1 text-tag text-muted'>
              <span>Pool choice: <strong className='text-fg'>{result == null ? '—' : outcomeLabel(result)}</strong></span>
              <span>Participation: {formatDash(votedStake)} / {formatDash(totalStake)}</span>
            </div>
            <NetworkPanel proposalHash={hash} excludePoolId={state.pool.id} />
            {locked
              ? <p className='text-tag text-muted'>This cycle is locked — new choices count toward the next superblock.</p>
              : <p className='text-tag text-muted'>Choices lock at block {lock} ({blocksToDuration(lock - state.height)}).</p>}
          </section>
        )
      })}

      <p className='text-tag text-muted'>Choices are recorded on Platform, not on Dash Core. The latest choice per member counts, weighted by stake; an exact tie abstains. The operator service that casts the pool’s vote is not live yet.</p>
    </div>
  )
}

/** What the other hosted pools already decided — shown while choosing, not only after voting */
function OtherPoolsLean ({ proposalHash }: { proposalHash: string }): ReactNode {
  const { data, isLoading, error, dataUpdatedAt } = useProposalSentiment(proposalHash)
  return (
    <div className='flex flex-col gap-2 rounded-xl bg-surface-2 p-3'>
      <span className='text-small font-bold'>How other pools lean</span>
      {isLoading
        ? <span className='text-tag text-muted'>Loading choices…</span>
        : error != null
          ? <span className='text-tag text-muted'>Could not load the votes: {errorMessage(error)}</span>
          : data == null ? null : <SentimentView sentiment={data} />}
      {data != null && dataUpdatedAt > 0 && (
        <span className='text-tag text-muted'>as of {new Date(dataUpdatedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</span>
      )}
    </div>
  )
}

function phaseLabel (proposal: DashscanProposal, phase: ProposalPhase): string {
  if (phase === 'open') return `open · ends ${relativeTime(proposal.endEpoch * 1000)}`
  if (phase === 'upcoming') return `opens ${relativeTime(proposal.startEpoch * 1000)}`
  return `closed · ended ${relativeTime(proposal.endEpoch * 1000)}`
}

function VoteForm ({ poolId, latest, proposals, members }: {
  poolId: string
  latest: Vote[]
  proposals: DashscanProposal[] | null | undefined
  members: Join[]
}): ReactNode {
  const { activeIdentity } = useWallet()
  const { notify } = useToast()
  const [hash, setHash] = useState('')
  const [picked, setPicked] = useState<VoteOutcome | null>(null)
  const [group, setGroup] = useState<'all' | 'pool'>('all')
  const normalized = hash.trim().toLowerCase()
  const valid = isProposalHash(normalized)
  const indexRead = proposals != null
  const proposal = valid ? (proposals ?? []).find(p => p.hash.toLowerCase() === normalized) ?? null : null
  const nowSeconds = Math.floor(Date.now() / 1000)
  const phase = proposal == null ? null : proposalPhase(proposal.startEpoch, proposal.endEpoch, nowSeconds)
  const mine = valid ? latest.find(v => v.ownerId === activeIdentity && v.proposalHash === normalized) ?? null : null
  const outcome = picked ?? mine?.outcome ?? null
  // The index is the only list of proposals: when it answers and does not know this hash, the hash is wrong
  const unknown = valid && indexRead && proposal == null

  const poolHashes = new Set(latest.map(v => v.proposalHash))
  const ordered = proposals == null ? [] : orderProposals(proposals, nowSeconds)
  const listed = group === 'pool' ? ordered.filter(p => poolHashes.has(p.hash.toLowerCase())) : ordered

  const submit = useWrite(async () => {
    if (activeIdentity == null) throw new Error('Connect your identity first')
    if (outcome == null) throw new Error('Pick a choice first')
    return await backend.platform.createVote(activeIdentity, { poolId, proposalHash: normalized, outcome })
  })

  const choose = (next: string): void => {
    setHash(next)
    setPicked(null)
  }

  return (
    <div className='flex flex-col gap-3 rounded-2xl border border-line/70 p-4'>
      <span className='text-small font-bold'>Record your choice</span>

      {indexRead && proposals.length > 0 && (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            <Chip active={group === 'all'} onClick={() => setGroup('all')}>All proposals · {ordered.length}</Chip>
            <Chip active={group === 'pool'} onClick={() => setGroup('pool')}>
              Voted by this pool · {ordered.filter(p => poolHashes.has(p.hash.toLowerCase())).length}
            </Chip>
          </div>
          <ul className='flex max-h-56 flex-col overflow-y-auto rounded-xl border border-line/60'>
            {listed.map(candidate => {
              const candidatePhase = proposalPhase(candidate.startEpoch, candidate.endEpoch, nowSeconds)
              const selected = candidate.hash.toLowerCase() === normalized
              // Where this pool already stands: its members' latest choices, weighted by stake
              const poolChoices = latest.filter(vote => vote.proposalHash === candidate.hash.toLowerCase())
              const poolOutcome = poolChoices.length === 0 ? null : tally(poolChoices, members)
              return (
                <li key={candidate.hash}>
                  <button
                    type='button'
                    onClick={() => choose(candidate.hash)}
                    aria-pressed={selected}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors',
                      selected ? 'bg-brand-soft' : 'hover:bg-surface-2'
                    )}
                  >
                    <span className='flex min-w-0 flex-col gap-0.5'>
                      <span className='w-full truncate text-small font-semibold'>{proposalLabel(candidate)}</span>
                      <span className='text-tag text-muted'>
                        {candidate.hash.slice(0, 8)}… · {phaseLabel(candidate, candidatePhase)}
                      </span>
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-full px-2 py-0.5 text-tag font-bold',
                        poolOutcome == null ? 'bg-surface text-muted' : 'bg-surface-2 text-fg'
                      )}
                      title={poolOutcome == null ? 'No member of this pool has chosen on this proposal' : 'This pool’s current stake-weighted outcome'}
                    >
                      {poolOutcome == null ? 'No pool choice' : `Pool ${outcomeLabel(poolOutcome)}`}
                    </span>
                  </button>
                </li>
              )
            })}
            {listed.length === 0 && (
              <li className='px-3 py-3 text-small text-muted'>
                {group === 'pool' ? 'This pool has not voted on any of the listed proposals.' : 'The index lists no proposals.'}
              </li>
            )}
          </ul>
        </>
      )}

      {proposals === null && (
        <span className='text-tag text-muted'>
          Dashscan could not be read, so proposal names and the hash check are unavailable. A choice can still be
          recorded — the operator validates the proposal before it is cast.
        </span>
      )}

      <Input
        id='vote-proposal'
        value={hash}
        onChange={e => { setHash(e.target.value); setPicked(null) }}
        placeholder='Proposal hash (64 hex characters), or pick one above'
        spellCheck={false}
        aria-label='Proposal hash'
      />
      {normalized !== '' && !valid && <span className='text-tag text-red-ink'>A proposal hash is exactly 64 hex characters.</span>}
      {unknown && (
        <span className='text-tag text-red-ink'>
          The index does not know this proposal hash. Check it — a proposal created moments ago may not be listed yet.
        </span>
      )}

      {proposal != null && <OtherPoolsLean proposalHash={proposal.hash} />}

      {proposal != null && (
        <div className='flex flex-col gap-1'>
          <span className='text-small font-bold'>{proposalLabel(proposal)}</span>
          <span className='text-tag text-muted'>
            {proposal.yesCount} yes · {proposal.noCount} no · {proposal.abstainCount} abstain (network) · {phaseLabel(proposal, phase!)}
          </span>
          {phase === 'ended' && (
            <span className='text-tag text-orange-ink'>Voting on this proposal has closed; a new choice is unlikely to be counted.</span>
          )}
        </div>
      )}

      <div className='flex gap-2' role='radiogroup' aria-label='Choice'>
        {OUTCOMES.map(o => (
          <button
            key={o.value}
            type='button'
            role='radio'
            aria-checked={outcome === o.value}
            onClick={() => setPicked(o.value)}
            className={cn(
              'rounded-full border px-3 py-1 text-tag font-bold',
              outcome === o.value ? 'border-brand-ink text-brand-ink' : 'border-line text-muted hover:text-fg'
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
      <div className='flex items-center justify-between gap-3'>
        <span className='text-tag text-muted'>
          {mine != null ? `Your current choice: ${outcomeLabel(mine.outcome)}. Publishing again replaces it.` : 'Choices are public and permanent; the latest one counts.'}
        </span>
        <Button
          size='sm'
          colorScheme='brand'
          disabled={!valid || unknown || outcome == null || submit.isPending}
          onClick={() => submit.mutate(undefined, { onSuccess: () => { notify('Choice recorded'); setPicked(null) }, onError: e => notify(errorMessage(e), 'error') })}
        >
          {mine != null ? 'Update choice' : 'Record choice'}
        </Button>
      </div>
    </div>
  )
}
