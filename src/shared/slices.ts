import { concat, fromHex, hex32, toHex, utf8 } from './bytes.ts'
import type { Bytes } from './bytes.ts'
import { SLICE_EVENTS } from './format.ts'
import { BLOCK } from './tree.ts'

export interface Deposit {
  commitment: string
  time: number
  block: number
  tx: string
  from: string
}
export interface Withdrawal {
  nullifierHash: string
  time: number
  block: number
  tx: string
  to: string
  fee: bigint
}
/** The events of one pool in one slice. */
export interface Group {
  pool: number
  firstDeposit: number
  firstWithdrawal: number
  deposits: Deposit[]
  withdrawals: Withdrawal[]
}

/** 32-byte or 20-byte values side by side, turned into hex only when asked for. */
export class Column {
  readonly bytes: Uint8Array
  readonly width: number
  readonly length: number
  constructor(bytes: Uint8Array, width: number) {
    this.bytes = bytes
    this.width = width
    this.length = bytes.length / width
  }
  hex(i: number): string {
    if (!(i >= 0 && i < this.length)) throw new Error(`no row ${i}`)
    return '0x' + toHex(this.bytes, i * this.width, (i + 1) * this.width)
  }
  /** Position of a value, or -1. */
  indexOf(value: Uint8Array): number {
    const { bytes, width } = this
    next: for (let at = 0; at < bytes.length; at += width) {
      for (let j = 0; j < width; j++) if (bytes[at + j] !== value[j]) continue next
      return at / width
    }
    return -1
  }
}

interface Header {
  pool: number
  firstDeposit: number
  deposits: number
  firstWithdrawal: number
  withdrawals: number
}
export interface CoreGroup extends Header {
  commitments: Column
  nullifiers: Column
  depositTimes: number[]
}
export interface DetailsGroup extends Header {
  depositBlocks: number[]
  withdrawalBlocks: number[]
  withdrawalTimes: number[]
  depositTxs: Column
  withdrawalTxs: Column
  froms: Column
  tos: Column
  fees: Column
}

const CORE = { magic: 'TCCORE01', deposit: 32 + 4, withdrawal: 32 }
const DETAILS = { magic: 'TCDETL01', deposit: 4 + 32 + 20, withdrawal: 4 + 4 + 32 + 20 + 32 }
const NODES = 'TCNODE01'

function u32s(values: readonly number[]): Bytes {
  const out = new Uint8Array(values.length * 4)
  const view = new DataView(out.buffer)
  values.forEach((n, i) => {
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error(`not a u32: ${n}`)
    view.setUint32(i * 4, n)
  })
  return out
}
const deltas = (values: readonly number[]) => u32s(values.map((v, i) => (i ? v - values[i - 1]! : v)))

function encodeHeader(magic: string, index: number, groups: readonly Group[]): Bytes[] {
  return [
    utf8(magic),
    u32s([index, groups.length]),
    u32s(groups.flatMap((g) => [g.pool, g.firstDeposit, g.deposits.length, g.firstWithdrawal, g.withdrawals.length]))
  ]
}

/** `groups`: the pools with events in this slice, by ascending pool number. */
export function encodeCore(index: number, groups: readonly Group[]): Bytes {
  return concat([
    ...encodeHeader(CORE.magic, index, groups),
    ...groups.flatMap((g) => g.deposits.map((d) => fromHex(d.commitment, 32))),
    ...groups.flatMap((g) => g.withdrawals.map((w) => fromHex(w.nullifierHash, 32))),
    ...groups.map((g) => deltas(g.deposits.map((d) => d.time)))
  ])
}

export function encodeDetails(index: number, groups: readonly Group[]): Bytes {
  return concat([
    ...encodeHeader(DETAILS.magic, index, groups),
    ...groups.map((g) => deltas(g.deposits.map((d) => d.block))),
    ...groups.map((g) => deltas(g.withdrawals.map((w) => w.block))),
    ...groups.map((g) => deltas(g.withdrawals.map((w) => w.time))),
    ...groups.flatMap((g) => g.deposits.map((d) => fromHex(d.tx, 32))),
    ...groups.flatMap((g) => g.withdrawals.map((w) => fromHex(w.tx, 32))),
    ...groups.flatMap((g) => g.deposits.map((d) => fromHex(d.from, 20))),
    ...groups.flatMap((g) => g.withdrawals.map((w) => fromHex(w.to, 20))),
    ...groups.flatMap((g) => g.withdrawals.map((w) => fromHex(hex32(w.fee), 32)))
  ])
}

