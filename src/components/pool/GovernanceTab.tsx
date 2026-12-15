import { useQueryClient } from '@tanstack/react-query'
import { Dialog, Input } from 'dash-ui-kit/react'
import { useState, type ReactNode } from 'react'
import { backend } from '../../data'
import { createTestVotes } from '../../data/mock/mockBackend'
import type { PoolState } from '../../data/queries'
import { useProposalSentiment, useProposals, useVotes, useWrite } from '../../hooks/data'
import { HOSTING_VOTING_ADDRESS } from '../../hosting'
import { blocksToDuration, formatDash, pluralize, relativeTime } from '../../lib/format'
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
        <EmptyState title='No choices yet'>Choose a proposal above, or paste its hash — proposals are found by the choices members record.</EmptyState>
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
  const client = useQueryClient()
  const [hash, setHash] = useState('')
  // Choices picked but not published yet, keyed by proposal hash: one round, one button for all of them
  const [pending, setPending] = useState<Record<string, VoteOutcome>>({})
  const [progress, setProgress] = useState<{ done: number, total: number } | null>(null)
  const [group, setGroup] = useState<'all' | 'pool'>('all')
  // The index is long, so it lives in a dialog; the form keeps only what has been chosen
  const [listOpen, setListOpen] = useState(false)
  const [openHash, setOpenHash] = useState<string | null>(null)
  const normalized = hash.trim().toLowerCase()
  const valid = isProposalHash(normalized)
  const indexRead = proposals != null
  const proposal = valid ? (proposals ?? []).find(p => p.hash.toLowerCase() === normalized) ?? null : null
  const nowSeconds = Math.floor(Date.now() / 1000)
  const phase = proposal == null ? null : proposalPhase(proposal.startEpoch, proposal.endEpoch, nowSeconds)
  const mine = valid ? latest.find(v => v.ownerId === activeIdentity && v.proposalHash === normalized) ?? null : null
  // The index is the only list of proposals: when it answers and does not know this hash, the hash is wrong
  const unknown = valid && indexRead && proposal == null

  const poolHashes = new Set(latest.map(v => v.proposalHash))
  const ordered = proposals == null ? [] : orderProposals(proposals, nowSeconds)
  const listed = group === 'pool' ? ordered.filter(p => poolHashes.has(p.hash.toLowerCase())) : ordered

  const nameOf = (proposalHash: string): string => {
    const named = (proposals ?? []).find(candidate => candidate.hash.toLowerCase() === proposalHash)
    return named == null ? `${proposalHash.slice(0, 8)}…` : proposalLabel(named)
  }
  /** The member's own latest choice — what a pending change replaces */
  const recorded = (proposalHash: string): VoteOutcome | null =>
    latest.find(v => v.ownerId === activeIdentity && v.proposalHash === proposalHash)?.outcome ?? null
  const shown = (proposalHash: string): VoteOutcome | null => pending[proposalHash] ?? recorded(proposalHash)
  const ready = Object.entries(pending).map(([proposalHash, outcome]) => ({ proposalHash, outcome }))

  /** Clicking the value already recorded clears the change instead of publishing a duplicate */
  const setChoice = (proposalHash: string, outcome: VoteOutcome): void => {
    setPending(prev => {
      const next = { ...prev }
      if (recorded(proposalHash) === outcome || next[proposalHash] === outcome) delete next[proposalHash]
      else next[proposalHash] = outcome
      return next
    })
  }

  // Platform takes one document per state transition, so the round goes out one choice after another;
  // a failure leaves the rest pending, so the round can be finished from where it stopped
  const record = useWrite(async (entries: Array<{ proposalHash: string, outcome: VoteOutcome }>) => {
    if (activeIdentity == null) throw new Error('Connect your identity first')
    let done = 0
    for (const entry of entries) {
      setProgress({ done, total: entries.length })
      try {
        await backend.platform.createVote(activeIdentity, { poolId, proposalHash: entry.proposalHash, outcome: entry.outcome })
      } catch (e) {
        if (done > 0) await client.invalidateQueries()
        throw new Error(done === 0
          ? `Nothing was recorded — ${nameOf(entry.proposalHash)}: ${errorMessage(e)}`
          : `${done} of ${entries.length} recorded, then ${nameOf(entry.proposalHash)} failed: ${errorMessage(e)}`)
      }
      done += 1
      setPending(prev => {
        const next = { ...prev }
        delete next[entry.proposalHash]
        return next
      })
    }
    return done
  })

  return (
    <div className='flex flex-col gap-3 rounded-2xl border border-line/70 p-4'>
      <span className='text-small font-bold'>Record your choice</span>

      {indexRead && proposals.length > 0 && (
        <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/60 px-3 py-2'>
          <span className='text-small text-muted'>
            {ready.length > 0 ? `${pluralize(ready.length, 'proposal')} chosen` : 'No proposal chosen yet'}
          </span>
          <Button size='sm' colorScheme='brand' variant='outline' onClick={() => setListOpen(true)}>
            {ready.length > 0 ? 'Change choices' : 'Choose proposals'}
          </Button>
        </div>
      )}

      {ready.length > 0 && (
        <ul className='flex flex-col divide-y divide-line/50 rounded-xl border border-line/60'>
          {ready.map(entry => (
            <li key={entry.proposalHash} className='flex items-center justify-between gap-3 px-3 py-1.5 text-small'>
              <span className='min-w-0 truncate'>{nameOf(entry.proposalHash)}</span>
              <span className={cn('shrink-0 font-bold', OUTCOME_INK[entry.outcome])}>{outcomeLabel(entry.outcome)}</span>
            </li>
          ))}
        </ul>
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
        onChange={e => setHash(e.target.value)}
        placeholder='Proposal hash (64 hex characters)'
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

      {valid && !unknown && (
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-small font-bold'>Your choice</span>
          <OutcomeButtons value={shown(normalized)} onChange={outcome => setChoice(normalized, outcome)} label='Your choice on this proposal' />
          {mine != null && <span className='text-tag text-muted'>Recorded: {outcomeLabel(mine.outcome)}</span>}
        </div>
      )}
      <div className='flex items-center justify-between gap-3'>
        <span className='text-tag text-muted'>
          {ready.length > 0
            ? `${pluralize(ready.length, 'choice')} ready — the wallet asks once per proposal.`
            : 'Choices are public and permanent; the latest one counts.'}
        </span>
        <Button
          size='sm'
          colorScheme='brand'
          disabled={ready.length === 0 || record.isPending}
          onClick={() => record.mutate(ready, {
            onSuccess: count => { notify(`${pluralize(count, 'choice')} recorded`); setProgress(null) },
            onError: e => { notify(errorMessage(e), 'error'); setProgress(null) }
          })}
        >
          {record.isPending && progress != null
            ? `Recording ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
            : ready.length > 1 ? `Record ${ready.length} choices` : 'Record choice'}
        </Button>
      </div>

      <ProposalPicker
        open={listOpen}
        onOpenChange={setListOpen}
        ordered={ordered}
        listed={listed}
        group={group}
        setGroup={setGroup}
        poolHashes={poolHashes}
        nowSeconds={nowSeconds}
        latest={latest}
        members={members}
        shown={shown}
        setChoice={setChoice}
        ready={ready}
        openHash={openHash}
        setOpenHash={setOpenHash}
        onClear={() => setPending({})}
      />
    </div>
  )
}

/** One colour per choice, so a row's state is readable without reading the words */
const OUTCOME_STYLES: Record<VoteOutcome, { active: string, dot: string }> = {
  1: { active: 'border-mint/70 bg-mint-soft text-mint-ink', dot: 'bg-mint' },
  2: { active: 'border-red/40 bg-red-soft text-red-ink', dot: 'bg-red' },
  3: { active: 'border-fg/30 bg-surface-2 text-fg', dot: 'bg-muted' }
}

const PHASE_DOT: Record<ProposalPhase, string> = {
  open: 'bg-mint',
  upcoming: 'bg-brand',
  ended: 'bg-orange'
}

const OUTCOME_INK: Record<VoteOutcome, string> = { 1: 'text-mint-ink', 2: 'text-red-ink', 3: 'text-fg' }

function Chevron ({ className }: { className?: string }): ReactNode {
  return (
    <svg viewBox='0 0 20 20' className={className} aria-hidden fill='none' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round'>
      <path d='M8 5l5 5-5 5' />
    </svg>
  )
}

/** The whole proposal index in a dialog: each row is readable in full, and expanding one adds its tally */
function ProposalPicker ({ open, onOpenChange, ordered, listed, group, setGroup, poolHashes, nowSeconds, latest, members, shown, setChoice, ready, openHash, setOpenHash, onClear }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  ordered: DashscanProposal[]
  listed: DashscanProposal[]
  group: 'all' | 'pool'
  setGroup: (group: 'all' | 'pool') => void
  poolHashes: Set<string>
  nowSeconds: number
  latest: Vote[]
  members: Join[]
  shown: (proposalHash: string) => VoteOutcome | null
  setChoice: (proposalHash: string, outcome: VoteOutcome) => void
  ready: Array<{ proposalHash: string, outcome: VoteOutcome }>
  openHash: string | null
  setOpenHash: (proposalHash: string | null) => void
  onClear: () => void
}): ReactNode {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title='Choose proposals'
      maxWidth='2xl'
      horizontalMargin={12}
      className='max-h-[92dvh] !rounded-3xl dark:!border-line dark:!bg-surface'
    >
      <div className='flex flex-col gap-3'>
        <div className='flex flex-wrap items-center gap-2'>
          <Chip active={group === 'all'} onClick={() => setGroup('all')}>All proposals · {ordered.length}</Chip>
          <Chip active={group === 'pool'} onClick={() => setGroup('pool')}>
            Voted by this pool · {ordered.filter(p => poolHashes.has(p.hash.toLowerCase())).length}
          </Chip>
        </div>
        <p className='text-tag text-muted'>
          Open a proposal to read its full hash, the network tally and how the other pools lean.
        </p>

        <ul className='flex max-h-[58dvh] flex-col gap-1.5 overflow-y-auto overscroll-contain pr-1'>
          {listed.map(candidate => {
            const candidateHash = candidate.hash.toLowerCase()
            const candidatePhase = proposalPhase(candidate.startEpoch, candidate.endEpoch, nowSeconds)
            const expanded = openHash === candidateHash
            // A row you have just changed, not merely one you chose in an earlier round
            const chosen = ready.some(entry => entry.proposalHash === candidateHash)
            // Where this pool already stands: its members' latest choices, weighted by stake
            const poolChoices = latest.filter(vote => vote.proposalHash === candidateHash)
            const poolOutcome = poolChoices.length === 0 ? null : tally(poolChoices, members)
            return (
              <li
                key={candidate.hash}
                className={cn(
                  'rounded-2xl border transition-colors',
                  chosen || expanded ? 'border-brand/50 bg-brand-soft/50' : 'border-line/60 hover:border-line'
                )}
              >
                <div className='flex items-start gap-2 p-3'>
                  <button
                    type='button'
                    onClick={() => setOpenHash(expanded ? null : candidateHash)}
                    aria-expanded={expanded}
                    className='flex min-w-0 flex-1 items-start gap-1.5 text-left'
                  >
                    <Chevron className={cn('mt-0.5 size-4 shrink-0 text-muted transition-transform', expanded && 'rotate-90 text-brand-ink')} />
                    <span className='flex min-w-0 flex-col gap-1'>
                      <span className='text-small leading-5 font-bold break-words'>{proposalLabel(candidate)}</span>
                      <span className='flex flex-wrap items-center gap-x-2 gap-y-1 text-tag text-muted'>
                        <span className='inline-flex items-center gap-1.5'>
                          <span className={cn('size-1.5 rounded-full', PHASE_DOT[candidatePhase])} aria-hidden />
                          {phaseLabel(candidate, candidatePhase)}
                        </span>
                        <span aria-hidden>·</span>
                        <span className='font-mono'>{candidateHash.slice(0, 8)}…</span>
                        <span aria-hidden>·</span>
                        <span
                          className='inline-flex items-center gap-1.5'
                          title={poolOutcome == null ? 'No member of this pool has chosen on this proposal' : 'This pool’s current stake-weighted outcome'}
                        >
                          <span className={cn('size-1.5 rounded-full', poolOutcome == null ? 'bg-line' : OUTCOME_STYLES[poolOutcome].dot)} aria-hidden />
                          {poolOutcome == null ? 'No pool choice' : `Pool ${outcomeLabel(poolOutcome)}`}
                        </span>
                      </span>
                    </span>
                  </button>
                  <OutcomeButtons
                    value={shown(candidateHash)}
                    onChange={outcome => setChoice(candidateHash, outcome)}
                    label={`Your choice on ${proposalLabel(candidate)}`}
                  />
                </div>
                {expanded && (
                  <div className='mx-3 mb-3 flex flex-col gap-2 rounded-xl bg-surface-2/70 p-3'>
                    <IdentifierValue value={candidate.hash} label='Proposal' />
                    <span className='text-tag text-muted'>
                      Network: {candidate.yesCount} yes · {candidate.noCount} no · {candidate.abstainCount} abstain
                    </span>
                    {candidatePhase === 'ended' && (
                      <span className='text-tag text-orange-ink'>Voting on this proposal has closed; a new choice is unlikely to be counted.</span>
                    )}
                    <OtherPoolsLean proposalHash={candidate.hash} />
                  </div>
                )}
              </li>
            )
          })}
          {listed.length === 0 && (
            <li className='px-1 py-6 text-center text-small text-muted'>
              {group === 'pool' ? 'This pool has not voted on any of the listed proposals.' : 'The index lists no proposals.'}
            </li>
          )}
        </ul>

        <div className='flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-2 px-3 py-2'>
          <span className='text-tag font-semibold'>
            {ready.length > 0 ? `${pluralize(ready.length, 'proposal')} chosen` : 'Nothing chosen yet'}
          </span>
          <div className='flex items-center gap-2'>
            {ready.length > 0 && <Button size='sm' variant='outline' onClick={onClear}>Clear</Button>}
            <Button size='sm' colorScheme='brand' onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

/** A row's YES / NO / ABSTAIN buttons — the round is published once, from the form's own button */
function OutcomeButtons ({ value, onChange, label }: {
  value: VoteOutcome | null
  onChange: (outcome: VoteOutcome) => void
  label: string
}): ReactNode {
  return (
    <span role='group' aria-label={label} className='flex shrink-0 gap-1'>
      {OUTCOMES.map(o => (
        <button
          key={o.value}
          type='button'
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-full border px-2.5 py-1 text-tag font-bold transition-colors',
            value === o.value ? OUTCOME_STYLES[o.value].active : 'border-line text-muted hover:border-brand/60 hover:text-fg'
          )}
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}
