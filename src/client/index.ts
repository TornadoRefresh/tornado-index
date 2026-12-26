import { fromHex, hex32, mapLimit, toHex } from '../shared/bytes.ts'
import type { Bytes } from '../shared/bytes.ts'
import type { Dataset, FileRef, Manifest, PackName } from '../shared/format.ts'
import { POOLS, poolIndex } from '../shared/pools.ts'
import type { GovernanceRow, NoteRow, RelayerRow, Row } from '../shared/events.ts'
import { decodeRows } from '../shared/rows.ts'
import { checkField, checkPool, checkSpent, provesComplete, readPool } from '../shared/rules.ts'
import type { Call } from '../shared/rules.ts'
import { decodeCore, decodeDetails, decodeNodes, toGroups } from '../shared/slices.ts'
import type { CoreGroup } from '../shared/slices.ts'
import { merklePath, treeRoot } from '../shared/tree.ts'
import type { Tree } from '../shared/tree.ts'
import { Source } from './source.ts'
import type { SourceOptions } from './source.ts'
import { emptyTail, readPoolTail, readRowTail } from './tail.ts'
import type { PoolTail } from './tail.ts'

export { POOLS } from '../shared/pools.ts'
export type { Pool } from '../shared/pools.ts'
export type { Call } from '../shared/rules.ts'
export type { SourceOptions, Store } from './source.ts'

const PARALLEL = 6
/** When the manifest in use is older than maxAge, a new one is looked for this often. */
const RECHECK_MS = 10 * 60_000

export interface IndexOptions extends SourceOptions {
  /** The user's own RPC. Without it, data ends at the published block. */
  call?: Call
  onProgress?: (pack: PackName, dataset: Dataset, done: number, total: number) => void
}

export interface PoolSummary {
  id: string
  deposits: number
  withdrawals: number
  /** The pool's last deposits, newest first. */
  latest: { leafIndex: number; time: number }[]
}
export interface Status {
  /** The published block and its time. */
  toBlock: number
  toBlockTime: number
  /** The published data is older than maxAge. */
  stale: boolean
  /** The block up to which events are known: toBlock, or the last block read by sync(). */
  block: number
  pools: PoolSummary[]
}
export interface FoundDeposit {
  leafIndex: number
  time: number
  /** Later deposits into the same pool. */
  depositsAfter: number
}
export interface MerkleProof {
  leafIndex: number
  root: string
  /** Decimal numbers, as the circuit takes them. */
  pathElements: string[]
  pathIndices: number[]
}
export interface DepositRecord {
  leafIndex: number
  commitment: string
  time: number
  blockNumber: number
  transactionHash: string
  /** Null for events after the published block. */
  from: string | null
}
export interface WithdrawalRecord {
  nullifierHash: string
  /** Null for events after the published block: their logs do not carry it. */
  time: number | null
  blockNumber: number
  transactionHash: string
  to: string
  fee: string
}
export interface EncryptedNote {
  blockNumber: number
  transactionHash: string
  encryptedNote: string
}
export interface NoteAccount {
  blockNumber: number
  address: string
  encryptedAccount: string
}
export interface Relayer {
  blockNumber: number
  ensName: string
  ensHash: string
  relayerAddress: string
}
export interface Proposal {
  id: number
  proposer: string
  target: string
  startTime: number
  endTime: number
  description: string
  blockNumber: number
  transactionHash: string
}
export interface Vote {
  proposalId: number
  voter: string
  support: boolean
  votes: string
  time: number
  blockNumber: number
  transactionHash: string
  from: string
  input: string
}
export interface Delegation {
  type: 'delegate' | 'undelegate'
  account: string
  delegatee: string
  blockNumber: number
}
export interface PoolCheck {
  id: string
  surplus: string
  /** Whether the balance proves that no withdrawal is missing. */
  complete: boolean
}

/** One manifest of a pack and what was loaded with it. Data of different manifests never mixes. */
interface Session {
  pack: PackName
  opened: number
  manifest: Promise<Manifest>
  loads: Map<string, Promise<unknown>>
}
interface Core {
  session: Session
  manifest: Manifest
  slices: CoreGroup[][]
  nodes: bigint[][]
}

/**
 * Reads a published index. It always downloads whole datasets for all pools, so a host never learns which pool, note or
 * address is of interest. All arguments and results can be passed between threads (see web.ts).
 */
