import { describe, checkSignature, PACKS, PACK_NAMES } from '../shared/format.ts'
import type { Manifest, PackName } from '../shared/format.ts'
import { POOLS } from '../shared/pools.ts'
import type { Call } from '../shared/rules.ts'
import { checkChain, getFinalized, getHeader } from './fetch.ts'
import { PoolsBuilder, surplusLimits } from './pools.ts'
import { RowsBuilder } from './rows.ts'
import { Rpc } from './rpc.ts'
import { readManifest } from './store.ts'
import type { WriteSlice } from './store.ts'

export interface VerifyOptions {
  rpc: string
  out: string
  /** Ask the chain about every nullifier, not only about the latest ones. */
  full?: boolean
  /** Require a valid signature by this key. */
  publicKey?: string | undefined
  /** By pool id, for a negative surplus that is known and accepted. */
  minSurplus?: Readonly<Record<string, bigint>>
  log?: (line: string) => void
  retryDelay?: number
}

/** Without `full`, this many of the latest nullifiers of each pool are checked. */
const RECENT = 1000

const describeOnly: WriteSlice = (_dataset, _index, content) => describe(content)

/**
 * Trusts nothing in the directory: all files are decoded, encoded and cut again, and must give the same manifest, which
 * must agree with the chain. Fields that the chain cannot confirm (see "Trust" in SPEC.md) need a build from scratch.
 */
export async function verify({ rpc: url, out, full = false, publicKey, minSurplus = {}, log = () => {}, retryDelay }: VerifyOptions): Promise<Manifest[]> {
  const rpc = new Rpc(url, retryDelay)
  const call: Call = (method, params) => rpc.call(method, params)
  await checkChain(rpc)
  const finalized = await getFinalized(rpc)
  const manifests: Manifest[] = []
  for (const pack of PACK_NAMES) manifests.push(await verifyPack(pack))
  return manifests

  async function verifyPack(pack: PackName): Promise<Manifest> {
    const published = readManifest(out, pack)
    if (!published) throw new Error(`${pack}: no manifest`)
    const { manifest } = published
    if (publicKey !== undefined) await checkSignature(published, publicKey)
    const { toBlock, toBlockHash, toBlockTime } = manifest
    if (toBlock > finalized) throw new Error(`${pack}: toBlock is not finalized`)
    const header = await getHeader(rpc, toBlock)
    if (header.hash !== toBlockHash || header.time !== toBlockTime) throw new Error(`${pack}: toBlock does not match the chain`)

    let content: Pick<Manifest, 'pools' | 'files'>
    if (pack === 'pools') {
      const builder = new PoolsBuilder(describeOnly)
      await builder.load(out, manifest, true)
      builder.nodes = POOLS.map(() => [])
      const checked = builder.nullifiers.map((list) => (full ? 0 : Math.max(0, list.length - RECENT)))
      content = await builder.finish(call, toBlock, { checked, minSurplus: surplusLimits(minSurplus) }, log)
    } else {
      const builder = new RowsBuilder(pack, describeOnly)
      await builder.load(out, manifest, true)
      content = await builder.finish(call, toBlock)
    }
    for (const dataset of PACKS[pack]) {
      if (JSON.stringify(content.files[dataset]) !== JSON.stringify(manifest.files[dataset])) throw new Error(`${pack}: ${dataset} is not in the prescribed form`)
    }
    if (JSON.stringify(content.pools) !== JSON.stringify(manifest.pools)) throw new Error(`${pack}: the manifest does not match the files and the chain`)
    log(`${pack}: ok up to block ${toBlock}`)
    return manifest
  }
}
