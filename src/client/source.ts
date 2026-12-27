import { concat, mapLimit, sha256, toHex } from '../shared/bytes.ts'
import type { Bytes } from '../shared/bytes.ts'
import { MANIFEST, checkSignature, filePath, listFiles, parseManifest, splitManifest } from '../shared/format.ts'
import type { Dataset, FileRef, Manifest, PackName } from '../shared/format.ts'

const MANIFEST_LIMIT = 8 * 2 ** 20
const DAY_SECONDS = 24 * 3600
/** A download is given up when no data arrives for this long. */
const STALL_MS = 20_000
/** Nor may a host keep us waiting by sending very slowly: this long, and longer for large files (2 KB per second). */
const TOTAL_MS = 30_000
const BYTES_PER_MS = 2

const PARALLEL = 6

/** Keeps manifests and files under their paths. What it returns is verified again on every read. */
export interface Store {
  get(name: string): Promise<Bytes | null>
  put(name: string, content: Bytes): Promise<void>
  prune(isOld: (name: string) => boolean): Promise<void>
}

export interface SourceOptions {
  /**
   * Base URLs, tried in this order. May be empty if there is a `store` with data. `URL#KEY` names a mirror whose manifests
   * are signed by another key, 64 hex digits. The data of every mirror listed here is trusted as far as its key.
   */
  mirrors: readonly string[]
  /** For mirrors without a key of their own: 64 hex digits, or null to accept unsigned data on purpose. */
  publicKey: string | null
  /** Data older than this many seconds is only used if no mirror has newer data. Default: 3 days. */
  maxAge?: number
  /** Manifests with a lower toBlock are refused. */
  minToBlock?: number
  /** Keep verified files in the browser's Cache Storage. Default: true where it exists. */
  persist?: boolean
  /**
   * Keeps whole packs here instead, so that it can be used without any mirror: a new manifest is only taken over once all
   * files of its pack are stored. What is in it without a signature is trusted like the program itself, and so is everything
   * if there are no mirrors. Otherwise its signature must be by a key in use, so that a change of the publisher takes effect.
   */
  store?: Store
  fetch?: typeof fetch
}

class TimeoutError extends Error {}

async function readCapped(stream: ReadableStream<Uint8Array>, limit: number, onChunk = () => {}): Promise<Bytes> {
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return concat(chunks)
    onChunk()
    size += value.length
    if (size > limit) {
      reader.cancel().catch(() => {})
      throw new Error('larger than declared')
    }
    chunks.push(value)
  }
}

interface Mirror {
  url: string
  key: string | null
}

function checkKey(key: string): string {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('a public key is 64 lower-case hex digits')
  return key
}

/** Reads manifests and files from the first mirror that has them. Nothing unverified leaves this class. */
export class Source {
  readonly #mirrors: Mirror[]
  /** What a manifest kept by the browser may be signed by. */
  readonly #keys: (string | null)[]
  readonly #maxAge: number
  readonly #minToBlock: number
  readonly #fetch: typeof fetch
  readonly #store: Store
  readonly #keepsAll: boolean
  /** The newest manifest seen; what the store keeps can be lost. */
  readonly #newest = new Map<PackName, Manifest>()
  /** Mirrors that kept us waiting are asked last from then on. */
  readonly #slow = new Set<Mirror>()