export class TornadoIndex {
  readonly #source: Source
  readonly #call: Call | undefined
  readonly #onProgress: NonNullable<IndexOptions['onProgress']>
  readonly #sessions = new Map<PackName, Session>()
  #tail: PoolTail | undefined

  constructor({ call, onProgress = () => {}, ...options }: IndexOptions) {
    this.#source = new Source(options)
    this.#call = call
    this.#onProgress = onProgress
  }

  /** The current session of a pack. It ends with its first failure, since the hosts may have dropped its files. */
  async #session(pack: PackName): Promise<Session> {
    const current = this.#sessions.get(pack)
    if (current) {
      const manifest = await current.manifest
      if (!this.#source.isStale(manifest) || Date.now() - current.opened < RECHECK_MS) return current
      this.#end(current)
    }
    const opened = this.#sessions.get(pack) ?? { pack, opened: Date.now(), manifest: this.#source.manifest(pack), loads: new Map() }
    this.#sessions.set(pack, opened)
    try {
      await opened.manifest
      return opened
    } catch (e) {
      this.#end(opened)
      throw e
    }
  }

  #end(session: Session): void {
    if (this.#sessions.get(session.pack) === session) this.#sessions.delete(session.pack)
  }

  #once<T>(session: Session, what: string, load: () => Promise<T>): Promise<T> {
    let running = session.loads.get(what) as Promise<T> | undefined
    if (!running) {
      running = load()
      session.loads.set(what, running)
      running.catch(() => this.#end(session))
    }
    return running
  }

