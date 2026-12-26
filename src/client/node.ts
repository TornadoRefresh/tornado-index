import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { Bytes } from '../shared/bytes.ts'
import { TornadoIndex } from './index.ts'
import type { IndexOptions, Store } from './index.ts'

// The entry point for Node programs: keeps the index in a directory and downloads through Node's own HTTP modules.

const DATA_FILE = /^(pools|notes|relayers|governance)\/[a-z]+-\d+-[0-9a-f]{16}\.gz$/
/** Left behind by a process that was killed. */
const PARTIAL_FILE = /^(pools|notes|relayers|governance)\/[a-z0-9.-]+\.\d+\.tmp$/
const HOUR_MS = 3_600_000

const PROXY_VARIABLES = ['http_proxy', 'https_proxy', 'all_proxy']
const OWN_AGENTS: unknown[] = [http.globalAgent, https.globalAgent]

/** A directory with the same layout as a published index, so a copy of one can be shipped with a program. */
export class DirectoryStore implements Store {
  readonly #directory: string
  constructor(directory: string) {
    this.#directory = directory
  }

  async get(name: string): Promise<Bytes | null> {
    try {
      return new Uint8Array(await fs.promises.readFile(path.join(this.#directory, name)))
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }
  async put(name: string, content: Bytes): Promise<void> {
    const file = path.join(this.#directory, name)
    const partial = `${file}.${process.pid}.tmp`
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    try {
      await fs.promises.writeFile(partial, content)
      await fs.promises.rename(partial, file)
    } catch (e) {
      await fs.promises.rm(partial, { force: true })
      throw e
    }
  }
  /** Touches nothing but data files of an index. */
  async prune(isOld: (name: string) => boolean): Promise<void> {
    const names = await fs.promises.readdir(this.#directory, { recursive: true }).catch(() => [])
    for (const name of names.map((n) => n.split(path.sep).join('/'))) {
      const file = path.join(this.#directory, name)
      const isLeft = async () => Date.now() - (await fs.promises.stat(file)).mtimeMs > HOUR_MS
      try {
        if (DATA_FILE.test(name) ? isOld(name) : PARTIAL_FILE.test(name) && (await isLeft())) await fs.promises.rm(file, { force: true })
      } catch {} // A file that cannot be deleted, for example because it is in use, only takes up space.
    }
  }
}

/**
 * GET requests through `http.globalAgent` and `https.globalAgent`. The built-in fetch ignores these, so a program that sets
 * them to use Tor or another proxy would show its real address to the mirrors. For the same reason nothing is downloaded if
 * a proxy is only named in the environment, which these agents ignore. Redirects are not followed.
 */
export const agentFetch = (headers: Record<string, string> = {}): typeof fetch => (url, options) =>
  new Promise((resolve, reject) => {
    const { get, globalAgent } = String(url).startsWith('https:') ? https : http
    const ignored = Object.keys(process.env).find((name) => PROXY_VARIABLES.includes(name.toLowerCase()) && process.env[name])
    if (ignored && OWN_AGENTS.includes(globalAgent)) throw new Error(`the proxy in ${ignored} is not supported`)
    const request = get(String(url), { headers, signal: options?.signal ?? undefined }, (reply) => {
      if (reply.statusCode === 200) return resolve(new Response(Readable.toWeb(reply) as ReadableStream))
      reply.destroy()
      reject(new Error(`HTTP ${reply.statusCode}`))
    })
    request.on('error', reject)
    request.on('close', () => reject(new Error('connection closed'))) // for example after status 101
  })

export interface NodeOptions extends Omit<IndexOptions, 'store' | 'persist' | 'fetch'> {
  directory: string
  /** Sent to the mirrors. */
  headers?: Record<string, string>
}

export const openIndex = ({ directory, headers, ...options }: NodeOptions): TornadoIndex =>
  new TornadoIndex({ ...options, store: new DirectoryStore(directory), fetch: agentFetch(headers) })
