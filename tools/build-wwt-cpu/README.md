# BottleShip i386 compiler

For a runnable comparison and the development measurements, see [Trying the WebWindows CPU backend](../../docs/wwt-preview.md).

Both CPU modes run PE code with BottleShip’s PE loader, Win32 HLE and graphics backends. The worker loads one compiler for the selected mode.

| Mode | Shipped compiler in `public/wwt-provider/` | Selection |
| --- | --- | --- |
| Fast | `wwt_abi11.wasm`, WebWindows ABI 11 with BottleShip fixes for preemption and flat data segments | Default, or `wwtMode=fast` |
| Protected | `wwt_wasm.wasm`, BottleShip’s extended compiler | `wwtMode=protected` |

The WebWindows + Wine reference uses unmodified WebWindows commit `5c845c1b45659cfb5ed00a0da5d3870025c022f3` and Rust 1.99.0. Its compiler SHA-256 is `95f8ad6ee983acd0f7f466f25ebe71be3965da796d47befbc44b1cf56e958f42`. BottleShip builds its fast compiler from the same commit and adds [a patch for scheduler preemption, flat data segments and exact x87 integer copies](abi11-osr-preempt.patch). The compiler checks the deadline at a synthetic loop latch before setting the OSR resume token. It also retains the original block identity for back edges when OSR moves the function entry. Backward direct jumps out of a translated region also check the deadline before dispatch. Each check resumes the guest at the corresponding x86 address. The compiler accepts selector `0x10` for ES and DS when SS uses the flat data segment from BottleShip’s boot GDT.

The fast and protected compilers apply the upstream instruction coverage on top of the local x87 and masked-store implementations.

To reproduce `wwt_abi11.wasm`, initialize the v86 submodule, install Clang with its wasm32 target, and select Rust 1.99.0 for x86-64 Linux and install its `wasm32-unknown-unknown` target. Use Python 3.12 or newer. The script checks the source archive SHA-256, builds the unmodified compiler with the upstream lockfile and profile, and compares it with the Wine reference before applying the BottleShip patches and rebuilding.

```sh
rustup toolchain install 1.99.0 --target wasm32-unknown-unknown
RUSTUP_TOOLCHAIN=1.99.0 python3 tools/build-wwt-cpu/build-fast.py WebWindows-5c845c1b45659cfb5ed00a0da5d3870025c022f3.tar.gz public/wwt-provider
sha256sum public/wwt-provider/wwt_abi11.wasm
```

The shipped fast compiler SHA-256 is `959d6bb10f39b97a8f30db0522dc75e14720094c16400edd9dab03ccb1fc5c9d`.

Set `__wwtCompactX87Compare=true` before launch to try the compact status-bit
lowering for relaxed x87 comparisons in ABI 11. Demand and PE translations
use a separate cache identity for this mode. Build its ABI 11 provider using
`--compact-x87-compare` and add `--late-bound-pe` for the late-bound PE variant.

Set `__wwtIndirectCache=true` before launch to try a last-target cache for
indirect calls and jumps in ABI 11 demand modules. Build the provider with
`--indirect-cache`. The provider has its own cache and package identity.

Set `__wwtMemoryExecution=true` before launch to try the memory and flags
lowering in the ABI 11 provider. Build it with `--memory-execution` to
include the default floating-point lowerings and the page-bit store check.
It uses a separate cache and package identity.

Set `__wwtCodePageBits=true` before launch to try the ABI 11 page-bit
store check. Build its provider with `--code-page-bits`. This compiler uses
its own cache and package identity.

