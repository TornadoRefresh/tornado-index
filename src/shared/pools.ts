/** A Tornado Cash pool on Ethereum mainnet. */
export interface Pool {
  /** `<currency>-<amount>`, for example "eth-0.1". */
  readonly id: string
  readonly currency: string
  readonly amount: string
  readonly address: string
  /** ERC-20 contract, or null for ETH. */
  readonly token: string | null
  /** In the token's smallest unit. */
  readonly denomination: bigint
}

type Row = [currency: string, amount: string, address: string, token: string | null, denomination: string]

// The order is part of the file format. Checked on chain: denomination(), levels() = 20, token().
const ROWS: Row[] = [
  ['eth', '0.01', '0x199112eb461ea7eec1d75b33343542e1d069b41c', null, '10000000000000000'],
  ['eth', '0.03', '0x398971a7ae0fed4ae435f353ef00d3d4e4c18fd4', null, '30000000000000000'],
  ['eth', '0.1', '0x12d66f87a04a9e220743712ce6d9bb1b5616b8fc', null, '100000000000000000'],
  ['eth', '0.3', '0xf22487b84a618192aa68c0e1da24e9bbd892f774', null, '300000000000000000'],
  ['eth', '1', '0x47ce0c6ed5b0ce3d3a51fdb1c52dc66a7c3c2936', null, '1000000000000000000'],
  ['eth', '3', '0x74185a3f30b873c0ce1f4257298d1cda61be2f9f', null, '3000000000000000000'],
  ['eth', '10', '0x910cbd523d972eb0a6f4cae4618ad62622b39dbf', null, '10000000000000000000'],
  ['eth', '30', '0xc11197f71c7730c8b5db7c84191e07575f1db896', null, '30000000000000000000'],
  ['eth', '100', '0xa160cdab225685da1d56aa342ad8841c3b53f291', null, '100000000000000000000'],
  ['dai', '100', '0xd4b88df4d29f5cedd6857912842cff3b20c8cfa3', '0x6b175474e89094c44da98b954eedeac495271d0f', '100000000000000000000'],
  ['dai', '1000', '0xfd8610d20aa15b7b2e3be39b396a1bc3516c7144', '0x6b175474e89094c44da98b954eedeac495271d0f', '1000000000000000000000'],
  ['dai', '10000', '0x07687e702b410fa43f4cb4af7fa097918ffd2730', '0x6b175474e89094c44da98b954eedeac495271d0f', '10000000000000000000000'],
  ['dai', '100000', '0x23773e65ed146a459791799d01336db287f25334', '0x6b175474e89094c44da98b954eedeac495271d0f', '100000000000000000000000'],
  ['cdai', '5000', '0x22aaa7720ddd5388a3c0a3333430953c68f1849b', '0x5d3a536e4d6dbd6114cc1ead35777bab948e3643', '500000000000'],
  ['cdai', '50000', '0x03893a7c7463ae47d46bc7f091665f1893656003', '0x5d3a536e4d6dbd6114cc1ead35777bab948e3643', '5000000000000'],
  ['cdai', '500000', '0x2717c5e28cf931547b621a5dddb772ab6a35b701', '0x5d3a536e4d6dbd6114cc1ead35777bab948e3643', '50000000000000'],
  ['cdai', '5000000', '0xd21be7248e0197ee08e0c20d4a96debdac3d20af', '0x5d3a536e4d6dbd6114cc1ead35777bab948e3643', '500000000000000'],
  ['usdc', '100', '0xd96f2b1c14db8458374d9aca76e26c3d18364307', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', '100000000'],
  ['usdc', '1000', '0x4736dcf1b7a3d580672cce6e7c65cd5cc9cfba9d', '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', '1000000000'],
  ['usdt', '100', '0x169ad27a470d064dede56a2d3ff727986b15d52b', '0xdac17f958d2ee523a2206206994597c13d831ec7', '100000000'],
  ['usdt', '1000', '0x0836222f2b2b24a3f36f98668ed8f0b38d1a872f', '0xdac17f958d2ee523a2206206994597c13d831ec7', '1000000000'],
  ['wbtc', '0.1', '0x178169b423a011fff22b9e3f3abea13414ddd0f1', '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599', '10000000'],
  ['wbtc', '1', '0x610b717796ad172b316836ac95a2ffad065ceab4', '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599', '100000000'],
  ['wbtc', '10', '0xbb93e510bbcd0b7beb5a853875f9ec60275cf498', '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599', '1000000000'],
]

export const POOLS: readonly Pool[] = ROWS.map(([currency, amount, address, token, denomination]) => ({
  id: `${currency}-${amount}`,
  currency,
  amount,
  address,
  token,
  denomination: BigInt(denomination)
}))
export const POOL_BY_ADDRESS: ReadonlyMap<string, number> = new Map(POOLS.map((p, i) => [p.address, i]))

export function poolIndex(id: string): number {
  const i = POOLS.findIndex((p) => p.id === id)
  if (i < 0) throw new Error(`unknown pool ${id}`)
  return i
}
