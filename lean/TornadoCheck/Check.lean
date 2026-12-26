import TornadoCheck.Merkle
import TornadoCheck.Nullifier
import TornadoCheck.Codec
import TornadoCheck.MiMCFast
/-! The pure check the executable runs, and its soundness. -/
namespace TornadoCheck

/-- Read from the chain at block H. -/
structure PoolFacts where
  nextIndex : Nat
  lastRoot : Nat
  balance : Nat
  denomination : Nat

structure PoolResult where
  commitments : List Nat
  nullifiers : List Nat
  surplus : Int

/-- `nextIndex` before each segment equals the segment's `firstLeaf`. -/
def leavesContiguous (j : Nat) : Nat → List Segment → Bool
  | _, [] => true
  | n, s :: ss => match s.counts[j]? with
    | none => false
    | some c => c.firstLeaf == n && leavesContiguous j (n + c.nDeposits) ss

def EPOCH : Nat := 262144
def FIRST : Nat := 34 * EPOCH

/-- Segments cover `[start, toBlock]` epoch by epoch. -/
def blocksContiguous (toBlock : Nat) : Nat → List Segment → Bool
  | start, [] => start == toBlock + 1
  | start, s :: ss => s.chainId == 1 && s.fromBlock == start && start ≤ toBlock &&
      s.toBlock == min (start + EPOCH - 1) toBlock && blocksContiguous toBlock (s.toBlock + 1) ss

def poolCommitments (segs : List Segment) (j : Nat) : List Nat :=
  segs.flatMap fun s => s.commitments.getD j []

def poolNullifiers (segs : List Segment) (j : Nat) : List Nat :=
  segs.flatMap fun s => s.nullifiers.getD j []

section
variable {p : Nat} [NeZero p] (H : Fin p → Fin p → Fin p) (z : Fin p) (k s : Nat)

/-- One pool; the tree has `k + s` levels, cut into subtrees of `s` levels. -/
def checkPool (segs : List Segment) (j : Nat) (f : PoolFacts) : Except String PoolResult :=
  let cs := poolCommitments segs j
  let ns := poolNullifiers segs j
  let n := cs.length
  let e := surplus f.balance n ns.length f.denomination
  if !leavesContiguous j 0 segs then .error "leaf indices are not contiguous"
  else if n ≠ f.nextIndex then .error s!"{n} deposits, nextIndex is {f.nextIndex}"
  else if 2 ^ (k + s) < n then .error "more leaves than the tree holds"
  else if !cs.all (· < p) then .error "a commitment is not a field element"
  else if (fastRoot H z k s (cs.map (Fin.ofNat p)).toArray).val ≠ f.lastRoot then .error "root differs from getLastRoot"
  else if !nodupFast ns then .error "duplicate nullifier"
  else if e < 0 then .error s!"withdrawals are missing: e = {e}"
  else .ok ⟨cs, ns, e⟩

def collect {α : Type} : List (Except String α) → Except String (List α)
  | [] => .ok []
  | .error e :: _ => .error e
  | .ok x :: xs => match collect xs with
    | .error e => .error e
    | .ok xs => .ok (x :: xs)

def decodeAll (files : List ByteArray) : Except String (List Segment) :=
  collect <| (files.mapIdx fun i b => Task.spawn fun _ =>
    match decode b with
    | none => .error s!"segment {i}: malformed"
    | some s => .ok s).map Task.get

/-- The whole check: core files in block order and the facts of every pool, in the same pool order. -/
def check (toBlock : Nat) (files : List ByteArray) (facts : List PoolFacts) :
    Except String (List PoolResult) :=
  match decodeAll files with
  | .error e => .error e
  | .ok segs =>
    if !blocksContiguous toBlock FIRST segs then .error "segments do not cover FIRST..toBlock"
    else if !segs.all (·.counts.length == facts.length) then .error "wrong number of pools"
    else collect <| (facts.mapIdx fun j f => Task.spawn fun _ =>
      match checkPool H z k s segs j f with
      | .error e => .error s!"pool {j}: {e}"
      | .ok r => .ok r).map Task.get
end

/-! ## Soundness -/