  async #file(session: Session, dataset: Dataset, index: number, file: FileRef): Promise<Bytes> {
    try {
      return await this.#source.file(session.pack, dataset, index, file)
    } catch (e) {
      this.#end(session)
      throw e
    }
  }

  /** Loads all slices of a dataset and decodes each at once, so that only the decoded form stays in memory. */
  async #slices<T>(session: Session, dataset: Dataset, decode: (content: Bytes, index: number) => T): Promise<T[]> {
    const files = (await session.manifest).files[dataset]!
    let done = 0
    return mapLimit(files, PARALLEL, async (file, i) => {
      const result = decode(await this.#file(session, dataset, i, file), i)
      this.#onProgress(session.pack, dataset, ++done, files.length)
      return result
    })
  }

  async #core(): Promise<Core> {
    const session = await this.#session('pools')
    return this.#once(session, 'core', async () => {
      const manifest = await session.manifest
      const pools = manifest.pools!
      const [slices, nodes] = await Promise.all([
        this.#slices(session, 'core', decodeCore),
        this.#slices(session, 'nodes', (content) => decodeNodes(content, pools.map((p) => p.deposits)))
      ])
      const seen = pools.map(() => ({ deposits: 0, withdrawals: 0 }))
      for (const g of slices.flat()) {
        const s = seen[g.pool]
        if (!s || g.firstDeposit !== s.deposits || g.firstWithdrawal !== s.withdrawals) throw new Error('core: slices do not fit together')
        s.deposits += g.deposits
        s.withdrawals += g.withdrawals
      }
      if (seen.some((s, i) => s.deposits !== pools[i]!.deposits || s.withdrawals !== pools[i]!.withdrawals)) throw new Error('core: wrong number of events')
      return { session, manifest, slices, nodes: nodes[0]! }
    })
  }

  #newer({ toBlock }: Manifest): PoolTail {
    return this.#tail?.after === toBlock ? this.#tail : emptyTail(toBlock)
  }

  /** The published state and the newest deposits of all pools. Needs only the manifest. */
  async status(): Promise<Status> {
    const manifest = await (await this.#session('pools')).manifest
    const tail = this.#newer(manifest)
    const pools = manifest.pools!.map((p, i): PoolSummary => {
      const times = [...p.latest, ...tail.deposits[i]!.map((d) => d.time)]
      const deposits = p.deposits + tail.deposits[i]!.length
      const latest = times.reverse().slice(0, 10).map((time, j) => ({ leafIndex: deposits - 1 - j, time }))
      return { id: p.id, deposits, withdrawals: p.withdrawals + tail.withdrawals[i]!.length, latest }
    })
    return { toBlock: manifest.toBlock, toBlockTime: manifest.toBlockTime, stale: this.#source.isStale(manifest), block: tail.block, pools }
  }

  /** Reads the pool events after the published block from the RPC, for all pools at once. Call it again for newer ones. */
  async sync(): Promise<number> {
    return (await this.#sync(await (await this.#session('pools')).manifest)).block
  }

  async #sync(manifest: Manifest): Promise<PoolTail> {
    const tail = await readPoolTail(this.#rpc(), manifest.toBlock, manifest.pools!.map((p) => p.deposits))
    const old = this.#tail // may come from a later call that was faster
    if (!old || tail.after > old.after || (tail.after === old.after && tail.block >= old.block)) this.#tail = tail
    return tail
  }

  #rpc(): Call {
    if (!this.#call) throw new Error('this needs the option "call"')
    return this.#call
  }

  #tree({ manifest, slices, nodes }: Core, newer: PoolTail, pool: number): Tree {
    const groups = slices.flat().filter((g) => g.pool === pool && g.deposits)
    const tail = newer.deposits[pool]!
    const published = manifest.pools![pool]!.deposits
    const leaves: bigint[] = []
    const leaf = (index: number): bigint => {
      if (index >= published) return BigInt(tail[index - published]!.commitment)
      return (leaves[index] ??= (() => {
        const g = groups.find((g) => index < g.firstDeposit + g.deposits)!
        return checkField(POOLS[pool]!, BigInt(g.commitments.hex(index - g.firstDeposit)))
      })())
    }
    return { count: published + tail.length, leaf, nodes: nodes[pool]! }
  }

  async findDeposit(poolId: string, commitment: string): Promise<FoundDeposit | null> {
    const pool = poolIndex(poolId)
    const wanted = fromHex(commitment, 32)
    const core = await this.#core()
    return this.#find(core, this.#newer(core.manifest), pool, wanted)
  }

  #find({ manifest, slices }: Core, newer: PoolTail, pool: number, wanted: Bytes): FoundDeposit | null {
    const tail = newer.deposits[pool]!
    const count = manifest.pools![pool]!.deposits + tail.length
    const found = (leafIndex: number, time: number): FoundDeposit => ({ leafIndex, time, depositsAfter: count - 1 - leafIndex })
    for (const g of slices.flat()) {
      const i = g.pool === pool ? g.commitments.indexOf(wanted) : -1
      if (i >= 0) return found(g.firstDeposit + i, g.depositTimes[i]!)
    }
    const late = tail.find((d) => d.commitment === '0x' + toHex(wanted))
    return late ? found(late.leafIndex, late.time) : null
  }

  /** False only means that no withdrawal is known up to `status().block`; the pool contract has the last word. */
  async isSpent(poolId: string, nullifierHash: string): Promise<boolean> {
    const pool = poolIndex(poolId)
    const wanted = fromHex(nullifierHash, 32)
    const { manifest, slices } = await this.#core()
    return (
      slices.some((s) => s.some((g) => g.pool === pool && g.nullifiers.indexOf(wanted) >= 0)) ||
      this.#newer(manifest).withdrawals[pool]!.some((w) => w.nullifierHash === '0x' + toHex(wanted))
    )
  }

  /** About a thousand hashes. The caller must still ask the pool contract whether it knows the root. */
  async merkleProof(poolId: string, commitment: string): Promise<MerkleProof> {
    const pool = poolIndex(poolId)
    const wanted = fromHex(commitment, 32)
    const core = await this.#core()
    const newer = this.#newer(core.manifest) // one state for all steps, also if sync() runs meanwhile
    const found = this.#find(core, newer, pool, wanted)
    if (!found) throw new Error(`${poolId}: no such deposit`)
    const { root, pathElements, pathIndices } = merklePath(this.#tree(core, newer, pool), found.leafIndex)
    return { leafIndex: found.leafIndex, root: hex32(root), pathElements: pathElements.map(String), pathIndices }
  }

  /**
   * One event with every field, by commitment or nullifier hash. Null means, as in isSpent(), that none is known up to
   * `status().block`. Only an event that is found needs the large dataset `details`, again for all pools.
   */
  async findEvent(poolId: string, type: 'deposit', hash: string): Promise<DepositRecord | null>
  async findEvent(poolId: string, type: 'withdrawal', hash: string): Promise<WithdrawalRecord | null>
  async findEvent(poolId: string, type: 'deposit' | 'withdrawal', hash: string): Promise<DepositRecord | WithdrawalRecord | null> {
    const pool = poolIndex(poolId)
    const wanted = fromHex(hash, 32)
    const { session, manifest, slices } = await this.#core()
    const tail = this.#newer(manifest)
    const isDeposit = type === 'deposit'
    const position = (g: CoreGroup) => (g.pool === pool ? (isDeposit ? g.commitments : g.nullifiers).indexOf(wanted) : -1)
    const slice = slices.findIndex((groups) => groups.some((g) => position(g) >= 0))
    const hex = '0x' + toHex(wanted)
    if (slice < 0) {
      if (isDeposit) {
        const d = tail.deposits[pool]!.find((d) => d.commitment === hex)
        return d ? { leafIndex: d.leafIndex, commitment: hex, time: d.time, blockNumber: d.block, transactionHash: d.tx, from: null } : null
      }
      const w = tail.withdrawals[pool]!.find((w) => w.nullifierHash === hex)
      return w ? { nullifierHash: hex, time: null, blockNumber: w.block, transactionHash: w.tx, to: w.to, fee: w.fee.toString() } : null
    }
    const details = await this.#once(session, 'details', () => this.#slices(session, 'details', decodeDetails))
    const at = slices[slice]!.findIndex((g) => position(g) >= 0)
    const core = slices[slice]![at]!
    const [group] = toGroups([core], details[slice]!.filter((g) => g.pool === pool))
    if (isDeposit) {
      const { commitment, time, block, tx, from } = group!.deposits[position(core)]!
      return { leafIndex: core.firstDeposit + position(core), commitment, time, blockNumber: block, transactionHash: tx, from }
    }
    const { nullifierHash, time, block, tx, to, fee } = group!.withdrawals[position(core)]!
    return { nullifierHash, time, blockNumber: block, transactionHash: tx, to, fee: fee.toString() }
  }

  /** All events of a pool with every field. Downloads the large dataset `details` for all pools. */
  async events(poolId: string): Promise<{ deposits: DepositRecord[]; withdrawals: WithdrawalRecord[] }> {
    const pool = poolIndex(poolId)
    const { session, manifest, slices } = await this.#core()
    const details = await this.#once(session, 'details', () => this.#slices(session, 'details', decodeDetails))
    const deposits: DepositRecord[] = []
    const withdrawals: WithdrawalRecord[] = []
    details.forEach((slice, i) => {
      const core = slices[i]!
      const only = <T extends { pool: number }>(groups: T[]) => groups.filter((g) => g.pool === pool)
      for (const g of toGroups(only(core), only(slice))) {
        for (const { commitment, time, block, tx, from } of g.deposits) {
          deposits.push({ leafIndex: deposits.length, commitment, time, blockNumber: block, transactionHash: tx, from })
        }
        for (const { nullifierHash, time, block, tx, to, fee } of g.withdrawals) {
          withdrawals.push({ nullifierHash, time, blockNumber: block, transactionHash: tx, to, fee: fee.toString() })
        }
      }
    })
    const tail = this.#newer(manifest)
    for (const { leafIndex, commitment, time, block, tx } of tail.deposits[pool]!) {
      deposits.push({ leafIndex, commitment, time, blockNumber: block, transactionHash: tx, from: null })
    }
    for (const { nullifierHash, block, tx, to, fee } of tail.withdrawals[pool]!) {
      withdrawals.push({ nullifierHash, time: null, blockNumber: block, transactionHash: tx, to, fee: fee.toString() })
    }
    return { deposits, withdrawals }
  }

  /** Published rows, then newer ones from the RPC if there is one. */
  async #rows<R extends Row>(pack: Exclude<PackName, 'pools'>, dataset: Dataset, type?: R[0]): Promise<R[]> {
    const session = await this.#session(pack)
    const manifest = await session.manifest
    const [published, newer] = await Promise.all([
      this.#slices(session, dataset, (content) => [...decodeRows<R>(content)]),
      this.#call ? readRowTail(this.#call, pack, manifest.toBlock) : []
    ])
    return [...published.flat(), ...(newer.filter((r) => type === undefined || r[0] === type) as R[])]
  }

  /** The number of parts that notes() takes. */
  async noteParts(): Promise<number> {
    return (await (await this.#session('notes')).manifest).files.notes!.length + (this.#call ? 1 : 0)
  }

  /** One part of all encrypted notes, oldest first: there can be far more than fit into memory. */
  async notes(part: number): Promise<EncryptedNote[]> {
    const session = await this.#session('notes')
    const manifest = await session.manifest
    const file = manifest.files.notes![part]
    const rows = file
      ? [...decodeRows<NoteRow>(await this.#file(session, 'notes', part, file))]
      : await readRowTail(this.#rpc(), 'notes', manifest.toBlock)
    if (file) this.#onProgress('notes', 'notes', part + 1, manifest.files.notes!.length)
    return rows.flatMap((r) => (r[0] === 'note' ? [{ blockNumber: r[1], transactionHash: r[2], encryptedNote: r[3] }] : []))
  }

  async noteAccounts(): Promise<NoteAccount[]> {
    const rows = await this.#rows<Extract<NoteRow, ['account', ...unknown[]]>>('notes', 'accounts', 'account')
    return rows.map(([, blockNumber, , address, encryptedAccount]) => ({ blockNumber, address, encryptedAccount }))
  }

  /** One entry per ENS name; the last registration wins. */
  async relayers(): Promise<Relayer[]> {
    const last = new Map<string, Relayer>()
    for (const [, blockNumber, , ensName, ensHash, relayerAddress] of await this.#rows<RelayerRow>('relayers', 'rows')) {
      last.delete(ensName)
      last.set(ensName, { blockNumber, ensName, ensHash, relayerAddress })
    }
    return [...last.values()]
  }

  async governance(): Promise<{ proposals: Proposal[]; votes: Vote[]; delegations: Delegation[] }> {
    const proposals: Proposal[] = []
    const votes: Vote[] = []
    const delegations: Delegation[] = []
    const senders = new Map<string, { from: string; input: string }>()
    for (const row of await this.#rows<GovernanceRow>('governance', 'rows')) {
      if (row[0] === 'proposal') {
        const [, blockNumber, transactionHash, id, proposer, target, startTime, endTime, description] = row
        proposals.push({ id, proposer, target, startTime, endTime, description, blockNumber, transactionHash })
      } else if (row[0] === 'vote') {
        const [, blockNumber, transactionHash, time, proposalId, voter, support, amount, from, input] = row
        if (from !== null && input !== null) senders.set(transactionHash, { from, input })
        const sender = senders.get(transactionHash)
        if (!sender) throw new Error('governance: vote without sender')
        votes.push({ proposalId, voter, support, votes: amount, time, blockNumber, transactionHash, ...sender })
      } else {
        const [type, blockNumber, , account, delegatee] = row
        delegations.push({ type, account, delegatee, blockNumber })
      }
    }
    return { proposals, votes, delegations }
  }

  /**
   * Checks pools against the user's own RPC, trusting neither host nor signature: number of deposits, Merkle root from all
   * leaves, every nullifier spent, balance. Reads newer events first, so that no archive node is needed. Takes about half a
   * minute of hashing for all pools. The RPC sees which pools are asked about.
   */
  async check(poolIds: readonly string[] = POOLS.map((p) => p.id), minSurplus: Readonly<Record<string, bigint>> = {}): Promise<PoolCheck[]> {
    const call = this.#rpc()
    const core = await this.#core()
    const { slices } = core
    const tail = await this.#sync(core.manifest)
    const { block } = tail
    const results: PoolCheck[] = []
    for (const id of poolIds) {
      const i = poolIndex(id)
      const pool = POOLS[i]!
      const [tree, state] = [this.#tree(core, tail, i), await readPool(call, pool, block)]
      const nullifiers = slices.flat().flatMap((g) => (g.pool === i ? Array.from({ length: g.withdrawals }, (_, j) => g.nullifiers.hex(j)) : []))
      nullifiers.push(...tail.withdrawals[i]!.map((w) => w.nullifierHash))
      if (new Set(nullifiers).size !== nullifiers.length) throw new Error(`${id}: duplicate nullifier`)
      const claim = { deposits: tree.count, withdrawals: nullifiers.length, root: treeRoot({ ...tree, nodes: [] }) }
      const surplus = checkPool(pool, claim, state, minSurplus[id])
      await checkSpent(call, pool, nullifiers, block)
      results.push({ id, surplus: surplus.toString(), complete: provesComplete(pool, surplus) })
    }
    return results
  }
}
