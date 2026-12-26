import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { uint } from '../src/shared/abi.ts'
import { hex32, quantity, toHex, utf8 } from '../src/shared/bytes.ts'
import { ECHO, GOVERNANCE, REGISTRY, ROUTERS } from '../src/shared/events.ts'
import { DAY, FIRST } from '../src/shared/format.ts'
import * as keccak from '../src/shared/keccak.ts'
import { POOLS } from '../src/shared/pools.ts'
import { P, treeRoot } from '../src/shared/tree.ts'

const memo = (fn: (s: string) => string) => {
  const known = new Map<string, string>()
  return (s: string): string => known.get(s) ?? (known.set(s, fn(s)), known.get(s)!)
}
const [topic, selector] = [memo(keccak.topic), memo(keccak.selector)]
const digest = (s: string) => createHash('sha256').update(s).digest('hex')

const abiBytes = (hex: string) => uint(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')
const abiText = (text: string) => abiBytes(toHex(utf8(text)))

interface MockLog {
  block: number
  logIndex: number
  address: string
  topics: string[]
  data: string
  tx: string
  kind?: 'deposit' | 'withdrawal'
  pool?: number
  value: string
}
type Tamper = (method: string, params: any[], result: any) => any
const honest: Tamper = (_method, _params, result) => result

/** A small chain with real MiMC trees; blocks without events exist implicitly. */
export class MockChain {
  finalized = 0
  latest = 0
  #logs: MockLog[] = []
  #sorted = true
  /** Logs per block so far. */
  #next = new Map<number, number>()
  txs = new Map<string, { hash: string; blockNumber: string; from: string; input: string }>()
  /** Donations per pool. */
  extra = new Map<number, bigint>()
  /** Whether eth_getHeaderByNumber exists. */
  hasHeaders = true
  tamper = honest
  onRequest: (method: string, params: any[]) => void = () => {}
  requests: [string, any[]][] = []
  url = ''
  #server = http.createServer()
  #roots = new Map<string, string>()
  #n = 0

  get logs(): MockLog[] {
    if (!this.#sorted) this.#logs.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)
    this.#sorted = true
    return this.#logs
  }
  reset(): void {
    this.tamper = honest
    this.onRequest = () => {}
    this.hasHeaders = true
    this.requests = []
    this.extra.clear()
  }
  random = () => BigInt('0x' + digest(`seed${this.#n++}`))
  blockHash = (n: number) => '0x' + digest(`block${n}`)
  time = (n: number) => 1_600_000_000 + n

  emit(block: number, address: string, topics: string[], data: string, tx?: string, info: Partial<MockLog> = {}): string {
    if (!tx) {
      tx = hex32(this.random())
      this.txs.set(tx, { hash: tx, blockNumber: quantity(block), from: '0x' + tx.slice(-40), input: '0xAB' + tx.slice(2) })
    }
    const logIndex = this.#next.get(block) ?? 0
    this.#next.set(block, logIndex + 1)
    this.#logs.push({ block, logIndex, address, topics, data: '0x' + data, tx, value: '', ...info })
    this.#sorted = false
    return tx
  }
  deposit(pool: number, block: number, tx?: string): string {
    const leafIndex = this.logs.filter((l) => l.kind === 'deposit' && l.pool === pool).length
    const value = hex32(this.random() % P)
    const topics = [topic('Deposit(bytes32,uint32,uint256)'), value]
    return this.emit(block, POOLS[pool]!.address, topics, uint(leafIndex) + uint(this.time(block)), tx, { kind: 'deposit', pool, value })
  }
  withdraw(pool: number, block: number, value = hex32(this.random())): string {
    const data = uint(BigInt('0x' + 'Ab'.repeat(20))) + value.slice(2) + uint(12345678901234567890n)
    const topics = [topic('Withdrawal(address,bytes32,address,uint256)'), '0x' + uint(7)]
    return this.emit(block, POOLS[pool]!.address, topics, data, undefined, { kind: 'withdrawal', pool, value })
  }
  note(block: number, router: number, hex: string): void {
    this.emit(block, ROUTERS[router]!, [topic('EncryptedNote(address,bytes)'), '0x' + uint(1)], uint(32) + abiBytes(hex))
  }
  echo(block: number, hex: string): void {
    this.emit(block, ECHO, [topic('Echo(address,bytes)'), '0x' + uint(9)], uint(32) + abiBytes(hex))
  }
  relayer(block: number, name: string, address: string): void {
    const data = digest(name) + uint(128) + uint(BigInt(address)) + uint(1) + abiText(name)
    this.emit(block, REGISTRY, [topic('RelayerRegistered(bytes32,string,address,uint256)')], data)
  }
  proposal(block: number, id: number, description: string): void {
    const topics = [topic('ProposalCreated(uint256,address,address,uint256,uint256,string)'), '0x' + uint(id), '0x' + uint(5)]
    this.emit(block, GOVERNANCE, topics, uint(6) + uint(100) + uint(200) + uint(128) + abiText(description))
  }
  vote(block: number, id: number, support: boolean, tx?: string): string {
    const topics = [topic('Voted(uint256,address,bool,uint256)'), '0x' + uint(id), '0x' + uint(5), '0x' + uint(support ? 1 : 0)]
    return this.emit(block, GOVERNANCE, topics, uint(10n ** 24n), tx)
  }
  delegate(block: number, undo = false): void {
    const name = undo ? 'Undelegated(address,address)' : 'Delegated(address,address)'
    this.emit(block, GOVERNANCE, [topic(name), '0x' + uint(5), '0x' + uint(6)], '')
  }

  values = (kind: 'deposit' | 'withdrawal', pool: number, block: number): string[] =>
    this.logs.filter((l) => l.kind === kind && l.pool === pool && l.block <= block).map((l) => l.value)
  root(pool: number, block: number): string {
    const leaves = this.values('deposit', pool, block).map(BigInt)
    const key = `${pool} ${leaves.length}`
    if (!this.#roots.has(key)) this.#roots.set(key, hex32(treeRoot({ count: leaves.length, leaf: (i) => leaves[i]!, nodes: [] })))
    return this.#roots.get(key)!
  }
  balance(pool: number, block: number): bigint {
    const held = this.values('deposit', pool, block).length - this.values('withdrawal', pool, block).length
    return BigInt(held) * POOLS[pool]!.denomination + (this.extra.get(pool) ?? 0n)
  }

  answer(method: string, params: any[]): unknown {
    const poolAt = (address: string) => POOLS.findIndex((p) => p.address === address)
    switch (method) {
      case 'eth_chainId':
        return '0x1'
      case 'eth_blockNumber':
        return quantity(this.latest)
      case 'eth_getHeaderByNumber':
        if (!this.hasHeaders) throw Object.assign(new Error('the method eth_getHeaderByNumber does not exist'), { code: -32600 })
        return this.answer('eth_getBlockByNumber', params)
      case 'eth_getBlockByNumber': {
        const n = params[0] === 'finalized' ? this.finalized : Number(params[0])
        return { number: quantity(n), hash: this.blockHash(n), timestamp: quantity(this.time(n)) }
      }
      case 'eth_getTransactionByHash':
        return this.txs.get(params[0]) ?? null
      case 'eth_getLogs': {
        const [f] = params
        return this.logs
          .filter((l) => l.block >= Number(f.fromBlock) && l.block <= Number(f.toBlock) && f.address.includes(l.address) && f.topics[0].includes(l.topics[0]))
          .map((l) => ({
            address: l.address,
            topics: l.topics,
            data: l.data,
            blockNumber: quantity(l.block),
            logIndex: quantity(l.logIndex),
            transactionHash: l.tx,
            removed: false
          }))
      }
      case 'eth_getBalance':
        return '0x' + this.balance(poolAt(params[0]), Number(params[1])).toString(16)
      case 'eth_call': {
        const [{ to, data }, at] = params
        const block = Number(at)
        const pool = poolAt(to)
        if (data === selector('proposalCount()')) {
          return '0x' + uint(this.logs.filter((l) => l.topics[0] === topic('ProposalCreated(uint256,address,address,uint256,uint256,string)') && l.block <= block).length)
        }
        if (data.startsWith(selector('balanceOf(address)'))) return '0x' + uint(this.balance(poolAt('0x' + data.slice(-40)), block))
        if (data === selector('nextIndex()')) return '0x' + uint(this.values('deposit', pool, block).length)
        if (data === selector('getLastRoot()')) return this.root(pool, block)
        if (data.startsWith(selector('isSpentArray(bytes32[])'))) {
          const spent = new Set(this.values('withdrawal', pool, block))
          const list: string[] = data.slice(10 + 128).match(/.{64}/g) ?? []
          return '0x' + uint(32) + uint(list.length) + list.map((n) => uint(spent.has('0x' + n) ? 1 : 0)).join('')
        }
      }
    }
    throw new Error(`mock: ${method} not supported`)
  }
  call = async (method: string, params: unknown[]): Promise<unknown> => {
    this.requests.push([method, params])
    return this.tamper(method, params, this.answer(method, params))
  }

  async listen(): Promise<this> {
    this.#server.on('request', async (req: http.IncomingMessage, res: http.ServerResponse) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const replies = JSON.parse(body).map(({ id, method, params }: { id: number; method: string; params: any[] }) => {
        this.requests.push([method, params])
        this.onRequest(method, params)
        try {
          return { jsonrpc: '2.0', id, result: this.tamper(method, params, this.answer(method, params)) }
        } catch (e) {
          return { jsonrpc: '2.0', id, error: { code: (e as { code?: number }).code ?? -32000, message: (e as Error).message } }
        }
      })
      res.end(JSON.stringify(replies))
    })
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', resolve))
    this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`
    return this
  }
  close(): void {
    this.#server.closeAllConnections()
    this.#server.close()
  }
}

/** Two blocks that builders may choose by themselves. */
export const HEAD1 = (Math.floor(FIRST / DAY) + 5) * DAY
export const HEAD2 = HEAD1 + 30 * DAY

export function fill(chain: MockChain): void {
  for (const [round, from] of [FIRST + 1000, HEAD1 + 1].entries()) {
    const shared = chain.deposit(4, from)
    chain.deposit(4, from, shared)
    for (let i = 1; i <= 5; i++) chain.deposit(4, from + i * 7)
    chain.deposit(9, from + 8)
    chain.deposit(17, from + 8)
    chain.withdraw(4, from + 20)
    chain.withdraw(4, from + 20)
    chain.withdraw(9, from + 30)
    chain.note(from + 3, 0, 'aabbcc')
    chain.note(from + 3, 1, '')
    chain.note(from + 4, 2, '11'.repeat(40))
    chain.echo(from + 5, 'deadbeef')
    chain.echo(from + 5, '')
    chain.relayer(from + 6, 'relay.eth', '0x' + '11'.repeat(20))
    chain.relayer(from + 7, 'other.eth', round ? '0x' + '33'.repeat(20) : '0x' + '22'.repeat(20))
    chain.proposal(from + 8, round + 1, '\ufeff{"title":"Vote € \\"x\\""}\n\u2028\u0001')
    const voted = chain.vote(from + 9, 1, true)
    chain.vote(from + 9, 1, false, voted)
    chain.delegate(from + 10)
    chain.delegate(from + 11, true)
  }
  chain.deposit(4, HEAD2 - 9)
  chain.withdraw(4, HEAD2)
  chain.finalized = HEAD2 + 37
  chain.latest = HEAD2 + 90
}
