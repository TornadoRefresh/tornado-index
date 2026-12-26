// node facts.mjs --rpc <url> <manifest directory> <facts.json>
// Reads nextIndex, getLastRoot, balance and denomination of every pool at the manifest's block.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const i = args.indexOf('--rpc')
const rpc = i < 0 ? process.env.RPC_URL : args.splice(i, 2)[1]
const [dir, out] = args
if (!rpc || !dir || !out) {
  console.error('usage: node facts.mjs --rpc <url> <manifest directory> <facts.json>')
  process.exit(2)
}

const pools = JSON.parse(readFileSync(new URL('../src/pools.json', import.meta.url)))
const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json')))
const tag = '0x' + manifest.toBlock.toString(16)
if (manifest.pools.length !== pools.length || manifest.pools.some((p, j) => p.id !== pools[j].id || p.address !== pools[j].address))
  throw new Error('manifest pools differ from src/pools.json')

const call = (to, data) => ({ method: 'eth_call', params: [{ to, data }, tag] })
const block = { method: 'eth_getBlockByNumber', params: [tag, false] }
const requests = [{ method: 'eth_chainId', params: [] }, block]
for (const p of pools) {
  requests.push(
    call(p.address, '0xfc7e9c6f'), // nextIndex()
    call(p.address, '0xba70f757'), // getLastRoot()
    call(p.address, '0x8bca6d16'), // denomination()
    p.token
      ? call(p.token, '0x70a08231' + p.address.slice(2).padStart(64, '0')) // balanceOf(pool)
      : { method: 'eth_getBalance', params: [p.address, tag] },
  )
}
requests.push(block)

const res = await fetch(rpc, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(requests.map((r, id) => ({ jsonrpc: '2.0', id, ...r }))),
})
if (!res.ok) throw new Error(`HTTP ${res.status}`)
const answers = await res.json()
if (!Array.isArray(answers)) throw new Error('batch refused: ' + JSON.stringify(answers))
const result = requests.map((r, id) => {
  const a = answers.find((x) => x.id === id)
  if (!a || a.error || a.result == null || a.result === '0x') throw new Error(`${r.method} failed: ${JSON.stringify(a?.error ?? a)}`)
  return a.result
})
if (BigInt(result[0]) !== 1n) throw new Error('not mainnet')
for (const b of [result[1], result.at(-1)])
  if (b.hash !== manifest.toBlockHash) throw new Error('block hash differs from the manifest')

const dec = (x) => BigInt(x).toString()
const facts = {
  toBlock: manifest.toBlock,
  pools: pools.map((p, j) => {
    const [nextIndex, lastRoot, denomination, balance] = result.slice(2 + 4 * j, 6 + 4 * j).map(dec)
    if (denomination !== p.denomination) throw new Error(`${p.id}: denomination differs from src/pools.json`)
    return { id: p.id, nextIndex, lastRoot, balance, denomination }
  }),
}
writeFileSync(out, JSON.stringify(facts) + '\n')
console.log(`facts for ${pools.length} pools at block ${manifest.toBlock} -> ${out}`)
