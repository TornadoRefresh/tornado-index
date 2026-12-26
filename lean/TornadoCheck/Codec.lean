/-! The core segment format of SPEC.md: a specification encoder and a proven strict decoder. -/
namespace TornadoCheck

variable {α β : Type}

/-- The bytes `l` stand in `b` at offset `o`. -/
def At (b : ByteArray) (o : Nat) (l : List UInt8) : Prop :=
  ∀ i, i < l.length → b.data[o + i]? = l[i]?

theorem At.append {b o l₁ l₂} : At b o (l₁ ++ l₂) ↔ At b o l₁ ∧ At b (o + l₁.length) l₂ := by
  constructor
  · refine fun h => ⟨fun i hi => ?_, fun i hi => ?_⟩
    · rw [h i (by simp; omega), List.getElem?_append_left hi]
    · rw [Nat.add_assoc, h _ (by simp; omega), List.getElem?_append_right (by omega)]; congr 1; omega
  · intro ⟨h1, h2⟩ i hi
    by_cases hl : i < l₁.length
    · rw [h1 i hl, List.getElem?_append_left hl]
    · have := h2 (i - l₁.length) (by simp at hi; omega)
      rw [List.getElem?_append_right (by omega), ← this]; congr 1; omega

theorem At.nil {b o} : At b o [] := fun _ h => absurd h (by simp)

/-- A format: specification encoder, decoder at an offset, valid values. -/
structure Codec (α : Type) where
  enc : α → List UInt8
  dec : ByteArray → Nat → Option (α × Nat)
  ok : α → Prop
  sound : ∀ {b o x o'}, dec b o = some (x, o') → ok x ∧ o' = o + (enc x).length ∧ At b o (enc x)
  complete : ∀ {b o x}, ok x → At b o (enc x) → dec b o = some (x, o + (enc x).length)

/-! ## Big-endian integers -/

/-- `w` bytes, most significant first. -/
def beBytes : Nat → Nat → List UInt8
  | 0, _ => []
  | w + 1, n => beBytes w (n / 256) ++ [UInt8.ofNat n]

def rd (b : ByteArray) (o : Nat) : Nat → Nat → Nat
  | 0, acc => acc
  | w + 1, acc => rd b (o + 1) w (acc * 256 + (b.get! o).toNat)

theorem beBytes_length : ∀ w n, (beBytes w n).length = w
  | 0, _ => rfl
  | w + 1, n => by simp [beBytes, beBytes_length w]

theorem beBytes_cons : ∀ w n, beBytes (w + 1) n = UInt8.ofNat (n / 256 ^ w) :: beBytes w n
  | 0, n => by simp [beBytes]
  | w + 1, n => by
      rw [beBytes, beBytes_cons w, beBytes, Nat.div_div_eq_div_mul, Nat.pow_succ, Nat.mul_comm 256]; rfl