The default ABI 11 compiler reuses a stable x87 precision check within
a block. For relaxed products and sums with a known binary32 operand grid,
it omits the binary64 subnormal check while preserving each rounding point.
Within a relaxed x87 block, the compiler skips repeated writes of zero to
an already invalid extended slot and repeated invalidation of the exact
integer shadow. FXCH still exchanges raw shadow values. Slots are tracked
relative to the block's initial TOP, and state updates remain visible at
faults and exits. Absolute reads within fixed flat guest RAM can keep x87
writes pending until the next observer. The default binary64 path also keeps its values in
floating-point registers when the 24-bit precision adjustment is inactive.
The rounding instructions reuse the block's control bits until the control
word or MXCSR is written. The integer conversion itself handles truncation
in the toward-zero mode. Directed SSE rounding also honors MXCSR's
denormals-are-zero mode. Branches after an x87 status transfer through
`FNSTSW AX` and `SAHF` can consume the floating-point predicates directly.
SSE float-to-integer conversions use typed scalar loads and Wasm truncation.
Packed conversions repair positive overflow and unordered results with a
SIMD bit selection. The new digest identifies matching Demand and PE
packages. The older pinned experiment builds keep their original compiler
patch stack.

The default fast compiler can carry relaxed x87 slots through forward edges
with one predecessor. Joins, loop headers, calls and external exits retain
the normal publication path.
Common casts that temporarily set the x87 control word favor the
toward-zero path after checking the actual loaded control word.
SSE rounding and DAZ bits are reused until an MXCSR write or block exit.

When the browser validates signed relaxed SIMD truncation, CVTT to i32
repairs NaN and positive overflow before the Wasm conversion. Other hosts
use the saturating lowering. A block with repeated affine CVTT accesses
can check guest bounds and destination code pages once. The existing
sequence handles every rejected range and still reports its own faults
and code writes. Demand and PE translation keys include the capability flags. Offline warm
packages keep the portable flags and the default compiler ID.

Use `--offline` for a populated Cargo cache, or `--vendor DIRECTORY` for a cargo-vendor tree. Set `TMPDIR` and `CARGO_TARGET_DIR` to place the build outside the checkout. Set `VITE_CPU_BACKEND=v86` to build the legacy comparison app from the optional submodule.

To rebuild the protected compiler, initialize the v86 submodule and install Python 3, Git, Clang and Rust with the `wasm32-unknown-unknown` target. Use the GitHub source archive of Glavin001/WebWindows at `5c845c1b45659cfb5ed00a0da5d3870025c022f3`. The script verifies the archive checksum, applies the BottleShip changes in a temporary directory and uses the locked Cargo dependencies.

```sh
python tools/build-wwt-cpu/build.py WebWindows-5c845c1b45659cfb5ed00a0da5d3870025c022f3.tar.gz public/wwt-provider
bun run build
```

`--offline` uses the Cargo cache. `--vendor DIRECTORY` accepts an existing cargo-vendor tree. Set `BS_WWT_PROVIDER_DIR` to package a protected compiler from a separate output directory. The production build takes ABI 11 from the pinned file in the repository. The editable Rust sources for the graphics and hypercall Wasm modules are in `tools/build-wwt-hypercall`.

The staged CPU probe uses a separate protected provider with relocatable guest
RAM and an experimental v86 binary that exports shared memory. Build the
regular v86 JavaScript wrapper before running the probe.

```sh
out=$(mktemp -d)
bash tools/bench-v86/build-shared-v86.sh "$out"
python3 tools/build-wwt-cpu/build.py WebWindows-5c845c1b45659cfb5ed00a0da5d3870025c022f3.tar.gz "$out" --shared-handoff
BS_SHARED_HANDOFF_ASSETS="$out" bun test tools/tests/wwt-handoff.test.ts
```

The probe keeps physical guest RAM at the v86 allocation offset. WWT
reserves its lookup tables and CPU state beyond the existing v86 memory.

For the staged game build, use `VITE_CPU_BACKEND=v86 VITE_WWT_EXPERIMENT=1`.
Copy those two artifacts to the build's public root as `v86-staged.wasm` and
`wwt-provider/wwt_staged.wasm`. Set the worker flag `__wwtStagedStart=true`
before loading a title. The worker samples read-only executable PE sections
during v86 execution. After the first present, the next suitable tick boundary
transfers the CPU registers and rebinds the existing Win32 process to WWT.
Prepared code is checked against the current guest bytes and page mappings
before its first use.

