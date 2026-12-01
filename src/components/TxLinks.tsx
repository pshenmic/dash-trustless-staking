import type { ReactNode } from 'react'
import { explorerTransactionUrl } from '../lib/explorer'
import { useNetwork } from '../lib/network'

const TXID = /^[0-9a-f]{64}$/

/**
 * Rule text where every txid is a Dashscan link. The message carries the full hash so there is
 * something to link to; the row only has room for the first eight characters, with the whole id in
 * the tooltip.
 */
export function TxLinks ({ text }: { text: string }): ReactNode {
  const { network } = useNetwork()
  return (
    <>
      {text.split(/([0-9a-f]{64})/g).map((part, index) =>
        TXID.test(part)
          ? (
            <a
              key={index}
              href={explorerTransactionUrl(part, network)}
              target='_blank'
              rel='noreferrer'
              title={part}
              className='font-mono underline decoration-dotted underline-offset-2 hover:text-brand-ink'
            >
              {part.slice(0, 8)}…
            </a>
            )
          : <span key={index}>{part}</span>
      )}
    </>
  )
}