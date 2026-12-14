import { describe, expect, test } from 'vitest'
import { availableOperatorKeys, operatorKeyStatus, type OperatorKeyUsageLike } from './operatorKey'

const free: OperatorKeyUsageLike = { masternode: null, otherPools: [] }
const reserved: OperatorKeyUsageLike = { masternode: null, otherPools: [{ id: 'pool-1' }] }
const inUse: OperatorKeyUsageLike = { masternode: { proTxHash: 'ff'.repeat(32) }, otherPools: [] }

describe('operatorKeyStatus', () => {
  test('reads a free key, a key another pool named, and a key a masternode holds', () => {
    expect(operatorKeyStatus(free)).toBe('available')
    expect(operatorKeyStatus(reserved)).toBe('reserved')
    expect(operatorKeyStatus(inUse)).toBe('in-use')
  })

  test('is unknown until the usage is read', () => {
    expect(operatorKeyStatus(undefined)).toBeNull()
    expect(operatorKeyStatus(null)).toBeNull()
  })
})

describe('availableOperatorKeys', () => {
  const keys = [
    { pubKey: 'AA', city: 'Frankfurt' },
    { pubKey: 'bb', city: 'Amsterdam' },
    { pubKey: 'CC', city: 'Helsinki' }
  ]

  test('drops every key another pool already named, and every key a masternode holds', () => {
    const usages = new Map<string, OperatorKeyUsageLike>([
      ['aa', free],
      ['bb', reserved],
      ['cc', inUse]
    ])
    expect(availableOperatorKeys(keys, usages)).toEqual([{ pubKey: 'AA', city: 'Frankfurt' }])
  })

  test('matches keys case-insensitively — documents store lowercase hex', () => {
    expect(availableOperatorKeys(keys, new Map<string, OperatorKeyUsageLike>([['aa', free]]))).toEqual([{ pubKey: 'AA', city: 'Frankfurt' }])
  })

  test('offers nothing while the usage is unknown, instead of offering everything', () => {
    expect(availableOperatorKeys(keys, undefined)).toEqual([])
  })
})
