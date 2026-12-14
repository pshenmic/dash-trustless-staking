import { describe, expect, test } from 'vitest'
import type { DashscanAddressTx } from './economics'
import { unspentOutputs } from './utxo'

const ADDRESS = 'yTestAddress'

const tx = (hash: string, vOut: Array<{ address: string, value: number }>, vIn: Array<{ prevTxHash: string, vOutIndex: number }> = []): DashscanAddressTx =>
  ({ hash, type: 'STANDARD', timestamp: '2026-12-15T00:00:00Z', vIn, vOut } as DashscanAddressTx)

describe('unspentOutputs', () => {
  test('lists the outputs paying the address, largest first', () => {
    const rows = [
      tx('aa', [{ address: ADDRESS, value: 150_00000000 }, { address: ADDRESS, value: 900_00000000 }]),
      tx('bb', [{ address: 'ySomeoneElse', value: 5_00000000 }])
    ]
    expect(unspentOutputs(rows, ADDRESS)).toEqual([
      { txid: 'aa', vout: 1, value: 900_00000000 },
      { txid: 'aa', vout: 0, value: 150_00000000 }
    ])
  })

  test('drops a coin the index itself marks as spent', () => {
    const spentRow = { hash: 'dd', type: 'STANDARD', timestamp: '2026-12-15T00:00:00Z', vOut: [{ address: ADDRESS, value: 70_00000000, spentTxId: 'ee' }] } as DashscanAddressTx
    expect(unspentOutputs([spentRow], ADDRESS)).toEqual([])
  })

  test('drops a coin a later transaction spent', () => {
    const rows = [
      tx('aa', [{ address: ADDRESS, value: 400_00000000 }]),
      tx('cc', [{ address: ADDRESS, value: 50_00000000 }], [{ prevTxHash: 'aa', vOutIndex: 0 }])
    ]
    expect(unspentOutputs(rows, ADDRESS)).toEqual([{ txid: 'cc', vout: 0, value: 50_00000000 }])
  })

  test('counts a coin once when the index repeats the transaction', () => {
    const row = tx('aa', [{ address: ADDRESS, value: 400_00000000 }])
    expect(unspentOutputs([row, row], ADDRESS)).toEqual([{ txid: 'aa', vout: 0, value: 400_00000000 }])
  })

  test('ignores a row without a hash, a zero output, and an input with no outpoint', () => {
    const rows = [
      { type: 'STANDARD', timestamp: '2026-12-15T00:00:00Z', vOut: [{ address: ADDRESS, value: 1_00000000 }] } as DashscanAddressTx,
      tx('bb', [{ address: ADDRESS, value: 0 }]),
      { hash: 'cc', type: 'STANDARD', timestamp: '2026-12-15T00:00:00Z', vIn: [{ prevTxHash: undefined, vOutIndex: 1 }] } as DashscanAddressTx
    ]
    expect(unspentOutputs(rows, ADDRESS)).toEqual([])
  })

  test('answers nothing for an address with no history', () => {
    expect(unspentOutputs([], ADDRESS)).toEqual([])
  })
})
