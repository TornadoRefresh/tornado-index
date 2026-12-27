import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { hex32 } from '../src/shared/bytes.ts'
import { MANIFEST, listFiles } from '../src/shared/format.ts'
import { POOLS } from '../src/shared/pools.ts'
import { merklePath } from '../src/shared/tree.ts'
import { keygen } from '../src/producer/keys.ts'
import { TornadoIndex } from '../src/client/index.ts'
import type { IndexOptions } from '../src/client/index.ts'
import { HEAD1, HEAD2, MockChain } from './mock.ts'
import { DEPOSIT, build, chain, check, dropLog, freshDir, isCall, key, parse, publicKey, root, withServer } from './setup.ts'

const signed = freshDir()
const open = (mirrors: string[], options: Partial<IndexOptions> = {}) => new TornadoIndex({ mirrors, publicKey, maxAge: Infinity, ...options })

test('client: every dataset, with newer events from the RPC, never naming a pool', async () => {
  await build(signed, { key })
  chain.deposit(4, HEAD2 + 50)
  chain.withdraw(4, HEAD2 + 60)
  chain.deposit(9, HEAD2 + 61)
  chain.note(HEAD2 + 62, 2, '77')
  chain.echo(HEAD2 + 62, '88')
  chain.relayer(HEAD2 + 63, 'relay.eth', '0x' + '44'.repeat(20))
  chain.vote(HEAD2 + 64, 2, true)
  const [newDeposit, newWithdrawal] = [chain.values('deposit', 4, 1e9).at(-1)!, chain.values('withdrawal', 4, 1e9).at(-1)!]
  await withServer(signed, async (url) => {
    const progress: unknown[][] = []
    const index = open([url], { minToBlock: HEAD2, onProgress: (...args) => progress.push(args) })
    const commitments = chain.values('deposit', 4, HEAD2)
    assert.deepEqual(await index.findDeposit('eth-1', commitments[3]!.toUpperCase().replace('0X', '0x')), {
      leafIndex: 3, time: chain.time(chain.logs.filter((l) => l.kind === 'deposit' && l.pool === 4)[3]!.block), depositsAfter: 11
    })
    assert.equal(await index.findDeposit('eth-10', commitments[3]!), null)
    assert.equal(await index.findDeposit('eth-1', newDeposit), null)
    assert.equal(await index.isSpent('eth-1', chain.values('withdrawal', 4, HEAD2)[0]!), true)
    assert.equal(await index.isSpent('eth-1', newWithdrawal), false)
    await assert.rejects(index.sync(), /option "call"/)
    await assert.rejects(index.findDeposit('eth-2', commitments[3]!), /unknown pool/)
    assert.deepEqual(progress.map((p) => p.slice(1)).sort(), [['core', 1, 1], ['nodes', 1, 1]])

    chain.requests = []
    const live = open([url], { call: chain.call })
    assert.equal(await live.sync(), chain.latest)
    const status = await live.status()
    assert.deepEqual([status.toBlock, status.block, status.stale], [HEAD2, chain.latest, false])
    assert.deepEqual(status.pools[4]!.latest[0], { leafIndex: 15, time: chain.time(HEAD2 + 50) })
    assert.equal(status.pools[4]!.latest.length, 10)
    assert.equal((await live.findDeposit('eth-1', newDeposit))!.leafIndex, 15)
    assert.equal(await live.isSpent('eth-1', newWithdrawal), true)
    const leaves = chain.values('deposit', 4, 1e9).map(BigInt)
    const expected = merklePath({ count: 16, leaf: (i) => leaves[i]!, nodes: [] }, 3)
    const proof = await live.merkleProof('eth-1', commitments[3]!)
    assert.deepEqual(proof, { leafIndex: 3, root: chain.root(4, 1e9), pathElements: expected.pathElements.map(String), pathIndices: expected.pathIndices })
    await assert.rejects(live.merkleProof('eth-1', hex32(5n)), /no such deposit/)

    const { deposits, withdrawals } = await live.events('eth-1')
    const [d, w] = ['deposit', 'withdrawal'].map((kind) => chain.logs.find((l) => l.kind === kind && l.pool === 4)!)
    assert.deepEqual(deposits[0], { leafIndex: 0, commitment: d!.value, time: chain.time(d!.block), blockNumber: d!.block, transactionHash: d!.tx, from: chain.txs.get(d!.tx)!.from })
    assert.deepEqual(withdrawals[0], {
      nullifierHash: w!.value, time: chain.time(w!.block), blockNumber: w!.block, transactionHash: w!.tx, to: '0x' + 'ab'.repeat(20), fee: '12345678901234567890'
    })
    assert.deepEqual([deposits.length, deposits[15]!.from, withdrawals.length], [16, null, 6])

    for (const pool of ['eth-1', 'dai-100']) {
      const all = await live.events(pool)
      for (const d of all.deposits) assert.deepEqual(await live.findEvent(pool, 'deposit', d.commitment), d)
      for (const w of all.withdrawals) assert.deepEqual(await live.findEvent(pool, 'withdrawal', w.nullifierHash), w)
      assert.equal(await live.findEvent(pool, 'withdrawal', all.deposits[0]!.commitment), null)
    }
    assert.equal(await index.findEvent('eth-1', 'deposit', newDeposit), null)
    assert.equal(await index.findEvent('eth-10', 'deposit', deposits[0]!.commitment), null)
    assert.equal(progress.filter((p) => p[1] === 'details').length, 0) // what is not found needs no details

    const parts = await live.noteParts()
    const notes = (await Promise.all(Array.from({ length: parts }, (_, i) => live.notes(i)))).flat()
    assert.deepEqual(notes.map((n) => n.encryptedNote.slice(0, 6)), ['0xaabb', '0x1111', '0xaabb', '0x1111', '0x77'])
    assert.deepEqual((await live.noteAccounts()).map((a) => a.encryptedAccount), ['0xdeadbeef', '0x', '0xdeadbeef', '0x', '0x88'])
    const relayers = await live.relayers()
    assert.deepEqual(relayers.map((r) => [r.ensName, r.relayerAddress.slice(0, 4)]), [['other.eth', '0x33'], ['relay.eth', '0x44']])
    const { proposals, votes, delegations } = await live.governance()
    assert.equal(proposals[1]!.description, '\ufeff{"title":"Vote € \\"x\\""}\n\u2028\u0001')
    assert.deepEqual(votes.map((v) => v.support), [true, false, true, false, true])
    assert.ok(votes.every((v) => v.input.startsWith('0xab') && v.votes === (10n ** 24n).toString()))
    assert.equal(votes[4]!.time, chain.time(HEAD2 + 64))
    const bare = (hex: string) => hex.slice(2)
    assert.equal((await live.findDeposit('eth-1', bare(newDeposit)))!.leafIndex, 15)
    assert.equal(await live.isSpent('eth-1', bare(newWithdrawal)), true)
    assert.deepEqual(delegations.map((x) => x.type), ['delegate', 'undelegate', 'delegate', 'undelegate'])
    for (const [method, params] of chain.requests) {
      if (method === 'eth_getLogs' && params[0].address.some((a: string) => POOLS.some((p) => p.address === a))) assert.equal(params[0].address.length, POOLS.length)
    }
    chain.tamper = dropLog((l) => l.topics[0] === DEPOSIT && Number(l.blockNumber) === HEAD2 + 50)
    chain.deposit(4, HEAD2 + 70)
    await assert.rejects(live.sync(), /left out a deposit/)
  })
})

