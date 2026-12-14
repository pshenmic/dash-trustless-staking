import { describe, expect, test } from 'vitest'
import { HOSTING_BY_NETWORK, HOSTING_CONTRACT_ID, HOSTING_OWNER_ID, HOSTING_VOTING_ADDRESS, buildHostingProvider } from './hosting'

const terms = {
  operatorRewardMin: 500,
  description: 'Hosted masternode operation',
  url: 'https://pshenmic.dev/hosting'
}

const fsn = { name: 'fsn-1', region: 'eu-central', operatorPubKey: 'ab'.repeat(48), status: 'AVAILABLE' as const }
const ams = { name: 'ams-2', region: 'eu-west', operatorPubKey: 'cd'.repeat(48), status: 'AVAILABLE' as const }

describe('buildHostingProvider', () => {
  test('maps the terms and available servers into operator keys', () => {
    const provider = buildHostingProvider(terms, [fsn, ams])

    expect(provider.id).toBe('pshenmic.dev')
    expect(provider.name).toBe('pshenmic.dev')
    expect(provider.url).toBe(terms.url)
    expect(provider.description).toBe(terms.description)
    expect(provider.keys).toHaveLength(2)
    expect(provider.keys[0]).toEqual({
      pubKey: ams.operatorPubKey,
      city: 'ams-2 · eu-west',
      operatorReward: 500,
      votingAddress: HOSTING_VOTING_ADDRESS,
      serverStatus: 'AVAILABLE'
    })
    expect(provider.keys[1]?.city).toBe('fsn-1 · eu-central')
  })

  test('sorts servers by name', () => {
    const provider = buildHostingProvider(terms, [fsn, ams])
    expect(provider.keys.map(key => key.city)).toEqual(['ams-2 · eu-west', 'fsn-1 · eu-central'])
  })

  test('offers nothing when the terms are missing', () => {
    const provider = buildHostingProvider(null, [fsn])
    expect(provider.keys).toEqual([])
    expect(provider.description).not.toBe('')
  })

  test('offers nothing when no servers are available', () => {
    expect(buildHostingProvider(terms, []).keys).toEqual([])
  })

  test('uses the testnet hosting contract and pshenmic.dev voting address', () => {
    expect(HOSTING_CONTRACT_ID).toBe('48mAzzn5UV3vLLm1M5iXs9i2qrcvpBh1kv3imdTaRxhg')
    expect(HOSTING_OWNER_ID).toBe('9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj')
    expect(HOSTING_VOTING_ADDRESS).toBe('ygVtwBQx7MiHS84FtX8CFTqgFBf8z25B2b')
  })

  test('carries one hosting contract per network, each with its own controller and voting address', () => {
    expect(HOSTING_BY_NETWORK.mainnet.contractId).toBe('5aaeXemy9rrAU8h5AXJSUXTJxKQrxTgDvjRGuKYUutf4')
    expect(HOSTING_BY_NETWORK.mainnet.ownerId).toBe('BjixEUbqeUZK7BRdqtLgjzwFBovx4BRwS2iwhMriiYqp')
    // The mainnet contract's terms carry this address as votingKeyId
    expect(HOSTING_BY_NETWORK.mainnet.votingAddress).toBe('Xkz6vHrbr7ZMVMysiH8XfWUp6LPh7oNCv4')
    for (const contract of Object.values(HOSTING_BY_NETWORK)) {
      expect(contract.contractId).not.toBe('')
      expect(contract.ownerId).not.toBe('')
      expect(contract.votingAddress).not.toBe('')
    }
  })

  test('names a server without a region by its name alone', () => {
    const bare = { name: 'us-1', region: '', operatorPubKey: 'ef'.repeat(48), status: 'PROVISIONING' as const }
    expect(buildHostingProvider(terms, [bare]).keys[0]?.city).toBe('us-1')
  })

  test('offers a server still being provisioned, and says so', () => {
    const booting = { name: 'us-1', region: '', operatorPubKey: 'ef'.repeat(48), status: 'PROVISIONING' as const }
    expect(buildHostingProvider(terms, [booting]).keys[0]?.serverStatus).toBe('PROVISIONING')
  })
})