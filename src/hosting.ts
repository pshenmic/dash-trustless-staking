import { network } from './config'
import type { HostingServer, HostingTerms } from './data/types'
import type { Network } from './lib/types'
import type { OperatorProvider } from './operators'

/*
 * pshenmic.dev's hosting contract, per network (ids from ../pshenmic-masternode-hosting). Mainnet has
 * no hosting contract yet, so hosted operators are absent there: a creator brings their own BLS key.
 * Deploying that contract is what fills these in.
 */
const HOSTING: Record<Network, { contractId: string, ownerId: string, votingAddress: string }> = {
  testnet: {
    contractId: '48mAzzn5UV3vLLm1M5iXs9i2qrcvpBh1kv3imdTaRxhg',
    // Controller identity that owns the hosting contract; `terms` is a singleton on its `$ownerId` index
    ownerId: '9m1QYXVRyUpg99PyVD6DcdffuMhsJfgwLDxTeAg6PxDj',
    // The voting address whose key is loaded in the voting software (nodes.pshenmic.dev)
    votingAddress: 'ygVtwBQx7MiHS84FtX8CFTqgFBf8z25B2b'
  },
  mainnet: { contractId: '', ownerId: '', votingAddress: '' }
}

export const HOSTING_CONTRACT_ID = import.meta.env?.VITE_HOSTING_CONTRACT_ID ?? HOSTING[network].contractId
export const HOSTING_OWNER_ID = import.meta.env?.VITE_HOSTING_OWNER_ID ?? HOSTING[network].ownerId

/**
 * The voting address hosted pools pin to: the key the operator's voting software holds, kept beside the
 * hosting contract rather than derived from it. The governance tab offers shared voting only for pools
 * whose voting address matches it.
 */
export const HOSTING_VOTING_ADDRESS = import.meta.env?.VITE_VOTING_ADDRESS ?? HOSTING[network].votingAddress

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
          city: `${server.name} · ${server.region}`,
          operatorReward: terms.operatorRewardMin,
          votingAddress: HOSTING_VOTING_ADDRESS
        }))

  return {
    id: HOSTING_PROVIDER_ID,
    name: 'pshenmic.dev',
    url: terms?.url !== undefined && terms.url !== '' ? terms.url : FALLBACK_URL,
    description: terms?.description !== undefined && terms.description !== '' ? terms.description : FALLBACK_DESCRIPTION,
    keys
  }
}