/-- What is assumed about the chain for one pool; nothing here is checked by Lean.
`deposits` and `spent` are the true history of the pool contract up to block H. -/
structure OnChain {p : Nat} (H : Fin p → Fin p → Fin p) (z : Fin p) (levels : Nat)
    (f : PoolFacts) (found : List Nat) (deposits : List (Fin p)) (spent : List Nat) (donated : Nat) : Prop where
  /-- `getLastRoot()` and `nextIndex()` are those of the contract after inserting `deposits`. -/
  contract : ∃ c, contractRun H z levels deposits = some c ∧
    c.getLastRoot.val = f.lastRoot ∧ c.nextIndex = f.nextIndex
  /-- The contract spends a nullifier hash at most once. -/
  spentNodup : spent.Nodup
  /-- `isSpent` is true for every nullifier hash in the files. -/
  isSpent : ∀ x ∈ found, x ∈ spent
  /-- Deposits bring in one denomination, withdrawals take one out, the rest was donated. -/
  balance : (f.balance : Int) = ((deposits.length : Int) - spent.length) * f.denomination + donated

theorem collect_ok {α : Type} : ∀ {l : List (Except String α)} {out}, collect l = .ok out →
    l = out.map .ok
  | [], out, h => by cases h; rfl
  | .error e :: _, out, h => by cases h
  | .ok x :: xs, out, h => by
      rw [collect] at h
      split at h
      · cases h
      · rename_i h1
        cases h
        rw [collect_ok h1]; rfl

theorem decodeAll_ok {files : List ByteArray} {segs} (h : decodeAll files = .ok segs) :
    files = segs.map encode := by
  have h := collect_ok h
  refine List.ext_getElem? fun i => ?_
  have hi := congrArg (·[i]?) h
  simp only [List.getElem?_map, List.getElem?_mapIdx, Option.map_map] at hi ⊢
  cases hf : files[i]? with
  | none => cases hs : segs[i]? with
    | none => rfl
    | some s => simp [hf, hs] at hi
  | some b => cases hs : segs[i]? with
    | none => simp [hf, hs] at hi
    | some s =>
      simp only [hf, hs, Option.map_some, Function.comp, Task.spawn, Option.some.injEq] at hi
      split at hi
      · cases hi
      · rename_i h1
        cases hi
        simp [encode_decode h1]

variable {p : Nat} [NeZero p] {H : Fin p → Fin p → Fin p} {z : Fin p} {k s : Nat}

theorem checkPool_ok {segs j f r} (h : checkPool H z k s segs j f = .ok r) :
    r.commitments = poolCommitments segs j ∧ r.nullifiers = poolNullifiers segs j ∧
    r.commitments.length = f.nextIndex ∧ r.commitments.length ≤ 2 ^ (k + s) ∧
    (∀ c ∈ r.commitments, c < p) ∧
    (specRoot H z (k + s) (r.commitments.map (Fin.ofNat p))).val = f.lastRoot ∧
    r.nullifiers.Nodup ∧
    r.surplus = surplus f.balance r.commitments.length r.nullifiers.length f.denomination ∧
    0 ≤ r.surplus := by
  simp only [checkPool] at h
  repeat' split at h
  all_goals first | (cases h; done) | skip
  rename_i h1 h2 h3 h4 h5 h6 h7
  cases h
  simp only [Bool.not_eq_true', Bool.not_eq_false, List.all_eq_true, decide_eq_true_eq,
    fastRoot_eq, Decidable.not_not, nodupFast_iff] at h2 h4 h5 h6
  exact ⟨rfl, rfl, h2, by simp only; omega, h4, h5, h6, rfl, by simp only; omega⟩

