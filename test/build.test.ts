import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { hex32, sha256 } from '../src/shared/bytes.ts'
import { MANIFEST, PACK_NAMES, SLICE_BYTES, SLICE_EVENTS, describe, filePath, joinManifest, listFiles, manifestLine, parseManifest, splitManifest } from '../src/shared/format.ts'
import type { Dataset, Manifest } from '../src/shared/format.ts'
import { POOLS } from '../src/shared/pools.ts'
import { decodeCore, decodeDetails, encodeCore, toGroups } from '../src/shared/slices.ts'
import type { Group } from '../src/shared/slices.ts'
import { build as buildIndex } from '../src/producer/build.ts'
import { keygen } from '../src/producer/keys.ts'
import { verify } from '../src/producer/verify.ts'
import { TornadoIndex } from '../src/client/index.ts'
import { HEAD1, HEAD2, MockChain, fill } from './mock.ts'
import { DEPOSIT, WITHDRAWAL, all, build, chain, check, contents, dropLog, freshDir, isCall, key, manifestFile, parse, publicKey, root, text, withServer } from './setup.ts'
import type { Raw } from './setup.ts'

const CLI = fileURLToPath(new URL('../bin/tornado-index.ts', import.meta.url))
test('incremental build equals a build from scratch, and reads only new blocks', async () => {
  const [scratch, steps] = [freshDir(), freshDir()]
  const { toBlock, failed } = await build(scratch)
  assert.deepEqual([toBlock, failed], [HEAD2, {}])
  await build(steps, { to: HEAD1 })
  await check(steps)
  chain.requests = []
  await build(steps)
  assert.ok(chain.requests.filter((r) => r[0] === 'eth_getLogs').every((r) => Number(r[1][0].fromBlock) > HEAD1))
  assert.equal(all(steps), all(scratch))
  const [a, b] = [contents(scratch), contents(steps)]
  for (const name of Object.keys(a)) assert.equal(a[name], b[name], name)
  await check(steps)

  const pool = parse(steps).pools![4]!
  assert.deepEqual([pool.deposits, pool.withdrawals, pool.latest.length], [15, 5, 10])
  assert.equal(pool.latest.at(-1), chain.time(HEAD2 - 9))
  const before = contents(steps)
  await build(steps) // nothing new: same bytes
  assert.deepEqual(contents(steps), before)
})

test('times come from headers and events, whatever else the RPC sends', async () => {
  const [good, other, odd] = [freshDir(), freshDir(), freshDir()]
  await build(good)
  chain.hasHeaders = false
  await build(other)
  assert.equal(all(other), all(good))
  chain.tamper = (m, _p, r) => (m === 'eth_getLogs' ? r.map((l: any) => ({ ...l, blockTimestamp: '0x5' })) : r)
  await build(odd)
  assert.equal(all(odd), all(good))
  const withdrawal = chain.logs.find((l) => l.kind === 'withdrawal' && l.pool === 9)!
  chain.reset()
  chain.tamper = (m, p, r) => (m === 'eth_getHeaderByNumber' && Number(p[0]) === withdrawal.block ? { ...r, number: '0x1' } : r)
  await assert.rejects(build(freshDir()), /another block/)
})

test('unnamed files are kept for a week, foreign files for ever', async () => {
  const out = freshDir()
  await build(out, { to: HEAD1 })
  const old = listFiles(parse(out)).find((f) => f.dataset === 'core')!.path
  fs.writeFileSync(path.join(out, 'pools', 'mine.txt'), 'mine')
  fs.utimesSync(path.join(out, old), 1, 1) // written long ago, but named until now
  await build(out)
  assert.ok(fs.existsSync(path.join(out, old)))
  fs.utimesSync(path.join(out, old), 1, 1)
  await build(out)
  assert.ok(!fs.existsSync(path.join(out, old)))
  assert.ok(fs.existsSync(path.join(out, 'pools', 'mine.txt')))
  assert.match(fs.readFileSync(path.join(out, '_headers'), 'utf8'), /immutable/)
  await check(out)

  // Rebuilt in place: what the lost manifest named is kept too.
  for (const { path: name } of listFiles(parse(out))) fs.utimesSync(path.join(out, name), 1, 1)
  const names = listFiles(parse(out)).map((f) => f.path)
  fs.unlinkSync(manifestFile(out, 'pools'))
  await build(out, { to: HEAD2 + 7 })
  for (const name of names) assert.ok(fs.existsSync(path.join(out, name)), name)
})

