import { Dialog, Input } from 'dash-ui-kit/react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { defaultGeneration } from '../contracts'
import { useUsername } from '../hooks/data'
import { pluralize } from '../lib/format'
import { useNetwork } from '../lib/network'
import {
  APP_CONNECT_MIN_PROTOCOL,
  PollTrigger,
  awaitWalletGrant,
  connectOverDapi,
  newWalletRequest,
  walletConnectionId,
  type WalletGrant
} from '../wallet/appConnect/connect'
import { useWallet } from '../wallet/WalletContext'
import { Button } from './Button'
import { QrCode } from './QrCode'
import { errorMessage, useToast } from './Toast'
import { Field, Notice } from './ui'

type WalletStep =
  | { step: 'code', uri: string, expiresAt: number }
  | { step: 'confirm', grant: WalletGrant }

const CREDITS_PER_DASH = 1e11

function allowanceText (grant: WalletGrant): string {
  const until = new Date(grant.expiresAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
  const dash = grant.totalBudget == null
    ? null
    : (Number(grant.totalBudget) / CREDITS_PER_DASH).toLocaleString(undefined, { maximumFractionDigits: 2 })
  return dash == null
    ? `This key may publish in this app until ${until}.`
    : `This key may publish in this app until ${until}, spending at most ${dash} DASH of credits.`
}

function secondsLeft (expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

/**
 * Login dialog. The Dash Platform Extension connects through its injected signer; a mobile Dash
 * wallet signs in through DashConnect (a `dashpay://connect` code); private-key login needs only the
 * authentication key. The encryption key existed for private chat, which is no longer in the app.
 */
export function LoginDialog (): ReactNode {
  const { loginOpen, closeLogin, loginWithPrivateKey, loginWithDashConnect, loginWithExtension } = useWallet()
  const { network } = useNetwork()
  const { notify } = useToast()
  const [authenticationKey, setAuthenticationKey] = useState('')
  const [showPrivate, setShowPrivate] = useState(false)
  const [pending, setPending] = useState<'private' | 'extension' | 'wallet' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wallet, setWallet] = useState<WalletStep | null>(null)
  const [walletStatus, setWalletStatus] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const abortRef = useRef<AbortController | null>(null)
  const grantRef = useRef<WalletGrant | null>(null)

  const dropGrant = useCallback(() => {
    grantRef.current?.privateKey.fill(0)
    grantRef.current = null
  }, [])

  const cancelWallet = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    dropGrant()
    setWallet(null)
    setWalletStatus('')
    setPending(null)
  }, [dropGrant])

  useEffect(() => {
    if (loginOpen) return
    abortRef.current?.abort()
    abortRef.current = null
    dropGrant()
    setWallet(null)
    setWalletStatus('')
    setAuthenticationKey('')
    setShowPrivate(false)
    setError(null)
    setPending(null)
  }, [loginOpen, dropGrant])

  useEffect(() => () => {
    abortRef.current?.abort()
    grantRef.current?.privateKey.fill(0)
  }, [])

  useEffect(() => {
    if (wallet?.step !== 'code') return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [wallet?.step])

  const submit = async (): Promise<void> => {
    setPending('private')
    setError(null)
    try {
      await loginWithPrivateKey(authenticationKey)
      notify('Logged in', 'success')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPending(null)
    }
  }

  const submitExtension = async (): Promise<void> => {
    setPending('extension')
    setError(null)
    try {
      await loginWithExtension()
      notify('Logged in with Dash Platform Extension', 'success')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPending(null)
    }
  }

  const startWallet = async (): Promise<void> => {
    setPending('wallet')
    setError(null)
    setShowPrivate(false)
    const abort = new AbortController()
    abortRef.current = abort
    try {
      const port = await connectOverDapi()
      const clock = await port.chainClock()
      if (clock.protocolVersion < APP_CONNECT_MIN_PROTOCOL) {
        throw new Error(`Dash Wallet login needs Platform protocol ${APP_CONNECT_MIN_PROTOCOL}, and this network runs ${clock.protocolVersion}. Use a private key instead.`)
      }
      const request = newWalletRequest({
        contractId: defaultGeneration.contractId,
        connectionId: walletConnectionId(),
        chainNow: clock.timeMs
      })
      setWallet({ step: 'code', uri: request.uri, expiresAt: request.expiresAt })
      setWalletStatus('Waiting for your wallet.')

      const trigger = new PollTrigger()
      const wake = (): void => {
        if (document.visibilityState === 'visible') trigger.fire()
      }
      window.addEventListener('focus', wake)
      document.addEventListener('visibilitychange', wake)
      try {
        const grant = await awaitWalletGrant(port, request, {
          signal: abort.signal,
          trigger,
          onStatus: status => setWalletStatus(status === 'answered'
            ? 'Your wallet answered. Checking its key.'
            : status === 'incomplete-read' ? 'Could not read every answer, trying again.' : 'Waiting for your wallet.')
        })
        if (abort.signal.aborted) {
          grant.privateKey.fill(0)
          return
        }
        grantRef.current = grant
        setWallet({ step: 'confirm', grant })
        setWalletStatus('')
      } finally {
        window.removeEventListener('focus', wake)
        document.removeEventListener('visibilitychange', wake)
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      setError(errorMessage(e))
      dropGrant()
      setWallet(null)
    } finally {
      if (abortRef.current === abort) abortRef.current = null
      setPending(current => current === 'wallet' ? null : current)
    }
  }

  const acceptWallet = async (): Promise<void> => {
    const grant = grantRef.current
    if (grant == null) return
    setPending('wallet')
    setError(null)
    try {
      await loginWithDashConnect(grant)
      grantRef.current = null
      setWallet(null)
      notify('Logged in with Dash Wallet', 'success')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setPending(null)
    }
  }

  const seconds = wallet?.step === 'code' ? secondsLeft(wallet.expiresAt, now) : 0
  const walletName = useUsername(wallet?.step === 'confirm' ? wallet.grant.identityId : '')

  return (
    <Dialog
      open={loginOpen}
      onOpenChange={open => { if (!open) closeLogin() }}
      title='Log in'
      maxWidth='md'
      horizontalMargin={12}
      className='max-h-[92dvh] overflow-y-auto !rounded-3xl dark:!border-line dark:!bg-surface'
    >
      <div className='flex flex-col gap-2'>
        {wallet == null && (
          <>
            <Button
              size='sm'
              colorScheme='brand'
              className='w-full justify-center'
              disabled={pending != null}
              onClick={() => { void submitExtension() }}
            >
              {pending === 'extension' ? 'Connecting…' : 'Login with Dash Extension'}
            </Button>

            <Button
              size='sm'
              colorScheme='lightBlue'
              className='w-full justify-center'
              disabled={pending != null}
              onClick={() => { void startWallet() }}
            >
              {pending === 'wallet' ? 'Connecting…' : 'Login with Dash Wallet'}
            </Button>

            <Button
              size='sm'
              colorScheme='lightBlue'
              className='w-full justify-center'
              disabled={pending != null}
              onClick={() => setShowPrivate(value => !value)}
            >
              {showPrivate ? 'Hide Private Key' : 'Login with Private Key'}
            </Button>

            {showPrivate && (
              <div className='flex flex-col gap-3 rounded-2xl border border-line p-3'>
                <Field
                  label='Authentication key'
                  hint='AUTHENTICATION key with HIGH or CRITICAL security.'
                  htmlFor='login-authentication-key'
                >
                  <Input
                    id='login-authentication-key'
                    type='password'
                    autoComplete='off'
                    spellCheck={false}
                    value={authenticationKey}
                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => setAuthenticationKey(e.target.value)}
                    placeholder='WIF or 64-character hex'
                  />
                </Field>

                <p className='text-tag text-muted'>
                  Signs your actions on Dash Platform {network}. Kept for this browser session only.
                </p>

                <Button
                  colorScheme='brand'
                  size='sm'
                  className='self-start'
                  disabled={pending != null || authenticationKey.trim() === ''}
                  onClick={() => { void submit() }}
                >
                  {pending === 'private' ? 'Looking up identity…' : 'Log in'}
                </Button>
              </div>
            )}
          </>
        )}

        {wallet?.step === 'code' && (
          <div className='flex flex-col gap-3'>
            <p className='text-small'>
              Scan this code with Dash Wallet to sign in. Keep it private: any wallet that scans it can answer.
            </p>
            <div className='mx-auto w-full max-w-60 rounded-2xl bg-white p-3'>
              <QrCode text={wallet.uri} label='Dash Wallet sign-in code' className='h-auto w-full' />
            </div>
            <p className='text-tag text-muted'>This code works for {pluralize(seconds, 'second')}.</p>
            <p className='text-tag text-muted'>{walletStatus}</p>
            <a href={wallet.uri} className='text-center text-small font-bold text-brand underline'>
              Open in Dash Wallet
            </a>
            <Button size='sm' colorScheme='lightBlue' className='w-full justify-center' onClick={cancelWallet}>
              Cancel
            </Button>
          </div>
        )}

        {wallet?.step === 'confirm' && (
          <div className='flex flex-col gap-3'>
            <Notice tone='info'>
              A wallet answered this sign-in. Continue only if you scanned the code with your own wallet.
            </Notice>
            <div className='flex flex-col gap-2 rounded-2xl border border-line p-3'>
              <div className='text-small font-bold'>Continue as</div>
              <div className={walletName == null ? 'font-mono text-tag break-all' : 'text-body font-bold'}>
                {walletName ?? wallet.grant.identityId}
              </div>
              <p className='text-tag text-muted'>{allowanceText(wallet.grant)}</p>
            </div>
            <Button
              size='sm'
              colorScheme='brand'
              className='w-full justify-center'
              disabled={pending != null}
              onClick={() => { void acceptWallet() }}
            >
              {pending === 'wallet' ? 'Signing in…' : 'Continue as this identity'}
            </Button>
            <Button size='sm' colorScheme='lightBlue' className='w-full justify-center' onClick={cancelWallet}>
              Cancel
            </Button>
          </div>
        )}

        {error != null && <Notice tone='error' title='Could not log in'>{error}</Notice>}
      </div>
    </Dialog>
  )
}
