import { describe, expect, it } from 'vitest'
import type { DashscanAddressTx } from './economics'
import { findSpends } from './spent'

const COMMITTED = {
  txid: '8a73dca663ae727de52d7eb037fae106f2192e745c50e15b4945f3c8bea0c537',
  vout: 0
}
const OTHER = {
  txid: '500a38584df1bb21782b87dd5e66689d198ab495cf503d829d2660c9a50c1fc3',
  vout: 0
}

function tx (hash: string, height: number, at: string, inputs: Array<{ prevTxHash: string, vOutIndex: number }>): DashscanAddressTx {
  return { hash, type: 'CLASSIC', blockHeight: height, timestamp: at, vIn: inputs }
}

describe('findSpends', () => {
  it('finds the transaction that consumed the committed outpoint', () => {
    const spends = findSpends([
      tx('e821d349020040bc3d996c34f52692c35b6ecf84c0a099c31b162a738b6dd055', 1_601_354, '2026-11-30T13:40:39.000Z', [
        { prevTxHash: COMMITTED.txid, vOutIndex: 0 }
      ])
    ], [COMMITTED])
    expect(spends.get(`${COMMITTED.txid}:0`)).toMatchObject({
      txid: 'e821d349020040bc3d996c34f52692c35b6ecf84c0a099c31b162a738b6dd055',
      height: 1_601_354
    })
  })

  it('ignores a spend of another outpoint from the same address', () => {
    const spends = findSpends([
      tx('aaaa', 1_601_354, '2026-11-30T13:40:39.000Z', [{ prevTxHash: OTHER.txid, vOutIndex: 0 }])
    ], [COMMITTED])
    expect(spends.size).toBe(0)
  })

  it('keeps the earliest of two rows naming the same spend', () => {
    const spends = findSpends([
      tx('later', 1_601_400, '2026-11-30T15:00:00.000Z', [{ prevTxHash: COMMITTED.txid, vOutIndex: 0 }]),
      tx('earliest', 1_601_354, '2026-11-30T13:40:39.000Z', [{ prevTxHash: COMMITTED.txid, vOutIndex: 0 }])
    ], [COMMITTED])
    expect(spends.get(`${COMMITTED.txid}:0`)?.txid).toBe('earliest')
  })

  it('does not confuse outpoint indexes', () => {
    const spends = findSpends([
      tx('spent-vout-1', 100, '2026-11-30T13:40:39.000Z', [{ prevTxHash: COMMITTED.txid, vOutIndex: 1 }])
    ], [COMMITTED])
    expect(spends.size).toBe(0)
  })
})