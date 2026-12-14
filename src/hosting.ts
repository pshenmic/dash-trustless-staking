import { network } from './config'
import type { HostingServer, HostingTerms } from './data/types'
import type { Network } from './lib/types'
import type { OperatorProvider } from './operators'

/*
 * pshenmic.dev's hosting contract, per network (ids from ../pshenmic-masternode-hosting). Mainnet has
 * no hosting contract yet, so hosted operators are absent there: a creator brings their own BLS key.
 * Deploying that contract is what fills these in.
 */
export interface HostingContract {
  /** pshenmic.dev's Platform contract: the `terms` singleton and one document per server */
  contractId: string
  /** Controller identity that owns it; `terms` is read as a singleton on its `$ownerId` index */
  ownerId: string
  /** The address whose key the operator's voting software holds (nodes.pshenmic.dev) */
  votingAddress: string
}

/** One hosting contract per network; mainnet's terms carry this same address as `votingKeyId` */
export const HOSTING_BY_NETWORK: Record<Network, HostingContract> = {
  testnet: {
    contractId: '48mAzzn5UV3vLLm1M5iXs9i2qrcvpBh1kv3imdTaRxhg',
    ownerId: '9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj',
    votingAddress: 'ygVtwBQx7MiHS84FtX8CFTqgFBf8z25B2b'
  },
  mainnet: {
    contractId: '5aaeXemy9rrAU8h5AXJSUXTJxKQrxTgDvjRGuKYUutf4',
    ownerId: 'BjixEUbqeUZK7BRdqtLgjzwFBovx4BRwS2iwhMriiYqp',
    // Decoded from that contract's terms.terms.votingKeyId, so the chain is the source of this address
    votingAddress: 'Xkz6vHrbr7ZMVMysiH8XfWUp6LPh7oNCv4'
  }
}

const hosting = HOSTING_BY_NETWORK[network]

export const HOSTING_CONTRACT_ID = import.meta.env?.VITE_HOSTING_CONTRACT_ID ?? hosting.contractId
export const HOSTING_OWNER_ID = import.meta.env?.VITE_HOSTING_OWNER_ID ?? hosting.ownerId

/**
 * The voting address hosted pools pin to: the key the operator's voting software holds, kept beside the
 * hosting contract rather than derived from it. The governance tab offers shared voting only for pools
 * whose voting address matches it.
 */
export const HOSTING_VOTING_ADDRESS = import.meta.env?.VITE_VOTING_ADDRESS ?? hosting.votingAddress

/** Whether this network has a hosting contract to read; false hides the hosted-operator option */
export const HOSTING_ENABLED = HOSTING_CONTRACT_ID !== '' && HOSTING_OWNER_ID !== ''

export const HOSTING_PROVIDER_ID = 'pshenmic.dev'

const FALLBACK_DESCRIPTION = 'Hosted masternode operation. pshenmic.dev runs the server and sets its address after registration.'
const FALLBACK_URL = 'https://pshenmic.dev'

/**
 * Builds the operator entry the create form uses. The contract's terms fix the fee; each AVAILABLE
 * server contributes one operator key. Without terms there is nothing a creator can agree to, so no
 * keys are offered.
 */
export function buildHostingProvider (terms: HostingTerms | null, servers: HostingServer[]): OperatorProvider {
  const keys = terms == null
    ? []
    : servers
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(server => ({
          pubKey: server.operatorPubKey.toLowerCase(),
          city: server.region === '' ? server.name : `${server.name} · ${server.region}`,
          operatorReward: terms.operatorRewardMin,
          votingAddress: HOSTING_VOTING_ADDRESS,
          serverStatus: server.status
        }))

  return {
    id: HOSTING_PROVIDER_ID,
    name: 'pshenmic.dev',
    url: terms?.url !== undefined && terms.url !== '' ? terms.url : FALLBACK_URL,
    description: terms?.description !== undefined && terms.description !== '' ? terms.description : FALLBACK_DESCRIPTION,
    keys
  }
}
