/-! Merkle root: specification, binding, the contract's insertion algorithm, and the fast root. -/
namespace TornadoCheck

variable {α : Type}

/-! ## Specification -/

/-- Root of the perfect tree of depth `k` whose leaves are `f 0 … f (2^k - 1)`. -/
def tree (H : α → α → α) : Nat → (Nat → α) → α
  | 0, f => f 0
  | k + 1, f => H (tree H k f) (tree H k fun i => f (2 ^ k + i))

/-- The spec root: `leaves` padded on the right with `z`. -/
def specRoot (H : α → α → α) (z : α) (k : Nat) (leaves : List α) : α :=
  tree H k fun i => leaves.getD i z

/-- Root of the empty subtree of depth `i`; the contract's `zeros(i)`. -/
def zeros (H : α → α → α) (z : α) : Nat → α
  | 0 => z
  | i + 1 => let x := zeros H z i; H x x

/-! ## Binding

`H` compresses, so "a collision exists" is true by counting and would make the theorem empty.
The collision is therefore the output of a concrete search through the two trees. -/

/-- Two different inputs of `H` with the same output. -/
def IsCollision (H : α → α → α) (c : (α × α) × (α × α)) : Prop :=
  c.1 ≠ c.2 ∧ H c.1.1 c.1.2 = H c.2.1 c.2.2

instance [DecidableEq α] (H : α → α → α) (c) : Decidable (IsCollision H c) :=
  inferInstanceAs (Decidable (_ ∧ _))

/-- Walk down two trees with equal roots to a node whose children differ. -/
def findCollision [DecidableEq α] (H : α → α → α) : Nat → (Nat → α) → (Nat → α) → (α × α) × (α × α)
  | 0, f, g => ((f 0, f 0), (g 0, g 0))
  | k + 1, f, g =>
    let fr := fun i => f (2 ^ k + i)
    let gr := fun i => g (2 ^ k + i)
    let c := ((tree H k f, tree H k fr), (tree H k g, tree H k gr))
    if c.1 ≠ c.2 then c
    else if IsCollision H (findCollision H k f g) then findCollision H k f g
    else findCollision H k fr gr

theorem tree_binding [DecidableEq α] (H : α → α → α) : ∀ k f g, tree H k f = tree H k g →
    (∀ i, i < 2 ^ k → f i = g i) ∨ IsCollision H (findCollision H k f g)
  | 0, f, g, h => .inl fun i hi => by
      have : i = 0 := by simpa using hi
      subst this; exact h
  | k + 1, f, g, h => by
      rw [findCollision]
      simp only
      split
      · exact .inr ⟨‹_›, h⟩
      · rename_i hp
        obtain ⟨h1, h2⟩ := Prod.mk.inj (Decidable.not_not.1 hp)
        split
        · exact .inr ‹_›
        · rename_i hc
          have a := (tree_binding H k _ _ h1).resolve_right hc
          rcases tree_binding H k _ _ h2 with b | c
          · refine .inl fun i hi => ?_
            by_cases hik : i < 2 ^ k
            · exact a i hik
            · have := b (i - 2 ^ k) (by rw [Nat.pow_succ] at hi; omega)
              simpa [show 2 ^ k + (i - 2 ^ k) = i by omega] using this
          · exact .inr c

