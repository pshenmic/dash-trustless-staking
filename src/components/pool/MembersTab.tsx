import { CopyButton, Dialog, Input } from 'dash-ui-kit/react'
import { Button } from '../Button'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { backend } from '../../data'
import { lockSupportsEntries } from '../../contracts'
import { fetchInputValues, type PoolState } from '../../data/queries'
import { useGeneration } from '../../generations'
import { useOnchainShareOwners, usePoolEarnings, usePoolSummaries, useUsername, useWrite } from '../../hooks/data'
import { COLLATERAL, MAX_SHARES } from '../../lib/consensus'
import { formatDash, relativeTime } from '../../lib/format'
import { joinHistory } from '../../lib/joins'
import { earnedForPayee } from '../../lib/staker'
import { lockEntryOf, packingProblems } from '../../lib/lockEntries'
import { useNetwork } from '../../lib/network'
import { addressPlaceholder, decodeAddress } from '../../lib/address'
import { explorerAddressUrl, explorerTransactionUrl } from '../../lib/explorer'
import { onchainOwnerProblems, rewardSharePercent, selectionProblems, shareOwnerConflicts, shareProblems, spentProblems } from '../../lib/rules'
import { useSettings } from '../../lib/settings'
import { sharesForRelock } from '../../lib/status'
import type { Join, Outpoint, Prevout } from '../../lib/types'
import { useWallet } from '../../wallet/WalletContext'
import { Dash, FillBar, IdentityChip, YouTag } from '../bits'
import { parseOutpoint } from '../JoinDialog'
import { TxLinks } from '../TxLinks'
import { errorMessage, useToast } from '../Toast'
import { cn, EmptyState, KeyValue, KeyValueList, Notice } from '../ui'
import { poolRole } from './role'

export function MembersTab ({ state }: { state: PoolState }): ReactNode {
  const { activeIdentity } = useWallet()
  const role = poolRole(state, activeIdentity)
  const [params, setParams] = useSearchParams()
  // The broadcast step links here with ?relock=1 when a registration fails, so the creator lands on
  // the selection instead of having to find the button themselves
  const [relocking, setRelocking] = useState(params.get('relock') === '1')

  const stopRelocking = (): void => {
    setRelocking(false)
    if (params.get('relock') === '1') {
      const next = new URLSearchParams(params)
      next.delete('relock')
      setParams(next, { replace: true })
    }
  }

  useEffect(() => {
    if (params.get('relock') === '1') setRelocking(true)
  }, [params])

  if (state.lock == null) {
    // Any lock at all means the next publish has to be a `lock_v2`
    return role.isCreator ? <LockSelector state={state} relock={state.locks.length > 0} /> : <JoinList state={state} />
  }
  if (relocking) return <LockSelector state={state} relock onCancel={stopRelocking} onPublished={stopRelocking} />
  return <LockedMembers state={state} />
}

function ShareDates ({ firstAt, updatedAt }: { firstAt: number, updatedAt: number }): ReactNode {
  const first = new Date(firstAt).toLocaleString('en-US')
  const updated = new Date(updatedAt).toLocaleString('en-US')
  return (
    <span
      className='text-tag text-muted'
      title={updatedAt > firstAt ? `Joined ${first} · share replaced ${updated}` : `Joined ${first}`}
    >
      joined {relativeTime(firstAt)}
      {updatedAt > firstAt && ` · updated ${relativeTime(updatedAt)}`}
    </span>
  )
}