const refusals: Record<string, [RegExp, MockChain['tamper']]> = {
  'tampered root': [/root mismatch/, (m, p, r) => (isCall(m, p, '0xba70f757') && p[0].to === POOLS[4]!.address ? hex32(5n) : r)],
  'missing withdrawal': [/withdrawals are missing/, dropLog((l) => l.topics[0] === WITHDRAWAL && Number(l.blockNumber) === HEAD2)],
  'duplicate nullifier': [
    /duplicate nullifier/,
    (m, _p, r) => {
      const last = m === 'eth_getLogs' && r.findLast((l: Raw) => l.topics[0] === WITHDRAWAL && Number(l.blockNumber) === HEAD2)
      return last ? [...r, { ...last, logIndex: '0xffff' }] : r
    }
  ],
  'gap in leafIndex': [/leaf 9 is missing/, dropLog((l) => l.topics[0] === DEPOSIT && l.address === POOLS[4]!.address && BigInt(l.data.slice(0, 66)) === 9n)],
  'missing last deposit': [/deposits, the chain has/, dropLog((l) => l.topics[0] === DEPOSIT && Number(l.blockNumber) === HEAD2 - 9)],
  'nullifier not spent': [/not spent/, (m, p, r) => (isCall(m, p, '0x9fa12d0b') ? r.replace(/1$/, '0') : r)],
  'wrong chain': [/chain id 1/, (m, _p, r) => (m === 'eth_chainId' ? '0x5' : r)],
  'null log result': [/eth_getLogs/, (m, _p, r) => (m === 'eth_getLogs' ? null : r)],
  'log outside the filter': [/outside the filter/, (m, _p, r) => (m === 'eth_getLogs' ? r.map((l: Raw) => ({ ...l, address: '0x' + '9'.repeat(40) })) : r)],
  'log outside the range': [/outside the range/, (m, _p, r) => (m === 'eth_getLogs' ? r.map((l: Raw) => ({ ...l, blockNumber: '0x1' })) : r)],
  'log marked removed': [/removed|outside the filter/, (m, _p, r) => (m === 'eth_getLogs' ? r.map((l: Raw) => ({ ...l, removed: true })) : r)],
  'log twice': [/out of order/, (m, _p, r) => (m === 'eth_getLogs' && r.length ? [r[0], ...r] : r)],
  'logs out of order': [/out of order/, (m, _p, r) => (m === 'eth_getLogs' ? r.toReversed() : r)],
  'unknown transaction': [/eth_getTransactionByHash/, (m, _p, r) => (m === 'eth_getTransactionByHash' ? null : r)],
  'log error': [
    /eth_getLogs: internal error/,
    (m, p, r) => {
      if (m === 'eth_getLogs' && Number(p[0].toBlock) >= HEAD2) throw new Error('internal error')
      return r
    }
  ],
  'H changes during the build': [
    /changed during the build/,
    (() => {
      let seen = 0
      return (m, p, r) => (m === 'eth_getBlockByNumber' && Number(p[0]) === HEAD2 && ++seen > 1 ? { ...r, hash: chain.blockHash(1) } : r)
    })()
  ]
}
for (const [name, [expected, tamper]] of Object.entries(refusals)) {
  test(`refused, old manifests kept: ${name}`, async () => {
    const out = freshDir()
    await build(out, { to: HEAD1 })
    const before = all(out)
    chain.tamper = tamper
    await assert.rejects(build(out), expected)
    assert.equal(all(out), before)
    assert.ok(!fs.existsSync(path.join(out, '.lock')))
    chain.reset()
    await check(out)
    await build(out) // files left by the failed build do no harm
    await check(out)
  })
}

