import type { DashscanAddressTx } from '../lib/economics'
import type { DashscanBlock, DashscanMasternode, DashscanSnapshot, DashscanTransaction } from '../lib/stats'
import { unspentOutputs, type AddressUtxo } from '../lib/utxo'

/*
 * Dashscan's public API, called straight from the browser (it answers `access-control-allow-origin: *`).
 * Only the /stats page uses it, and only after the visitor presses the button.
 */

const TIMEOUT_MS = 20_000
const PAGE_SIZE = 100

interface Page<T> {
  resultSet: T[]
  pagination?: { page: number, limit: number, total: number }
}

export function dashscanHost (network: string): string {
  return network === 'mainnet' ? 'https://dashscan.pshenmic.dev' : 'https://testnet.dashscan.pshenmic.dev'
}

async function getJson<T> (url: string, timeoutMs = TIMEOUT_MS): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } })
    if (!response.ok) throw new Error(`Dashscan answered ${response.status}`)
    return await response.json() as T
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') throw new Error('Dashscan did not answer in time')
    throw e instanceof Error ? e : new Error(String(e))
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Pagination is ascending, one-based and page*limit based, so the newest rows are the last page —
 * computed from the total the first request reports.
 */
async function newestPage<T> (host: string, path: string, size = PAGE_SIZE): Promise<T[]> {
  const first = await getJson<Page<T>>(`${host}${path}?limit=1`)
  const total = first.pagination?.total ?? first.resultSet.length
  const page = Math.max(1, Math.ceil(total / size))
  const last = await getJson<Page<T>>(`${host}${path}?limit=${size}&page=${page}`)
  return last.resultSet
}

/**
 * The unspent outputs paying an address, from the pages of its history that are read. `null` means the
 * index could not be answered — never read as an empty wallet.
 */
export async function fetchAddressUtxos (host: string, address: string, maxPages = 10): Promise<AddressUtxo[] | null> {
  try {
    return unspentOutputs(await fetchAddressTransactions(host, address, 0, maxPages), address)
  } catch {
    return null
  }
}

export async function fetchDashscanSnapshot (host: string): Promise<DashscanSnapshot> {
  const [masternodes, blocks, transactions, supply] = await Promise.all([
    // Any explicit `limit` is rejected on this route; the default page already holds the whole list
    getJson<Page<DashscanMasternode>>(`${host}/masternodes`).then(page => page.resultSet),
    newestPage<DashscanBlock>(host, '/blocks'),
    newestPage<DashscanTransaction>(host, '/transactions'),
    getJson<{ totalSupply: string }>(`${host}/supply`)
  ])
  return {
    masternodes,
    blocks,
    transactions,
    totalSupply: supply.totalSupply ?? '0',
    fetchedAt: Date.now()
  }
}

/**
 * An address's transactions, walking backwards from the newest page until the page's oldest payout is
 * older than `sinceHeight`. Ascending list, so the newest rows are the last page.
 *
 * A height rather than a timestamp: the caller is asking "since this share existed", and a reused
 * address must not hand back payouts from before its pool registered.
 */
export async function fetchAddressTransactions (host: string, address: string, sinceHeight: number, maxPages = 4): Promise<DashscanAddressTx[]> {
  const path = `/address/${encodeURIComponent(address)}/transactions`
  const first = await getJson<Page<DashscanAddressTx>>(`${host}${path}?limit=1`)
  const total = first.pagination?.total ?? 0
  if (total === 0) return []

  const collected: DashscanAddressTx[] = []
  let page = Math.max(1, Math.ceil(total / PAGE_SIZE))
  for (let i = 0; i < maxPages && page >= 1; i++, page--) {
    const chunk = await getJson<Page<DashscanAddressTx>>(`${host}${path}?limit=${PAGE_SIZE}&page=${page}`)
    collected.push(...chunk.resultSet)
    const heights = chunk.resultSet.map(tx => tx.blockHeight).filter((h): h is number => typeof h === 'number')
    if (heights.length === 0 || Math.min(...heights) < sinceHeight) break
  }
  return collected
}

/** A masternode row's payee, as the benchmark sample needs it — nothing else is read */
export interface MasternodePayeeRow {
  proTxHash: string
  /** Comma-separated when several nodes pay one address */
  payee: string
  /** ENABLED or POSE_BANNED: a banned node is not paid, so it cannot set the median */
  status: string
}

