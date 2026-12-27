# tornado-index format 1 (Ethereum mainnet)

Static, signed, reproducible data for Tornado Cash clients. There is no query API: clients download whole packs and
search locally, so a host never learns which pool or note a visitor uses.

The bytes are a pure function of the chain up to block H and this document. Two honest operators at the same H produce
the same content and the same manifest line.

## Packs

A pack is a unit with its own directory, manifest and signature. A problem in `notes`, `relayers` or `governance` never
holds up the other packs. A failed check in `pools` holds up all of them: it is the only pack that the chain can prove
complete, so it shows whether the RPC's logs can be relied on.

| Pack | Datasets | Needed for |
|---|---|---|
| `pools` | `core`, `details`, `nodes` | `core` + `nodes`: withdrawing. `details`: compliance and account pages |
| `notes` | `notes`, `accounts` | restoring encrypted notes; finding a note account |
| `relayers` | `rows` | choosing a relayer |
| `governance` | `rows` | proposals, votes, comments, delegations |

## Constants

- Chain id 1. FIRST = 8912896, a block before the first event of every contract below.
- All hex is lower case. It has 0x everywhere except in file hashes, file names and signature lines.
- H is any finalized block >= FIRST. By default a builder takes the highest finalized multiple of 7200 (about a day), so
  that independent builders arrive at the same H without talking to each other.

### Pools

New pools are only ever added at the end, which leaves all sealed slices as they are.

| # | id | address | token | denomination (smallest unit) |
|---|---|---|---|---|
| 0 | eth-0.01 | `0x199112eb461ea7eec1d75b33343542e1d069b41c` | ETH | 10000000000000000 |
| 1 | eth-0.03 | `0x398971a7ae0fed4ae435f353ef00d3d4e4c18fd4` | ETH | 30000000000000000 |
| 2 | eth-0.1 | `0x12d66f87a04a9e220743712ce6d9bb1b5616b8fc` | ETH | 100000000000000000 |
| 3 | eth-0.3 | `0xf22487b84a618192aa68c0e1da24e9bbd892f774` | ETH | 300000000000000000 |
| 4 | eth-1 | `0x47ce0c6ed5b0ce3d3a51fdb1c52dc66a7c3c2936` | ETH | 1000000000000000000 |
| 5 | eth-3 | `0x74185a3f30b873c0ce1f4257298d1cda61be2f9f` | ETH | 3000000000000000000 |
| 6 | eth-10 | `0x910cbd523d972eb0a6f4cae4618ad62622b39dbf` | ETH | 10000000000000000000 |
| 7 | eth-30 | `0xc11197f71c7730c8b5db7c84191e07575f1db896` | ETH | 30000000000000000000 |
| 8 | eth-100 | `0xa160cdab225685da1d56aa342ad8841c3b53f291` | ETH | 100000000000000000000 |
| 9 | dai-100 | `0xd4b88df4d29f5cedd6857912842cff3b20c8cfa3` | `0x6b175474e89094c44da98b954eedeac495271d0f` | 100000000000000000000 |
| 10 | dai-1000 | `0xfd8610d20aa15b7b2e3be39b396a1bc3516c7144` | `0x6b175474e89094c44da98b954eedeac495271d0f` | 1000000000000000000000 |
| 11 | dai-10000 | `0x07687e702b410fa43f4cb4af7fa097918ffd2730` | `0x6b175474e89094c44da98b954eedeac495271d0f` | 10000000000000000000000 |
| 12 | dai-100000 | `0x23773e65ed146a459791799d01336db287f25334` | `0x6b175474e89094c44da98b954eedeac495271d0f` | 100000000000000000000000 |
| 13 | cdai-5000 | `0x22aaa7720ddd5388a3c0a3333430953c68f1849b` | `0x5d3a536e4d6dbd6114cc1ead35777bab948e3643` | 500000000000 |
| 14 | cdai-50000 | `0x03893a7c7463ae47d46bc7f091665f1893656003` | `0x5d3a536e4d6dbd6114cc1ead35777bab948e3643` | 5000000000000 |
| 15 | cdai-500000 | `0x2717c5e28cf931547b621a5dddb772ab6a35b701` | `0x5d3a536e4d6dbd6114cc1ead35777bab948e3643` | 50000000000000 |
| 16 | cdai-5000000 | `0xd21be7248e0197ee08e0c20d4a96debdac3d20af` | `0x5d3a536e4d6dbd6114cc1ead35777bab948e3643` | 500000000000000 |
| 17 | usdc-100 | `0xd96f2b1c14db8458374d9aca76e26c3d18364307` | `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` | 100000000 |
| 18 | usdc-1000 | `0x4736dcf1b7a3d580672cce6e7c65cd5cc9cfba9d` | `0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48` | 1000000000 |
| 19 | usdt-100 | `0x169ad27a470d064dede56a2d3ff727986b15d52b` | `0xdac17f958d2ee523a2206206994597c13d831ec7` | 100000000 |
| 20 | usdt-1000 | `0x0836222f2b2b24a3f36f98668ed8f0b38d1a872f` | `0xdac17f958d2ee523a2206206994597c13d831ec7` | 1000000000 |
| 21 | wbtc-0.1 | `0x178169b423a011fff22b9e3f3abea13414ddd0f1` | `0x2260fac5e5542a773aa44fbcfedf7c193bc2c599` | 10000000 |
| 22 | wbtc-1 | `0x610b717796ad172b316836ac95a2ffad065ceab4` | `0x2260fac5e5542a773aa44fbcfedf7c193bc2c599` | 100000000 |
| 23 | wbtc-10 | `0xbb93e510bbcd0b7beb5a853875f9ec60275cf498` | `0x2260fac5e5542a773aa44fbcfedf7c193bc2c599` | 1000000000 |

