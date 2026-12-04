import { useMemo, type ReactNode } from 'react'
import { useAllStakerEarnings, useStakerStatsSource } from '../../hooks/data'
import { pluralize } from '../../lib/format'
import { stakerStats } from '../../lib/stakerStats'
import type { StakerActivity } from '../../lib/stakerStats'
import { DataWarning } from '../DataWarning'
import { Dash, IdentityChip } from '../bits'
import { EmptyState, Loading, Notice, Stat } from '../ui'
import { errorMessage } from '../Toast'

const TOP = 10

/**
 * The staker half of /stats: how many identities hold shares, what they published, what they voted on
 * and what the chain paid them. Shares and activity are Platform documents read across both
 * generations; earnings are measured one payout address at a time, so they arrive after the rest.
 */
export function StakerPanel (): ReactNode {
  const source = useStakerStatsSource()
  const earnings = useAllStakerEarnings()
  const stats = useMemo(() => source.data == null ? null : stakerStats(source.data), [source.data])

  if (source.error != null) {
    return <Notice tone='error' title='Could not load the staker statistics'>{errorMessage(source.error)}</Notice>
  }
  if (source.isLoading || stats == null) return <Loading label='Counting stakers…' />

  const top = stats.stakers.slice(0, TOP)
  const measured = earnings.data
  const earned = measured?.ok === true ? measured : null
  const failedMeasure = measured?.ok === false ? measured : undefined
  const gap = earningsGap(failedMeasure, earnings.error != null)

  return (
    <section>
      <h2 className='text-title'>Stakers</h2>
      <p className='mt-2 max-w-3xl text-small text-muted'>
        Every identity holding a share in either contract generation. Activity counts the documents a
        staker published — shares, locks, signatures, metadata, votes and reviews — plus chat messages.
        Earnings are measured from the chain, one payout address at a time.
      </p>

      <div className='mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4'>
        <Stat
          label='Known stakers'
          value={stats.known}
          hint='Across both contract generations'
        />
        <Stat
          label={<span className='inline-flex items-center gap-2'>Earned by stakers {gap != null && <DataWarning gaps={[gap]} />}</span>}
          value={earned == null ? '—' : <Dash duffs={earned.total} />}
          hint={earned == null ? earningsHint(failedMeasure, earnings.error != null) : `Measured from ${pluralize(earned.addresses, 'payout address', 'payout addresses')} on Dashscan`}
        />
        <Stat
          label='Voting participation'
          value={stats.known === 0 ? '—' : `${Math.round(stats.votingStakers / stats.known * 100)}%`}
          hint={`${stats.votingStakers} of ${pluralize(stats.known, 'staker')} voted · ${pluralize(stats.votes, 'choice')}`}
        />
        <Stat
          label='Staker pool joins'
          value={stats.poolJoins}
          hint={stats.known === 0 ? 'No shares yet' : `Avg ${(stats.poolJoins / stats.known).toFixed(1)} pools per staker`}
        />
      </div>

      <div className='mt-8'>
        <div className='flex flex-wrap items-baseline justify-between gap-2'>
          <h3 className='text-lead font-bold'>Staker rating</h3>
          <span className='text-tag text-muted'>Ranked by actions + messages · top {top.length}</span>
        </div>

        {top.length === 0
          ? <div className='mt-4'><EmptyState title='No stakers yet'>The rating fills in once identities take their first share.</EmptyState></div>
          : (
            <div className='mt-3 overflow-x-auto rounded-3xl border border-line/60 bg-surface shadow-card'>
              <table className='w-full min-w-[640px] border-collapse text-small'>
                <thead>
                  <tr className='border-b border-line/60 text-tag text-muted'>
                    <th scope='col' className='w-12 px-4 py-3 text-left font-bold'>#</th>
                    <th scope='col' className='px-4 py-3 text-left font-bold'>Staker</th>
                    <th scope='col' className='px-4 py-3 text-right font-bold'>Activity</th>
                    <th scope='col' className='px-4 py-3 text-right font-bold'>Pools</th>
                    <th scope='col' className='px-4 py-3 text-right font-bold'>Votes</th>
                    <th scope='col' className='px-4 py-3 text-right font-bold'>Earned</th>
                  </tr>
                </thead>
                <tbody className='divide-y divide-line/60'>
                  {top.map((row, index) => <RatingRow key={row.identityId} rank={index + 1} row={row} earned={earned?.byOwner.get(row.identityId) ?? null} />)}
                </tbody>
              </table>
            </div>
            )}

        <p className='mt-3 text-tag text-muted'>
          Activity counts pool creations, shares, locks, releases, signatures, metadata, votes and
          reviews, plus chat messages — {pluralize(stats.actions, 'action')} and {pluralize(stats.messages, 'message')} in all.
          A payout address shared by several shares cannot be split, so its total is shown to each and
          counted once in the tile above.
        </p>
      </div>
    </section>
  )
}

function RatingRow ({ rank, row, earned }: { rank: number, row: StakerActivity, earned: { earned: number, shared: boolean } | null }): ReactNode {
  return (
    <tr>
      <td className='px-4 py-3 align-middle text-muted tabular-nums'>{rank}</td>
      <td className='max-w-0 px-4 py-3 align-middle'>
        <IdentityChip id={row.identityId} link to={`/stakers/${row.identityId}`} size='sm' />
      </td>
      <td className='px-4 py-3 text-right align-middle'>
        <div className='font-bold tabular-nums'>{row.score}</div>
        <div className='text-tag text-muted'>{pluralize(row.actions, 'action')} · {pluralize(row.messages, 'message')}</div>
      </td>
      <td className='px-4 py-3 text-right align-middle tabular-nums'>{row.pools}</td>
      <td className='px-4 py-3 text-right align-middle tabular-nums'>{row.votes}</td>
      <td className='px-4 py-3 text-right align-middle'>
        {earned == null
          ? <span className='text-muted'>—</span>
          : (
            <span className='whitespace-nowrap'>
              <Dash duffs={earned.earned} />
              {earned.shared && <span className='ml-1 text-tag text-muted'>shared</span>}
            </span>
            )}
      </td>
    </tr>
  )
}

/** The layer that could not answer, said plainly — never "0 earned" */
function earningsHint (measured: { ok: false, reason: string } | undefined, failed: boolean): string {
  if (measured == null) return failed ? 'Could not measure earnings' : 'Measuring payouts from the chain…'
  if (measured.reason === 'offline') return 'Needs the live network'
  if (measured.reason === 'chain') return 'A pool registration could not be read'
  return 'Dashscan could not be read'
}

function earningsGap (measured: { ok: false, reason: string } | undefined, failed: boolean): string | null {
  if (measured == null) return failed ? 'Dashscan could not be read, so earnings were not measured.' : null
  if (measured.reason === 'offline') return 'Earnings are measured on the live network, so this sandbox cannot show them.'
  if (measured.reason === 'chain') return 'A pool registration could not be read from the chain, so earnings were not measured.'
  return 'Dashscan could not be read, so earnings were not measured.'
}