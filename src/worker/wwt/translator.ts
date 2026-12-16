import type { WwtAbi } from "./cpu-provider";
// wwt_translate C ABI flags (crates/wwt-wasm/src/lib.rs).
// Bit 5 selects SIMD CVTT in ABI 11 and guest MMIO in ABI 12.
const FLAG_SIMD_CVTT = 1 << 5;
const FLAG_GUEST_MMIO = 1 << 5;
const ABI11_FLAG_NO_SMC_CHECKS = 1 << 1;
const ABI11_FLAG_SMC_DEOPT = 1 << 5;
const ABI11_FLAG_SOURCE_RANGES = 1 << 6;
const FLAG_FLAT_RAM = 1 << 6;
const FLAG_PAGE_LOCAL_PE = 1 << 7;
const FLAG_INLINE_PAGE_WALK = 1 << 8;
const FLAG_LINKED_PE = 1 << 9;
const FLAG_SMC_DEOPT = 1 << 10;
const FLAG_STAGED_RELAXED_X87 = 1 << 12;
const FLAG_GUEST_OFFSET = 1 << 13;
const FLAG_SHARED_STAGED_HELPERS = 1 << 14;
const FLAG_SELECTIVE_FUNCTION_REGION = 1 << 13; // ABI 11 only, with FLAG_FUNCTION_REGION.
const FLAG_FUNCTION_REGION = 1 << 15;
const FLAG_MEM_TRAPS = 1 << 4;
const FLAG_STRICT_X87 = 1 << 11;
// ABI 11 uses bit 12 for compare lowering. ABI 12 uses it for the staged x87 mode.
const FLAG_COMPACT_X87_COMPARE = 1 << 12;

type X87Import = (cpu: number, op: number, cw: number, aLo: bigint, aHi: number, bLo: bigint, bHi: number) => bigint;

// @transient(immutable Wasm adapter shared by compiler instances)
let x87Bridge: WebAssembly.Module | undefined;
const HEAP_LIMIT = 3.75 * 1024 ** 3;
const HEAP_STEP = 64 << 20;
const HEAP_MIN_STEP = 16 << 20;

function createX87Bridge(): WebAssembly.Module {
    const i32 = 0x7f, i64 = 0x7e, fn = 0x60;
    const operands = [i32, i32, i64, i32, i64, i32];
    const name = (text: string) => [text.length, ...new TextEncoder().encode(text)];
    const section = (id: number, bytes: number[]) => [id, bytes.length, ...bytes];
    const body = [
        1, 1, i64, // Local 7 holds the result significand.
        0x20, 1, 0x20, 2, 0x20, 3, 0x20, 4, 0x20, 5, 0x20, 6,
        0x41, 0, 0x11, 0, 0, 0x21, 7, // eval(op, cw, aLo, aHi, bLo, bHi)
        0x20, 0, 0x23, 0, 0x6a, // CPU address + result status offset
        0x41, 1, 0x11, 1, 0, 0x36, 2, 0, // Store result() in guest native memory.
        0x20, 7, 0x0b,
    ];
    return new WebAssembly.Module(Uint8Array.of(
        0, 97, 115, 109, 1, 0, 0, 0,
        ...section(1, [3, fn, 6, ...operands, 1, i64, fn, 0, 1, i32, fn, 7, i32, ...operands, 1, i64]),
        ...section(2, [3,
            ...name("env"), ...name("memory"), 2, 3, 0, 0x80, 0x80, 4, // Shared memory, max 65536 pages.
            ...name("env"), ...name("functions"), 1, 0x70, 1, 2, 2,
            ...name("env"), ...name("statusOffset"), 3, i32, 0,
        ]),
        ...section(3, [1, 2]),
        ...section(7, [1, ...name("run"), 0, 0]),
        ...section(10, [1, body.length, ...body]),
    ));
}

// @transient(browser WebAssembly trap stack capability, independent of the guest)
let supportsTrapOffsets: boolean | undefined;
function canMapWasmTrap(): boolean {
    if (supportsTrapOffsets !== undefined) return supportsTrapOffsets;
    // (module (func (export "f") unreachable))
    const probe = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0,
        1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 5, 1, 3, 0, 0, 11);
    const f = new WebAssembly.Instance(new WebAssembly.Module(probe)).exports.f as () => void;
    try {
        f();
    } catch (error) {
        return supportsTrapOffsets = error instanceof WebAssembly.RuntimeError &&
            /wasm-function\[\d+\]:0x[0-9a-f]+/i.test(error.stack ?? "");
    }
    return supportsTrapOffsets = false;
}

