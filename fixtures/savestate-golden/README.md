# Savestate participant fixtures

`wwt-baseline.bss` pins one section and the schema version and hash of each
participant. `older-sections.bss` supplies supported historical sections and
the WWT CPU envelope. These are small participant fixtures without a runnable
guest or RAM chunks. Large guest tables are represented by their envelopes.
`legacy-cpu.json` records the separate v86 CPU schema.

Both gates validate compatibility with the production participant registry.
The focused replay also restores and captures Direct3D 8/9, DirectDraw,
DirectSound, WinMM, ImageHlp, VfW and Miles sections. Runtime objects and GPU
resources have additional tests in the existing per-module suites.

Keep historical fixture bytes when changing a schema. Add the migration, then
add a fixture for the newly shipped version. The tests should continue reading
the previous version.
`directplay8-crtdll.bss` pins the CRTDLL participant and a DirectPlay8 section with an initialized peer, an address and a parked callback thread.
