import fs from 'node:fs'
import { DAY, FIRST, PACK_NAMES, checkSignature, manifestLine } from '../shared/format.ts'
import type { Manifest, PackName } from '../shared/format.ts'
import { POOLS } from '../shared/pools.ts'
import type { Call } from '../shared/rules.ts'
import { checkChain, getFinalized, getHeader, readWindows } from './fetch.ts'
import type { Header } from './fetch.ts'
import { loadSigner } from './keys.ts'
import type { Signer } from './keys.ts'
import { PoolsBuilder, surplusLimits } from './pools.ts'
import { RowsBuilder } from './rows.ts'
import { Rpc } from './rpc.ts'
import { lock, publish, readManifest, sliceWriter, writeHostFiles } from './store.ts'
import type { Published } from './store.ts'

export interface BuildOptions {
  rpc: string
  out: string
  /** Private key file. Without it the manifests are unsigned. */
  key?: string | undefined
  /** Last block; by default the highest finalized multiple of DAY. */
  to?: number | undefined
  /** By pool id: accept a surplus down to this value, for funds that a token contract took from the pool. */
  minSurplus?: Readonly<Record<string, bigint>>
  log?: (line: string) => void
  retryDelay?: number
}

export interface BuildResult {
  toBlock: number
  manifests: Partial<Record<PackName, Manifest>>
  /** Packs other than `pools` that could not be built; their last version stays published. */
  failed: Partial<Record<PackName, Error>>
}

/** Builds and publishes all packs. Throws, and publishes nothing, if `pools` fails. */
export async function build(options: BuildOptions): Promise<BuildResult> {
  const signer = options.key === undefined ? null : loadSigner(options.key)
  fs.mkdirSync(options.out, { recursive: true })
  const unlock = lock(options.out)
  try {
    return await run(options, signer)
  } finally {
    unlock()
  }
}

/** One pack during a build. */
interface Job {
  pack: PackName
  previous: Published | null
  builder: PoolsBuilder | RowsBuilder
}

async function run({ rpc: url, out, to, minSurplus = {}, log = () => {}, retryDelay }: BuildOptions, signer: Signer | null): Promise<BuildResult> {
  const rpc = new Rpc(url, retryDelay)
  const call: Call = (method, params) => rpc.call(method, params)
  surplusLimits(minSurplus) // refuses unknown pools before anything is read

  await checkChain(rpc)
  const finalized = await getFinalized(rpc)
  const block = to ?? Math.floor(finalized / DAY) * DAY
  if (!Number.isSafeInteger(block) || block < FIRST || block > finalized) throw new Error(`block ${block} is not finalized or too old`)
  const top = await getHeader(rpc, block)

  const result: BuildResult = { toBlock: block, manifests: {}, failed: {} }
  const jobs = new Map<PackName, Job>()
  const next = new Map<PackName, number>()
  const fail = (pack: PackName, error: unknown) => {
    if (pack === 'pools') throw error
    result.failed[pack] = error as Error
    jobs.delete(pack)
    next.delete(pack)
    log(`${pack}: ${(error as Error).message}`)
  }
  for (const pack of PACK_NAMES) {
    try {
      jobs.set(pack, await open(rpc, out, pack, top, signer))
    } catch (e) {
      fail(pack, e)
    }
  }

  // Everything below runs in block order. A pack that fails once is dropped, so it can never publish a gap.
  for (const [pack, job] of jobs) next.set(pack, job.previous ? job.previous.manifest.toBlock + 1 : FIRST)
  log(`blocks ${Math.min(...next.values())} to ${block}`)
  const published = (from: number, to: number) => (jobs.get('pools')!.builder as PoolsBuilder).published(from, to)
  let events = 0
  for await (const window of readWindows(rpc, { next, published }, block)) {
    for (const [pack, found] of window) {
      const job = jobs.get(pack)
      if (!job) continue
      try {
        if (found instanceof Error) throw found
        await job.builder.addLogs(found)
        events += found.logs.length
      } catch (e) {
        fail(pack, e)
      }
    }
  }
  log(`${events} new events`)

  const limitsAfter = (previous?: Manifest) => ({
    checked: POOLS.map((_, i) => previous?.pools![i]!.withdrawals ?? 0),
    minSurplus: surplusLimits(minSurplus, previous)
  })
  const ready: { job: Job; manifest: Manifest }[] = []
  for (const job of [...jobs.values()]) {
    try {
      const { builder, previous } = job
      const content = builder instanceof PoolsBuilder ? await builder.finish(call, block, limitsAfter(previous?.manifest), log) : await builder.finish(call, block)
      ready.push({ job, manifest: { pack: job.pack, toBlock: block, toBlockHash: top.hash, toBlockTime: top.time, ...content } })
    } catch (e) {
      fail(job.pack, e)
    }
  }
  if ((await getHeader(rpc, block)).hash !== top.hash) throw new Error(`block ${block} changed during the build`)

  for (const { job, manifest } of ready) {
    const line = manifestLine(manifest)
    // Signatures by others stay valid as long as the line is the same.
    const others = job.previous?.line === line ? job.previous.signatures.filter((s) => !signer || !s.startsWith(`ed25519 ${signer.publicKey} `)) : []
    publish(out, manifest, { line, signatures: signer ? [signer.sign(line), ...others] : others }, job.previous)
    result.manifests[job.pack] = manifest
  }
  writeHostFiles(out)
  return result
}

async function open(rpc: Rpc, out: string, pack: PackName, top: Header, signer: Signer | null): Promise<Job> {
  const previous = readManifest(out, pack)
  const write = sliceWriter(out, pack)
  const builder = pack === 'pools' ? new PoolsBuilder(write) : new RowsBuilder(pack, write)
  if (previous) {
    const { toBlock, toBlockHash } = previous.manifest
    if (previous.signatures.length && !signer) throw new Error('the published manifest is signed: pass --key')
    // Going on from data vouches for all of it, also for what the chain cannot confirm.
    if (signer) {
      await checkSignature(previous, signer.publicKey).catch(() => {
        throw new Error('this key has not signed the published data: build from scratch in an empty directory')
      })
    }
    if (toBlock > top.number) throw new Error(`already published up to ${toBlock}, refusing to go back to ${top.number}`)
    if ((await getHeader(rpc, toBlock)).hash !== toBlockHash) throw new Error('the published block is no longer on the chain')
    await builder.load(out, previous.manifest)
  }
  return { pack, previous, builder }
}
