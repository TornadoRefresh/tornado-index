import { AbiError, dynamic, dynamicText, toAddress, toInt, word } from './abi.ts'
import { topic } from './keccak.ts'
import { POOLS, POOL_BY_ADDRESS } from './pools.ts'
import type { PackName } from './format.ts'

const T = {
  deposit: topic('Deposit(bytes32,uint32,uint256)'),
  withdrawal: topic('Withdrawal(address,bytes32,address,uint256)'),
  note: topic('EncryptedNote(address,bytes)'),
  echo: topic('Echo(address,bytes)'),
  relayer: topic('RelayerRegistered(bytes32,string,address,uint256)'),
  proposal: topic('ProposalCreated(uint256,address,address,uint256,uint256,string)'),
  vote: topic('Voted(uint256,address,bool,uint256)'),
  delegated: topic('Delegated(address,address)'),
  undelegated: topic('Undelegated(address,address)')
}
/** Three generations of the router; each emits EncryptedNote. */
export const ROUTERS = [
  '0x905b63fff465b9ffbf41dea908ceb12478ec7601',
  '0x722122df12d4e14e13ac3b6895a86e84145b6967',
  '0xd90e2f925da726b50c4ed8d0fb90ad053324f31b'
] as const
export const ECHO = '0x9b27dd5bb15d42dc224fcd0b7caebbe16161df42'
export const REGISTRY = '0x58e8dcc13be9780fc42e8723d8ead4cf46943df2'
export const GOVERNANCE = '0x5efda50f22d34f262c29268506c5fa42cb56a1ce'

export interface LogFilter {
  address: string[]
  topics: [string[]]
}

/** The logs each pack is made of. The filter for `pools` always names all pools. */
export const FILTERS: Record<PackName, LogFilter> = {
  pools: { address: POOLS.map((p) => p.address), topics: [[T.deposit, T.withdrawal]] },
  notes: { address: [...ROUTERS, ECHO], topics: [[T.note, T.echo]] },
  relayers: { address: [REGISTRY], topics: [[T.relayer]] },
  governance: { address: [GOVERNANCE], topics: [[T.proposal, T.vote, T.delegated, T.undelegated]] }
}

export const mergeFilters = (filters: readonly LogFilter[]): LogFilter => ({
  address: filters.flatMap((f) => f.address),
  topics: [filters.flatMap((f) => f.topics[0])]
})

export const matches = (filter: LogFilter, log: Log): boolean =>
  filter.address.includes(log.address) && filter.topics[0].includes(log.topics[0]!)

export interface Log {
  address: string
  topics: string[]
  data: string
  block: number
  logIndex: number
  tx: string
}

/** Checks and normalises the result of eth_getLogs: inside the filter and range, in order, nothing removed. */
export function parseLogs(raw: readonly unknown[], filter: LogFilter, from: number, to: number): Log[] {
  let last = { block: -1, logIndex: -1 }
  return (raw as Record<string, any>[]).map((l) => {
    const log: Log = {
      address: l.address.toLowerCase(),
      topics: l.topics.map((t: string) => t.toLowerCase()),
      data: l.data.toLowerCase(),
      block: Number(l.blockNumber),
      logIndex: Number(l.logIndex),
      tx: l.transactionHash.toLowerCase()
    }
    if (l.removed || !matches(filter, log)) throw new Error('the RPC returned a log outside the filter')
    if (!(log.block >= from && log.block <= to)) throw new Error('the RPC returned a log outside the range')
    if (!(log.block > last.block || (log.block === last.block && log.logIndex > last.logIndex))) throw new Error('the RPC returned logs out of order')
    last = log
    return log
  })
}

export interface DepositEvent {
  type: 'deposit'
  pool: number
  block: number
  tx: string
  commitment: string
  leafIndex: number
  /** The event itself carries the time of its block. */
  time: number
}
export interface WithdrawalEvent {
  type: 'withdrawal'
  pool: number
  block: number
  tx: string
  nullifierHash: string
  to: string
  fee: bigint
}

