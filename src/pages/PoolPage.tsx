import { Tabs } from 'dash-ui-kit/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { IdentityChip, StatusBadge } from '../components/bits'
import { Button } from '../components/Button'
import { Chat } from '../components/Chat'
import { DataWarning } from '../components/DataWarning'
import { ActionPanel, JoinProgress } from '../components/pool/ActionPanel'
import { poolEvents, voteEvents } from '../components/pool/activity'
import { DetailsTab } from '../components/pool/DetailsTab'
import { EditPoolDetails } from '../components/pool/EditPoolDetails'
import { FeedbackTab } from '../components/pool/FeedbackTab'
import { GovernanceTab } from '../components/pool/GovernanceTab'
import { MembersTab } from '../components/pool/MembersTab'
import { hasSigningTask, poolRole } from '../components/pool/role'
import { SinceLastVisit } from '../components/pool/SinceLastVisit'
import { SystemTab } from '../components/pool/SystemTab'
import { GenerationBanner } from '../components/GenerationBanner'
import { Card, EmptyState, Loading, Notice, cn } from '../components/ui'
import { useGeneration } from '../generations'
import { usePoolDocument, usePoolEarnings, usePoolMetas, usePoolPreview, usePoolState, useRecentPoolVotes, useVotes } from '../hooks/data'
import { useSeen } from '../hooks/useSeen'
import { HOSTING_VOTING_ADDRESS } from '../hosting'
import { BLOCK_TIME_SECONDS } from '../lib/consensus'
import { formatDash, pluralize, relativeTime } from '../lib/format'
import type { PoolState } from '../data/queries'
import { latestCreatorMeta, poolDisplayDescription, poolDisplayName } from '../lib/poolName'
import { changesSince, type PoolChanges } from '../lib/seen'
import { earnedForPayee } from '../lib/staker'
import { decodeAddress } from '../lib/address'
import { explorerAddressUrl, explorerTransactionUrl } from '../lib/explorer'
import { useNetwork } from '../lib/network'
import { useWallet } from '../wallet/WalletContext'

const TABS = ['activity', 'details', 'members', 'feedback', 'governance', 'system'] as const
type Tab = typeof TABS[number]

/**
 * The pool's headline numbers, one row of label/value pairs. Each is shown only once the pool reaches
 * it — an open pool has no registration, no earnings and no votes — and a fact the index could not
 * answer reads "—", never 0.
 */
function PoolStats ({ state }: { state: PoolState }): ReactNode {
  const { activeIdentity } = useWallet()
  const { network } = useNetwork()
  const role = poolRole(state, activeIdentity)
  const { data: earnings } = usePoolEarnings(state)
  const { data: votes } = useVotes(state.pool.id, state.lock != null)
  const registered = state.registeredHeight != null
  const total = earnings == null ? null : earnings.reduce((sum, entry) => sum + entry.rewards, 0)
  const registeredAgo = registered
    ? relativeTime(Date.now() - Math.max(0, state.height - state.registeredHeight!) * BLOCK_TIME_SECONDS * 1000)
    : null

  const memberIds = new Set(state.members.map(member => member.join.ownerId))
  const memberVotes = (votes ?? []).filter(vote => memberIds.has(vote.ownerId))
  const proposals = new Set(memberVotes.map(vote => vote.proposalHash)).size
  const voters = new Set(memberVotes.map(vote => vote.ownerId)).size

  // The viewer's own share, when they have one: same attribution as the pool total, one payee
  const myJoin = role.myMember?.join ?? null
  const myPayee = myJoin == null ? null : (myJoin.rewardAddress ?? myJoin.refundAddress)
  const myEarned = myPayee == null ? null : earnedForPayee(myPayee, earnings ?? [])
  // The payouts are visible there: the explorer page of the address this share's rewards are paid to
  const myPayeeHref = myPayee != null && decodeAddress(myPayee, network) != null
    ? explorerAddressUrl(myPayee, network)
    : null

  const facts: Array<{ key: string, label: string, value: ReactNode, title?: string, href?: string }> = [
    {
      key: 'created',
      label: 'Created',
      value: relativeTime(state.pool.createdAt),
      title: new Date(state.pool.createdAt).toLocaleString('en-US')
    }
  ]
  if (registered) {
    const registrationTxid = state.regTx?.txid ?? state.finalTx?.txid ?? null
    facts.push({
      key: 'registered',
      label: 'Registered',
      value: <>Block {state.registeredHeight!.toLocaleString('en-US')}<span className='ml-1.5 font-medium text-muted'>≈ {registeredAgo}</span></>,
      title: registrationTxid == null
        ? 'The registration transaction is mined. The age is estimated from the block count.'
        : 'The registration transaction is mined. Opens it in Dashscan.',
      href: registrationTxid == null ? undefined : explorerTransactionUrl(registrationTxid, network)
    })
  }
  if (registered) {
    facts.push({
      key: 'earned',
      label: 'Earned',
      value: earnings === undefined ? '…' : total == null ? '—' : formatDash(total),
      title: total == null ? 'Dashscan could not be read, so the earnings are unknown rather than zero' : `Coinbase paid to the members since block ${state.registeredHeight!.toLocaleString('en-US')}`
    })
  }
  if (myJoin != null && registered) {
    facts.push({
      key: 'mine',
      label: 'Your earnings',
      value: earnings === undefined
        ? '…'
        : myEarned == null ? '—' : <>{formatDash(myEarned.rewards)}{myEarned.shared && <span className='ml-1.5 font-medium text-muted'>shared</span>}</>,
      title: myEarned?.shared === true
        ? 'Another share pays this address too, so this total belongs to both. Opens the address in Dashscan.'
        : 'Coinbase paid to this share’s reward address since the pool registered. Opens the address in Dashscan.',
      href: myPayeeHref ?? undefined
    })
  }
  if (state.lock != null) {
    facts.push({
      key: 'votes',
      label: 'Voting',
      value: proposals === 0
        ? 'No votes yet'
        : <>{pluralize(proposals, 'proposal')}<span className='ml-1.5 font-medium text-muted'>{voters}/{state.members.length} members</span></>,
      title: 'Proposals at least one selected member recorded a choice on'
    })
  }

  return (
    <section className='flex flex-wrap items-start gap-x-8 gap-y-3 rounded-2xl border border-line/60 bg-surface px-5 py-4 shadow-card'>
      {facts.map(fact => {
        const body = (
          <>
            <div className='text-tag font-semibold text-muted'>{fact.label}</div>
            <div className={cn('mt-0.5 text-small font-extrabold whitespace-nowrap', fact.href != null && 'underline decoration-dotted underline-offset-2')}>
              {fact.value}
            </div>
          </>
        )
        return fact.href == null
          ? <div key={fact.key} className='min-w-0' title={fact.title}>{body}</div>
          : (
            <a
              key={fact.key}
              href={fact.href}
              target='_blank'
              rel='noreferrer'
              title={fact.title}
              className='min-w-0 rounded transition-colors hover:text-brand-ink'
            >
              {body}
            </a>
            )
      })}
    </section>
  )
}

