import { mapLimit, quantity } from '../shared/bytes.ts'
import { FILTERS, isVote, parseLogs, parsePoolLog, parseRow } from '../shared/events.ts'
import type { DepositEvent, Log, LogFilter, Row, WithdrawalEvent } from '../shared/events.ts'
import type { PackName } from '../shared/format.ts'
import { POOLS } from '../shared/pools.ts'
import { RATE_LIMITED } from '../shared/rules.ts'
import type { Call } from '../shared/rules.ts'

/** The events after the published block, read from the user's own RPC. The queries never name a single pool. */

const ATTEMPTS = 6
const FIRST_DELAY_MS = 500
/** After so many good replies a larger range is tried again. */
const GROW_AFTER = 16

async function readLogs(call: Call, pack: PackName, from: number, to: number): Promise<Log[]> {
  const { address, topics } = FILTERS[pack]
  const all: Log[] = []
  let size = to - from + 1
  // Some servers allow few addresses at once. All groups are asked for each range, so the server still doesn't learn which pool matters.
  let perGroup = address.length
  /** What the current range has so far, from this many addresses. */
  let logs: Log[] = []
  let done = 0
  let good = 0
  let failed = 0
  while (from <= to) {
    const end = Math.min(to, from + size - 1)
    try {
      const filter: LogFilter = { address: address.slice(done, done + perGroup), topics }
      const reply = await call('eth_getLogs', [{ ...filter, fromBlock: quantity(from), toBlock: quantity(end) }])
      if (!Array.isArray(reply)) throw new Error('eth_getLogs: the result is not a list')
      logs.push(...parseLogs(reply, filter, from, end))
      done += filter.address.length
      failed = 0
      if (done < address.length) continue
      all.push(...logs.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex))
      logs = []
      done = 0
      from = end + 1
      if (++good % GROW_AFTER === 0) size *= 2
    } catch (e) {
      const message = String((e as Error)?.message ?? e)
      // Public servers limit the range or the size of the reply, each in its own words, so any other error means: ask for less.
      if (!RATE_LIMITED.test(message) && perGroup > 1 && (end === from || /address/i.test(message))) {
        perGroup = Math.ceil(perGroup / 2)
      } else if (!RATE_LIMITED.test(message) && end > from) {
        size = Math.ceil((end - from + 1) / 2)
        const last = from + size - 1
        logs = logs.filter((l) => l.block <= last)
      } else {
        if (++failed === ATTEMPTS) throw e
        await new Promise((r) => setTimeout(r, FIRST_DELAY_MS * 2 ** (failed - 1)))
      }
    }
  }
  return all
}

async function latestBlock(call: Call): Promise<number> {
  const block = await call('eth_blockNumber', [])
  if (typeof block !== 'string' || !/^0x[0-9a-f]{1,12}$/i.test(block)) throw new Error('eth_blockNumber: no block number')
  return Number(block)
}

export interface PoolTail {
  /** The published block it continues. */
  after: number
  /** The last block that was read. */
  block: number
  deposits: DepositEvent[][]
  withdrawals: WithdrawalEvent[][]
}
export const emptyTail = (after: number): PoolTail => ({ after, block: after, deposits: POOLS.map(() => []), withdrawals: POOLS.map(() => []) })

/** `counts`: the published number of deposits of each pool. */
export async function readPoolTail(call: Call, after: number, counts: readonly number[]): Promise<PoolTail> {
  const tail = emptyTail(after)
  tail.block = Math.max(after, await latestBlock(call))
  for (const log of await readLogs(call, 'pools', after + 1, tail.block)) {
    const event = parsePoolLog(log)
    if (event.type === 'withdrawal') {
      tail.withdrawals[event.pool]!.push(event)
      continue
    }
    const list = tail.deposits[event.pool]!
    if (event.leafIndex !== counts[event.pool]! + list.length) throw new Error(`${POOLS[event.pool]!.id}: the RPC left out a deposit`)
    list.push(event)
  }
  return tail
}

export async function readRowTail(call: Call, pack: Exclude<PackName, 'pools'>, after: number): Promise<Row[]> {
  const logs = await readLogs(call, pack, after + 1, await latestBlock(call))
  const asked = new Map<string, Promise<unknown>>()
  const once = (method: string, params: unknown[]) => {
    const key = JSON.stringify([method, params])
    if (!asked.has(key)) asked.set(key, call(method, params))
    return asked.get(key)!
  }
  const rows = await mapLimit(logs, 6, async (log) => {
    if (!isVote(log)) return parseRow(log, { time: 0, from: null, input: null })
    const [header, tx] = (await Promise.all([
      once('eth_getBlockByNumber', [quantity(log.block), false]),
      once('eth_getTransactionByHash', [log.tx])
    ])) as [{ timestamp: string }, { from: string; input: string }]
    return parseRow(log, { time: Number(header.timestamp), from: tx.from.toLowerCase(), input: tx.input.toLowerCase() })
  })
  return rows.filter((r) => r !== null)
}
