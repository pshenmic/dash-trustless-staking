import { describe, expect, test } from 'vitest'
import { canRelock, type RelockInput } from './relock'

const base: RelockInput = {
  supported: true,
  isCreator: true,
  hasLock: true,
  registeredHeight: null,
  status: 'SIGNING'
}

describe('canRelock', () => {
  test('a locked, unmined pool can be re-locked by its creator', () => {
    expect(canRelock(base)).toBe(true)
  })

  test('an erroring pool is exactly the case this exists for', () => {
    expect(canRelock({ ...base, status: 'ERROR' })).toBe(true)
  })

  test('a contract without the lock_v2 type cannot re-lock', () => {
    expect(canRelock({ ...base, supported: false })).toBe(false)
  })

  test('only the creator, because the lock index names that identity', () => {
    expect(canRelock({ ...base, isCreator: false })).toBe(false)
  })

  test('a pool without a lock has nothing to replace', () => {
    expect(canRelock({ ...base, hasLock: false })).toBe(false)
  })

  test('a mined registration is final — a new lock would change nothing', () => {
    expect(canRelock({ ...base, registeredHeight: 1_589_000 })).toBe(false)
  })

  test('a dissolving or dissolved pool is past re-locking', () => {
    expect(canRelock({ ...base, status: 'DISSOLVING' })).toBe(false)
    expect(canRelock({ ...base, status: 'DISSOLVED' })).toBe(false)
  })
})