<<<<<<< HEAD
// @transient(host Wasm feature, shared by compiler instances)
let supportsSimdCvtt: boolean | undefined;
function canUseSimdCvtt(module: WebAssembly.Module): boolean {
    if (!WebAssembly.Module.exports(module).some(({ name }) => name === "wwt_simd_cvtt")) return false;
    // (func (param v128) (result v128) local.get 0
    //     i32x4.relaxed_trunc_f32x4_s i32x4.relaxed_trunc_f64x2_s_zero)
    return supportsSimdCvtt ??= WebAssembly.validate(Uint8Array.of(
        0, 97, 115, 109, 1, 0, 0, 0,
        1, 6, 1, 0x60, 1, 0x7b, 1, 0x7b, 3, 2, 1, 0,
        10, 12, 1, 10, 0, 0x20, 0, 0xfd, 0x81, 0x02, 0xfd, 0x83, 0x02, 0x0b,
    ));
}
=======
const HEAP_LIMIT = 3.75 * 1024 ** 3;
const HEAP_STEP = 64 << 20;
const HEAP_MIN_STEP = 16 << 20;
const HEAP_RESERVE_HEADROOM = 16 << 20;
>>>>>>> upstream/develop

type TranslatePe = (file: number, length: number, profile: number, profileCount: number,
    optLevel: number, flags: number) => number;
type PeProgressSink = (phase: number, completed: number, total: number) => void;

interface TranslatorExports {
    memory: WebAssembly.Memory;
    wwt_alloc(length: number): number;
    wwt_free(address: number, length: number): void;
    wwt_kernel(): number;
    wwt_x87_eval?(op: number, cw: number, aLo: bigint, aHi: number, bLo: bigint, bHi: number): bigint;
    wwt_x87_result?(): number;
    wwt_abi(): number;
    wwt_function_regions_version?(): number;
    wwt_indirect_cache?(): void;
    wwt_code_page_bits?(): void;
    wwt_guest_offset_version?(): number;
    wwt_pe_aot_policy_version?(): number;
    wwt_translate_pe: TranslatePe;
    wwt_translate_pe_with_progress?: TranslatePe;
    wwt_translate_pe_late_bound?(file: number, length: number, profile: number, profileCount: number,
        targets: number, retained: number, optLevel: number, flags: number): number;
    wwt_translate(code: number, length: number, base: bigint, entries: number, entryCount: number,
        known: number, knownCount: number, optLevel: number, flags: number): number;
}

export class WwtTranslationStackOverflow extends Error {}

/** Owns the allocations returned by the CPU compiler's C API. Its heap is separate from guest RAM. */
export class WwtCompiler {
    readonly abi: WwtAbi;
    readonly memTraps: boolean;
    readonly codePageBits: boolean;
    private readonly simdCvtt: boolean;
    readonly supportsFunctionRegions: boolean;
    get supportsIndirectCache(): boolean { return typeof this.wasm.wwt_indirect_cache === "function"; }
    readonly cacheId: string;
    private wasm: TranslatorExports;
    private heapMark = Infinity;
<<<<<<< HEAD
    private x87Functions?: WebAssembly.Table;

    get supportsGuestOffset(): boolean {
        return this.abi.version === 12 && this.wasm.wwt_guest_offset_version?.() === 1;
    }

    private constructor(readonly module: WebAssembly.Module, readonly flatRam: boolean,
        private readonly inlinePageWalk: boolean, readonly sourceDigest: string, readonly relaxedX87: boolean,
        private readonly peProgress?: PeProgressSink, variantCacheId?: string, readonly compactX87Compare = false) {
        this.wasm = this.instantiate();
        this.supportsFunctionRegions = this.wasm.wwt_function_regions_version?.() === 1;
        this.codePageBits = typeof this.wasm.wwt_code_page_bits === "function";
        this.abi = JSON.parse(new TextDecoder().decode(this.take(this.wasm.wwt_abi())));
        this.cacheId = this.abi.version === 11 ? variantCacheId ?? sourceDigest : sourceDigest;
        this.memTraps = this.abi.version === 11 && canMapWasmTrap();
        this.simdCvtt = this.abi.version === 11 && canUseSimdCvtt(module);
    }

