import type { ReactNode } from 'react'
import { BLOCK_TIME_SECONDS } from '../../lib/consensus'
import { blocksToDuration, relativeTime } from '../../lib/format'
import { useNetwork } from '../../lib/network'
import { superblockCycle } from '../../lib/voting'

/**
 * The superblock cycle the chain is in: where it started, the superblock that ends it, how long that
 * is, and where new choices stop counting. Heights are exact; the ages beside them are estimates from
 * Core's 2.5-minute target block time.
 */
export function CycleFacts ({ height }: { height: number }): ReactNode {
  const { network } = useNetwork()
  const cycle = superblockCycle(height, network)
  const now = Date.now()
  const startAt = now - Math.max(0, height - cycle.start) * BLOCK_TIME_SECONDS * 1000
  const endAt = now + Math.max(0, cycle.end - height) * BLOCK_TIME_SECONDS * 1000
  const lockAt = now + (cycle.lock - height) * BLOCK_TIME_SECONDS * 1000

  const facts = [
    {
      key: 'start',
      label: 'Cycle start',
      value: `Block ${cycle.start.toLocaleString('en-US')}`,
      hint: `≈ ${relativeTime(startAt)}`
    },
    {
      key: 'end',
      label: 'Cycle end',
      value: `Block ${cycle.end.toLocaleString('en-US')}`,
      hint: `superblock ≈ ${relativeTime(endAt)}`
    },
    {
      key: 'length',
      label: 'Duration',
      value: blocksToDuration(cycle.blocks),
      hint: `${cycle.blocks.toLocaleString('en-US')} blocks`
    },
    {
      key: 'lock',
      label: 'Votes lock',
      value: `Block ${cycle.lock.toLocaleString('en-US')}`,
      hint: cycle.locked ? 'Locked for this cycle' : `≈ ${relativeTime(lockAt)}`
    }
  ]

  return (
    <section className='flex flex-wrap items-start gap-x-8 gap-y-3 rounded-2xl border border-line/60 bg-surface px-5 py-4 shadow-card'>
      {facts.map(fact => (
        <div key={fact.key} className='min-w-0'>
          <div className='text-tag font-semibold text-muted'>{fact.label}</div>
          <div className='mt-0.5 text-small font-extrabold whitespace-nowrap'>{fact.value}</div>
          <div className='text-tag text-muted'>{fact.hint}</div>
        </div>
      ))}
    </section>
  )
}