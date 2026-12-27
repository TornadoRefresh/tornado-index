import { mapLimit, quantity } from '../shared/bytes.ts'
import { RATE_LIMITED } from '../shared/rules.ts'

const CONCURRENCY = 8
const BATCH = 200
const ATTEMPTS = 7
const SPLIT_AFTER = 3
const TIMEOUT = 120_000
/** Replies are held in memory, so a larger one is refused and asked for in parts. One block's logs stay far below it. */
const MAX_REPLY = 64 * 2 ** 20
const TOO_MUCH = /too many|too large|too big|exceed|limit|range|more than|response size|timed? ?out/i

export type Request = [method: string, params: unknown[]]
export interface LogFilter {
  address: readonly string[]
  topics: readonly [readonly string[]]
}

interface Reply {
  id?: number
  result?: unknown
  error?: { code?: number; message?: string }
}

export class RpcError extends Error {
  readonly code: number | undefined
  constructor(message: string, code?: number) {
    super(message)
    this.code = code
  }
  /** The server will not answer this request, however often it is asked. */
  get isRefused(): boolean {
    return [-32601, -32602, 3].includes(this.code ?? 0) || /revert|unsupported method|method.*(not|unsupported)/i.test(this.message)
  }
}

/** The server cannot answer for this many blocks, but may for fewer. */
export class RangeTooWide extends RpcError {}

const isRateLimit = (e: Error) => RATE_LIMITED.test(e.message)
const isTooMuch = (e: Error) => TOO_MUCH.test(e.message) && !isRateLimit(e)

async function readText(response: Response): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > MAX_REPLY) throw new RpcError('response size over the limit')
    text += decoder.decode(chunk, { stream: true })
  }
  return text + decoder.decode()
}

/** Batched JSON-RPC over HTTP. A returned value always comes from an explicit "result"; everything else ends in an error. */
export class Rpc {
  readonly #url: string
  readonly #retryDelay: number
  readonly #waiting: (() => void)[] = []
  #active = 0

  constructor(url: string, retryDelay = 250) {
    // The message must not contain the URL, which may hold an API key.
    const parsed = URL.canParse(url) ? new URL(url) : null
    if (!parsed || !/^https?:$/.test(parsed.protocol)) throw new Error('the URL of the node must start with http:// or https://')
    if (parsed.username || parsed.password) throw new Error('the URL of the node must not contain a user name or password')
    this.#url = url
    this.#retryDelay = retryDelay
  }

  async call(method: string, params: unknown[]): Promise<unknown> {
    return (await this.#send([[method, params]], false))[0]
  }

  async batch(requests: readonly Request[]): Promise<unknown[]> {
    const parts: Request[][] = []
    for (let i = 0; i < requests.length; i += BATCH) parts.push(requests.slice(i, i + BATCH))
    return (await mapLimit(parts, CONCURRENCY, (part) => this.#part(part))).flat()
  }

  async #part(requests: Request[]): Promise<unknown[]> {
    try {
      return await this.#send(requests, requests.length > 1)
    } catch (e) {
      if (requests.length === 1 || !isTooMuch(e as Error)) throw e
      const middle = requests.length >> 1
      return [...(await this.#part(requests.slice(0, middle))), ...(await this.#part(requests.slice(middle)))]
    }
  }

  /** All logs of the range. Throws RangeTooWide if it is worth asking again for parts of it. */
  async logs(filter: LogFilter, from: number, to: number): Promise<unknown[]> {
    const params = [{ ...filter, fromBlock: quantity(from), toBlock: quantity(to) }]
    try {
      const [logs] = await this.#send([['eth_getLogs', params]], from < to)
      if (!Array.isArray(logs)) throw new RpcError('eth_getLogs: the result is not a list')
      return logs
    } catch (error) {
      // Servers word "the reply is too big" in many ways, so any failure but a clear refusal may mean that.
      const e = error as RpcError
      if (from === to || isRateLimit(e) || (e.isRefused && !isTooMuch(e))) throw e
      throw new RangeTooWide(e.message, e.code)
    }
  }

  async #send(requests: readonly Request[], splittable: boolean): Promise<unknown[]> {
    const out = new Array<unknown>(requests.length)
    let pending = requests.map((_, i) => i)
    for (let attempt = 1; ; attempt++) {
      let error: RpcError | undefined
      try {
        const replies = new Map((await this.#post(pending.map((i) => requests[i]!))).map((r) => [r?.id, r]))
        const failed = pending.filter((request, id) => {
          const reply = replies.get(id)
          if (reply && !reply.error && reply.result !== undefined && reply.result !== null) {
            out[request] = reply.result
            return false
          }
          const e = new RpcError(reply?.error?.message ?? 'missing result', reply?.error?.code)
          if (!error || e.isRefused) error = e
          return true
        })
        if (!failed.length) return out
        pending = failed
      } catch (e) {
        error = e as RpcError
      }
      const e = error!
      const split = splittable && (isTooMuch(e) || (requests.length === 1 && attempt >= SPLIT_AFTER && !isRateLimit(e)))
      if (split || e.isRefused || attempt === ATTEMPTS) throw new RpcError(`${requests[pending[0]!]![0]}: ${e.message}`, e.code)
      await new Promise((resolve) => setTimeout(resolve, Math.min(this.#retryDelay * 2 ** attempt, 10_000)))
    }
  }

  async #post(requests: Request[]): Promise<Reply[]> {
    if (this.#active >= CONCURRENCY) await new Promise<void>((resolve) => this.#waiting.push(resolve))
    else this.#active++
    try {
      const response = await fetch(this.#url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(requests.map(([method, params], id) => ({ jsonrpc: '2.0', id, method, params }))),
        signal: AbortSignal.timeout(TIMEOUT)
      })
      const text = await readText(response)
      let body: unknown
      try {
        body = JSON.parse(text)
      } catch {
        throw new RpcError(`HTTP ${response.status}, not JSON`)
      }
      if (!Array.isArray(body)) throw new RpcError((body as Reply)?.error?.message ?? `HTTP ${response.status}, bad batch reply`, (body as Reply)?.error?.code)
      return body
    } catch (e) {
      if (e instanceof RpcError) throw e
      // The URL may hold an API key, so only the kind of error is reported.
      const { name, cause } = e as Error & { cause?: { code?: string } }
      throw new RpcError(name === 'TimeoutError' ? 'request timed out' : `request failed (${cause?.code ?? name})`)
    } finally {
      const next = this.#waiting.shift()
      if (next) next()
      else this.#active--
    }
  }
}
