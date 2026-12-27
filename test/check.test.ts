import test from 'node:test'
import assert from 'node:assert/strict'
import { checkNode } from '../src/producer/check.ts'
import { chain } from './setup.ts'

const firstDeposit = Math.min(...chain.logs.filter((l) => l.kind === 'deposit').map((l) => l.block))
const check = (options = {}) => checkNode({ rpc: chain.url, retryDelay: 1, firstDeposit, ...options })

test('check: a node is refused for what it lacks', async () => {
  await check()
  const refuse = async (method: string, reply: (params: any[], result: any) => unknown, message: RegExp) => {
    chain.tamper = (m, params, result) => (m === method ? reply(params as any[], result) : result)
    await assert.rejects(check(), message)
    chain.reset()
  }
  const fail = (message: string) => () => {
    throw new Error(message)
  }
  await refuse('eth_chainId', () => '0x5', /chain id 1/)
  await refuse('eth_call', fail('missing trie node'), /lacks the contract state at block \d+, use an archive node/)
  await refuse('eth_call', () => '0x', /lacks the contract state/)
  await refuse('eth_getLogs', () => [], /lacks old logs/)
  await refuse('eth_getLogs', fail('pruned history unavailable'), /lacks old logs.*pruned/)
  await refuse('eth_getTransactionByHash', () => null, /lacks old transactions/)
  await refuse('eth_getLogs', ([f], logs) => (f.fromBlock === f.toBlock ? logs : fail('range is limited to 50 blocks')()), /logs of 10000 blocks at once/)
  let asked = 0
  await refuse('eth_getTransactionByHash', (_, tx) => (++asked > 500 ? fail('Too Many Requests')() : tx), /limits requests too much/)
  await assert.rejects(check({ rpc: 'http://user:secret@127.0.0.1' }), (e: Error) => /user name/.test(e.message) && !/secret/.test(e.message))
  await assert.rejects(check({ rpc: '127.0.0.1:8545' }), /must start with http/)
  await assert.rejects(check({ retryDelay: 1000, rpc: 'http://127.0.0.1:1', patience: 50 }), /too slow/)
})