export function PoolPage (): ReactNode {
  const { poolId = '' } = useParams()
  const preview = usePoolPreview(poolId)
  const { base, ref } = useGeneration()
  const { data: document } = usePoolDocument(poolId)
  const { data, error } = usePoolState(poolId)
  const state = data ?? null
  const { activeIdentity } = useWallet()
  const poolForGate = state?.pool ?? document ?? preview?.pool ?? null
  const hosted = poolForGate?.votingAddress === HOSTING_VOTING_ADDRESS
  const votes = useRecentPoolVotes(poolId, hosted)
  const metas = usePoolMetas(poolId)
  const { lastSeen, markSeen } = useSeen(poolId)
  const [params, setParams] = useSearchParams()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [editDetailsOpen, setEditDetailsOpen] = useState(false)
  const role = state == null ? null : poolRole(state, activeIdentity)
  const myMember = role?.myMember ?? null
  // A re-lock request outranks the focused signing layout: it opens the members tab, which that layout
  // replaces with the action panel — the button would otherwise change the URL and nothing else
  const relockRequested = params.get('relock') === '1'
  const signingFocus = state != null && role != null && hasSigningTask(state, role) && !relockRequested
  const memberTotal = state == null ? 0 : (state.lock == null ? state.joins.length : state.members.length)
  // Freeze the diff at arrival: a signature that lands while the page is open is visible live in the
  // feed and the status badge, and must not make a "since your last visit" banner appear 20 s later.
  const arrival = useRef<{ poolId: string, changes: PoolChanges | null | undefined }>({ poolId, changes: undefined })
  if (arrival.current.poolId !== poolId) arrival.current = { poolId, changes: undefined }
  if (state != null && arrival.current.changes === undefined) {
    arrival.current.changes = changesSince(lastSeen, { status: state.status, consents: state.consentCount, fundings: state.fundingCount, members: memberTotal })
  }
  const changes = arrival.current.changes ?? null
  // Keep "last seen" at the state currently on screen; the diff above is computed against the mount value
  useEffect(() => {
    if (state == null) return
    markSeen({ status: state.status, consents: state.consentCount, fundings: state.fundingCount, members: memberTotal })
  }, [markSeen, state, memberTotal])
  const isCreator = role?.isCreator === true
  const requested = params.get('tab') === 'overview' ? 'details' : params.get('tab')
  const requestedTab: Tab = TABS.includes(requested as Tab) ? requested as Tab : 'activity'
  // The System tab holds the creator's lock withdrawal and a share owner's dissolve, so it exists for
  // either role; Governance for any locked pool — choices are Platform documents, so members can record
  // them while the registration is still waiting for a block. The tab itself splits on the voting
  // address. A stale or hand-typed link to either falls back to Activity.
  const governance = state != null && state.lock != null
  const system = state != null && (myMember != null || isCreator)
  const tab: Tab = (requestedTab === 'system' && !system) || (requestedTab === 'governance' && !governance) ? 'activity' : requestedTab
  const setTab = (value: string): void => setParams(p => { p.set('tab', value); return p }, { replace: true })
  // The broadcast step's recovery: land on the members tab with the re-lock selector already open
  const startRelock = (): void => setParams(p => { p.set('tab', 'members'); p.set('relock', '1'); return p }, { replace: true })

  useEffect(() => { setDetailsOpen(false); setEditDetailsOpen(false) }, [poolId])

  // Error and not-found come before any preview rendering, so a stale preview never masks them.
  // data === null means settled-and-absent; undefined means still loading.
  if (error != null) return <EmptyState title='Could not load this pool'>{String(error)}</EmptyState>
  if (data === null) {
    return (
      <EmptyState title='Pool not found' action={<Link to='/pools' className='font-bold text-brand-ink'>Back to pools</Link>}>
        No pool document has this ID.
      </EmptyState>
    )
  }

  const pool = state?.pool ?? document ?? preview?.pool ?? null
  if (pool == null) return <Loading label='Loading pool…' />

  const creatorMeta = latestCreatorMeta(metas.data ?? [], pool.ownerId)
  const badgeStatus = state?.status ?? preview?.listStatus
  const memberCount = state != null ? (state.lock == null ? state.joins.length : state.members.length) : preview?.joinCount ?? '…'
  const details = (
    <Card>
      <Tabs
        value={tab}
        onValueChange={setTab}
        size='sm'
        listClassName='overflow-x-auto'
        contentClassName='pt-6'
        items={[
          { value: 'activity', label: 'Activity', content: <Chat channel={pool.id} since={lastSeen?.at} events={state != null ? [...poolEvents(state, metas.data ?? []), ...(hosted ? voteEvents(votes.data ?? [], state.members.map(m => m.join)) : [])] : []} highlight={[pool.ownerId]} /> },
          { value: 'details', label: 'Details', content: state != null ? <DetailsTab state={state} /> : <Loading /> },
          { value: 'members', label: `Members · ${memberCount}`, content: state != null ? <MembersTab state={state} /> : <Loading /> },
          { value: 'feedback', label: 'Feedback', content: state != null ? <FeedbackTab state={state} /> : <Loading /> },
          ...(governance && state != null ? [{ value: 'governance', label: 'Governance', content: <GovernanceTab state={state} /> }] : []),
          ...(system && state != null ? [{ value: 'system', label: 'System', content: <SystemTab state={state} member={myMember} /> }] : [])
        ]}
      />
    </Card>
  )
  const actions = state != null
    ? <ActionPanel state={state} onShowMembers={() => setTab('members')} onRelock={startRelock} />
    : (
      <Card>
        {preview != null && preview.lock == null
          ? <JoinProgress total={preview.joinedTotal} />
          : <Loading label='Loading actions…' />}
      </Card>
      )

  return (
    <div>
      <Link to={`${base}/pools`} className='text-small font-semibold text-muted hover:text-fg'>← All pools</Link>

      <div className='mb-6'>
        <GenerationBanner poolId={pool.id} />
      </div>

      <header className='mt-4 mb-8 flex flex-col gap-4'>
        <div className='flex flex-wrap items-center gap-3'>
          <h1 className='text-title'>{poolDisplayName(pool, creatorMeta)}</h1>
          {badgeStatus != null && <StatusBadge status={badgeStatus} />}
          <DataWarning gaps={state?.dataGaps ?? []} />
          {state != null && isCreator && ref.canWrite && (
            <Button size='sm' onClick={() => setEditDetailsOpen(true)}>Edit details</Button>
          )}
        </div>
        <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-muted'>
          <span className='inline-flex items-center gap-2'>by <IdentityChip id={pool.ownerId} size='sm' link /></span>
        </div>
        {poolDisplayDescription(pool, creatorMeta) !== '' && <p className='max-w-2xl text-muted'>{poolDisplayDescription(pool, creatorMeta)}</p>}
        {state != null && <PoolStats state={state} />}
      </header>

      {state != null && (
        <EditPoolDetails state={state} metas={metas.data ?? []} open={editDetailsOpen} onOpenChange={setEditDetailsOpen} />
      )}

      {creatorMeta?.archived === true && (
        <Notice tone='info' title='Archived by the creator'>
          This pool has been retired. Nothing was deleted — the terms, members and any registration still hold —
          it is just no longer promoted on the pools grid.
        </Notice>
      )}

      {changes != null && <SinceLastVisit changes={changes} />}

      {signingFocus
        ? (
          <div className='flex flex-col gap-6'>
            {actions}
            {detailsOpen
              ? details
              : (
                <div className='flex justify-center'>
                  <button
                    type='button'
                    className='text-small font-bold text-brand-ink hover:underline'
                    onClick={() => { setTab('details'); setDetailsOpen(true) }}
                  >
                    View pool details
                  </button>
                </div>
                )}
          </div>
          )
        : (
          <div className='grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_400px]'>
            <aside className='lg:sticky lg:top-24 lg:order-2'>{actions}</aside>
            <div className='lg:order-1'>{details}</div>
          </div>
          )}
    </div>
  )
}