test('client: check() finds false data without trusting the signature', async () => {
  await withServer(signed, async (url) => {
    assert.deepEqual((await open([url], { call: chain.call }).check(['eth-1']))[0], { id: 'eth-1', surplus: '0', complete: true })
    assert.equal((await open([url], { call: chain.call }).check()).length, POOLS.length)
    const bad: MockChain['tamper'][] = [
      (m, p, r) => (isCall(m, p, '0xba70f757') ? hex32(5n) : r),
      (m, p, r) => (isCall(m, p, '0x9fa12d0b') ? r.replace(/1$/, '0') : r),
      (m, _p, r) => (m === 'eth_getBalance' ? '0x1' : r)
    ]
    for (const [i, expected] of [/root/, /not spent/, /missing/].entries()) {
      chain.tamper = bad[i]!
      await assert.rejects(open([url], { call: chain.call }).check(['eth-1']), expected)
    }
  })
})

test('client: mirrors, age, rollback, signature', async () => {
  const old = freshDir()
  await build(old, { key, to: HEAD1 })
  const foreign = freshDir()
  const otherKey = path.join(root, 'other.pem')
  const otherPublicKey = keygen(otherKey)
  await build(foreign, { key: otherKey })
  await withServer(signed, (url) =>
    withServer(old, (oldUrl) =>
      withServer(foreign, async (foreignUrl) => {
        const dead = 'http://127.0.0.1:1'
        const now = Date.now
        try {
          Date.now = () => (chain.time(HEAD2) + 100) * 1000
          const get = async (mirrors: string[], options = {}) => {
            const { toBlock, stale } = await open(mirrors, { maxAge: 3600, ...options }).status()
            return [toBlock, stale]
          }
          assert.deepEqual(await get([dead, foreignUrl, oldUrl, url]), [HEAD2, false])
          assert.deepEqual(await get([url, oldUrl]), [HEAD2, false])
          assert.deepEqual(await get([oldUrl, dead]), [HEAD1, true])
          Date.now = () => (chain.time(HEAD2) - 2 * 86400) * 1000
          await assert.rejects(get([url]), /lies in the future/)
          Date.now = () => (chain.time(HEAD2) + 100) * 1000
          await assert.rejects(get([oldUrl], { minToBlock: HEAD2 }), /older than block/)
          await assert.rejects(get([foreignUrl]), /no valid signature/)
          assert.deepEqual(await get([foreignUrl], { publicKey: null }), [HEAD2, false])
          // A mirror can have its own key, which counts for no other mirror.
          assert.deepEqual(await get([`${foreignUrl}/#${otherPublicKey}`]), [HEAD2, false])
          assert.deepEqual(await get([dead, `${foreignUrl}#${otherPublicKey}`, oldUrl]), [HEAD2, false])
          await assert.rejects(get([`${url}#${otherPublicKey}`, foreignUrl]), /no valid signature.*no valid signature/)
          await assert.rejects(get([`${foreignUrl}#${publicKey}`], { publicKey: null }), /no valid signature/)
          for (const bad of ['', 'x', otherPublicKey.toUpperCase(), `${otherPublicKey}#`]) assert.throws(() => open([`${url}#${bad}`]), /64 lower-case hex/)
          // Files come from any mirror that has them.
          const manifestOnly: typeof fetch = (u, o) => (String(u).startsWith(url) && String(u).endsWith('.gz') ? Promise.resolve(new Response('<html>')) : fetch(u, o))
          assert.ok(await open([url, foreignUrl], { fetch: manifestOnly }).findDeposit('eth-1', chain.values('deposit', 4, HEAD2)[0]!))
        } finally {
          Date.now = now
        }
        for (const minToBlock of [null, NaN, '5', -1] as number[]) assert.throws(() => open([url], { minToBlock }), /minToBlock/)
        assert.throws(() => open([url], { maxAge: NaN }), /maxAge/)
        assert.throws(() => open([url], { publicKey: undefined as never }), /publicKey is required/)
        assert.throws(() => open([]), /no mirrors/)
      })
    )
  )
})

