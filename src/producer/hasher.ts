import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { BLOCK, blockNode } from '../shared/tree.ts'

const BLOCKS_PER_TASK = 8

/** Extends `known` (nodes per pool) by the nodes of all further complete blocks, using worker threads if there are many. */
export async function completeNodes(commitments: readonly (readonly bigint[])[], known: readonly (readonly bigint[])[]): Promise<bigint[][]> {
  const nodes = known.map((list) => [...list])
  const missing: { pool: number; leaves: bigint[] }[] = []
  commitments.forEach((list, pool) => {
    for (let at = nodes[pool]!.length * BLOCK; at + BLOCK <= list.length; at += BLOCK) missing.push({ pool, leaves: list.slice(at, at + BLOCK) })
  })
  const blocks = missing.map((m) => m.leaves)
  const found = blocks.length <= BLOCKS_PER_TASK ? blocks.map((b) => blockNode(b)) : await inWorkers(blocks)
  missing.forEach(({ pool }, i) => nodes[pool]!.push(found[i]!))
  return nodes
}

async function inWorkers(blocks: bigint[][]): Promise<bigint[]> {
  const out = new Array<bigint>(blocks.length)
  const count = Math.min(availableParallelism(), Math.ceil(blocks.length / BLOCKS_PER_TASK))
  const workers = Array.from({ length: count }, () => new Worker(new URL('./hash-worker.ts', import.meta.url)))
  let next = 0
  const run = (worker: Worker) =>
    new Promise<void>((resolve, reject) => {
      let start = 0
      const feed = () => {
        if (next >= blocks.length) return resolve()
        start = next
        next += BLOCKS_PER_TASK
        worker.postMessage(blocks.slice(start, next))
      }
      worker.on('error', reject)
      worker.on('exit', () => reject(new Error('a hash worker stopped')))
      worker.on('message', (nodes: bigint[]) => {
        nodes.forEach((n, i) => (out[start + i] = n))
        feed()
      })
      feed()
    })
  try {
    await Promise.all(workers.map(run))
  } finally {
    await Promise.all(workers.map((w) => w.terminate()))
  }
  return out
}
