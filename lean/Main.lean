import TornadoCheck
import Lean.Data.Json
open TornadoCheck Lean

def nat (j : Json) (k : String) : Except String Nat := do
  match (← j.getObjValAs? String k).toNat? with
  | some n => .ok n
  | none => .error s!"{k} is not a decimal string"

def readJson (path : System.FilePath) : IO Json := do
  IO.ofExcept (Json.parse (← IO.FS.readFile path))

def run (dir : System.FilePath) (factsPath : String) : IO UInt32 := do
  let t0 ← IO.monoMsNow
  -- The kernel checked this table; this checks the compiled code against it.
  unless (List.finRange 31).all (fun i => mimcFast zerosTable[i.val]! zerosTable[i.val]! == zerosTable[i.val + 1]!) do
    throw <| IO.userError "MiMC self-test failed"
  let manifest ← readJson (dir / "manifest.json")
  let facts ← readJson factsPath
  let toBlock ← IO.ofExcept (facts.getObjValAs? Nat "toBlock")
  let segs ← IO.ofExcept do (← (← manifest.getObjVal? "datasets").getObjVal? "core").getArr?
  let files ← segs.toList.mapM fun s => do
    IO.FS.readBinFile (dir / (← IO.ofExcept (s.getObjValAs? String "path")))
  let pools ← IO.ofExcept do (← facts.getObjVal? "pools").getArr?
  let ids ← IO.ofExcept (pools.toList.mapM (·.getObjValAs? String "id"))
  let poolFacts ← IO.ofExcept <| pools.toList.mapM fun p => do
    return { nextIndex := ← nat p "nextIndex", lastRoot := ← nat p "lastRoot",
             balance := ← nat p "balance", denomination := ← nat p "denomination" : PoolFacts }
  let t1 ← IO.monoMsNow
  match checkMainnet toBlock files poolFacts with
  | .error e =>
    IO.eprintln s!"REJECTED: {e}"
    return 1
  | .ok out =>
    let mut deposits := 0
    let mut withdrawals := 0
    for ((id, f), r) in (ids.zip poolFacts).zip out do
      deposits := deposits + r.commitments.length
      withdrawals := withdrawals + r.nullifiers.length
      let verdict := if r.surplus < f.denomination then
          "complete unless one denomination or more was donated"
        else "donated >= one denomination: completeness NOT established"
      IO.println s!"{id}: {r.commitments.length} deposits, {r.nullifiers.length} withdrawals, e = {r.surplus}, {verdict}"
    let t2 ← IO.monoMsNow
    IO.println s!"ACCEPTED: block {toBlock}, {files.length} segments, {out.length} pools, {deposits} deposits, {withdrawals} withdrawals; read {t1 - t0} ms, check {t2 - t1} ms"
    IO.println "Not checked here: isSpent of every nullifier, and that the facts file is what the chain says."
    return 0

def main : List String → IO UInt32
  | [dir, facts] => run dir facts
  | _ => do
    IO.eprintln "usage: tornado-check <manifest directory> <facts.json>"
    return 2