    static fromAbi11Module(module: WebAssembly.Module, cacheId: string, peProgress?: PeProgressSink,
        relaxedX87 = false, compactX87Compare = false): WwtCompiler {
        const compiler = new WwtCompiler(module, false, false, cacheId, relaxedX87, peProgress, undefined, compactX87Compare);
=======

    private constructor(readonly module: WebAssembly.Module, readonly flatRam: boolean,
        private readonly inlinePageWalk: boolean, readonly cacheId: string,
        private readonly peProgress?: PeProgressSink, private readonly heapLimit = HEAP_LIMIT) {
        this.wasm = this.instantiate();
        this.abi = JSON.parse(new TextDecoder().decode(this.take(this.wasm.wwt_abi())));
        this.memTraps = this.abi.version === 11 && canMapWasmTrap();
    }

    static fromAbi11Module(module: WebAssembly.Module, cacheId: string, peProgress?: PeProgressSink,
        heapLimit = HEAP_LIMIT): WwtCompiler {
        const compiler = new WwtCompiler(module, false, false, cacheId, peProgress, heapLimit);
>>>>>>> upstream/develop
        if (compiler.abi.version !== 11) throw new Error("Expected WWT ABI 11 compiler");
        return compiler;
    }

    static async load(url: string, flatRam = false, inlinePageWalk = false, relaxedX87 = false, compactX87Compare = false, ordinaryProviderDigest?: string): Promise<WwtCompiler> {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`WWT CPU compiler: HTTP ${response.status} at ${url}`);
        return WwtCompiler.fromBytes(await response.arrayBuffer(), flatRam, inlinePageWalk, relaxedX87, compactX87Compare, ordinaryProviderDigest);
    }

    static async fromBytes(bytes: BufferSource, flatRam = false, inlinePageWalk = false, relaxedX87 = false, compactX87Compare = false, ordinaryProviderDigest?: string): Promise<WwtCompiler> {
        const [module, digest] = await Promise.all([
            WebAssembly.compile(bytes), crypto.subtle.digest("SHA-256", bytes),
        ]);
        const hex = (bytes: ArrayBuffer) =>
            Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
        const sourceDigest = hex(digest);
        // A pretranslated package must use the same lowering switches as demand translation.
        const variant = `${compactX87Compare ? "x87-compact-compare:" : ""}${relaxedX87 ? "" : "x87-strict:"}`;
        const codeDigest = ordinaryProviderDigest ?? sourceDigest;
        const variantCacheId = variant ? hex(await crypto.subtle.digest(
            "SHA-256", new TextEncoder().encode(variant + codeDigest))) : codeDigest;
        return new WwtCompiler(module, flatRam, inlinePageWalk, sourceDigest, relaxedX87, undefined, variantCacheId, compactX87Compare);
    }

    flags(guestLimit: number, guestMmio = false, preciseSmc = false): number {
        const fixedLimit = guestLimit % (1 << 20) === 0 ? (guestLimit / (1 << 20)) << 16 : 0;
        if (this.abi.version === 11) {
            if (guestMmio) throw new Error("WWT ABI11 has no MMIO lowering. Use protected WWT.");
<<<<<<< HEAD
            return fixedLimit | (this.relaxedX87 ? 0 : FLAG_STRICT_X87) | (this.memTraps ? FLAG_MEM_TRAPS : 0)
                | (this.simdCvtt ? FLAG_SIMD_CVTT : 0)
                | (this.abi.fault.SMC_CHECK !== undefined ? FLAG_SMC_DEOPT : 0) | (this.compactX87Compare ? FLAG_COMPACT_X87_COMPARE : 0);
=======
            // Until the machine turns precise tracking on, no page holding a translation is
            // writable (turning it on drops every translation and unwinds first), so
            // cpu.CODE_WRITABLE stays 0 and a code-write check could never take its branch.
            const precise = this.abi.fault.SMC_RESUME !== undefined;
            return fixedLimit | (this.memTraps ? FLAG_MEM_TRAPS : 0)
                | (!precise ? 0 : preciseSmc ? ABI11_FLAG_SMC_DEOPT : ABI11_FLAG_NO_SMC_CHECKS);
>>>>>>> upstream/develop
        }
        return fixedLimit | (guestMmio ? FLAG_GUEST_MMIO : this.flatRam ? FLAG_FLAT_RAM : 0)
            | (this.inlinePageWalk ? FLAG_INLINE_PAGE_WALK : 0)
            | (this.abi.fault.SMC_RESUME !== undefined ? FLAG_SMC_DEOPT : 0);
    }

