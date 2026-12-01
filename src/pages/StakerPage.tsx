import { Avatar, CopyButton, Tabs } from 'dash-ui-kit/react'
import type { ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { Dash, StatusBadge } from '../components/bits'
import { Button } from '../components/Button'
import { PayoutsChart } from '../components/staker/PayoutsChart'
import { Card, EmptyState, Loading, Notice, Stat } from '../components/ui'
import { generationPath } from '../generations'
import { useStakerBenchmark, useStakerProfile, useUsername } from '../hooks/data'
import { formatApy } from '../lib/economics'
import { formatDash, pluralize, relativeTime, shortId } from '../lib/format'
import { rewardSharePercent } from '../lib/rules'
import { shareEarned, type StakerShare } from '../lib/staker'
import type { VoteOutcome } from '../lib/types'
import { outcomeLabel } from '../lib/voting'
import type { StakerEarningsView, StakerProfile } from '../data/staker'
import { useWallet } from '../wallet/WalletContext'

const TABS = ['pools', 'payouts', 'votes', 'reviews'] as const
type StakerTab = typeof TABS[number]

/**
 * One identity's shares and what they paid. Public: a pool member row links here, and the profile page
 * shows the same page for the identity you are signed in as.
 *
 * Earnings are measured, not modelled — coinbase outputs to each share's payout script from the block
 * its pool registered at — and the index that carries them is optional, so an unreadable index reads
 * as "unknown", never as zero.
 */
export function StakerPage (): ReactNode {
  const { identityId = '' } = useParams()
  const { activeIdentity } = useWallet()
  const { data, isLoading, error } = useStakerProfile(identityId)
  const { data: benchmark } = useStakerBenchmark((data?.totals.running ?? 0) > 0)
  const username = useUsername(identityId)
  const [params, setParams] = useSearchParams()

  if (isLoading || data == null) {
    return error == null ? <Loading /> : <EmptyState title='Could not load this staker'>{String(error)}</EmptyState>
  }

  const tab: StakerTab = TABS.includes(params.get('tab') as StakerTab) ? params.get('tab') as StakerTab : 'pools'
  const setTab = (value: string): void => setParams(p => { p.set('tab', value); return p }, { replace: true })
  const { totals, earnings, shares } = data
  const feed = earnings?.feed ?? []

  return (
    <div className='flex flex-col gap-10'>
      <header className='flex flex-wrap items-center gap-5'>
        <span className='size-20 overflow-hidden rounded-3xl bg-surface-2 p-2'><Avatar username={identityId} className='size-full' /></span>
        <div className='min-w-0'>
          <div className='text-small text-muted'>Staker{identityId === activeIdentity ? ' · you' : ''}</div>
          <h1 className='text-title'>{username ?? shortId(identityId, 8)}</h1>
          <div className='mt-1 flex items-center gap-1 font-mono text-tag text-muted'>
            <span className='break-all'>{identityId}</span>
            <CopyButton text={identityId} aria-label='Copy identity ID' />
          </div>
        </div>
      </header>

      <section className='grid grid-cols-2 gap-3 md:grid-cols-4'>
        <Stat
          accent
          label='Committed'
          value={<Dash duffs={totals.committed} />}
          hint={stageBreakdown(data)}
        />
        <Stat
          label='In running masternodes'
          value={<Dash duffs={totals.running} />}
          hint={pluralize(totals.counts.formed, 'pool') + ' serving'}
        />
        <Stat
          label='Earned'
          value={earnings == null ? '—' : <Dash duffs={earnings.total} />}
          hint={earningsHint(data)}
        />
        <Stat
          label='Pools'
          value={shares.length}
          hint={`${pluralize(data.votes.length, 'vote')} · ${pluralize(data.reviews.length, 'review')}`}
        />
      </section>

      {benchmark != null && benchmark.medianDaily != null && (
        <p className='-mt-6 text-tag text-muted'>
          Network median: {formatDash(benchmark.medianDaily)} per node per day ({formatApy(benchmark.apy)} on{' '}
          {formatDash(1000 * 1e8)}), sampled from {pluralize(benchmark.sample, 'single-node payee')} over 30 days.
        </p>
      )}

      <Tabs
        value={tab}
        onValueChange={setTab}
        size='sm'
        listClassName='overflow-x-auto'
        contentClassName='pt-6'
        items={[
          { value: 'pools', label: `Pools · ${shares.length}`, content: <PoolsTab data={data} /> },
          { value: 'payouts', label: `Payouts · ${feed.length}`, content: <PayoutsTab data={data} /> },
          { value: 'votes', label: `Votes · ${data.votes.length}`, content: <VotesTab data={data} /> },
          { value: 'reviews', label: `Reviews · ${data.reviews.length}`, content: <ReviewsTab data={data} /> }
        ]}
      />
    </div>
  )
}

/** "2 open · 1 signing", with only the stages that exist */
function stageBreakdown (data: StakerProfile): string {
  const { counts } = data.totals
  const parts: string[] = []
  if (counts.open > 0) parts.push(`${counts.open} open`)
  if (counts.signing > 0) parts.push(`${counts.signing} signing`)
  if (counts.error > 0) parts.push(`${counts.error} error`)
  if (counts.dissolved > 0) parts.push(`${counts.dissolved} dissolved`)
  return parts.length === 0 ? 'No shares yet' : parts.join(' · ')
}

function earningsHint (data: StakerProfile): string {
  if (data.earningsUnavailable) return 'Dashscan could not be read'
  if (data.earnings == null) return 'No registered pool yet'
  const payouts = data.earnings.feed.length
  const days = data.earnings.days
  const rate = formatApy(data.earnings.apy)
  return `${pluralize(payouts, 'payout')}${days == null ? '' : ` over ${Math.max(1, Math.round(days))} days`} · realised ${rate}`
}

function PoolsTab ({ data }: { data: StakerProfile }): ReactNode {
  if (data.shares.length === 0) {
    return (
      <EmptyState
        title='No shares yet'
        action={<Link to='/pools'><Button colorScheme='lightBlue' size='sm'>Browse pools</Button></Link>}
      >
        This identity has not joined a pool.
      </EmptyState>
    )
  }
  return (
    <ul className='grid grid-cols-1 gap-3 md:grid-cols-2'>
      {data.shares.map(share => (
        <li key={`${share.generation}:${share.join.id}`}>
          <ShareCard share={share} earnings={data.earnings} />
        </li>
      ))}
    </ul>
  )
}

function ShareCard ({ share, earnings }: { share: StakerShare, earnings: StakerEarningsView | null }): ReactNode {
  const earned = earnings == null ? null : shareEarned(share, earnings.addresses)
  const shareLabel = share.selected
    ? `${rewardSharePercent(share.join.amount, share.pool.operatorReward).toFixed(2)}% of rewards`
    : share.status === 'NEW' ? 'waiting for the lock' : 'not selected'

  return (
    <Link to={generationPath(share.generation, share.pool.id)} className='block h-full'>
      <Card className='h-full transition-colors hover:border-brand/50'>
        <div className='flex items-start justify-between gap-3'>
          <div className='min-w-0'>
            <div className='flex items-center gap-2'>
              <span className='truncate font-extrabold'>{share.pool.name}</span>
              {share.pool.archived && <span className='shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-tag font-semibold text-muted'>Archived</span>}
            </div>
            <div className='mt-1 text-small text-muted'>
              <Dash duffs={share.join.amount} className='font-bold text-fg' /> · {shareLabel}
            </div>
            {earned != null && (
              <div className='mt-1 text-tag text-muted'>
                earned {formatDash(earned.rewards)}
                {earned.shared ? ' (shared payout address)' : ''}
              </div>
            )}
            {share.registeredHeight != null && (
              <div className='mt-1 text-tag text-muted'>registered at block {share.registeredHeight.toLocaleString('en-US')}</div>
            )}
          </div>
          <StatusBadge status={share.status} size='sm' />
        </div>
      </Card>
    </Link>
  )
}

function PayoutsTab ({ data }: { data: StakerProfile }): ReactNode {
  const { earnings, earningsUnavailable: unavailable } = data
  if (earnings == null) {
    return (
      <Notice tone={unavailable ? 'warning' : 'info'} title={unavailable ? 'Earnings could not be loaded' : 'Nothing paid yet'}>
        {unavailable
          ? 'Dashscan, the index these payouts are read from, could not be read, so the earnings are unknown rather than zero.'
          : 'A share earns only once its masternode registers. Nothing has been paid to this identity’s payout addresses.'}
      </Notice>
    )
  }
  if (earnings.feed.length === 0) {
    return <EmptyState title='No payouts yet'>The registered pools have paid nothing to this identity yet.</EmptyState>
  }

  const names = new Map(data.shares.map(share => [share.pool.id, share.pool.name]))
  const rows = earnings.feed.slice(0, 100)
  return (
    <div className='flex flex-col gap-4'>
      <PayoutsChart feed={earnings.feed} />
      <Card padded={false}>
        <ul className='divide-y divide-line/70'>
          {rows.map(payout => (
            <li key={`${payout.address}:${payout.height}`} className='flex items-center justify-between gap-3 px-4 py-2.5 text-small'>
              <span className='min-w-0'>
                <span className='block truncate font-semibold'>{payoutSource(payout.poolId, names)}</span>
                <span className='block text-tag text-muted'>
                  {new Date(payout.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} · block {payout.height.toLocaleString('en-US')}
                </span>
              </span>
              <Dash duffs={payout.amount} className='shrink-0 font-bold' />
            </li>
          ))}
        </ul>
      </Card>
      {earnings.feed.length > rows.length && (
        <p className='text-tag text-muted'>Showing the newest {rows.length} of {earnings.feed.length} payouts.</p>
      )}
    </div>
  )
}

/** A payout can name its pool only when that address pays a single share */
function payoutSource (poolId: string | null, names: Map<string, string>): string {
  if (poolId == null) return 'Shared payout address'
  return names.get(poolId) ?? 'Masternode payout'
}

const OUTCOME_STYLE: Record<VoteOutcome, string> = {
  1: 'bg-mint-soft text-mint-ink',
  2: 'bg-red-soft text-red-ink',
  3: 'bg-surface-2 text-muted'
}

function VotesTab ({ data }: { data: StakerProfile }): ReactNode {
  if (data.votes.length === 0) return <p className='text-small text-muted'>This identity has not recorded a vote.</p>
  return (
    <ul className='flex flex-col gap-2'>
      {data.votes.map(({ vote, poolName, generation }) => (
        <li key={vote.id}>
          <Link
            to={`${generationPath(generation, vote.poolId)}?tab=governance`}
            className='flex items-center justify-between gap-3 rounded-2xl border border-line/70 px-4 py-3 transition-colors hover:border-brand/50'
          >
            <div className='min-w-0'>
              <div className='truncate font-bold'>{poolName === '' ? shortId(vote.poolId) : poolName}</div>
              <div className='mt-0.5 text-tag text-muted'>Proposal {vote.proposalHash.slice(0, 8)}… · {relativeTime(vote.createdAt)}</div>
            </div>
            <span className={`shrink-0 rounded-full px-2.5 py-1 text-tag font-semibold ${OUTCOME_STYLE[vote.outcome]}`}>
              {outcomeLabel(vote.outcome)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

function ReviewsTab ({ data }: { data: StakerProfile }): ReactNode {
  if (data.reviews.length === 0) return <p className='text-small text-muted'>This identity has not reviewed a pool.</p>
  return (
    <ul className='flex flex-col gap-2'>
      {data.reviews.map(({ feedback, poolName, generation }) => (
        <li key={feedback.id}>
          <Link
            to={`${generationPath(generation, feedback.poolId)}?tab=feedback`}
            className='block rounded-2xl border border-line/70 px-4 py-3 transition-colors hover:border-brand/50'
          >
            <div className='flex items-center justify-between gap-3'>
              <div className='truncate font-bold'>{poolName === '' ? shortId(feedback.poolId) : poolName}</div>
              <span className='shrink-0 text-tag text-muted'>{feedback.rating.toFixed(1)} / 5</span>
            </div>
            {feedback.text !== '' && <p className='mt-1 line-clamp-2 text-small text-muted'>{feedback.text}</p>}
            <p className='mt-1 text-tag text-muted'>{relativeTime(feedback.createdAt)}</p>
          </Link>
        </li>
      ))}
    </ul>
  )
}