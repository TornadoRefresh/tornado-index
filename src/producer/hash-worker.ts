import { parentPort } from 'node:worker_threads'
import { blockNode } from '../shared/tree.ts'

parentPort!.on('message', (blocks: bigint[][]) => parentPort!.postMessage(blocks.map((b) => blockNode(b))))