    /** Offline warm packages use standard SIMD, even on a relaxed SIMD host. */
    portableFlags(flags: number): number {
        return this.abi.version === 11 ? (flags & ~FLAG_SIMD_CVTT) >>> 0 : flags;
    }

    private bindX87Functions(exports: TranslatorExports, functions: WebAssembly.Table): void {
        const { wwt_x87_eval, wwt_x87_result } = exports;
        if (!wwt_x87_eval || !wwt_x87_result) throw new Error("WWT compiler lacks extended x87 arithmetic");
        functions.set(0, wwt_x87_eval);
        functions.set(1, wwt_x87_result);
    }

    createX87Import(memory: WebAssembly.Memory, statusOffset: number): X87Import {
        if (!this.x87Functions) {
            const functions = new WebAssembly.Table({ element: "anyfunc", initial: 2, maximum: 2 });
            this.bindX87Functions(this.wasm, functions);
            this.x87Functions = functions;
        }
        // Direct calls stay in Wasm across both memories. After a compiler reset,
        // existing translated modules use the new instance through the same table.
        x87Bridge ??= createX87Bridge();
        return new WebAssembly.Instance(x87Bridge, { env: {
            memory, statusOffset, functions: this.x87Functions,
        } }).exports.run as X87Import;
    }

    kernel(): Uint8Array<ArrayBuffer> {
        return this.take(this.wasm.wwt_kernel());
    }

<<<<<<< HEAD
    translate(memory: Uint8Array, address: number, known: number[], guestLimit: number,
        guestMmio = false, optLevel = 1, relocatedRam = false, sharedStagedHelpers = false,
        callEntries: number[] = [], explicitMemoryChecks = false, functionEntry?: number, selectProfitable = false, codeBase = address): Uint8Array<ArrayBuffer> {
        if (relocatedRam && (!this.supportsGuestOffset || this.flatRam || guestMmio)) {
            throw new Error("Relocated guest RAM requires a protected WWT compiler without external MMIO");
        }
=======
    translate(memory: Uint8Array, address: number, known: number[], guestLimit: number, guestMmio = false, optLevel = 1, preciseSmc = false): Uint8Array<ArrayBuffer> {
>>>>>>> upstream/develop
        const ex = this.wasm;
        // Wasm exposes wasm32 pointers as signed JS i32 values.
        const code = ex.wwt_alloc(memory.length) >>> 0;
        const entryCount = callEntries.length + 1;
        const count = entryCount + known.length;
        const entries = ex.wwt_alloc(count * 8) >>> 0;
        try {
            new Uint8Array(ex.memory.buffer, code, memory.length).set(memory);
            const args = new DataView(ex.memory.buffer, entries, count * 8);
<<<<<<< HEAD
            const base = BigInt(codeBase);
            args.setBigUint64(0, BigInt(functionEntry ?? address), true);
            // The ABI uses u64 entries. Known x86 addresses only occupy the low word.
            const furtherEntries = callEntries.length ? [...callEntries, ...known] : known;
            for (let index = 0; index < furtherEntries.length; index++) {
                const offset = (index + 1) * 8;
                args.setUint32(offset, furtherEntries[index], true);
                args.setUint32(offset + 4, 0, true);
            }
            const baseFlags = this.flags(guestLimit, guestMmio);
            const flags = (callEntries.length || explicitMemoryChecks ? baseFlags & ~FLAG_MEM_TRAPS : baseFlags) | (relocatedRam ? FLAG_GUEST_OFFSET : 0)
                | (relocatedRam && this.relaxedX87 ? FLAG_STAGED_RELAXED_X87 : 0)
                | (sharedStagedHelpers ? FLAG_SHARED_STAGED_HELPERS : 0)
                | (functionEntry === undefined ? 0 : FLAG_FUNCTION_REGION |
                    (selectProfitable ? FLAG_SELECTIVE_FUNCTION_REGION : 0));
            const output = this.invokeTranslation(() => ex.wwt_translate(code, memory.length, base, entries, entryCount,
                entries + entryCount * 8, known.length, optLevel, flags));
=======
            args.setBigUint64(0, BigInt(address), true);
            known.forEach((value, index) => args.setBigUint64((index + 1) * 8, BigInt(value), true));
            const reportsRanges = this.abi.version === 11 && this.abi.fault.SMC_RESUME !== undefined;
            const flags = this.flags(guestLimit, guestMmio, preciseSmc) | (reportsRanges ? ABI11_FLAG_SOURCE_RANGES : 0);
            const output = this.invokeTranslation(() => ex.wwt_translate(code, memory.length, BigInt(address), entries, 1,
                entries + 8, known.length, optLevel, flags));
>>>>>>> upstream/develop
            if (output.length === 0) throw new Error(`WWT translation failed at 0x${address.toString(16)}`);
            return output;
        } finally {
            if (ex === this.wasm) {
                ex.wwt_free(entries, count * 8);
                ex.wwt_free(code, memory.length);
            }
        }
    }

<<<<<<< HEAD
    translatePe(file: Uint8Array, profile: number[], guestLimit: number, guestMmio: boolean, pageLocal = true,
        lateBound?: { targets: number[]; retained: Uint32Array }): Uint8Array<ArrayBuffer> {
=======
    translatePe(file: Uint8Array, profile: number[], guestLimit: number, guestMmio: boolean, pageLocal = true, preciseSmc = false): Uint8Array<ArrayBuffer> {
>>>>>>> upstream/develop
        const ex = this.wasm;
        const policy = ex.wwt_pe_aot_policy_version?.() ?? 0;
        if (this.abi.version !== 11 && (policy < (pageLocal ? 1 : 2) || !pageLocal && this.abi.fault.SMC_RESUME === undefined)) {
            throw new Error("WWT compiler lacks the requested PE AOT policy");
        }
<<<<<<< HEAD
        if (lateBound && (pageLocal || !ex.wwt_translate_pe_late_bound)) {
            throw new Error("WWT compiler lacks late-bound PE translation");
        }
        const entries = lateBound ? [...lateBound.targets, ...profile, ...lateBound.retained] : profile;
=======
>>>>>>> upstream/develop
        if (this.peProgress) this.reserveHeap(Math.max(HEAP_STEP, file.length * 4));
        const input = ex.wwt_alloc(file.length) >>> 0;
        const profileBytes = Math.max(entries.length, 1) * 8;
        const seeds = ex.wwt_alloc(profileBytes) >>> 0;
        try {
            new Uint8Array(ex.memory.buffer, input, file.length).set(file);
            const view = new DataView(ex.memory.buffer, seeds, profileBytes);
<<<<<<< HEAD
            entries.forEach((value, index) => view.setBigUint64(index * 8, BigInt(value), true));
            const flags = this.flags(guestLimit, guestMmio) |
                (this.abi.version === 11 ? 0 : pageLocal ? FLAG_PAGE_LOCAL_PE : FLAG_LINKED_PE);
            const translate = (this.peProgress && ex.wwt_translate_pe_with_progress) || ex.wwt_translate_pe;
            const wasm = this.invokeTranslation(() => lateBound
                ? ex.wwt_translate_pe_late_bound!(input, file.length, seeds, entries.length,
                    lateBound.targets.length, lateBound.retained.length, 1, flags)
                : translate(input, file.length, seeds, entries.length, 1, flags));
=======
            profile.forEach((value, index) => view.setBigUint64(index * 8, BigInt(value), true));
            const flags = this.flags(guestLimit, guestMmio, preciseSmc) |
                (this.abi.version === 11 ? 0 : pageLocal ? FLAG_PAGE_LOCAL_PE : FLAG_LINKED_PE);
            const translate = (this.peProgress && ex.wwt_translate_pe_with_progress) || ex.wwt_translate_pe;
            const wasm = this.invokeTranslation(() => translate(input, file.length, seeds, profile.length, 1, flags), Boolean(this.peProgress));
>>>>>>> upstream/develop
            if (wasm.length === 0) throw new Error("WWT could not translate the linked PE");
            return wasm;
        } finally {
            if (ex === this.wasm) {
                ex.wwt_free(seeds, profileBytes);
                ex.wwt_free(input, file.length);
            }
        }
    }

    // Rust's allocator grows linear memory by the bytes it needs right now. A whole-PE
    // translation then calls memory.grow thousands of times, which in Chrome costs
    // milliseconds each and stalls Wasm compilation in other workers. Keep a
    // geometric reserve instead, taken as one allocation and released to the allocator.
    private reserveHeap(bytes: number): void {
        const ex = this.wasm;
        const size = ex.memory.buffer.byteLength;
<<<<<<< HEAD
        const length = Math.min(bytes, HEAP_LIMIT - size);
=======
        const length = Math.min(bytes, this.heapLimit - size - HEAP_RESERVE_HEADROOM);
>>>>>>> upstream/develop
        if (length >= HEAP_MIN_STEP) {
            try {
                const at = ex.wwt_alloc(length) >>> 0;
                if (at) ex.wwt_free(at, length);
            } catch {
<<<<<<< HEAD
                this.heapMark = HEAP_LIMIT;
                return;
            }
        }
        this.heapMark = Math.min(ex.memory.buffer.byteLength, HEAP_LIMIT);
=======
                this.heapMark = this.heapLimit;
                return;
            }
        }
        this.checkHeapLimit();
        this.heapMark = Math.min(ex.memory.buffer.byteLength, this.heapLimit);
    }

