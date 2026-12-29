# tornado-index

An index of the Tornado Cash events on Ethereum mainnet: a set of signed static files, and the programs that build, verify
and read them. The UI and the CLI use it instead of The Graph and long `eth_getLogs` scans. The file format and the trust
rules are in [SPEC.md](SPEC.md).

- **The host needs no trust**: manifests are signed, and every file is named after its hash and checked against it.
- **The publisher needs no trust**: for the same block, anyone can build byte-identical files from their own node. Clients
  can also check the data with their own RPC.
- **It does not reveal what it is used for**: clients always download the whole data of all pools, so the host cannot tell
  which pool or deposit you care about. It still sees your IP address and the time of access. If that matters, use Tor or a
  VPN, or run your own copy.

It needs Node ≥ 22.18, has no runtime dependencies and needs no compiling.

## Run your own copy

Anyone can publish a copy of the index, and the UI and the CLI can use it. The more independent copies there are, the less
anyone depends on a single one. You need:

- **An Ethereum mainnet archive node.** It must have all logs since December 2019 and the contract state of about the last
  day. A pruned node does not work: a reth full node, for example, keeps only the logs of the last 10,064 blocks. A provider
  with archive data works too if it returns the logs of at least 10,000 blocks at once and allows many requests per second.
  The setup checks this.
- **A Cloudflare account.** The free plan is enough. The index has about 200 files and 60 MB.
- **A Linux machine** with Node 22.19 or newer, git and curl.

In the Cloudflare dashboard, create an API token with only this permission: Account, Workers Scripts, Edit. Then:

```bash
mkdir tornado-index && cd tornado-index
git clone https://github.com/TornadoRefresh/tornado-index app
bash app/deploy/setup.sh
```

It installs everything into this directory, asks for the node, the account ID and the token, checks them and creates your
signing key. If the account has no name under `workers.dev` yet, it asks for one. That name is public, so do not use your own
name or email address. Then build and upload:

```bash
bash app/deploy/publish.sh
```

The first build takes about 10 minutes with a local node. Later ones read only the new blocks and take less than a minute.
To keep it up to date, add the line that the setup has shown to `crontab -e`. It uploads new data about once a day.

Back up `key.pem`. Without it you need a new key, and everyone who uses your copy a new address. To move to another machine, put
it into the new directory before the setup. To update the programs:

```bash
(cd app && git pull && npm ci && npm run bundle)
```

### Use it

The setup shows the address, which has your public key after `#`:

```
https://tornado-index.<name>.workers.dev#<64 hex digits>
```

