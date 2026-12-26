import { toHex, utf8 } from './bytes.ts'
import type { Bytes } from './bytes.ts'

const MASK = (1n << 64n) - 1n
const rotl = (x: bigint, n: bigint) => ((x << n) | (x >> (64n - n))) & MASK

const ROT: bigint[] = Array(25).fill(0n)
const RC: bigint[] = []
{
  let [x, y] = [1, 0]
  for (let t = 0; t < 24; t++) {
    ROT[x + 5 * y] = BigInt((((t + 1) * (t + 2)) / 2) % 64)
    ;[x, y] = [y, (2 * x + 3 * y) % 5]
  }
  let r = 1
  for (let round = 0; round < 24; round++) {
    let c = 0n
    for (let j = 0; j < 7; j++) {
      if (r & 1) c |= 1n << BigInt((1 << j) - 1)
      r = r & 0x80 ? ((r << 1) ^ 0x171) & 0xff : r << 1
    }
    RC.push(c)
  }
}

function permute(a: bigint[]): void {
  const at = (i: number) => a[i]!
  for (const rc of RC) {
    const c = [0, 1, 2, 3, 4].map((x) => at(x) ^ at(x + 5) ^ at(x + 10) ^ at(x + 15) ^ at(x + 20))
    for (let i = 0; i < 25; i++) a[i] = at(i) ^ c[(i + 4) % 5]! ^ rotl(c[(i + 1) % 5]!, 1n)
    const b: bigint[] = Array(25).fill(0n)
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(at(x + 5 * y), ROT[x + 5 * y]!)
    }
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x++) a[y + x] = b[y + x]! ^ (~b[y + ((x + 1) % 5)]! & MASK & b[y + ((x + 2) % 5)]!)
    }
    a[0] = at(0) ^ rc
  }
}

export function keccak256(input: string | Uint8Array): Bytes {
  const bytes = typeof input === 'string' ? utf8(input) : input
  const rate = 136
  const padded = new Uint8Array((Math.floor(bytes.length / rate) + 1) * rate)
  padded.set(bytes)
  padded[bytes.length]! ^= 1
  padded[padded.length - 1]! ^= 0x80
  const view = new DataView(padded.buffer)
  const state: bigint[] = Array(25).fill(0n)
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) state[i] = state[i]! ^ view.getBigUint64(off + i * 8, true)
    permute(state)
  }
  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 4; i++) outView.setBigUint64(i * 8, state[i]!, true)
  return out
}

/** topic0 of an event, from its canonical signature. */
export const topic = (signature: string): string => '0x' + toHex(keccak256(signature))
/** 4-byte function selector. */
export const selector = (signature: string): string => '0x' + toHex(keccak256(signature), 0, 4)
