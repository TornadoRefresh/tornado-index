import { toHex } from './bytes.ts'
import { keccak256 } from './keccak.ts'

/** The BN254 scalar field. */
export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n
export const LEVELS = 20
/** The index publishes the tree nodes of this level, one per BLOCK leaves. */
export const NODE_LEVEL = 8
export const BLOCK = 2 ** NODE_LEVEL

const ROUNDS = 220
const C: bigint[] = [0n]
{
  let h = keccak256('mimcsponge')
  for (let i = 1; i < ROUNDS - 1; i++) {
    h = keccak256(h)
    C.push(BigInt('0x' + toHex(h)) % P)
  }
  C.push(0n)
}

export type Hash = (left: bigint, right: bigint) => bigint

function permute(l: bigint, r: bigint): [bigint, bigint] {
  for (let i = 0; i < ROUNDS; i++) {
    const t = l + C[i]!
    const t2 = (t * t) % P
    const next = (r + ((t2 * t2) % P) * t) % P
    r = l
    l = next
  }
  return [r, l] // the last round does not swap
}

/** hashLeftRight of MerkleTreeWithHistory.sol: MiMCSponge with key 0. */
export const mimc: Hash = (left, right) => {
  const [l, r] = permute(left, 0n)
  return permute((l + right) % P, r)[0]
}

/** ZEROS[i] is the root of an empty subtree of height i. */
export const ZEROS: bigint[] = [BigInt('0x' + toHex(keccak256('tornado'))) % P]
for (let i = 0; i < LEVELS; i++) ZEROS.push(mimc(ZEROS[i]!, ZEROS[i]!))

/** Hashes the nodes of level `from` up to one node of level `to`. Collects the siblings of node `index`, if given. */
function climb(layer: readonly bigint[], from: number, to: number, hash: Hash, index = -1, siblings: bigint[] = []): bigint {
  for (let level = from; level < to; level++) {
    const zero = ZEROS[level]!
    if (index >= 0) {
      siblings.push(layer[index ^ 1] ?? zero)
      index >>= 1
    }
    const next: bigint[] = []
    for (let i = 0; i < layer.length; i += 2) next.push(hash(layer[i]!, layer[i + 1] ?? zero))
    layer = next
  }
  return layer[0] ?? ZEROS[to]!
}

/** The node above one block of at most BLOCK leaves. */
export const blockNode = (leaves: readonly bigint[], hash: Hash = mimc): bigint => climb(leaves, 0, NODE_LEVEL, hash)

/** A pool's tree: all leaves, and the known nodes above its first complete blocks. */
export interface Tree {
  count: number
  leaf(index: number): bigint
  nodes: readonly bigint[]
}

const blockLeaves = (tree: Tree, block: number) => {
  const start = block * BLOCK
  return Array.from({ length: Math.min(BLOCK, tree.count - start) }, (_, i) => tree.leaf(start + i))
}

/** The nodes of level NODE_LEVEL, with those that tree.nodes lacks computed from the leaves. */
function nodeLayer(tree: Tree, hash: Hash): bigint[] {
  if (tree.nodes.length > Math.floor(tree.count / BLOCK)) throw new Error('more tree nodes than complete blocks')
  const layer = [...tree.nodes]
  while (layer.length * BLOCK < tree.count) layer.push(blockNode(blockLeaves(tree, layer.length), hash))
  return layer
}

export const treeRoot = (tree: Tree, hash: Hash = mimc): bigint => climb(nodeLayer(tree, hash), NODE_LEVEL, LEVELS, hash)

export interface MerklePath {
  root: bigint
  pathElements: bigint[]
  pathIndices: number[]
}

/**
 * The path of one leaf. The leaf's own block is hashed from its leaves and must give the published node, so a wrong node
 * is either found here or leads to a root the pool contract does not know.
 */
export function merklePath(tree: Tree, index: number, hash: Hash = mimc): MerklePath {
  if (!Number.isInteger(index) || index < 0 || index >= tree.count) throw new Error(`no leaf ${index}`)
  const pathElements: bigint[] = []
  const layer = nodeLayer(tree, hash)
  const block = index >> NODE_LEVEL
  const node = climb(blockLeaves(tree, block), 0, NODE_LEVEL, hash, index % BLOCK, pathElements)
  if (node !== layer[block]) throw new Error(`tree node ${block} does not match its leaves`)
  const root = climb(layer, NODE_LEVEL, LEVELS, hash, block, pathElements)
  return { root, pathElements, pathIndices: pathElements.map((_, level) => (index >> level) & 1) }
}
