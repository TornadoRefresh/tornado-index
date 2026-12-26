import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import type { BuildOptions } from 'esbuild'

// Makes dist/tornado-index.js, one self-contained file: a script tag gives the global TornadoIndex, require() works too.
// The target keeps old bundlers able to read it (webpack 4 knows no newer syntax). BigInt literals are inside the worker's
// source, which is only a string to them.
// And dist/node.js, for require() in Node programs. It is not minified, so that it can be read where it is copied to.

const common: BuildOptions = { bundle: true, write: false, minify: true, target: 'es2020', legalComments: 'none' }
const source = (name: string) => fileURLToPath(new URL(`../src/client/${name}`, import.meta.url))

export async function bundle(directory: string): Promise<string> {
  const worker = await build({ ...common, entryPoints: [source('worker.ts')], format: 'iife' })
  const outfile = path.join(directory, 'tornado-index.js')
  await build({
    ...common,
    entryPoints: [source('web.ts')],
    target: 'es2017',
    format: 'iife',
    globalName: 'TornadoIndex',
    footer: { js: 'if(typeof module==="object"&&module.exports)module.exports=TornadoIndex;' },
    define: { WORKER_SOURCE: JSON.stringify(worker.outputFiles![0]!.text) },
    outfile,
    write: true
  })
  await build({
    ...common,
    entryPoints: [source('node.ts')],
    minify: false,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    outfile: path.join(directory, 'node.js'),
    write: true
  })
  fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"commonjs"}\n') // or require() would take the file for a module
  return outfile
}

if (import.meta.main ?? process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = await bundle(fileURLToPath(new URL('../dist', import.meta.url)))
  console.log(`${file}: ${fs.statSync(file).size} bytes`)
}
