import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { generateKeyPairSync, sign } from 'node:crypto'
import { dynamic, dynamicText, uint } from '../src/shared/abi.ts'
import { fromHex, hex32, toHex, utf8 } from '../src/shared/bytes.ts'
import { verifyEd25519, verifyEd25519Slow } from '../src/shared/ed25519.ts'
import { ECHO, GOVERNANCE, REGISTRY, ROUTERS } from '../src/shared/events.ts'
import type { Row } from '../src/shared/events.ts'
import { keccak256 } from '../src/shared/keccak.ts'
import { POOLS } from '../src/shared/pools.ts'
import { decodeRows, encodeRow } from '../src/shared/rows.ts'
import { checkField, checkPool, provesComplete } from '../src/shared/rules.ts'
import { decodeCore, decodeDetails, decodeNodes, encodeCore, encodeDetails, encodeNodes, toGroups } from '../src/shared/slices.ts'
import type { Group } from '../src/shared/slices.ts'
import { BLOCK, LEVELS, P, ZEROS, merklePath, mimc, treeRoot } from '../src/shared/tree.ts'
import { completeNodes } from '../src/producer/hasher.ts'

test('keccak256 known vectors, one and two blocks', () => {
  assert.equal(toHex(keccak256('')), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470')
  assert.equal(toHex(keccak256('Transfer(address,address,uint256)')), 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef')
  assert.equal(toHex(keccak256('a'.repeat(200))), '96ea54061def936c4be90b518992fdc6f12f535068a256229aca54267b4d084d')
})

test('zeros(i) of MerkleTreeWithHistory.sol', () => {
  const expected = [
    '2fe54c60d3acabf3343a35b6eba15db4821b340f76e741e2249685ed4899af6c',
    '256a6135777eee2fd26f54b8b7037a25439d5235caee224154186d2b8a52e31d',
    '1151949895e82ab19924de92c40a3d6f7bcb60d92b00504b8199613683f0c200',
    '20121ee811489ff8d61f09fb89e313f14959a0f28bb428a20dba6b0b068b3bdb',
    '0a89ca6ffa14cc462cfedb842c30ed221a50a3d6bf022a6a57dc82ab24c157c9',
    '24ca05c2b5cd42e890d6be94c68d0689f4f21c9cec9c0f13fe41d566dfb54959',
    '1ccb97c932565a92c60156bdba2d08f3bf1377464e025cee765679e604a7315c',
    '19156fbd7d1a8bf5cba8909367de1b624534ebab4f0f79e003bccdd1b182bdb4',
    '261af8c1f0912e465744641409f622d466c3920ac6e5ff37e36604cb11dfff80',
    '0058459724ff6ca5a1652fcbc3e82b93895cf08e975b19beab3f54c217d1c007',
    '1f04ef20dee48d39984d8eabe768a70eafa6310ad20849d4573c3c40c2ad1e30',
    '1bea3dec5dab51567ce7e200a30f7ba6d4276aeaa53e2686f962a46c66d511e5',
    '0ee0f941e2da4b9e31c3ca97a40d8fa9ce68d97c084177071b3cb46cd3372f0f',
    '1ca9503e8935884501bbaf20be14eb4c46b89772c97b96e3b2ebf3a36a948bbd',
    '133a80e30697cd55d8f7d4b0965b7be24057ba5dc3da898ee2187232446cb108',
    '13e6d8fc88839ed76e182c2a779af5b2c0da9dd18c90427a644f7e148a6253b6',
    '1eb16b057a477f4bc8f572ea6bee39561098f78f15bfb3699dcbb7bd8db61854',
    '0da2cb16a1ceaabf1c16b838f7a9e3f2a3a3088d9e0a6debaa748114620696ea',
    '24a3b3d822420b14b5d8cb6c28a574f01e98ea9e940551d2ebd75cee12649f9d',
    '198622acbd783d1b0d9064105b1fc8e4d8889de95c4c519b3f635809fe6afc05',
    '29d7ed391256ccc3ea596c86e933b89ff339d25ea8ddced975ae2fe30b5296d4'
  ]
  assert.deepEqual(ZEROS.map(hex32), expected.map((z) => '0x' + z))
})

test('SPEC.md lists the same pools and contracts as the code', () => {
  const spec = fs.readFileSync(new URL('../SPEC.md', import.meta.url), 'utf8')
  POOLS.forEach((p, i) => {
    const line = `| ${i} | ${p.id} | \`${p.address}\` | ${p.token ? `\`${p.token}\`` : 'ETH'} | ${p.denomination} |`
    assert.ok(spec.includes(line), line)
  })
  assert.equal(spec.match(/^\| \d+ \| /gm)!.length, POOLS.length)
  for (const address of [...ROUTERS, ECHO, REGISTRY, GOVERNANCE]) assert.ok(spec.includes(address), address)
})

const makeLeaves = (n: number) => Array.from({ length: n }, (_, i) => BigInt('0x' + toHex(keccak256(`leaf${i}`))) % P)
const all = makeLeaves(5 * BLOCK + 3)

/** All layers of the full tree, the plain way. */
function layers(leaves: bigint[]): bigint[][] {
  const out = [leaves]
  for (let i = 0; i < LEVELS; i++) {
    const level = out[i]!
    out.push(Array.from({ length: Math.ceil(level.length / 2) }, (_, k) => mimc(level[2 * k]!, level[2 * k + 1] ?? ZEROS[i]!)))
  }
  return out
}
const treeOf = (leaves: bigint[], nodes: bigint[] = []) => ({ count: leaves.length, leaf: (i: number) => leaves[i]!, nodes })

test('tree: roots and paths equal the full tree, with and without nodes', async () => {
  for (const n of [0, 1, 2, 3, BLOCK - 1, BLOCK, BLOCK + 1, all.length]) {
    const leaves = all.slice(0, n)
    const full = layers(leaves)
    const root = full[LEVELS]![0] ?? ZEROS[LEVELS]
    const [nodes] = await completeNodes([leaves], [[]])
    assert.equal(nodes!.length, Math.floor(n / BLOCK))
    assert.equal(treeRoot(treeOf(leaves)), root)
    assert.equal(treeRoot(treeOf(leaves, nodes)), root)
    for (const index of new Set([0, n >> 1, n - 1].filter((i) => i >= 0 && i < n))) {
      const path = merklePath(treeOf(leaves, nodes), index)
      assert.equal(path.root, root)
      assert.deepEqual(path.pathElements, Array.from({ length: LEVELS }, (_, l) => full[l]![(index >> l) ^ 1] ?? ZEROS[l]))
      assert.deepEqual(path.pathIndices, Array.from({ length: LEVELS }, (_, l) => (index >> l) & 1))
    }
  }
  assert.throws(() => merklePath(treeOf(all, [1n]), 5), /does not match its leaves/)
  assert.throws(() => merklePath(treeOf(all), all.length), /no leaf/)
  assert.throws(() => treeRoot(treeOf(all.slice(0, 3), [1n])), /more tree nodes/)
})

test('tree nodes: worker threads and any split give the same', async () => {
  const leaves = makeLeaves(20 * BLOCK + 9)
  const [expected] = [layers(leaves)[8]!.slice(0, 20)]
  assert.deepEqual(await completeNodes([leaves, leaves.slice(0, 5)], [[], []]), [expected, []])
  const [first] = await completeNodes([leaves.slice(0, 7 * BLOCK + 1)], [[]])
  assert.deepEqual(await completeNodes([leaves], [first!]), [expected])
})

const h20 = (n: number) => '0x' + n.toString(16).padStart(40, '0')
const deposit = (n: number, block: number) => ({ commitment: hex32(BigInt(n)), time: block + 5, block, tx: hex32(99n), from: h20(7) })
const withdrawal = (n: number, block: number) => ({ nullifierHash: hex32(BigInt(n)), time: block + 5, block, tx: hex32(98n), to: h20(8), fee: 2n ** 255n + 1n })
const groups: Group[] = [
  { pool: 0, firstDeposit: 5, firstWithdrawal: 1, deposits: [deposit(5, 1000), deposit(6, 1000), deposit(7, 2000)], withdrawals: [withdrawal(1, 1500)] },
  { pool: 2, firstDeposit: 0, firstWithdrawal: 9, deposits: [], withdrawals: [withdrawal(2, 1800), withdrawal(3, 1801)] }
]

test('slices: round trip and refusals', () => {
  const [core, details] = [encodeCore(3, groups), encodeDetails(3, groups)]
  assert.deepEqual(toGroups(decodeCore(core, 3), decodeDetails(details, 3)), groups)
  assert.deepEqual(toGroups(decodeCore(encodeCore(0, []), 0), decodeDetails(encodeDetails(0, []), 0)), [])
  assert.equal(decodeCore(core, 3)[1]!.nullifiers.indexOf(fromHex(hex32(3n))), 1)
  assert.equal(decodeCore(core, 3)[0]!.commitments.indexOf(fromHex(hex32(8n))), -1)

  const patched = (pos: number, value: number) => {
    const copy = core.slice()
    new DataView(copy.buffer).setUint32(pos, value)
    return copy
  }
  assert.throws(() => decodeCore(core, 4), /slice index/)
  assert.throws(() => decodeCore(details, 3), /not a TCCORE01/)
  assert.throws(() => decodeCore(core.slice(0, -1), 3), /too short/)
  assert.throws(() => decodeCore(new Uint8Array([...core, 0]), 3), /too long/)
  assert.throws(() => decodeCore(new Uint8Array(0), 3), /too short/)
  assert.throws(() => decodeCore(patched(12, 0xffffffff), 3), /out of order|too short/) // number of groups
  assert.throws(() => decodeCore(patched(24, 0xffffffff), 3), /too many events/)
  assert.throws(() => decodeCore(patched(36, 0), 3), /out of order/) // second pool number
  assert.throws(() => toGroups(decodeCore(core, 3), decodeDetails(encodeDetails(3, groups.slice(0, 1)), 3)), /do not match/)
  assert.throws(() => encodeDetails(0, [{ ...groups[0]!, deposits: [deposit(1, 1500), deposit(2, 1400)] }]), /u32/)
  assert.throws(() => encodeCore(0, [{ ...groups[0]!, deposits: [{ ...deposit(1, 1), commitment: '0x12' }] }]), /32 bytes/)
})

test('nodes: round trip and refusals', () => {
  const nodes = [[1n, P - 1n], [], [7n]]
  const counts = [2 * BLOCK + 1, 5, BLOCK]
  const bytes = encodeNodes(nodes)
  assert.deepEqual(decodeNodes(bytes, counts), nodes)
  assert.throws(() => decodeNodes(bytes, [BLOCK, 5, BLOCK]), /wrong count/)
  assert.throws(() => decodeNodes(bytes, [2 * BLOCK]), /number of pools/)
  assert.throws(() => decodeNodes(bytes.slice(0, -1), counts), /too short/)
})

test('rows: round trip and refusals', () => {
  const rows: Row[] = [
    ['note', 10, hex32(1n), '0xaa'],
    ['account', 12, 0, h20(1), '0x'],
    ['proposal', 12, hex32(1n), 1, h20(1), h20(2), 5, 6, '\ufeffa\nb\u2028"\ufffd'],
    ['vote', 13, hex32(2n), 99, 1, h20(1), true, '1000', null, null]
  ]
  assert.deepEqual([...decodeRows(new Uint8Array(rows.flatMap((r) => [...encodeRow(r)])))], rows)
  assert.deepEqual([...decodeRows(new Uint8Array())], [])
  const bad = (text: string) => assert.throws(() => [...decodeRows(utf8(text))], text)
  for (const text of ['["note",10,"0xaa"]\n', '["other",1]\n', '["toString",1]\n', 'null\n', '{}\n', '\n', JSON.stringify(rows[0])]) bad(text)
  bad(JSON.stringify(['note', 10, hex32(1n), '0xa']) + '\n')
  bad(JSON.stringify(['note', 10, hex32(1n), '0xAA']) + '\n')
  bad(JSON.stringify(['note', -1, hex32(1n), '0xaa']) + '\n')
  for (const pair of [[9, 3], [3, 3]]) bad(pair.map((i) => JSON.stringify(['account', 5, i, h20(1), '0x']) + '\n').join(''))
  bad([rows[1], rows[0]].map((r) => JSON.stringify(r) + '\n').join(''))
})

test('event strings: byte order mark kept, invalid bytes replaced', () => {
  const content = 'efbbbf61e282'
  const data = '0x' + '20'.padStart(64, '0') + '6'.padStart(64, '0') + content.padEnd(64, '0')
  assert.equal(dynamicText(data, 0), '\ufeffa\ufffd')
  assert.throws(() => dynamicText(data.slice(0, 134), 0), /too short/)
  for (const cut of ['', '00', '0'.repeat(63)]) assert.throws(() => dynamic('0x' + uint(32) + cut, 0), /too short/)
  assert.throws(() => dynamic('0x' + 'f'.repeat(128), 0), /too large/)
})

test('pool rules', () => {
  const pool = { ...POOLS[0]!, denomination: 100n }
  const claim = { deposits: 3, withdrawals: 2, root: 1n }
  const state = { deposits: 3, root: hex32(1n), balance: 100n }
  assert.equal(checkPool(pool, claim, state), 0n)
  assert.equal(checkPool(pool, claim, { ...state, balance: 350n }), 250n)
  assert.throws(() => checkPool(pool, claim, { ...state, balance: 99n }), /missing/)
  assert.equal(checkPool(pool, claim, { ...state, balance: 99n }, -1n), -1n)
  assert.throws(() => checkPool(pool, claim, { ...state, balance: 199n }, 100n), /missing/)
  assert.throws(() => checkPool(pool, claim, { ...state, root: hex32(2n) }), /root/)
  assert.throws(() => checkPool(pool, claim, { ...state, deposits: 4 }), /deposits/)
  assert.deepEqual([-1n, 0n, 99n, 100n].map((s) => provesComplete(pool, s)), [false, true, true, false])
  assert.throws(() => checkField(pool, P), /field/)
})

test('ed25519: fallback agrees with the platform', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = new Uint8Array(Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url'))
  const message = utf8('message')
  const signature = new Uint8Array(sign(null, message, privateKey))
  const little = (n: bigint) => fromHex(hex32(n)).reverse()
  const big = (b: Uint8Array) => BigInt('0x' + toHex(b.slice().reverse()))
  const join = (r: Uint8Array, s: Uint8Array) => new Uint8Array([...r, ...s])
  const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n
  const Q = 2n ** 255n - 19n
  const [r, s] = [signature.slice(0, 32), signature.slice(32)]
  const identity = little(1n)
  // RFC 8032, section 7.1, test 2
  const rfc = {
    key: fromHex('3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c'),
    signature: fromHex('92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00')
  }
  const messages = Array.from({ length: 12 }, (_, i) => utf8(`m${i}`))
  for (const verify of [verifyEd25519, verifyEd25519Slow]) {
    assert.equal(await verify(rfc.key, rfc.signature, fromHex('72')), true)
    assert.equal(await verify(key, signature, message), true)
    assert.equal(await verify(key, signature, utf8('other')), false)
    for (const at of [0, 40]) assert.equal(await verify(key, signature.map((b, i) => (i === at ? b ^ 1 : b)), message), false)
    assert.equal(await verify(key, join(r, little(big(s) + ORDER)), message), false)
    // Points of small order need no private key: 0 has order 4, 1 is the identity, also written as 1 + Q or with a sign bit.
    for (const weak of [little(0n), identity, little(1n + Q), little(1n + 2n ** 255n), little(Q - 1n)]) {
      for (const m of messages) assert.equal(await verify(weak, join(identity, little(0n)), m), false)
    }
  }
})
