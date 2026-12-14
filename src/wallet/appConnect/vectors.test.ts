import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { describe, expect, it } from 'vitest'
import { openAppConnectPayload } from './crypto'
import { parseAppConnectUri } from './request'
import { buildAppConnectVectors, renewVectorRequest, vectorKeys, yapprVectorRequest } from './test-helpers'
import fixture from './vectors.json'

/**
 * The published interop vectors. `vectors.json` is what the code produces, and the wallet teams
 * embed the same JSON in docs/APP_CONNECT_PROFILE.md.
 */
function toBuffer (bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

describe('App Connect v2 test vectors', () => {
  it('reproduces vectors.json exactly', async () => {
    expect(await buildAppConnectVectors()).toEqual(fixture)
  })

  it('parses the published URIs back to the vector requests', () => {
    const parsed = parseAppConnectUri(fixture.request.uri)
    expect(parsed.request).toEqual(yapprVectorRequest())
    expect(parsed.network).toBe('devnet')
    expect(parsed.callbackUrl).toBe(`https://yap.pr/connect?r=${fixture.request.appEphemeralPubKeyHash}`)
    expect(parseAppConnectUri(fixture.renewRequest.uri).request).toEqual(renewVectorRequest())
  })

  it('decrypts with an independent AES-256-GCM (WebCrypto)', async () => {
    const payload = hexToBytes(fixture.response.encryptedPayload)
    const key = await crypto.subtle.importKey(
      'raw',
      toBuffer(hexToBytes(fixture.response.sessionKey)),
      { name: 'AES-GCM' },
      false,
      ['decrypt']
    )
    const plaintext = new Uint8Array(await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(payload.subarray(0, 12)),
        additionalData: toBuffer(hexToBytes(fixture.response.aad))
      },
      key,
      toBuffer(payload.subarray(12))
    ))
    expect(bytesToHex(plaintext)).toBe(fixture.response.plaintext)
  })

  it('opens on the app side', async () => {
    const slots = await openAppConnectPayload({
      appEphemeralPrivateKey: vectorKeys.appEphemeralPrivateKey,
      ownerId: vectorKeys.ownerId,
      walletEphemeralPubKey: hexToBytes(fixture.response.walletEphemeralPubKey),
      encryptedPayload: hexToBytes(fixture.response.encryptedPayload)
    })
    expect(slots).toEqual(fixture.inputs.slotPrivateKeys.map(hexToBytes))
  })
})
