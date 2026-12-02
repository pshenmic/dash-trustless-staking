import { Dialog, Tooltip } from 'dash-ui-kit/react'
import { Button } from '../Button'
import { useState, type ReactNode } from 'react'
import { backend } from '../../data'
import { useWrite } from '../../hooks/data'
import { canReleaseLock } from '../../lib/release'
import { errorMessage, useToast } from '../Toast'
import { useWallet } from '../../wallet/WalletContext'
import type { MemberState, PoolState } from '../../data/queries'
import { formatDash } from '../../lib/format'
import { rewardSharePercent } from '../../lib/rules'
import { Dash } from '../bits'
import { DissolveDialog } from '../DissolveDialog'
import { KeyValue, KeyValueList, Notice } from '../ui'

/**
 * System tab: withdrawing a lock (the pool owner) and the destructive exit (a share owner). It is only
 * mounted for those two roles, so a visitor never sees a control they cannot use.
 */
export function SystemTab ({ state, member }: { state: PoolState, member: MemberState | null }): ReactNode {
  const [dissolveOpen, setDissolveOpen] = useState(false)
  // A dissolved pool has no early period left to be inside of
  const live = state.status !== 'DISSOLVED'
  const inEarlyPeriod = live && state.registeredHeight != null &&
    state.height - state.registeredHeight < state.pool.earlyPeriodBlocks
  // A dissolution spends a registered masternode's collateral, so the registration has to be mined;
  // a locked pool that never broadcast one (an ERROR round, say) has nothing to dissolve yet
  const canDissolve = state.registeredHeight != null && state.status !== 'DISSOLVED' && state.status !== 'DISSOLVING'
  // Where the status itself explains the disabled button, rather than the missing registration
  const dissolveNote = state.status === 'DISSOLVED'
    ? 'This pool is already dissolved.'
    : state.status === 'DISSOLVING'
      ? 'A dissolution is already broadcast and confirming. Refunds arrive when it is mined.'
      : null
  const dissolveButton = (
    <Button
      colorScheme='red'
      variant='outline'
      size='md'
      disabled={!canDissolve}
      onClick={() => setDissolveOpen(true)}
    >
      Dissolve the pool…
    </Button>
  )

  return (
    <div className='flex flex-col gap-6'>
      {member != null && (
      <>
      <div className='rounded-2xl bg-surface-2 p-4'>
        <div className='text-small text-muted'>Your share</div>
        <div className='mt-1 text-[24px] leading-7 font-extrabold tracking-[-0.03em]'><Dash duffs={member.join.amount} /></div>
        <div className='mt-1 text-small text-muted'>
          {rewardSharePercent(member.join.amount, state.pool.operatorReward).toFixed(2)}% of the masternode rewards
        </div>
      </div>

      <section className='flex flex-col gap-3'>
        <div>
          <h3 className='text-small font-bold'>Leave the pool</h3>
          <p className='mt-1 text-small text-muted'>
            A unilateral dissolution refunds every member to their own refund address and ends the pool. It needs
            nobody else’s permission and is authorised by your share owner key alone.
          </p>
        </div>

        <KeyValueList>
          <KeyValue label='Your refund address' wide>
            <span className='font-mono text-small break-all'>{member.join.refundAddress}</span>
          </KeyValue>
          <KeyValue label='Early exit penalty'>
            {state.pool.earlyPenalty === 0
              ? 'None'
              : `${formatDash(state.pool.earlyPenalty)}${!live || state.registeredHeight == null ? '' : inEarlyPeriod ? ' (applies now)' : ' (early period over)'}`}
          </KeyValue>
          <KeyValue label='Network fee'>Paid by you, on top of any penalty</KeyValue>
        </KeyValueList>

        {canDissolve && inEarlyPeriod && state.pool.earlyPenalty !== 0 && (
          <Notice tone='warning' title='You are inside the early period'>
            Leaving now pays {formatDash(state.pool.earlyPenalty)} out of your share, split between the other members.
          </Notice>
        )}

        <div>
          {dissolveNote != null
            ? (
              <>
                {dissolveButton}
                <p className='mt-1 text-small text-muted'>{dissolveNote}</p>
              </>
              )
            : state.registeredHeight == null
              ? (
                // A disabled button takes no pointer events, so the tooltip hangs on a wrapper instead
                <Tooltip content='The pool is not registered yet.'>
                  <span className='inline-flex'>{dissolveButton}</span>
                </Tooltip>
                )
              : dissolveButton}
        </div>
      </section>

      <DissolveDialog state={state} member={member} open={dissolveOpen} onOpenChange={setDissolveOpen} />
      </>
      )}

      <ReleaseSection state={state} />
    </div>
  )
}

/**
 * Withdrawing a lock, offered whenever one is live and its registration is not broadcast — including an
 * ERROR pool, which is exactly the case that needs it: a member's coin moved, so the current round can
 * never register, and the creator must release before anyone can replace a share.
 */
function ReleaseSection ({ state }: { state: PoolState }): ReactNode {
  const { activeIdentity } = useWallet()
  const { notify } = useToast()
  const [open, setOpen] = useState(false)

  // Only the pool owner may withdraw a lock, and only before the registration is broadcast: once the
  // ProRegTx is out (mempool or mined) the shares are committed and a release would lie about the state
  const canRelease = canReleaseLock({
    supported: backend.platform.createRelease != null,
    isCreator: state.pool.ownerId === activeIdentity,
    hasLock: state.lock != null,
    broadcast: state.regTx != null
  })
  const release = useWrite(async () => {
    if (activeIdentity == null) throw new Error('Connect your identity first')
    if (state.lock == null || backend.platform.createRelease == null) throw new Error('This contract cannot release a lock')
    // The extension signs through a popup; if it never answers the dialog would sit on "Releasing…" forever
    return await Promise.race([
      backend.platform.createRelease(activeIdentity, { poolId: state.pool.id, lockId: state.lock.id }),
      new Promise<never>((_, reject) => setTimeout(
        () => reject(new Error('The extension did not answer. Approve the request in its popup, or check that it is unlocked, then try again.')),
        120_000
      ))
    ])
  })

  if (!canRelease) return null

  const publish = (): void => {
    release.mutate(undefined, {
      onSuccess: () => {
        setOpen(false)
        notify('Pool released. Members can replace their shares, then you lock again.')
      },
      onError: e => notify(errorMessage(e), 'error')
    })
  }

  return (
    <section className='flex flex-col gap-3'>
      <div>
        <Button
          colorScheme='gray'
          variant='outline'
          size='md'
          className='border-orange! text-orange-ink! hover:bg-orange-soft!'
          onClick={() => setOpen(true)}
        >
          Release the pool…
        </Button>
      </div>

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title='Release the pool?'
        maxWidth='md'
        horizontalMargin={12}
        className='!rounded-3xl dark:!border-line dark:!bg-surface'
      >
        <div className='flex flex-col gap-4 text-small'>
          <p className='text-muted'>
            The lock stops counting and the pool opens again. Members can replace their shares, then you select the
            members and lock once more — every signature from this round becomes irrelevant, and nothing has been
            broadcast, so no coins move.
          </p>
          <Button colorScheme='brand' size='md' onClick={publish} disabled={release.isPending}>
            {release.isPending ? 'Releasing…' : 'Release the pool'}
          </Button>
        </div>
      </Dialog>
    </section>
  )
}
