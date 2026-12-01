import { describe, expect, it } from 'vitest'
import { canReleaseLock } from './release'

const ready = { supported: true, isCreator: true, hasLock: true, broadcast: false }

describe('canReleaseLock', () => {
  it('offers a release while the lock is still the pool fate', () => {
    expect(canReleaseLock(ready)).toBe(true)
  })

  it('withdraws it once the registration was broadcast — mempool or mined alike', () => {
    expect(canReleaseLock({ ...ready, broadcast: true })).toBe(false)
  })

  it('needs the contract type, the owner and a live lock', () => {
    expect(canReleaseLock({ ...ready, supported: false })).toBe(false)
    expect(canReleaseLock({ ...ready, isCreator: false })).toBe(false)
    expect(canReleaseLock({ ...ready, hasLock: false })).toBe(false)
  })
})