### Events

Logs are taken from exactly these contracts, for every block after `toBlock` as well when a client adds newer events
from its own RPC. Data is standard Solidity ABI encoding. Arguments that no column mentions are left out on purpose.

| Event | Contracts | Goes to |
|---|---|---|
| `Deposit(bytes32 indexed commitment, uint32 leafIndex, uint256 timestamp)` | all pools | `core`, `details` |
| `Withdrawal(address to, bytes32 nullifierHash, address indexed relayer, uint256 fee)` | all pools | `core`, `details` |
| `EncryptedNote(address indexed sender, bytes encryptedNote)` | routers `0x905b63fff465b9ffbf41dea908ceb12478ec7601`, `0x722122df12d4e14e13ac3b6895a86e84145b6967`, `0xd90e2f925da726b50c4ed8d0fb90ad053324f31b` | "note" |
| `Echo(address indexed who, bytes data)` | `0x9b27dd5bb15d42dc224fcd0b7caebbe16161df42` | "account" |
| `RelayerRegistered(bytes32 ensHash, string ensName, address relayerAddress, uint256 stakedAmount)` | `0x58e8dcc13be9780fc42e8723d8ead4cf46943df2` | "relayer" |
| `ProposalCreated(uint256 indexed id, address indexed proposer, address target, uint256 startTime, uint256 endTime, string description)` | governance `0x5efda50f22d34f262c29268506c5fa42cb56a1ce` | "proposal" |
| `Voted(uint256 indexed proposalId, address indexed voter, bool indexed support, uint256 votes)` | governance | "vote" |
| `Delegated(address indexed account, address indexed to)` | governance | "delegate", delegatee = to |
| `Undelegated(address indexed account, address indexed from)` | governance | "undelegate", delegatee = from |

### Tree

The tree of tornado-core `MerkleTreeWithHistory`: 20 levels, p =
21888242871839275222246405745257275088548364400416034343698204186575808495617, empty leaf = keccak256("tornado") mod p.
hash(l, r): (a, b) = sponge(l, 0), then the first output of sponge(a + r mod p, b). sponge is circomlib's MiMCSponge
permutation with key 0 and 220 rounds: the round constants are c[0] = c[219] = 0 and otherwise c[i] = keccak256 applied i + 1
times to "mimcsponge", mod p; each round maps (l, r) to (r + (l + c[i])^5, l), and the last one does not swap. The root of the
empty tree is `0x29d7ed391256ccc3ea596c86e933b89ff339d25ea8ddced975ae2fe30b5296d4`.

## Files

Every dataset is an append-only sequence cut into slices. A slice is *sealed* as soon as a later slice exists and never
changes again; only the last slice is replaced by the next build. Nothing is ever left out or shortened, whatever the
amount of data: more data only means more slices.

Path: `<pack>/<dataset>-<index>-<first 16 hex digits of sha256>.gz`, index counted from 0 in decimal. The file is gzip of
the content. The manifest gives size and sha256 of the *content*; gzip bytes depend on the zlib build and are not covered.
Readers must stop inflating at the declared size. Integers in binary files are big-endian.

