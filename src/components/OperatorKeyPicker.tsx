import { useQuery } from '@tanstack/react-query'
import { useEffect, type ReactNode } from 'react'
import { fetchOperatorKeyUsages } from '../data/queries'
import { formatBasisPoints } from '../lib/format'
import { availableOperatorKeys } from '../lib/operatorKey'
import { operatorId, type OperatorProvider } from '../operators'
import { Flag, locationText } from './Flag'
import { cn, Notice, Spinner } from './ui'

/**
 * A third-party operator's keys. The hosting service does not mark a key reserved, so the app decides:
 * a key any pool already named is dropped from the list, because only one of them can ever register a
 * masternode with it, and a key a masternode already holds is dropped for the same reason, fatally.
 *
 * Usage is read once for the whole list — one pools read per generation plus a masternode-list lookup —
 * rather than one Platform query per key.
 */
export function OperatorKeyPicker ({ provider, value, onChange }: {
  provider: OperatorProvider
  value: string
  onChange: (operatorPubKey: string) => void
}): ReactNode {
  const pubKeys = provider.keys.map(key => key.pubKey.toLowerCase())
  const { data: usages, isPending } = useQuery({
    queryKey: ['operator-key-usages', provider.id, [...pubKeys].sort().join(',')],
    queryFn: async () => await fetchOperatorKeyUsages(pubKeys)
  })
  const keys = availableOperatorKeys(provider.keys, usages)

  // A key that stopped being offered must not stay selected in the form behind the list
  useEffect(() => {
    if (value === '' || usages == null) return
    const stillFree = availableOperatorKeys(provider.keys, usages).some(key => key.pubKey.toLowerCase() === value)
    if (!stillFree) onChange('')
  }, [value, usages, provider.id, pubKeys.join(',')])

  // Nothing to offer is a hosting problem, not a dedupe result: the create form explains that one
  if (provider.keys.length === 0) return null

  if (isPending) {
    return (
      <div className='flex items-center gap-2 py-2 text-small text-muted'>
        <Spinner className='size-3 border' />
        Checking which keys are still free…
      </div>
    )
  }

  if (keys.length === 0) {
    return (
      <Notice tone='warning' title='No free keys left'>
        Every key {provider.name} offers is already named by a pool. Generate your own operator key with a node
        you run, or wait for one of those pools to release its key.
      </Notice>
    )
  }

  const provisioning = keys.some(key => key.serverStatus === 'PROVISIONING')

  return (
    <div className='flex flex-col gap-2'>
      <div role='radiogroup' aria-label={`${provider.name} operator keys`} className='flex flex-col gap-2'>
      {keys.map(key => {
        const selected = value === key.pubKey.toLowerCase()
        return (
          <button
            key={key.pubKey}
            type='button'
            role='radio'
            aria-checked={selected}
            onClick={() => onChange(key.pubKey.toLowerCase())}
            className={cn(
              'flex items-center gap-3 rounded-2xl border px-4 py-3 text-left transition-colors',
              selected ? 'border-brand bg-brand-soft' : 'border-line/70 hover:border-brand/60'
            )}
          >
            <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-full border-2', selected ? 'border-brand' : 'border-line')}>
              {selected && <span className='size-2 rounded-full bg-brand' />}
            </span>

            <span className='flex w-24 shrink-0 items-center gap-2'>
              <span className='font-mono font-semibold'>{operatorId(key.pubKey)}</span>
            </span>

            <span className='w-16 shrink-0 text-small'>
              <span className='font-bold'>{formatBasisPoints(key.operatorReward)}</span>
              <span className='text-muted'> fee</span>
            </span>

            <span className='flex min-w-0 flex-1 items-center gap-2 text-small'>
              <Flag country={key.country} />
              <span className='truncate'>{locationText(key.country, key.city)}</span>
            </span>

            {key.serverStatus === 'PROVISIONING' && (
              <span className='shrink-0 text-tag text-muted'>Provisioning</span>
            )}
          </button>
        )
        })}
      </div>

      {provisioning && (
        <p className='text-tag text-muted'>
          A provisioning server is still being set up. The pool can register before the node is up — {provider.name}
          {' '}sets its address once the server is ready.
        </p>
      )}
    </div>
  )
}
