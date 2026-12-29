#!/usr/bin/env node
import type { AddressInfo } from 'node:net'
import { parseArgs } from 'node:util'

const USAGE = `usage:
  tornado-index check  --rpc URL
  tornado-index build  --rpc URL --out DIR [--key FILE] [--to BLOCK] [--min-surplus POOL=AMOUNT,...]
  tornado-index verify --rpc URL --out DIR [--full] [--public-key HEX] [--min-surplus POOL=AMOUNT,...]
  tornado-index keygen --out FILE
  tornado-index serve  --out DIR [--port 8787] [--host 127.0.0.1]
The environment variable RPC_URL can replace --rpc.
--min-surplus accepts a pool whose balance fell, for example usdc-100=-5 (smallest unit).`

const OPTIONS: Record<string, string[]> = {
  check: ['rpc'],
  build: ['rpc', 'out', 'key', 'to', 'min-surplus'],
  verify: ['rpc', 'out', 'full', 'public-key', 'min-surplus'],
  keygen: ['out'],
  serve: ['out', 'port', 'host']
}

async function main(): Promise<void> {
  const [command = '', ...args] = process.argv.slice(2)
  if (!Object.hasOwn(OPTIONS, command)) throw new Error(USAGE)
  const options = Object.fromEntries(OPTIONS[command]!.map((name) => [name, { type: name === 'full' ? 'boolean' : 'string' } as const]))
  const { values } = parseArgs({ args, options })
  const text = (name: string) => values[name] as string | undefined
  const number = (name: string) => {
    const value = text(name)
    if (value !== undefined && !/^\d+$/.test(value)) throw new Error(`--${name} must be a number`)
    return value === undefined ? undefined : Number(value)
  }
  const out = text('out') ?? ''
  if (!out && command !== 'check') throw new Error(`--out is required\n${USAGE}`)
  const rpc = () => {
    const url = text('rpc') ?? process.env.RPC_URL
    if (!url) throw new Error('--rpc or RPC_URL is required')
    return url
  }
  const minSurplus = Object.fromEntries(
    (text('min-surplus')?.split(',') ?? []).map((item) => {
      const [, pool, amount] = /^([a-z]+-[\d.]+)=(-?\d+)$/.exec(item) ?? []
      if (!pool) throw new Error('--min-surplus takes POOL=AMOUNT, with the amount in the smallest unit')
      return [pool, BigInt(amount!)]
    })
  )
  const log = console.log

  if (command === 'check') {
    const { checkNode } = await import('../src/producer/check.ts')
    await checkNode({ rpc: rpc() })
    log('the node can be used')
  } else if (command === 'build') {
    const { build } = await import('../src/producer/build.ts')
    const { toBlock, failed } = await build({ rpc: rpc(), out, key: text('key'), to: number('to'), minSurplus, log })
    const names = Object.keys(failed)
    log(`published up to block ${toBlock}${names.length ? `, except ${names.join(', ')}` : ''}`)
    if (names.length) process.exitCode = 2 // publish.sh uploads the other packs
  } else if (command === 'verify') {
    const { verify } = await import('../src/producer/verify.ts')
    await verify({ rpc: rpc(), out, full: values['full'] === true, publicKey: text('public-key'), minSurplus, log })
  } else if (command === 'keygen') {
    const { keygen } = await import('../src/producer/keys.ts')
    log(`public key: ${keygen(out)}`)
  } else {
    const { serve } = await import('../src/producer/serve.ts')
    const { address, port } = (await serve(out, number('port'), text('host'))).address() as AddressInfo
    log(`serving on http://${address}:${port}`)
  }
}

main().catch((e: Error) => {
  console.error(`error: ${e.message}`)
  process.exit(1)
})