class Reader {
  readonly #bytes: Uint8Array
  readonly #view: DataView
  #at = 0
  constructor(bytes: Uint8Array, magic: string) {
    this.#bytes = bytes
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (new TextDecoder().decode(this.take(magic.length)) !== magic) throw new Error(`not a ${magic} file`)
  }
  take(length: number): Uint8Array {
    if (this.#at + length > this.#bytes.length) throw new Error('file too short')
    this.#at += length
    return this.#bytes.subarray(this.#at - length, this.#at)
  }
  u32(): number {
    this.take(4)
    return this.#view.getUint32(this.#at - 4)
  }
  deltas(n: number): number[] {
    let v = 0
    return Array.from({ length: n }, () => (v += this.u32()))
  }
  column(n: number, width: number): Column {
    return new Column(this.take(n * width), width)
  }
  end(): void {
    if (this.#at !== this.#bytes.length) throw new Error('file too long')
  }
}

function decodeHeader(r: Reader, index: number): Header[] {
  if (r.u32() !== index) throw new Error('wrong slice index')
  const n = r.u32()
  const headers: Header[] = []
  let events = 0
  for (let i = 0; i < n; i++) {
    const h = { pool: r.u32(), firstDeposit: r.u32(), deposits: r.u32(), firstWithdrawal: r.u32(), withdrawals: r.u32() }
    if (i > 0 && h.pool <= headers[i - 1]!.pool) throw new Error('pools out of order')
    if (h.deposits + h.withdrawals === 0) throw new Error('empty group')
    events += h.deposits + h.withdrawals
    headers.push(h)
  }
  if (events > SLICE_EVENTS) throw new Error('too many events in a slice')
  return headers
}

export function decodeCore(bytes: Uint8Array, index: number): CoreGroup[] {
  const r = new Reader(bytes, CORE.magic)
  const headers = decodeHeader(r, index)
  const commitments = headers.map((h) => r.column(h.deposits, 32))
  const nullifiers = headers.map((h) => r.column(h.withdrawals, 32))
  const times = headers.map((h) => r.deltas(h.deposits))
  r.end()
  return headers.map((h, i) => ({ ...h, commitments: commitments[i]!, nullifiers: nullifiers[i]!, depositTimes: times[i]! }))
}

export function decodeDetails(bytes: Uint8Array, index: number): DetailsGroup[] {
  const r = new Reader(bytes, DETAILS.magic)
  const headers = decodeHeader(r, index)
  const each = <T>(fn: (h: Header) => T) => headers.map(fn)
  const depositBlocks = each((h) => r.deltas(h.deposits))
  const withdrawalBlocks = each((h) => r.deltas(h.withdrawals))
  const withdrawalTimes = each((h) => r.deltas(h.withdrawals))
  const depositTxs = each((h) => r.column(h.deposits, 32))
  const withdrawalTxs = each((h) => r.column(h.withdrawals, 32))
  const froms = each((h) => r.column(h.deposits, 20))
  const tos = each((h) => r.column(h.withdrawals, 20))
  const fees = each((h) => r.column(h.withdrawals, 32))
  r.end()
  return headers.map((h, i) => ({
    ...h,
    depositBlocks: depositBlocks[i]!,
    withdrawalBlocks: withdrawalBlocks[i]!,
    withdrawalTimes: withdrawalTimes[i]!,
    depositTxs: depositTxs[i]!,
    withdrawalTxs: withdrawalTxs[i]!,
    froms: froms[i]!,
    tos: tos[i]!,
    fees: fees[i]!
  }))
}

/** Joins the two files of a slice into plain rows. */
export function toGroups(core: readonly CoreGroup[], details: readonly DetailsGroup[]): Group[] {
  const key = ({ pool, firstDeposit, deposits, firstWithdrawal, withdrawals }: Header) =>
    [pool, firstDeposit, deposits, firstWithdrawal, withdrawals].join()
  if (core.map(key).join(';') !== details.map(key).join(';')) throw new Error('core and details do not match')
  return core.map((c, i) => {
    const d = details[i]!
    return {
      pool: c.pool,
      firstDeposit: c.firstDeposit,
      firstWithdrawal: c.firstWithdrawal,
      deposits: c.depositTimes.map((time, j) => ({
        commitment: c.commitments.hex(j), time, block: d.depositBlocks[j]!, tx: d.depositTxs.hex(j), from: d.froms.hex(j)
      })),
      withdrawals: d.withdrawalTimes.map((time, j) => ({
        nullifierHash: c.nullifiers.hex(j), time, block: d.withdrawalBlocks[j]!, tx: d.withdrawalTxs.hex(j), to: d.tos.hex(j), fee: BigInt(d.fees.hex(j))
      }))
    }
  })
}

/** nodes[pool]: the tree nodes above the pool's complete blocks. */
export const encodeNodes = (nodes: readonly (readonly bigint[])[]): Bytes =>
  concat([utf8(NODES), u32s([nodes.length, ...nodes.map((n) => n.length)]), ...nodes.flatMap((list) => list.map((n) => fromHex(hex32(n), 32)))])

export function decodeNodes(bytes: Uint8Array, deposits: readonly number[]): bigint[][] {
  const r = new Reader(bytes, NODES)
  if (r.u32() !== deposits.length) throw new Error('nodes: wrong number of pools')
  const counts = deposits.map(() => r.u32())
  if (counts.some((n, i) => n !== Math.floor(deposits[i]! / BLOCK))) throw new Error('nodes: wrong count')
  const nodes = counts.map((n) => {
    const column = r.column(n, 32)
    return Array.from({ length: n }, (_, i) => BigInt(column.hex(i)))
  })
  r.end()
  return nodes
}
