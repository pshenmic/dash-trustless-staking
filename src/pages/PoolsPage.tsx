import { Input, Select } from 'dash-ui-kit/react'
import { Button } from '../components/Button'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { GenerationBanner } from '../components/GenerationBanner'
import { PoolCard } from '../components/PoolCard'
import { PoolsTable } from '../components/PoolsTable'
import { Chip, cn, EmptyState, PageHeader, Skeleton } from '../components/ui'
import { useQuery } from '@tanstack/react-query'
import { backend, platformFor } from '../data'
import { createQuickPool } from '../data/mock/mockBackend'
import { usePoolSummaries, useWrite } from '../hooks/data'
import { useHiddenPools } from '../hooks/useHiddenPools'
import { useSeenSnapshots } from '../hooks/useSeen'
import { useGeneration } from '../generations'
import { isBlsPublicKey } from '../lib/rules'
import { comparePools, nextSort, type TableSort } from '../lib/poolSort'
import { readPoolView, writePoolView, type PoolView } from '../lib/viewStore'
import { useWallet } from '../wallet/WalletContext'
import type { PoolSummary } from '../data/queries'

type Filter = 'all' | 'NEW' | 'LOCKED' | 'hidden'
type Sort = 'newest' | 'filled' | 'fee'

const SORTS: Record<Sort, (a: PoolSummary, b: PoolSummary) => number> = {
  newest: (a, b) => b.pool.createdAt - a.pool.createdAt,
  filled: (a, b) => b.joinedTotal - a.joinedTotal,
  fee: (a, b) => a.pool.operatorReward - b.pool.operatorReward
}

