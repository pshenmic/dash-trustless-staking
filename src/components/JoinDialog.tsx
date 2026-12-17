import { Dialog, Input } from 'dash-ui-kit/react'
import { Button } from './Button'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { backend } from '../data'
import { fetchAddressUtxos, dashscanHost } from '../data/dashscan'
import { fetchSpentOutpoints } from '../data/queries'
import { addressPlaceholder, decodeAddress } from '../lib/address'
import { mockRegisterOutput } from '../data/mock/mockBackend'
import { randomBase58, randomHex, seededRandom } from '../data/mock/mockHash'
import { useWrite } from '../hooks/data'
import { COLLATERAL, MAX_SHARES, MIN_SHARES } from '../lib/consensus'
import { duffsToDashString, formatBasisPoints, formatDash, parseDash } from '../lib/format'
import { entryFeeProblems, isTxid, rewardSharePercent, validateJoinInput, type JoinInput } from '../lib/rules'
import { useNetwork } from '../lib/network'
import type { Duffs, Join, Outpoint, Pool } from '../lib/types'
import { useWallet } from '../wallet/WalletContext'
import { errorMessage, useToast } from './Toast'
import { Field, Notice } from './ui'
import { TxLinks } from './TxLinks'

interface Props {
  pool: Pool
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The member's current join, when this is a top-up rather than a first join */
  initial?: Join | null
}

/** "txid:vout" → Outpoint */
export function parseOutpoint (value: string): Outpoint | null {
  const [txid, vout] = value.trim().split(':')
  if (txid == null || vout == null || !isTxid(txid) || !/^\d+$/.test(vout)) return null
  return { txid: txid.toLowerCase(), vout: Number(vout) }
}