theorem checkPool_sound {segs j f r} (h : checkPool H z k s segs j f = .ok r)
    {deposits spent donated} (hc : OnChain H z (k + s) f r.nullifiers deposits spent donated) :
    (r.commitments = deposits.map Fin.val ∨
      IsCollision H (leavesCollision H z (k + s) (r.commitments.map (Fin.ofNat p)) deposits)) ∧
    (donated < f.denomination → r.nullifiers.Perm spent) := by
  obtain ⟨_, _, hn, hk, hp, hr, hd, he, h0⟩ := checkPool_ok h
  obtain ⟨c, hrun, hroot, hnext⟩ := hc.contract
  have hlen := contractRun_length H z (k + s) _ _ _ (Nat.zero_le _) hrun
  simp only [Contract.init, Nat.zero_add] at hlen
  obtain ⟨c', hrun', _, hroot'⟩ := contractRun_root H z (k + s) deposits (by omega)
  cases hrun.symm.trans hrun'
  have hl : r.commitments.length = deposits.length := by omega
  constructor
  · have hval : (r.commitments.map (Fin.ofNat p)).map Fin.val = r.commitments := by
      rw [List.map_map]
      exact (List.map_congr_left fun c hc => Nat.mod_eq_of_lt (hp c hc)).trans (List.map_id _)
    have hroots : specRoot H z (k + s) (r.commitments.map (Fin.ofNat p)) =
        specRoot H z (k + s) deposits := Fin.ext (by rw [hr, ← hroot', hroot])
    rcases specRoot_binding H z (k + s) _ _ (by simpa using hl) (by simpa using hk) hroots with h | h
    · exact .inl (by rw [← h, hval])
    · exact .inr h
  · refine fun hg => nullifiers_complete hd hc.isSpent ?_ hg (he ▸ h0)
    rw [hl]; exact hc.balance

/-- If the check accepts, then for every pool: the files are the encodings of segments whose merged
data is the output; and under the on-chain assumptions the deposits are the true deposits (or
`leavesCollision` of the two lists is a collision of `H`), and if less than one denomination was
donated the nullifiers are the true ones up to order. -/
theorem check_sound {toBlock files facts out} (h : check H z k s toBlock files facts = .ok out) :
    ∃ segs : List Segment, files = segs.map encode ∧ out.length = facts.length ∧
    ∀ (j : Nat) (hj : j < facts.length) (ho : j < out.length),
      out[j].commitments = poolCommitments segs j ∧ out[j].nullifiers = poolNullifiers segs j ∧
      ∀ deposits spent donated,
        OnChain H z (k + s) facts[j] out[j].nullifiers deposits spent donated →
        (out[j].commitments = deposits.map Fin.val ∨
          IsCollision H (leavesCollision H z (k + s) (out[j].commitments.map (Fin.ofNat p)) deposits)) ∧
        (donated < facts[j].denomination → out[j].nullifiers.Perm spent) := by
  rw [check] at h
  split at h
  · cases h
  · rename_i segs hs
    split at h
    · cases h
    · split at h
      · cases h
      · have hall := collect_ok h
        have hlen : out.length = facts.length := by simpa using (congrArg List.length hall).symm
        refine ⟨segs, decodeAll_ok hs, hlen, fun j hj ho => ?_⟩
        have hjj := congrArg (·[j]?) hall
        simp only [List.getElem?_map, List.getElem?_mapIdx,
          List.getElem?_eq_getElem hj, List.getElem?_eq_getElem ho, Option.map_some,
          Task.spawn, Option.some.injEq] at hjj
        split at hjj
        · cases hjj
        · rename_i r hr
          cases hjj
          have := checkPool_ok hr
          exact ⟨this.1, this.2.1, fun _ _ _ hc => checkPool_sound hr hc⟩

/-- The instance the executable runs: MiMCSponge, the contract's zero, 20 levels, subtrees of 2^10. -/
def checkMainnet := check mimcFast ZERO 10 10

theorem checkMainnet_sound {toBlock files facts out} (h : checkMainnet toBlock files facts = .ok out) :
    ∃ segs : List Segment, files = segs.map encode ∧ out.length = facts.length ∧
    ∀ (j : Nat) (hj : j < facts.length) (ho : j < out.length),
      out[j].commitments = poolCommitments segs j ∧ out[j].nullifiers = poolNullifiers segs j ∧
      ∀ deposits spent donated,
        OnChain mimc ZERO 20 facts[j] out[j].nullifiers deposits spent donated →
        (out[j].commitments = deposits.map Fin.val ∨
          IsCollision mimc (leavesCollision mimc ZERO 20 (out[j].commitments.map (Fin.ofNat P)) deposits)) ∧
        (donated < facts[j].denomination → out[j].nullifiers.Perm spent) :=
  check_sound (H := mimc) (by rw [checkMainnet, mimcFast_eq] at h; exact h)

end TornadoCheck