The staged provider uses protected demand translation with identity paging.
It serves Win32 thunks through the existing host dispatcher and preserves the
shared hypercall page and D3D9 arena. MMIO apertures, external page aliases,
native WWT hypercall dispatch and existing WWT code packages require support
for the relocated layout.

## Translating a game ahead of execution

Pass `?wwtAot=on` on the game URL to compile its linked PE32 images as they load. To select modules, use filenames separated by commas, for example `wwtAot=core.dll,engine.dll`. Compiled modules live in local OPFS. Their keys cover the actual relocated image, patched imports and native hooks, compiler binary, translation options and guest RAM configuration. Missing addresses use demand translation. The first run includes compilation and browser module installation. The next run reads the matching modules from disk.

On a fresh browser profile, fast mode attempts to translate eligible read-only PE code at load time using the upstream compiler’s static entry points. Each uncached linked translation runs in a separate worker and has a 30-second budget. The [PE progress patch](abi11-pe-progress.patch) reports decoded instructions and functions processed in each stage. Optimization and Wasm generation report the number of functions planned for that stage. BottleShip supplies the `bottleship.pe_progress` host import when instantiating the compiler. The regular `wwt_translate_pe` export runs without reporting progress. If it runs out of time, the guest starts and translates code on demand. It records additional entry points reached during play in OPFS. On later launches the cache can reuse a linked module while a background worker adds newly learned entries. A translation that outlives the foreground budget can publish its compiled module and entry coverage together for the next launch. Protected mode defaults to `wwtAot=auto`, which learns entry points on the first run and loads linked AOT code on subsequent runs. Both the profile and generated code stay in this browser's OPFS. Modules with no saved hints continue learning. Use `wwtAot=off` for demand translation only, or `wwtLinkage=page-local` to request page-local code in auto mode. Without OPFS, demand translation remains available.

A training session with `wwtAot=learn` records dynamically reached addresses in local OPFS. Play the desired workload once, then run with `wwtAot=on`. The compiler uses the recorded entry points for matching game binaries. Hints are stored as relative offsets keyed by the original file SHA-256 and can be reused across loads at different bases.

Page-local AOT limits functions and links to one page. Adding `wwtLinkage=full` allows inter-function links across a PE. The protected compiler records source pages, including jump tables, so writes can evict dependent code and resume the guest. The fast compiler records the instruction and jump-table byte ranges used in each demand translation. A guest store that overlaps those inputs invalidates the dependent translations and returns through the dispatcher after completing the x86 instruction. Data writes elsewhere on the same page retain the translation. Non-atomic integer stores of one, two or four bytes also retain it when a flat-RAM read confirms that all written bytes are already identical. The guest store and its access checks still execute. The host also drops linked PE translations when their executable sections become writable.

Fast mode uses a flat guest RAM window. Programs that depend on trapping per-page access violations or external MMIO can select the protected compiler. Add `"wwtMode": "protected"` under `emulator` in the WGB manifest to keep this choice specific to the game. A URL selection takes precedence, so you can run the same scene in both modes with the same WGB. The protected compiler defaults to paged access. Both compilers retain extended x87 values through arithmetic, comparisons, register copies and floating-point or integer stores. They link the same SoftFloat arithmetic as strict v86 and read the guest control word for precision and rounding. FSIN, FCOS and other host math instructions that still use the binary64 mirror retain their previous approximation. The [x87 int64 patch](abi11-x87-int64.patch) (and [its protected counterpart](protected-x87-int64.patch)) keeps an exact 64-bit integer beside each x87 register that `FILD m64` loaded. `FIST`, `FISTP`, `FISTTP` and `FBSTP` store that exact value until the register is written, across instructions and block boundaries. `FBSTP` and `FBLD` are implemented. The shadow and its validity mask live at the CPU state offsets `FPU_I64` and `FPU_I64_VALID`.