function JoinList ({ state }: { state: PoolState }): ReactNode {
  const { activeIdentity } = useWallet()
  const [open, setOpen] = useState<string | null>(null)
  const { problems, unavailable } = useShareProblems(state, state.joins)
  const history = joinHistory(state.allJoins)
  if (state.joins.length === 0) return <EmptyState title='No shares yet'>Be the first to take a share in this pool.</EmptyState>
  return (
    <div className='flex flex-col gap-4'>
    <ChainCheckNote unavailable={unavailable} />
    <ul className='divide-y divide-line/70'>
      {state.joins.map(join => {
        const bad = problems.get(join.id) ?? []
        const dates = history.get(join.ownerId) ?? { firstAt: join.createdAt, updatedAt: join.createdAt }
        return (
        <li key={join.id} className={cn('py-3', bad.length > 0 && 'bg-red-soft/40 px-3')}>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <span className='flex min-w-0 flex-col gap-1'>
              <MemberIdentity id={join.ownerId} active={join.ownerId === activeIdentity} />
              <ShareDates firstAt={dates.firstAt} updatedAt={dates.updatedAt} />
            </span>
            <div className='flex items-center gap-3'>
              <div className='text-right'>
                <div className='font-bold'><Dash duffs={join.amount} /></div>
              </div>
              <Button size='sm' onClick={() => setOpen(open === join.id ? null : join.id)}>
                {open === join.id ? 'Hide details' : 'Details'}
              </Button>
            </div>
          </div>
          <ProblemLines problems={bad} />
          {open === join.id && <div className='mt-4'><ShareDetails join={join} prevouts={state.prevouts} /></div>}
        </li>
        )
      })}
    </ul>
    </div>
  )
}

/**
 * One share in full: the three addresses that decide where its money goes, plus the UTXOs it commits.
 * Every value is copyable and shown complete — these are what a member checks against their own wallet.
 */
function ShareDetails ({ join, prevouts }: { join: Join, prevouts: Map<string, Prevout | null> }): ReactNode {
  const { network } = useNetwork()
  // Only a real network address has an explorer page; the mock sandbox seeds placeholders like yOwner1
  const addressLink = (address: string): string | undefined =>
    decodeAddress(address, network) == null ? undefined : explorerAddressUrl(address, network)
  const total = join.inputs.reduce((sum, outpoint) => sum + (prevouts.get(`${outpoint.txid}:${outpoint.vout}`)?.value ?? 0), 0)
  const missing = join.inputs.filter(outpoint => prevouts.get(`${outpoint.txid}:${outpoint.vout}`) == null).length
  const reward = join.rewardAddress != null && join.rewardAddress !== '' ? join.rewardAddress : null

  return (
    <div className='rounded-2xl bg-surface-2/60 p-4'>
      <KeyValueList>
        <KeyValue label='Identity' hint='The 32-byte identity behind the name; the share and its vote belong to it'>
          <AddressLine value={join.ownerId} />
        </KeyValue>
        <KeyValue label='Owner address' hint='The key that signs this share’s consent; unique across the network'>
          <AddressLine value={join.ownerAddress} href={addressLink(join.ownerAddress)} />
        </KeyValue>
        <KeyValue label='Refund address' hint='Where this share’s principal returns if the pool dissolves'>
          <AddressLine value={join.refundAddress} href={addressLink(join.refundAddress)} />
        </KeyValue>
        <KeyValue label='Reward address' hint={reward == null ? 'Left empty, so the refund address receives the rewards' : 'Receives this share’s masternode payouts'}>
          {reward == null ? <span className='text-small text-muted'>Same as the refund address</span> : <AddressLine value={reward} href={addressLink(reward)} />}
        </KeyValue>
        <KeyValue label='Change address' hint='A registration output: whatever its UTXOs hold beyond the share, fee share and entry fee'>
          <AddressLine value={join.changeAddress} href={addressLink(join.changeAddress)} />
        </KeyValue>
        <KeyValue
          label={`Inputs · ${join.inputs.length}`}
          hint={missing > 0 ? `${formatDash(total)} known, ${missing} value${missing === 1 ? '' : 's'} unreadable` : `${formatDash(total)} committed in total`}
          wide
        >
          <ul className='flex flex-col gap-1.5'>
            {join.inputs.map(outpoint => {
              const prevout = prevouts.get(`${outpoint.txid}:${outpoint.vout}`)
              return (
                <li key={`${outpoint.txid}:${outpoint.vout}`} className='flex items-center justify-between gap-2 font-mono text-tag'>
                  <span className='break-all'>
                    <a
                      href={explorerTransactionUrl(outpoint.txid, network)}
                      target='_blank'
                      rel='noreferrer'
                      title='Open the funding transaction in Dashscan'
                      className='text-brand-ink underline decoration-dotted underline-offset-2 hover:decoration-solid'
                    >
                      {outpoint.txid}
                    </a>
                    :{outpoint.vout}
                  </span>
                  <span className='flex shrink-0 items-center gap-1'>
                    <span className='text-muted'>{prevout == null ? '—' : formatDash(prevout.value)}</span>
                    <CopyButton text={`${outpoint.txid}:${outpoint.vout}`} aria-label='Copy outpoint' />
                  </span>
                </li>
              )
            })}
          </ul>
        </KeyValue>
      </KeyValueList>
    </div>
  )
}

