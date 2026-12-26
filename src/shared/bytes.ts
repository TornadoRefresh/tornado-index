export type Bytes = Uint8Array<ArrayBuffer>

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

/** Lower-case hex without 0x. */
export function toHex(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let s = ''
  for (let i = start; i < end; i++) s += HEX[bytes[i]!]
  return s
}

/** Accepts hex with or without 0x. */
export function fromHex(hex: string, length?: number): Bytes {
  const s = hex.startsWith('0x') ? hex.slice(2) : hex
  if (s.length % 2 || /[^0-9a-fA-F]/.test(s) || (length !== undefined && s.length !== length * 2)) {
    throw new Error(`bad hex value (expected ${length ?? 'whole'} bytes)`)
  }
  const out = new Uint8Array(s.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}

export const hex32 = (n: bigint): string => '0x' + n.toString(16).padStart(64, '0')
export const quantity = (n: number): string => '0x' + n.toString(16)
export const utf8 = (text: string): Bytes => new TextEncoder().encode(text)

export function concat(parts: readonly Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

export const sha256 = async (bytes: Bytes): Promise<string> => toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))

/** Like Promise.all(items.map(fn)) with at most `limit` calls running; starts nothing new after a failure. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  let failed = false
  const run = async () => {
    while (next < items.length && !failed) {
      const i = next++
      try {
        out[i] = await fn(items[i]!, i)
      } catch (e) {
        failed = true
        throw e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return out
}

/** Yields fn(item) in order while up to `ahead` further calls already run. */
export async function* prefetch<T, R>(items: Iterable<T>, ahead: number, fn: (item: T) => Promise<R>): AsyncGenerator<R> {
  const running: Promise<R>[] = []
  const start = (item: T) => {
    const p = fn(item)
    p.catch(() => {}) // reported when its turn comes
    running.push(p)
  }
  for (const item of items) {
    start(item)
    if (running.length > ahead) yield await running.shift()!
  }
  while (running.length) yield await running.shift()!
}
