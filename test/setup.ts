import test from 'node:test'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { MANIFEST, PACK_NAMES, parseManifest, splitManifest } from '../src/shared/format.ts'
import type { PackName } from '../src/shared/format.ts'
import { build as buildIndex } from '../src/producer/build.ts'
import type { BuildOptions } from '../src/producer/build.ts'
import { keygen } from '../src/producer/keys.ts'
import { serve } from '../src/producer/serve.ts'
import { verify } from '../src/producer/verify.ts'
import type { VerifyOptions } from '../src/producer/verify.ts'
import { MockChain, fill } from './mock.ts'

/** What the tests of builder and client share: a mock chain, temporary directories, short forms of the commands. */

export const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tornado-index-test-'))
test.after(() => fs.rmSync(root, { recursive: true, force: true }))
let dirs = 0
export const freshDir = () => path.join(root, `d${dirs++}`)
export const key = path.join(root, 'key.pem')
export const publicKey = keygen(key)

export const chain = await new MockChain().listen()
fill(chain)
test.after(() => chain.close())
test.beforeEach(() => chain.reset())

export const build = (out: string, options: Partial<BuildOptions> = {}) => buildIndex({ rpc: chain.url, out, retryDelay: 1, ...options })
export const check = (out: string, options: Partial<VerifyOptions> = {}) => verify({ rpc: chain.url, out, retryDelay: 1, full: true, ...options })
export const manifestFile = (out: string, pack: PackName) => path.join(out, pack, MANIFEST)
export const text = (out: string, pack: PackName = 'pools') => fs.readFileSync(manifestFile(out, pack), 'utf8')
export const parse = (out: string, pack: PackName = 'pools') => parseManifest(splitManifest(text(out, pack)).line, pack)
export const all = (out: string) => PACK_NAMES.map((p) => text(out, p)).join('')
export const contents = (out: string) => {
  const names = fs.readdirSync(out, { recursive: true }).map(String).sort()
  const files = names.filter((n) => fs.statSync(path.join(out, n)).isFile())
  return Object.fromEntries(files.map((n) => [n, fs.readFileSync(path.join(out, n)).toString('base64')]))
}
export const withServer = async (out: string, fn: (url: string) => Promise<void>) => {
  const server = await serve(out, 0)
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

export const isCall = (method: string, params: any[], selector: string) => method === 'eth_call' && params[0].data.startsWith(selector)
export type Raw = { topics: string[]; address: string; data: string; blockNumber: string; logIndex: string }
export const dropLog = (drop: (l: Raw) => boolean) => (method: string, _params: any[], result: any) =>
  method === 'eth_getLogs' ? result.filter((l: Raw) => !drop(l)) : result
const topicOf = (kind: string) => chain.logs.find((l) => l.kind === kind)!.topics[0]
export const [DEPOSIT, WITHDRAWAL] = [topicOf('deposit'), topicOf('withdrawal')]
