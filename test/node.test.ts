import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { bundle } from '../scripts/bundle.ts'
import { agentFetch, openIndex } from '../src/client/node.ts'
import type { NodeOptions } from '../src/client/node.ts'
import { keygen } from '../src/producer/keys.ts'
import { listFiles } from '../src/shared/format.ts'
import { HEAD1, HEAD2 } from './mock.ts'
import { build, chain, contents, freshDir, key, manifestFile, parse, publicKey, root, withServer } from './setup.ts'

const [old, signed] = [freshDir(), freshDir()]
await build(old, { key, to: HEAD1 })
await build(signed, { key })

const open = (directory: string, mirrors: string[] = [], options: Partial<NodeOptions> = {}) =>
  openIndex({ directory, mirrors, publicKey, maxAge: Infinity, ...options })
const copy = (from: string) => {
  const to = freshDir()
  fs.cpSync(from, to, { recursive: true })
  return to
}
const complete = (directory: string) => listFiles(parse(directory)).every((f) => fs.existsSync(path.join(directory, f.path)))
const spent = () => chain.values('withdrawal', 4, HEAD2).at(-1)!

test('node: works from a directory alone, and says what is missing', async () => {
  const directory = copy(signed)
  const index = open(directory, [], { call: chain.call })
  assert.equal(await index.sync(), chain.latest)
  assert.equal(await index.isSpent('eth-1', spent()), true)
  assert.equal((await index.events('eth-1')).deposits.length, 15)
  assert.equal((await index.relayers()).length > 0, true)
  const { path: file } = listFiles(parse(directory)).find((f) => f.dataset === 'details')!
  fs.writeFileSync(path.join(directory, file), 'damaged')
  await assert.rejects(open(directory).events('eth-1'), /missing or damaged/)
  await assert.rejects(open(freshDir()).status(), /nothing is stored/)
  await withServer(signed, async (url) => {
    await open(directory, [url]).events('eth-1') // repaired
    await open(directory).events('eth-1')
  })
})

test('node: an update is complete, deletes only old data files, and then works offline', async () => {
  const directory = copy(old)
  const own = ['mine.txt', 'pools/readme.gz', 'pools/deep/core-0-0123456789abcdef.gz']
  fs.mkdirSync(path.join(directory, 'pools/deep'))
  for (const name of own) fs.writeFileSync(path.join(directory, name), 'mine')
  const before = listFiles(parse(directory)).map((f) => f.path)
  await withServer(signed, async (url) => {
    assert.equal((await open(directory, [url]).status()).toBlock, HEAD2)
  })
  assert.ok(complete(directory))
  const now = new Set(listFiles(parse(directory)).map((f) => f.path))
  assert.ok(before.some((file) => !now.has(file)))
  for (const file of before) assert.ok(fs.existsSync(path.join(directory, file))) // until the next update
  for (const name of own) assert.equal(fs.readFileSync(path.join(directory, name), 'utf8'), 'mine')
  assert.equal(fs.readdirSync(directory, { recursive: true }).some((n) => String(n).endsWith('.tmp')), false)
  assert.equal((await open(directory).events('eth-1')).deposits.length, 15)
})

test('node: an update that fails leaves the old data in use', async () => {
  const directory = copy(old)
  const broken = copy(signed)
  fs.rmSync(path.join(broken, listFiles(parse(broken)).find((f) => f.dataset === 'details')!.path))
  await withServer(broken, async (url) => {
    const index = open(directory, [url], { call: chain.call })
    assert.equal((await index.status()).toBlock, HEAD1)
    assert.equal(await index.sync(), chain.latest)
    assert.equal(await index.isSpent('eth-1', spent()), true) // read from the RPC
  })
  assert.equal(parse(directory).toBlock, HEAD1)
  assert.ok(complete(directory))
  assert.equal((await open(directory).events('eth-1')).deposits.length, 7)
})

test('node: a directory that cannot be written is still used', { skip: process.platform === 'win32' || process.getuid!() === 0 }, async () => {
  const directory = copy(old)
  const saved = contents(directory)
  const folders = [directory, path.join(directory, 'pools')]
  for (const folder of folders) fs.chmodSync(folder, 0o555)
  try {
    for (const source of [old, signed]) {
      await withServer(source, async (url) => assert.equal((await open(directory, [url]).status()).toBlock, HEAD1))
    }
    assert.deepEqual(contents(directory), saved)
  } finally {
    for (const folder of folders) fs.chmodSync(folder, 0o755)
  }
})

