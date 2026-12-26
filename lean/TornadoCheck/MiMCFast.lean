import TornadoCheck.MiMC
/-! MiMC on nine 29-bit limbs in `UInt64` registers (Montgomery form, R = 2^261), proven equal to `mimc`.
Big `Nat`s cost several heap allocations per multiplication; this version costs one. -/
namespace TornadoCheck

structure V where
  (x0 x1 x2 x3 x4 x5 x6 x7 x8 : UInt64)

namespace V

def val (v : V) : Nat :=
  v.x0.toNat + v.x1.toNat * 536870912 + v.x2.toNat * 288230376151711744 + v.x3.toNat * 154742504910672534362390528 + v.x4.toNat * 83076749736557242056487941267521536 + v.x5.toNat * 44601490397061246283071436545296723011960832 + v.x6.toNat * 23945242826029513411849172299223580994042798784118784 + v.x7.toNat * 12855504354071922204335696738729300820177623950262342682411008 + v.x8.toNat * 6901746346790563787434755862277025452451108972170386555162524223799296

/-- Every limb is below `B`. -/
def Lt (v : V) (B : Nat) : Prop :=
  v.x0.toNat < B ∧ v.x1.toNat < B ∧ v.x2.toNat < B ∧ v.x3.toNat < B ∧ v.x4.toNat < B ∧ v.x5.toNat < B ∧ v.x6.toNat < B ∧ v.x7.toNat < B ∧ v.x8.toNat < B

/-- One Montgomery step: `(t + a * b + d * e + q * P) / 2^29`, carries postponed. -/
@[inline] def step (t a d : V) (b e : UInt64) : V :=
  let u := t.x0 + a.x0 * b + d.x0 * e + 0 * 0 + 0
  let q := u * 268435455 % 536870912
  let c := (u + q * 268435457) / 536870912
  ⟨t.x1 + a.x1 * b + d.x1 * e + q * 521120927 + c,
   t.x2 + a.x2 * b + d.x2 * e + q * 240919632 + 0,
   t.x3 + a.x3 * b + d.x3 * e + q * 131109107 + 0,
   t.x4 + a.x4 * b + d.x4 * e + q * 361091715 + 0,
   t.x5 + a.x5 * b + d.x5 * e + q * 47923392 + 0,
   t.x6 + a.x6 * b + d.x6 * e + q * 10936641 + 0,
   t.x7 + a.x7 * b + d.x7 * e + q * 240920116 + 0,
   t.x8 + a.x8 * b + d.x8 * e + q * 3171406 + 0,
   0⟩

/-- Propagate carries. -/
@[inline] def norm (v : V) : V :=
  let c0 := v.x0
  let c1 := v.x1 + c0 / 536870912
  let c2 := v.x2 + c1 / 536870912
  let c3 := v.x3 + c2 / 536870912
  let c4 := v.x4 + c3 / 536870912
  let c5 := v.x5 + c4 / 536870912
  let c6 := v.x6 + c5 / 536870912
  let c7 := v.x7 + c6 / 536870912
  let c8 := v.x8 + c7 / 536870912
  ⟨c0 % 536870912, c1 % 536870912, c2 % 536870912, c3 % 536870912, c4 % 536870912, c5 % 536870912, c6 % 536870912, c7 % 536870912, c8⟩

@[inline] def add (a b : V) : V := norm ⟨a.x0 + b.x0, a.x1 + b.x1, a.x2 + b.x2, a.x3 + b.x3, a.x4 + b.x4, a.x5 + b.x5, a.x6 + b.x6, a.x7 + b.x7, a.x8 + b.x8⟩

@[inline] def zero : V := ⟨0, 0, 0, 0, 0, 0, 0, 0, 0⟩

/-- `(a * b + d * R) / R` modulo `P`, for `R = 2^261`; the literals are the limbs of `R % P`. -/
@[inline] def mulAdd (a b d : V) : V :=
  let t := step zero a d b.x0 268435287
  let t := step t a d b.x1 514263732
  let t := step t a d b.x2 86771339
  let t := step t a d b.x3 391139145
  let t := step t a d b.x4 178784091
  let t := step t a d b.x5 490881230
  let t := step t a d b.x6 299191303
  let t := step t a d b.x7 86689704
  let t := step t a d b.x8 903222
  norm t

