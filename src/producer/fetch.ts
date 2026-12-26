import { prefetch, quantity } from '../shared/bytes.ts'
import { FILTERS, isDeposit, isVote, matches, mergeFilters, parseLogs } from '../shared/events.ts'
import type { Log } from '../shared/events.ts'
import { CHAIN_ID } from '../shared/format.ts'
import type { PackName } from '../shared/format.ts'
import { RangeTooWide } from './rpc.ts'
import type { Request, Rpc } from './rpc.ts'

const RANGE = 100_000
/** Ranges read ahead. Each may hold one reply of the largest size in memory. */
const AHEAD = 4

export interface Header {
  number: number
  hash: string
  time: number
}

export async function checkChain(rpc: Rpc): Promise<void> {
  if (Number(await rpc.call('eth_chainId', [])) !== CHAIN_ID) throw new Error('the RPC is not on chain id 1')
}

function parseHeader(raw: unknown, number?: number): Header {
  const b = raw as { number: string; hash: string; timestamp: string }
  const header = { number: Number(b.number), hash: b.hash.toLowerCase(), time: Number(b.timestamp) }
  if (number !== undefined && header.number !== number) throw new Error('the RPC returned another block')
  if (!(header.time > 0)) throw new Error('the RPC returned a block without time')
  return header
}
export const getHeader = async (rpc: Rpc, block: number): Promise<Header> =>
  parseHeader(await rpc.call('eth_getBlockByNumber', [quantity(block), false]), block)
export const getFinalized = async (rpc: Rpc): Promise<number> => parseHeader(await rpc.call('eth_getBlockByNumber', ['finalized', false])).number

/** Rule 3: the times of the logs' blocks, from their headers. */
async function getTimes(rpc: Rpc, logs: readonly Log[]): Promise<Map<number, number>> {
  const blocks = [...new Set(logs.map((l) => l.block))]
  // Without the list of transactions a reply is a tenth of the size, but not every server knows this method.
  const short = blocks.map((b): Request => ['eth_getHeaderByNumber', [quantity(b)]])
  const full = blocks.map((b): Request => ['eth_getBlockByNumber', [quantity(b), false]])
  const headers = await rpc.batch(short).catch(() => rpc.batch(full))
  return new Map(blocks.map((b, i) => [b, parseHeader(headers[i], b).time]))
}

export interface Sender {
  from: string
  /** Only for votes; other calldata is not needed and could be large. */
  input: string | null
}
/** The transactions behind deposits and votes. */
async function getSenders(rpc: Rpc, logs: readonly Log[]): Promise<Map<string, Sender>> {
  const firsts = new Map(logs.map((l) => [l.tx, l]))
  const found = await rpc.batch([...firsts.keys()].map((h): Request => ['eth_getTransactionByHash', [h]]))
  return new Map(
    [...firsts].map(([hash, log], i) => {
      const tx = found[i] as { hash: string; blockNumber: string; from: string; input: string }
      if (tx.hash.toLowerCase() !== hash || Number(tx.blockNumber) !== log.block) throw new Error('the RPC returned another transaction')
      return [hash, { from: tx.from.toLowerCase(), input: isVote(log) ? tx.input.toLowerCase() : null }]
    })
  )
}

/** The logs of one pack in one block range, with what they need from headers and transactions. */
export interface Part {
  logs: Log[]
  times: ReadonlyMap<number, number>
  senders: ReadonlyMap<string, Sender>
}
/** What each pack gets from one block range, or why it could not be read. */
export type Window = Map<PackName, Part | Error>

/** The first block that each pack to build still needs, and what is published of the pools. */
export interface Plan {
  /** A pack may be taken out while reading; it is then no longer asked for. */
  next: ReadonlyMap<PackName, number>
  /** The number of published pool events in a range of published blocks. */
  published(from: number, to: number): number
}

/**
 * Reads all blocks up to `to`, range by range and in order.
 *
 * Every request asks for the logs of all pools too. The chain can prove those complete, so they show whether a reply can
 * be relied on for the other packs: in new blocks PoolsBuilder checks them, in old ones they must match what is published.
 */
export async function* readWindows(rpc: Rpc, { next, published }: Plan, to: number): AsyncGenerator<Window> {
  const poolsNext = next.get('pools')!
  type Range = [from: number, end: number]
  const ranges: Range[] = []
  for (let from = Math.min(...next.values()); from <= to; from = ranges.at(-1)![1] + 1) {
    ranges.push([from, Math.min(from + RANGE - 1, to, from < poolsNext ? poolsNext - 1 : to)])
  }

  const wanted = ([, end]: Range) => [...next].filter(([, first]) => first <= end).map(([pack]) => pack)

  const load = async (packs: PackName[], [from, end]: Range, poolEvents?: number): Promise<Window> => {
    const filter = mergeFilters([...new Set<PackName>(['pools', ...packs])].map((p) => FILTERS[p]))
    const logs = parseLogs(await rpc.logs(filter, from, end), filter, from, end)
    const expected = from < poolsNext ? published(from, end) : poolEvents
    if (expected !== undefined && logs.filter((l) => matches(FILTERS.pools, l)).length !== expected) throw new Error('the RPC left out logs')
    const part = async (pack: PackName): Promise<Part> => {
      const own = logs.filter((l) => l.block >= next.get(pack)! && matches(FILTERS[pack], l))
      const [timed, sent] = pack === 'pools' ? [own.filter((l) => !isDeposit(l)), own.filter(isDeposit)] : [own.filter(isVote), own.filter(isVote)]
      const [times, senders] = await Promise.all([getTimes(rpc, timed), getSenders(rpc, sent)])
      return { logs: own, times, senders }
    }
    return new Map(await Promise.all(packs.map(async (p) => [p, await part(p).catch((e: Error) => e)] as const)))
  }
  interface Attempt {
    packs: PackName[]
    result: Window | Error
  }
  const attempt = async (range: Range): Promise<Attempt> => {
    const packs = wanted(range)
    return { packs, result: packs.length ? await load(packs, range).catch((e: Error) => e) : new Map() }
  }

  async function* deliver(range: Range, { packs, result }: Attempt): AsyncGenerator<Window> {
    if (!(result instanceof Error)) return yield result
    // It may have failed only because of a pack that has been given up since.
    if (wanted(range).length < packs.length) return yield* deliver(range, await attempt(range))
    const [from, end] = range
    if (result instanceof RangeTooWide) {
      // One half after the other, so that no flood of events can fill the memory.
      const middle = Math.floor((from + end) / 2)
      for (const half of [[from, middle], [middle + 1, end]] as Range[]) yield* deliver(half, await attempt(half))
      return
    }
    // One pack's events must not stop the others, so each is read alone, pools first.
    const window: Window = new Map()
    let poolEvents: number | undefined
    for (const pack of packs) {
      const own = await load([pack], range, poolEvents).then((w) => w.get(pack)!, (e: Error) => e)
      if (pack === 'pools' && !(own instanceof Error)) poolEvents = own.logs.length
      window.set(pack, own)
    }
    yield window
  }

  const loads = prefetch(ranges, AHEAD, async (range) => ({ range, first: await attempt(range) }))
  for await (const { range, first } of loads) yield* deliver(range, first)
}
