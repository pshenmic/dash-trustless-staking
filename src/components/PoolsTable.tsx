import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { PoolSummary } from '../data/queries'
import { poolPath, useGeneration } from '../generations'
import type { PoolSnapshot } from '../lib/seen'
import { COLLATERAL } from '../lib/consensus'
import { formatBasisPoints, pluralize, relativeTime } from '../lib/format'
import type { PoolColumn, SortDirection, TableSort } from '../lib/poolSort'
import { Dash, IdentityChip, StatusBadge } from './bits'
import { Menu } from './Menu'
import { useChangedSince } from './PoolCard'
import { cn } from './ui'

/**
 * The same summaries the grid renders, as rows: one pool per line, so a long list can be scanned and
 * compared without reading six cards. Filters and the hidden view are the page's; the order comes from
 * the page too, since a column click re-sorts the very list the cards use.
 */
export function PoolsTable ({ pools, seen, sort, hidden, onSort, onToggleHidden }: {
  pools: PoolSummary[]
  seen: Record<string, PoolSnapshot>
  sort: TableSort
  hidden: Set<string>
  onSort: (column: PoolColumn) => void
  onToggleHidden: (id: string) => void
}): ReactNode {
  return (
    <div className='overflow-x-auto rounded-3xl border border-line/60 bg-surface shadow-card'>
      <table className='w-full border-collapse text-small'>
        <thead>
          <tr className='border-b border-line/60 text-tag text-muted'>
            <SortHeader label='Pool' column='name' sort={sort} onSort={onSort} />
            <SortHeader label='Status' column='status' sort={sort} onSort={onSort} />
            <SortHeader label='Shares' column='shares' align='right' sort={sort} onSort={onSort} />
            <SortHeader label='Operator fee' column='fee' align='right' sort={sort} onSort={onSort} />
            <SortHeader label='Entry fee' column='entry' align='right' sort={sort} onSort={onSort} />
            <SortHeader label='Early exit' column='penalty' align='right' sort={sort} onSort={onSort} />
            <SortHeader label='Created' column='created' align='right' sort={sort} onSort={onSort} />
            <SortHeader label='Updated' column='updated' align='right' sort={sort} onSort={onSort} />
            <th scope='col' className='w-10 px-2 py-3'><span className='sr-only'>Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {pools.map(summary => (
            <Row
              key={summary.pool.id}
              summary={summary}
              seen={seen[summary.pool.id] ?? null}
              hidden={hidden.has(summary.pool.id)}
              onToggleHidden={() => onToggleHidden(summary.pool.id)}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SortHeader ({ label, column, align = 'left', sort, onSort }: {
  label: string
  column: PoolColumn
  align?: 'left' | 'right'
  sort: TableSort
  onSort: (column: PoolColumn) => void
}): ReactNode {
  const active = sort.column === column
  return (
    <th
      scope='col'
      aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}
      className={cn('px-4 py-3 font-bold', align === 'right' ? 'text-right' : 'text-left')}
    >
      <button
        type='button'
        onClick={() => onSort(column)}
        className={cn(
          'inline-flex items-center gap-1 rounded transition-colors hover:text-fg',
          active && 'text-fg'
        )}
      >
        {label}
        <SortArrow active={active} direction={sort.direction} />
      </button>
    </th>
  )
}

/** Up for ascending, down for descending; faint on a column that is not the one in use */
function SortArrow ({ active, direction }: { active: boolean, direction: SortDirection }): ReactNode {
  return (
    <svg
      viewBox='0 0 12 12'
      className={cn('size-2.5 transition-opacity', active ? 'opacity-100' : 'opacity-25')}
      fill='currentColor'
      aria-hidden
    >
      <path d={direction === 'asc' ? 'M6 2.5 10 8H2z' : 'M6 9.5 2 4h8z'} />
    </svg>
  )
}

function Row ({ summary, seen, hidden, onToggleHidden }: {
  summary: PoolSummary
  seen: PoolSnapshot | null
  hidden: boolean
  onToggleHidden: () => void
}): ReactNode {
  const { pool, listStatus, joinCount, joinedTotal } = summary
  const { base } = useGeneration()
  const changed = useChangedSince(seen, summary)
  return (
    <tr className='border-b border-line/60 last:border-0 hover:bg-surface-2/50'>
      <td className='px-4 py-3'>
        <div className='flex min-w-0 items-center gap-2'>
          {/* Inverse emphasis, as on the card: a pool with nothing new since your visit steps back */}
          <Link
            to={poolPath(base, pool.id)}
            className={cn('truncate hover:text-brand-ink', changed ? 'font-extrabold' : 'font-semibold text-muted')}
          >
            {pool.name}
          </Link>
          {pool.archived && (
            <span className='shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-tag font-semibold text-muted' title='Retired by the creator'>Archived</span>
          )}
        </div>
        <div className='mt-1'><IdentityChip id={pool.ownerId} size='sm' /></div>
      </td>
      <td className='px-4 py-3'><StatusBadge status={summary.running ? 'RUNNING' : listStatus} size='sm' dot={false} /></td>
      <td className='px-4 py-3 text-right whitespace-nowrap'>
        <span>
          <Dash duffs={joinedTotal} className='font-bold' />
          <span className='text-muted'> / {COLLATERAL / 1e8}</span>
        </span>
        <div className='text-tag text-muted'>{pluralize(joinCount, listStatus === 'NEW' ? 'join' : 'member')}</div>
      </td>
      <td className='px-4 py-3 text-right whitespace-nowrap'>{formatBasisPoints(pool.operatorReward)}</td>
      <td className='px-4 py-3 text-right whitespace-nowrap'>
        {pool.entryFee != null && pool.entryFee > 0
          ? <Dash duffs={pool.entryFee} />
          : <span className='text-muted'>None</span>}
      </td>
      <td className='px-4 py-3 text-right whitespace-nowrap'>
        {pool.earlyPenalty === 0 ? <span className='text-muted'>Free</span> : <Dash duffs={pool.earlyPenalty} />}
      </td>
      <td className='px-4 py-3 text-right whitespace-nowrap text-muted'>{relativeTime(pool.createdAt)}</td>
      <td className='px-4 py-3 text-right whitespace-nowrap text-muted'>{relativeTime(summary.updatedAt)}</td>
      <td className='px-2 py-3'>
        <Menu
          trigger={<KebabIcon />}
          triggerLabel='Pool actions'
          triggerClassName='flex size-8 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg'
          menuClassName='w-44'
          items={[{ label: hidden ? 'Show pool' : 'Hide pool', onClick: onToggleHidden }]}
        />
      </td>
    </tr>
  )
}

function KebabIcon (): ReactNode {
  return (
    <svg viewBox='0 0 16 16' className='size-4' fill='currentColor' aria-hidden>
      <circle cx='8' cy='3' r='1.5' />
      <circle cx='8' cy='8' r='1.5' />
      <circle cx='8' cy='13' r='1.5' />
    </svg>
  )
}