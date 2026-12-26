import { utf8 } from './bytes.ts'
import type { Bytes } from './bytes.ts'
import type { Row } from './events.ts'

type Check = (v: unknown) => boolean
const count: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0
const text: Check = (v) => typeof v === 'string'
const bool: Check = (v) => typeof v === 'boolean'
const decimal: Check = (v) => typeof v === 'string' && /^\d+$/.test(v)
const hex = (bytes?: number): Check => (v) =>
  typeof v === 'string' && /^0x[0-9a-f]*$/.test(v) && (bytes === undefined ? v.length % 2 === 0 : v.length === 2 + bytes * 2)
const [address, hash, data] = [hex(20), hex(32), hex()]
const orNull = (check: Check): Check => (v) => v === null || check(v)

/** The columns after the type; the first is always the block. */
const COLUMNS: Record<Row[0], Check[]> = {
  note: [count, hash, data],
  account: [count, count, address, data],
  relayer: [count, count, text, hash, address],
  proposal: [count, hash, count, address, address, count, count, text],
  vote: [count, hash, count, count, address, bool, decimal, orNull(address), orNull(data)],
  delegate: [count, count, address, address],
  undelegate: [count, count, address, address]
}

export const encodeRow = (row: Row): Bytes => utf8(JSON.stringify(row) + '\n')

/** Refuses rows that are not in order of (block, logIndex), as far as they show it. Use one for all slices of a dataset. */
export class RowOrder {
  #block = 0
  #logIndex = -1
  check(row: Row): void {
    const logIndex = typeof row[2] === 'number' ? row[2] : undefined
    if (row[1] > this.#block) this.#logIndex = -1
    if (row[1] < this.#block || (logIndex !== undefined && logIndex <= this.#logIndex)) throw new Error('rows: out of order')
    this.#block = row[1]
    if (logIndex !== undefined) this.#logIndex = logIndex
  }
}

/** The rows of one slice. Decodes line by line, so memory stays near the size of the slice. */
export function* decodeRows<R extends Row = Row>(content: Uint8Array, order = new RowOrder()): Generator<R> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  for (let start = 0; start < content.length; ) {
    const end = content.indexOf(10, start)
    if (end < 0) throw new Error('rows: no newline at the end')
    const row = JSON.parse(decoder.decode(content.subarray(start, end))) as R
    const columns = Array.isArray(row) && Object.hasOwn(COLUMNS, row[0]) ? COLUMNS[row[0]] : undefined
    if (row.length !== (columns?.length ?? -2) + 1 || !columns!.every((ok, i) => ok(row[i + 1]))) throw new Error('rows: bad row')
    order.check(row)
    yield row
    start = end + 1
  }
}
