import { fromHex } from './bytes.ts'

// Just enough ABI decoding for the events and calls used here. `data` is lower-case hex with 0x.

/** The data cannot be decoded, or holds a number that JSON cannot carry exactly. */
export class AbiError extends Error {}

function slice(data: string, start: number, length: number): string {
  const part = data.slice(start, start + length)
  if (part.length !== length) throw new AbiError('ABI data too short')
  return part
}

/** The i-th 32-byte word, as hex with 0x. */
export const word = (data: string, i: number): string => '0x' + slice(data, 2 + i * 64, 64)

export function toInt(hex: string): number {
  const n = Number(BigInt(hex))
  if (!Number.isSafeInteger(n)) throw new AbiError('ABI integer too large')
  return n
}

export const toAddress = (w: string): string => '0x' + w.slice(-40)
export const uint = (n: number | bigint): string => n.toString(16).padStart(64, '0')

/** The `bytes` or `string` argument whose offset is in word i. */
export function dynamic(data: string, i: number): string {
  const start = 2 + toInt(word(data, i)) * 2
  const length = toInt('0x' + slice(data, start, 64)) * 2
  return '0x' + slice(data, start + 64, length)
}

const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
export const dynamicText = (data: string, i: number): string => decoder.decode(fromHex(dynamic(data, i)))
