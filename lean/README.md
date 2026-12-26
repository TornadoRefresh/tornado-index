# tornado-check

A checker for the core data, written in Lean 4.37.1 (only with the bundled core/Std). What is proved is **the checker**, not
the data: Lean cannot prove that a value is on the chain, so on-chain values are explicit assumptions in the theorems.

## Build and run

```
lake build
node facts.mjs --rpc <url> <manifest directory> facts.json     # or use the environment variable RPC_URL
.lake/build/bin/tornado-check <manifest directory> facts.json  # exits with 0 if accepted, 1 if refused
lake env lean Axioms.lean                                      # lists the axioms used by each main theorem
node test.mjs <manifest directory> facts.json                  # tampers with real data to see that it is refused
```

`facts.mjs` reads `nextIndex`, `getLastRoot`, `denomination` and the balance of every pool at the manifest's block, and
checks the block hash.

## Theorems (`H` is any binary hash function unless stated otherwise)

| Theorem | Statement |
|---|---|
| `specRoot_binding` | If two lists of equal length (n ≤ 2^k) have the same root, the lists are equal, or the two inputs computed by `leavesCollision` are a collision of `H` |
| `contractRun_root` | After inserting n ≤ 2^k leaves one by one with `_insert` into an empty contract, `nextIndex` = n and `getLastRoot()` = the specified root |
| `fastRoot_eq` | The parallel linear algorithm that actually runs = the specified root |
| `zeros_eq_table` | The empty subtree values computed with the MiMC here = the table `zeros(0..31)` hard-coded in the contract |
| `mimcFast_eq` | The `UInt64` Montgomery version of MiMC that actually runs = MiMC written directly from its definition |
| `nodupFast_iff` | Comparing neighbours after sorting succeeds if and only if there are no duplicates |
| `nullifiers_complete` | If the nullifiers found are distinct and all spent, `e ≥ 0`, and the donations g < d, then they are all of them (in any order) |
| `missing_of_negative` | If `e < 0`, withdrawals are certainly missing |
| `donated_of_large` | If `e ≥ d`, someone donated at least d |
| `count_useless_of_donation` | For every g ≥ d > 0 there is a counterexample: all checks pass, `0 ≤ e < d`, and withdrawals are still missing |
| `lower_bound_needed` | With only `e < d` and not `e ≥ 0`, withdrawals can be missing even if nobody donated |
| `decode_encode` | A valid segment decodes to its original value after encoding |
| `encode_decode`, `decode_injective` | Decoding is strict: accepted bytes encode to the same bytes again, and different files never decode to the same segment |
| `check_sound`, `checkMainnet_sound` | If the check passes and the assumptions below hold, the deposits of every pool = the real deposits (or the collision above is given); if g < d, the nullifiers = the real set (in any order) |

`e = balance - (deposits - withdrawals found) * d`, where d is the denomination and g is the total sent to the pool other than
by deposits and withdrawals.

All theorems depend only on `propext`, `Classical.choice` and `Quot.sound`. There is no `sorry`, no added axiom and no
`native_decide`.

A collision is stated as a concrete computed pair, not as "a collision exists": `H` maps two field elements to one, so
collisions must exist, and the latter would say nothing.

## Assumptions (`OnChain`, not checked by Lean)

- `getLastRoot()` and `nextIndex()` come from the contract that the model `Contract` describes. The model was transcribed by
  hand from `MerkleTreeWithHistory.sol`. An empty mainnet pool returns `zeros(20)`, and the model follows that; the current
  source of tornado-core stores `zeros(19)`, which differs only while a pool has no deposits.
- A nullifier can be spent only once.
- `isSpent` is true for every nullifier in the files. **This program does not check that**; the index service or a client has
  to. If the value of a nullifier is changed, the check here still passes.
- Balance = (real deposits - real withdrawals) * d + g: the token takes no transfer fee and does not rebase.
- Complete nullifiers also need g < d, which cannot be known from the chain state.

## Not proved

- The Lean compiler, the runtime, GMP and the C compiler.
- Reading files, parsing JSON, `facts.mjs`, and the honesty of the RPC.
- The collision resistance of MiMC.
- The JS code of the index service and the clients; it is not the code proved here.
- The sha256 values and signatures in the manifest, and the details/notes/relayers/governance data: this program does not look
  at them.
- The order of the nullifiers.

## Speed

Real data goes only to the compiled native code, not to the Lean kernel. Mainnet with 24 pools at block 26707400, 331836
deposits and 317166 withdrawals, about 21 MB: about 3 seconds on a machine with 16 cores (under other load at the time), about
19 seconds with one thread. MiMC takes most of the time; before `mimcFast`, with GMP big integers, it took about 28 seconds.