test('a failure in another pack does not stop pools, and is repaired later', async () => {
  const [out, good] = [freshDir(), freshDir()]
  await build(good)
  await build(out, { to: HEAD1 })
  const before = text(out, 'governance')
  const second = chain.logs.findLast((l) => l.topics.length === 3 && l.address.startsWith('0x5efd') && l.data.length > 200)!
  chain.tamper = dropLog((l) => l.data === second.data && Number(l.blockNumber) === second.block)
  const { failed } = await build(out)
  assert.match(failed.governance!.message, /1 proposals, the chain has 2/)
  assert.equal(await spawnBuild(freshDir()).done, 2) // publish.sh relies on it
  assert.equal(text(out, 'governance'), before)
  assert.equal(text(out), text(good))
  chain.reset()
  await build(out)
  assert.equal(all(out), all(good))
})

test('surplus and deficit', async () => {
  const out = freshDir()
  const lines: string[] = []
  const donation = POOLS[4]!.denomination * 3n + 7n
  chain.extra.set(4, donation)
  await build(out, { log: (l) => lines.push(l) })
  assert.equal(parse(out).pools![4]!.surplus, donation.toString())
  assert.ok(lines.some((l) => l.startsWith('warning: eth-1 ')))
  await check(out)

  const short = freshDir()
  chain.extra.set(4, -5n)
  await assert.rejects(build(short, { minSurplus: { 'usdc-100': -5n } }), /surplus is -5/)
  await assert.rejects(build(short, { minSurplus: { 'eth-1': -4n } }), /surplus is -5/)
  await assert.rejects(build(short, { minSurplus: { 'eth-2': 0n } }), /unknown pool/)
  await build(short, { minSurplus: { 'eth-1': -5n }, to: HEAD1 })
  await build(short) // accepted once, it needs no option any more
  assert.equal(parse(short).pools![4]!.surplus, '-5')
  await assert.rejects(check(short), /surplus is -5/)
  await check(short, { minSurplus: { 'eth-1': -5n } })
})

test('a donation cannot hide a missing withdrawal from an incremental build', async () => {
  const out = freshDir()
  chain.extra.set(4, POOLS[4]!.denomination * 3n)
  await build(out, { to: HEAD1 })
  chain.tamper = dropLog((l) => l.topics[0] === WITHDRAWAL && Number(l.blockNumber) === HEAD2)
  await assert.rejects(build(out), /withdrawals are missing/)
})

test('a pack that catches up does not believe an RPC that leaves out logs', async () => {
  const [out, good] = [freshDir(), freshDir()]
  await build(good)
  await build(out, { to: HEAD1 })
  const before = text(out, 'notes')
  const isNote = (l: Raw) => l.address.startsWith('0x9b27')
  chain.tamper = (m, _p, r) => (m === 'eth_getLogs' ? r.map((l: Raw) => (isNote(l) ? { ...l, logIndex: '0x0' } : l)) : r)
  assert.deepEqual(Object.keys((await build(out)).failed), ['notes'])
  chain.tamper = (m, _p, r) => (m === 'eth_getLogs' ? [] : r)
  assert.match((await build(out)).failed.notes!.message, /left out logs/)
  assert.equal(text(out, 'notes'), before)
  chain.reset()
  await build(out)
  assert.equal(all(out), all(good))
})

test('a pack whose logs cannot be read is given up at once, and pools goes on', async () => {
  const [catchUp, scratch, good] = [freshDir(), freshDir(), freshDir()]
  await build(good)
  await build(catchUp, { to: HEAD1 })
  fs.rmSync(path.join(catchUp, 'notes'), { recursive: true })
  const cases: [string, MockChain['tamper']][] = [
    [catchUp, (_m, p, r) => {
      if (Number(p[0].fromBlock) <= HEAD1) throw Object.assign(new Error('pruned history unavailable'), { code: 4444 })
      return r
    }],
    [scratch, (_m, p, r) => {
      if (p[0].address.some((a: string) => a.startsWith('0x905b'))) throw new Error('internal error')
      return r
    }]
  ]
  for (const [out, tamper] of cases) {
    chain.requests = []
    chain.tamper = (m, p, r) => (m === 'eth_getLogs' ? tamper(m, p, r) : r)
    assert.deepEqual(Object.keys((await build(out)).failed), ['notes'])
    assert.equal(text(out), text(good))
    assert.equal(text(out, 'governance'), text(good, 'governance'))
    assert.ok(chain.requests.filter((r) => r[0] === 'eth_getLogs').length < 300)
  }
})