export function PoolsPage (): ReactNode {
  const { data, isLoading, error } = usePoolSummaries()
  const seenPools = useSeenSnapshots()
  const { hidden, toggleHidden } = useHiddenPools()
  const { ref, base } = useGeneration()
  const navigate = useNavigate()
  const { activeIdentity } = useWallet()
  const quickPool = useWrite(async () => createQuickPool(activeIdentity))
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>('newest')
  const [view, setView] = useState<PoolView>(readPoolView)
  // The table orders itself from its headers; the cards keep the dropdown. Both live here so a
  // switch of layout does not lose the order that layout was left in.
  const [tableSort, setTableSort] = useState<TableSort>({ column: 'created', direction: 'desc' })
  const [query, setQuery] = useState('')
  const [noPenalty, setNoPenalty] = useState(false)

  /** The layout is a preference, so a choice sticks across visits; the filters are not */
  const chooseView = (next: PoolView): void => {
    setView(next)
    writePoolView(next)
  }

  /** Hiding has one meaning in both layouts, including the empty-view fallback */
  const togglePoolHidden = (id: string): void => {
    toggleHidden(id)
    // Restoring the last hidden pool leaves the hidden view empty, so fall back to all pools
    if (filter === 'hidden' && hidden.size === 1 && hidden.has(id)) setFilter('all')
  }

  // An operator key in the search box goes through the operatorPubKey index, across all statuses
  const keyQuery = query.trim().toLowerCase()
  const byKey = useQuery({
    queryKey: ['pools-by-key', ref.slug, keyQuery],
    queryFn: async () => await platformFor(ref).listPoolsByOperatorKey(keyQuery),
    enabled: isBlsPublicKey(keyQuery)
  })

  // An archived pool is off the grid; only the hidden view can still hold one, so it sinks there
  const archivedLast = (a: PoolSummary, b: PoolSummary): number =>
    a.pool.archived === b.pool.archived ? 0 : a.pool.archived ? 1 : -1

  const pools = useMemo(() => {
    const q = query.trim().toLowerCase()
    const order = view === 'table' ? comparePools(tableSort) : SORTS[sort]
    if (isBlsPublicKey(q)) {
      const ids = new Set((byKey.data ?? []).map(p => p.id))
      return (data ?? [])
        .filter(s => ids.has(s.pool.id) && hidden.has(s.pool.id) === (filter === 'hidden'))
        .filter(s => filter === 'hidden' || s.pool.archived !== true)
        .sort((a, b) => archivedLast(a, b) || order(a, b))
    }
    // The hidden view is the only place hidden pools appear, and it is the only way to bring one back
    return (data ?? [])
      .filter(s => hidden.has(s.pool.id) === (filter === 'hidden'))
      .filter(s => filter === 'hidden' || s.pool.archived !== true)
      .filter(s => filter === 'hidden' || filter === 'all' || s.listStatus === filter)
      .filter(s => !noPenalty || s.pool.earlyPenalty === 0)
      .filter(s => q === '' || s.pool.name.toLowerCase().includes(q) || s.pool.description.toLowerCase().includes(q))
      .sort((a, b) => archivedLast(a, b) || order(a, b))
  }, [data, filter, sort, view, tableSort, query, noPenalty, byKey.data, hidden])

  const counts = {
    all: data?.filter(s => !hidden.has(s.pool.id) && s.pool.archived !== true).length ?? 0,
    hidden: hidden.size,
    NEW: data?.filter(s => !hidden.has(s.pool.id) && s.pool.archived !== true && s.listStatus === 'NEW').length ?? 0,
    LOCKED: data?.filter(s => !hidden.has(s.pool.id) && s.pool.archived !== true && s.listStatus === 'LOCKED').length ?? 0
  }

  return (
    <div>
      <PageHeader
        title='Pools'
        subtitle='Each pool is one shared masternode. Take a share in an open pool, or open your own.'
        actions={ref.canWrite
          ? (
            <div className='flex flex-wrap gap-2'>
              {backend.mode === 'mock' && (
                <Button
                  colorScheme='mint'
                  size='md'
                  disabled={quickPool.isPending}
                  onClick={() => quickPool.mutate(undefined, { onSuccess: pool => navigate(`${base}/pools/${pool.id}`) })}
                >
                  {quickPool.isPending ? 'Creating…' : 'Quick test pool'}
                </Button>
              )}
              <Link to='/pools/new'><Button colorScheme='brand' size='md'>Create a pool</Button></Link>
            </div>
            )
          : <span className='text-small text-muted'>No new pools on this version</span>}
      />

      <GenerationBanner />

      <div className='mb-6 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between'>
        <div className='flex flex-wrap gap-2'>
          <Chip active={filter === 'all'} onClick={() => setFilter('all')}>All · {counts.all}</Chip>
          <Chip active={filter === 'NEW'} onClick={() => setFilter('NEW')}>Open · {counts.NEW}</Chip>
          <Chip active={filter === 'LOCKED'} onClick={() => setFilter('LOCKED')}>Locked · {counts.LOCKED}</Chip>
          {(counts.hidden > 0 || filter === 'hidden') && (
            <Chip active={filter === 'hidden'} onClick={() => setFilter('hidden')}>Hidden · {counts.hidden}</Chip>
          )}
          <Chip active={noPenalty} onClick={() => setNoPenalty(v => !v)}>No early penalty</Chip>
        </div>
        <div className='flex flex-wrap gap-2'>
          <div className='min-w-0 flex-1 lg:w-56 lg:flex-none'>
            <Input
              size='sm'
              placeholder='Search pools or operator key'
              value={query}
              onChange={e => setQuery(e.target.value)}
              className='w-full'
              aria-label='Search pools'
            />
          </div>
           {/* The table sorts from its own headers, so the dropdown would be a dead control there */}
          {view === 'cards' && (
            <Select
              size='sm'
              value={sort}
              onChange={v => setSort(v as Sort)}
              options={[
                { value: 'newest', label: 'Newest' },
                { value: 'filled', label: 'Most funded' },
                { value: 'fee', label: 'Lowest operator fee' }
              ]}
              className='w-44 shrink-0 sm:w-52'
            />
          )}
          {/* The same list two ways: icons only, so the switch never competes with the filter chips */}
          <div className='flex shrink-0 rounded-full border border-line bg-surface p-0.5' role='group' aria-label='Pool layout'>
            <ViewButton active={view === 'cards'} label='Show pools as cards' onClick={() => chooseView('cards')}>
              <GridIcon />
            </ViewButton>
            <ViewButton active={view === 'table'} label='Show pools as a table' onClick={() => chooseView('table')}>
              <TableIcon />
            </ViewButton>
          </div>
        </div>
      </div>

      {error != null && <EmptyState title='Could not load pools'>{String(error)}</EmptyState>}
      {isLoading && (
        <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'>
          {[0, 1, 2, 3, 4, 5].map(i => <Skeleton key={i} className='h-64' />)}
        </div>
      )}
      {data != null && pools.length === 0 && (
        <EmptyState
          title='No pools match'
          action={ref.canWrite ? <Link to='/pools/new'><Button colorScheme='lightBlue' size='sm'>Create a pool</Button></Link> : undefined}
        >
          Try another filter, or open a pool yourself.
        </EmptyState>
      )}
      {pools.length > 0 && view === 'cards' && (
        <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'>
          {pools.map(s => (
            <PoolCard
              key={s.pool.id}
              summary={s}
              seen={seenPools[s.pool.id] ?? null}
              hidden={hidden.has(s.pool.id)}
              onToggleHidden={() => togglePoolHidden(s.pool.id)}
            />
          ))}
        </div>
      )}
      {pools.length > 0 && view === 'table' && (
        <PoolsTable
          pools={pools}
          seen={seenPools}
          sort={tableSort}
          hidden={hidden}
          onSort={column => setTableSort(current => nextSort(current, column))}
          onToggleHidden={togglePoolHidden}
        />
      )}
    </div>
  )
}

function ViewButton ({ active, label, onClick, children }: { active: boolean, label: string, onClick: () => void, children: ReactNode }): ReactNode {
  return (
    <button
      type='button'
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      title={label}
      className={cn(
        'flex size-8 items-center justify-center rounded-full transition-colors',
        active ? 'bg-brand text-white' : 'text-muted hover:text-fg'
      )}
    >
      {children}
    </button>
  )
}

function GridIcon (): ReactNode {
  return (
    <svg viewBox='0 0 16 16' className='size-4' fill='currentColor' aria-hidden>
      <rect x='1.5' y='1.5' width='5.5' height='5.5' rx='1.5' />
      <rect x='9' y='1.5' width='5.5' height='5.5' rx='1.5' />
      <rect x='1.5' y='9' width='5.5' height='5.5' rx='1.5' />
      <rect x='9' y='9' width='5.5' height='5.5' rx='1.5' />
    </svg>
  )
}

function TableIcon (): ReactNode {
  return (
    <svg viewBox='0 0 16 16' className='size-4' fill='none' stroke='currentColor' strokeWidth='1.4' aria-hidden>
      <rect x='1.75' y='2.25' width='12.5' height='11.5' rx='2' />
      <path d='M1.75 6h12.5M1.75 9.75h12.5M6.25 6v7.75' />
    </svg>
  )
}