export function parsePoolLog({ address, topics, data, block, tx }: Log): DepositEvent | WithdrawalEvent {
  const pool = POOL_BY_ADDRESS.get(address)
  if (pool === undefined) throw new Error('not a pool')
  if (topics[0] === T.deposit) {
    return { type: 'deposit', pool, block, tx, commitment: topics[1]!, leafIndex: toInt(word(data, 0)), time: toInt(word(data, 1)) }
  }
  return { type: 'withdrawal', pool, block, tx, to: toAddress(word(data, 0)), nullifierHash: word(data, 1), fee: BigInt(word(data, 2)) }
}

export type NoteRow =
  | [type: 'note', block: number, tx: string, encryptedNote: string]
  | [type: 'account', block: number, logIndex: number, who: string, data: string]
export type RelayerRow = [type: 'relayer', block: number, logIndex: number, ensName: string, ensHash: string, address: string]
export type VoteRow = [
  type: 'vote', block: number, tx: string, time: number, proposalId: number, voter: string, support: boolean, votes: string,
  from: string | null, input: string | null
]
export type GovernanceRow =
  | [type: 'proposal', block: number, tx: string, id: number, proposer: string, target: string, startTime: number, endTime: number, description: string]
  | VoteRow
  | [type: 'delegate' | 'undelegate', block: number, logIndex: number, account: string, delegatee: string]

export type Row = NoteRow | RelayerRow | GovernanceRow

/** What a vote row needs besides its log. */
export interface VoteInfo {
  time: number
  /** The transaction's sender and calldata, or nulls for all but its first vote row. */
  from: string | null
  input: string | null
}

export const isVote = (log: Log): boolean => log.topics[0] === T.vote
export const isDeposit = (log: Log): boolean => log.topics[0] === T.deposit

/**
 * The row of a log of the packs `notes`, `relayers` and `governance`. Null for an empty note, and for data that cannot be
 * decoded: a passed proposal can make the governance contract emit anything, and that must not stop the pack for ever.
 */
export function parseRow(log: Log, vote: VoteInfo): Row | null {
  try {
    return decodeRow(log, vote)
  } catch (e) {
    if (e instanceof AbiError) return null
    throw e
  }
}

function decodeRow({ topics, data, block, logIndex, tx }: Log, vote: VoteInfo): Row | null {
  const topic = (i: number): string => {
    if (topics[i] === undefined) throw new AbiError('topic missing')
    return topics[i]
  }
  switch (topics[0]) {
    case T.note: {
      const note = dynamic(data, 0)
      return note === '0x' ? null : ['note', block, tx, note]
    }
    case T.echo:
      return ['account', block, logIndex, toAddress(topic(1)), dynamic(data, 0)]
    case T.relayer:
      return ['relayer', block, logIndex, dynamicText(data, 1), word(data, 0), toAddress(word(data, 2))]
    case T.proposal: {
      // Clamped, since every proposal must have a row (rule 8).
      const time = (i: number) => Number([BigInt(word(data, i)), BigInt(Number.MAX_SAFE_INTEGER)].reduce((a, b) => (a < b ? a : b)))
      const [target, start, end] = [toAddress(word(data, 0)), time(1), time(2)]
      return ['proposal', block, tx, toInt(topic(1)), toAddress(topic(2)), target, start, end, dynamicText(data, 3)]
    }
    case T.vote: {
      const votes = BigInt(word(data, 0)).toString()
      const support = BigInt(topic(3)) === 1n
      return ['vote', block, tx, vote.time, toInt(topic(1)), toAddress(topic(2)), support, votes, vote.from, vote.input]
    }
    case T.delegated:
    case T.undelegated:
      return [topics[0] === T.delegated ? 'delegate' : 'undelegate', block, logIndex, toAddress(topic(1)), toAddress(topic(2))]
    default:
      throw new Error('not a row event')
  }
}