theorem beBytes_mod : ∀ w n, beBytes w (n % 256 ^ w) = beBytes w n
  | 0, n => rfl
  | w + 1, n => by
      rw [beBytes, beBytes, Nat.pow_succ, Nat.mul_comm, Nat.mod_mul_right_div_self, beBytes_mod w]
      congr 2
      apply UInt8.toNat_inj.1
      simp [UInt8.toNat_ofNat', Nat.mod_mul_right_mod]

theorem get!_eq (b : ByteArray) (o : Nat) : b.get! o = (b.data[o]?).getD default := by
  cases b; simp [ByteArray.get!, Array.getElem!_eq_getD]

theorem rd_enc (b : ByteArray) : ∀ w o acc, o + w ≤ b.size →
    ∃ n, n < 256 ^ w ∧ rd b o w acc = acc * 256 ^ w + n ∧ At b o (beBytes w n)
  | 0, o, acc, _ => ⟨0, by simp, by simp [rd], At.nil⟩
  | w + 1, o, acc, h => by
      obtain ⟨n, hn, hr, ha⟩ := rd_enc b w (o + 1) (acc * 256 + (b.get! o).toNat) (by omega)
      have hp : 0 < 256 ^ w := Nat.pow_pos (by omega)
      have hx := (b.get! o).toNat_lt
      refine ⟨(b.get! o).toNat * 256 ^ w + n, ?_, ?_, ?_⟩
      · have := Nat.mul_le_mul_right (256 ^ w) (show (b.get! o).toNat + 1 ≤ 256 by omega)
        rw [Nat.pow_succ]; rw [Nat.add_mul] at this; omega
      · rw [rd, hr, Nat.pow_succ, Nat.add_mul, Nat.mul_assoc, Nat.mul_comm 256]; omega
      · have hd : ((b.get! o).toNat * 256 ^ w + n) / 256 ^ w = (b.get! o).toNat := by
          rw [Nat.mul_comm, Nat.mul_add_div hp, Nat.div_eq_of_lt hn]; rfl
        have hm : beBytes w ((b.get! o).toNat * 256 ^ w + n) = beBytes w n := by
          rw [← beBytes_mod, Nat.mul_comm, Nat.mul_add_mod, beBytes_mod]
        rw [beBytes_cons, hd, hm]
        refine (At.append (l₁ := [_])).2 ⟨fun i hi => ?_, ha⟩
        have hi : i = 0 := by simpa using hi
        have ho : o < b.data.size := by have : b.data.size = b.size := rfl; omega
        subst hi
        simp only [get!_eq, Array.getElem?_eq_getElem ho]
        simp

theorem beBytes_inj : ∀ w {m n}, m < 256 ^ w → n < 256 ^ w → beBytes w m = beBytes w n → m = n
  | 0, m, n, hm, hn, _ => by simp at hm hn; omega
  | w + 1, m, n, hm, hn, h => by
      obtain ⟨h1, h2⟩ := List.append_inj' h rfl
      rw [Nat.pow_succ] at hm hn
      have := beBytes_inj w (Nat.div_lt_of_lt_mul (by omega)) (Nat.div_lt_of_lt_mul (by omega)) h1
      have h2 := congrArg UInt8.toNat (List.cons.inj h2).1
      simp [UInt8.toNat_ofNat'] at h2
      omega

theorem At.eq {b o l₁ l₂} (h1 : At b o l₁) (h2 : At b o l₂) (h : l₁.length = l₂.length) : l₁ = l₂ :=
  List.ext_getElem? fun i => by
    by_cases hi : i < l₁.length
    · rw [← h1 i hi, h2 i (h ▸ hi)]
    · rw [List.getElem?_eq_none (by omega), List.getElem?_eq_none (by omega)]

theorem At.le {b o l} (h : At b o l) (hl : l ≠ []) : o + l.length ≤ b.size := by
  have hp : 0 < l.length := List.length_pos_iff.2 hl
  have := h (l.length - 1) (by omega)
  rw [List.getElem?_eq_getElem (by omega)] at this
  have := (Array.getElem?_eq_some_iff.1 this).1
  have : b.data.size = b.size := rfl
  omega

theorem rd_acc (b : ByteArray) : ∀ w o acc, rd b o w acc = acc * 256 ^ w + rd b o w 0
  | 0, o, acc => by simp [rd]
  | w + 1, o, acc => by
      rw [rd, rd, rd_acc b w, rd_acc b w _ (0 * 256 + _), Nat.pow_succ, Nat.zero_mul, Nat.zero_add,
        Nat.add_mul, Nat.mul_assoc, Nat.mul_comm 256, Nat.add_assoc]

theorem rd_add (b : ByteArray) : ∀ m n o acc, rd b o (m + n) acc = rd b (o + m) n (rd b o m acc)
  | 0, n, o, acc => by simp [rd]
  | m + 1, n, o, acc => by
      rw [show m + 1 + n = m + n + 1 by omega, rd, rd, rd_add b m, show o + 1 + m = o + (m + 1) by omega]

/-- `rd` in pieces of seven bytes, which stay unboxed; 32-byte words read this way are much faster. -/
def rdWord (b : ByteArray) (o w : Nat) : Nat :=
  if w = 32 then
    (((rd b o 4 0 * 256 ^ 7 + rd b (o + 4) 7 0) * 256 ^ 7 + rd b (o + 11) 7 0) * 256 ^ 7 +
      rd b (o + 18) 7 0) * 256 ^ 7 + rd b (o + 25) 7 0
  else rd b o w 0

theorem rdWord_eq (b : ByteArray) (o w : Nat) : rdWord b o w = rd b o w 0 := by
  unfold rdWord
  split
  · rename_i h
    subst h
    rw [show 32 = 4 + 7 + 7 + 7 + 7 from rfl, rd_add, rd_add, rd_add, rd_add, ← rd_acc, ← rd_acc, ← rd_acc, ← rd_acc]
  · rfl

/-- Unsigned integer of `w + 1` bytes. -/
def be (w : Nat) : Codec Nat where
  enc := beBytes (w + 1)
  dec b o := if o + (w + 1) ≤ b.size then some (rdWord b o (w + 1), o + (w + 1)) else none
  ok n := n < 256 ^ (w + 1)
  sound {b o x o'} h := by
    split at h
    · obtain ⟨n, hn, hr, ha⟩ := rd_enc b (w + 1) o 0 ‹_›
      simp only [Option.some.injEq, Prod.mk.injEq, rdWord_eq, hr, Nat.zero_mul, Nat.zero_add] at h
      obtain ⟨rfl, rfl⟩ := h
      exact ⟨hn, by rw [beBytes_length], ha⟩
    · cases h
  complete {b o x} hx ha := by
    have hl := ha.le (by simp [beBytes])
    rw [beBytes_length] at hl
    obtain ⟨n, hn, hr, ha'⟩ := rd_enc b (w + 1) o 0 hl
    have := beBytes_inj _ hx hn (ha.eq ha' (by simp [beBytes_length]))
    simp [hl, rdWord_eq, hr, this, beBytes_length]

/-! ## Combinators -/

/-- Fixed bytes. -/
def magic (m : List UInt8) : Codec Unit where
  enc _ := m
  dec b o := if (List.range m.length).all (fun i => b.data[o + i]? == m[i]?) then some ((), o + m.length) else none
  ok _ := True
  sound {b o x o'} h := by
    split at h
    · cases h
      refine ⟨trivial, rfl, fun i hi => ?_⟩
      have := List.all_eq_true.1 ‹_› i (List.mem_range.2 hi)
      simpa using this
    · cases h
  complete {b o x} _ ha := by
    rw [ite_eq_left]
    exact List.all_eq_true.2 fun i hi => by simpa using ha i (List.mem_range.1 hi)

/-- One format after another; the second may depend on the first value. -/
def Codec.seq (c : Codec α) (d : α → Codec β) : Codec (α × β) where
  enc x := c.enc x.1 ++ (d x.1).enc x.2
  dec b o := match c.dec b o with
    | none => none
    | some (x, o) => match (d x).dec b o with
      | none => none
      | some (y, o) => some ((x, y), o)
  ok x := c.ok x.1 ∧ (d x.1).ok x.2
  sound {b o x o'} h := by
    split at h
    · cases h
    · rename_i x1 o1 h1
      split at h
      · cases h
      · rename_i y o2 h2
        cases h
        obtain ⟨a1, rfl, c1⟩ := c.sound h1
        obtain ⟨a2, rfl, c2⟩ := (d x1).sound h2
        exact ⟨⟨a1, a2⟩, by simp [Nat.add_assoc], At.append.2 ⟨c1, c2⟩⟩
  complete {b o x} hx ha := by
    obtain ⟨h1, h2⟩ := At.append.1 ha
    simp [c.complete hx.1 h1, (d x.1).complete hx.2 h2, Nat.add_assoc]

def decN (c : Codec α) (b : ByteArray) : Nat → Nat → List α → Option (List α × Nat)
  | 0, o, acc => some (acc.reverse, o)
  | n + 1, o, acc => match c.dec b o with
    | none => none
    | some (x, o) => decN c b n o (x :: acc)

theorem decN_sound (c : Codec α) (b : ByteArray) : ∀ n o acc l o', decN c b n o acc = some (l, o') →
    ∃ xs, l = acc.reverse ++ xs ∧ xs.length = n ∧ (∀ x ∈ xs, c.ok x) ∧
      o' = o + (xs.flatMap c.enc).length ∧ At b o (xs.flatMap c.enc)
  | 0, o, acc, l, o', h => by cases h; exact ⟨[], by simp, rfl, by simp, rfl, At.nil⟩
  | n + 1, o, acc, l, o', h => by
      rw [decN] at h
      split at h
      · cases h
      · rename_i x o1 h1
        obtain ⟨a, rfl, c1⟩ := c.sound h1
        obtain ⟨xs, rfl, h2, h3, h4, h5⟩ := decN_sound c b n _ _ _ _ h
        refine ⟨x :: xs, by simp, by simp [h2], fun y hy => ?_, ?_, ?_⟩
        · rcases List.mem_cons.1 hy with rfl | hy
          · exact a
          · exact h3 y hy
        · simp only [List.flatMap_cons, List.length_append]; omega
        · rw [List.flatMap_cons]; exact At.append.2 ⟨c1, h5⟩

theorem decN_complete (c : Codec α) (b : ByteArray) : ∀ xs o acc, (∀ x ∈ xs, c.ok x) →
    At b o (xs.flatMap c.enc) →
    decN c b xs.length o acc = some (acc.reverse ++ xs, o + (xs.flatMap c.enc).length)
  | [], o, acc, _, _ => by simp [decN]
  | x :: xs, o, acc, h, ha => by
      rw [List.flatMap_cons] at ha
      obtain ⟨h1, h2⟩ := At.append.1 ha
      rw [List.length_cons, decN, c.complete (h x (by simp)) h1]
      simp only
      rw [decN_complete c b xs _ _ (fun y hy => h y (by simp [hy])) h2]
      simp [Nat.add_assoc]

/-- Exactly `n` items. -/
def vec (c : Codec α) (n : Nat) : Codec (List α) where
  enc xs := xs.flatMap c.enc
  dec b o := decN c b n o []
  ok xs := xs.length = n ∧ ∀ x ∈ xs, c.ok x
  sound h := by
    obtain ⟨xs, rfl, h2, h3, h4, h5⟩ := decN_sound c _ _ _ _ _ _ h
    exact ⟨⟨h2, h3⟩, h4, h5⟩
  complete hx ha := by
    rw [← hx.1, decN_complete c _ _ _ _ hx.2 ha]; rfl

/-- Change of representation. -/
def Codec.iso (c : Codec α) (f : α → β) (g : β → α) (fg : ∀ y, f (g y) = y) (gf : ∀ x, g (f x) = x) :
    Codec β where
  enc y := c.enc (g y)
  dec b o := match c.dec b o with
    | none => none
    | some (x, o) => some (f x, o)
  ok y := c.ok (g y)
  sound {b o x o'} h := by
    split at h
    · cases h
    · rename_i h1
      cases h
      simpa [gf] using c.sound h1
  complete {b o x} hx ha := by simp [c.complete hx ha, fg]

/-- One array per entry of `ns`, with the given lengths. -/
def vecs (c : Codec α) : List Nat → Codec (List (List α))
  | [] => { enc := fun _ => [], dec := fun _ o => some ([], o), ok := fun x => x = []
            sound := fun h => by cases h; exact ⟨rfl, rfl, At.nil⟩
            complete := fun h _ => by subst h; rfl }
  | n :: ns => { enc := fun x => (x.headD []).flatMap c.enc ++ (vecs c ns).enc x.tail
                 dec := fun b o => match ((vec c n).seq fun _ => vecs c ns).dec b o with
                   | none => none
                   | some ((x, xs), o) => some (x :: xs, o)
                 ok := fun x => x ≠ [] ∧ (vec c n).ok (x.headD []) ∧ (vecs c ns).ok x.tail
                 sound := fun {b o x o'} h => by
                   split at h
                   · cases h
                   · rename_i h1
                     cases h
                     obtain ⟨a, b, c⟩ := Codec.sound _ h1
                     exact ⟨⟨by simp, a⟩, b, c⟩
                 complete := fun {b o x} h ha => by
                   obtain ⟨h0, h1⟩ := h
                   cases x with
                   | nil => exact absurd rfl h0
                   | cons x xs =>
                     rw [((vec c n).seq fun _ => vecs c ns).complete (x := (x, xs)) h1 ha]; rfl }

theorem vecs_ok (c : Codec α) : ∀ ns xs, xs.map List.length = ns → (∀ l ∈ xs, ∀ x ∈ l, c.ok x) →
    (vecs c ns).ok xs
  | _, [], rfl, _ => rfl
  | _, x :: xs, rfl, h =>
      ⟨by simp, ⟨rfl, h x (by simp)⟩, vecs_ok c _ xs rfl fun l hl => h l (by simp [hl])⟩

theorem vecs_enc (c : Codec α) : ∀ ns xs, xs.length = ns.length →
    (vecs c ns).enc xs = xs.flatMap (·.flatMap c.enc)
  | [], [], _ => rfl
  | n :: ns, x :: xs, h => by
      have := vecs_enc c ns xs (by simpa using h)
      simp [vecs, this]

/-! ## Core segments -/

structure Counts where
  firstLeaf : Nat
  nDeposits : Nat
  nWithdrawals : Nat

structure Segment where
  chainId : Nat
  fromBlock : Nat
  toBlock : Nat
  counts : List Counts
  /-- per pool, in leaf order -/
  commitments : List (List Nat)
  /-- per pool, in event order -/
  nullifiers : List (List Nat)

def u32 : Codec Nat := be 3
def b32 : Codec Nat := be 31

def countsCodec : Codec Counts :=
  (u32.seq fun _ => u32.seq fun _ => u32).iso (fun x => ⟨x.1, x.2.1, x.2.2⟩)
    (fun c => (c.firstLeaf, c.nDeposits, c.nWithdrawals)) (fun _ => rfl) (fun _ => rfl)

/-- ASCII "TCIDXC01". -/
def coreMagic : List UInt8 := [0x54, 0x43, 0x49, 0x44, 0x58, 0x43, 0x30, 0x31]

/-- The number of entries, then the entries. -/
def countTable : Codec (List Counts) where
  enc cs := u32.enc cs.length ++ cs.flatMap countsCodec.enc
  dec b o := match (u32.seq fun n => vec countsCodec n).dec b o with
    | none => none
    | some ((_, cs), o) => some (cs, o)
  ok cs := cs.length < 2 ^ 32 ∧ ∀ c ∈ cs, countsCodec.ok c
  sound {b o x o'} h := by
    split at h
    · cases h
    · rename_i h1
      cases h
      obtain ⟨⟨a1, a2, a3⟩, b, c⟩ := Codec.sound _ h1
      simp only at a1 a2 a3
      subst a2
      exact ⟨⟨a1, a3⟩, b, c⟩
  complete {b o x} h ha := by
    rw [(u32.seq fun n => vec countsCodec n).complete (x := (x.length, x)) ⟨h.1, rfl, h.2⟩ ha]; rfl

/-- The whole file, field by field as in SPEC.md. -/
def segmentCodec : Codec Segment :=
  ((magic coreMagic).seq fun _ => u32.seq fun _ => u32.seq fun _ => u32.seq fun _ =>
    countTable.seq fun cs => (vecs b32 (cs.map (·.nDeposits))).seq fun _ =>
      vecs b32 (cs.map (·.nWithdrawals))).iso
    (fun x => ⟨x.2.1, x.2.2.1, x.2.2.2.1, x.2.2.2.2.1, x.2.2.2.2.2.1, x.2.2.2.2.2.2⟩)
    (fun s => ((), s.chainId, s.fromBlock, s.toBlock, s.counts, s.commitments, s.nullifiers))
    (fun _ => rfl) (fun _ => rfl)

/-- Values that fit the format. -/
structure Segment.WF (s : Segment) : Prop where
  chainId : s.chainId < 2 ^ 32
  fromBlock : s.fromBlock < 2 ^ 32
  toBlock : s.toBlock < 2 ^ 32
  poolCount : s.counts.length < 2 ^ 32
  counts : ∀ c ∈ s.counts, c.firstLeaf < 2 ^ 32 ∧ c.nDeposits < 2 ^ 32 ∧ c.nWithdrawals < 2 ^ 32
  nDeposits : s.commitments.map List.length = s.counts.map (·.nDeposits)
  nWithdrawals : s.nullifiers.map List.length = s.counts.map (·.nWithdrawals)
  commitments : ∀ l ∈ s.commitments, ∀ x ∈ l, x < 2 ^ 256
  nullifiers : ∀ l ∈ s.nullifiers, ∀ x ∈ l, x < 2 ^ 256

def Segment.bytes (s : Segment) : List UInt8 :=
  coreMagic ++ beBytes 4 s.chainId ++ beBytes 4 s.fromBlock ++ beBytes 4 s.toBlock ++
  beBytes 4 s.counts.length ++
  s.counts.flatMap (fun c => beBytes 4 c.firstLeaf ++ beBytes 4 c.nDeposits ++ beBytes 4 c.nWithdrawals) ++
  s.commitments.flatMap (·.flatMap (beBytes 32)) ++
  s.nullifiers.flatMap (·.flatMap (beBytes 32))

/-- Specification encoder. -/
def encode (s : Segment) : ByteArray := ⟨s.bytes.toArray⟩

/-- The decoder that runs; trailing bytes are refused. -/
def decode (b : ByteArray) : Option Segment :=
  match segmentCodec.dec b 0 with
  | none => none
  | some (s, o) => if o = b.size then some s else none

theorem vecs_ok_length (c : Codec α) : ∀ ns xs, (vecs c ns).ok xs → xs.map List.length = ns
  | [], xs, h => by cases h; rfl
  | n :: ns, [], h => absurd rfl h.1
  | n :: ns, x :: xs, h => by
      have := vecs_ok_length c ns xs h.2.2
      have h1 : x.length = n := h.2.1.1
      simp [this, h1]

theorem segment_enc (s : Segment) (h1 : s.commitments.length = s.counts.length)
    (h2 : s.nullifiers.length = s.counts.length) : segmentCodec.enc s = s.bytes := by
  show coreMagic ++ (beBytes 4 _ ++ (beBytes 4 _ ++ (beBytes 4 _ ++ ((beBytes 4 _ ++ s.counts.flatMap
    fun c => beBytes 4 c.firstLeaf ++ (beBytes 4 c.nDeposits ++ beBytes 4 c.nWithdrawals)) ++
    ((vecs b32 _).enc _ ++ (vecs b32 _).enc _))))) = _
  rw [vecs_enc _ _ _ (by simpa using h1), vecs_enc _ _ _ (by simpa using h2)]
  simp only [Segment.bytes, List.append_assoc]
  rfl

theorem segment_ok {s : Segment} (h : s.WF) : segmentCodec.ok s :=
  ⟨trivial, h.chainId, h.fromBlock, h.toBlock, ⟨h.poolCount, h.counts⟩,
    vecs_ok _ _ _ h.nDeposits h.commitments, vecs_ok _ _ _ h.nWithdrawals h.nullifiers⟩

/-- Every valid segment survives the round trip. -/
theorem decode_encode {s : Segment} (h : s.WF) : decode (encode s) = some s := by
  have hl1 := congrArg List.length h.nDeposits
  have hl2 := congrArg List.length h.nWithdrawals
  have he := segment_enc s (by simpa using hl1) (by simpa using hl2)
  have ha : At (encode s) 0 (segmentCodec.enc s) := fun i _ => by simp [encode, he]
  rw [decode, segmentCodec.complete (segment_ok h) ha, he]
  simp [encode, ByteArray.size]

/-- Strictness: accepted bytes are exactly the encoding of the result. -/
theorem encode_decode {b : ByteArray} {s : Segment} (h : decode b = some s) : encode s = b := by
  rw [decode] at h
  split at h
  · cases h
  · rename_i s' o h1
    split at h
    · rename_i ho
      cases h
      obtain ⟨hk, hs, ha⟩ := segmentCodec.sound h1
      obtain ⟨_, _, _, _, _, k1, k2⟩ := hk
      have hl1 := congrArg List.length (vecs_ok_length _ _ _ k1)
      have hl2 := congrArg List.length (vecs_ok_length _ _ _ k2)
      rw [segment_enc s (by simpa using hl1) (by simpa using hl2)] at hs ha
      cases b with | mk d =>
      have hd : s.bytes.length = d.size := by
        have : (ByteArray.mk d).size = d.size := rfl
        omega
      rw [encode]; congr 1
      refine Array.ext_getElem? fun i => ?_
      by_cases hi : i < s.bytes.length
      · simpa using (ha i hi).symm
      · rw [Array.getElem?_eq_none (by simp; omega), Array.getElem?_eq_none (by omega)]
    · cases h

/-- Two files that decode to the same segment are the same file. -/
theorem decode_injective {b b' : ByteArray} {s : Segment} (h : decode b = some s)
    (h' : decode b' = some s) : b = b' := by
  rw [← encode_decode h, encode_decode h']

end TornadoCheck