/** The lock's rules charged back to the shares that break them; the chain part needs the live index */
function useShareProblems (state: PoolState, joins: Join[]): { problems: Map<string, string[]>, unavailable: string | null } {
  const { network } = useNetwork()
  const onchain = useOnchainShareOwners()
  // The mock backend seeds placeholder addresses that cannot decode, so script rules only run on live data
  const scriptNetwork = backend.mode === 'live' ? network : undefined
  const problems = useMemo(
    () => shareProblems(
      state.pool,
      joins,
      scriptNetwork,
      onchain.data?.ok === true ? onchain.data.owners : new Map(),
      // A registered pool's own share keys are in the masternode list under its registration
      state.regTx?.txid ?? state.finalTx?.txid,
      state.spentInputs
    ),
    [state.pool, joins, scriptNetwork, onchain.data, state.regTx, state.finalTx, state.spentInputs]
  )
  const unavailable = onchain.data == null || onchain.data.ok
    ? null
    : onchain.data.reason === 'loading'
      ? 'the masternode list is still syncing'
      : onchain.data.reason === 'list'
        ? 'the masternode list has not synced'
        : 'the masternode index did not answer'
  return { problems, unavailable }
}

/** Says out loud which layer is missing instead of silently dropping the chain-side check */
function ChainCheckNote ({ unavailable }: { unavailable: string | null }): ReactNode {
  // The mock sandbox has no chain index to consult, so warning about it there is noise
  if (unavailable == null || backend.mode !== 'live') return null
  return (
    <Notice tone='warning' title='Owner keys already used on chain are not checked'>
      Waiting on {unavailable}. Until it resolves, a share owner key that already belongs to a running
      masternode cannot be detected here.
    </Notice>
  )
}

/** The reasons a single share cannot reach the chain, printed under it in red */
function ProblemLines ({ problems }: { problems: string[] }): ReactNode {
  if (problems.length === 0) return null
  return (
    <ul className='mt-1.5 flex flex-col gap-0.5 text-tag text-red-ink'>
      {problems.map(problem => <li key={problem}>· <TxLinks text={problem} /></li>)}
    </ul>
  )
}

function AddressLine ({ value, href }: { value: string, href?: string }): ReactNode {
  return (
    <span className='flex items-center gap-1.5'>
      {href == null
        ? <span className='font-mono text-small break-all'>{value}</span>
        : (
          <a
            href={href}
            target='_blank'
            rel='noreferrer'
            title='Open the address in Dashscan'
            className='font-mono text-small break-all text-brand-ink underline decoration-dotted underline-offset-2 hover:decoration-solid'
          >
            {value}
          </a>
          )}
      <CopyButton text={value} aria-label='Copy address' />
    </span>
  )
}

/**
 * The member's identity as one value: their DPNS name when they have one, the full 32-byte id otherwise.
 * The id stays reachable in the share's details, because a name is a label and the id is what the share
 * and its vote actually belong to.
 */
function MemberIdentity ({ id, active }: { id: string, active: boolean }): ReactNode {
  const username = useUsername(id)
  const label = username ?? id
  return (
    <span className='flex min-w-0 flex-wrap items-center gap-1.5'>
      {/* The name is the link: the staker page is where an identity's shares and payouts live */}
      <Link
        to={`/stakers/${id}`}
        className={cn(
          'min-w-0 hover:text-brand-ink hover:underline',
          username == null ? 'font-mono text-small break-all' : 'text-small font-bold'
        )}
        title={id}
      >
        {label}
      </Link>
      <CopyButton text={label} aria-label={username == null ? 'Copy identity id' : 'Copy username'} />
      {active && <YouTag />}
    </span>
  )
}