let payeeRows: { at: number, rows: MasternodePayeeRow[] | null } | null = null
const PAYEE_TTL_MS = 10 * 60_000

/**
 * Every registered masternode's payee address. Null when the index is unreachable, and the caller
 * must then drop the benchmark instead of inventing one.
 */
export async function fetchMasternodePayeeRows (host: string): Promise<MasternodePayeeRow[] | null> {
  if (payeeRows != null && Date.now() - payeeRows.at < PAYEE_TTL_MS) return payeeRows.rows
  let rows: MasternodePayeeRow[] | null = null
  try {
    const page = await getJson<Page<{ proTxHash?: string, payee?: string, status?: string }>>(`${host}/masternodes`)
    rows = page.resultSet.map(row => ({
      proTxHash: String(row.proTxHash ?? ''),
      payee: String(row.payee ?? ''),
      status: String(row.status ?? '')
    }))
  } catch {
    rows = null
  }
  payeeRows = { at: Date.now(), rows }
  return rows
}

/** One masternode's owner keys: `keyIDOwner` for a plain node, every share's `keyIDOwner` for a shared one */
export interface MasternodeOwnerRow {
  proTxHash: string
  owners: string[]
}

const OWNERS_TTL_MS = 5 * 60_000
/** A failed probe is remembered briefly, so a pool page polling every few seconds does not hammer it */
const OWNERS_FAILURE_TTL_MS = 60_000
const OWNERS_TIMEOUT_MS = 3_000

let ownerRows: { at: number, rows: MasternodeOwnerRow[] | null, ttl: number } | null = null

/**
 * Every registered masternode's owner keys. This is the only client-reachable index of share owner
 * keys — a `protx diff` entry carries `keyIDVoting` but never `keyIDOwner`.
 *
 * Returns null when the index is unreachable: the check built on it is optional, so a caller must
 * treat null as "not checked", never as "nothing is taken".
 */
export async function fetchMasternodeOwnerRows (host: string): Promise<MasternodeOwnerRow[] | null> {
  const now = Date.now()
  if (ownerRows != null && now - ownerRows.at < ownerRows.ttl) return ownerRows.rows

  try {
    const page = await getJson<Page<DashscanMasternode>>(`${host}/masternodes`, OWNERS_TIMEOUT_MS)
    const rows = page.resultSet.map(row => ({
      proTxHash: String(row.proTxHash).toLowerCase(),
      owners: String(row.ownerAddress ?? '').split(',').map(address => address.trim()).filter(address => address !== '')
    }))
    ownerRows = { at: now, rows, ttl: OWNERS_TTL_MS }
    return rows
  } catch {
    ownerRows = { at: now, rows: null, ttl: OWNERS_FAILURE_TTL_MS }
    return null
  }
}
/** One Core governance proposal as the index decodes it */
export interface DashscanProposal {
  hash: string
  name: string
  paymentAddress: string
  paymentAmount: number
  /** The vote window, unix seconds */
  startEpoch: number
  endEpoch: number
  yesCount: number
  noCount: number
  abstainCount: number
  /** Net yes − no across the network */
  absoluteYesCount: number
  enoughVotes: boolean
}

const PROPOSALS_TTL_MS = 5 * 60_000
const PROPOSALS_FAILURE_TTL_MS = 60_000
let proposalsCache: { at: number, host: string, rows: DashscanProposal[] | null, ttl: number } | null = null

/**
 * Every proposal the index knows, for names and for the hash check before a vote is recorded.
 *
 * Null when it could not be read. Governance must keep working without it: a choice is a Platform
 * document, and the operator's watcher is what validates a proposal against Core.
 */
export async function fetchProposals (host: string): Promise<DashscanProposal[] | null> {
  if (proposalsCache != null && proposalsCache.host === host && Date.now() - proposalsCache.at < proposalsCache.ttl) {
    return proposalsCache.rows
  }
  try {
    const rows = await getJson<DashscanProposal[]>(`${host}/governance/proposals`, 10_000)
    const value = rows.filter(row => typeof row.hash === 'string' && row.hash !== '')
    proposalsCache = { at: Date.now(), host, rows: value, ttl: PROPOSALS_TTL_MS }
    return value
  } catch {
    proposalsCache = { at: Date.now(), host, rows: null, ttl: PROPOSALS_FAILURE_TTL_MS }
    return null
  }
}
