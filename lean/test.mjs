// node test.mjs <manifest directory> <facts.json>: tamper with real data and look at the verdict.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [dir, factsPath] = process.argv.slice(2)
const exe = fileURLToPath(new URL('.lake/build/bin/tornado-check', import.meta.url))
const core = JSON.parse(readFileSync(join(dir, 'manifest.json'))).datasets.core
const POOL = 4 // eth-1
const file = core[20].path
const original = readFileSync(join(dir, file))
const poolCount = original.readUInt32BE(20)
const count = (j, k) => original.readUInt32BE(24 + 12 * j + 4 * k)
let commitments = 24 + 12 * poolCount
for (let j = 0; j < POOL; j++) commitments += 32 * count(j, 1)
let nullifiers = 24 + 12 * poolCount
for (let j = 0; j < poolCount; j++) nullifiers += 32 * count(j, 1)
for (let j = 0; j < POOL; j++) nullifiers += 32 * count(j, 2)
if (count(POOL, 1) < 2 || count(POOL, 2) < 2) throw new Error('segment too small for the test')

const edit = (f) => (b) => {
  f(b)
  return b
}
const swap = (at) =>
  edit((b) => {
    const first = Buffer.from(b.subarray(at, at + 32))
    b.copy(b, at, at + 32, at + 64)
    first.copy(b, at + 32)
  })
// Changes the pool's count (k: 1 deposits, 2 withdrawals), then joins the bytes before `end` and from `start`.
const resize = (k, delta, end, start) => (b) => {
  b.writeUInt32BE(count(POOL, k) + delta, 24 + 12 * POOL + 4 * k)
  return Buffer.concat([b.subarray(0, end), b.subarray(start)])
}
const cases = [
  ['untouched', (b) => b, 'ACCEPTED'],
  ['commitment: last byte flipped', edit((b) => (b[commitments + 31] ^= 1)), 'root differs'],
  ['commitment: larger than the field', edit((b) => (b[commitments] = 0xff)), 'not a field element'],
  ['commitments: neighbours swapped', swap(commitments), 'root differs'],
  ['commitment dropped', resize(1, -1, commitments, commitments + 32), 'not contiguous'],
  ['nullifier dropped', resize(2, -1, nullifiers, nullifiers + 32), 'withdrawals are missing'],
  ['nullifier overwritten by its neighbour', edit((b) => b.copy(b, nullifiers, nullifiers + 32, nullifiers + 64)), 'duplicate nullifier'],
  ['nullifier listed twice', resize(2, 1, nullifiers + 32, nullifiers), 'duplicate nullifier'],
  ['magic byte flipped', edit((b) => (b[0] ^= 1)), 'malformed'],
  ['one byte appended', (b) => Buffer.concat([b, Buffer.alloc(1)]), 'malformed'],
  ['last byte cut off', (b) => b.subarray(0, -1), 'malformed'],
  ['fromBlock changed', edit((b) => b.writeUInt32BE(b.readUInt32BE(12) + 1, 12)), 'do not cover'],
  // Accepted by design: the order of nullifiers is not checked, and a wrong value is for isSpent to catch.
  ['nullifiers: neighbours swapped', swap(nullifiers), 'ACCEPTED'],
  ['nullifier: last byte flipped (isSpent must catch it)', edit((b) => (b[nullifiers + 31] ^= 1)), 'ACCEPTED'],
]

const work = mkdtempSync(join(tmpdir(), 'tornado-check-'))
let failed = 0
try {
  cpSync(join(dir, 'core'), join(work, 'core'), { recursive: true })
  cpSync(join(dir, 'manifest.json'), join(work, 'manifest.json'))
  for (const [name, change, want] of cases) {
    writeFileSync(join(work, file), change(Buffer.from(original)))
    const r = spawnSync(exe, [work, factsPath], { encoding: 'utf8' })
    const line = (r.stdout + r.stderr).split('\n').find((l) => /ACCEPTED|REJECTED/.test(l)) ?? r.stderr
    const ok = line.includes(want) && r.status === (want === 'ACCEPTED' ? 0 : 1)
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${line}`)
  }
} finally {
  rmSync(work, { recursive: true })
}
process.exit(failed ? 1 : 0)
