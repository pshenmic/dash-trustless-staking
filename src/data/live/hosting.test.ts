import { describe, expect, test } from 'vitest'
import { decodeServer } from './hosting'

const key = new Uint8Array(48).fill(7)

function doc (properties: Record<string, unknown>): { properties: Record<string, unknown> } {
  return { properties }
}

describe('decodeServer', () => {
  test('keeps an available server and reads a missing region as empty', () => {
    expect(decodeServer(doc({ status: 'AVAILABLE', name: 'us-1', operatorPubKey: key }))).toEqual({
      name: 'us-1',
      region: '',
      operatorPubKey: '07'.repeat(48),
      status: 'AVAILABLE'
    })
  })

  test('keeps a server still being provisioned — its key is allocated and can register', () => {
    expect(decodeServer(doc({ status: 'PROVISIONING', name: 'us-1', operatorPubKey: key }))).toMatchObject({
      name: 'us-1',
      status: 'PROVISIONING'
    })
  })

  test('drops a server that already backs a masternode, and one with an unknown status', () => {
    expect(decodeServer(doc({ status: 'RUNNING', name: 'us-1', operatorPubKey: key }))).toBeNull()
    expect(decodeServer(doc({ status: 'ONLINE', name: 'us-1', operatorPubKey: key }))).toBeNull()
  })

  test('drops a server without a usable operator key', () => {
    expect(decodeServer(doc({ status: 'AVAILABLE', name: 'us-1', operatorPubKey: new Uint8Array(8) }))).toBeNull()
    expect(decodeServer(doc({ status: 'AVAILABLE', name: 'us-1', region: 'eu' }))).toBeNull()
  })
})