Enter it in the [UI](https://github.com/TornadoRefresh/classic-ui) under Settings, “Event index URL”, or in `.env` of the
[CLI](https://github.com/TornadoRefresh/tornado-cli) as `INDEX_URL="…"`. Several addresses can be
separated by commas. The first one that works and is up to date is used, so list only copies of people you trust. An address
without `#` must be signed by the key that is built into the app.

### Compare copies

For the same block, the first lines of the manifests of two copies must be equal:

```bash
for host in https://tornado-index.tornadorefresh.workers.dev https://tornado-index.<name>.workers.dev; do
  curl -s $host/pools/manifest.jsonl | head -1 | sha256sum
done
```

The same goes for `notes`, `relayers` and `governance`. Copies that update at different times can differ for some hours.

### Without Cloudflare

```bash
node bin/tornado-index.ts keygen --out key.pem
```

```bash
node bin/tornado-index.ts build --rpc http://127.0.0.1:8545 --out data --key key.pem
```

Any static web server can publish the `--out` directory. It must send `Access-Control-Allow-Origin: *`, or the UI cannot read the
files, and should send `Cache-Control: no-cache` for the manifests. The address is the URL of the directory, `#` and the public
key that `keygen` has printed. `serve` is for local use. The target block is the highest finalized
multiple of 7200 by default, so there is new data about once a day.

| Command | What it does |
|---|---|
| `check --rpc URL` | Checks whether a node can be used |
| `build --rpc URL --out DIR [--key FILE] [--to BLOCK] [--min-surplus POOL=AMOUNT,...]` | Builds the index or extends it |
| `verify --rpc URL --out DIR [--full] [--public-key HEX] [--min-surplus POOL=AMOUNT,...]` | Decodes and encodes all files again and compares them with the chain; `--full` asks the chain about every nullifier |
| `keygen --out FILE` | Creates a private signing key and prints the public key |
| `serve --out DIR [--port 8787] [--host 127.0.0.1]` | Serves the files locally |

The environment variable `RPC_URL` can be used instead of `--rpc`.

If a rule is broken, nothing is published and the old files stay valid. A problem in `pools` stops everything. A problem in
`notes`, `relayers` or `governance` affects only that pack: the others are published, and the command exits with status 2.

A build is refused if the balance of a pool shrank by an amount that cannot be explained: either withdrawals were missed, or
the token contract took funds away. Only if it is certainly the latter, accept it with `--min-surplus usdc-100=-5` (in the
smallest unit of the token). Later builds do not need the option again.

## Publish

The `--out` directory is the whole site and is uploaded as it is; the `_headers` in it is for Cloudflare. Upload the data
files first and `manifest.jsonl` last. Files that a new manifest replaced are kept for 8 more days; upload them too. The
private key stays on the build machine only.

`deploy/publish.sh` does this for Cloudflare Workers. It also adds the web page in `site/`, which shows the state of the
published data. The page reads it with `dist/tornado-index.js`, so run the bundle command below first. Your own pages can go
into an optional `pages/` directory next to `app/`; to take one offline, delete it there and run the script again.

Several people can each build the same block from scratch. If their first lines are equal, put the signature lines of all
their `manifest.jsonl` files into one, your own first: the web page shows the key of the first line. `build --key` only extends data that it signed itself and never vouches for the data
of others.

## Read

```ts
import { TornadoIndex } from 'tornado-index'

const index = new TornadoIndex({
  mirrors: ['https://index.example', 'https://other.example#…64 hex digits…'], // the second is signed by another key
  publicKey: '…64 hex digits…',
  call: (method, params) => myRpc(method, params) // optional: adds the blocks after the manifest
})
await index.sync()
const deposit = await index.findDeposit('eth-1', commitment)
const proof = await index.merkleProof('eth-1', commitment)
```

| Method | What it downloads (gzip) |
|---|---|
| `status()`: event counts and the times of the last 10 deposits per pool | Only the manifest |
| `findDeposit()`, `isSpent()`, `merkleProof()` | `core`, 21 MB |
| `events(pool)`: all fields | Also `details`, 29 MB |
| `noteParts()` / `notes(i)` | 7 MB |
| `noteAccounts()`, `relayers()`, `governance()` | 0.6 MB, 10 KB, 0.16 MB |
| `check()`: compares counts, roots, every nullifier and balances with your own RPC | `core` |

Before a withdrawal, confirm with the pool contract when `isSpent()` returns false, and confirm the root that `merkleProof()`
gives. `check()` shows your RPC which pools are checked; by default it checks all.

Node programs use `dist/node.js` (a single CommonJS file, not minified, Node ≥ 20) and keep the data in a directory:

```js
const { openIndex } = require('./node.js')
const index = openIndex({ directory: 'data', mirrors: [], publicKey: null, call })
```

- The directory has the same layout as the published files, so a copy of the index can be shipped with a program. With no
  `mirrors` it works fully offline, and `call` adds the new blocks.
- Data in the directory without a signature is trusted like the program itself, and with no `mirrors` all of it is. Data that was
  signed by a publisher whose key is no longer in use is ignored if there are mirrors. Data from a mirror must be
  signed by `publicKey`, or by the key after `#` in the address of the mirror, and must not be older than what is in the directory.
- With mirrors, a new manifest is only used once all its files are stored. If that fails halfway, the old data stays in use.
- Downloads go through `http.globalAgent` / `https.globalAgent`, so a program that sets them to a Tor proxy is not bypassed;
  Node's own `fetch` would bypass it. If only environment variables such as `HTTPS_PROXY` are set, it refuses to download and
  keeps using the local data.
- Events after the manifest are read again on every run and are not stored. The older the manifest, the slower this is with a
  public RPC that limits the block range.

Web pages use the bundled single file:

```bash
npm ci && npm run bundle
```

`dist/tornado-index.js` exports `openIndex(options)` with the same methods as above. Downloading, decompressing, checking and
hashing all happen in a Web Worker. The page's CSP needs `worker-src blob:` and must allow `connect-src` to the mirrors.
Verified files are kept in the browser's Cache Storage, so a second visit downloads only what changed; `persist: false` turns
that off.

## Develop

```bash
npm ci && npm run check && npm test
```

`src/shared` holds the format, the rules and the cryptography, used by both sides. `src/producer` is the command line and
`src/client` is the reader.

## License

[MIT](LICENSE)