/-! ## Correctness -/

theorem limb_toNat {t a b d e q p c : UInt64} {T : Nat} (ht : t.toNat < T) (ha : a.toNat < 536870912)
    (hb : b.toNat < 536870912) (hd : d.toNat < 536870912) (he : e.toNat < 536870912) (hq : q.toNat < 536870912)
    (hp : p.toNat < 536870912) (hc : c.toNat < 2 ^ 36) (hT : T ≤ 2 ^ 63) :
    (t + a * b + d * e + q * p + c).toNat =
      t.toNat + a.toNat * b.toNat + d.toNat * e.toNat + q.toNat * p.toNat + c.toNat ∧
    (t + a * b + d * e + q * p + c).toNat < T + 3 * 2 ^ 58 + 2 ^ 36 := by
  have h1 : a.toNat * b.toNat ≤ 536870911 * 536870911 := Nat.mul_le_mul (by omega) (by omega)
  have h2 : d.toNat * e.toNat ≤ 536870911 * 536870911 := Nat.mul_le_mul (by omega) (by omega)
  have h3 : q.toNat * p.toNat ≤ 536870911 * 536870911 := Nat.mul_le_mul (by omega) (by omega)
  simp only [UInt64.toNat_add, UInt64.toNat_mul]
  omega

theorem step_spec {t a d : V} {b e : UInt64} {T : Nat} (ht : t.Lt T) (ha : a.Lt 536870912) (hd : d.Lt 536870912)
    (hb : b.toNat < 536870912) (he : e.toNat < 536870912) (hT : T ≤ 2 ^ 63) :
    (∃ q, q < 536870912 ∧ (step t a d b e).val * 536870912 = t.val + a.val * b.toNat + d.val * e.toNat + q * P) ∧
    (step t a d b e).Lt (T + 3 * 2 ^ 58 + 2 ^ 36) := by
  obtain ⟨t0, t1, t2, t3, t4, t5, t6, t7, t8⟩ := ht
  obtain ⟨a0, a1, a2, a3, a4, a5, a6, a7, a8⟩ := ha
  obtain ⟨d0, d1, d2, d3, d4, d5, d6, d7, d8⟩ := hd
  have hu := limb_toNat t0 a0 hb d0 he (q := 0) (p := 0) (c := 0) (by decide) (by decide) (by decide) (by omega)
  simp only [step]
  generalize hu' : t.x0 + a.x0 * b + d.x0 * e + 0 * 0 + 0 = u at hu ⊢
  have hq : (u * 268435455 % 536870912).toNat = u.toNat * 268435455 % 536870912 := by
    simp only [UInt64.toNat_mod, UInt64.toNat_mul, UInt64.reduceToNat]; omega
  generalize u * 268435455 % 536870912 = q at hq ⊢
  have hq' : q.toNat < 536870912 := by omega
  have hc : ((u + q * 268435457) / 536870912).toNat = (u.toNat + q.toNat * 268435457) / 536870912 := by
    simp only [UInt64.toNat_div, UInt64.toNat_add, UInt64.toNat_mul, UInt64.reduceToNat]; omega
  generalize (u + q * 268435457) / 536870912 = c at hc ⊢
  have hc' : c.toNat < 2 ^ 36 := by omega
  have hz : (0 : UInt64).toNat < 2 ^ 36 := by decide
  have l1 := limb_toNat (p := 521120927) t1 a1 hb d1 he hq' (by decide) hc' (by omega)
  have l2 := limb_toNat (p := 240919632) t2 a2 hb d2 he hq' (by decide) hz (by omega)
  have l3 := limb_toNat (p := 131109107) t3 a3 hb d3 he hq' (by decide) hz (by omega)
  have l4 := limb_toNat (p := 361091715) t4 a4 hb d4 he hq' (by decide) hz (by omega)
  have l5 := limb_toNat (p := 47923392) t5 a5 hb d5 he hq' (by decide) hz (by omega)
  have l6 := limb_toNat (p := 10936641) t6 a6 hb d6 he hq' (by decide) hz (by omega)
  have l7 := limb_toNat (p := 240920116) t7 a7 hb d7 he hq' (by decide) hz (by omega)
  have l8 := limb_toNat (p := 3171406) t8 a8 hb d8 he hq' (by decide) hz (by omega)
  refine ⟨⟨q.toNat, hq', ?_⟩, l1.2, l2.2, l3.2, l4.2, l5.2, l6.2, l7.2, l8.2, by simp only [UInt64.reduceToNat]; omega⟩
  simp only [val, l1.1, l2.1, l3.1, l4.1, l5.1, l6.1, l7.1, l8.1, UInt64.reduceToNat, Nat.add_mul, Nat.mul_right_comm _ _ b.toNat,
    Nat.mul_right_comm _ _ e.toNat, P]
  have hu0 := hu.1
  simp only [UInt64.reduceToNat] at hu0
  omega

