/-! Nullifiers: distinctness check and the counting argument. -/
namespace TornadoCheck

/-! ## Distinctness -/

def strictInc : List Nat → Bool
  | a :: b :: t => a < b && strictInc (b :: t)
  | _ => true

/-- Sort, then compare neighbours. -/
def nodupFast (l : List Nat) : Bool := strictInc (l.mergeSort (· ≤ ·))

theorem strictInc_iff : ∀ l, strictInc l = true ↔ l.Pairwise (· < ·)
  | [] => by simp [strictInc]
  | [a] => by simp [strictInc]
  | a :: b :: t => by
      rw [strictInc, Bool.and_eq_true, strictInc_iff (b :: t), List.pairwise_cons (a := a)]
      simp only [decide_eq_true_eq]
      refine ⟨fun ⟨h, p⟩ => ⟨fun x hx => ?_, p⟩, fun ⟨h, p⟩ => ⟨h b (by simp), p⟩⟩
      rcases List.mem_cons.1 hx with rfl | hx
      · exact h
      · exact Nat.lt_trans h ((List.pairwise_cons.1 p).1 x hx)

/-- The check is sound and complete. -/
theorem nodupFast_iff (l : List Nat) : nodupFast l = true ↔ l.Nodup := by
  rw [nodupFast, strictInc_iff, ← (List.mergeSort_perm l (· ≤ ·)).nodup_iff]
  refine ⟨fun h => h.imp fun h => Nat.ne_of_lt h, fun h => ?_⟩
  have hs := List.pairwise_mergeSort (le := fun a b : Nat => decide (a ≤ b))
    (by simp; omega) (by simp; omega) l
  exact (hs.and h).imp fun ⟨a, b⟩ => by simp at a; omega

/-! ## Counting -/

/-- The number `e` of SPEC.md rule 4: balance minus what `n` deposits and `w` withdrawals leave. -/
def surplus (balance n w d : Nat) : Int := balance - ((n : Int) - w) * d

theorem surplus_eq {balance n w wTrue d g : Nat}
    (hb : (balance : Int) = ((n : Int) - wTrue) * d + g) :
    surplus balance n w d = g - ((wTrue : Int) - w) * d := by
  rw [surplus, hb, Int.sub_mul, Int.sub_mul, Int.sub_mul]; omega

variable {β : Type}

theorem perm_of_subset_length {found spent : List β} (hf : found.Nodup)
    (hsub : ∀ x ∈ found, x ∈ spent) (hlen : spent.length ≤ found.length) : found.Perm spent := by
  classical
  induction found generalizing spent with
  | nil => simp at hlen; simp [hlen]
  | cons a t ih =>
    obtain ⟨ha, ht⟩ := List.nodup_cons.1 hf
    have hmem := hsub a (by simp)
    refine .trans (.cons a (ih ht (fun x hx => ?_) ?_)) (List.perm_cons_erase hmem).symm
    · exact (List.mem_erase_of_ne fun h : x = a => ha (h ▸ hx)).2 (hsub x (by simp [hx]))
    · rw [List.length_erase_of_mem hmem]; simp at hlen; omega

/-- `0 ≤ e` and a donated amount below one denomination: nothing is missing. -/
theorem nullifiers_complete {found spent : List β} {balance n d g : Nat}
    (hf : found.Nodup) (hsub : ∀ x ∈ found, x ∈ spent)
    (hb : (balance : Int) = ((n : Int) - spent.length) * d + g) (hg : g < d)
    (he : 0 ≤ surplus balance n found.length d) : found.Perm spent := by
  refine perm_of_subset_length hf hsub (Nat.le_of_not_lt fun hlt => ?_)
  rw [surplus_eq hb] at he
  have : (1 : Int) * d ≤ ((spent.length : Int) - found.length) * d :=
    Int.mul_le_mul_of_nonneg_right (by omega) (by omega)
  omega

/-- A negative `e` means some spent nullifier was not found. -/
theorem missing_of_negative {found spent : List β} {balance n d g : Nat}
    (hs : spent.Nodup)
    (hb : (balance : Int) = ((n : Int) - spent.length) * d + g)
    (he : surplus balance n found.length d < 0) : ∃ x ∈ spent, x ∉ found := by
  classical
  refine Classical.byContradiction fun h => ?_
  have hlen : spent.length ≤ found.length := hs.length_le_of_subset fun x hx =>
    Classical.byContradiction fun hx' => h ⟨x, hx, hx'⟩
  rw [surplus_eq hb] at he
  have : ((spent.length : Int) - found.length) * d ≤ 0 :=
    Int.mul_nonpos_of_nonpos_of_nonneg (by omega) (by omega)
  omega

/-- An `e` of a full denomination or more means someone donated at least that much. -/
theorem donated_of_large {found spent : List β} {balance n d g : Nat}
    (hf : found.Nodup) (hsub : ∀ x ∈ found, x ∈ spent)
    (hb : (balance : Int) = ((n : Int) - spent.length) * d + g)
    (he : (d : Int) ≤ surplus balance n found.length d) : d ≤ g := by
  have hlen := hf.length_le_of_subset hsub
  rw [surplus_eq hb] at he
  have : (0 : Int) ≤ ((spent.length : Int) - found.length) * d :=
    Int.mul_nonneg (by omega) (by omega)
  omega

/-- For every donation of `d` or more there is a history in which all of `0 ≤ e < d`, distinctness
and `isSpent` hold and yet withdrawals are missing: the count proves nothing. -/
theorem count_useless_of_donation (d g : Nat) (hd : 0 < d) (hg : d ≤ g) :
    ∃ (spent found : List Nat) (balance n : Nat),
      spent.Nodup ∧ found.Nodup ∧ (∀ x ∈ found, x ∈ spent) ∧ spent.length ≤ n ∧
      (balance : Int) = ((n : Int) - spent.length) * d + g ∧
      0 ≤ surplus balance n found.length d ∧ surplus balance n found.length d < d ∧
      ¬ found.Perm spent := by
  have hq : 0 < g / d := Nat.div_pos hg hd
  have hdm := Nat.div_add_mod g d
  have hr := Nat.mod_lt g hd
  refine ⟨List.range (g / d), [], g, g / d, List.nodup_range, .nil, by simp, by simp, by simp,
    ?_, ?_, fun h => ?_⟩
  · simp only [surplus, List.length_nil, Int.natCast_zero, Int.sub_zero, ← Int.natCast_mul,
      Nat.mul_comm (g / d) d]
    omega
  · simp only [surplus, List.length_nil, Int.natCast_zero, Int.sub_zero, ← Int.natCast_mul,
      Nat.mul_comm (g / d) d]
    omega
  · have := h.length_eq; simp at this; omega

/-- `e < d` alone (without `0 ≤ e`) is not enough even with no donation at all. -/
theorem lower_bound_needed (d : Nat) (hd : 0 < d) :
    ∃ (spent found : List Nat) (balance n : Nat),
      spent.Nodup ∧ found.Nodup ∧ (∀ x ∈ found, x ∈ spent) ∧
      (balance : Int) = ((n : Int) - spent.length) * d + (0 : Nat) ∧
      surplus balance n found.length d < d ∧ ¬ found.Perm spent :=
  ⟨[0], [], 0, 1, by simp, .nil, by simp, by simp, by simp [surplus]; omega,
    fun h => by simpa using h.length_eq⟩

end TornadoCheck