### pools: event order and slices

All Deposit and Withdrawal events of the 24 pools form one sequence, ordered by (block, logIndex). Slice i holds the
events 8192*i to 8192*i + 8191. `core` and `details` slice i describe the same events. With no events at all there is
one empty slice.

Within a slice, events are grouped by pool, deposits and withdrawals apart, each group in sequence order. A deposit's
leafIndex is its position among all deposits of its pool.

Header of both files:

```
magic, 8 bytes ("TCCORE01" or "TCDETL01") | u32 slice index | u32 n
n * ( u32 pool | u32 firstDeposit | u32 deposits | u32 firstWithdrawal | u32 withdrawals )
```

The n entries are the pools with events in this slice, by ascending pool number. firstDeposit and firstWithdrawal count
that pool's events in all earlier slices.

`core` continues with these columns, each covering the listed pools one after the other:

```
commitment      32 bytes per deposit
nullifierHash   32 bytes per withdrawal
deposit time    u32 per deposit      *
```

`details` continues with:

```
deposit block       u32 *      withdrawal block    u32 *
withdrawal time     u32 *
deposit txHash      32         withdrawal txHash   32
deposit from        20         (sender of the transaction)
withdrawal to       20         withdrawal fee      32
```

in the order deposit block, withdrawal block, withdrawal time, deposit txHash, withdrawal txHash, deposit from,
withdrawal to, withdrawal fee.

`*` = delta coded within each pool's group: the first value, then the difference to the previous one. Times are unix
seconds of the block.

### pools: nodes

One slice (index 0), replaced as a whole. For each pool, for every *complete* block of 256 leaves, the tree node above
it (level 8):

```
magic, 8 bytes "TCNODE01" | u32 number of pools | u32 count per pool | 32 bytes per node, pool by pool
```

count = floor(deposits / 256). They save clients from hashing the whole tree: a Merkle path needs the leaves of one block of
256, the last incomplete block, and these nodes. They need no trust: a wrong node gives a root the pool contract
does not know.

### rows

All other datasets are sequences of rows, ordered by (block, logIndex). A row is one line: a JSON array and "\n", in UTF-8,
as JavaScript's `JSON.stringify` writes it. That is: no whitespace, and only `"`, `\` and U+0000 to U+001F are escaped, as \b \t \n
\f \r where those exist and as \u00xx in lower case otherwise. The first element is the type.

```
notes       ["note", block, txHash, encryptedNote]
accounts    ["account", block, logIndex, who, data]
relayers    ["relayer", block, logIndex, ensName, ensHash, relayerAddress]
governance  ["proposal", block, txHash, id, proposer, target, startTime, endTime, description]
            ["vote", block, txHash, time, proposalId, voter, support, votes, from, input]
            ["delegate" | "undelegate", block, logIndex, account, delegatee]
```

- Numbers: block, logIndex, times, proposal ids. `votes` is a decimal string, `support` a boolean, all other values
  are strings; hex is lower case with 0x.
- An event gives no row if its data or topics are too short to decode, or if an id, a time, an offset or a length in it is
  above 2^53 - 1. Only upgradeable contracts could emit such events, and they must not stop a pack.
  startTime and endTime of a proposal are the exception: above 2^53 - 1 they are written as 2^53 - 1. Unused high bytes of an
  address are ignored; `support` is true only for the value 1.
- EncryptedNote events with empty data give no row. Every Echo event gives one, with "0x" if its data is empty.
- `from` and `input` are the sender and calldata of the vote's transaction (voters append their comment to the calldata).
  They are given in the first row that a transaction's votes give, and null in its other vote rows, because one transaction can
  emit more than a thousand votes.
- Event strings are decoded by the WHATWG UTF-8 decoder with replacement (one U+FFFD per maximal invalid part). A leading
  byte order mark is kept.
- Relayers are not deduplicated: for each ensName the last registration counts.

Slices: a row starts a new slice if the current slice is not empty and would grow beyond 1048576 bytes. A slice is
therefore at most 1 MiB, or a single longer row. With no rows there is one empty slice.

### manifest

`<pack>/manifest.jsonl`: the manifest on the first line, then one line per signature. It is replaced atomically.