    private checkHeapLimit(): void {
        if (this.wasm.memory.buffer.byteLength > this.heapLimit) {
            throw new Error(`PE translation exceeded ${this.heapLimit / 2 ** 20} MiB`);
        }
>>>>>>> upstream/develop
    }

    private growHeap(): void {
        const size = this.wasm.memory.buffer.byteLength;
        if (size <= this.heapMark) return;
<<<<<<< HEAD
        // A whole-PE translation that outgrows this cannot finish below 4 GiB and only
        // competes with the guest until it fails; leave the image to demand translation.
        if (size > HEAP_LIMIT) throw new Error(`PE translation exceeded ${HEAP_LIMIT >>> 20} MiB`);
=======
        this.checkHeapLimit();
>>>>>>> upstream/develop
        this.reserveHeap(Math.max(HEAP_STEP, size >>> 1));
    }

    private instantiate(): TranslatorExports {
        const progress = this.peProgress;
        const imports = { bottleship: { pe_progress: progress
            ? (phase: number, completed: number, total: number) => { this.growHeap(); progress(phase, completed, total); }
            : () => {} } };
<<<<<<< HEAD
        const exports = new WebAssembly.Instance(this.module, imports).exports as unknown as TranslatorExports;
        if (this.x87Functions) this.bindX87Functions(exports, this.x87Functions);
        return exports;
=======
        return new WebAssembly.Instance(this.module, imports).exports as unknown as TranslatorExports;
>>>>>>> upstream/develop
    }

    private invokeTranslation(translate: () => number, checkHeapLimit = false): Uint8Array<ArrayBuffer> {
        let result: number;
        try {
            result = translate();
        } catch (error) {
            if (!(error instanceof Error) || !/^(Maximum call stack size exceeded\.?|too much recursion)$/i.test(error.message)) {
                throw error;
            }
            // A Wasm stack overflow can leave the Rust stack pointer and heap
            // in use by abandoned frames. Discard that instance before retrying.
            this.wasm = this.instantiate();
            throw new WwtTranslationStackOverflow(error.message, { cause: error });
        }
        if (checkHeapLimit) this.checkHeapLimit();
        return this.take(result);
    }

    private take(pointer: number): Uint8Array<ArrayBuffer> {
        const address = pointer >>> 0;
        const length = new DataView(this.wasm.memory.buffer).getUint32(address, true);
        try {
            return new Uint8Array(this.wasm.memory.buffer, address + 4, length).slice();
        } finally {
            this.wasm.wwt_free(address, length + 4);
        }
    }
}
