import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Worker as Thread } from 'node:worker_threads'
import { bundle } from '../scripts/bundle.ts'
import type { WebIndex, openIndex as open } from '../src/client/web.ts'
import { HEAD2 } from './mock.ts'
import { build, chain, freshDir, key, publicKey, withServer } from './setup.ts'

/** A Web Worker made from a worker thread: enough for what the bundle uses. */
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: { message: string }) => void) | null = null
  readonly #thread: Promise<Thread>
  constructor(url: string) {
    this.#thread = fetch(url).then(async (r) => {
      const prelude = `const { parentPort } = require('node:worker_threads')
        globalThis.postMessage = (m) => parentPort.postMessage(m)
        globalThis.addEventListener = (type, fn) => parentPort.on(type, (data) => fn({ data }));`
      const thread = new Thread(prelude + (await r.text()), { eval: true })
      thread.on('message', (data) => this.onmessage?.({ data }))
      thread.on('error', (e) => this.onerror?.({ message: (e as Error).message }))
      return thread
    })
  }
  postMessage(message: unknown): void {
    const copy = structuredClone(message) // throws at once, as in a browser
    void this.#thread.then((t) => t.postMessage(copy))
  }
  terminate(): void {
    void this.#thread.then((t) => t.terminate())
  }
}

test('the browser bundle works through its worker', async () => {
  const { openIndex } = createRequire(import.meta.url)(await bundle(freshDir())) as { openIndex: typeof open }
  Object.assign(globalThis, { Worker: FakeWorker, location: { href: 'http://localhost/' } })
  const out = freshDir()
  await build(out, { key })
  await withServer(out, async (url) => {
    const opened: WebIndex[] = []
    const start = (options: object = {}) => {
      const index = openIndex({ mirrors: [url], publicKey, maxAge: Infinity, ...options })
      opened.push(index)
      return index
    }
    try {
      let progress = 0
      const index = start({ call: chain.call, onProgress: () => progress++ })
      const commitment = chain.values('deposit', 4, HEAD2)[3]!
      assert.equal(await index.sync(), chain.latest)
      assert.equal((await index.findDeposit('eth-1', commitment))!.leafIndex, 3)
      assert.equal((await index.merkleProof('eth-1', commitment)).root, chain.root(4, HEAD2))
      assert.equal((await index.governance()).proposals.length, 2)
      assert.equal((await index.check(['eth-1'], { 'eth-1': 0n }))[0]!.complete, true)
      assert.ok(progress >= 3)
      await assert.rejects(index.findDeposit('eth-2', commitment), /unknown pool/)
      await assert.rejects(start().sync(), /option "call"/)
      await assert.rejects(start({ call: async () => () => {} }).sync(), /could not be cloned/)
      await assert.rejects(start({ call: () => { throw new Error('no RPC') } }).sync(), /no RPC/)
      await assert.rejects(start({ publicKey: undefined }).status(), /publicKey is required/)
      await assert.rejects(start({ maxAge: 0 }).status(), /maxAge/)
      const closing = index.status()
      index.close()
      await assert.rejects(closing, /was closed/)
      await assert.rejects(index.status(), /was closed/)
    } finally {
      for (const index of opened) index.close()
    }
  })
})
