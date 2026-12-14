import type { DashPlatformSDK } from 'dash-platform-sdk'
import { toHex } from '../../lib/bytes'
import { HOSTING_CONTRACT_ID, HOSTING_ENABLED, HOSTING_OWNER_ID } from '../../hosting'
import type { HostingOptions, HostingServer, HostingSource, HostingTerms } from '../types'

const PAGE = 100

interface RawDocument {
  properties: Record<string, unknown>
}

function decodeTerms (doc: RawDocument): HostingTerms | null {
  const properties = doc.properties
  const operatorRewardMin = properties.operatorRewardMin
  if (typeof operatorRewardMin !== 'number' || !Number.isInteger(operatorRewardMin)) return null
  return {
    operatorRewardMin,
    description: typeof properties.description === 'string' ? properties.description : '',
    url: typeof properties.url === 'string' ? properties.url : ''
  }
}

/**
 * A server a creator may still choose: AVAILABLE, or PROVISIONING — a server still being set up whose key is
 * already allocated, which can register a pool before the node is up. RUNNING backs an existing masternode, so
 * its key belongs to that node. `region` is optional, so an absent one reads empty.
 */
export function decodeServer (doc: RawDocument): HostingServer | null {
  const properties = doc.properties
  if (properties.status !== 'AVAILABLE' && properties.status !== 'PROVISIONING') return null
  if (typeof properties.name !== 'string') return null
  const rawKey = properties.operatorPubKey
  if (!(rawKey instanceof Uint8Array) && !Array.isArray(rawKey)) return null
  const operatorPubKey = toHex(Uint8Array.from(rawKey as Uint8Array | number[]))
  if (operatorPubKey.length !== 96) return null
  return {
    name: properties.name,
    region: typeof properties.region === 'string' ? properties.region : '',
    operatorPubKey,
    status: properties.status
  }
}

/**
 * The statuses a creator may still pick: ready, or a server being set up whose key is already allocated.
 * RUNNING backs an existing masternode, so its key belongs to that node.
 */
const OFFERED_STATUSES = ['AVAILABLE', 'PROVISIONING'] as const

/** Reads pshenmic.dev's hosting contract: the singleton terms and the servers still open to a new pool */
export function createLiveHosting (sdk: DashPlatformSDK): HostingSource {
  return {
    async getOptions (): Promise<HostingOptions> {
      // No hosting contract on this network: nothing to offer, and no query to fail
      if (!HOSTING_ENABLED) return { terms: null, servers: [] }
      // One query per status, because the index is `status + $updatedAt` and an `in` needs it as the range
      const [termDocs, ...serverPages] = await Promise.all([
        sdk.documents.query(HOSTING_CONTRACT_ID, 'terms', [['$ownerId', '==', HOSTING_OWNER_ID]] as never, undefined as never, PAGE) as unknown as RawDocument[],
        ...OFFERED_STATUSES.map(async status =>
          await sdk.documents.query(HOSTING_CONTRACT_ID, 'server', [['status', '==', status]] as never, undefined as never, PAGE) as unknown as RawDocument[])
      ])
      const serverDocs = serverPages.flat()
      const terms = termDocs.map(decodeTerms).find((value): value is HostingTerms => value != null) ?? null
      const servers = serverDocs
        .map(decodeServer)
        .filter((value): value is HostingServer => value != null)
      return { terms, servers }
    }
  }
}