test('client: a failed load starts again from a new manifest', async () => {
  await withServer(signed, async (url) => {
    let broken = true
    const asked: string[] = []
    const flaky: typeof fetch = (u, o) => {
      asked.push(String(u))
      return broken && String(u).includes('/core-') ? Promise.resolve(new Response('', { status: 404 })) : fetch(u, o)
    }
    const index = open([url], { fetch: flaky })
    const commitment = chain.values('deposit', 4, HEAD2)[0]!
    await assert.rejects(index.findDeposit('eth-1', commitment), /core-0.*HTTP 404/)
    broken = false
    assert.ok(await index.findDeposit('eth-1', commitment))
    assert.equal(asked.filter((u) => u.endsWith(MANIFEST)).length, 2)
  })
})

test('gzip bombs are cut off by the client and by verify', async () => {
  const out = freshDir()
  await build(out)
  const file = path.join(out, listFiles(parse(out, 'governance'))[0]!.path)
  const original = fs.readFileSync(file)
  const relayers = (url: string, fetcher?: typeof fetch) => new TornadoIndex({ mirrors: [url], publicKey: null, maxAge: Infinity, ...(fetcher && { fetch: fetcher }) }).relayers()
  await withServer(out, async (url) => {
    const governance = () => new TornadoIndex({ mirrors: [url], publicKey: null, maxAge: Infinity }).governance()
    fs.writeFileSync(file, zlib.gzipSync(Buffer.alloc(50 << 20), { level: 9 }))
    await assert.rejects(governance(), /larger than declared/)
    await assert.rejects(check(out), /unreadable/)
    fs.writeFileSync(file, Buffer.from('1f8b010203', 'hex'))
    await assert.rejects(governance(), /rows-0.*cannot be loaded/)
    fs.writeFileSync(file, original)
    // A host that already unpacked the file (Content-Encoding: gzip) still works.
    const unpacked: typeof fetch = async (u, o) => {
      const body = Buffer.from(await (await fetch(u, o)).arrayBuffer())
      return new Response(body[0] === 0x1f ? zlib.gunzipSync(body) : body)
    }
    assert.equal((await relayers(url, unpacked)).length, 2)
  })
})

