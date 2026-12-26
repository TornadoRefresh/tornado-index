import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { FILE_PATH, MANIFEST, PACK_NAMES } from '../shared/format.ts'

const MANIFESTS = new Set(PACK_NAMES.map((p) => `${p}/${MANIFEST}`))

/** A plain file server for local use: no TLS, no rate limit, nothing but published files. */
export function serve(out: string, port = 8787, host = '127.0.0.1'): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const reply = (status: number, headers: http.OutgoingHttpHeaders = {}) => res.writeHead(status, { 'access-control-allow-origin': '*', ...headers })
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405).end()
    const name = req.url!.split('?')[0]!.slice(1)
    const isManifest = MANIFESTS.has(name)
    const missing = () => reply(404, { 'cache-control': 'no-store' }).end()
    if (!isManifest && !FILE_PATH.test(name)) return missing()
    fs.open(path.join(out, name), 'r', (error, fd) => {
      if (error) return missing()
      reply(200, {
        'content-type': isManifest ? 'application/jsonl' : 'application/gzip',
        'content-length': fs.fstatSync(fd).size,
        'x-content-type-options': 'nosniff',
        'cache-control': isManifest ? 'no-cache' : 'public, max-age=31536000, immutable'
      })
      if (req.method === 'HEAD') {
        fs.closeSync(fd)
        return res.end()
      }
      const file = fs.createReadStream('', { fd })
      file.on('error', () => res.destroy())
      res.on('close', () => file.destroy())
      file.pipe(res)
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve(server))
  })
}
