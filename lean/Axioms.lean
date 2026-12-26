import TornadoCheck
/-! `lake env lean Axioms.lean`: only `propext`, `Classical.choice`, `Quot.sound` may appear. -/
open TornadoCheck
#print axioms specRoot_binding
#print axioms contractRun_root
#print axioms fastRoot_eq
#print axioms zeros_eq_table
#print axioms mimcFast_eq
#print axioms nodupFast_iff
#print axioms nullifiers_complete
#print axioms missing_of_negative
#print axioms donated_of_large
#print axioms count_useless_of_donation
#print axioms lower_bound_needed
#print axioms decode_encode
#print axioms encode_decode
#print axioms decode_injective
#print axioms check_sound
#print axioms checkMainnet_sound