export function JoinDialog ({ pool, open, onOpenChange, initial = null }: Props): ReactNode {
  const { activeIdentity } = useWallet()
  const { network, strict } = useNetwork()
  const { notify } = useToast()
  const [amountText, setAmountText] = useState('')
  const [fields, setFields] = useState({ ownerAddress: '', refundAddress: '', rewardAddress: '', changeAddress: '' })
  const [utxos, setUtxos] = useState<string[]>([''])
  const [touched, setTouched] = useState(false)
  const [findAddress, setFindAddress] = useState('')
  const [finding, setFinding] = useState(false)
  const [findError, setFindError] = useState<string | null>(null)
  const [findNote, setFindNote] = useState<string | null>(null)

  // A top-up pre-fills the current join: same addresses, same UTXOs, a larger amount
  useEffect(() => {
    if (!open) return
    setAmountText(initial == null ? '' : duffsToDashString(initial.amount))
    setFields(initial == null
      ? { ownerAddress: '', refundAddress: '', rewardAddress: '', changeAddress: '' }
      : {
          ownerAddress: initial.ownerAddress,
          refundAddress: initial.refundAddress,
          rewardAddress: initial.rewardAddress ?? '',
          changeAddress: initial.changeAddress
        })
    setUtxos(initial == null || initial.inputs.length === 0 ? [''] : initial.inputs.map(i => `${i.txid}:${i.vout}`))
    setTouched(false)
    setFindAddress('')
    setFindError(null)
    setFindNote(null)
  }, [open, initial?.id])

  /** Fills the UTXO list from an address the member holds, instead of making them hunt for txid:vout */
  const findUtxos = async (): Promise<void> => {
    const address = findAddress.trim()
    setFindError(null)
    setFindNote(null)
    if (decodeAddress(address, network) == null) {
      setFindError(`That is not a ${network} address`)
      return
    }
    setFinding(true)
    try {
      const found = await fetchAddressUtxos(dashscanHost(network), address)
      if (found == null) {
        setFindError('Dashscan could not be read, so the coins were not looked up. Paste the UTXOs by hand.')
        return
      }
      if (found.length === 0) {
        setFindNote('No unspent coins were found for that address in the history that was read — a coin can still be entered by hand.')
        return
      }
      setUtxos(found.map(utxo => `${utxo.txid}:${utxo.vout}`))
      setFindNote(`${found.length} unspent ${found.length === 1 ? 'coin' : 'coins'} found, ${formatDash(found.reduce((sum, utxo) => sum + utxo.value, 0))} in total.`)
    } finally {
      setFinding(false)
    }
  }

  const amount = parseDash(amountText)
  const input: JoinInput = { amount, ...fields }
  const errors = validateJoinInput(input, pool, network, strict)
  const outpoints = utxos.map(parseOutpoint)

  // Input values come from the chain (DAPI getTransaction of each funding tx)
  const values = useQuery({
    queryKey: ['outputs', outpoints.map(o => o == null ? '' : `${o.txid}:${o.vout}`)],
    queryFn: async () => await Promise.all(outpoints.map(async o => o == null ? null : await backend.chain.getOutputValue(o))),
    enabled: outpoints.some(o => o != null)
  })
  const knownTotal = (values.data ?? []).reduce<number>((s, v) => s + (v ?? 0), 0)
  // A coin that has already moved can never fund this share. The index is optional, so an unreachable
  // Dashscan leaves the join allowed and says it was not checked.
  const spends = useQuery({
    queryKey: ['join-spends', outpoints.map(o => o == null ? '' : `${o.txid}:${o.vout}`).join(',')],
    queryFn: async () => await fetchSpentOutpoints(outpoints.filter((o): o is Outpoint => o != null)),
    enabled: backend.mode === 'live' && outpoints.length > 0 && outpoints.every(o => o != null)
  })
  const spendProblems = [...(spends.data ?? [])].map(([key, spend]) => `Coin ${key} was spent in ${spend.txid}`)
  // The fee share depends on how many members the creator selects; plan for the largest share (2 members).
  // When the creator pays, members reserve nothing for it.
  const creatorPays = pool.feePayer === 'creator'
  const maxFeeShare = creatorPays ? 0 : Math.ceil(pool.fee / MIN_SHARES)
  const minFeeShare = creatorPays ? 0 : Math.floor(pool.fee / MAX_SHARES)
  const entryFee = pool.entryFee ?? 0
  // A pool published by another client can carry a fee above the cap or with no payout address: that
  // pool cannot pay its creator correctly, so this app refuses to join it
  const entryFeeIssue = entryFeeProblems(pool)[0] ?? null
  const needed = (amount ?? 0) + maxFeeShare + entryFee
  const utxoProblem = outpoints.some(o => o == null)
    ? 'Enter each UTXO as txid:vout'
    : values.data?.some(v => v == null) === true
      ? 'A UTXO was not found on chain'
      : values.data != null && knownTotal < needed
        ? `UTXOs total ${formatDash(knownTotal)}, need at least ${formatDash(needed)}`
        : null
  const duplicate = new Set(outpoints.filter(o => o != null).map(o => `${o.txid}:${o.vout}`)).size < outpoints.filter(o => o != null).length

  const valid = Object.keys(errors).length === 0 && utxoProblem == null && !duplicate && entryFeeIssue == null && values.data != null && spendProblems.length === 0

  const join = useWrite(async () => {
    if (activeIdentity == null) throw new Error('Connect your identity first')
    return await backend.platform.createJoin(activeIdentity, {
      poolId: pool.id,
      amount: amount as Duffs,
      ownerAddress: fields.ownerAddress.trim(),
      refundAddress: fields.refundAddress.trim(),
      // Optional contract fields are left out, never sent as undefined/null
      ...(fields.rewardAddress.trim() === '' ? {} : { rewardAddress: fields.rewardAddress.trim() }),
      inputs: outpoints.filter((o): o is Outpoint => o != null),
      changeAddress: fields.changeAddress.trim()
    })
  })

  const submit = (): void => {
    setTouched(true)
    if (!valid) return
    join.mutate(undefined, {
      onSuccess: () => {
        notify(initial == null ? 'Your share was submitted' : 'Your share was updated')
        onOpenChange(false)
      },
      onError: e => notify(errorMessage(e), 'error')
    })
  }

  const fillMock = (): void => {
    const random = seededRandom(Date.now() % 2 ** 31)
    const address = (): string => randomBase58(random, 34, 'y')
    setAmountText('200')
    setFields({ ownerAddress: address(), refundAddress: address(), rewardAddress: '', changeAddress: address() })
    const txid = randomHex(random, 32)
    mockRegisterOutput({ txid, vout: 0 }, 200 * 1e8 + pool.fee)
    setUtxos([`${txid}:0`])
  }

  const show = (key: keyof typeof errors): string | null => touched ? errors[key] ?? null : null
  const set = (key: keyof typeof fields) => (e: React.ChangeEvent<HTMLInputElement>) => setFields(f => ({ ...f, [key]: e.target.value }))

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={initial == null ? `Take a share in ${pool.name}` : `Update your share in ${pool.name}`}
      maxWidth='xl'
      horizontalMargin={12}
      className='max-h-[92dvh] overflow-y-auto !rounded-3xl dark:!border-line dark:!bg-surface'
    >
      <div className='flex flex-col gap-5'>
        <p className='text-small text-muted'>
          {initial == null
            ? <>Your share is final: it cannot be changed or withdrawn. Your coins stay in your wallet until every
                selected member has signed and the masternode registers.</>
            : <>This publishes a new share document that <span className='font-bold'>replaces</span> the one you have —
                a share cannot be edited in place. Raise the amount and add UTXOs; the previous document stops counting
                once this one is published.</>}
        </p>

        <Field label='Amount' error={show('amount')} hint={amount != null && amount <= COLLATERAL ? `${rewardSharePercent(amount, pool.operatorReward).toFixed(2)}% of the masternode rewards (after the ${formatBasisPoints(pool.operatorReward)} operator fee)` : '100 to 1000 DASH'} htmlFor='join-amount'>
          <Input id='join-amount' inputMode='decimal' placeholder='250' value={amountText} onChange={e => setAmountText(e.target.value)} prefix='DASH' />
        </Field>

        <Field label='Share owner address' error={show('ownerAddress')} hint='A new P2PKH address from your wallet. Its key signs your consent and, later, a dissolution.' htmlFor='join-owner'>
          <Input id='join-owner' value={fields.ownerAddress} onChange={set('ownerAddress')} placeholder={addressPlaceholder(network)} spellCheck={false} />
        </Field>

        <Field label='Refund address' error={show('refundAddress')} hint='Where your principal returns when the masternode dissolves. It can never change.' htmlFor='join-refund'>
          <Input id='join-refund' value={fields.refundAddress} onChange={set('refundAddress')} placeholder={`${addressPlaceholder(network)} (a cold wallet is a good choice)`} spellCheck={false} />
        </Field>

        <Field label='Reward address' optional error={show('rewardAddress')} hint='Where your share of the rewards goes. Defaults to the refund address.' htmlFor='join-reward'>
          <Input id='join-reward' value={fields.rewardAddress} onChange={set('rewardAddress')} placeholder={addressPlaceholder(network)} spellCheck={false} />
        </Field>

        {backend.mode === 'live' && (
          <div className='flex flex-col gap-2'>
            <Field
              label='Find UTXOs by address'
              optional
              error={findError ?? undefined}
              hint='Paste an address your wallet controls and its unspent coins are listed below. Only the recent history of that address is read, so a coin that does not appear can still be entered by hand.'
              htmlFor='join-find'
            >
              <div className='flex gap-2'>
                <div className='min-w-0 flex-1'>
                  <Input
                    id='join-find'
                    value={findAddress}
                    onChange={e => { setFindAddress(e.target.value); setFindError(null); setFindNote(null) }}
                    placeholder={addressPlaceholder(network)}
                    spellCheck={false}
                  />
                </div>
                <Button size='md' colorScheme='lightBlue' onClick={() => void findUtxos()} disabled={finding || findAddress.trim() === ''}>
                  {finding ? 'Looking…' : 'Find'}
                </Button>
              </div>
            </Field>
            {findNote != null && <div className='text-small text-muted'>{findNote}</div>}
          </div>
        )}

        <div className='flex flex-col gap-2'>
          <span className='text-small font-bold'>Your UTXOs</span>
          {utxos.map((value, i) => (
            <div key={i} className='flex gap-2'>
              <div className='min-w-0 flex-1'>
                <Input
                  value={value}
                  onChange={e => setUtxos(list => list.map((v, k) => k === i ? e.target.value : v))}
                  placeholder='txid:vout'
                  spellCheck={false}
                  aria-label={`UTXO ${i + 1}`}
                  className='w-full font-mono text-small'
                />
              </div>
              <span className='w-24 shrink-0 sm:w-32 self-center text-right text-small text-muted'>
                {outpoints[i] == null ? '' : values.data?.[i] == null ? (values.isFetching ? '…' : 'not found') : formatDash(values.data[i] as number)}
              </span>
              {utxos.length > 1 && (
                <button type='button' onClick={() => setUtxos(list => list.filter((_, k) => k !== i))} className='px-2 text-muted hover:text-red-ink' aria-label={`Remove UTXO ${i + 1}`}>✕</button>
              )}
            </div>
          ))}
          <button type='button' onClick={() => setUtxos(list => [...list, ''])} className='self-start text-small font-bold text-brand-ink hover:underline'>+ Add UTXO</button>
          <div className='text-small text-muted'>
            {creatorPays
              ? `They only need to cover your amount${entryFee > 0 ? ` and the ${formatDash(entryFee)} entry fee` : ''}; the pool creator pays the ${formatDash(pool.fee)} registration fee.`
              : `They must cover your amount, your share of the ${formatDash(pool.fee)} fee (${formatDash(minFeeShare)} to ${formatDash(maxFeeShare)} depending on the member count)${entryFee > 0 ? `, and the ${formatDash(entryFee)} entry fee` : ''}.`}
            {' '}Don’t spend them until the pool registers.
          </div>
          {spendProblems.map(problem => (
            <div key={problem} className='text-small text-red-ink'>· <TxLinks text={problem} /></div>
          ))}
          {spends.data === null && <div className='text-small text-muted'>These coins were not checked for spending — Dashscan could not be read.</div>}
          {entryFeeIssue != null && <div className='text-small text-red-ink'>{entryFeeIssue}</div>}
          {touched && (utxoProblem != null || duplicate) && <div className='text-small text-red-ink'>{duplicate ? 'The same UTXO is listed twice' : utxoProblem}</div>}
        </div>

        {entryFee > 0 && entryFeeIssue == null && (
          <Notice tone='info' title='Entry fee'>
            {formatDash(entryFee)} of every share goes to the pool creator, paid once when the pool registers.
            {' '}It is taken on top of your amount, never out of it.
          </Notice>
        )}

        <Field label='Change address' error={show('changeAddress')} hint={`Receives whatever your UTXOs hold beyond your amount${creatorPays ? '' : ' and fee'}${entryFee > 0 ? ' and entry fee' : ''}.`} htmlFor='join-change'>
          <Input id='join-change' value={fields.changeAddress} onChange={set('changeAddress')} placeholder={addressPlaceholder(network)} spellCheck={false} />
        </Field>

        {pool.earlyPenalty === 0 && (
          <Notice tone='warning' title='This pool has no early exit penalty'>
            Any member can dissolve the masternode at any time, at no cost beyond the fee.
          </Notice>
        )}

        <div className='flex flex-wrap items-center gap-3'>
          <Button colorScheme='brand' size='md' onClick={submit} disabled={join.isPending || activeIdentity == null}>
            {join.isPending ? 'Publishing…' : 'Submit share'}
          </Button>
          {backend.mode === 'mock' && (
            <button type='button' onClick={fillMock} className='text-small font-bold text-brand-ink hover:underline'>Fill with mock data</button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
