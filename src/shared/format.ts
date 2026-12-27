import { fromHex, sha256, toHex, utf8 } from './bytes.ts'
import type { Bytes } from './bytes.ts'
import { verifyEd25519 } from './ed25519.ts'
import { POOLS } from './pools.ts'

export const FORMAT = 'tornado-index-1'
export const CHAIN_ID = 1
export const FIRST = 8912896
/** Builders take the highest finalized multiple of this, so they agree on H. */
export const DAY = 7200
/** Events per slice of core and details. */
export const SLICE_EVENTS = 8192
/** Bytes per slice of rows. */
export const SLICE_BYTES = 2 ** 20
export const LATEST = 10
export const MANIFEST = 'manifest.jsonl'

/** The datasets of each pack, in manifest order. */
export const PACKS = {
  pools: ['core', 'details', 'nodes'],
  notes: ['notes', 'accounts'],
  relayers: ['rows'],
  governance: ['rows']
} as const
export type PackName = keyof typeof PACKS
export type Dataset = (typeof PACKS)[PackName][number]
export const PACK_NAMES = Object.keys(PACKS) as PackName[]

/** Size and hash of a slice's content, before gzip. */
export interface FileRef {
  bytes: number
  sha256: string
}
export interface PoolState {
  id: string
  address: string
  deposits: number
  withdrawals: number
  root: string
  balance: string
  surplus: string
  /** Times of the last deposits, oldest first. */
  latest: number[]
}
export interface Manifest {
  pack: PackName
  toBlock: number
  toBlockHash: string
  toBlockTime: number
  /** Only in the pack `pools`. */
  pools?: PoolState[]
  files: Partial<Record<Dataset, FileRef[]>>
}

export const FILE_PATH = /^(pools|notes|relayers|governance)\/[a-z]+-\d+-[0-9a-f]{16}\.gz$/
export const filePath = (pack: PackName, dataset: string, index: number, file: FileRef): string =>
  `${pack}/${dataset}-${index}-${file.sha256.slice(0, 16)}.gz`

export const describe = async (content: Bytes): Promise<FileRef> => ({ bytes: content.length, sha256: await sha256(content) })

/** All files of a manifest with their paths. */
export const listFiles = (m: Manifest): { dataset: Dataset; index: number; file: FileRef; path: string }[] =>
  PACKS[m.pack].flatMap((dataset) => m.files[dataset]!.map((file, index) => ({ dataset, index, file, path: filePath(m.pack, dataset, index, file) })))

/** The canonical first line of a manifest file, without newline. */
export function manifestLine(m: Manifest): string {
  const { pack, toBlock, toBlockHash, toBlockTime } = m
  const pools = m.pools?.map(({ id, address, deposits, withdrawals, root, balance, surplus, latest }) => ({
    id, address, deposits, withdrawals, root, balance, surplus, latest
  }))
  const files = Object.fromEntries(PACKS[pack].map((d) => [d, m.files[d]!.map(({ bytes, sha256 }) => ({ bytes, sha256 }))]))
  return JSON.stringify({ format: FORMAT, pack, chainId: CHAIN_ID, toBlock, toBlockHash, toBlockTime, ...(pools && { pools }), files })
}

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
const isHex = (s: unknown, bytes: number) => typeof s === 'string' && s.length === 2 + bytes * 2 && /^0x[0-9a-f]+$/.test(s)

export function parseManifest(line: string, pack: PackName): Manifest {
  const check = (ok: unknown, what: string) => {
    if (!ok) throw new Error(`bad ${pack} manifest: ${what}`)
  }
  let m: Manifest
  let canonical: string | undefined
  try {
    m = JSON.parse(line)
    if (m.pack === pack) canonical = manifestLine(m)
  } catch {
    throw new Error(`bad ${pack} manifest: cannot be read`)
  }
  check(canonical === line, 'wrong format, pack or chain, or not in canonical form')
  check(isCount(m.toBlock) && m.toBlock >= FIRST && m.toBlock <= 0xffffffff, 'toBlock')
  check(isHex(m.toBlockHash, 32) && isCount(m.toBlockTime) && m.toBlockTime > 0, 'block')
  for (const dataset of PACKS[pack]) {
    const files = m.files[dataset]!
    check(files.length > 0 && files.every((f) => isCount(f.bytes) && /^[0-9a-f]{64}$/.test(f.sha256)), dataset)
  }
  check((pack === 'pools') === (m.pools !== undefined), 'pools')
  if (m.pools) {
    check(m.pools.length === POOLS.length, 'number of pools')
    m.pools.forEach((p, i) => {
      check(p.id === POOLS[i]!.id && p.address === POOLS[i]!.address, 'pool list')
      check(isCount(p.deposits) && isCount(p.withdrawals) && isHex(p.root, 32), `${p.id}`)
      check(/^\d+$/.test(p.balance) && /^-?\d+$/.test(p.surplus), `${p.id} balance`)
      check(p.latest.length === Math.min(LATEST, p.deposits) && p.latest.every(isCount), `${p.id} latest`)
    })
    const events = m.pools.reduce((n, p) => n + p.deposits + p.withdrawals, 0)
    const slices = Math.max(1, Math.ceil(events / SLICE_EVENTS))
    check(m.files.core!.length === slices && m.files.details!.length === slices && m.files.nodes!.length === 1, 'number of slices')
  }
  return m
}

/** A manifest file: the manifest line, then signature lines. */
export interface SignedManifest {
  line: string
  signatures: string[]
}

export function splitManifest(text: string): SignedManifest {
  const lines = text.split('\n')
  if (lines.length < 2 || lines.pop() !== '') throw new Error('bad manifest: no newline at the end')
  return { line: lines[0]!, signatures: lines.slice(1) }
}
export const joinManifest = ({ line, signatures }: SignedManifest): string => [line, ...signatures].map((l) => l + '\n').join('')

export const signatureLine = (publicKey: Bytes, signature: Bytes): string => `ed25519 ${toHex(publicKey)} ${toHex(signature)}`

/** Passes if one of the keys has signed the manifest. */
export async function checkSignature({ line, signatures }: SignedManifest, publicKeys: string | readonly string[]): Promise<void> {
  const keys = [publicKeys].flat()
  if (!keys.every((k) => /^[0-9a-f]{64}$/.test(k))) throw new Error('a public key is 64 lower-case hex digits')
  for (const s of signatures) {
    const [, key, signature] = /^ed25519 ([0-9a-f]{64}) ([0-9a-f]{128})$/.exec(s) ?? []
    if (key && keys.includes(key) && (await verifyEd25519(fromHex(key, 32), fromHex(signature!, 64), utf8(line)))) return
  }
  throw new Error('the manifest has no valid signature by the expected key')
}