test('node: downloads go through the global agent, and redirects are not followed', async () => {
  const usual = http.globalAgent
  let used = 0
  class Proxy extends http.Agent {
    override createConnection(...args: Parameters<http.Agent['createConnection']>) {
      used++
      return super.createConnection(...args)
    }
  }
  const seen: (string | undefined)[] = []
  const server = http.createServer((request, reply) => {
    seen.push(request.headers['user-agent'])
    reply.writeHead(302, { location: '/other' }).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  try {
    await withServer(signed, async (url) => {
      http.globalAgent = new Proxy()
      const directory = freshDir()
      await open(directory, [url]).status()
      assert.equal(used, 1 + listFiles(parse(directory)).length)
      await assert.rejects(open(freshDir(), ['http://127.0.0.1:1']).status(), /ECONNREFUSED/)
      const redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      await assert.rejects(agentFetch({ 'User-Agent': 'browser' })(redirect), /HTTP 302/)
      assert.deepEqual(seen, ['browser'])
    })
  } finally {
    http.globalAgent = usual
    server.close()
  }
})

test('node: files in the directory need no signature, downloads do, and cannot be older', async () => {
  const unsigned = freshDir()
  await build(unsigned)
  await withServer(old, async (url) => {
    for (const mirrors of [[], [url], ['http://127.0.0.1:1']]) assert.equal((await open(unsigned, mirrors).status()).toBlock, HEAD2)
  })
  const directory = copy(old)
  await withServer(unsigned, async (url) => {
    assert.equal((await open(directory, [url]).status()).toBlock, HEAD1)
    await assert.rejects(open(freshDir(), [url]).status(), /no valid signature/)
  })
})

test('node: several processes can use and update one directory', async () => {
  const directory = copy(old)
  await withServer(signed, async (url) => {
    const [reader, failing] = [open(directory), open(directory, [`${url}/missing`])]
    await reader.status()
    assert.equal((await open(directory, [url]).status()).toBlock, HEAD2)
    assert.equal((await failing.status()).toBlock, HEAD2)
    assert.ok(complete(directory))
    assert.equal((await reader.events('eth-1')).deposits.length, 7) // still from the old files
    const partial = (n: number) => path.join(directory, `pools/core-0-0123456789abcdef.gz.${n}.tmp`)
    for (const n of [1, 2]) fs.writeFileSync(partial(n), '')
    fs.utimesSync(partial(1), 1, 1)
    fs.copyFileSync(manifestFile(old, 'pools'), manifestFile(directory, 'pools'))
    await open(directory, [url]).status() // updates once more
    assert.deepEqual([fs.existsSync(partial(1)), fs.existsSync(partial(2))], [false, true])
  })
})

test('node: hostile replies end at once, and an unsupported proxy setting stops downloads', async () => {
  let closed = 0
  const server = http.createServer((_, reply) => {
    reply.writeHead(404)
    const timer = setInterval(() => reply.write('x'.repeat(1000)), 1)
    reply.on('close', () => (closed++, clearInterval(timer)))
  })
  const raw = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 x\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n')
  })
  const url = async (s: net.Server) => {
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
  }
  const mirrors = [await url(server), await url(raw)]
  try {
    await assert.rejects(open(freshDir(), mirrors).status(), /HTTP 404.*connection closed/)
    while (!closed) await new Promise((r) => setTimeout(r, 5))
    process.env.HTTPS_PROXY = 'http://proxy.test'
    await assert.rejects(open(freshDir(), mirrors).status(), /the proxy in HTTPS_PROXY is not supported/)
  } finally {
    delete process.env.HTTPS_PROXY
    server.close()
    raw.close()
  }
})

test('node: the bundle works with require()', async () => {
  const directory = freshDir()
  await bundle(directory)
  const { openIndex: opened } = createRequire(import.meta.url)(path.join(directory, 'node.js')) as { openIndex: typeof openIndex }
  const index = opened({ directory: signed, mirrors: [], publicKey, maxAge: Infinity, call: chain.call })
  const commitment = chain.values('deposit', 4, HEAD2)[3]!
  await index.sync()
  assert.equal((await index.merkleProof('eth-1', commitment)).root, chain.root(4, HEAD2))
  assert.ok(fs.existsSync(manifestFile(signed, 'pools')))
})

test('node: after a change of the publisher the old data is not used', async () => {
  const [ahead, behind, directory] = [freshDir(), freshDir(), freshDir()]
  const otherKey = path.join(root, 'publisher.pem')
  const other = keygen(otherKey)
  await build(ahead, { key })
  await build(behind, { key: otherKey, to: HEAD1 })
  await withServer(ahead, (a) =>
    withServer(behind, async (b) => {
      const block = async (mirrors: string[]) => (await openIndex({ directory, mirrors, publicKey, maxAge: Infinity }).status()).toBlock
      assert.equal(await block([a]), HEAD2)
      assert.equal(await block([]), HEAD2)
      await assert.rejects(block([`http://127.0.0.1:1#${other}`]), /no usable manifest/)
      assert.equal(await block([`${b}#${other}`]), HEAD1)
      assert.equal(await block([]), HEAD1)
      assert.equal(await block([a, `${b}#${other}`]), HEAD2)
    })
  )
})
