# Diagnostic Demand call counters

Local diagnostic branch based on b0e1c7332; no production optimization.
Apply counter-source.patch after the pinned function-regions build patch list.
Link the Rust provider with --allow-undefined, without a replacement C object.
Append custom section wwt.diag.x87.reference containing the complete pinned
c62e20816314c9d39335307b1d89ffb9687d696455314a3d7da26df8cab94ecf provider.
The normal loader binds the two numeric x87 imports to a separate original
reference instance per compiler. Runtime x87 tables bind those original Wasm
functions directly. OFF/ON use the same 1120-byte CPU layout and reference.

Counters cover regular non-unit/non-x64 paths, not proven Demand-only code.
CALL attempts include depth and return unwinds; these are subsets. RET is
already included in a call-inclusive timing fixture. State totals also include
control exits. Static sequence op counts include untaken branches and are not
dynamic instruction counts. Hardware traps bypass the return-mismatch guard.
Do not treat instrumented image times or tiny synthetic ABI differences as a
production game speedup. Full provenance, artifacts and raw tests are in the
Prey analysis demand-count-20261212 handoff folder; no private game state used.
