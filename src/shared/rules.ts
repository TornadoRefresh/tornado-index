import { uint } from './abi.ts'
import { hex32, mapLimit, quantity } from './bytes.ts'
import { selector } from './keccak.ts'
import type { Pool } from './pools.ts'
import { P } from './tree.ts'

/** Sends one JSON-RPC request and returns its result. */
/** How RPC servers say that one should ask again later, not for less. */
export const RATE_LIMITED = /rate.?limit|too many requests|per second|throttl|compute unit/i

export type Call = (method: string, params: unknown[]) => Promise<unknown>

const NEXT_INDEX = selector('nextIndex()')
const LAST_ROOT = selector('getLastRoot()')
const BALANCE_OF = selector('balanceOf(address)')
const IS_SPENT = selector('isSpentArray(bytes32[])')
const PROPOSAL_COUNT = selector('proposalCount()')
const SPENT_BATCH = 500

/** A pool's contract state at one block. */
export interface ChainState {
  deposits: number
  root: string
  balance: bigint
}

async function readWord(call: Call, to: string, data: string, block: number): Promise<string> {
  const word = await call('eth_call', [{ to, data }, quantity(block)])
  if (typeof word !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(word)) throw new Error(`${to}: no contract state at block ${block}`)
  return word.toLowerCase()
}

export async function readPool(call: Call, pool: Pool, block: number): Promise<ChainState> {
  const [count, root, balance] = await Promise.all([
    readWord(call, pool.address, NEXT_INDEX, block),
    readWord(call, pool.address, LAST_ROOT, block),
    pool.token
      ? readWord(call, pool.token, BALANCE_OF + uint(BigInt(pool.address)), block)
      : call('eth_getBalance', [pool.address, quantity(block)])
  ])
  return { deposits: Number(BigInt(count)), root, balance: BigInt(balance as string) }
}

export const readProposalCount = async (call: Call, governance: string, block: number): Promise<number> =>
  Number(BigInt(await readWord(call, governance, PROPOSAL_COUNT, block)))

/** Rule 6: asks the pool about every nullifier. */
export async function checkSpent(call: Call, pool: Pool, nullifiers: readonly string[], block: number): Promise<void> {
  const parts: string[][] = []
  for (let i = 0; i < nullifiers.length; i += SPENT_BATCH) parts.push(nullifiers.slice(i, i + SPENT_BATCH))
  await mapLimit(parts, 6, async (part) => {
    const array = uint(32) + uint(part.length)
    const reply = await call('eth_call', [{ to: pool.address, data: IS_SPENT + array + part.map((n) => n.slice(2)).join('') }, quantity(block)])
    if (reply !== '0x' + array + uint(1).repeat(part.length)) throw new Error(`${pool.id}: a nullifier is not spent on chain`)
  })
}

/** What a data set claims about a pool. */
export interface Claim {
  deposits: number
  withdrawals: number
  root: bigint
}

/** Rules 4, 5 and 7. Returns the surplus. */
export function checkPool(pool: Pool, claim: Claim, chain: ChainState, minSurplus = 0n): bigint {
  if (claim.deposits !== chain.deposits) throw new Error(`${pool.id}: ${claim.deposits} deposits, the chain has ${chain.deposits}`)
  if (hex32(claim.root) !== chain.root) throw new Error(`${pool.id}: Merkle root mismatch`)
  const surplus = chain.balance - BigInt(claim.deposits - claim.withdrawals) * pool.denomination
  if (surplus < minSurplus) {
    const cause = 'withdrawals are missing, or the token contract took funds from the pool'
    throw new Error(`${pool.id}: the surplus is ${surplus}, expected at least ${minSurplus}: ${cause}`)
  }
  return surplus
}

/** Whether the surplus proves that no withdrawal is missing. */
export const provesComplete = (pool: Pool, surplus: bigint): boolean => surplus >= 0n && surplus < pool.denomination

export function checkField(pool: Pool, commitment: bigint): bigint {
  if (commitment >= P) throw new Error(`${pool.id}: commitment outside the field`)
  return commitment
}
