import { hex32, mapLimit } from '../shared/bytes.ts'
import { parsePoolLog } from '../shared/events.ts'
import { LATEST, SLICE_EVENTS } from '../shared/format.ts'
import type { FileRef, Manifest, PoolState } from '../shared/format.ts'
import { POOLS, poolIndex } from '../shared/pools.ts'
import { checkField, checkPool, checkSpent, provesComplete, readPool } from '../shared/rules.ts'
import type { Call } from '../shared/rules.ts'
import { decodeCore, decodeDetails, decodeNodes, encodeCore, encodeDetails, encodeNodes, toGroups } from '../shared/slices.ts'
import type { Group } from '../shared/slices.ts'
import { treeRoot } from '../shared/tree.ts'
import { completeNodes } from './hasher.ts'
import { readDataset } from './store.ts'
import type { WriteSlice } from './store.ts'
import type { Part } from './fetch.ts'

type Print = (line: string) => void

/** Per pool. */
export interface Limits {
  /** How many of the first nullifiers an earlier build has confirmed. */
  checked: readonly number[]
  minSurplus: readonly bigint[]
}

/** The lowest surplus to accept: what the operator says, else that of the last manifest, since only a loss can lower it. */
export const surplusLimits = (named: Readonly<Record<string, bigint>>, previous?: Manifest): bigint[] => {
  for (const id of Object.keys(named)) poolIndex(id)
  return POOLS.map((p, i) => named[p.id] ?? BigInt(previous?.pools![i]!.surplus ?? 0))
}

/** All events of the pools, as far as the rules need them, and the slice that is still being filled. */
export class PoolsBuilder {
  readonly commitments: bigint[][] = POOLS.map(() => [])
  readonly nullifiers: string[][] = POOLS.map(() => [])
  readonly latest: number[][] = POOLS.map(() => [])
  nodes: bigint[][] = POOLS.map(() => [])
  #open = new Map<number, Group>()
  #openEvents = 0
  readonly #files: { core: FileRef[]; details: FileRef[] } = { core: [], details: [] }
  readonly #write: WriteSlice
  /** The blocks of all events read by load(), in order. */
  #blocks = new Uint32Array()

  constructor(write: WriteSlice) {
    this.#write = write
  }