test('governance events that cannot be decoded give no row', async () => {
  const odd = await new MockChain().listen()
  try {
    fill(odd)
    const [good, out] = [freshDir(), freshDir()]
    const at = (dir: string) => buildIndex({ rpc: odd.url, out: dir, retryDelay: 1 })
    await at(good)
    const vote = odd.logs.find((l) => l.topics.length === 4)!
    const tx = odd.emit(HEAD1 + 40, vote.address, [vote.topics[0]!, hex32(2n ** 60n), ...vote.topics.slice(2)], '0'.repeat(64))
    odd.emit(HEAD1 + 40, vote.address, vote.topics.slice(0, 2), '0'.repeat(64), tx)
    odd.emit(HEAD1 + 40, vote.address, vote.topics, '', tx)
    assert.deepEqual((await at(out)).failed, {})
    assert.equal(all(out), all(good))
    const proposal = odd.logs.find((l) => l.topics.length === 3 && l.address === vote.address && l.data.length > 300)!
    const endless = proposal.data.slice(2, 130) + 'f'.repeat(64) + proposal.data.slice(194)
    odd.emit(HEAD1 + 41, vote.address, [proposal.topics[0]!, hex32(3n), proposal.topics[2]!], endless)
    odd.vote(HEAD1 + 40, 1, true, tx) // the first row of the transaction carries its input
    const later = freshDir()
    assert.deepEqual((await at(later)).failed, {})
    await verify({ rpc: odd.url, out: later, retryDelay: 1 })
    const governance = parse(later, 'governance')
    const rows = zlib.gunzipSync(fs.readFileSync(path.join(later, listFiles(governance)[0]!.path))).toString()
    assert.ok(rows.split('\n').some((r) => r.includes(tx) && r.includes('"0xab')))
    assert.ok(rows.includes(`,${Number.MAX_SAFE_INTEGER},`))
  } finally {
    odd.close()
  }
})

test('spam fills more slices and nothing else; steps equal one build; clients read it', async () => {
  const spam = await new MockChain().listen()
  try {
    fill(spam)
    spam.extra.set(9, POOLS[9]!.denomination * BigInt(3 * SLICE_EVENTS))
    for (let i = 0; i < 2 * SLICE_EVENTS + 50; i++) spam.withdraw(9, HEAD1 + 100 + i)
    for (let i = 0; i < 9; i++) spam.note(HEAD1 - 10, 2, '22'.repeat(100_000 + i))
    spam.note(HEAD1 - 9, 2, '33'.repeat(SLICE_BYTES)) // one row larger than a slice
    spam.echo(HEAD1 - 8, '44'.repeat(SLICE_BYTES))
    const tx = '0x' + 'ee'.repeat(32)
    spam.txs.set(tx, { hash: tx, blockNumber: '0x' + (HEAD1 - 20).toString(16), from: '0x' + 'ee'.repeat(20), input: '0x' + 'cd'.repeat(60_000) })
    for (let i = 0; i < 1400; i++) spam.vote(HEAD1 - 20, 1, true, tx)

    const [once, steps] = [freshDir(), freshDir()]
    const at = (out: string, to: number) => buildIndex({ rpc: spam.url, out, retryDelay: 1, to })
    await at(once, HEAD2)
    for (const to of [HEAD1 - 15, HEAD1, HEAD1 + 5000, HEAD1 + 5001, HEAD2]) await at(steps, to)
    assert.equal(all(steps), all(once))
    await verify({ rpc: spam.url, out: once, full: true, retryDelay: 1 })

    const pools = parse(once)
    assert.equal(pools.files.core!.length, 3)
    assert.ok(parse(once, 'governance').files.rows![0]!.bytes < 500_000) // the input is there once
    assert.ok(parse(once, 'notes').files.notes!.length >= 4)
    // Sealed slices of an earlier state are still in use.
    const early = freshDir()
    await at(early, HEAD1 + 9000)
    assert.deepEqual(parse(early).files.core!.slice(0, 1), pools.files.core!.slice(0, 1))

    await withServer(once, async (url) => {
      const index = new TornadoIndex({ mirrors: [url], publicKey: null, maxAge: Infinity })
      const last = spam.logs.findLast((l) => l.pool === 9 && l.kind === 'withdrawal')!
      assert.equal(await index.isSpent('dai-100', last.value), true)
      assert.equal((await index.events('dai-100')).withdrawals.length, 2 * SLICE_EVENTS + 52)
      let notes = 0
      for (let i = 0; i < (await index.noteParts()); i++) notes += (await index.notes(i)).length
      assert.equal(notes, 4 + 10)
      assert.equal((await index.governance()).votes.filter((v) => v.transactionHash === tx && v.input.length > 100_000).length, 1400)
    })
  } finally {
    spam.close()
  }
})