test('client: an RPC wrapper that swallows errors is refused, not asked for ever', async () => {
  await withServer(signed, async (url) => {
    for (const nothing of [undefined, null, '0x', {}]) {
      let asked = 0
      const index = open([url], { call: async () => (asked++, nothing) })
      await assert.rejects(index.sync(), /no block number/)
      await assert.rejects(index.relayers(), /no block number/)
      assert.equal(asked, 2)
    }
    let asked = 0
    const index = open([url], { call: async (m) => (asked++, m === 'eth_blockNumber' ? '0x' + (HEAD2 + 5000).toString(16) : undefined) })
    await assert.rejects(index.sync(), /not a list/)
    assert.ok(asked < 30)
  })
})

test('client: one instance never goes back, even without storage', async () => {
  const old = freshDir()
  await build(old, { key, to: HEAD1 })
  await withServer(signed, (url) =>
    withServer(old, async (oldUrl) => {
      let down = false
      const flaky: typeof fetch = (u, o) => {
        const fails = String(u).includes('/core-') || (down && String(u).startsWith(url))
        return fails ? Promise.resolve(new Response('', { status: 503 })) : fetch(u, o)
      }
      const index = open([url, oldUrl], { fetch: flaky })
      assert.equal((await index.status()).toBlock, HEAD2)
      await assert.rejects(index.isSpent('eth-1', hex32(1n)), /503/)
      down = true
      assert.equal((await index.status()).toBlock, HEAD2)
    })
  )
})

test('client: rows recover from files that are gone', async () => {
  await withServer(signed, async (url) => {
    let broken = true
    const asked: string[] = []
    const flaky: typeof fetch = (u, o) => {
      asked.push(String(u))
      return broken && String(u).endsWith('.gz') ? Promise.resolve(new Response('', { status: 404 })) : fetch(u, o)
    }
    const index = open([url], { fetch: flaky })
    const reads = [() => index.relayers(), () => index.governance(), () => index.noteAccounts(), () => index.notes(0)]
    for (const read of reads) await assert.rejects(read(), /HTTP 404/)
    broken = false
    for (const read of reads) await read()
    assert.equal(asked.filter((u) => u.endsWith(MANIFEST)).length, 7) // the last two share a pack
  })
})

test('client: sync() during check() does not disturb it', async () => {
  chain.reset()
  await withServer(signed, async (url) => {
    let index: TornadoIndex
    let done = false
    const call: typeof chain.call = async (method, params) => {
      const result = await chain.call(method, params)
      if (method === 'eth_call' && !done) {
        done = true
        chain.latest++
        chain.deposit(6, chain.latest)
        await index.sync()
      }
      return result
    }
    index = open([url], { call })
    assert.equal((await index.check(['eth-1', 'eth-10'])).length, 2)
    assert.equal((await index.status()).pools[6]!.deposits, 1)
  })
})

test('client: a mirror that sends very slowly is given up', async (t) => {
  await withServer(signed, async (url) => {
    let ticks = 0
    let aborted = false
    const slow: typeof fetch = async (u, o) => {
      if (!String(u).startsWith('http://slow')) return fetch(u, o)
      const body = new ReadableStream({
        start(controller) {
          const timer = setInterval(() => controller.enqueue(new Uint8Array([32])), 10_000)
          o!.signal!.addEventListener('abort', () => ((aborted = true), clearInterval(timer), controller.error(new Error('aborted'))))
        }
      })
      return new Response(body)
    }
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
    const status = open(['http://slow', url], { fetch: slow }).status()
    for (; !aborted && ticks < 100; ticks++) {
      await new Promise((r) => setImmediate(r))
      t.mock.timers.tick(5_000)
    }
    assert.equal((await status).toBlock, HEAD2)
    assert.ok(ticks < 10, `${ticks * 5} seconds`)
  })
})