  /**
   * Reads published files. Every slice goes through the same steps as new events do, so with a writer that only describes
   * its input, equal file references prove that the files are exactly what the format prescribes.
   */
  async load(out: string, manifest: Manifest, rewriteAll = false): Promise<void> {
    const details = readDataset(out, manifest, 'details')
    const last = manifest.files.core!.length - 1
    const blocks: number[] = []
    let index = 0
    for await (const content of readDataset(out, manifest, 'core')) {
      const groups = toGroups(decodeCore(content, index), decodeDetails((await details.next()).value!, index))
      if (this.#openEvents && !rewriteAll) this.#keep(manifest, index - 1)
      for (const g of groups) {
        for (const d of g.deposits) await this.#add(g.pool, 'deposits', d), blocks.push(d.block)
        for (const w of g.withdrawals) await this.#add(g.pool, 'withdrawals', w), blocks.push(w.block)
      }
      if (index < last && this.#openEvents !== SLICE_EVENTS) throw new Error(`core slice ${index} is not full`)
      index++
    }
    this.#blocks = Uint32Array.from(blocks).sort()
    if (blocks.length && this.#blocks.at(-1)! > manifest.toBlock) throw new Error('pools: event after toBlock')
    manifest.pools!.forEach((p, i) => {
      if (p.deposits !== this.commitments[i]!.length || p.withdrawals !== this.nullifiers[i]!.length) throw new Error(`${p.id}: wrong number of events`)
    })
    for await (const content of readDataset(out, manifest, 'nodes')) this.nodes = decodeNodes(content, manifest.pools!.map((p) => p.deposits))
  }

  /** The number of loaded events in blocks from..to. */
  published(from: number, to: number): number {
    const before = (block: number) => {
      let [low, high] = [0, this.#blocks.length]
      while (low < high) {
        const middle = (low + high) >> 1
        if (this.#blocks[middle]! < block) low = middle + 1
        else high = middle
      }
      return low
    }
    return before(to + 1) - before(from)
  }

  /** Closes the open slice without writing it: it is published already. */
  #keep(manifest: Manifest, index: number): void {
    this.#files.core.push(manifest.files.core![index]!)
    this.#files.details.push(manifest.files.details![index]!)
    this.#open = new Map()
    this.#openEvents = 0
  }

  async addLogs({ logs, times, senders }: Part): Promise<void> {
    for (const log of logs) {
      const event = parsePoolLog(log)
      const { pool, block, tx } = event
      if (event.type === 'withdrawal') {
        await this.#add(pool, 'withdrawals', { nullifierHash: event.nullifierHash, time: times.get(block)!, block, tx, to: event.to, fee: event.fee })
      } else {
        const expected = this.commitments[pool]!.length
        if (event.leafIndex !== expected) throw new Error(`${POOLS[pool]!.id}: leaf ${expected} is missing, found ${event.leafIndex}`)
        await this.#add(pool, 'deposits', { commitment: event.commitment, time: event.time, block, tx, from: senders.get(tx)!.from })
      }
    }
  }

  async #add<K extends 'deposits' | 'withdrawals'>(pool: number, kind: K, event: Group[K][number]): Promise<void> {
    if (this.#openEvents === SLICE_EVENTS) await this.#flush()
    let group = this.#open.get(pool)
    if (!group) {
      group = { pool, firstDeposit: this.commitments[pool]!.length, firstWithdrawal: this.nullifiers[pool]!.length, deposits: [], withdrawals: [] }
      this.#open.set(pool, group)
    }
    ;(group[kind] as Group[K][number][]).push(event)
    this.#openEvents++
    if ('commitment' in event) {
      this.commitments[pool]!.push(checkField(POOLS[pool]!, BigInt(event.commitment)))
      const latest = this.latest[pool]!
      latest.push(event.time)
      if (latest.length > LATEST) latest.shift()
    } else {
      this.nullifiers[pool]!.push(event.nullifierHash)
    }
  }

  async #flush(): Promise<void> {
    const groups = [...this.#open.values()].sort((a, b) => a.pool - b.pool)
    const index = this.#files.core.length
    this.#files.core.push(await this.#write('core', index, encodeCore(index, groups)))
    this.#files.details.push(await this.#write('details', index, encodeDetails(index, groups)))
    this.#open = new Map()
    this.#openEvents = 0
  }

  async #roots(log: Print, expected: readonly string[]): Promise<bigint[]> {
    const compute = async (known: bigint[][]) => {
      this.nodes = await completeNodes(this.commitments, known)
      return this.commitments.map((list, i) => treeRoot({ count: list.length, leaf: (n) => list[n]!, nodes: this.nodes[i]! }))
    }
    const roots = await compute(this.nodes)
    if (roots.every((r, i) => hex32(r) === expected[i]) || this.nodes.every((n) => !n.length)) return roots
    log('roots do not match, computing all tree nodes again')
    return compute(POOLS.map(() => []))
  }

  /** Applies rules 4 to 7 at `block`. */
  async finish(call: Call, block: number, { checked, minSurplus }: Limits, log: Print): Promise<{ pools: PoolState[]; files: Manifest['files'] }> {
    await this.#flush()
    const chain = await mapLimit(POOLS, 8, (p) => readPool(call, p, block))
    const roots = await this.#roots(log, chain.map((c) => c.root))
    const pools = POOLS.map((pool, i): PoolState => {
      const [deposits, withdrawals] = [this.commitments[i]!.length, this.nullifiers[i]!.length]
      if (new Set(this.nullifiers[i]).size !== withdrawals) throw new Error(`${pool.id}: duplicate nullifier`)
      const surplus = checkPool(pool, { deposits, withdrawals, root: roots[i]! }, chain[i]!, minSurplus[i])
      if (!provesComplete(pool, surplus)) log(`warning: ${pool.id} has a surplus of ${surplus}, so counting does not prove that all withdrawals are listed`)
      const { root, balance } = chain[i]!
      return { id: pool.id, address: pool.address, deposits, withdrawals, root, balance: balance.toString(), surplus: surplus.toString(), latest: this.latest[i]! }
    })
    await Promise.all(POOLS.map((pool, i) => checkSpent(call, pool, this.nullifiers[i]!.slice(checked[i]), block)))
    const nodes = [await this.#write('nodes', 0, encodeNodes(this.nodes))]
    return { pools, files: { ...this.#files, nodes } }
  }
}
