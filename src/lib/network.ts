import { network as liveNetwork } from '../config'
import { backend } from '../data'
import { useSettings } from './settings'

/**
 * Live data is on the build's network (VITE_NETWORK) whatever Settings says; mock data follows Settings.
 */
export function useNetwork (): { network: 'testnet' | 'mainnet', strict: boolean } {
  const { settings } = useSettings()
  return backend.mode === 'live' ? { network: liveNetwork, strict: true } : { network: settings.network, strict: false }
}