/** Creator view before the lock: pick joins that add up to exactly 1000 DASH, in share order */
function LockSelector ({ state, relock = false, onCancel, onPublished }: { state: PoolState, relock?: boolean, onCancel?: () => void, onPublished?: () => void }): ReactNode {
  const { activeIdentity } = useWallet()
  const { settings, toggleBan } = useSettings()
  const { ref } = useGeneration()
  const { network } = useNetwork()
  const { notify } = useToast()
  // The lock to start from; a re-lock supersedes it, and a released lock still seeds the selection
  const previous = state.lock ?? state.releasedLock
  // A join whose committed coin was spent can never register, so it cannot be picked at all — the
  // roster shows why, and the checkbox stays disabled instead of failing later at broadcast
  const spentJoinIds = new Set(state.joins
    .filter(join => join.inputs.some(outpoint => state.spentInputs.has(`${outpoint.txid}:${outpoint.vout}`)))
    .map(join => join.id))
  const [selected, setSelected] = useState<string[]>((relock && previous != null
    ? sharesForRelock(previous, state.joins, state.allJoins)
    : []).filter(id => !spentJoinIds.has(id)))
  const [confirming, setConfirming] = useState(false)
  // One member's share expanded at a time, the same Details the rosters show
  const [details, setDetails] = useState<string | null>(null)
  const creatorPays = state.pool.feePayer === 'creator'
  const [feeUtxos, setFeeUtxos] = useState<string[]>(
    // A re-lock reuses the fee inputs the creator already committed — retyping them would be a trap,
    // since the new lock would otherwise be rejected for a fee it already paid
    relock && (previous?.feeInputs?.length ?? 0) > 0
      ? previous!.feeInputs!.map(op => `${op.txid}:${op.vout}`)
      : ['']
  )
  const [feeChangeAddress, setFeeChangeAddress] = useState(relock ? (previous?.feeChangeAddress ?? '') : '')

  const byId = new Map(state.joins.map(j => [j.id, j]))
  const chosen = selected.map(id => byId.get(id)).filter((j): j is Join => j != null)
  // Another pool may be collecting shares with the same owner key. Legal while neither is registered,
  // but only one of them can ever be mined — the fatal case (a live masternode's key) needs the chain.
  const summaries = usePoolSummaries()
  const conflicts = shareOwnerConflicts(
    chosen,
    (summaries.data ?? []).map(s => ({
      id: s.pool.id, name: s.pool.name, ownerAddresses: s.ownerAddresses, locked: s.lock != null
    })),
    state.pool.id
  )
  // Another pool that already locked has committed that share table: only one of us can register, and
  // its registration is the one already under way. A pool still forming is a warning, not a block.
  const lockedConflicts = conflicts.filter(c => c.locked)
  const openConflicts = conflicts.filter(c => !c.locked)
  // Optional index: while it is loading or unreachable `data` is null and the check is skipped
  const onchain = useOnchainShareOwners()
  const { problems: shareWarnings, unavailable: chainUnavailable } = useShareProblems(state, state.joins)
  const total = chosen.reduce((s, j) => s + j.amount, 0)
  const feeOutpoints = feeUtxos.map(parseOutpoint)
  const feeInputs = feeOutpoints.filter((o): o is Outpoint => o != null)
  const feeValues = useQuery({
    queryKey: ['lock-fee-outputs', state.pool.id, feeOutpoints.map(o => o == null ? '' : `${o.txid}:${o.vout}`)],
    queryFn: async () => await Promise.all(feeOutpoints.map(async o => o == null ? null : await backend.chain.getOutputValue(o))),
    enabled: creatorPays && feeOutpoints.some(o => o != null)
  })
  // A lock is final, so also check what can't be fixed afterwards: every selected member's UTXOs must
  // exist and cover their share plus their part of the fee, and the creator fee input must be there
  const funding = useQuery({
    queryKey: ['lock-funding', state.pool.id, selected, feeOutpoints.map(o => o == null ? '' : `${o.txid}:${o.vout}`), feeChangeAddress],
    queryFn: async () => {
      try {
        const change = feeChangeAddress.trim() === '' ? undefined : feeChangeAddress.trim()
        return backend.tx.buildRegistration(state.pool, chosen, await fetchInputValues(chosen, feeInputs), feeInputs, change).problems
      } catch (e) {
        return [errorMessage(e)]
      }
    },
    enabled: chosen.length > 0
  })
  const feeInputProblem = creatorPays
    ? feeUtxos.some(value => value.trim() !== '' && parseOutpoint(value) == null)
      ? 'Enter each fee UTXO as txid:vout'
      : new Set(feeOutpoints.filter((o): o is Outpoint => o != null).map(o => `${o.txid}:${o.vout}`)).size < feeOutpoints.filter(o => o != null).length
        ? 'The same fee UTXO is listed twice'
        : null
    : null
  // Generation 1's lock has no entries field, so the packed copies are only written where the schema has it
  const entries = lockSupportsEntries(ref) ? chosen.map(lockEntryOf) : null
  // Every per-share rule blocks the lock, not only the set-wide ones: a share that cannot reach the chain
  // must not be publishable into a lock, or the pool is stuck at Signing forever.
  const chosenWarnings = chosen.flatMap(join => shareWarnings.get(join.id) ?? [])
  const problems = chosen.length > 0
    ? [...new Set([
        ...selectionProblems(state.pool, chosen),
        ...chosenWarnings,
        ...(onchain.data?.ok === true ? onchainOwnerProblems(chosen, onchain.data.owners) : []),
        // A spent coin cannot be locked: the selection would be dead before anyone signs
        ...spentProblems(chosen, state.spentInputs),
        ...lockedConflicts.map(c => `${c.address} is already a share owner in ${c.poolName}, which has locked its shares`),
        // The mock backend's share addresses are placeholders, so only real data can be packed
        ...(entries != null && backend.mode === 'live' ? packingProblems(entries, network) : []),
        ...(funding.data ?? []),
        ...(feeInputProblem != null ? [feeInputProblem] : [])
      ])]
    : []
  const ready = chosen.length > 0 && problems.length === 0 && funding.data != null && !funding.isFetching
  const history = joinHistory(state.allJoins)

  const toggle = (id: string): void => {
    setSelected(list => list.includes(id) ? list.filter(x => x !== id) : [...list, id])
  }

  const writeLock = relock ? backend.platform.createRelock : backend.platform.createLock
  const lock = useWrite(async () => {
    if (activeIdentity == null) throw new Error('Connect your identity first')
    if (writeLock == null) throw new Error('This contract cannot re-lock yet')
    const feeChange = feeChangeAddress.trim()
    return await writeLock(activeIdentity, {
      poolId: state.pool.id,
      joinIds: selected,
      // The lock carries the accepted shares themselves, so an auditor does not need to resolve each join
      ...(entries != null ? { entries } : {}),
      ...(creatorPays
        ? { feeInputs, ...(feeChange !== '' ? { feeChangeAddress: feeChange } : {}) }
        : {})
    })
  })

  const submit = (): void => {
    lock.mutate(undefined, {
      onSuccess: () => {
        setConfirming(false)
        notify(relock ? 'Pool re-locked. Every member signs again.' : 'Pool locked. Members can sign now.')
        // Leave the re-lock view once the new lock is on chain, so the roster shows the fresh round
        if (relock) onPublished?.()
      },
      onError: e => notify(errorMessage(e), 'error')
    })
  }

  if (state.joins.length === 0) return <EmptyState title='No shares yet'>Send the pool link around to get members.</EmptyState>

  return (
    <div className='flex flex-col gap-5'>
      <div className='rounded-2xl bg-surface-2 p-4'>
        <div className='flex items-baseline justify-between gap-3 text-small'>
          <span><strong className='text-lead'>{formatDash(total)}</strong> <span className='text-muted'>selected of {formatDash(COLLATERAL)}</span></span>
          <span className='text-muted'>{chosen.length} / {MAX_SHARES} members</span>
        </div>
        <FillBar joined={total} className='mt-3' />
        <p className='mt-3 text-small text-muted'>The order you pick members in becomes the share order. It doesn’t change anyone’s rewards.</p>
      </div>

      <ChainCheckNote unavailable={chainUnavailable} />

      <ul className='flex flex-col gap-2'>
        {state.joins.map(join => {
          const index = selected.indexOf(join.id)
          const banned = settings.banList.includes(join.ownerId)
          const bad = shareWarnings.get(join.id) ?? []
          const spent = spentJoinIds.has(join.id)
          return (
            <li key={join.id}>
              <label className={cn(
                'flex items-center gap-3 rounded-2xl border px-4 py-3 transition-colors',
                spent ? 'cursor-not-allowed bg-surface-2/60 opacity-70' : 'cursor-pointer',
                !spent && bad.length > 0 ? 'border-red-ink/50 bg-red-soft/30' : !spent && index < 0 ? 'border-line/70 hover:border-brand/50' : index >= 0 && 'border-brand bg-brand-soft',
                banned && index < 0 && 'opacity-60'
              )}
              >
                <input type='checkbox' className='size-4 accent-[var(--brand)]' checked={index >= 0} disabled={spent} onChange={() => toggle(join.id)} />
                <span className='flex size-7 shrink-0 items-center justify-center rounded-full bg-surface text-tag font-bold'>
                  {index >= 0 ? index + 1 : ''}
                </span>
                <div className='min-w-0 flex-1'>
                  <IdentityChip
                    id={join.ownerId}
                    size='sm'
                    suffix={(
                      <>
                        {spent && <span className='rounded-full bg-red-soft px-2 py-0.5 text-tag text-red-ink'>Coin spent</span>}
                        {banned && <span className='rounded-full bg-red-soft px-2 py-0.5 text-tag text-red-ink'>Banned</span>}
                      </>
                    )}
                  />
                  <div className='mt-0.5'>
                    <ShareDates
                      firstAt={history.get(join.ownerId)?.firstAt ?? join.createdAt}
                      updatedAt={history.get(join.ownerId)?.updatedAt ?? join.createdAt}
                    />
                  </div>
                </div>
                <div className='flex items-center gap-2'>
                  <span className='font-bold'><Dash duffs={join.amount} /></span>
                  {/* Inside a label a click would toggle the checkbox, so the button stops it */}
                  <Button
                    size='sm'
                    onClick={e => {
                      e.preventDefault()
                      e.stopPropagation()
                      setDetails(details === join.id ? null : join.id)
                    }}
                  >
                    {details === join.id ? 'Hide' : 'Details'}
                  </Button>
                  <button type='button' className='text-tag text-muted hover:text-red-ink' onClick={e => { e.preventDefault(); toggleBan(join.ownerId) }}>
                    {banned ? 'Unban' : 'Ban'}
                  </button>
                </div>
              </label>
              <ProblemLines problems={bad} />
              {details === join.id && <div className='mt-3'><ShareDetails join={join} prevouts={state.prevouts} /></div>}
            </li>
          )
        })}
      </ul>

      {creatorPays && (
        <div className='flex flex-col gap-3 rounded-2xl bg-surface-2 p-4'>
          <div>
            <span className='text-small font-bold'>Creator fee UTXOs</span>
            <p className='mt-1 text-small text-muted'>
              They must cover the {formatDash(state.pool.fee)} registration fee. The rest goes to the change address.
            </p>
          </div>
          {feeUtxos.map((value, i) => (
            <div key={i} className='flex gap-2'>
              <Input
                value={value}
                onChange={e => setFeeUtxos(list => list.map((v, k) => k === i ? e.target.value : v))}
                placeholder='txid:vout'
                spellCheck={false}
                aria-label={`Fee UTXO ${i + 1}`}
                className='w-full font-mono text-small'
              />
              <span className='w-24 shrink-0 self-center text-right text-small text-muted'>
                {feeOutpoints[i] == null ? '' : feeValues.data?.[i] == null ? (feeValues.isFetching ? '…' : 'not found') : formatDash(feeValues.data[i] as number)}
              </span>
              {feeUtxos.length > 1 && (
                <button type='button' onClick={() => setFeeUtxos(list => list.filter((_, k) => k !== i))} className='px-2 text-muted hover:text-red-ink' aria-label={`Remove fee UTXO ${i + 1}`}>✕</button>
              )}
            </div>
          ))}
          <button type='button' onClick={() => setFeeUtxos(list => [...list, ''])} className='self-start text-small font-bold text-brand-ink hover:underline'>+ Add fee UTXO</button>
          <label className='flex flex-col gap-1'>
            <span className='text-small font-bold'>Fee change address</span>
            <Input value={feeChangeAddress} onChange={e => setFeeChangeAddress(e.target.value)} placeholder={addressPlaceholder(network)} spellCheck={false} />
            <span className='text-small text-muted'>Where the fee input’s change goes. Required when the UTXO is larger than the fee.</span>
          </label>
        </div>
      )}

      {problems.length > 0 && <Notice tone='warning' title='Not ready to lock'>{problems.join('. ')}.</Notice>}

      {openConflicts.length > 0 && (
        <Notice tone='warning' title={`Owner address also used by ${openConflicts.length === 1 ? 'another pool' : 'other pools'}`}>
          {openConflicts.map((conflict, i) => (
            <span key={conflict.joinId}>
              {i > 0 && ' '}
              <span className='font-mono break-all'>{conflict.address}</span> is a share owner in{' '}
              <Link to={`/pools/${conflict.poolId}`} className='font-bold text-brand-ink hover:underline'>{conflict.poolName}</Link>.
            </span>
          ))}{' '}
          Only one of the two pools can register; lock yours first to be the one that does.
        </Notice>
      )}

      {relock && (
        <Notice tone='warning' title='Re-locking replaces the current selection'>
          A new lock supersedes the one published {relativeTime(previous?.createdAt ?? 0)}. Every member signs
          consent and funding again — the current lock and its signatures stay on chain but stop counting. Nothing
          has been broadcast, so no coins move.
        </Notice>
      )}

      <Button colorScheme='brand' size='md' disabled={!ready} onClick={() => setConfirming(true)}>
        {chosen.length > 0 && funding.isFetching
          ? 'Checking members’ UTXOs…'
          : `${relock ? 'Re-lock' : 'Lock pool'} with ${chosen.length} members`}
      </Button>
      {relock && onCancel != null && (
        <Button size='md' onClick={onCancel}>Back to the current members</Button>
      )}

      <Dialog open={confirming} onOpenChange={setConfirming} title={relock ? 'Re-lock the pool?' : 'Lock the pool?'} maxWidth='md' horizontalMargin={12} className='!rounded-3xl dark:!border-line dark:!bg-surface'>
        <div className='flex flex-col gap-4 text-small'>
          <p className='text-muted'>
            {relock
              ? 'The new lock becomes the one that counts. Every member signs consent and funding again, and the signatures on the earlier round are ignored from then on.'
              : 'The lock is final. You can’t lock this pool again on this contract: if a member never signs or spends their coins, the pool stays unformed and you’ll need to create a new one.'}
          </p>
          <ol className='divide-y divide-line/70 rounded-2xl bg-surface-2 px-4'>
            {chosen.map((j, i) => (
              <li key={j.id} className='flex items-center justify-between gap-3 py-2.5'>
                <span className='flex items-center gap-2'><span className='text-muted'>{i + 1}.</span><IdentityChip id={j.ownerId} size='sm' /></span>
                <span className='font-bold'>{formatDash(j.amount)} <span className='font-normal text-muted'>· {rewardSharePercent(j.amount, state.pool.operatorReward).toFixed(1)}%</span></span>
              </li>
            ))}
          </ol>
          <Button colorScheme='brand' size='md' onClick={submit} disabled={lock.isPending}>{lock.isPending ? 'Publishing…' : (relock ? 'Publish re-lock' : 'Publish lock')}</Button>
        </div>
      </Dialog>
    </div>
  )
}

