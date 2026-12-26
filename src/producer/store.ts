import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { sha256 } from '../shared/bytes.ts'
import type { Bytes } from '../shared/bytes.ts'
import { FILE_PATH, MANIFEST, describe, filePath, joinManifest, listFiles, parseManifest, splitManifest } from '../shared/format.ts'
import type { Dataset, FileRef, Manifest, PackName, SignedManifest } from '../shared/format.ts'

/** Files that no manifest names any more stay for visitors who still hold an older manifest. */
const KEEP_MS = 8 * 24 * 3600 * 1000
const LOCK = '.lock'
const locked = new Set<string>()

export interface Published extends SignedManifest {
  manifest: Manifest
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code

function isAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || pid === process.pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return code(e) !== 'ESRCH'
  }
}

/** One build per directory. A lock left behind by a killed build on this machine is taken over. */
export function lock(out: string): () => void {
  const file = path.join(fs.realpathSync(out), LOCK)
  const busy = () => new Error(`another build is using this directory (if not, delete ${LOCK} and ${LOCK}.steal in it)`)
  if (locked.has(file)) throw busy()
  const take = () => fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname() }), { flag: 'wx' })
  try {
    take()
  } catch (e) {
    if (code(e) !== 'EEXIST') throw e
    const guard = `${file}.steal`
    try {
      fs.writeFileSync(guard, '', { flag: 'wx' })
    } catch {
      throw busy()
    }
    try {
      let owner: { pid?: unknown; host?: unknown } = {}
      try {
        owner = JSON.parse(fs.readFileSync(file, 'utf8'))
      } catch {}
      if (owner.host !== os.hostname() || isAlive(owner.pid)) throw busy()
      fs.unlinkSync(file)
      take()
    } finally {
      fs.unlinkSync(guard)
    }
  }
  locked.add(file)
  const release = () => {
    locked.delete(file)
    fs.rmSync(file, { force: true })
  }
  const stop = () => process.exit(130) // runs release through 'exit'
  process.on('exit', release).on('SIGINT', stop).on('SIGTERM', stop)
  return () => {
    release()
    process.off('exit', release).off('SIGINT', stop).off('SIGTERM', stop)
  }
}

function writeAtomic(file: string, content: string | Uint8Array): void {
  const temporary = `${file}.tmp`
  const fd = fs.openSync(temporary, 'w', 0o644)
  try {
    fs.writeFileSync(fd, content)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(temporary, file)
}

export function readManifest(out: string, pack: PackName): Published | null {
  let text: string
  try {
    text = fs.readFileSync(path.join(out, pack, MANIFEST), 'utf8')
  } catch (e) {
    if (code(e) === 'ENOENT') return null
    throw e
  }
  const signed = splitManifest(text)
  return { ...signed, manifest: parseManifest(signed.line, pack) }
}

export async function readFile(out: string, name: string, file: FileRef): Promise<Bytes> {
  let content: Bytes
  try {
    const compressed = fs.readFileSync(path.join(out, name))
    content = new Uint8Array(zlib.gunzipSync(compressed, { maxOutputLength: Math.max(file.bytes, 1) }))
  } catch (e) {
    throw new Error(`${name}: unreadable (${code(e) ?? (e as Error).message})`)
  }
  if (content.length !== file.bytes || (await sha256(content)) !== file.sha256) throw new Error(`${name}: does not match the manifest`)
  return content
}

/** Reads and checks all files of one dataset, one at a time. */
export async function* readDataset(out: string, m: Manifest, dataset: Dataset): AsyncGenerator<Bytes> {
  for (const [i, file] of m.files[dataset]!.entries()) yield await readFile(out, filePath(m.pack, dataset, i, file), file)
}

/** Takes the content of slice `index` of a dataset and returns its reference. */
export type WriteSlice = (dataset: Dataset, index: number, content: Bytes) => Promise<FileRef>

export const sliceWriter = (out: string, pack: PackName): WriteSlice => async (dataset, index, content) => {
  const file = await describe(content)
  fs.mkdirSync(path.join(out, pack), { recursive: true })
  writeAtomic(path.join(out, filePath(pack, dataset, index, file)), zlib.gzipSync(content, { level: 9 }))
  return file
}

export function publish(out: string, manifest: Manifest, signed: SignedManifest, previous: Published | null): void {
  const directory = path.join(out, manifest.pack)
  const text = joinManifest(signed)
  const now = Date.now()
  const current = new Set(listFiles(manifest).map((f) => f.path))
  const named = previous && new Set(listFiles(previous.manifest).map((f) => f.path))
  const unnamed = fs
    .readdirSync(directory)
    .map((entry) => `${manifest.pack}/${entry}`)
    .filter((name) => FILE_PATH.test(name.replace(/\.tmp$/, '')) && !current.has(name))
  // The time of a file is when it was last named. Without the old manifest any file may have been named until now.
  for (const name of unnamed) if (!named || named.has(name)) fs.utimesSync(path.join(out, name), now / 1000, now / 1000)
  if (!previous || joinManifest(previous) !== text) writeAtomic(path.join(directory, MANIFEST), text)
  for (const name of unnamed) {
    const file = path.join(out, name)
    if (now - fs.statSync(file).mtimeMs > KEEP_MS) fs.unlinkSync(file)
  }
}

/** Settings for Cloudflare Pages; other hosts ignore the file. */
export function writeHostFiles(out: string): void {
  const headers = `/*
  Access-Control-Allow-Origin: *
  X-Content-Type-Options: nosniff
/*.jsonl
  Cache-Control: no-cache
/*.gz
  Cache-Control: public, max-age=31536000, immutable
`
  writeAtomic(path.join(out, '_headers'), headers)
}
