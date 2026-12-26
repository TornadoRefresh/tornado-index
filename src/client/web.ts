import type { IndexOptions, TornadoIndex } from './index.ts'

// The entry point of the browser bundle: the same interface as TornadoIndex, with all work done in a Web Worker.

/** Set by scripts/bundle.ts. */
declare const WORKER_SOURCE: string

type Method = Exclude<keyof TornadoIndex, symbol>
type Options = Omit<IndexOptions, 'fetch' | 'store' | 'call' | 'onProgress'>

export type ToWorker =
  | { type: 'open'; options: Options; hasCall: boolean }
  | { type: 'run'; id: number; method: Method; args: unknown[] }
  | { type: 'reply'; id: number; value?: unknown; error?: string }
export type FromWorker =
  | { type: 'result'; id: number; value?: unknown; error?: string }
  | { type: 'call'; id: number; method: string; params: unknown[] }
  | { type: 'progress'; args: unknown[] }

export type WebIndex = { [M in Method]: TornadoIndex[M] } & { close(): void }

const METHODS: Record<Method, true> = {
  status: true,
  sync: true,
  findDeposit: true,
  isSpent: true,
  merkleProof: true,
  findEvent: true,
  events: true,
  noteParts: true,
  notes: true,
  noteAccounts: true,
  relayers: true,
  governance: true,
  check: true
}

/** Needs `worker-src blob:` in the page's Content-Security-Policy, if it has one. */
export function openIndex({ call, onProgress, mirrors, publicKey, maxAge, minToBlock, persist }: Omit<IndexOptions, 'fetch' | 'store'>): WebIndex {
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }))
  const worker = new Worker(url)
  const send = (message: ToWorker) => worker.postMessage(message)
  const waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  let next = 0
  let dead: Error | undefined

  const stop = (reason: string) => {
    if (dead) return
    dead = new Error(reason)
    worker.terminate()
    URL.revokeObjectURL(url)
    for (const { reject } of waiting.values()) reject(dead)
    waiting.clear()
  }
  worker.onerror = (e) => stop(`the index worker failed: ${e.message || 'it could not start'}`)
  worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
    if (data.type === 'progress') {
      onProgress?.(...(data.args as Parameters<NonNullable<typeof onProgress>>))
    } else if (data.type === 'call') {
      const { id, method, params } = data
      new Promise((resolve) => resolve(call!(method, params)))
        .then((value) => send({ type: 'reply', id, value })) // throws if the value cannot be copied
        .catch((e) => send({ type: 'reply', id, error: String((e as Error)?.message ?? e) }))
    } else {
      const promise = waiting.get(data.id)
      waiting.delete(data.id)
      if (data.error === undefined) promise?.resolve(data.value)
      else promise?.reject(new Error(data.error))
    }
  }

  // Undefined options are left out, so that the defaults apply. Mirrors may be relative to the page, which a worker cannot resolve.
  const options: Options = { mirrors: mirrors.map((m) => new URL(m, location.href).href), publicKey }
  if (maxAge !== undefined) options.maxAge = maxAge
  if (minToBlock !== undefined) options.minToBlock = minToBlock
  if (persist !== undefined) options.persist = persist
  send({ type: 'open', options, hasCall: call !== undefined })

  const run = (method: Method) => (...args: unknown[]) =>
    new Promise((resolve, reject) => {
      if (dead) return reject(dead)
      const id = next++
      waiting.set(id, { resolve, reject })
      send({ type: 'run', id, method, args })
    })
  const methods = Object.fromEntries((Object.keys(METHODS) as Method[]).map((m) => [m, run(m)]))
  return { ...methods, close: () => stop('the index was closed') } as WebIndex
}
