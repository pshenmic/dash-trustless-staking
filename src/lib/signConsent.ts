import { Network as CoreNetwork, PrivateKey } from 'dash-core-sdk'
import { base64 } from '@scure/base'
import { network } from '../config'
import { addressToKeyId } from './address.js'
import { fromHex, toHex } from './bytes.js'
import { signCompact } from './compactSignature.js'
import { rawDigest } from './registration.js'

/** The SDK's network enum for this build: its address helpers take a different type with other values */
const CORE_NETWORK = network === 'mainnet' ? CoreNetwork.Mainnet : CoreNetwork.Testnet

export type SignConsentResult = { ok: true, signature: string } | { ok: false, error: string }

/**
 * Signs a consent digest in the browser with a private key the user pastes. Accepts a WIF or a
 * 64-character hex key and refuses any key that does not own the share, so a wrong paste cannot
 * produce a signature the pool would reject.
 */
export function signConsentWithKey (privateKeyText: string, consentHash: string, ownerAddress: string): SignConsentResult {
  let key: PrivateKey

  try {
    const text = privateKeyText.trim()
    key = /^[0-9a-fA-F]{64}$/.test(text)
      ? new PrivateKey(fromHex(text), CORE_NETWORK, true)
      : PrivateKey.fromWIF(text)
  } catch {
    return { ok: false, error: 'Not a valid WIF or 64-character hex private key' }
  }

  const keyId = key.getPublicKey().getPublicKeyHash()
  const expected = toHex(addressToKeyId(ownerAddress, network))

  if (keyId !== expected) {
    return { ok: false, error: `This key owns another address (${keyId.slice(0, 8)}…), not your share owner ${expected.slice(0, 8)}…` }
  }

  return { ok: true, signature: base64.encode(fromHex(signCompact(rawDigest(consentHash), key))) }
}
