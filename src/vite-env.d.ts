/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Registration transaction fee for new pools, in DASH (default 0.0002) */
  readonly VITE_REGISTRATION_FEE?: string
  /** The current generation's data contract on the build's network (src/data/generations/generation-1.json) */
  readonly VITE_CONTRACT_ID?: string
  /** 'mainnet' or 'testnet'; anything else means testnet */
  readonly VITE_NETWORK?: string
  /** Default backend: 'mock' or 'live'. Settings can override it per browser. */
  readonly VITE_BACKEND?: string
  /** pshenmic.dev hosting contract on the build's network; empty hides hosted operators */
  readonly VITE_HOSTING_CONTRACT_ID?: string
  readonly VITE_HOSTING_OWNER_ID?: string
  /** Voting address whose key the hosting software holds, for hosted pools */
  readonly VITE_VOTING_ADDRESS?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
