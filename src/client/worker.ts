import { TornadoIndex } from './index.ts'
import type { Call } from './index.ts'
import type { FromWorker, ToWorker } from './web.ts'

// Runs a TornadoIndex inside a Web Worker. Only the bundle uses this file.

const send = (message: FromWorker) => postMessage(message)
const calls = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
let nextCall = 0
let index: TornadoIndex
let failure: Error | undefined

const call: Call = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextCall++
    calls.set(id, { resolve, reject })
    send({ type: 'call', id, method, params })
  })

addEventListener('message', async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'open') {
    const onProgress = (...args: unknown[]) => send({ type: 'progress', args })
    try {
      index = new TornadoIndex({ ...data.options, onProgress, ...(data.hasCall && { call }) })
    } catch (e) {
      failure = e as Error
    }
  } else if (data.type === 'reply') {
    const waiting = calls.get(data.id)
    calls.delete(data.id)
    if (data.error === undefined) waiting?.resolve(data.value)
    else waiting?.reject(new Error(data.error))
  } else {
    try {
      if (failure) throw failure
      const method = index[data.method] as (...args: unknown[]) => Promise<unknown>
      send({ type: 'result', id: data.id, value: await method.apply(index, data.args) })
    } catch (e) {
      send({ type: 'result', id: data.id, error: (e as Error).message })
    }
  }
})