  constructor({ mirrors, publicKey, maxAge = 3 * DAY_SECONDS, minToBlock = 0, persist = true, store, fetch: fetcher }: SourceOptions) {
    if (!mirrors.length && !store) throw new Error('no mirrors')
    if (publicKey !== null) {
      if (typeof publicKey !== 'string') throw new Error('publicKey is required (null to accept unsigned data)')
      checkKey(publicKey)
    }
    if (!(maxAge > 0)) throw new Error('maxAge must be positive')
    if (!Number.isSafeInteger(minToBlock) || minToBlock < 0) throw new Error('minToBlock must be a block number')
    this.#mirrors = mirrors.map((mirror) => {
      const [url, key] = mirror.split(/#(.*)/s) as [string, string?]
      return { url: url.replace(/\/+$/, ''), key: key === undefined ? publicKey : checkKey(key) }
    })
    this.#keys = [...new Set(this.#mirrors.map((m) => m.key))].sort()
    this.#maxAge = maxAge
    this.#minToBlock = minToBlock
    this.#fetch = fetcher ?? ((...args) => fetch(...args))
    this.#keepsAll = store !== undefined
    this.#store = store ?? new BrowserStore(persist ? `tornado-index-${this.#keys.map((k) => k ?? 'unsigned').join('-')}` : null)
  }

  async #download(url: string, limit: number, total: number, cache: RequestCache): Promise<Bytes> {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const alive = () => {
      clearTimeout(timer)
      timer = setTimeout(() => abort.abort(), STALL_MS)
    }
    alive()
    const deadline = setTimeout(() => abort.abort(), total)
    try {
      const response = await this.#fetch(url, { cache, credentials: 'omit', referrerPolicy: 'no-referrer', signal: abort.signal })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      return await readCapped(response.body, limit, alive)
    } catch (e) {
      throw abort.signal.aborted ? new TimeoutError('timed out') : e
    } finally {
      clearTimeout(timer)
      clearTimeout(deadline)
    }
  }

  #ordered(): Mirror[] {
    return [...this.#mirrors].sort((a, b) => Number(this.#slow.has(a)) - Number(this.#slow.has(b)))
  }
  #failed(mirror: Mirror, error: unknown): string {
    if (error instanceof TimeoutError) this.#slow.add(mirror)
    return `${mirror.url}: ${(error as Error).message}`
  }

  isStale(manifest: Manifest): boolean {
    return Date.now() / 1000 - manifest.toBlockTime > this.#maxAge
  }

  async #parse(bytes: Bytes, pack: PackName, keys: readonly (string | null)[], isStored = false): Promise<Manifest> {
    const signed = splitManifest(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
    const isTrusted = isStored && this.#keepsAll && (!signed.signatures.length || !this.#mirrors.length)
    if (!isTrusted && !keys.includes(null)) await checkSignature(signed, keys as string[])
    const manifest = parseManifest(signed.line, pack)
    // Otherwise one bad manifest would never look old and would keep out all later ones.
    if (manifest.toBlockTime > Date.now() / 1000 + DAY_SECONDS) throw new Error('its time lies in the future')
    if (manifest.toBlock < this.#minToBlock) throw new Error(`older than block ${this.#minToBlock}`)
    return manifest
  }

  /** The first mirror's manifest that is recent and not older than one seen before; else the newest that can be had. */
  async manifest(pack: PackName): Promise<Manifest> {
    const name = `${pack}/${MANIFEST}`
    const load = async () => {
      const saved = await this.#store.get(name)
      return saved && (await this.#parse(saved, pack, this.#keys, true).catch(() => null))
    }
    const newer = (a: Manifest | null | undefined, b: Manifest | null | undefined) => (a && b ? (a.toBlock >= b.toBlock ? a : b) : (a ?? b))
    let best = newer(this.#newest.get(pack), await load())
    let bestBytes: Bytes | undefined
    const problems: string[] = []
    for (const mirror of this.#ordered()) {
      try {
        const bytes = await this.#download(`${mirror.url}/${pack}/${MANIFEST}`, MANIFEST_LIMIT, TOTAL_MS, 'no-store')
        const manifest = await this.#parse(bytes, pack, [mirror.key])
        if (best && manifest.toBlock < best.toBlock) throw new Error(`has block ${manifest.toBlock}, but ${best.toBlock} was published`)
        if (this.#keepsAll) await this.#update(manifest, bytes, best)
        best = manifest
        bestBytes = bytes
        if (!this.isStale(manifest)) break
      } catch (e) {
        problems.push(this.#failed(mirror, e))
      }
    }
    if (!best) throw new Error(`${pack}: no usable manifest (${problems.join('; ') || 'nothing is stored'})`)
    this.#newest.set(pack, best)
    if (this.#keepsAll) return best
    // Another tab may have stored a newer one meanwhile.
    const stored = await load()
    if (bestBytes && !(stored && stored.toBlock > best.toBlock)) await this.#store.put(name, bestBytes)
    const names = new Set(listFiles(best).map((f) => f.path))
    await this.#store.prune((name) => name.startsWith(`${pack}/`) && !name.endsWith(MANIFEST) && !names.has(name))
    return best
  }

  /** Files of the manifest before stay until the next update, since another process may still read them. */
  async #update(manifest: Manifest, bytes: Bytes, before: Manifest | null | undefined): Promise<void> {
    const { pack } = manifest
    const name = `${pack}/${MANIFEST}`
    const saved = await this.#store.get(name)
    if (saved && toHex(saved) === toHex(bytes)) return
    await mapLimit(listFiles(manifest), PARALLEL, async ({ dataset, index, file, path }) => {
      if (!(await this.#store.get(path))) await this.file(pack, dataset, index, file)
    })
    // Another process may have been faster.
    const stored = await this.#store.get(name)
    const other = stored && (await this.#parse(stored, pack, this.#keys, true).catch(() => null))
    if (other && other.toBlock > manifest.toBlock) return
    await this.#store.put(name, bytes)
    const names = new Set([manifest, before, other].flatMap((m) => (m ? listFiles(m).map((f) => f.path) : [])))
    await this.#store.prune((name) => name.startsWith(`${pack}/`) && !names.has(name))
  }

  /** One file, checked against its hash. */
  async file(pack: PackName, dataset: Dataset, index: number, file: FileRef): Promise<Bytes> {
    const name = filePath(pack, dataset, index, file)
    const unpack = async (packed: Bytes): Promise<Bytes> => {
      let content = packed
      // A host that sets Content-Encoding has already made the browser unpack the file.
      if (packed[0] === 0x1f && packed[1] === 0x8b) {
        content = await readCapped(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip')), file.bytes)
      }
      if (content.length !== file.bytes || (await sha256(content)) !== file.sha256) throw new Error('does not match the manifest')
      return content
    }
    const saved = await this.#store.get(name)
    if (saved) {
      try {
        return await unpack(saved)
      } catch {} // damaged: download it again
    }
    const problems: string[] = []
    for (const mirror of this.#ordered()) {
      for (const cache of ['default', 'reload'] as const) {
        let packed: Bytes
        try {
          packed = await this.#download(`${mirror.url}/${name}`, file.bytes + 65536, TOTAL_MS + file.bytes / BYTES_PER_MS, cache)
        } catch (e) {
          problems.push(this.#failed(mirror, e))
          break
        }
        try {
          const content = await unpack(packed)
          await this.#store.put(name, packed)
          return content
        } catch (e) {
          problems.push(this.#failed(mirror, e)) // perhaps from the browser's HTTP cache: ask once more without it
        }
      }
    }
    throw new Error(`${name}: cannot be loaded (${problems.join('; ') || 'missing or damaged in the store'})`)
  }
}

/** Cache Storage, if the browser has it and lets us use it. Its content is verified on every read, like a download. */
class BrowserStore implements Store {
  readonly #open: Promise<Cache | null>

  constructor(name: string | null) {
    this.#open = name !== null && typeof caches !== 'undefined' ? caches.open(name).catch(() => null) : Promise.resolve(null)
    if (name !== null) this.#open.then((cache) => cache && BrowserStore.#dropOthers(name)).catch(() => {})
  }
  /** What was kept for publishers that are no longer in use. */
  static async #dropOthers(name: string): Promise<void> {
    for (const other of await caches.keys()) if (other.startsWith('tornado-index-') && other !== name) await caches.delete(other)
  }
  static #url = (name: string) => `https://tornado-index.invalid/${name}`

  async get(name: string): Promise<Bytes | null> {
    try {
      const response = await (await this.#open)?.match(BrowserStore.#url(name))
      return response ? new Uint8Array(await response.arrayBuffer()) : null
    } catch {
      return null
    }
  }
  async put(name: string, content: Bytes): Promise<void> {
    try {
      await (await this.#open)?.put(BrowserStore.#url(name), new Response(content))
    } catch {} // for example no space left
  }
  async prune(isOld: (name: string) => boolean): Promise<void> {
    try {
      const cache = await this.#open
      for (const request of (await cache?.keys()) ?? []) {
        if (isOld(new URL(request.url).pathname.slice(1))) await cache!.delete(request)
      }
    } catch {}
  }
}