test('log ranges are split for any wording or a non-JSON reply; a dead server is given up soon', async () => {
  const good = freshDir()
  await build(good)
  for (const reply of ['Response is too big', 'nope', 413]) {
    const server = http.createServer(async (req, res) => {
      let body = ''
      for await (const c of req) body += c
      const [{ id, method, params }] = JSON.parse(body)
      if (method === 'eth_getLogs' && Number(params[0].toBlock) - Number(params[0].fromBlock) >= 30_000) {
        if (reply === 413) return void res.writeHead(413).end('<html>')
        return void res.end(JSON.stringify([{ id, error: { code: -32008, message: reply } }]))
      }
      res.end(await (await fetch(chain.url, { method: 'POST', body })).text())
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const out = freshDir()
    await buildIndex({ rpc: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, out, retryDelay: 1 })
    assert.equal(all(out), all(good))
    server.close()
    server.closeAllConnections()
  }
  chain.tamper = (m, _p, r) => {
    if (m === 'eth_getLogs') throw new Error('broken')
    return r
  }
  await assert.rejects(build(freshDir()), /eth_getLogs: broken/)
  assert.ok(chain.requests.filter((r) => r[0] === 'eth_getLogs').length < 300)
})

test('temporary errors are retried and oversized ranges are split', async () => {
  const [plain, noisy] = [freshDir(), freshDir()]
  await build(plain)
  let n = 0
  chain.tamper = (m, p, r) => {
    if (n++ % 5 === 0) throw new Error('rate limit exceeded')
    if (m === 'eth_getLogs' && Number(p[0].toBlock) - Number(p[0].fromBlock) >= 30_000) throw Object.assign(new Error('query exceeds max results 20000'), { code: -32602 })
    return r
  }
  await build(noisy)
  assert.equal(all(noisy), all(plain))
})

test('blocks that cannot be built', async () => {
  const out = freshDir()
  await build(out)
  await assert.rejects(build(out, { to: HEAD1 }), /refusing to go back/)
  await assert.rejects(build(freshDir(), { to: HEAD2 + 50 }), /not finalized/)
  await assert.rejects(build(freshDir(), { to: 5 }), /too old/)
  await build(out, { to: HEAD2 + 7 }) // any finalized block may be chosen
  await check(out)
})

/** Replaces the last slice of a dataset and names it in the manifest. */
async function forge(out: string, m: Manifest, dataset: Dataset, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  const copy = structuredClone(m)
  const files = copy.files[dataset]!
  files[files.length - 1] = await describe(bytes)
  fs.writeFileSync(path.join(out, filePath(m.pack, dataset, files.length - 1, files.at(-1)!)), zlib.gzipSync(bytes))
  fs.writeFileSync(manifestFile(out, m.pack), joinManifest({ line: manifestLine(copy), signatures: [] }))
}

test('verify refuses consistent but false files', async () => {
  const out = freshDir()
  await build(out)
  const m = parse(out)
  const read = (dataset: Dataset) => zlib.gunzipSync(fs.readFileSync(path.join(out, listFiles(m).find((f) => f.dataset === dataset)!.path)))
  const groups = toGroups(decodeCore(read('core'), 0), decodeDetails(read('details'), 0))
  const forgeCore = (change: (g: Group) => void) => {
    const copy = structuredClone(groups)
    change(copy.find((g) => g.pool === 4)!)
    return forge(out, m, 'core', encodeCore(0, copy))
  }
  const other = '0x' + '01'.repeat(32)
  await forgeCore((g) => (g.deposits[0]!.commitment = other))
  await assert.rejects(check(out), /root mismatch/)
  await forgeCore((g) => (g.withdrawals[0]!.nullifierHash = other))
  await assert.rejects(check(out), /not spent/)
  await forgeCore((g) => g.firstDeposit++)
  await assert.rejects(check(out), /do not match/)
  await forge(out, m, 'nodes', new Uint8Array(read('nodes')).map((b, i) => (i === 11 ? b + 1 : b)))
  await assert.rejects(check(out), /nodes/)
  const write = (change: Partial<Manifest>) => fs.writeFileSync(manifestFile(out, 'pools'), manifestLine({ ...m, ...change }) + '\n')
  write({ pools: m.pools!.map((p, i) => (i === 4 ? { ...p, surplus: '1' } : p)) })
  await assert.rejects(check(out), /does not match the files and the chain/)
  write({ toBlockTime: m.toBlockTime + 1 })
  await assert.rejects(check(out), /toBlock does not match/)
  write({})
  await check(out)

  const governance = parse(out, 'governance')
  const file = path.join(out, listFiles(governance)[0]!.path)
  const rows = zlib.gunzipSync(fs.readFileSync(file)).toString()
  await forge(out, governance, 'rows', new Uint8Array(Buffer.from(rows.replace('["proposal"', '[ "proposal"'))))
  await assert.rejects(check(out), /not in the prescribed form/)
  fs.writeFileSync(manifestFile(out, 'governance'), manifestLine(governance) + '\n')
  fs.appendFileSync(path.join(out, listFiles(m)[0]!.path), 'x')
  await assert.rejects(check(out), /unreadable|does not match the manifest/)
  await assert.rejects(build(out), /unreadable|does not match the manifest/)
})

test('manifest: only the canonical form is accepted', async () => {
  const out = freshDir()
  await build(out)
  const { line } = splitManifest(text(out))
  const m = parse(out)
  assert.throws(() => parseManifest(line.replace('{', '{ '), 'pools'), /canonical/)
  assert.throws(() => parseManifest(line.replace('"chainId":1', '"chainId":5'), 'pools'), /canonical/)
  assert.throws(() => parseManifest(line, 'notes'), /canonical/)
  assert.throws(() => parseManifest('{}', 'pools'), /canonical/)
  assert.throws(() => parseManifest('x', 'pools'), /cannot be read/)
  for (const change of [{ toBlock: 2 ** 40 }, { toBlock: 1 }, { toBlockTime: 0 }, { toBlockHash: '0x' }, { pools: m.pools!.slice(1) }]) {
    assert.throws(() => parseManifest(manifestLine({ ...m, ...change }), 'pools'), /bad pools manifest/)
  }
})

test('signatures: verified, needed for the next build, others kept', async () => {
  const out = freshDir()
  await build(out, { key, to: HEAD1 })
  await check(out, { publicKey })
  const otherKey = path.join(root, 'other.pem')
  const other = keygen(otherKey)
  await assert.rejects(check(out, { publicKey: other }), /no valid signature/)
  await assert.rejects(build(out), /pass --key/)
  await assert.rejects(build(out, { key: otherKey }), /has not signed/)
  // A second signer builds alone, and the signature lines are put together.
  const second = freshDir()
  await build(second, { key: otherKey, to: HEAD1 })
  for (const pack of PACK_NAMES) {
    assert.equal(splitManifest(text(second, pack)).line, splitManifest(text(out, pack)).line)
    fs.appendFileSync(manifestFile(out, pack), splitManifest(text(second, pack)).signatures[0] + '\n')
  }
  await check(out, { publicKey })
  await check(out, { publicKey: other })
  await build(out, { key, to: HEAD1 })
  assert.equal(splitManifest(text(out)).signatures.length, 2)
  await build(out, { key })
  assert.equal(splitManifest(text(out)).signatures.length, 1)
  fs.writeFileSync(manifestFile(out, 'pools'), text(out).replace('"toBlockTime":1', '"toBlockTime":2'))
  await assert.rejects(check(out, { publicKey }), /no valid signature/)
  assert.throws(() => keygen(key), /EEXIST/)
  assert.equal(fs.statSync(key).mode & 0o777, 0o600)
})

test('serve: headers, no traversal, no other files', async () => {
  const out = freshDir()
  await build(out)
  fs.writeFileSync(path.join(root, 'secret.txt'), 'secret')
  fs.writeFileSync(path.join(out, 'pools', 'secret.txt'), 'secret')
  await withServer(out, async (url) => {
    const manifest = await fetch(`${url}/pools/${MANIFEST}`)
    assert.equal(manifest.headers.get('cache-control'), 'no-cache')
    assert.equal(manifest.headers.get('access-control-allow-origin'), '*')
    const { path: name, file } = listFiles(parse(out))[0]!
    const core = await fetch(`${url}/${name}`)
    assert.match(core.headers.get('cache-control')!, /immutable/)
    assert.equal(await sha256(new Uint8Array(zlib.gunzipSync(Buffer.from(await core.arrayBuffer())))), file.sha256)
    assert.equal((await fetch(`${url}/${name}`, { method: 'HEAD' })).headers.get('content-length'), core.headers.get('content-length'))
    const raw = (p: string) =>
      new Promise((resolve, reject) => void http.get(url, { path: p }, (r) => (r.resume(), resolve(r.statusCode))).on('error', reject))
    for (const p of ['/../secret.txt', '/pools/../../secret.txt', '/%2e%2e/secret.txt', '/pools/secret.txt', '/.lock', '/', '/pools/']) assert.equal(await raw(p), 404, p)
    assert.equal((await fetch(`${url}/pools/${MANIFEST}`, { method: 'POST' })).status, 405)
  })
})

const spawnBuild = (out: string) => {
  const args = [CLI, 'build', '--out', out, '--key', key]
  const child = spawn(process.execPath, args, { env: { ...process.env, RPC_URL: chain.url }, stdio: 'ignore' })
  return { child, done: new Promise((resolve) => child.on('close', resolve)) }
}

test('interrupted builds leave each pack in a valid published state', async () => {
  const [template, final, out] = [freshDir(), freshDir(), freshDir()]
  await build(template, { key, to: HEAD1 })
  await build(final, { key })
  const outcomes = [0, 0]
  const attempt = async (arm: (child: ChildProcess) => void) => {
    fs.rmSync(out, { recursive: true, force: true })
    fs.cpSync(template, out, { recursive: true })
    const { child, done } = spawnBuild(out)
    arm(child)
    await done
    chain.onRequest = () => {}
    assert.ok(!fs.existsSync(path.join(out, '.lock')))
    for (const pack of PACK_NAMES) {
      const state = [text(template, pack), text(final, pack)].indexOf(text(out, pack))
      assert.ok(state >= 0)
      outcomes[state]!++
    }
    await check(out, { publicKey })
  }
  for (const method of ['eth_chainId', 'eth_getLogs', 'eth_getTransactionByHash', 'eth_getBalance']) {
    await attempt((child) => (chain.onRequest = (m) => m === method && child.kill('SIGINT')))
  }
  // After the last request only the manifests are written; stop at many moments of that phase.
  for (let delay = 0; outcomes[1]! < 8 && delay < 400; delay += 4) {
    await attempt((child) => {
      let seen = 0
      chain.onRequest = (m, p) => void (m === 'eth_getBlockByNumber' && Number(p[0]) === HEAD2 && ++seen === 2 && setTimeout(() => child.kill('SIGINT'), delay))
    })
  }
  assert.ok(outcomes[0]! > 0 && outcomes[1]! > 0, `both outcomes seen: ${outcomes}`)
  await build(out, { key })
  assert.equal(all(out), all(final))
})

test('one build per directory; the lock of a killed build is taken over', async () => {
  const out = freshDir()
  const results = await Promise.allSettled([build(out, { key, to: HEAD1 }), build(out, { key, to: HEAD1 })])
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected'])

  const reached = new Promise<void>((resolve) => (chain.onRequest = (m) => m === 'eth_getLogs' && resolve()))
  chain.tamper = (m, _p, r) => {
    if (m === 'eth_getLogs') throw new Error('not yet')
    return r
  }
  const { child, done } = spawnBuild(out)
  await reached
  await assert.rejects(build(out, { key }), /another build/)
  child.kill('SIGKILL')
  await done
  assert.ok(fs.existsSync(path.join(out, '.lock')))
  chain.reset()
  await build(out, { key })
  await check(out, { publicKey })
})