test('client: an older sync() that ends last does not undo a newer one', async () => {
  await withServer(signed, async (url) => {
    let release = () => {}
    let held = false
    const index = open([url], {
      call: async (method, params) => {
        const result = await chain.call(method, params)
        if (method === 'eth_getLogs' && !held) {
          held = true
          await new Promise<void>((r) => (release = r))
        }
        return result
      }
    })
    const first = index.sync()
    while (!held) await new Promise((r) => setTimeout(r, 1))
    chain.latest += 10
    chain.withdraw(4, chain.latest)
    const spent = chain.values('withdrawal', 4, 1e9).at(-1)!
    assert.equal(await index.sync(), chain.latest)
    release()
    assert.equal(await first, chain.latest - 10)
    assert.equal(await index.isSpent('eth-1', spent), true)
    assert.equal((await index.status()).block, chain.latest)
  })
})

test('client: a late failure of an old download does not mix two manifests', async () => {
  const out = freshDir()
  await build(out, { key, to: HEAD1 })
  await withServer(out, async (url) => {
    let failLate = () => {}
    let round = 0
    const flaky: typeof fetch = (u, o) => {
      const name = String(u)
      if (round === 0 && name.includes('/core-')) return Promise.resolve(new Response('', { status: 503 }))
      if (round === 0 && name.includes('/nodes-')) return new Promise((r) => (failLate = () => r(new Response('', { status: 503 }))))
      return fetch(u, o)
    }
    const index = open([url], { fetch: flaky })
    await assert.rejects(index.events('eth-1'), /503/)
    round = 1
    const retry = index.events('eth-1')
    failLate()
    assert.equal((await retry).deposits.length, 7)
    await build(out, { key })
    for (let i = 0; i < 2; i++) assert.ok([7, 15].includes((await index.events('eth-1')).deposits.length))
  })
})

test('client: a long-lived instance notices that its data is old, and finds newer data', async (t) => {
  const out = freshDir()
  await build(out, { key, to: HEAD1 })
  await withServer(out, async (url) => {
    let now = (chain.time(HEAD1) + 100) * 1000
    t.mock.method(Date, 'now', () => now)
    const index = open([url], { maxAge: 86_400 })
    const get = async () => Object.values(await index.status()).slice(0, 3)
    assert.deepEqual(await get(), [HEAD1, chain.time(HEAD1), false])
    now = (chain.time(HEAD2) + 100) * 1000
    assert.deepEqual(await get(), [HEAD1, chain.time(HEAD1), true])
    fs.cpSync(signed, out, { recursive: true })
    now += 11 * 60_000
    assert.deepEqual(await get(), [HEAD2, chain.time(HEAD2), false])
  })
})

test('client: a mirror whose files stall is asked only once', async (t) => {
  await withServer(signed, async (url) => {
    let stalled = 0
    const slow: typeof fetch = (u, o) => {
      const name = String(u).replace('http://slow', url)
      if (name === String(u) || !name.endsWith('.gz')) return fetch(name, o)
      stalled++
      return new Promise((_, reject) => o!.signal!.addEventListener('abort', () => reject(new Error('aborted'))))
    }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const index = open(['http://slow', url], { fetch: slow })
    const first = index.relayers()
    while (!stalled) await new Promise((r) => setImmediate(r))
    t.mock.timers.tick(21_000)
    assert.ok((await first).length)
    await index.governance()
    await index.noteAccounts()
    assert.equal(stalled, 1)
  })
})

test('client: reads newer events from an RPC with address, range and rate limits', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await withServer(signed, async (url) => {
    for (const message of ['too many requests', 'try later']) {
      let calls = 0
      const asked = new Map<string, number>()
      const index = open([url], {
        call: async (method, params) => {
          if (method !== 'eth_getLogs') return chain.call(method, params)
          if (++calls % 4 === 0) throw new Error(message)
          const { fromBlock, toBlock, address } = params[0] as { fromBlock: string; toBlock: string; address: string[] }
          if (address.length > 10) throw new Error('A maximum of 10 addresses is allowed')
          if (Number(toBlock) - Number(fromBlock) >= 10) throw new Error('block range is too wide')
          for (const a of address) asked.set(a, (asked.get(a) ?? 0) + Number(toBlock) - Number(fromBlock) + 1)
          return chain.call(method, params)
        }
      })
      const synced = index.sync()
      let done = false
      synced.then(() => (done = true), () => (done = true))
      while (!done) {
        t.mock.timers.tick(100)
        await new Promise((r) => setImmediate(r))
      }
      assert.equal(await synced, chain.latest)
      const { block, pools } = await index.status()
      assert.equal(block, chain.latest)
      assert.equal(pools[4]!.deposits, chain.values('deposit', 4, 1e9).length)
      assert.equal(asked.size, POOLS.length)
      if (message === 'too many requests') assert.ok(calls < 250, `${calls} calls`)
    }
  })
})
