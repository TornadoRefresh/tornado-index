import { FILTERS, parseLogs } from '../shared/events.ts'
import { DAY } from '../shared/format.ts'
import { POOLS } from '../shared/pools.ts'
import type { Call } from '../shared/rules.ts'
import { readPool } from '../shared/rules.ts'
import { checkChain, getFinalized } from './fetch.ts'
import { Rpc } from './rpc.ts'
import type { Request } from './rpc.ts'

/** The block of the first deposit into any pool. */
const FIRST_DEPOSIT = 9117019
/** With less than this per request the first build would take days. */
const RANGE = 10_000
/** A build has about this many transactions and headers to ask for at a time. */
const LOAD = 1600
/** A node that needs longer is overloaded, or limits requests too much. */
const PATIENCE = 60_000

export interface CheckOptions {
  rpc: string
  retryDelay?: number
  firstDeposit?: number
  patience?: number
}

/** Says within a minute whether a node can be used for a build, which would otherwise fail late. */
export async function checkNode({ patience = PATIENCE, ...options }: CheckOptions): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`the node is too slow: no result after ${patience / 1000} seconds`)), patience)
  })
  await Promise.race([run(options), late]).finally(() => clearTimeout(timer))
}

async function run({ rpc: url, retryDelay, firstDeposit = FIRST_DEPOSIT }: CheckOptions): Promise<void> {
  const rpc = new Rpc(url, retryDelay)
  const call: Call = (method, params) => rpc.call(method, params)
  const need = async <T>(what: string, load: () => Promise<T>): Promise<T> => {
    try {
      return await load()
    } catch (e) {
      throw new Error(`${what} (${(e as Error).message})`)
    }
  }
  await need('the node cannot be used', () => checkChain(rpc))
  const block = Math.floor((await need('the node knows no finalized block', () => getFinalized(rpc))) / DAY) * DAY
  await need(`the node lacks the contract state at block ${block}, use an archive node`, () => readPool(call, POOLS[0]!, block))

  const read = async (to: number) => parseLogs(await rpc.logs(FILTERS.pools, firstDeposit, to), FILTERS.pools, firstDeposit, to)
  const [first] = await need('the node lacks old logs, use an archive node', () => read(firstDeposit))
  if (!first) throw new Error('the node lacks old logs, use an archive node')
  const transaction: Request = ['eth_getTransactionByHash', [first.tx]]
  await need('the node lacks old transactions, use an archive node', () => rpc.call(...transaction))
  await need('the node limits requests too much', () => rpc.batch(new Array<Request>(LOAD).fill(transaction)))
  await need(`the node does not return the logs of ${RANGE} blocks at once`, () => read(firstDeposit + RANGE - 1))
}