function LockedMembers ({ state }: { state: PoolState }): ReactNode {
  const { activeIdentity } = useWallet()
  const [open, setOpen] = useState<string | null>(null)
  const selectedIds = new Set(state.members.map(m => m.join.id))
  const others = state.joins.filter(j => !selectedIds.has(j.id))
  // What the pool has paid this member since its registration. Shared cache entry with the header.
  const { data: earnings } = usePoolEarnings(state)
  const showSigning = state.status === 'SIGNING'
  // A mined registration means these shares are on chain — the member's part is done, whatever the node
  // does later. The consent/funding chips stop meaning anything at that point, so this replaces them.
  const registered = state.regTx?.height != null
  const toggle = (id: string): void => setOpen(open === id ? null : id)
  const { problems, unavailable } = useShareProblems(state, [...state.members.map(m => m.join), ...others])
  const history = joinHistory(state.allJoins)

  return (
    <div className='flex flex-col gap-6'>
      <ChainCheckNote unavailable={unavailable} />
      <div>
        <h3 className='mb-2 text-small font-bold text-muted'>Selected members, in share order</h3>
        <ul className='divide-y divide-line/70'>
          {state.members.map(m => {
            const bad = problems.get(m.join.id) ?? []
            const earned = earnedForPayee(m.join.rewardAddress ?? m.join.refundAddress, earnings ?? [])
            return (
            <li key={m.join.id} className={cn('py-3', bad.length > 0 && 'bg-red-soft/40 px-3')}>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <span className='flex min-w-0 items-start gap-3'>
                  <span className='w-5 text-small text-muted'>{m.shareIndex + 1}</span>
                  {/* Signing state and dates sit under the identity: beside it they crowd the name and the
                      copy control on a narrow window */}
                  <span className='flex min-w-0 flex-col gap-1.5'>
                    <MemberIdentity id={m.join.ownerId} active={m.join.ownerId === activeIdentity} />
                    <span className='flex flex-wrap items-center gap-x-2 gap-y-1'>
                      {showSigning && (
                        <>
                          <Tick done={m.consent != null} label='Consent' />
                          <Tick done={m.funding != null} label='Funding' />
                        </>
                      )}
                      {registered && <Tick done label='Registered' />}
                      <ShareDates
                        firstAt={history.get(m.join.ownerId)?.firstAt ?? m.join.createdAt}
                        updatedAt={history.get(m.join.ownerId)?.updatedAt ?? m.join.createdAt}
                      />
                    </span>
                  </span>
                </span>
                <span className='flex items-center gap-4'>
                  <span className='text-right'>
                    <span className='block font-bold'><Dash duffs={m.join.amount} /></span>
                    <span className='block text-tag text-muted'>{rewardSharePercent(m.join.amount, state.pool.operatorReward).toFixed(1)}% of rewards</span>
                    {earned != null && (
                      <span className='block text-tag text-muted' title={earned.shared ? 'Two shares pay this address, so the total belongs to both' : 'Coinbase payouts to this share since the pool registered'}>
                        earned {formatDash(earned.rewards)}{earned.shared ? ' (shared)' : ''}
                      </span>
                    )}
                  </span>
                  <Button size='sm' onClick={() => toggle(m.join.id)}>{open === m.join.id ? 'Hide' : 'Details'}</Button>
                </span>
              </div>
              <ProblemLines problems={bad} />
              {open === m.join.id && <div className='mt-4'><ShareDetails join={m.join} prevouts={state.prevouts} /></div>}
            </li>
            )
          })}
        </ul>
      </div>
      {others.length > 0 && (
        <div>
          <h3 className='mb-2 text-small font-bold text-muted'>Not selected</h3>
          <ul className='divide-y divide-line/70 opacity-70'>
            {others.map(join => {
              const bad = problems.get(join.id) ?? []
              return (
              <li key={join.id} className={cn('py-2.5', bad.length > 0 && 'bg-red-soft/40 px-3')}>
                <div className='flex items-center justify-between gap-3'>
                  <span className='flex min-w-0 flex-col gap-1'>
                    <MemberIdentity id={join.ownerId} active={join.ownerId === activeIdentity} />
                    <ShareDates
                      firstAt={history.get(join.ownerId)?.firstAt ?? join.createdAt}
                      updatedAt={history.get(join.ownerId)?.updatedAt ?? join.createdAt}
                    />
                  </span>
                  <span className='flex items-center gap-3'>
                    <Dash duffs={join.amount} className='text-small font-semibold' />
                    <Button size='sm' onClick={() => toggle(join.id)}>{open === join.id ? 'Hide' : 'Details'}</Button>
                  </span>
                </div>
                <ProblemLines problems={bad} />
                {open === join.id && <div className='mt-4'><ShareDetails join={join} prevouts={state.prevouts} /></div>}
              </li>
              )
            })}
          </ul>
        </div>
      )}

    </div>
  )
}

function Tick ({ done, label }: { done: boolean, label: string }): ReactNode {
  return (
    <span className={cn('rounded-full px-2.5 py-1 text-tag font-semibold', done ? 'bg-mint-soft text-mint-ink' : 'bg-surface-2 text-muted')}>
      {done ? '✓ ' : ''}{label}
    </span>
  )
}