theorem norm_spec {v : V} (hv : v.Lt (2 ^ 63)) (h : v.val < 2 ^ 261) :
    v.norm.val = v.val ∧ v.norm.Lt 536870912 := by
  obtain ⟨h0, h1, h2, h3, h4, h5, h6, h7, h8⟩ := hv
  simp only [val] at h
  simp only [norm, val, Lt]
  generalize v.x0 = c0 at *
  have e1 : (v.x1 + c0 / 536870912).toNat = v.x1.toNat + c0.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x1 + c0 / 536870912 = c1 at *
  have e2 : (v.x2 + c1 / 536870912).toNat = v.x2.toNat + c1.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x2 + c1 / 536870912 = c2 at *
  have e3 : (v.x3 + c2 / 536870912).toNat = v.x3.toNat + c2.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x3 + c2 / 536870912 = c3 at *
  have e4 : (v.x4 + c3 / 536870912).toNat = v.x4.toNat + c3.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x4 + c3 / 536870912 = c4 at *
  have e5 : (v.x5 + c4 / 536870912).toNat = v.x5.toNat + c4.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x5 + c4 / 536870912 = c5 at *
  have e6 : (v.x6 + c5 / 536870912).toNat = v.x6.toNat + c5.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x6 + c5 / 536870912 = c6 at *
  have e7 : (v.x7 + c6 / 536870912).toNat = v.x7.toNat + c6.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x7 + c6 / 536870912 = c7 at *
  have e8 : (v.x8 + c7 / 536870912).toNat = v.x8.toNat + c7.toNat / 536870912 := by
    simp only [UInt64.toNat_add, UInt64.toNat_div, UInt64.reduceToNat]; omega
  generalize v.x8 + c7 / 536870912 = c8 at *
  simp only [UInt64.toNat_mod, UInt64.reduceToNat]
  omega

theorem add_spec {a b : V} (ha : a.Lt 536870912) (hb : b.Lt 536870912) (h : a.val + b.val < 2 ^ 261) :
    (add a b).val = a.val + b.val ∧ (add a b).Lt 536870912 := by
  have hs : ∀ {x y : UInt64}, x.toNat < 536870912 → y.toNat < 536870912 → (x + y).toNat = x.toNat + y.toNat := by
    intro x y hx hy; rw [UInt64.toNat_add]; omega
  obtain ⟨a0, a1, a2, a3, a4, a5, a6, a7, a8⟩ := ha
  obtain ⟨b0, b1, b2, b3, b4, b5, b6, b7, b8⟩ := hb
  have hv : (V.mk (a.x0 + b.x0) (a.x1 + b.x1) (a.x2 + b.x2) (a.x3 + b.x3) (a.x4 + b.x4) (a.x5 + b.x5) (a.x6 + b.x6) (a.x7 + b.x7) (a.x8 + b.x8)).val = a.val + b.val := by
    simp only [val, hs a0 b0, hs a1 b1, hs a2 b2, hs a3 b3, hs a4 b4, hs a5 b5, hs a6 b6, hs a7 b7, hs a8 b8]; omega
  have := norm_spec (v := V.mk (a.x0 + b.x0) (a.x1 + b.x1) (a.x2 + b.x2) (a.x3 + b.x3) (a.x4 + b.x4) (a.x5 + b.x5) (a.x6 + b.x6) (a.x7 + b.x7) (a.x8 + b.x8))
    (by simp only [Lt, hs a0 b0, hs a1 b1, hs a2 b2, hs a3 b3, hs a4 b4, hs a5 b5, hs a6 b6, hs a7 b7, hs a8 b8]; omega) (by omega)
  rw [hv] at this
  exact this