The [fast compiler's x87 lowering](abi11-x87-inline.patch) emits scalar Wasm for nearest-mode arithmetic at PC=53 and [PC=24](abi11-x87-pc24.patch) when the operands are exact binary64 values. The PC=24 path uses the [exact rounding residual](abi11-x87-pc24-midpoint.patch) of addition and subtraction for binary32 midpoints. Other operations use the extended path at midpoints. The result retains the extended representation and sticky status bits. Division and square root use the scalar path once the precision exception is already sticky. Comparisons and common stores also lower to Wasm when their operands are exactly representable. The compiler tracks stack offsets and tag reads within each block. [Block-local stack forwarding](abi11-x87-stack-values.patch) reuses the exact extended values of physical slots while retaining the CPU state stores for faults and exits. Wider operands, special values and arithmetic outside the guarded exponent range fall back to the shared SoftFloat implementation.
The [binary64 operand patch](abi11-x87-binary64-operands.patch) forwards exact operands from FLD m32/m64 and reuses block-local stack mirrors and slot addresses, including through FXCH. Guest loads use the existing address checks, and the F80 fallback receives the original extended operand bits.

The [binary32 load and multiply patch](abi11-x87-f32-load-product.patch) encodes FLD m32 using the promoted operand bits directly. A product of two finite binary32 operands fits exactly in binary64. The compiler reuses that fact for operand checks, precision flags and rounding while keeping the extended fallback at the binary32 exponent boundaries.

The [fast FPATAN evaluator](wwt-x87-atan.h) reduces ordinary finite operands to a shorter binary128 series. The original evaluator handles special operands, small ratios and results near an extended-precision rounding boundary.

Default fast ABI 11 uses the provider built with `--function-regions`.
At the first miss for a verified direct CALL, a bounded analysis can
publish a closed inlined call chain or a guarded leaf with promotable
stack words. The public entry uses the regular ABI 11 calling convention.
A rejected region uses ordinary demand translation. Indirect CALLs use
the regular dispatch table and its call-site cache. The provider digest
identifies the resulting demand translation cache.

The public entry has the ABI 11 dispatcher type. Direct calls between
published units pass the eight integer registers, the five lazy-flag
values and the remaining budget through a private Wasm table. A matching
RET returns the private state to the caller. A fault, an unresolved
target, a revoked publication or an unexpected return materializes the
guest state for ABI 11 dispatch. Back edges also check the existing guest
preemption deadline.

Up to four direct targets in the read-only source window can be considered
by the existing leaf inliner. Inlined instructions share their caller's
source dependencies. Publishing a probe at a covered address revokes the
unit and makes the probe an external entry in subsequent units.

## Trap Flag execution

The default ABI 11 function-regions provider supports the x86 Trap Flag through
`abi11-trap-flag.patch`. Its dispatcher selects a separate checked single-instruction
translation while TF is set. Normal translations do not test TF after each instruction. A POPF that enables TF
leaves the entire translated call chain before the next instruction; ordinary POPF
continues in its translated block. This execution barrier also survives callee inlining
and chained demand/PE translations.
The step path handles branch/call/return targets, one REP iteration, fault priority,
and MOV/POP SS debug inhibition. Its private cache compares current instruction bytes
and does not replace ordinary code entries.

The boot IDT routes #DB through the existing recoverable exception dispatch as
`STATUS_SINGLE_STEP`. Its Win32 CONTEXT clears TF, matching the independent Windows PE
reference under Wine; a handler may request another step in the continued CONTEXT.

`bun test tools/tests/wwt-trap-flag.test.ts` checks CPU semantics. The VEH and bootloader
tests cover the Windows route. The PE and compact PE translation providers use the same execution barrier. The
protected provider and optional legacy ABI 11 execution artifacts have not yet been
rebuilt with the Trap Flag extension.

With TF active, the HLE bridges leave their ordinary RET for the CPU step path;
an API return must report the caller's return address before its next instruction.
The private exception-dispatch return has different semantics: WWT resumes the
restored EIP/ESP directly, as NtContinue does, so that private RET never becomes
an extra user single-step event. Both integer and full-state bridges have CPU
regression coverage. An independent Win32 PE steps across GetCurrentProcessId:
Wine and the browser must observe the return address before the caller's MOV.
