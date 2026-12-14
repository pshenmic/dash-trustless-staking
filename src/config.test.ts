import { beforeEach, describe, expect, test, vi } from 'vitest'
import { dapiEndpoints, settingsStorageKey } from './config'

function fakeStorage (initial: Record<string, string> = {}): Pick<Storage, 'getItem'> {
  return { getItem: key => initial[key] ?? null }
}

describe('dapiEndpoints', () => {
  beforeEach(() => { vi.unstubAllGlobals() })

  test('reads this network’s settings key and adds a scheme to a bare host', () => {
    vi.stubGlobal('localStorage', fakeStorage({
      [settingsStorageKey]: JSON.stringify({ dapiEndpoints: ['68.67.122.11:1443'] })
    }))
    expect(dapiEndpoints()).toEqual(['https://68.67.122.11:1443'])
  })

  test('ignores endpoints the other network saved under the unscoped key', () => {
    // A browser that used the app on testnet keeps {"network":"testnet","dapiEndpoints":[<testnet node>]}
    vi.stubGlobal('localStorage', fakeStorage({
      'dts:settings': JSON.stringify({ network: 'testnet', dapiEndpoints: ['https://68.67.122.11:1443'], banList: [] })
    }))
    expect(dapiEndpoints()).toEqual([])
  })

  test('answers no endpoints when storage cannot be read', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('storage denied') } })
    expect(dapiEndpoints()).toEqual([])
  })
})