/-- `R⁻¹ mod P`. -/
def Rinv : Nat := 12621995978310821098439775787269407929538163553607166694879879304580168517835

/-- The field element a limb vector stands for. -/
def get (v : V) : Nat := v.val * Rinv % P

/-- Normalised and below `3P`. -/
def Ok (v : V) : Prop := v.Lt 536870912 ∧ v.val < 3 * P

theorem get_mod (v : V) : v.get % P = v.get := Nat.mod_mod _ _

theorem zero_get : zero.get = 0 := by
  simp only [get, val, zero, UInt64.reduceToNat, Nat.zero_mul, Nat.zero_add, Nat.zero_mod]

theorem zero_ok : zero.Ok := by simp only [Ok, Lt, val, zero, P, UInt64.reduceToNat]; omega

theorem chain {w w' x acc K M M' : Nat} (h : w * M = acc) (hM : M' = M * K) (h' : w' * K = w + x) :
    w' * M' = acc + x * M := by
  rw [hM, Nat.mul_comm M, ← Nat.mul_assoc, h', Nat.add_mul, h]

/-- Nine steps together, with `mi = K^i`. -/
theorem telescope {a d p K b0 b1 b2 b3 b4 b5 b6 b7 b8 e0 e1 e2 e3 e4 e5 e6 e7 e8 q0 q1 q2 q3 q4 q5 q6 q7 q8 w0 w1 w2 w3 w4 w5 w6 w7 w8 : Nat}
    {m1 m2 m3 m4 m5 m6 m7 m8 m9 : Nat} (h0 : w0 * K = 0 + a * b0 + d * e0 + q0 * p) (hm1 : m1 = K)
    (h1 : w1 * K = w0 + a * b1 + d * e1 + q1 * p) (hm2 : m2 = m1 * K)
    (h2 : w2 * K = w1 + a * b2 + d * e2 + q2 * p) (hm3 : m3 = m2 * K)
    (h3 : w3 * K = w2 + a * b3 + d * e3 + q3 * p) (hm4 : m4 = m3 * K)
    (h4 : w4 * K = w3 + a * b4 + d * e4 + q4 * p) (hm5 : m5 = m4 * K)
    (h5 : w5 * K = w4 + a * b5 + d * e5 + q5 * p) (hm6 : m6 = m5 * K)
    (h6 : w6 * K = w5 + a * b6 + d * e6 + q6 * p) (hm7 : m7 = m6 * K)
    (h7 : w7 * K = w6 + a * b7 + d * e7 + q7 * p) (hm8 : m8 = m7 * K)
    (h8 : w8 * K = w7 + a * b8 + d * e8 + q8 * p) (hm9 : m9 = m8 * K) :
    w8 * m9 = a * (b0 + b1 * m1 + b2 * m2 + b3 * m3 + b4 * m4 + b5 * m5 + b6 * m6 + b7 * m7 + b8 * m8) +
      d * (e0 + e1 * m1 + e2 * m2 + e3 * m3 + e4 * m4 + e5 * m5 + e6 * m6 + e7 * m7 + e8 * m8) +
      (q0 + q1 * m1 + q2 * m2 + q3 * m3 + q4 * m4 + q5 * m5 + q6 * m6 + q7 * m7 + q8 * m8) * p := by
  have t0 : w0 * m1 = a * b0 + d * e0 + q0 * p := by rw [hm1, h0, Nat.zero_add]
  have t1 := chain t0 hm2 (h1.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t2 := chain t1 hm3 (h2.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t3 := chain t2 hm4 (h3.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t4 := chain t3 hm5 (h4.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t5 := chain t4 hm6 (h5.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t6 := chain t5 hm7 (h6.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t7 := chain t6 hm8 (h7.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  have t8 := chain t7 hm9 (h8.trans (by rw [Nat.add_assoc, Nat.add_assoc, ← Nat.add_assoc (a * _)]))
  rw [t8]
  simp only [Nat.mul_add, Nat.add_mul, Nat.mul_assoc, Nat.mul_comm p]
  ac_rfl

theorem mulAdd_spec {a b d : V} (ha : a.Lt 536870912) (hb : b.Lt 536870912) (hd : d.Lt 536870912)
    (va : a.val < 4 * P) (vb : b.val < 4 * P) (vd : d.val < 3 * P) :
    ((mulAdd a b d).Lt 536870912 ∧ (mulAdd a b d).val < 2 * P) ∧ (mulAdd a b d).get = (a.get * b.get + d.get) % P := by
  obtain ⟨b0, b1, b2, b3, b4, b5, b6, b7, b8⟩ := hb
  have z : zero.Lt 1 := by simp only [Lt, zero, UInt64.reduceToNat]; omega
  have zv : zero.val = 0 := by simp only [val, zero, UInt64.reduceToNat]
  rw [mulAdd]
  simp only
  obtain ⟨⟨q0, r0, s0⟩, k0⟩ := step_spec z ha hd b0 (e := 268435287) (by decide) (by decide)
  generalize step zero a d b.x0 268435287 = w0 at *
  obtain ⟨⟨q1, r1, s1⟩, k1⟩ := step_spec k0 ha hd b1 (e := 514263732) (by decide) (by decide)
  generalize step w0 a d b.x1 514263732 = w1 at *
  obtain ⟨⟨q2, r2, s2⟩, k2⟩ := step_spec k1 ha hd b2 (e := 86771339) (by decide) (by decide)
  generalize step w1 a d b.x2 86771339 = w2 at *
  obtain ⟨⟨q3, r3, s3⟩, k3⟩ := step_spec k2 ha hd b3 (e := 391139145) (by decide) (by decide)
  generalize step w2 a d b.x3 391139145 = w3 at *
  obtain ⟨⟨q4, r4, s4⟩, k4⟩ := step_spec k3 ha hd b4 (e := 178784091) (by decide) (by decide)
  generalize step w3 a d b.x4 178784091 = w4 at *
  obtain ⟨⟨q5, r5, s5⟩, k5⟩ := step_spec k4 ha hd b5 (e := 490881230) (by decide) (by decide)
  generalize step w4 a d b.x5 490881230 = w5 at *
  obtain ⟨⟨q6, r6, s6⟩, k6⟩ := step_spec k5 ha hd b6 (e := 299191303) (by decide) (by decide)
  generalize step w5 a d b.x6 299191303 = w6 at *
  obtain ⟨⟨q7, r7, s7⟩, k7⟩ := step_spec k6 ha hd b7 (e := 86689704) (by decide) (by decide)
  generalize step w6 a d b.x7 86689704 = w7 at *
  obtain ⟨⟨q8, r8, s8⟩, k8⟩ := step_spec k7 ha hd b8 (e := 903222) (by decide) (by decide)
  generalize step w7 a d b.x8 903222 = w8 at *
  simp only [UInt64.reduceToNat, zv] at s0 s1 s2 s3 s4 s5 s6 s7 s8
  have hw := telescope s0 rfl  s1 (m2 := 288230376151711744) (by decide) s2 (m3 := 154742504910672534362390528) (by decide) s3 (m4 := 83076749736557242056487941267521536) (by decide) s4 (m5 := 44601490397061246283071436545296723011960832) (by decide) s5 (m6 := 23945242826029513411849172299223580994042798784118784) (by decide) s6 (m7 := 12855504354071922204335696738729300820177623950262342682411008) (by decide) s7 (m8 := 6901746346790563787434755862277025452451108972170386555162524223799296) (by decide) s8 (m9 := 3705346855594118253554271520278013051304639509300498049262642688253220148477952) (by decide)
  have hR0 : 268435287 + 514263732 * 536870912 + 86771339 * 288230376151711744 + 391139145 * 154742504910672534362390528 + 178784091 * 83076749736557242056487941267521536 + 490881230 * 44601490397061246283071436545296723011960832 + 299191303 * 23945242826029513411849172299223580994042798784118784 + 86689704 * 12855504354071922204335696738729300820177623950262342682411008 + 903222 * 6901746346790563787434755862277025452451108972170386555162524223799296 = 6233810253280740994628949329533561339965925630188245177646180721908512718679 := by decide
  rw [hR0, ← val.eq_def b] at hw
  have hQ : q0 + q1 * 536870912 + q2 * 288230376151711744 + q3 * 154742504910672534362390528 + q4 * 83076749736557242056487941267521536 + q5 * 44601490397061246283071436545296723011960832 + q6 * 23945242826029513411849172299223580994042798784118784 + q7 * 12855504354071922204335696738729300820177623950262342682411008 + q8 * 6901746346790563787434755862277025452451108972170386555162524223799296 < 3705346855594118253554271520278013051304639509300498049262642688253220148477952 := by
    clear hw k0 k1 k2 k3 k4 k5 k6 k7 k8 va vb vd ha hd z b0 b1 b2 b3 b4 b5 b6 b7 b8 s0 s1 s2 s3 s4 s5 s6 s7 s8
    omega
  generalize q0 + q1 * 536870912 + q2 * 288230376151711744 + q3 * 154742504910672534362390528 + q4 * 83076749736557242056487941267521536 + q5 * 44601490397061246283071436545296723011960832 + q6 * 23945242826029513411849172299223580994042798784118784 + q7 * 12855504354071922204335696738729300820177623950262342682411008 + q8 * 6901746346790563787434755862277025452451108972170386555162524223799296 = Q at hw hQ
  clear s0 s1 s2 s3 s4 s5 s6 s7 s8
  have hab : a.val * b.val ≤ (4 * P) * (4 * P) := Nat.mul_le_mul (by omega) (by omega)
  have hlt : w8.val < 2 * P := by simp only [P] at hw va vb vd hab ⊢; omega
  obtain ⟨n1, n2⟩ := norm_spec (v := w8) (by simp only [Lt] at k8 ⊢; omega) (by simp only [P] at hlt; omega)
  refine ⟨⟨n2, by omega⟩, ?_⟩
  have hR : 3705346855594118253554271520278013051304639509300498049262642688253220148477952 * Rinv % P = 1 := by decide +kernel
  have hE : 6233810253280740994628949329533561339965925630188245177646180721908512718679 * Rinv % P = 1 := by decide +kernel
  have key : w8.val % P = (a.val * b.val * Rinv + d.val) % P := by
    calc w8.val % P = (w8.val * 3705346855594118253554271520278013051304639509300498049262642688253220148477952) * Rinv % P := by
          rw [Nat.mul_assoc, Nat.mul_mod, hR, Nat.mul_one, Nat.mod_mod]
      _ = (a.val * b.val * Rinv + d.val * (6233810253280740994628949329533561339965925630188245177646180721908512718679 * Rinv) + Q * Rinv * P) % P := by
          rw [hw, Nat.add_mul, Nat.add_mul, Nat.mul_assoc d.val, Nat.mul_right_comm Q]
      _ = (a.val * b.val * Rinv + d.val) % P := by
          rw [Nat.add_mul_mod_self_right, Nat.add_mod, Nat.mul_mod d.val, hE, Nat.mul_one, Nat.mod_mod,
            ← Nat.add_mod]
  rw [get, n1, Nat.mul_mod, key, ← Nat.mul_mod, get, get, get, Nat.add_mul, Nat.add_mod,
    show a.val * b.val * Rinv * Rinv = (a.val * Rinv) * (b.val * Rinv) by
      simp only [Nat.mul_assoc, Nat.mul_left_comm b.val], Nat.mul_mod (a.val * Rinv), ← Nat.add_mod, Nat.add_mod_mod]

/-- Limbs of `n * R mod P`. -/
def ofNat (n : Nat) : V :=
  let m := n * 3705346855594118253554271520278013051304639509300498049262642688253220148477952 % P
  ⟨UInt64.ofNat (m % 536870912), UInt64.ofNat (m / 536870912 % 536870912), UInt64.ofNat (m / 288230376151711744 % 536870912), UInt64.ofNat (m / 154742504910672534362390528 % 536870912), UInt64.ofNat (m / 83076749736557242056487941267521536 % 536870912), UInt64.ofNat (m / 44601490397061246283071436545296723011960832 % 536870912), UInt64.ofNat (m / 23945242826029513411849172299223580994042798784118784 % 536870912), UInt64.ofNat (m / 12855504354071922204335696738729300820177623950262342682411008 % 536870912), UInt64.ofNat (m / 6901746346790563787434755862277025452451108972170386555162524223799296 % 536870912)⟩

theorem ofNat_spec (n : Nat) : (ofNat n).Lt 536870912 ∧ (ofNat n).val < P ∧ (ofNat n).get = n % P := by
  have hP : 0 < P := by decide
  have hm := Nat.mod_lt (n * 3705346855594118253554271520278013051304639509300498049262642688253220148477952) hP
  have hs : ∀ x, (UInt64.ofNat (x % 536870912)).toNat = x % 536870912 := fun x => by
    rw [UInt64.toNat_ofNat']; omega
  have hv : (ofNat n).val = n * 3705346855594118253554271520278013051304639509300498049262642688253220148477952 % P := by
    simp only [val, ofNat, hs]
    generalize n * 3705346855594118253554271520278013051304639509300498049262642688253220148477952 % P = m at *
    simp only [P] at hm
    omega
  refine ⟨?_, by omega, ?_⟩
  · simp only [Lt, ofNat, hs]; omega
  · have hR : 3705346855594118253554271520278013051304639509300498049262642688253220148477952 * Rinv % P = 1 := by decide +kernel
    rw [get, hv, Nat.mul_mod, Nat.mod_mod, ← Nat.mul_mod, Nat.mul_assoc, Nat.mul_mod, hR, Nat.mul_one,
      Nat.mod_mod]

end V

/-! ## The rounds -/

attribute [local irreducible] V.mulAdd V.add V.ofNat V.zero

def pow5V (t d : V) : V :=
  let t2 := V.mulAdd t t V.zero
  V.mulAdd (V.mulAdd t2 t2 V.zero) t d

def roundsV : List V → V → V → V × V
  | [], xL, xR => (xL, pow5V xL xR)
  | c :: cs, xL, xR => roundsV cs (pow5V (V.add xL c) xR) xL

def roundConstantsV : List V := roundConstants.map V.ofNat

/-- `mimc` as it runs. -/
def mimcFast (l r : F) : F :=
  let (R, C) := roundsV roundConstantsV (V.ofNat l.val) V.zero
  let (R, _) := roundsV roundConstantsV (V.add R (V.ofNat r.val)) C
  ⟨R.get, Nat.mod_lt _ (by decide)⟩

theorem pow5_eq (n : Nat) : pow5 n = n * n % P * (n * n % P) % P * n := rfl

theorem pow5V_spec {t d : V} (ht : t.Lt 536870912) (vt : t.val < 4 * P) (hd : d.Ok) :
    ((pow5V t d).Lt 536870912 ∧ (pow5V t d).val < 2 * P) ∧ (pow5V t d).get = (d.get + pow5 t.get) % P := by
  obtain ⟨o2, g2⟩ := V.mulAdd_spec ht ht V.zero_ok.1 vt vt V.zero_ok.2
  obtain ⟨o4, g4⟩ := V.mulAdd_spec o2.1 o2.1 V.zero_ok.1 (by have := o2.2; omega) (by have := o2.2; omega) V.zero_ok.2
  obtain ⟨o5, g5⟩ := V.mulAdd_spec o4.1 ht hd.1 (by have := o4.2; omega) vt hd.2
  refine ⟨o5, ?_⟩
  rw [pow5V, g5, g4, g2, V.zero_get, Nat.add_comm d.get, pow5_eq, Nat.add_zero]
  generalize t.get = n
  generalize d.get = m
  generalize P = p
  rw [Nat.add_zero]

/-- Agreement of a limb vector with a number modulo `P`. -/
theorem add_get {a b : V} (h : (V.add a b).val = a.val + b.val) :
    (V.add a b).get = (a.get + b.get) % P := by
  rw [V.get, h, Nat.add_mul, Nat.add_mod]; simp only [V.get]

theorem pow5_mod (n : Nat) : pow5 (n % P) % P = pow5 n % P := by
  rw [pow5_eq, pow5_eq]
  generalize P = p
  simp only [Nat.mul_mod_mod, Nat.mod_mul_mod]

theorem round_mod (r x c : Nat) : (r + pow5 ((x + c % P) % P)) % P = (r + pow5 (x + c)) % P := by
  rw [← Nat.add_mod_mod, Nat.add_mod_mod x, pow5_mod, Nat.add_mod_mod]

theorem rounds_cons (c cs a b) : rounds (c :: cs) a b = rounds cs ((b + pow5 (a + c)) % P) a := rfl

theorem roundsV_cons (c cs a b) : roundsV (c :: cs) a b = roundsV cs (pow5V (V.add a c) b) a := rfl

attribute [local irreducible] pow5V pow5 V.get V.val

theorem roundsV_spec : ∀ (cs : List Nat) (xL xR : V), xL.Ok → xR.Ok →
    (roundsV (cs.map V.ofNat) xL xR).1.Lt 536870912 ∧ (roundsV (cs.map V.ofNat) xL xR).2.Ok ∧
    (xL.val < 2 * P → (roundsV (cs.map V.ofNat) xL xR).1.val < 2 * P) ∧
    (roundsV (cs.map V.ofNat) xL xR).1.get = (rounds cs xL.get xR.get).1 ∧
    (roundsV (cs.map V.ofNat) xL xR).2.get = (rounds cs xL.get xR.get).2
  | [], xL, xR, hL, hR => by
      have := pow5V_spec hL.1 (by have := hL.2; omega) hR
      simp only [List.map_nil, roundsV, rounds]
      exact ⟨hL.1, ⟨this.1.1, by have := this.1.2; omega⟩, id, trivial, this.2⟩
  | c :: cs, xL, xR, hL, hR => by
      obtain ⟨c1, c2, c3⟩ := V.ofNat_spec c
      have hb : xL.val + (V.ofNat c).val < 4 * P := by have := hL.2; omega
      obtain ⟨a1, a2⟩ := V.add_spec hL.1 c1 (by simp only [P] at hb; omega)
      obtain ⟨p1, p2⟩ := pow5V_spec a2 (by omega) hR
      obtain ⟨i1, i2, i3, i4, i5⟩ := roundsV_spec cs _ xL ⟨p1.1, by have := p1.2; omega⟩ hL
      have e : (pow5V (V.add xL (V.ofNat c)) xR).get = (xR.get + pow5 (xL.get + c)) % P := by
        rw [p2, add_get a1, c3]; exact round_mod _ _ _
      rw [e] at i4 i5
      rw [List.map_cons, roundsV_cons, rounds_cons]
      exact ⟨i1, i2, fun _ => i3 p1.2, i4, i5⟩

theorem mimcFast_eq : mimcFast = mimc := by
  funext l r
  obtain ⟨l1, l2, l3⟩ := V.ofNat_spec l.val
  obtain ⟨r1, r2, r3⟩ := V.ofNat_spec r.val
  obtain ⟨a1, a2, a3, a4, a5⟩ := roundsV_spec roundConstants _ _ ⟨l1, by omega⟩ V.zero_ok
  have a3 := a3 (by omega)
  rw [l3, Nat.mod_eq_of_lt l.isLt, V.zero_get] at a4 a5
  obtain ⟨b1, b2⟩ := V.add_spec a1 r1 (by simp only [P] at a3 r2; omega)
  obtain ⟨_, _, _, b4, _⟩ := roundsV_spec roundConstants _ _ ⟨b2, by omega⟩ a2
  apply Fin.ext
  simp only [mimcFast, mimc, mimcSponge, roundConstantsV]
  refine (V.get_mod _).symm.trans ?_
  rw [b4, add_get b1, r3, a4, a5, Nat.mod_eq_of_lt r.isLt]

end TornadoCheck