```
{"format":"tornado-index-1","pack":"pools","chainId":1,"toBlock":H,"toBlockHash":"0x..","toBlockTime":n,
 "pools":[{"id","address","deposits":n,"withdrawals":n,"root":"0x..","balance":"dec","surplus":"dec",
           "latest":[n, ...]}, ...],
 "files":{"core":[{"bytes":n,"sha256":"64 hex digits"}, ...],"details":[...],"nodes":[...]}}
```

on one line, written like a row, with this key order. Only the `pools` pack has "pools"; "files" lists the datasets of the
pack in the order of the table at the top, `rows` for `relayers` and `governance`. root is `getLastRoot()`; balance is the
pool's ETH balance or `balanceOf(pool)` of its token, in the smallest unit, all at H. surplus is defined in rule 7. latest has the
times of the pool's last 10 deposits, oldest first, so that a home page needs no other file. The manifest contains no
build time, host or version.

Signature line: `ed25519 <public key, 64 hex digits> <signature, 128 hex digits>` over the UTF-8 bytes of the first line
without its newline. An unsigned manifest has no such line. Readers look for a line with the key they trust and ignore
lines they do not know, so other builders who got the same first line can add theirs. A signature vouches for the whole content:
nobody signs data that they have not built from scratch or continued from data they signed.

## Rules for publishing

A builder keeps the old manifest of a pack unless all of its checks pass.

All packs:
1. The RPC is on chain id 1 and H is finalized. The hash of H is the same before and after the build, and the block of the
   previous manifest is still on the chain.
2. Every fetched range is complete: errors never count as empty results. Logs outside the requested filter or range, out of
   order, or marked removed are refused. Every request for the logs of a pack also asks for those of all pools, and the number
   of pool events in the reply must be right: rules 4 to 7 check it in new blocks, and in blocks that `pools` has published already
   it must equal the published number. So an RPC that silently lacks logs does not leave a gap in the other packs.
3. Withdrawal and vote times come from block headers, deposit times from the event, which carries its block's time. The
   non-standard `blockTimestamp` field of logs is not used.

`pools`, for every pool, with contract state read at H:

4. leafIndex runs from 0 without gaps, and the count equals `nextIndex()`.
5. The MiMC root of all commitments equals `getLastRoot()`.
6. All nullifiers are distinct, and `isSpentArray()` confirms each one (new ones on each build, all in `verify --full`).
7. surplus = balance - (deposits - withdrawals) * denomination is not negative. A negative surplus means that withdrawals
   are missing or that a token issuer took funds from the pool. For the same reason an incremental build refuses a surplus
   below that of the previous manifest. After reviewing the cause an operator may accept a lower value with
   `--min-surplus POOL=AMOUNT`; it stays visible in the manifest.

If 0 <= surplus < denomination, the withdrawal list is complete, provided nobody sent the pool a whole denomination
outside `deposit()`. A larger surplus is published all the same, because anyone can force funds into a pool, but then
counting proves nothing about missing withdrawals. A withdrawal hidden by such a donation is only recovered by a build from
scratch.

`governance`:

8. The proposal ids run from 1 without gaps, and their count equals `proposalCount()` at H.

## Hosting

- Upload files before the manifest that names them.
- Send `Access-Control-Allow-Origin: *`, since web pages of other hosts read the files.
- Keep files for at least 7 days after a new manifest no longer names them. Otherwise a visitor who holds yesterday's manifest cannot
  complete a download.
- A host's limits on file count and total size apply to the whole site, and anyone can add notes or votes at the price of
  gas. Leave out or freeze those packs if they come near a limit, never `pools`.

A reader that gets a missing or wrong file tries another host, since names depend only on content, and its next
attempt starts from a new manifest. It never accepts a manifest with a lower toBlock than one it has already used. It caches files
by sha256, not by index: a build from scratch may replace sealed slices to repair an error.

## Address

A copy is named by its base URL, `#` and the public key of its publisher in 64 lower-case hex digits:
`https://index.example#888e…`. The part after `#` is never sent to the host. A reader accepts only manifests signed by this key
from this host. Without `#`, the key built into the app counts.

## Trust

| Data | Can a client check it with its own RPC? |
|---|---|
| commitments, their order, nodes | yes: Merkle root |
| nullifiers are real | yes: `isSpentArray` |
| nullifiers are complete | yes: rule 7 |
| times, tx hashes, from, to, fee, notes, relayers, governance | no: signature, or rebuild and compare the first line |