/-- `findCollision` on two padded leaf lists. -/
def leavesCollision [DecidableEq α] (H : α → α → α) (z : α) (k : Nat) (l l' : List α) :
    (α × α) × (α × α) :=
  findCollision H k (fun i => l.getD i z) fun i => l'.getD i z

/-- Equal roots of equally long lists: equal lists, or `leavesCollision` is a collision. -/
theorem specRoot_binding [DecidableEq α] (H : α → α → α) (z : α) (k : Nat) (l l' : List α)
    (hlen : l.length = l'.length) (hk : l.length ≤ 2 ^ k)
    (h : specRoot H z k l = specRoot H z k l') : l = l' ∨ IsCollision H (leavesCollision H z k l l') := by
  rcases tree_binding H k _ _ h with a | c
  · refine .inl (List.ext_getElem hlen fun i h1 h2 => ?_)
    have := a i (by omega)
    simpa [h1, h2] using this
  · exact .inr c

/-! ## Level view -/

/-- One level up. -/
def pair (H : α → α → α) (f : Nat → α) : Nat → α := fun i => H (f (2 * i)) (f (2 * i + 1))

theorem tree_succ_pair (H : α → α → α) : ∀ k f, tree H (k + 1) f = tree H k (pair H f)
  | 0, f => rfl
  | k + 1, f => by
      have e : (fun i => pair H f (2 ^ k + i)) = pair H fun i => f (2 ^ (k + 1) + i) := by
        funext i
        simp only [pair, Nat.pow_succ]
        congr 2 <;> omega
      conv => rhs; rw [tree, e]
      rw [tree, tree_succ_pair H k f, tree_succ_pair H k fun i => f (2 ^ (k + 1) + i)]

theorem tree_const (H : α → α → α) (z : α) : ∀ k, tree H k (fun _ => z) = zeros H z k
  | 0 => rfl
  | k + 1 => by simp only [tree, zeros, tree_const H z k]

/-! ## The contract: `MerkleTreeWithHistory.sol` -/

/-- Contract storage. `roots` is the ring buffer of 30 roots. -/
structure Contract (α : Type) where
  filledSubtrees : Nat → α
  roots : Nat → α
  currentRootIndex : Nat
  nextIndex : Nat

def set (f : Nat → α) (i : Nat) (v : α) : Nat → α := fun j => if j = i then v else f j

/-- The constructor. The empty mainnet pools return `zeros(levels)` from `getLastRoot()`; the later
source in tornado-core stores `zeros(levels - 1)`, which only shows while a pool has no deposit. -/
def Contract.init (H : α → α → α) (z : α) (levels : Nat) : Contract α :=
  { filledSubtrees := zeros H z, roots := fun _ => zeros H z levels,
    currentRootIndex := 0, nextIndex := 0 }

/-- The `for` loop of `_insert` from level `i`, with `r` levels left. -/
def insertLoop (H : α → α → α) (z : α) :
    (r i currentIndex : Nat) → (currentLevelHash : α) → (filled : Nat → α) → (Nat → α) × α
  | 0, _, _, cur, filled => (filled, cur)
  | r + 1, i, idx, cur, filled =>
    if idx % 2 = 0 then
      insertLoop H z r (i + 1) (idx / 2) (H cur (zeros H z i)) (set filled i cur)
    else
      insertLoop H z r (i + 1) (idx / 2) (H (filled i) cur) filled

/-- `_insert`; `none` is the "Merkle tree is full" revert. -/
def Contract.insert (H : α → α → α) (z : α) (levels : Nat) (s : Contract α) (leaf : α) :
    Option (Contract α) :=
  if s.nextIndex = 2 ^ levels then none else
    let (filled, root) := insertLoop H z levels 0 s.nextIndex leaf s.filledSubtrees
    let newRootIndex := (s.currentRootIndex + 1) % 30
    some { filledSubtrees := filled, roots := set s.roots newRootIndex root,
           currentRootIndex := newRootIndex, nextIndex := s.nextIndex + 1 }

def Contract.getLastRoot (s : Contract α) : α := s.roots s.currentRootIndex

/-- Insert the deposits one by one into the freshly constructed contract. -/
def contractRun (H : α → α → α) (z : α) (levels : Nat) (deposits : List α) :
    Option (Contract α) :=
  deposits.foldlM (Contract.insert H z levels) (Contract.init H z levels)

/-- `filled` holds the left siblings needed when leaf `m` arrives; `g` is the current level. -/
def Inv (H : α → α → α) (filled : Nat → α) : Nat → Nat → Nat → (Nat → α) → Prop
  | 0, _, _, _ => True
  | r + 1, i, m, g => (m % 2 = 1 → filled i = g (m - 1)) ∧ Inv H filled r (i + 1) (m / 2) (pair H g)

theorem Inv.congr {H : α → α → α} {F F' : Nat → α} : ∀ {r i m g g'},
    (∀ j, i ≤ j → F j = F' j) → (∀ j, j < m → g j = g' j) → Inv H F r i m g → Inv H F' r i m g'
  | 0, _, _, _, _, _, _, _ => trivial
  | r + 1, i, m, g, g', hF, hg, h => by
      refine ⟨fun hm => ?_, Inv.congr (fun j hj => hF j (by omega)) (fun j hj => ?_) h.2⟩
      · rw [← hF i (Nat.le_refl _), h.1 hm, hg _ (by omega)]
      · simp only [pair]; rw [hg _ (by omega), hg _ (by omega)]

theorem Inv.zero {H : α → α → α} {F : Nat → α} : ∀ r i g, Inv H F r i 0 g
  | 0, _, _ => trivial
  | r + 1, i, _ => ⟨by simp, Inv.zero r (i + 1) _⟩

theorem insertLoop_spec (H : α → α → α) (z : α) : ∀ r i m (g : Nat → α) filled,
    Inv H filled r i m g → (∀ j, m < j → g j = zeros H z i) → m < 2 ^ r →
    let out := insertLoop H z r i m (g m) filled
    out.2 = tree H r g ∧ Inv H out.1 r i m g ∧ Inv H out.1 r i (m + 1) g ∧
      ∀ j, j < i → out.1 j = filled j
  | 0, i, m, g, filled, _, _, hm => by
      have : m = 0 := by simpa using hm
      subst this
      exact ⟨rfl, trivial, trivial, fun _ _ => rfl⟩
  | r + 1, i, m, g, filled, hI, hz, hm => by
      have hz' : ∀ j, m / 2 < j → pair H g j = zeros H z (i + 1) := fun j hj => by
        simp only [pair, zeros]; rw [hz _ (by omega), hz _ (by omega)]
      have hm' : m / 2 < 2 ^ r := by rw [Nat.pow_succ] at hm; omega
      by_cases he : m % 2 = 0
      · have hc : H (g m) (zeros H z i) = pair H g (m / 2) := by
          simp only [pair]; rw [← hz (2 * (m / 2) + 1) (by omega)]
          congr 2; omega
        have hI' : Inv H (set filled i (g m)) r (i + 1) (m / 2) (pair H g) :=
          Inv.congr (fun j hj => by simp [set, show j ≠ i by omega]) (fun _ _ => rfl) hI.2
        obtain ⟨a, b, _, d⟩ := insertLoop_spec H z r (i + 1) (m / 2) _ _ hI' hz' hm'
        simp only [insertLoop, he, ite_true, hc]
        refine ⟨by rw [a, tree_succ_pair], ⟨by omega, b⟩, ⟨fun _ => ?_, ?_⟩, fun j hj => ?_⟩
        · rw [d i (by omega)]; simp [set]
        · rw [show (m + 1) / 2 = m / 2 by omega]; exact b
        · rw [d j (by omega)]; simp [set, show j ≠ i by omega]
      · have hc : H (filled i) (g m) = pair H g (m / 2) := by
          simp only [pair]; rw [hI.1 (by omega)]
          congr 2 <;> omega
        obtain ⟨a, b, c, d⟩ := insertLoop_spec H z r (i + 1) (m / 2) _ _ hI.2 hz' hm'
        simp only [insertLoop, he, ite_false, hc]
        refine ⟨by rw [a, tree_succ_pair], ⟨fun h => ?_, b⟩, ⟨by omega, ?_⟩, fun j hj => ?_⟩
        · rw [d i (by omega), hI.1 h]
        · rw [show (m + 1) / 2 = m / 2 + 1 by omega]; exact c
        · exact d j (by omega)

theorem contractRun_aux (H : α → α → α) (z : α) (k : Nat) : ∀ (rest pre : List α) (s : Contract α),
    (pre ++ rest).length ≤ 2 ^ k → s.nextIndex = pre.length →
    s.getLastRoot = specRoot H z k pre →
    Inv H s.filledSubtrees k 0 pre.length (fun i => pre.getD i z) →
    ∃ t, rest.foldlM (Contract.insert H z k) s = some t ∧
      t.nextIndex = (pre ++ rest).length ∧ t.getLastRoot = specRoot H z k (pre ++ rest)
  | [], pre, s, _, hn, hr, _ => ⟨s, rfl, by simpa using hn, by simpa using hr⟩
  | x :: rest, pre, s, hl, hn, _, hI => by
      have hlt : pre.length < 2 ^ k := by simp at hl; omega
      have hI' : Inv H s.filledSubtrees k 0 pre.length (fun i => (pre ++ [x]).getD i z) :=
        Inv.congr (fun _ _ => rfl) (fun j hj => by simp [List.getElem?_append, hj]) hI
      have hs := insertLoop_spec H z k 0 pre.length _ _ hI'
        (fun j hj => by
          simp only [zeros, List.getD_eq_getElem?_getD]
          rw [List.getElem?_eq_none (by simp; omega)]; rfl) hlt
      have hx : (pre ++ [x]).getD pre.length z = x := by simp
      simp only [hx] at hs
      have hne : s.nextIndex ≠ 2 ^ k := by omega
      have := contractRun_aux H z k rest (pre ++ [x])
        { filledSubtrees := (insertLoop H z k 0 s.nextIndex x s.filledSubtrees).1
          roots := set s.roots ((s.currentRootIndex + 1) % 30)
            (insertLoop H z k 0 s.nextIndex x s.filledSubtrees).2
          currentRootIndex := (s.currentRootIndex + 1) % 30
          nextIndex := s.nextIndex + 1 }
        (by simpa using hl) (by simp [hn])
        (by simp only [Contract.getLastRoot, set, ite_true, hn, hs.1]; rfl)
        (by rw [hn]; simpa using hs.2.2.1)
      simpa [List.foldlM_cons, Contract.insert, hne] using this

/-- The contract's incremental algorithm computes the spec root. -/
theorem contractRun_root (H : α → α → α) (z : α) (k : Nat) (deposits : List α)
    (h : deposits.length ≤ 2 ^ k) :
    ∃ s, contractRun H z k deposits = some s ∧ s.nextIndex = deposits.length ∧
      s.getLastRoot = specRoot H z k deposits := by
  simpa [contractRun] using contractRun_aux H z k deposits [] (Contract.init H z k) (by simpa using h) rfl
    (by simp [Contract.getLastRoot, Contract.init, specRoot, tree_const]) (Inv.zero _ _ _)

theorem contractRun_length (H : α → α → α) (z : α) (k : Nat) : ∀ (l : List α) (s t : Contract α),
    s.nextIndex ≤ 2 ^ k → l.foldlM (Contract.insert H z k) s = some t →
    t.nextIndex = s.nextIndex + l.length ∧ t.nextIndex ≤ 2 ^ k
  | [], s, t, hs, h => by cases h; exact ⟨rfl, hs⟩
  | x :: l, s, t, hs, h => by
      rw [List.foldlM_cons] at h
      by_cases hn : s.nextIndex = 2 ^ k
      · simp [Contract.insert, hn] at h
      · simp only [Contract.insert, hn, ite_false] at h
        have := contractRun_length H z k l _ t (by simp only; omega) h
        simp only [List.length_cons] at this ⊢
        omega

/-! ## The root the executable runs -/

/-- One level up on a list; an odd tail is paired with `z`. -/
def up (H : α → α → α) (z : α) : List α → List α
  | a :: b :: t => H a b :: up H z t
  | [a] => [H a z]
  | [] => []

def rootSeq (H : α → α → α) : Nat → α → List α → α
  | 0, z, l => l.headD z
  | k + 1, z, l => rootSeq H k (H z z) (up H z l)

theorem up_getD (H : α → α → α) (z : α) : ∀ l i,
    (up H z l).getD i (H z z) = pair H (fun j => l.getD j z) i
  | [], i => by simp [up, pair]
  | [a], 0 => by simp [up, pair]
  | [a], i + 1 => by simp [up, pair]
  | a :: b :: t, 0 => by simp [up, pair]
  | a :: b :: t, i + 1 => by
      have := up_getD H z t i
      simp only [up, List.getD_cons_succ, this, pair, show 2 * (i + 1) = 2 * i + 1 + 1 by omega]

theorem rootSeq_eq (H : α → α → α) : ∀ k z l, rootSeq H k z l = specRoot H z k l
  | 0, z, l => by cases l <;> rfl
  | k + 1, z, l => by
      rw [rootSeq, rootSeq_eq H k, specRoot, specRoot, tree_succ_pair]
      congr 1; funext i; exact up_getD H z l i

theorem tree_split (H : α → α → α) (s : Nat) : ∀ k f,
    tree H (k + s) f = tree H k fun j => tree H s fun t => f (j * 2 ^ s + t)
  | 0, f => by simp [tree]
  | k + 1, f => by
      rw [show k + 1 + s = k + s + 1 by omega, tree, tree, tree_split H s k, tree_split H s k]
      congr 2; funext j; congr 1; funext t; congr 1
      rw [Nat.pow_add, Nat.add_mul]; omega

/-- Subtrees of `2^s` leaves in parallel tasks, then the `k` levels above them. -/
def fastRoot (H : α → α → α) (z : α) (k s : Nat) (leaves : Array α) : α :=
  let tasks := (List.range ((leaves.size + 2 ^ s - 1) / 2 ^ s)).map fun j =>
    Task.spawn fun _ => rootSeq H s z (leaves.extract (j * 2 ^ s) (j * 2 ^ s + 2 ^ s)).toList
  rootSeq H k (zeros H z s) (tasks.map Task.get)

theorem tree_congr (H : α → α → α) : ∀ k f g, (∀ i, i < 2 ^ k → f i = g i) → tree H k f = tree H k g
  | 0, _, _, h => h 0 (by simp)
  | k + 1, f, g, h => by
      rw [tree, tree, tree_congr H k f g fun i hi => h i (by rw [Nat.pow_succ]; omega),
        tree_congr H k _ (fun i => g (2 ^ k + i)) fun i hi => h _ (by rw [Nat.pow_succ]; omega)]

/-- The parallel root equals the spec root. -/
theorem fastRoot_eq (H : α → α → α) (z : α) (k s : Nat) (leaves : List α) :
    fastRoot H z k s leaves.toArray = specRoot H z (k + s) leaves := by
  have hp : 0 < 2 ^ s := Nat.two_pow_pos s
  rw [fastRoot, rootSeq_eq, specRoot, specRoot, tree_split]
  congr 1; funext j
  simp only [List.map_map, List.getD_eq_getElem?_getD, List.getElem?_map, List.size_toArray]
  by_cases hj : j < (leaves.length + 2 ^ s - 1) / 2 ^ s
  · rw [List.getElem?_range hj]
    simp only [Option.map_some, Option.getD_some, Function.comp, Task.spawn, rootSeq_eq, specRoot]
    refine tree_congr H s _ _ fun t ht => ?_
    simp [List.getElem?_drop, ht]
  · rw [List.getElem?_eq_none (by simpa using hj)]
    simp only [Option.map_none, Option.getD_none, ← tree_const]
    refine tree_congr H s _ _ fun t _ => ?_
    have h1 : (leaves.length + 2 ^ s - 1) < (j + 1) * 2 ^ s :=
      (Nat.div_lt_iff_lt_mul hp).1 (by omega)
    rw [Nat.add_mul] at h1
    rw [List.getElem?_eq_none (by omega)]; rfl

end TornadoCheck
