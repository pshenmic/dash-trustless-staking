import { afterEach, describe, expect, test, vi } from 'vitest'
import { connectExtension } from './extension'

/** A connected extension whose only variable is what it reports about its network */
function stubExtension (overrides: Record<string, unknown> = {}): void {
  vi.stubGlobal('window', {
    dashPlatformExtension: {
      signer: {
        connect: async () => ({ currentIdentity: 'id-1', identities: [{ identifier: 'id-1' }] }),
        signAndBroadcast: async () => ({ signedHash: '', signedBase64: '' }),
        ...overrides
      }
    }
  })
}

afterEach(() => { vi.unstubAllGlobals() })

describe('connectExtension', () => {
  test('refuses a wallet on another network', async () => {
    stubExtension({ getCoreBalance: async () => ({ balance: '0', network: 'mainnet' }) })
    await expect(connectExtension()).rejects.toThrow(/wallet is on mainnet, and this app is on testnet/)
  })

  test('accepts a wallet on the app’s network', async () => {
    stubExtension({ getCoreBalance: async () => ({ balance: '0', network: 'testnet' }) })
    await expect(connectExtension()).resolves.toEqual({ currentIdentity: 'id-1', identities: ['id-1'] })
  })

  test('does not block a login when the network cannot be read', async () => {
    stubExtension({ getCoreBalance: async () => { throw new Error('the backend is down') } })
    await expect(connectExtension()).resolves.toMatchObject({ currentIdentity: 'id-1' })
  })

  test('does not block a login on an extension that cannot report its network', async () => {
    stubExtension()
    await expect(connectExtension()).resolves.toMatchObject({ currentIdentity: 'id-1' })
  })
})
