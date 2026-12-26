import { concat } from '../shared/bytes.ts'
import type { Bytes } from '../shared/bytes.ts'
import { GOVERNANCE, parseRow } from '../shared/events.ts'
import type { Row } from '../shared/events.ts'
import { PACKS, SLICE_BYTES } from '../shared/format.ts'
import type { Dataset, FileRef, Manifest, PackName } from '../shared/format.ts'
import { RowOrder, decodeRows, encodeRow } from '../shared/rows.ts'
import { readProposalCount } from '../shared/rules.ts'
import type { Call } from '../shared/rules.ts'
import type { Part } from './fetch.ts'
import { readDataset } from './store.ts'
import type { WriteSlice } from './store.ts'

const GOVERNANCE_ROWS = { pack: 'governance', dataset: 'rows' } as const
/** Where each type of row belongs. */
const HOME: Record<Row[0], { pack: PackName; dataset: Dataset }> = {
  note: { pack: 'notes', dataset: 'notes' },
  account: { pack: 'notes', dataset: 'accounts' },
  relayer: { pack: 'relayers', dataset: 'rows' },
  proposal: GOVERNANCE_ROWS,
  vote: GOVERNANCE_ROWS,
  delegate: GOVERNANCE_ROWS,
  undelegate: GOVERNANCE_ROWS
}

/** Cuts a sequence of rows into slices. */
class Slicer {
  readonly files: FileRef[] = []
  readonly #dataset: Dataset
  readonly #write: WriteSlice
  #parts: Bytes[] = []
  #size = 0

  constructor(dataset: Dataset, write: WriteSlice) {
    this.#dataset = dataset
    this.#write = write
  }
  async add(row: Row): Promise<void> {
    const line = encodeRow(row)
    if (this.#size && this.#size + line.length > SLICE_BYTES) await this.flush()
    this.#parts.push(line)
    this.#size += line.length
  }
  /** Starts from published slices; the last one stays open. */
  resume(files: readonly FileRef[], last: Bytes): void {
    this.files.push(...files.slice(0, -1))
    this.#parts = last.length ? [last] : []
    this.#size = last.length
  }
  async flush(): Promise<void> {
    this.files.push(await this.#write(this.#dataset, this.files.length, concat(this.#parts)))
    this.#parts = []
    this.#size = 0
  }
}

/** Builds the packs `notes`, `relayers` and `governance`. */
export class RowsBuilder {
  readonly pack: Exclude<PackName, 'pools'>
  readonly #slicers: Map<Dataset, Slicer>
  #proposals = 0

  constructor(pack: Exclude<PackName, 'pools'>, write: WriteSlice) {
    this.pack = pack
    this.#slicers = new Map(PACKS[pack].map((d) => [d, new Slicer(d, write)]))
  }

  /** Reads published files. With `rewriteAll` every row is encoded and cut again (see PoolsBuilder.load). */
  async load(out: string, manifest: Manifest, rewriteAll = false): Promise<void> {
    for (const [dataset, slicer] of this.#slicers) {
      let last: Bytes = new Uint8Array()
      let block = 0
      const order = new RowOrder()
      for await (const content of readDataset(out, manifest, dataset)) {
        for (const row of decodeRows(content, order)) {
          block = row[1]
          if (this.#datasetOf(row) !== dataset) throw new Error(`${this.pack}: "${row[0]}" row in the wrong dataset`)
          this.#observe(row)
          if (rewriteAll) await slicer.add(row)
        }
        last = content
      }
      if (block > manifest.toBlock) throw new Error(`${this.pack}: row after toBlock`)
      if (!rewriteAll) slicer.resume(manifest.files[dataset]!, last)
    }
  }

  async addLogs({ logs, times, senders }: Part): Promise<void> {
    const voted = new Set<string>()
    for (const log of logs) {
      const { from = null, input = null } = (!voted.has(log.tx) && senders.get(log.tx)) || {}
      const row = parseRow(log, { time: times.get(log.block) ?? 0, from, input })
      if (!row) continue
      if (row[0] === 'vote') voted.add(log.tx)
      this.#observe(row)
      await this.#slicers.get(this.#datasetOf(row)!)!.add(row)
    }
  }

  #datasetOf(row: Row): Dataset | undefined {
    const { pack, dataset } = HOME[row[0]]
    return pack === this.pack ? dataset : undefined
  }

  #observe(row: Row): void {
    if (row[0] === 'proposal' && row[3] !== ++this.#proposals) throw new Error(`governance: proposal ${this.#proposals} is missing, found ${row[3]}`)
  }

  async finish(call: Call, block: number): Promise<{ files: Manifest['files'] }> {
    if (this.pack === 'governance') {
      const count = await readProposalCount(call, GOVERNANCE, block)
      if (count !== this.#proposals) throw new Error(`governance: ${this.#proposals} proposals, the chain has ${count}`)
    }
    const files: Manifest['files'] = {}
    for (const [dataset, slicer] of this.#slicers) {
      await slicer.flush()
      files[dataset] = slicer.files
    }
    return { files }
  }
}
