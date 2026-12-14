import { X86_DR6_SINGLE_STEP } from "../core/cpu/x86-debug-context";
import type { WwtMachine, WwtModule, WwtPeImageBounds } from "./cpu-provider";
import { WwtCompiler, WwtTranslationStackOverflow } from "./translator";
import { notePeAotLookup, peAotKey, planPeAot, readPeAot, writePeAot } from "./pe-aot-cache";
import { compileAbi11Pe, PeAotCompiler } from "./pe-aot-compiler";
import type { PeAotSource, PeAotStatus } from "./pe-aot-progress";
import { WwtWarmPackage, WwtWarmRecorder } from "./warm-package";
import type { PhysxBinding } from "./physx";
import type { OpcodeAabbBinding } from "./opcode-aabb";
import { WwtInterpreter, InterpStop } from "./interpreter";
import { WwtDemandCompiler, type DemandCompileResult } from "./demand-compiler";
import { WwtDemandReuse } from "./demand-reuse";
import { WwtWallClock } from "./wall-clock";
import { trapAddress, WwtTrapMap } from "./traps";
import { WwtSharedEflags } from "./shared-eflags";
import { createSmcFaultFilter, type SmcFaultFilter } from "./smc-filter";

const PAGE = 4096;
const PAGE_COUNT = 1 << 20;
const WASM_PAGE = 65536;
const NATIVE_RESERVE = 256 << 20;
const MAX_INSTRUCTION_BYTES = 15;
const ZERO_RUN = 64;
const TRANSLATION_WINDOW = 0x4000;
const STAGED_DEMAND_WINDOW = 512;
const FOREGROUND_DEMAND_WINDOW = 1024;
const FRAME_DEMAND_BUDGET_MS = 25;
const INTERP_ENTRY_VISITS = 2;
const INTERP_BUDGET = 2000;
const INTERP_MEMORY = 1 << 18;
const INTERP_POOL_VISITS = 64;
const INTERP_ENTRY_INSTRUCTIONS = 20000;
const INTERP_POOL_QUEUE = 8;
const INTERP_WINDOW_MS = 33;
const INTERP_WINDOW_BUDGET_MS = 8;
const GRAPHICS_PRESENT_MAX_AGE_MS = 1000;
const RETURN_SCAN_WORDS = 64;
const MAX_RETURN_PREFETCH = 2;
const MAX_RETURN_MEMORY = 1 << 14;
const IDLE_RETURN_SCAN_MS = 50;
const MAX_DEMAND_SUPERBLOCK_PAGES = 8;
const FUNCTION_REGION_PAGES = 8;
const MAX_FUNCTION_ATTEMPTS_PER_SECOND = 128;
const FUNCTION_ADMISSION_SLOTS = 4096;
const STORE_MAP_CODE = 1;
const STORE_MAP_CODE_NEXT = 4;
const BACKGROUND_PE_COMPILE_BUDGET_MS = 180_000;
const LATE_PE_COMPILER_HASH = "d5932924c7c4202afdfe5d7c193abc2a716fc51f925234f3edc41974665e4180";
const LATE_PE_COMPACT_COMPILER_HASH = "4785c7a0c2a022a6e2eb5a8487bcf53a908664bd936b55f309aad15e669d4c3b";
const LARGE_PE_COMPILE_BUDGET_MS = 360_000;
const LARGE_PE_EXECUTABLE_BYTES = 1 << 20;
type WasmFn = (...args: number[]) => number;

export interface PreparedDemand {
    address: number;
    bytes: Uint8Array;
    module: WebAssembly.Module;
}

interface LinkedPeModule {
    sourcePages: Uint32Array;
    entries: Uint32Array;
    firstSlot: number;
}

interface DemandTranslation {
    functionRegion?: boolean;
    source: Map<number, { start: number; end: number }[]>;
    entries: Uint32Array;
    firstSlot: number;
}

function x87Math(op: number, a: number, b: number): number {
    switch (op) {
        case 0: return Math.sin(a);
        case 1: return Math.cos(a);
        case 2: return Math.tan(a);
        case 3: return Math.atan2(a, b);
        case 4: return Math.log2(a);
        case 5: return Math.expm1(a * Math.LN2);
        case 6: return a % b;
        case 7: {
            const remainder = a % b;
            const distance = Math.abs(remainder);
            const halfway = Math.abs(b) / 2;
            if (distance > halfway || (distance === halfway && Math.abs(Math.trunc(a / b) % 2) === 1)) {
                return remainder - Math.sign(a) * Math.abs(b);
            }
            return remainder;
        }
        case 8: return a * 2 ** Math.trunc(b);
        case 9: return Math.log1p(a) / Math.LN2;
        default: throw new Error(`Unknown x87 math operation ${op}`);
    }
}

/** Hosts the i386 compiler's generated modules in the BottleShip worker. */
export class BottleShipMachine implements WwtMachine {
    readonly abi;
    readonly memory: WebAssembly.Memory;
    readonly guestOffset: number;
    readonly table = new WebAssembly.Table({initial: 2, element: "anyfunc"});
    readonly stopAddress;
    readonly yieldAddress;
    private preemptedEntry?: number;
    private translationGeneration = 0;
    private runningKernel = false;
    private restartAfterSmc: number | undefined;
    private readonly demandBySource = new Map<number, Set<DemandTranslation>>();
    private hotSmcPage = -1;
    private hotSmcHits = 0;
    onHotSmc?: WwtMachine["onHotSmc"];
    private linkedPeBySource = new Map<number, Set<LinkedPeModule>>();
    readonly zeroL2;
    readonly storeMap;
    readonly tickAddr;
    readonly wallClock?: WwtWallClock;
    private readonly x87?: ReturnType<WwtCompiler["createX87Import"]>;
    refreshWallTimers?: () => void;
    canWriteCode?: (address: number) => boolean;
    private readonly traps?: WwtTrapMap;
    private readonly writableCodePages = new Set<number>();
    private readonly cpus = new Set<number>();
    private tableUsed = 2;
    private parkExit?: { address: number; publish: (cpu: number, pc: number) => void };
    private entryTrampoline?: WebAssembly.Module;
    private physx?: PhysxBinding;
    private opcodeAabb?: OpcodeAabbBinding;
    private smcFilter?: SmcFaultFilter | null;

    get opcodeAabbStats() { return this.opcodeAabb?.stats; }

    setOpcodeAabb(binding: OpcodeAabbBinding): void {
        if (this.disposed || this.opcodeAabb?.stats.active) return;
        if ((binding as { splitEntries?: boolean }).splitEntries) {
            for (const entry of binding.entries) this.invalidateTranslationPages(entry.pc >>> 12, (entry.pc >>> 12) + 1);
        }
        this.opcodeAabb = binding;
        // The bulk-write guard must see the binding's source pages even
        // before any translated routine starts on them.
        if (this.compiler.codePageBits) {
            for (const page of binding.pages) this.markCodePage(page);
        }
        for (const entry of binding.entries) {
            this.revokeFunctionUnitsAt(entry.pc);
            const slot = this.lookup(entry.pc);
            if (slot > 1) this.wrapEntry(slot, entry.run);
        }
    }
    private probeEntry?: { pc: number; decide: (cpu: number) => number; dispose: () => void };
    private disposed = false;

    get probeCompiler() {
        return { module: this.compiler.module, relaxed: this.compiler.relaxedX87,
            compactX87Compare: this.compiler.compactX87Compare };
    }

    setProbeEntry(pc: number, decide: (cpu: number) => number, dispose: () => void): void {
        if (this.disposed) throw new Error("WWT machine has been disposed");
        if (this.probeEntry || this.parkExit?.address === pc) throw new Error("WWT probe entry is already in use");
        this.probeEntry = { pc, decide, dispose };
        this.revokeFunctionUnitsAt(pc);
        const slot = this.lookup(pc);
        if (slot > 1) this.wrapEntry(slot, decide);
    }
    readonly natives: Record<string, WebAssembly.ImportValue> = {};
    private readonly lookupL1;
    private readonly bytes;
    private readonly words;
    private readonly guestBytes: Uint8Array;
    private readonly guestWords: Uint32Array;
    private readonly nativeEnd: number;
    private readonly allocatedL2 = new Map<number, number>();
    private readonly lookupEpoch?: WebAssembly.Global<"i32">;
    private readonly unitIndirectTarget?: WebAssembly.Global<"i32">;
    private readonly jumpAliases = new Map<number, number>();
    private readonly jumpAliasPages = new Map<number, number>();
    private readonly indexedJumpAliases = (globalThis as { __wwtIndexedJumpAliases?: boolean }).__wwtIndexedJumpAliases !== false;
    private readonly wideDemandSuperblocks =
        (globalThis as { __wwtWideDemandSuperblocks?: boolean }).__wwtWideDemandSuperblocks === true;
    private readonly demandSuperblocks = this.wideDemandSuperblocks ||
        (globalThis as { __wwtDemandSuperblocks?: boolean }).__wwtDemandSuperblocks === true;
    private readonly splitDemandBudget =
        (globalThis as { __wwtSplitDemandBudget?: boolean }).__wwtSplitDemandBudget === true;
    private readonly foregroundCallBundles =
        (globalThis as { __wwtForegroundCallBundles?: boolean }).__wwtForegroundCallBundles === true;
    private interpretColdCode = false;
    private runDepth = 0;
    private interpreting = false;
    private interpreter?: WwtInterpreter;
    private readonly interpVisits = new Map<number, number>();
    private readonly interpRefused = new Set<number>();
    private readonly interpMidExitEips = new Set<number>();
    private readonly interpPending = new Set<number>();
    private readonly interpCost = new Map<number, number>();
    private interpWindowStart = 0;
    private interpWindowMs = 0;
    private readonly interpOps = new Map<number | string, number>();
    private readonly poolOpt =
        (globalThis as { __wwtDemandPoolOpt0?: boolean }).__wwtDemandPoolOpt0 === true ? undefined : 1;
    private lastGraphicsPresentMs?: () => number;
    private budgetFrameMs = 0;
    private budgetFrameCostMs = 0;
    private aliasDepth = 0;
    private readonly unitAdmission: Uint32Array | undefined;
    private readonly functionUnits: WebAssembly.Table | undefined;
    private unitAdmissionDeadline = 0;
    private unitAdmissionAttempts = 0;
    private readonly entriesByPage = new Map<number, Set<number>>();
    private readonly recycledCpus: number[] = [];
    readonly translationStats = {
        jumpAliases: 0, compiled: 0, compilerMs: 0, installMs: 0, wasmBytes: 0, frameBudgetMisses: 0,
        functionRegionAttempts: 0, functionRegions: 0, demandPoolReplaced: 0, returnPrefetchSubmitted: 0, indirectUnitHints: 0, bundledCallRegions: 0, deferredCallRegions: 0, interpRuns: 0, interpInstructions: 0, interpMs: 0, interpUnsupported: 0, interpRollbacks: 0, interpRollbackBudget: 0, interpRollbackHot: 0, interpRollbackUnsupported: 0, interpStopTranslated: 0, interpStopReturn: 0, interpStopSpecial: 0, interpMidExits: 0, interpMidExitCompiles: 0, interpCalls: 0, interpPoolSubmitted: 0, interpPoolInstalled: 0, interpPoolRuns: 0, interpCostCapped: 0, interpMaxMs: 0, interpMaxAt: 0, interpMaxStop: 0, interpMaxExecuted: 0, interpMaxCalls: 0, interpSlowRuns: 0, interpSlowMs: 0, interpWindowCapped: 0, demandSuperblocks: 0, wideDemandSuperblocks: 0, reusedDemandModules: 0,
        demandPoolSubmitted: 0, demandPoolInstalled: 0, demandPoolEntries: 0,
        demandPoolFailed: 0, demandPoolTranslateMs: 0, demandPoolCompileMs: 0, demandPoolInstallMs: 0,
        memTraps: 0, guestFaults: 0,
        /** Guest EIPs of engine bounds traps (Wasm trap path), at most 64 distinct sites. */
        memTrapSites: {} as Record<string, number>,
    };
    private readonly demandReuse?: WwtDemandReuse;
    private demandCompiler?: WwtDemandCompiler;
    private readonly peCompiler = new PeAotCompiler();
    private peAotWrites = Promise.resolve();
    private latePeCompiler?: Promise<WwtCompiler>;
    private latePeReady = false;
    private latePePending: (() => void)[] = [];
    private warmPackage?: WwtWarmPackage;
    private warmRecorder?: WwtWarmRecorder;
    // @transient(recreated by init from the compiler's flags module)
    private flagLinker?: WwtSharedEflags;
    private readonly shareEflags = (globalThis as { __wwtSharedFlagHelper?: boolean }).__wwtSharedFlagHelper === true;
    hotBlocks?: import("./hot-blocks").WwtHotBlocks;

    async prepareWarmPackage(url?: string, recording?: unknown, measure?: boolean, deferDemand?: boolean): Promise<void> {
        if (this.guestOffset && (url || recording)) throw new Error("Relocated RAM cannot use existing WWT warm packages");
        this.warmPackage?.close();
        this.warmRecorder?.close();
        const linker = this.flagLinker;
        this.warmPackage = url ? new WwtWarmPackage(url, this.compiler.cacheId, measure, deferDemand,
            async bytes => {
                const linked = linker ? linker.link(bytes) : bytes;
                const pool = this.demandCompiler;
                return pool?.available ? pool.compileModule(linked) : WebAssembly.compile(linked);
            },
            this.compiler.flags(this.guestLimit) >>> 16) : undefined;
        this.warmRecorder = await WwtWarmRecorder.open(recording, this.compiler.cacheId);
        await this.warmPackage?.ready;
    }

    startWarmDemand(): void {
        this.warmPackage?.startDemand();
        this.latePeReady = true;
        for (const run of this.latePePending.splice(0)) run();
    }

    physxActive(): boolean { return this.physx?.stats.active ?? false; }
    hasWarmPeArtifacts(): boolean { return this.warmPackage?.hasPeArtifacts ?? false; }
    warmProfile(digest: string): readonly number[] { return this.warmPackage?.profile(digest) ?? []; }
    warmStats() {
        if (this.warmPackage) return { ...this.warmPackage.stats };
        if (!this.interpreter) return undefined;
        const ops = [...this.interpOps].sort((a, b) => b[1] - a[1]).slice(0, 80);
        return { interpOps: Object.fromEntries(ops), interpStops: [...this.interpreter.stops] } as unknown as WwtWarmPackage["stats"];
    }

    private noteInterpFailure(at: number): void {
        const b = this.guestBytes;
        if (at < 0 || at + 4 >= this.guestLimit) return;
        let i = at, prefix = "";
        while (i < at + 4 && [0x66, 0xf2, 0xf3, 0x2e, 0x3e, 0x26, 0x64, 0x65, 0x36, 0xf0].includes(b[i])) prefix += b[i++].toString(16) + " ";
        let key = prefix + b[i].toString(16).padStart(2, "0");
        if (b[i] === 0x0f) key += " " + b[i + 1].toString(16).padStart(2, "0");
        else if ((b[i] >= 0xd8 && b[i] <= 0xdf) || b[i] === 0xf7 || b[i] === 0xff || b[i] === 0xf6 || b[i] === 0xfe) key += "/" + ((b[i + 1] >> 3) & 7) + (b[i + 1] >= 0xc0 ? "r" : "m");
        if (!this.interpOps.has(key) && this.interpOps.size >= 4096) return;
        this.interpOps.set(key, (this.interpOps.get(key) ?? 0) + 1);
    }
    closeWarmRecording() { return this.warmRecorder?.close(); }

    settlePeAotWrites(): Promise<void> {
        return this.peAotWrites;
    }
    private cursor: number;
    private guestMmio = false;
    get hasGuestMmio(): boolean { return this.guestMmio; }
    private kernelRun!: WasmFn;
    private evalFlags!: WasmFn;
    private stagedHelpers?: { eflags: WasmFn; eval_cond: WasmFn; page_walk: WasmFn };
    codeEnd?: (address: number) => number;
    canExecute?: (address: number) => boolean;
    onFault?: WwtMachine["onFault"];
    // TF modules never enter the ordinary address lookup table. Reusing one
    // private table slot bounds table growth even when code is self-modifying.
    private stepSlot?: number;
    private stepFaultGeneration = 0;
    private readonly stepCache = new Map<string, { run: WasmFn; suppress: boolean }>();
    onPreempt?: WwtMachine["onPreempt"];
    onMmio?: WwtMachine["onMmio"];
    onMiss = (cpu: number, address: number): number => this.translateAt(cpu, address >>> 0);

    constructor(readonly compiler: WwtCompiler, readonly guestLimit: number,
        private readonly regionWindow = TRANSLATION_WINDOW, private readonly regionOpt = 1,
        sharedRam?: { memory: WebAssembly.Memory; offset: number }) {
        if (![PAGE, TRANSLATION_WINDOW, 0x10000, 0x40000].includes(regionWindow) || (regionOpt !== 0 && regionOpt !== 1)) {
            throw new RangeError("Unsupported WWT demand-translation policy");
        }
        this.abi = compiler.abi;
        if (compiler.supportsIndirectCache) {
            this.lookupEpoch = new WebAssembly.Global({ value: "i32", mutable: true }, 1);
            if (compiler.supportsFunctionRegions) {
                this.unitIndirectTarget = new WebAssembly.Global({ value: "i32", mutable: true }, 0);
            }
        }
        if (this.abi.version === 11 && this.abi.fault.SMC_CHECK !== undefined) this.demandReuse = new WwtDemandReuse();
        this.stopAddress = this.abi.stop_address;
        this.yieldAddress = this.abi.yield_address;
        this.guestOffset = sharedRam?.offset ?? 0;
        let nativeBase = guestLimit;
        if (sharedRam) {
            this.memory = sharedRam.memory;
            nativeBase = this.memory.buffer.byteLength;
            if (!compiler.supportsGuestOffset || compiler.flatRam || !(this.memory.buffer instanceof SharedArrayBuffer) ||
                !Number.isSafeInteger(this.guestOffset) || this.guestOffset <= 0 || this.guestOffset % PAGE !== 0 ||
                this.guestOffset + guestLimit > nativeBase) {
                throw new Error("Incompatible shared WWT guest memory layout");
            }
            this.memory.grow(NATIVE_RESERVE / WASM_PAGE);
        } else {
            const pages = Math.ceil((guestLimit + NATIVE_RESERVE) / WASM_PAGE);
            this.memory = new WebAssembly.Memory({initial: pages, maximum: pages, shared: true});
        }
        this.nativeEnd = this.memory.buffer.byteLength;
        this.lookupL1 = nativeBase + this.abi.native_layout.LOOKUP_L1;
        this.zeroL2 = nativeBase + this.abi.native_layout.ZERO_L2;
        this.storeMap = nativeBase + this.abi.native_layout.STORE_MAP;
        const x87Status = this.abi.cpu.FPU_EXT_RESULT;
        if (x87Status !== undefined) this.x87 = compiler.createX87Import(this.memory, x87Status);
        this.bytes = new Uint8Array(this.memory.buffer);
        this.words = new Uint32Array(this.memory.buffer);
        this.guestBytes = new Uint8Array(this.memory.buffer, this.guestOffset, guestLimit);
        if (compiler.supportsFunctionRegions) {
            this.unitAdmission = new Uint32Array(FUNCTION_ADMISSION_SLOTS);
            this.functionUnits = new WebAssembly.Table({ initial: this.table.length, element: "anyfunc" });
        }
        this.guestWords = new Uint32Array(this.memory.buffer, this.guestOffset, guestLimit / 4);
        this.cursor = this.storeMap + PAGE_COUNT;
        this.tickAddr = this.nativeAlloc(this.guestOffset ? 8 : 4);
        if (this.abi.version === 11) {
            this.wallClock = new WwtWallClock(this.memory, this.tickAddr);
            if (compiler.memTraps) this.traps = new WwtTrapMap();
        }
        this.words.fill(this.zeroL2, this.lookupL1 / 4, this.lookupL1 / 4 + PAGE_COUNT);
        this.bytes.fill(2, this.storeMap, this.storeMap + Math.ceil(this.abi.null_limit / PAGE));
        this.bytes.fill(2, this.storeMap + Math.floor((guestLimit - 1) / PAGE), this.storeMap + PAGE_COUNT);
    }

    async init(): Promise<void> {
        // Wasm i32 imports expose CPU pointers above 2 GiB as signed JS numbers.
        const kernel = new WebAssembly.Instance(new WebAssembly.Module(this.compiler.kernel()), {env: {
            memory: this.memory, table: this.table, lookup_l1: this.lookupL1,
            thunk_base: 0, thunk_size: 0, miss: (cpu: number, address: number) => this.onMiss(cpu >>> 0, address),
            host_call: () => { throw new Error("WWT host call outside BottleShip thunk dispatch"); },
            single_step: (cpu: number, address: number) => this.singleStep(cpu >>> 0, address >>> 0),
        }});
        this.table.set(0, kernel.exports.miss_entry as WasmFn);
        this.table.set(1, kernel.exports.resume as WasmFn);
        this.kernelRun = kernel.exports.run as WasmFn;
        const helper = this.guestLimit - 0x20000;
        const helperBytes = this.compiler.translate(Uint8Array.of(0xc3), helper, [], this.guestLimit,
            false, 1, this.guestOffset !== 0);
        const { instance } = this.loadModuleSync(helperBytes, "flags");
        const { eflags, eval_cond, page_walk } = instance.exports;
        if (this.shareEflags && this.abi.version === 11 && typeof eflags === "function") {
            this.flagLinker = WwtSharedEflags.create(helperBytes, eflags, this.abi.traps_section);
        }
        if (this.guestOffset && typeof eflags === "function" && typeof eval_cond === "function" && typeof page_walk === "function") {
            this.stagedHelpers = { eflags: eflags as WasmFn, eval_cond: eval_cond as WasmFn, page_walk: page_walk as WasmFn };
        }
        const helperPage = helper >>> 12;
        if (this.abi.fault.SMC_CHECK !== undefined) {
            this.invalidateTranslationPages(helperPage, helperPage + 1);
        } else {
            this.setL1(helperPage, this.zeroL2);
            this.entriesByPage.delete(helperPage);
            this.traps?.remove(helper);
            this.bytes[this.storeMap + helperPage] &= ~STORE_MAP_CODE;
            this.writableCodePages.delete(helperPage);
        }
    }

    nativeAlloc(size: number, alignment = 8): number {
        const start = Math.ceil(this.cursor / alignment) * alignment;
        if (start + size > this.nativeEnd) throw new RangeError("WWT native memory exhausted");
        this.cursor = start + size;
        return start;
    }

    newCpu(): number {
        const A = this.abi.cpu;
        const at = this.recycledCpus.pop() ?? this.nativeAlloc(A.SIZE, 64);
        this.bytes.fill(0, at, at + A.SIZE);
        if (this.wallClock) this.cpus.add(at);
        this.words[(at + A.CODE_WRITABLE) >>> 2] = Number(!this.wallClock || this.writableCodePages.size > 0);
        return at;
    }
    freeCpu(cpu: number): void {
        this.cpus.delete(cpu);
        this.recycledCpus.push(cpu);
    }

    dispose(): void {
        this.disposed = true;
        this.probeEntry?.dispose();
        this.probeEntry = undefined;
        this.warmPackage?.close();
        this.warmRecorder?.close();
        this.wallClock?.dispose();
        this.demandCompiler?.dispose();
        this.demandReuse?.clear();
        this.refreshWallTimers = undefined;
        this.parkExit = undefined;
        this.traps?.clear();
        this.latePePending.length = 0;
        if (this.physx) this.physx.stats.active = false;
        if (this.opcodeAabb) this.opcodeAabb.stats.active = false;
    }

    l1At(page: number): number { return this.words[this.lookupL1 / 4 + page]; }
    setL1(page: number, value: number): void {
        // A republished page can reuse its L2 address after generated code
        // cleared L1. Its earlier slots must not become cache hits again.
        this.writeLookupWord(this.lookupL1 / 4 + page, value);
    }

    private writeLookupWord(word: number, value: number, empty = 0): void {
        const epoch = this.lookupEpoch;
        if (epoch && epoch.value !== 0) {
            const previous = this.words[word];
            // Empty slots cannot have been cached. Zero disables hits after epoch wrap.
            if (previous !== empty && previous !== value) epoch.value = (epoch.value + 1) | 0;
        }
        this.words[word] = value;
    }
    lookup(address: number): number {
        return this.words[this.l1At(address >>> 12) / 4 + (address & (PAGE - 1))];
    }

    setPhysx(binding: PhysxBinding): void {
        if (this.physx) this.physx.stats.active = false;
        for (const page of new Set(binding.splits.map(pc => pc >>> 12))) {
            this.invalidateTranslationPages(page, page + 1);
        }
        this.physx = binding;
        for (const pc of binding.entries.keys()) {
            const slot = this.lookup(pc);
            if (slot > 1) this.wrapPhysxEntry(pc, slot);
        }
    }

    private invalidatePhysx(first: number, end: number): void {
        const binding = this.physx;
        if (!binding?.stats.active) return;
        for (const page of binding.pages) {
            if (page >= first && page < end) {
                binding.stats.active = false;
                return;
            }
        }
    }

    private invalidateOpcodeAabb(first: number, end: number): void {
        const binding = this.opcodeAabb;
        if (!binding?.stats.active) return;
        const pages = binding.pages;
        let hit = false;
        if (end - first <= pages.size) {
            for (let page = first; page < end && !hit; page++) hit = pages.has(page);
        } else {
            for (const page of pages) {
                if (page >= first && page < end) { hit = true; break; }
            }
        }
        if (!hit) return;
        binding.stats.active = false;
        if (this.compiler.codePageBits) {
            for (const watched of pages) this.clearUnusedCodePage(watched);
        }
    }

    private wrapPhysxEntry(pc: number, slot: number): void {
        const binding = this.physx;
        const decide = binding?.stats.active ? binding.entries.get(pc) : undefined;
        if (decide) this.wrapEntry(slot, decide);
    }

    private flushSmc(cpu: number): boolean {
        const { SMC_FIRST_PAGE, SMC_END_PAGE } = this.abi.cpu;
        if (SMC_END_PAGE === undefined) return false;
        const endWord = (cpu + SMC_END_PAGE) >>> 2;
        const end = this.words[endWord];
        if (!end) return false;
        const first = this.words[(cpu + SMC_FIRST_PAGE) >>> 2];
        this.words[endWord] = 0;
        this.invalidateTranslationPages(first, end);
        return true;
    }

    private resumePreempt(cpu: number, eip: number): number {
        const generation = this.translationGeneration;
        const wroteCode = this.flushSmc(cpu);
        if (this.onPreempt?.(cpu, eip) ?? true) {
            this.preemptedEntry = eip;
            return 1;
        }
        if (!wroteCode && (!this.runningKernel || generation === this.translationGeneration)) return 0;
        this.restartAfterSmc = eip;
        return 1;
    }

    private resumeFault(cpu: number, code: number, eip: number, info: number): number {
        const fault = code >>> 0;
        if (fault === this.abi.fault.TF_RESUME) {
            this.flushSmc(cpu);
            this.restartAfterSmc = info >>> 0;
            return this.yieldAddress;
        }
        if (fault === this.abi.fault.SMC_CHECK) {
            return Number(this.invalidateDemandCodeWrite(eip >>> 0, info >>> 0));
        }
        if (fault === this.abi.fault.SMC_EVICT) {
            this.invalidateTranslationPages(info >>> 0, (info >>> 0) + 1);
            return 0;
        }
        if (fault === this.abi.fault.SMC_RESUME && this.onHotSmc) {
            const { SMC_FIRST_PAGE, SMC_END_PAGE } = this.abi.cpu;
            const page = eip >>> 12;
            const singlePage = this.words[(cpu + SMC_FIRST_PAGE) >>> 2] === page &&
                this.words[(cpu + SMC_END_PAGE) >>> 2] === page + 1;
            this.hotSmcHits = singlePage ? (page === this.hotSmcPage ? this.hotSmcHits + 1 : 1) : 0;
            this.hotSmcPage = singlePage ? page : -1;
        }
        const generation = this.translationGeneration;
        const wroteCode = this.flushSmc(cpu);
        if (fault === this.abi.fault.SMC_RESUME) {
            this.restartAfterSmc = eip >>> 0;
            return this.yieldAddress;
        }
        this.translationStats.guestFaults++;
        const next = this.onFault?.(cpu, fault, eip >>> 0, info >>> 0);
        if (next === undefined) throw new Error(`Unhandled WWT exception 0x${(code >>> 0).toString(16)} at 0x${(eip >>> 0).toString(16)}`);
        if (wroteCode && next !== this.yieldAddress && next !== this.stopAddress) {
            this.restartAfterSmc = next;
            return this.yieldAddress;
        }
        return next;
    }

    private unlinkPeModule(module: LinkedPeModule): void {
        for (const page of module.sourcePages) {
            const dependencies = this.linkedPeBySource.get(page)!;
            dependencies.delete(module);
            if (!dependencies.size) {
                this.linkedPeBySource.delete(page);
                if (this.abi.fault.SMC_CHECK !== undefined) this.clearUnusedCodePage(page);
            }
        }
        this.unlinkEntries(module.entries, module.firstSlot);
    }

    private clearUnusedCodePage(page: number): void {
        if (this.demandBySource.has(page) || this.linkedPeBySource.has(page) ||
            (this.compiler.codePageBits && this.opcodeAabb?.stats.active && this.opcodeAabb.pages.has(page)) ||
            [...(this.entriesByPage.get(page) ?? [])].some(pc => this.jumpAliases.has(pc))) return;
        this.bytes[this.storeMap + page] &= ~STORE_MAP_CODE;
        if (this.compiler.codePageBits) {
            const previous = (page - 1) & (PAGE_COUNT - 1);
            this.bytes[this.storeMap + previous] &= ~STORE_MAP_CODE_NEXT;
        }
        this.writableCodePages.delete(page);
    }

    private unlinkDemand(translation: DemandTranslation): void {
        for (const page of translation.source.keys()) {
            const owners = this.demandBySource.get(page)!;
            owners.delete(translation);
            if (!owners.size) {
                this.demandBySource.delete(page);
                this.clearUnusedCodePage(page);
            }
        }
        this.unlinkEntries(translation.entries, translation.firstSlot);
    }

    private unlinkEntries(addresses: Uint32Array, firstSlot: number): void {
        this.translationGeneration++;
        for (let i = 0; i < addresses.length; i++) {
            const pc = addresses[i];
            const slot = firstSlot + i;
            if (this.lookup(pc) === slot) {
                const page = pc >>> 12;
                const l2 = this.l1At(page);
                this.writeLookupWord(l2 / 4 + (pc & (PAGE - 1)), 0);
                const entries = this.entriesByPage.get(page)!;
                entries.delete(pc);
                this.traps?.remove(pc);
                if (!entries.size) {
                    this.setL1(page, this.zeroL2);
                    this.entriesByPage.delete(page);
                }
            }
            if (this.jumpAliases.size) this.removeJumpAliases((_pc, targetSlot) => targetSlot === slot);
            this.table.set(slot, null);
            if (this.functionUnits && slot < this.functionUnits.length) this.functionUnits.set(slot, null);
        }
    }

    private revokeFunctionUnitsAt(address: number): void {
        if (!this.functionUnits) return;
        const page = address >>> 12;
        const owners = this.demandBySource.get(page);
        if (!owners) return;
        let revoked = false;
        for (const owner of owners) {
            if (!owner.functionRegion ||
                !owner.source.get(page)!.some(range => range.start <= address && address < range.end)) continue;
            this.unlinkDemand(owner);
            revoked = true;
        }
        if (revoked) this.publishCodeWritePolicy();
    }

    private clearFunctionAdmissions(first: number, end: number): void {
        if (this.unitAdmission) {
            for (let i = 0; i < this.unitAdmission.length; i++) {
                const page = this.unitAdmission[i] >>> 12;
                // The recognizer reads neighboring pages for loops and Jcc.
                if (page + FUNCTION_REGION_PAGES >= first && page - 1 < end) this.unitAdmission[i] = 0;
            }
        }
    }

    private invalidateDemandCodeWrite(start: number, size: number): boolean {
        if (!size || start >= this.guestLimit) return false;
        const end = Math.min(this.guestLimit, start + size);
        let invalidated = this.removeJumpAliasesForWrite(start, end);
        this.invalidateOpcodeAabb(start >>> 12, Math.ceil(end / PAGE));
        for (let page = start >>> 12; page <= (end - 1) >>> 12; page++) {
            const owners = this.demandBySource.get(page);
            if (owners) for (const translation of owners) {
                if (!translation.source.get(page)!.some(range => range.start < end && start < range.end)) continue;
                this.unlinkDemand(translation);
                invalidated = true;
            }
            const peModules = this.linkedPeBySource.get(page);
            if (peModules) for (const module of peModules) {
                this.unlinkPeModule(module);
                invalidated = true;
            }
        }
        if (invalidated) {
            this.clearFunctionAdmissions(start >>> 12, Math.ceil(end / PAGE));
            this.publishCodeWritePolicy();
        }
        return invalidated;
    }

    invalidateTranslationPages(first: number, end: number): boolean {
        this.clearFunctionAdmissions(first, end);
        this.invalidatePhysx(first, end);
        this.invalidateOpcodeAabb(first, end);
        let invalidated = this.jumpAliases.size > 0 && this.removeJumpAliases(pc => (pc >>> 12) >= first && (pc >>> 12) < end);
        for (let page = first; page < end && this.linkedPeBySource.size; page++) {
            const dependencies = this.linkedPeBySource.get(page);
            if (dependencies) for (const module of dependencies) {
                this.unlinkPeModule(module);
                invalidated = true;
            }
        }
        if (this.abi.fault.SMC_CHECK !== undefined) {
            const pages = end - first > this.demandBySource.size
                ? this.demandBySource.keys()
                : (function* () { for (let page = first; page < end; page++) yield page; })();
            for (const page of pages) {
                if (page < first || page >= end) continue;
                const owners = this.demandBySource.get(page);
                if (!owners) continue;
                for (const translation of owners) this.unlinkDemand(translation);
                invalidated = true;
            }
            this.publishCodeWritePolicy();
            return invalidated;
        }
        // A region can inline or directly link any entry in its source window.
        // A separate translation rooted anywhere in that window can publish entries.
        const fullReset = first === 0 && end >= Math.ceil(this.guestLimit / PAGE);
        const reach = this.abi.fault.SMC_RESUME === undefined && !this.wallClock ? 0 : this.regionWindow / PAGE;
        first = Math.max(0, first - Math.max(1, reach));
        end = Math.min(PAGE_COUNT, end + reach);
        if (this.jumpAliases.size) invalidated = this.removeJumpAliases(() => true) || invalidated;
        for (let page = first; page < end; page++) {
            if (this.l1At(page) !== this.zeroL2) {
                this.setL1(page, this.zeroL2);
                invalidated = true;
            }
            const entries = this.entriesByPage.get(page);
            if (entries && this.traps) for (const pc of entries) this.traps.remove(pc);
            this.entriesByPage.delete(page);
            if (this.wallClock) {
                this.bytes[this.storeMap + page] &= ~STORE_MAP_CODE;
                this.writableCodePages.delete(page);
            }
        }
        if (fullReset) this.traps?.clear();
        this.publishCodeWritePolicy();
        return invalidated;
    }

    enableMmio(): boolean {
        if (this.guestOffset) throw new Error("Relocated RAM has no external MMIO support");
        if (this.wallClock) throw new Error("This device needs MMIO. Select protected WWT mode.");
        if (this.guestMmio) return false;
        this.guestMmio = true;
        while (this.linkedPeBySource.size) {
            const modules = this.linkedPeBySource.values().next().value!;
            this.unlinkPeModule(modules.values().next().value!);
        }
        // Generated modules enter through L1. Clearing every root removes
        // future entries into the old code. WwtCpu also unwinds active
        // Wasm frames, which can still hold direct intra-module links.
        for (const page of this.entriesByPage.keys()) {
            this.setL1(page, this.zeroL2);
            this.bytes[this.storeMap + page] &= ~1;
        }
        this.entriesByPage.clear();
        return true;
    }

    setParkExit(address: number, publish: (cpu: number, pc: number) => void): () => void {
        if (!Number.isInteger(address) || address <= 0 || address + 1 >= this.guestLimit) {
            throw new RangeError("Invalid WWT scheduler park address");
        }
        if (this.parkExit) this.invalidateParkEntry(this.parkExit.address);
        const binding = { address, publish };
        this.parkExit = binding;
        this.revokeFunctionUnitsAt(address);
        const slot = this.lookup(address);
        if (slot > 1) this.wrapParkEntry(address, slot);
        return () => {
            if (this.parkExit !== binding) return;
            this.parkExit = undefined;
            this.invalidateParkEntry(address);
        };
    }

    private invalidateParkEntry(address: number): void {
        this.invalidateTranslationPages(address >>> 12, ((address + 1) >>> 12) + 1);
    }

    private isParkInstruction(address: number): boolean {
        return this.guestBytes[address] === 0xeb && this.guestBytes[address + 1] === 0xfe;
    }

    private wrapParkEntry(address: number, slot: number): void {
        const binding = this.parkExit;
        if (binding?.address !== address || !this.isParkInstruction(address)) return;
        const decide = (cpu: number): number => {
            if (!this.isParkInstruction(address) || this.canExecute?.(address) === false ||
                ((address & (PAGE - 1)) === PAGE - 1 && this.canExecute?.(address + 1) === false)) {
                this.invalidateParkEntry(address);
                this.restartAfterSmc = address;
                return this.yieldAddress;
            }
            if (this.parkExit !== binding) return 0;
            // Give the scheduler a boundary even if the current thread has not
            // completed its transition into a wait state.
            binding.publish(cpu, address);
            return this.yieldAddress;
        };
        this.wrapEntry(slot, decide);
    }

    private wrapEntry(slot: number, decide: (cpu: number) => number): void {
        const original = this.table.get(slot);
        if (typeof original !== "function") throw new Error("Missing WWT translation entry");
        const body = [1, 1, 0x7f, 0x20, 0, 0x10, 0, 0x22, 1, 0x04, 0x40,
            0x20, 1, 0x0f, 0x0b, 0x20, 0, 0x12, 1, 0x0b];
        const name = (value: string) => [value.length, ...new TextEncoder().encode(value)];
        const section = (id: number, data: number[]) => [id, data.length, ...data];
        const imported = (field: string) => [...name("env"), ...name(field), 0, 0];
        this.entryTrampoline ??= new WebAssembly.Module(Uint8Array.of(
            0, 97, 115, 109, 1, 0, 0, 0,
            ...section(1, [1, 0x60, 1, 0x7f, 1, 0x7f]),
            ...section(2, [2, ...imported("decide"), ...imported("original")]),
            ...section(3, [1, 0]), ...section(7, [1, ...name("enter"), 0, 2]),
            ...section(10, [1, body.length, ...body]),
        ));
        const wrapped = new WebAssembly.Instance(this.entryTrampoline, { env: { decide: (cpu: number) => decide(cpu >>> 0), original } });
        // A probe or scheduler wrapper must observe all entries to this PC.
        this.functionUnits?.set(slot, null);
        this.table.set(slot, wrapped.exports.enter as WasmFn);
    }

    /**
     * A miss on a direct JMP reuses its target's translation. Translated, the JMP is an
     * exit from its own region whenever the target lies outside it, and an exit returns the
     * target to the caller, which then unwinds every frame to the dispatcher. HLE export
     * bodies redirected to inline stubs are exactly that shape, on the hottest calls.
     */
    private aliasJump(cpu: number, address: number): number {
        if (!this.wallClock || this.aliasDepth !== 0 || (address & (PAGE - 1)) > PAGE - 5) return 0;
        const b = this.bytes;
        let target: number;
        if (b[address] === 0xe9) {
            target = (address + 5 + (b[address + 1] | (b[address + 2] << 8) | (b[address + 3] << 16) | (b[address + 4] << 24))) >>> 0;
        } else if (b[address] === 0xeb) {
            target = (address + 2 + ((b[address + 1] << 24) >> 24)) >>> 0;
        } else {
            return 0;
        }
        if (target === address || target < this.abi.null_limit || target >= this.guestLimit ||
            (this.canExecute && !this.canExecute(target))) return 0;
        let slot = this.lookup(target);
        if (!slot) {
            this.aliasDepth++;
            try { slot = this.translateAt(cpu, target); } finally { this.aliasDepth--; }
        }
        if (slot <= 1 || this.jumpAliases.has(target)) return 0;
        this.installEntry(address, slot);
        this.jumpAliases.set(address, slot);
        this.jumpAliasPages.set(address >>> 12, (this.jumpAliasPages.get(address >>> 12) ?? 0) + 1);
        this.markCodePage(address >>> 12);
        this.translationStats.jumpAliases++;
        return slot;
    }

    private removeJumpAlias(pc: number, slot: number): void {
        if (this.jumpAliases.delete(pc)) {
            const left = (this.jumpAliasPages.get(pc >>> 12) ?? 1) - 1;
            if (left > 0) this.jumpAliasPages.set(pc >>> 12, left);
            else this.jumpAliasPages.delete(pc >>> 12);
        }
        this.traps?.remove(pc);
        const page = pc >>> 12;
        const l2 = this.l1At(page);
        if (l2 !== this.zeroL2 && this.words[l2 / 4 + (pc & (PAGE - 1))] === slot) {
            this.writeLookupWord(l2 / 4 + (pc & (PAGE - 1)), 0);
            this.entriesByPage.get(page)?.delete(pc);
        }
        if (this.compiler.codePageBits) this.clearUnusedCodePage(page);
    }

    private removeJumpAliasesForWrite(start: number, end: number): boolean {
        if (!this.jumpAliases.size) return false;
        // A store may start up to four bytes after the first byte of a JMP.
        const first = Math.max(0, start - 4);
        let touched = false;
        for (let page = first >>> 12; page <= (end - 1) >>> 12; page++) {
            if (this.jumpAliasPages.has(page)) { touched = true; break; }
        }
        if (!touched) return false;
        if (!this.indexedJumpAliases || end - first >= this.jumpAliases.size) {
            return this.removeJumpAliases(pc => pc < end && pc + 5 > start);
        }
        let removed = false;
        for (let pc = first; pc < end; pc++) {
            const slot = this.jumpAliases.get(pc);
            if (slot === undefined) continue;
            this.removeJumpAlias(pc, slot);
            removed = true;
        }
        return removed;
    }

    private removeJumpAliases(match: (pc: number, targetSlot: number) => boolean): boolean {
        let removed = false;
        for (const [pc, slot] of this.jumpAliases) {
            if (!match(pc, slot)) continue;
            this.removeJumpAlias(pc, slot);
            removed = true;
        }
        return removed;
    }

    private zeroRunEnd(address: number, end: number): number {
        const words = ZERO_RUN >>> 2;
        let run = 0;
        for (let word = (address + 3) >>> 2, last = end >>> 2; word < last; word++) {
            if (this.guestWords[word] !== 0) {
                run = 0;
            } else if (++run === words) {
                return Math.min(end, Math.max((word + 1 - words) << 2, address + MAX_INSTRUCTION_BYTES));
            }
        }
        return end;
    }

    private preparedDemand?: Map<number, PreparedDemand>;
    stagedDemandHits = 0;

    seedPreparedDemand(entries: ReadonlyMap<number, PreparedDemand>): void {
        this.preparedDemand = new Map(entries);
    }

    private installPreparedDemand(address: number, end: number): number {
        const prepared = this.preparedDemand?.get(address);
        if (!prepared) return 0;
        this.preparedDemand!.delete(address);
        const limit = address + prepared.bytes.length;
        if (limit > end || this.guestMmio || !prepared.bytes.every((byte, i) => this.guestBytes[address + i] === byte)) {
            return 0;
        }
        try {
            this.installCompiledModule(prepared.module, "staged", pc =>
                pc >= address && pc < limit && (this.canExecute?.(pc) ?? true), undefined, true, address);
            this.stagedDemandHits++;
            return this.lookup(address);
        } catch {
            return 0;
        }
    }

    private readonly returnPrefetched = new Set<number>();
    private idleReturnScanUntil = 0;

    private isReturnSite(ret: number): boolean {
        const b = this.guestBytes;
        if (ret < this.abi.null_limit + 6 || ret >= this.guestLimit) return false;
        const call = b[ret - 5] === 0xe8 ||
            (b[ret - 6] === 0xff && (b[ret - 5] === 0x15 || ((b[ret - 5] & 0xf8) === 0x90 && b[ret - 5] !== 0x94))) ||
            (b[ret - 2] === 0xff && ((b[ret - 1] & 0xf8) === 0xd0 || ((b[ret - 1] & 0xf8) === 0x10 && b[ret - 1] !== 0x14 && b[ret - 1] !== 0x15))) ||
            (b[ret - 3] === 0xff && (b[ret - 2] & 0xf8) === 0x50 && b[ret - 2] !== 0x54);
        return call && (!this.canExecute || (this.canExecute(ret) && this.canExecute(ret - 1)));
    }

    private prefetchReturns(cpu: number): void {
        const pool = this.demandCompiler;
        if (!pool?.available || !this.wallClock || this.guestMmio || this.guestOffset || this.warmRecorder ||
            this.physx?.stats.active) return;
        const now = performance.now();
        if (now < this.idleReturnScanUntil) return;
        const esp = this.words[(cpu + this.abi.cpu.GPR + 16) >>> 2];
        if (esp < this.abi.null_limit || esp > this.guestLimit - RETURN_SCAN_WORDS * 4 || esp & 3) return;
        if (this.returnPrefetched.size > MAX_RETURN_MEMORY) this.returnPrefetched.clear();
        const view = new DataView(this.guestBytes.buffer, this.guestBytes.byteOffset);
        let submitted = 0;
        for (let i = 0; i < RETURN_SCAN_WORDS && submitted < MAX_RETURN_PREFETCH; i++) {
            const ret = view.getUint32(esp + i * 4, true);
            if (!pool.hasIdleWorker) break;
            if (this.returnPrefetched.has(ret) || this.lookup(ret) || !this.isReturnSite(ret)) continue;
            const codeEnd = this.codeEnd?.(ret) ?? this.guestLimit;
            if (codeEnd >= this.guestLimit || this.isWritableCodePage(ret >>> 12)) continue;
            const end = Math.min(ret + this.regionWindow, codeEnd);
            const known: number[] = [];
            for (let page = ret >>> 12; page <= (end - 1) >>> 12; page++) {
                const entries = this.entriesByPage.get(page);
                if (entries && this.l1At(page) !== this.zeroL2) for (const pc of entries) {
                    if (pc > ret && pc < end) known.push(pc);
                }
            }
            const snapshot = this.guestBytes.slice(ret, end);
            this.returnPrefetched.add(ret);
            this.translationStats.returnPrefetchSubmitted++;
            pool.submit({ address: ret, code: snapshot, known, guestLimit: this.guestLimit, opt: this.poolOpt ?? this.regionOpt },
                result => this.installBackgroundDemand(ret, snapshot, result));
            submitted++;
        }
        if (!submitted && pool.hasIdleWorker) this.idleReturnScanUntil = now + IDLE_RETURN_SCAN_MS;
    }

    enableColdInterpreter(): void {
        this.interpretColdCode = this.abi.version === 11 && !!this.wallClock && !this.guestOffset;
    }

    enableDemandPool(): void {
        if (this.wallClock && typeof Worker === "function") this.demandCompiler ??= new WwtDemandCompiler(this.compiler);
    }

    private installBackgroundDemand(address: number, code: Uint8Array, result: DemandCompileResult, foregroundSlot?: number): void {
        const stats = this.translationStats;
        if (!result.module) {
            stats.demandPoolFailed++;
            return;
        }
        stats.demandPoolTranslateMs += result.translateMs;
        stats.demandPoolCompileMs += result.compileMs;
        const end = address + code.length;
        if (end > (this.codeEnd?.(address) ?? this.guestLimit) || this.guestMmio || this.physx?.stats.active) {
            return;
        }
        const started = performance.now();
        try {
            const [section] = WebAssembly.Module.customSections(result.module, this.abi.funcs_section);
            if (!section) return;
            const entries = new Uint32Array(section).subarray(1);
            let missing = 0;
            for (const pc of entries) {
                if (pc < address || pc >= end || !(this.canExecute?.(pc) ?? true)) return;
                if (!this.lookup(pc)) missing++;
            }
            const replace = foregroundSlot !== undefined && this.lookup(address) === foregroundSlot ? address : undefined;
            if (!missing && replace === undefined) return;
            if (!this.sameDemandSource(result.module, address, code)) return;
            this.installCompiledModule(result.module, address.toString(16), undefined, undefined, true, address,
                false, replace);
            stats.demandPoolInstalled++;
            if (replace !== undefined) stats.demandPoolReplaced++;
            stats.demandPoolEntries += missing;
        } catch {
            stats.demandPoolFailed++;
        } finally {
            stats.demandPoolInstallMs += performance.now() - started;
        }
    }

    private sameDemandSource(module: WebAssembly.Module, address: number, code: Uint8Array): boolean {
        const [section] = WebAssembly.Module.customSections(module, "wwt.smc_ranges");
        const end = address + code.length;
        const guest = this.guestBytes;
        if (!section || section.byteLength % 8) {
            for (let i = 0; i < code.length; i++) {
                if (guest[address + i] !== code[i]) return false;
            }
            return true;
        }
        const ranges = new Uint32Array(section);
        for (let r = 0; r < ranges.length; r += 2) {
            const first = Math.max(address, ranges[r]);
            const last = Math.min(end, ranges[r + 1]);
            for (let at = first; at < last; at++) {
                if (guest[at] !== code[at - address]) return false;
            }
        }
        return true;
    }

    private compileDemand(input: Uint8Array, address: number, known: number[], opt: number, calls: number[] = []):
        { module: WebAssembly.Module; wasm?: Uint8Array<ArrayBuffer>; built: number } {
        const cache = this.demandReuse;
        const reuse = cache?.lookup(address, input, known, calls, opt);
        if (reuse?.module) return { module: reuse.module, built: performance.now() };

        const wasm = this.compiler.translate(input, address, known, this.guestLimit, this.guestMmio, opt,
            this.guestOffset !== 0, this.stagedHelpers !== undefined, calls);
        const built = performance.now();
        const module = this.compileDemandBytes(wasm);
        if (reuse) cache!.remember(reuse.site, address, input, reuse.known, calls, opt, module, wasm.byteLength);
        return { module, wasm, built };
    }

    private demandSuperblockEnd(address: number, end: number, codeEnd: number): number {
        const firstPage = address >>> 12;
        const pageEnd = Math.min(end, (firstPage + 1) * PAGE);
        if (!this.wideDemandSuperblocks || codeEnd >= this.guestLimit || this.abi.fault.SMC_CHECK === undefined) {
            return pageEnd;
        }
        // Only widen within the current executable range and across read-only
        // pages. Keep the park trampoline as an external dispatch boundary.
        const park = this.parkExit?.address ?? 0;
        const limit = Math.min(end, (firstPage + MAX_DEMAND_SUPERBLOCK_PAGES) * PAGE, park > address ? park : end);
        let next = Math.min(pageEnd, limit);
        while (next < limit) {
            if (this.isWritableCodePage(next >>> 12) || this.canExecute?.(next) === false) break;
            next = Math.min(next + PAGE, limit);
        }
        return next;
    }

    // A yielded loop can re-enter below its original function entry. Give
    // discovery a small read-only prefix so backwards calls can remain direct.
    private compileResumedLoop(address: number, end: number): Uint8Array<ArrayBuffer> | undefined {
        const page = address >>> 12;
        const entries = this.entriesByPage.get(page);
        if (!entries || (this.parkExit && this.parkExit.address >>> 12 === page)
            || (this.probeEntry && this.probeEntry.pc >>> 12 === page)
            || (this.opcodeAabb?.stats.active && this.opcodeAabb.pages.has(page))) return;
        const floor = Math.max(page * PAGE, address - FOREGROUND_DEMAND_WINDOW);
        let base = address;
        const external = [];
        for (const pc of entries) {
            if (pc < floor || pc >= end) continue;
            if (this.isDemandEntry(pc)) base = Math.min(base, pc);
            else external.push(pc);
        }
        if (base === address || !this.canExecute?.(base) || this.codeEnd?.(base) !== this.codeEnd?.(address)) return;
        const bytes = this.guestBytes.subarray(base, Math.min(end, address + FOREGROUND_DEMAND_WINDOW));
        return this.compiler.translate(bytes, address, external, this.guestLimit,
            false, 1, false, false, [], true, undefined, false, base);
    }

    private isDemandEntry(pc: number): boolean {
        const owners = this.demandBySource.get(pc >>> 12);
        if (!owners || pc === this.parkExit?.address || pc === this.probeEntry?.pc) return false;
        const slot = this.lookup(pc);
        for (const owner of owners) {
            const index = slot - owner.firstSlot;
            if (owner.entries[index] === pc) return true;
        }
        return false;
    }

    private admitFunctionRegion(cpu: number, address: number, now: number): boolean {
        const admissions = this.unitAdmission;
        if (!admissions) return false;
        const index = Math.imul(address ^ (address >>> 12), 0x9e3779b1) >>> 20;
        // A WWT miss normally publishes an entry immediately. A subsequent
        // arrival hits that entry, so the first miss is the opportunity to
        // try. The table remembers failed attempts until code invalidation.
        if (admissions[index] === address) return false;
        if (now >= this.unitAdmissionDeadline) {
            this.unitAdmissionDeadline = now + 1000;
            this.unitAdmissionAttempts = 0;
        }
        if (this.unitAdmissionAttempts >= MAX_FUNCTION_ATTEMPTS_PER_SECOND) return false;

        const esp = this.words[(cpu + this.abi.cpu.GPR + 16) >>> 2];
        if (esp < this.abi.null_limit || esp > this.guestLimit - 4) return false;
        const view = new DataView(this.guestBytes.buffer);
        const ret = view.getUint32(esp, true);
        const call = ret - 5;
        if (call < this.abi.null_limit || ret > this.guestLimit ||
            (call >>> 12) !== ((ret - 1) >>> 12) ||
            !this.canExecute?.(call) || !this.canExecute(ret - 1) ||
            this.guestBytes[call] !== 0xe8 || ((ret + view.getInt32(call + 1, true)) >>> 0) !== address) return false;

        admissions[index] = address;
        this.unitAdmissionAttempts++;
        return true;
    }

    private compileFunctionRegion(cpu: number, address: number, codeEnd: number, now: number, opt: number):
        { wasm: Uint8Array<ArrayBuffer>; built: number } | undefined {
        const page = address >>> 12;
        if (!this.wallClock || this.warmRecorder || this.guestOffset || this.physx?.stats.active ||
            this.guestMmio || codeEnd >= this.guestLimit || this.isWritableCodePage(page) ||
            !this.admitFunctionRegion(cpu, address, now)) return;

        const park = this.parkExit?.address;
        const canInclude = (first: number, last: number) => first >= this.abi.null_limit &&
            !this.isWritableCodePage(first >>> 12) && this.codeEnd?.(first) === codeEnd &&
            this.canExecute?.(first) && this.canExecute?.(last);

        let begin = page * PAGE;
        if (!canInclude(begin, Math.min(codeEnd, begin + PAGE) - 1)) begin = address;
        if (!canInclude(begin, Math.min(codeEnd, (page + 1) * PAGE) - 1)) return;
        // A loop may branch backwards into the preceding page of the section.
        if (begin === page * PAGE && canInclude(begin - PAGE, begin - 1)) begin -= PAGE;
        let end = Math.min(codeEnd, (page + 1) * PAGE);
        const limit = Math.min(codeEnd, (page + FUNCTION_REGION_PAGES) * PAGE);
        while (end < limit && canInclude(end, Math.min(limit, end + PAGE) - 1)) {
            end = Math.min(limit, end + PAGE);
        }
        if (park !== undefined && park >= begin && park < end) {
            if (park === address) return;
            if (park < address) begin = park + 1;
            else end = park;
        }

        const boundaries = [];
        for (let p = begin >>> 12; p <= (end - 1) >>> 12; p++) {
            for (const pc of this.entriesByPage.get(p) ?? []) {
                if (pc < begin || pc >= end) continue;
                if (!this.isDemandEntry(pc) || !this.functionUnits?.get(this.lookup(pc))) boundaries.push(pc);
            }
        }
        if (this.probeEntry) boundaries.push(this.probeEntry.pc);
        if (this.opcodeAabb?.stats.active) boundaries.push(...this.opcodeAabb.entries.map(entry => entry.pc));
        this.translationStats.functionRegionAttempts++;
        try {
            const wasm = this.compiler.translate(this.guestBytes.subarray(begin, end), begin,
                boundaries, this.guestLimit, false, opt, false, false, [], true, address, true);
            const built = performance.now();
            const module = this.compileDemandBytes(wasm);
            this.installCompiledModule(module, address.toString(16), pc => pc === address,
                undefined, true, address, true);
            this.translationStats.functionRegions++;
            return { wasm, built };
        } catch {
            // Unbounded or unsupported decoding goes through regular demand.
            return;
        }
    }

    setGraphicsPresentClock(lastPresentMs: () => number): void {
        this.lastGraphicsPresentMs = lastPresentMs;
    }

    private frameDemandBudgetReached(now: number): boolean {
        const frameMs = this.lastGraphicsPresentMs?.() ?? 0;
        if (frameMs === 0 || now - frameMs >= GRAPHICS_PRESENT_MAX_AGE_MS) return false;
        const stats = this.translationStats;
        const cost = stats.compilerMs + stats.installMs;
        if (this.budgetFrameMs !== frameMs) {
            this.budgetFrameMs = frameMs;
            this.budgetFrameCostMs = cost;
            return false;
        }
        if (cost - this.budgetFrameCostMs < FRAME_DEMAND_BUDGET_MS) return false;
        stats.frameBudgetMisses++;
        return true;
    }

    private interpretAt(cpu: number, address: number): boolean {
        if (!this.wallClock || this.guestOffset || this.guestMmio || !this.evalFlags || this.warmRecorder ||
            this.aliasDepth || this.runDepth !== 1 || this.interpreting ||
            this.physx?.stats.active || this.opcodeAabb?.stats.active || this.interpRefused.has(address)) return false;
        const A = this.abi.cpu;
        if (this.words[(cpu + A.EFLAGS_SYS) >>> 2] & 0x100) return false;
        const now = performance.now();
        if (now - this.interpWindowStart >= INTERP_WINDOW_MS) {
            this.interpWindowStart = now;
            this.interpWindowMs = 0;
        } else if (this.interpWindowMs >= INTERP_WINDOW_BUDGET_MS) {
            this.translationStats.interpWindowCapped++;
            return false;
        }
        const visits = this.interpVisits.get(address) ?? 0;
        const pending = this.interpPending.has(address);
        if (visits >= (pending ? INTERP_POOL_VISITS : INTERP_ENTRY_VISITS)) return false;
        const cost = this.interpCost.get(address) ?? 0;
        if (pending && cost >= INTERP_ENTRY_INSTRUCTIONS) {
            this.translationStats.interpCostCapped++;
            return false;
        }
        if (this.interpVisits.size >= INTERP_MEMORY) this.interpVisits.clear();
        if (this.interpCost.size >= INTERP_MEMORY) this.interpCost.clear();
        if (this.interpRefused.size >= INTERP_MEMORY) this.interpRefused.clear();
        this.interpVisits.set(address, visits + 1);
        const interpreter = this.interpreter ??= new WwtInterpreter({
            words: this.words, bytes: this.bytes, view: new DataView(this.memory.buffer),
            guestLimit: this.guestLimit - 16, nullLimit: this.abi.null_limit, storeMap: this.storeMap,
            stopAddress: this.stopAddress, yieldAddress: this.yieldAddress, cpuLayout: A, cpuSize: A.SIZE,
            lookup: pc => this.lookup(pc),
            boundary: pc => pc === this.parkExit?.address || pc === this.probeEntry?.pc,
            canExecute: pc => this.canExecute?.(pc) ?? true,
            call: (slot, state) => (this.table.get(slot) as WasmFn)(state),
            eflags: state => this.eflags(state),
        });
        const started = performance.now();
        const callsBefore = interpreter.calls;
        let result;
        this.interpreting = true;
        try {
            result = interpreter.run(cpu, address, this.eflags(cpu), INTERP_BUDGET);
        } finally {
            this.interpreting = false;
        }
        const stats = this.translationStats;
        const spent = performance.now() - started;
        stats.interpMs += spent;
        this.interpWindowMs += spent;
        if (spent > 5) { stats.interpSlowRuns++; stats.interpSlowMs += spent; }
        if (spent > stats.interpMaxMs) {
            stats.interpMaxMs = spent; stats.interpMaxAt = address; stats.interpMaxStop = result.stop;
            stats.interpMaxExecuted = result.executed; stats.interpMaxCalls = interpreter.calls - callsBefore;
        }
        stats.interpCalls = interpreter.calls;
        if (result.stop === InterpStop.Unsupported) this.noteInterpFailure(interpreter.failAt);
        if (!result.executed) {
            this.interpRefused.add(address);
            stats.interpUnsupported++;
            if (result.stop !== InterpStop.Unsupported || interpreter.lastRolledBack) {
                stats.interpRollbacks++;
                if (result.stop === InterpStop.Budget) stats.interpRollbackBudget++;
                else if (result.stop === InterpStop.Hot) stats.interpRollbackHot++;
                else stats.interpRollbackUnsupported++;
            }
            return false;
        }
        if (result.stop === InterpStop.Translated) stats.interpStopTranslated++;
        else if (result.stop === InterpStop.Return) stats.interpStopReturn++;
        else if (result.stop === InterpStop.Special) stats.interpStopSpecial++;
        else {
            stats.interpMidExits++;
            if (this.interpMidExitEips.size >= INTERP_MEMORY) this.interpMidExitEips.clear();
            this.interpMidExitEips.add(result.eip);
        }
        stats.interpRuns++;
        if (pending) stats.interpPoolRuns++;
        this.interpCost.set(address, cost + result.executed);
        stats.interpInstructions += result.executed;
        if (result.stop === InterpStop.Unsupported) this.interpRefused.add(result.eip);
        else if (result.stop === InterpStop.Hot) this.interpVisits.set(result.eip, INTERP_ENTRY_VISITS);
        return true;
    }

    private submitColdDemand(address: number, end: number): void {
        const pool = this.demandCompiler;
        if (!pool?.available || pool.queued >= INTERP_POOL_QUEUE || this.interpPending.has(address) ||
            this.guestMmio || this.physx?.stats.active || this.lookup(address)) return;
        const known: number[] = [];
        for (let page = address >>> 12; page <= (end - 1) >>> 12; page++) {
            const entries = this.entriesByPage.get(page);
            if (entries && this.l1At(page) !== this.zeroL2) for (const pc of entries) {
                if (pc > address && pc < end) known.push(pc);
            }
        }
        const snapshot = this.guestBytes.slice(address, end);
        const stats = this.translationStats;
        this.interpPending.add(address);
        stats.interpPoolSubmitted++;
        pool.submit({ address, code: snapshot, known, guestLimit: this.guestLimit, opt: this.poolOpt ?? this.regionOpt },
            result => {
                this.interpPending.delete(address);
                const before = this.lookup(address);
                this.installBackgroundDemand(address, snapshot, result);
                if (!before && this.lookup(address)) stats.interpPoolInstalled++;
            });
    }

    private translateAt(cpu: number, address: number): number {
        let observedIndirect = false;
        if (this.unitIndirectTarget && this.unitIndirectTarget.value !== 0) {
            observedIndirect = (this.unitIndirectTarget.value >>> 0) === address;
            this.unitIndirectTarget.value = 0;
            if (observedIndirect) this.translationStats.indirectUnitHints++;
        }
        if (address >= this.guestLimit || (this.canExecute && !this.canExecute(address))) {
            this.words[(cpu + this.abi.cpu.EIP) >>> 2] = this.resumeFault(cpu, this.abi.fault.ACCESS_VIOLATION_EXECUTE, address, address);
            return 1;
        }
        if (!(globalThis as { __wwtNoJumpAlias?: boolean }).__wwtNoJumpAlias) {
            const alias = this.aliasJump(cpu, address);
            if (alias) return alias;
        }
        let codeEnd = this.codeEnd?.(address) ?? this.guestLimit;
        if (this.physx?.stats.active) {
            for (const split of this.physx.splits) {
                if (address < split) codeEnd = Math.min(codeEnd, split);
            }
        }
        const native = this.opcodeAabb;
        if (native?.stats.active && (native as { splitEntries?: boolean }).splitEntries) {
            for (const entry of native.entries) {
                if (address < entry.pc) codeEnd = Math.min(codeEnd, entry.pc);
            }
        }
        let end = Math.min(address + this.regionWindow, codeEnd, this.guestLimit);
        if (codeEnd >= this.guestLimit) {
            // Runtime-generated code can share an allocation with writable data.
            // Keep the speculative decode local, including a straddling instruction.
            if (this.wallClock) end = Math.min(end, (address & -PAGE) + PAGE + MAX_INSTRUCTION_BYTES - 1);
            end = this.zeroRunEnd(address, end);
        }
        const preparedSlot = this.installPreparedDemand(address, end);
        if (preparedSlot) return preparedSlot;
        if (this.interpretColdCode && this.interpretAt(cpu, address)) {
            if ((this.interpVisits.get(address) ?? 0) >= INTERP_ENTRY_VISITS) this.submitColdDemand(address, end);
            return 1;
        }
        if (this.interpMidExitEips.delete(address)) this.translationStats.interpMidExitCompiles++;
        // Cold misses after a staged handoff run synchronously on the game worker.
        // Keep prepared regions intact and bound the input for unprepared code.
        if (this.guestOffset) end = Math.min(end, address + STAGED_DEMAND_WINDOW);
        let known: number[] = [];
        for (let page = address >>> 12; page <= (end - 1) >>> 12; page++) {
            const entries = this.entriesByPage.get(page);
            if (entries && this.l1At(page) !== this.zeroL2) for (const pc of entries) {
                if (pc > address && pc < end) known.push(pc);
            }
        }
        // A probe that rejected unit admission must also remain a boundary
        // in the regular demand bundle that replaces it.
        const probe = this.probeEntry?.pc;
        if (probe !== undefined && probe > address && probe < end && !known.includes(probe)) known.push(probe);
        const start = performance.now();
        const flags = this.warmPackage || this.warmRecorder || this.hotBlocks
            ? this.compiler.flags(this.guestLimit, this.guestMmio) >>> 0 : 0;
        const portableFlags = this.warmPackage ? this.compiler.portableFlags(flags) : flags;
        let wasm: Uint8Array<ArrayBuffer> | undefined;
        const pool = this.demandCompiler;
        const split = pool?.available && !this.guestMmio &&
            !this.physx?.stats.active && end - address > FOREGROUND_DEMAND_WINDOW;
        let foreground = split;
        let tryWarm = true;
        let deferredBundle: { end: number; known: number[]; calls: number[] } | undefined;
        let compiled: WebAssembly.Module;
        let built: number;
        for (;;) {
            const code = this.guestBytes.subarray(address, end);
            const foregroundEnd = foreground ? address + FOREGROUND_DEMAND_WINDOW : end;
            const input = foreground ? code.subarray(0, FOREGROUND_DEMAND_WINDOW) : code;
            const inputEntries = foreground ? known.filter(pc => pc < foregroundEnd) : known;
            let cachedEnd = end;
            let cached = tryWarm ? this.warmPackage?.lookupDemand(address, code, known, flags, this.regionOpt, portableFlags) : undefined;
            if (!cached && tryWarm && foreground) {
                cached = this.warmPackage?.lookupDemand(address, input, inputEntries, flags, this.regionOpt, portableFlags);
                cachedEnd = foregroundEnd;
            }
            if (cached) {
                try {
                    built = performance.now();
                    this.installCompiledModule(cached, address.toString(16),
                        pc => pc >= address && pc < cachedEnd && (this.canExecute?.(pc) ?? true), undefined, this.wallClock !== undefined, address);
                    this.warmPackage!.stats.demandHits++;
                    break;
                } catch {
                    this.warmPackage!.stats.errors++;
                }
            }
            // After a graphics frame has used its budget, compile the entry it needs
            // and let the existing split worker build the larger region.
            const limitRegions = split && (this.splitDemandBudget ||
                (tryWarm && this.wallClock && !this.warmRecorder && this.frameDemandBudgetReached(start)));
            // An indirect miss already uses the canonical call-site cache.
            // Speculating on its target here adds a second translation even
            // when the target has neither stack slots nor local direct calls.
            if (tryWarm && !limitRegions &&
                this.compiler.supportsFunctionRegions && !observedIndirect) {
                const region = this.compileFunctionRegion(cpu, address, codeEnd, start, 1);
                if (region) {
                    ({ wasm, built } = region);
                    break;
                }
            }
            // A bounded split miss uses the short foreground window. Building an
            // optimized call region here would bypass that window and its worker job.
            if (tryWarm && !limitRegions && this.wallClock &&
                !this.warmRecorder && !this.physx?.stats.active && !this.guestMmio) {
                const page = address >>> 12;
                const regionEnd = Math.min(end, (page + 1) * PAGE);
                if ((this.wideDemandSuperblocks || this.demandBySource.has(page)) && !this.isWritableCodePage(page)) {
                    if (this.preemptedEntry === address && this.abi.version === 11) {
                        this.preemptedEntry = undefined;
                        try {
                            const resumed = this.compileResumedLoop(address, regionEnd);
                            if (resumed) {
                                built = performance.now();
                                const module = this.compileDemandBytes(resumed);
                                this.installCompiledModule(module, address.toString(16),
                                    pc => pc >>> 12 === page && (this.canExecute?.(pc) ?? true),
                                    undefined, true, address);
                                wasm = resumed;
                                break;
                            }
                        } catch {
                            // Fall back to the regular forward window on a translation miss.
                        }
                    }
                    const callEntries: number[] = [];
                    const regionKnown = known.filter(pc => pc < regionEnd);
                    const mergeEntries = this.demandSuperblocks ? new Set<number>() : undefined;
                    for (const pc of regionKnown) {
                        if (!this.isDemandEntry(pc)) continue;
                        if (callEntries.length < 4) callEntries.push(pc);
                        if (callEntries.length === 4) break;
                    }
                    let superblockEnd = regionEnd;
                    let superblockKnown = regionKnown;
                    if (mergeEntries) {
                        superblockEnd = this.demandSuperblockEnd(address, end, codeEnd);
                        superblockKnown = known.filter(pc => pc < superblockEnd);
                        for (const pc of superblockKnown) {
                            if (this.isDemandEntry(pc)) mergeEntries.add(pc);
                        }
                        if (superblockEnd > regionEnd && ![...mergeEntries].some(pc => pc >= regionEnd)) {
                            superblockEnd = regionEnd;
                            superblockKnown = regionKnown;
                        }
                    }
                    if (mergeEntries?.size) {
                        try {
                            const window = code.subarray(0, superblockEnd - address);
                            const external = superblockKnown.filter(pc => !mergeEntries.has(pc));
                            // Decode from the miss address. A known jump or fall-through
                            // target can stay in its caller's CFG, and a known call target
                            // is included only when discovery actually reaches the call.
                            const joined = this.compiler.translate(window, address, external,
                                this.guestLimit, false, 1, false, false, [], true);
                            built = performance.now();
                            const module = this.compileDemandBytes(joined);
                            this.installCompiledModule(module, address.toString(16),
                                pc => pc >= address && pc < superblockEnd && (this.canExecute?.(pc) ?? true),
                                undefined, true, address);
                            wasm = joined;
                            this.translationStats.demandSuperblocks++;
                            if (superblockEnd > regionEnd) this.translationStats.wideDemandSuperblocks++;
                            break;
                        } catch {
                            // Retry through the usual bounded bundle and demand paths.
                        }
                    }
                    if (callEntries.length && foreground && !this.foregroundCallBundles) {
                        const bundled = new Set(callEntries);
                        deferredBundle = { end: regionEnd, known: regionKnown.filter(pc => !bundled.has(pc)), calls: callEntries };
                    } else if (callEntries.length) {
                        const bundled = new Set(callEntries);
                        try {
                            const result = this.compileDemand(code.subarray(0, regionEnd - address),
                                address, regionKnown.filter(pc => !bundled.has(pc)), 1, callEntries);
                            ({ wasm, built } = result);
                            const { module } = result;
                            this.installCompiledModule(module, address.toString(16),
                                pc => pc >= address && pc < regionEnd && (this.canExecute?.(pc) ?? true),
                                undefined, true, address);
                            if (wasm) this.translationStats.bundledCallRegions++;
                            else this.translationStats.reusedDemandModules++;
                            break;
                        } catch {
                            wasm = undefined;
                        }
                    }
                }
            }
            try {
                ({ wasm, built, module: compiled } = this.compileDemand(input, address, inputEntries, this.regionOpt));
            } catch (error) {
                if (foreground) {
                    foreground = false;
                    tryWarm = false;
                    wasm = undefined;
                    continue;
                }
                if (!(error instanceof WwtTranslationStackOverflow) && !(error instanceof WebAssembly.CompileError)) throw error;
                // Retry with less input if the CFG walk overflows or the browser
                // rejects a large function body. Keep room for one instruction.
                const shorterEnd = address + (end - address > PAGE ? PAGE : MAX_INSTRUCTION_BYTES);
                if (shorterEnd >= end) throw error;
                end = shorterEnd;
                wasm = undefined;
                known = known.filter(pc => pc < end);
                continue;
            }
            this.installCompiledModule(compiled, address.toString(16), undefined, undefined,
                this.wallClock !== undefined || this.guestOffset !== 0, address);
            if (wasm) {
                this.hotBlocks?.note(address, input.length, flags, this.regionOpt, inputEntries);
                this.warmRecorder?.demand(address, input, inputEntries, flags, this.regionOpt, built - start, wasm);
            } else {
                this.translationStats.reusedDemandModules++;
            }
            if (wasm && foreground && pool?.available) {
                const foregroundSlot = this.lookup(address);
                this.translationStats.demandPoolSubmitted++;
                if (deferredBundle) {
                    const snapshot = code.slice(0, deferredBundle.end - address);
                    this.translationStats.deferredCallRegions++;
                    pool.submit({ address, code: snapshot, known: deferredBundle.known, guestLimit: this.guestLimit,
                        opt: 1, calls: deferredBundle.calls },
                    result => this.installBackgroundDemand(address, snapshot, result, foregroundSlot || undefined));
                } else {
                    const snapshot = code.slice();
                    pool.submit({ address, code: snapshot, known, guestLimit: this.guestLimit, opt: this.poolOpt ?? this.regionOpt },
                        result => this.installBackgroundDemand(address, snapshot, result, foregroundSlot || undefined));
                }
            }
            break;
        }
        // ABI 11 publishes CODE when an entry first installs an L2 for its page.
        // A demand window contains potential input, including unused writable pages.
        if (!this.wallClock && this.abi.fault.SMC_RESUME !== undefined) {
            for (let page = address >>> 12; page <= (end - 1) >>> 12; page++) {
                this.markCodePage(page);
            }
        }
        if (wasm) {
            this.translationStats.compiled++;
            this.translationStats.compilerMs += built - start;
            this.translationStats.wasmBytes += wasm.byteLength;
        }
        this.translationStats.installMs += performance.now() - built;
        const slot = this.lookup(address);
        if (!slot) throw new Error(`Missing translated entry at 0x${address.toString(16)}`);
        return slot;
    }

    async loadPeAot(file: Uint8Array<ArrayBuffer>, name: string, executable: (address: number) => boolean,
        verifyCurrent: () => boolean, profile: number[] = [], fullImage?: WwtPeImageBounds,
        onStatus?: (status: PeAotStatus) => void, cacheOnly = false, refreshOnly = false): Promise<boolean> {
        const guestMmio = this.guestMmio;
        if (this.guestOffset || (this.wallClock && (!fullImage || !this.canLinkUpstreamImage(fullImage)))) {
            onStatus?.({ phase: "fallback", reason: "ineligible" });
            return false;
        }
        const policy = this.wallClock ? "upstream-linked-v1" : fullImage ? "linked-smc-v2" : "page-local-v2";
        const flags = this.compiler.flags(this.guestLimit, guestMmio);
        const modeKeyFor = (modeFlags: number) => `${this.compiler.cacheId}/${this.guestLimit}/${modeFlags}/${policy}-opt1`;
        const modeKey = modeKeyFor(flags);
        const started = performance.now();
        let translateMs = 0;
        let translated = false;
        const warm = this.warmPackage;
        const recorder = this.warmRecorder;
        const key = warm || recorder ? await peAotKey(file, modeKey) : undefined;
        const warmModeKey = warm ? modeKeyFor(this.compiler.portableFlags(flags)) : modeKey;
        let warmKey = key;
        let portable = key === undefined ? null : await warm?.pe(key);
        if (warm && !portable && warmModeKey !== modeKey) {
            warmKey = await peAotKey(file, warmModeKey);
            portable = await warm.pe(warmKey);
        }
        let portableModule: WebAssembly.Module | undefined;
        if (portable) {
            try { portableModule = await WebAssembly.compile(portable.bytes); }
            catch { warm!.stats.errors++; }
        }
        const cached = portableModule ? portable! : await readPeAot(file, modeKey, key);
        const save = (bytes: Uint8Array<ArrayBuffer>, seeds: number[]) => {
            if (key) recorder?.pe(key, seeds, bytes);
            return writePeAot(file, modeKey, bytes, seeds);
        };
        const background = !!this.wallClock && typeof Worker !== "undefined";
        const binding = this.physx;
        if (binding?.stats.active && binding.stats.mode === "scan" && background && fullImage && [...binding.entries.keys()].every(executable)) {
            if (await this.installPackagedLatePe(binding, file, name, executable, verifyCurrent,
                fullImage, warmModeKey, portableModule, cached?.bytes)) {
                onStatus?.({ phase: "ready", source: "server" });
                return true;
            }
            this.queueLateBoundPe(binding, file, name, executable, verifyCurrent, cached?.seeds ?? profile,
                fullImage, modeKey, portableModule, cached?.bytes);
            if (!cached) {
                onStatus?.({ phase: "fallback", reason: "cold-cache" });
                return false;
            }
        }
        if (cacheOnly && !cached) {
            notePeAotLookup(null);
            return false;
        }
        const plan = cacheOnly || portableModule ? "use" : planPeAot(cached?.seeds ?? null, profile, background);
        if (!refreshOnly) notePeAotLookup(plan === "rebuild" ? null : cached!.bytes);
        if (background && plan !== "use" &&
            (recorder || typeof globalThis.navigator?.storage?.getDirectory === "function")) {
            // Size the budget by executable bytes, since the packed PE can
            // also contain a large volume of resources or read-only data.
            const executableBytes = fullImage?.executableRanges?.reduce(
                (bytes, range) => bytes + range.end - range.start, 0) ?? 0;
            const budgetMs = executableBytes >= LARGE_PE_EXECUTABLE_BYTES
                ? LARGE_PE_COMPILE_BUDGET_MS : BACKGROUND_PE_COMPILE_BUDGET_MS;
            const cacheKey = key ?? await peAotKey(file, modeKey);
            this.peAotWrites = this.peAotWrites.then(() => this.peCompiler.refresh({
                module: this.compiler.module,
                cacheId: this.compiler.cacheId,
                relaxedX87: this.compiler.relaxedX87,
                compactX87Compare: this.compiler.compactX87Compare,
                file,
                profile,
                guestLimit: this.guestLimit,
            }, cacheKey, wasm => save(wasm, profile), budgetMs)).catch(error => {
                console.warn(`[WWT AOT] ${name} (background): ${String(error)}`);
            });
        }
        if (refreshOnly) return false;
        let bytes: Uint8Array<ArrayBuffer>;
        if (plan !== "rebuild") {
            bytes = cached!.bytes;
            const cachedKey = portableModule ? warmKey : key;
            if (cachedKey) recorder?.pe(cachedKey, cached!.seeds, bytes);
        } else {
            if (background) {
                onStatus?.({ phase: "fallback", reason: "cold-cache" });
                return false;
            }
            const start = performance.now();
            onStatus?.({ phase: "compiling", startedAt: performance.timeOrigin + performance.now() });
            bytes = this.compiler.translatePe(file, profile, this.guestLimit, guestMmio, !fullImage);
            translateMs = performance.now() - start;
            translated = true;
            onStatus?.({ phase: "output" });
            await save(bytes, profile);
        }
        const source: PeAotSource = portableModule ? "server" : translated ? "compiler" : "cache";
        onStatus?.({ phase: "finalizing", source });
        const compiling = performance.now();
        const compiled = portableModule ?? await WebAssembly.compile(bytes);
        if (this.guestMmio !== guestMmio || !verifyCurrent()) {
            onStatus?.({ phase: "fallback", reason: "image-changed" });
            return false;
        }
        if (this.wallClock && fullImage && !this.canLinkUpstreamImage(fullImage)) {
            onStatus?.({ phase: "fallback", reason: "ineligible" });
            return false;
        }
        const installing = performance.now();
        const module = this.installCompiledModule(compiled, name, executable, fullImage);
        if (portableModule) warm!.stats.peHits++;
        const report = { name, policy, seeds: (translated ? profile : cached!.seeds).length, source, translateMs,
            lookupAndStoreMs: compiling - started - translateMs, compileModuleMs: installing - compiling,
            installMs: performance.now() - installing,
            wasmBytes: bytes.length, entries: module.entries };
        console.info("[WWT AOT] " + JSON.stringify(report));
        onStatus?.({ phase: "ready", source });
        return true;
    }

    private peEntries(module: WebAssembly.Module, name: string): Uint32Array {
        const [section] = WebAssembly.Module.customSections(module, this.abi.funcs_section);
        if (!section) throw new Error(`Missing PE entry map in ${name}`);
        return new Uint32Array(section).subarray(1);
    }

    private async installPackagedLatePe(binding: PhysxBinding, file: Uint8Array<ArrayBuffer>, name: string,
        executable: (address: number) => boolean, verifyCurrent: () => boolean, bounds: WwtPeImageBounds,
        modeKey: string, baselineModule?: WebAssembly.Module, baselineBytes?: Uint8Array<ArrayBuffer>): Promise<boolean> {
        const warm = this.warmPackage;
        if (!warm) return false;
        const targets = binding.aotEntries;
        const key = await peAotKey(file, `${modeKey}/late-bound/${LATE_PE_COMPILER_HASH}/${targets.join(",")}`);
        try {
            const portable = await warm.pe(key, 20_000);
            if (!portable) return false;
            const module = await WebAssembly.compile(portable.bytes);
            const entries = new Set(this.peEntries(module, name));
            const baseline = baselineModule ?? (baselineBytes && await WebAssembly.compile(baselineBytes));
            const old = [...(this.linkedPeBySource.get(targets[0] >>> 12) ?? [])];
            if (!targets.every(pc => entries.has(pc)) || (baseline && this.peEntries(baseline, name).some(pc => !entries.has(pc))) ||
                old.some(owner => owner.entries.some(pc => !entries.has(pc)))) {
                throw new Error(`Packaged PE would drop an entry in ${name}`);
            }
            if (this.warmPackage !== warm || this.physx !== binding || !binding.stats.active || this.guestMmio ||
                !this.canLinkUpstreamImage(bounds) || !verifyCurrent()) return false;
            this.installCompiledModule(module, name, executable, bounds);
            for (const owner of old) this.unlinkPeModule(owner);
            binding.stats.aotEntries = entries.size;
            warm.stats.peHits++;
            return true;
        } catch (error) {
            console.warn(`[WWT AOT] ${name} (packaged PhysX): ${String(error)}`);
            return false;
        }
    }

    private queueLateBoundPe(binding: PhysxBinding, file: Uint8Array<ArrayBuffer>, name: string,
        executable: (address: number) => boolean, verifyCurrent: () => boolean, profile: number[],
        bounds: WwtPeImageBounds, modeKey: string, baselineModule?: WebAssembly.Module,
        baselineBytes?: Uint8Array<ArrayBuffer>): void {
        const targets = binding.aotEntries;
        const enqueue = () => {
            this.peAotWrites = this.peAotWrites.then(run).catch(error => {
                binding.stats.aotError = String(error);
                console.warn(`[WWT AOT] ${name} (PhysX): ${String(error)}`);
            });
        };
        const run = async () => {
            const current = () => this.physx === binding && binding.stats.active && !this.guestMmio &&
                this.canLinkUpstreamImage(bounds) && verifyCurrent();
            if (!current()) return;
            const compact = this.compiler.compactX87Compare;
            const provider = compact ? "wwt_abi11_pe_compact.wasm" : "wwt_abi11_pe.wasm";
            this.latePeCompiler ??= WwtCompiler.load(new URL(
                `${import.meta.env.BASE_URL}wwt-provider/${provider}`, self.location.href).href,
                true, false, this.compiler.relaxedX87, compact);
            const compiler = await this.latePeCompiler;
            if (compiler.abi.version !== this.abi.version ||
                compiler.sourceDigest !== (compact ? LATE_PE_COMPACT_COMPILER_HASH : LATE_PE_COMPILER_HASH)) {
                throw new Error("Unexpected late-bound PE compiler");
            }
            const existing = baselineModule ?? (baselineBytes && await WebAssembly.compile(baselineBytes));
            const retained = existing && this.peEntries(existing, name);
            const key = `${modeKey}/late-bound/${compiler.sourceDigest}/${targets.join(",")}`;
            const cached = await readPeAot(file, key);
            const matches = (entries: Set<number>) => targets.every(pc => entries.has(pc)) &&
                !retained?.some(pc => !entries.has(pc));
            let module = cached && await WebAssembly.compile(cached.bytes).catch(() => null);
            let entries = module && new Set(this.peEntries(module, name));
            let wasm: Uint8Array<ArrayBuffer> | undefined;
            if (!module || !entries || !matches(entries)) {
                wasm = await compileAbi11Pe({
                    module: compiler.module, cacheId: compiler.cacheId, relaxedX87: compiler.relaxedX87,
                    compactX87Compare: compiler.compactX87Compare,
                    file, profile, guestLimit: this.guestLimit, lateBound: { targets, retained },
                }, undefined, undefined, LARGE_PE_COMPILE_BUDGET_MS);
                module = await WebAssembly.compile(wasm);
                entries = new Set(this.peEntries(module, name));
                if (!matches(entries)) throw new Error(`Late-bound PE entry map is incomplete in ${name}`);
            }
            if (current()) {
                const old = [...(this.linkedPeBySource.get(targets[0] >>> 12) ?? [])];
                if (old.some(owner => owner.entries.some(pc => !entries.has(pc)))) {
                    throw new Error(`Late-bound PE would drop an installed entry in ${name}`);
                }
                this.installCompiledModule(module, name, executable, bounds);
                for (const owner of old) this.unlinkPeModule(owner);
                binding.stats.aotEntries = entries.size;
            }
            if (wasm) await writePeAot(file, key, wasm, profile);
        };
        if (this.latePeReady) enqueue();
        else this.latePePending.push(enqueue);
    }

    private compileDemandBytes(bytes: Uint8Array<ArrayBuffer>): WebAssembly.Module {
        return new WebAssembly.Module(this.flagLinker?.link(bytes) ?? bytes);
    }

    loadModuleSync(bytes: Uint8Array | WebAssembly.Module, name: string, canInstall?: (address: number) => boolean,
        fullImage?: WwtPeImageBounds): WwtModule & { entries: number } {
        const module = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes as Uint8Array<ArrayBuffer>);
        return this.installCompiledModule(module, name, canInstall, fullImage);
    }

    private installCompiledModule(module: WebAssembly.Module, name: string, canInstall?: (address: number) => boolean,
        fullImage?: WwtPeImageBounds, keepExisting = false, requiredEntry?: number, functionRegion = false,
        replaceEntry?: number, singleStep = false): WwtModule & { entries: number } {
        if (this.guestOffset && !WebAssembly.Module.imports(module).some(entry =>
            entry.module === "env" && entry.name === "guest_offset" && entry.kind === "global")) {
            throw new Error(`WWT module ${name} does not support relocated guest RAM`);
        }
        const [section] = WebAssembly.Module.customSections(module, this.abi.funcs_section);
        if (!section) throw new Error(`Missing i386 function map in ${name}`);
        const map = new Uint32Array(section);
        if (map[0] !== map.length - 1) throw new Error(`Invalid i386 function map in ${name}`);
        if (requiredEntry !== undefined && !map.subarray(1).includes(requiredEntry)) {
            throw new Error(`Missing WWT demand entry in ${name}`);
        }
        if (canInstall && map.subarray(1).some(pc => !canInstall(pc))) {
            throw new Error(`AOT address outside executable sections in ${name}`);
        }
        let sourcePages: Uint32Array | undefined;
        if (fullImage) {
            let [dependencies] = WebAssembly.Module.customSections(module, "wwt.smc_pages");
            if (this.wallClock && fullImage.executableRanges) {
                const pages = new Set<number>();
                for (const range of fullImage.executableRanges) {
                    for (let page = range.start >>> 12; page <= (range.end - 1) >>> 12; page++) pages.add(page);
                }
                dependencies = Uint32Array.from([...pages].sort((a, b) => a - b)).buffer;
            }
            if (!dependencies || dependencies.byteLength % 4 ||
                !Number.isInteger(fullImage.base) || !Number.isInteger(fullImage.end) ||
                fullImage.base < this.abi.null_limit || fullImage.base >= fullImage.end || fullImage.end > this.guestLimit) {
                throw new Error(`Invalid PE AOT dependency metadata in ${name}`);
            }
            const pages = new Uint32Array(dependencies);
            const min = fullImage.base >>> 12;
            const max = (fullImage.end - 1) >>> 12;
            let previous = min - 1;
            for (const page of pages) {
                if (page <= previous || page > max) {
                    throw new Error(`PE AOT dependency outside the mapped image in ${name}`);
                }
                previous = page;
            }
            const declared = new Set(pages);
            if (map.subarray(1).some(pc => !declared.has(pc >>> 12))) {
                throw new Error(`PE AOT entry missing a source dependency in ${name}`);
            }
            // The stock compiler can directly link across executable pages. Only
            // install an upstream linked image while all of its source is read-only.
            if (this.wallClock && pages.some(page => this.isWritableCodePage(page))) {
                throw new Error(`Cannot link writable executable pages in ${name}`);
            }
            sourcePages = pages;
        }
        const demandSource = !singleStep && !fullImage && this.abi.fault.SMC_CHECK !== undefined
            ? this.readDemandSource(module, map.subarray(1), name) : undefined;
        const functionUnits = functionRegion ? this.functionUnits : undefined;
        if (functionRegion && (!functionUnits || map[0] !== 1 || !demandSource?.size ||
            !WebAssembly.Module.exports(module).some(entry => entry.name === "function_unit" && entry.kind === "function"))) {
            throw new Error(`Invalid WWT function unit in ${name}`);
        }
        const base = singleStep ? (this.stepSlot ??= this.wallClock || this.guestOffset
            ? this.reserveTableSlots(1) : this.table.grow(1))
            : this.wallClock || this.guestOffset ? this.reserveTableSlots(map[0]) : this.table.grow(map[0]);
        const instance = new WebAssembly.Instance(module, {env: {
            memory: this.memory, table: this.table, table_base: base, lookup_l1: this.lookupL1,
            ...(functionUnits && { function_units: functionUnits }),
            store_map: this.storeMap, zero_l2: this.zeroL2, tick: this.tickAddr,
            guest_limit: this.guestLimit - this.abi.null_limit - 16,
            guest_offset: this.guestOffset,
            ...(this.lookupEpoch && { lookup_epoch: this.lookupEpoch }),
            ...(this.unitIndirectTarget && { unit_indirect_target: this.unitIndirectTarget }),
            fault: singleStep ? (cpu: number, code: number, pc: number, info: number) => {
                if ((code >>> 0) !== this.abi.fault.SMC_CHECK) this.stepFaultGeneration++;
                return this.resumeFault(cpu >>> 0, code, pc, info);
            } : this.faultImport(),
            preempt: (cpu: number, pc: number) => this.resumePreempt(cpu >>> 0, pc >>> 0),
            math: x87Math, sin: Math.sin, cos: Math.cos,
            ...this.stagedHelpers,
            ...(this.flagLinker && { eflags: this.flagLinker.eflags }),
            ...(this.x87 && { x87: this.x87 }),
            mmio: (cpu: number, address: number, size: number, write: number) => this.onMmio?.(cpu >>> 0, address >>> 0, size, !!write) ?? address,
            hle_out32: () => 0, hle_out32_config: 0, ...this.natives,
        }});
        if (functionUnits) functionUnits.set(base, instance.exports.function_unit as WasmFn);
        this.evalFlags ??= instance.exports.eflags as WasmFn;
        const traps = this.abi.traps_section && WebAssembly.Module.customSections(module, this.abi.traps_section)[0];
        if (traps) this.traps?.register(map.subarray(1), traps);
        for (let i = 1; !singleStep && i < map.length; i++) {
            if (!keepExisting || map[i] === replaceEntry || !this.lookup(map[i])) this.installEntry(map[i], base + i - 1);
        }
        if (demandSource?.size && map[0]) {
            const translation = { source: demandSource, entries: map.subarray(1), firstSlot: base, functionRegion };
            for (const page of demandSource.keys()) {
                let owners = this.demandBySource.get(page);
                if (!owners) this.demandBySource.set(page, owners = new Set());
                owners.add(translation);
                this.markCodePage(page);
            }
        }
        if (sourcePages?.length && map[0]) {
            const linked: LinkedPeModule = { sourcePages, firstSlot: base, entries: map.subarray(1) };
            for (const page of sourcePages) {
                let dependencies = this.linkedPeBySource.get(page);
                if (!dependencies) this.linkedPeBySource.set(page, dependencies = new Set());
                dependencies.add(linked);
                if (!this.wallClock || this.abi.fault.SMC_CHECK !== undefined) this.markCodePage(page);
            }
        }
        return {instance, entries: map[0]};
    }

    private singleStep(cpu: number, address: number): number {
        if (this.canExecute && !this.canExecute(address)) {
            return this.resumeFault(cpu, this.abi.fault.ACCESS_VIOLATION, address, address);
        }
        const bytes = this.guestBytes.subarray(address, Math.min(address + 15,
            this.codeEnd?.(address) ?? this.guestLimit, this.guestLimit));
        const key = `${address}:${Array.from(bytes).join(",")}:${this.guestMmio}`;
        let step = this.stepCache.get(key);
        if (!step) {
            const wasm = this.compiler.translateStep(bytes, address, this.guestLimit, this.guestMmio, !!this.guestOffset);
            const module = new WebAssembly.Module(wasm);
            this.installCompiledModule(module, "single-step", undefined, undefined,
                false, undefined, false, undefined, true);
            const [info] = WebAssembly.Module.customSections(module, "wwt.step");
            step = { run: this.table.get(this.stepSlot!) as WasmFn, suppress: !!info && !!new Uint8Array(info)[0] };
            if (this.stepCache.size >= 256) this.stepCache.delete(this.stepCache.keys().next().value!);
            this.stepCache.set(key, step);
        }
        const faults = this.stepFaultGeneration;
        const next = step.run(cpu) >>> 0;
        // A faulting instruction did not retire, so its original exception wins.
        if (faults !== this.stepFaultGeneration || next === this.yieldAddress || next === this.stopAddress || step.suppress) return next;
        this.words[(cpu + this.abi.cpu.EIP) >>> 2] = next;
        return this.resumeFault(cpu, this.abi.fault.SINGLE_STEP, next, X86_DR6_SINGLE_STEP);
    }

    private faultImport(): (cpu: number, code: number, pc: number, info: number) => number {
        if (this.smcFilter) return this.smcFilter.fault;
        const fallback = (cpu: number, code: number, pc: number, info: number) => this.resumeFault(cpu >>> 0, code, pc, info);
        if (this.smcFilter === null) return fallback;
        const smc = this.abi.fault.SMC_CHECK;
        this.smcFilter = smc === undefined || this.compiler.codePageBits || (globalThis as { __wwtSmcFilterOff?: boolean }).__wwtSmcFilterOff === true
            ? null : createSmcFaultFilter(this.memory, this.storeMap, smc, STORE_MAP_CODE, fallback) ?? null;
        return this.smcFilter?.fault ?? fallback;
    }

    private readDemandSource(module: WebAssembly.Module, entries: Uint32Array, name: string): DemandTranslation["source"] {
        const [section] = WebAssembly.Module.customSections(module, "wwt.smc_ranges");
        if (!section || section.byteLength % 8) throw new Error(`Invalid demand code ranges in ${name}`);
        const data = new Uint32Array(section);
        const source: DemandTranslation["source"] = new Map();
        let previousEnd = 0;
        for (let i = 0; i < data.length; i += 2) {
            const start = data[i];
            const end = data[i + 1];
            if (start < previousEnd || start >= end || end > this.guestLimit) {
                throw new Error(`Demand code range outside guest memory in ${name}`);
            }
            for (let at = start; at < end;) {
                const page = at >>> 12;
                const next = Math.min(end, (page + 1) * PAGE);
                let ranges = source.get(page);
                if (!ranges) source.set(page, ranges = []);
                ranges.push({ start: at, end: next });
                at = next;
            }
            previousEnd = end;
        }
        if (entries.some(pc => !source.has(pc >>> 12))) throw new Error(`Missing demand code ranges in ${name}`);
        return source;
    }

    private reserveTableSlots(count: number): number {
        const base = this.tableUsed;
        const end = base + count;
        if (end > this.table.length) {
            const grow = Math.max(this.table.length, end - this.table.length);
            this.table.grow(grow);
            this.functionUnits?.grow(grow);
        }
        this.tableUsed = end;
        return base;
    }

    private canLinkUpstreamImage(image: WwtPeImageBounds): boolean {
        if (!image.executableRanges?.length) return false;
        for (const range of image.executableRanges) {
            for (let page = range.start >>> 12; page <= (range.end - 1) >>> 12; page++) {
                if (this.isWritableCodePage(page)) return false;
            }
        }
        return true;
    }

    private isWritableCodePage(page: number): boolean {
        const address = page * PAGE;
        return address >= this.abi.null_limit && (this.canWriteCode?.(address) ?? true);
    }

    private publishCodeWritePolicy(): void {
        if (!this.wallClock) return;
        // A guest write can clear CODE inside translated Wasm before the next host update.
        for (const page of this.writableCodePages) {
            if (!(this.bytes[this.storeMap + page] & STORE_MAP_CODE)) this.writableCodePages.delete(page);
        }
        const writable = Number(this.writableCodePages.size > 0);
        for (const cpu of this.cpus) this.words[(cpu + this.abi.cpu.CODE_WRITABLE) >>> 2] = writable;
    }

    updateCodePermissions(first: number, end: number): boolean {
        this.invalidatePhysx(first, end);
        this.invalidateOpcodeAabb(first, end);
        if (!this.wallClock) return false;
        let invalidated = false;
        for (let page = first; page < end; page++) {
            if (!(this.bytes[this.storeMap + page] & STORE_MAP_CODE) && !this.linkedPeBySource.has(page)) continue;
            const writable = this.isWritableCodePage(page);
            if (writable && (this.linkedPeBySource.has(page) ||
                [...(this.demandBySource.get(page) ?? [])].some(translation => translation.functionRegion))) {
                invalidated = this.invalidateTranslationPages(page, page + 1) || invalidated;
            }
            if (writable && (this.bytes[this.storeMap + page] & STORE_MAP_CODE)) this.writableCodePages.add(page);
            else this.writableCodePages.delete(page);
        }
        this.publishCodeWritePolicy();
        return invalidated;
    }

    private markCodePage(page: number): void {
        this.bytes[this.storeMap + page] |= STORE_MAP_CODE;
        // A write starting on the preceding page can straddle into this
        // code page. Keep that uncommon range check inside the map slow path.
        if (this.compiler.codePageBits) {
            const previous = (page - 1) & (PAGE_COUNT - 1);
            this.bytes[this.storeMap + previous] |= STORE_MAP_CODE_NEXT;
        } else if (page > 0 && !this.wallClock && this.abi.fault.SMC_RESUME !== undefined) {
            this.bytes[this.storeMap + page - 1] |= STORE_MAP_CODE_NEXT;
        }
        if (this.wallClock && this.isWritableCodePage(page) && !this.writableCodePages.has(page)) {
            this.writableCodePages.add(page);
            this.publishCodeWritePolicy();
        }
    }

    private installEntry(pc: number, slot: number): void {
        const page = pc >>> 12;
        let l2 = this.l1At(page);
        if (l2 === this.zeroL2) {
            l2 = this.allocatedL2.get(page) ?? this.nativeAlloc(PAGE * 4, 16);
            this.allocatedL2.set(page, l2);
            this.words.fill(0, l2 / 4, l2 / 4 + PAGE);
            this.setL1(page, l2);
            this.entriesByPage.set(page, new Set());
            this.markCodePage(page);
        }
        this.writeLookupWord(l2 / 4 + (pc & (PAGE - 1)), slot);
        this.entriesByPage.get(page)!.add(pc);
        if (this.parkExit?.address === pc) this.wrapParkEntry(pc, slot);
        if (this.physx?.stats.active) this.wrapPhysxEntry(pc, slot);
        const opcodeEntry = this.opcodeAabb?.stats.active ? this.opcodeAabb.entries.find(entry => entry.pc === pc) : undefined;
        if (opcodeEntry) this.wrapEntry(slot, opcodeEntry.run);
        if (this.probeEntry?.pc === pc) this.wrapEntry(slot, this.probeEntry.decide);
    }

    eflags(cpu: number): number {
        const A = this.abi.cpu;
        const get = (offset: number) => this.words[(cpu + offset) >>> 2];
        return this.evalFlags(get(A.FK), get(A.FR), get(A.FA), get(A.FB), get(A.FC))
            | (get(A.DF) << 10) | get(A.EFLAGS_SYS) | 2;
    }

    run(cpu: number, eip: number): number {
        const depth = this.abi.cpu.CALL_DEPTH;
        const depthWord = (cpu + depth) >>> 2;
        const wasRunning = this.runningKernel;
        this.runningKernel = true;
        this.runDepth++;
        const savedDepth = this.wallClock && depth !== undefined ? this.words[depthWord] : undefined;
        try {
            for (;;) {
                let result: number;
                try {
                    result = this.kernelRun(cpu, eip) >>> 0;
                } catch (error) {
                    const site = this.traps?.find(error);
                    if (!site) throw error;
                    this.translationStats.memTraps++;
                    const sites = this.translationStats.memTrapSites, key = "0x" + (site.eip >>> 0).toString(16);
                    if (key in sites || Object.keys(sites).length < 64) sites[key] = (sites[key] ?? 0) + 1;
                    if (savedDepth !== undefined) this.words[depthWord] = savedDepth;
                    this.words[(cpu + this.abi.cpu.EIP) >>> 2] = site.eip;
                    const fault = (site.flags & this.abi.trap!.WRITE)
                        ? this.abi.fault.ACCESS_VIOLATION_WRITE : this.abi.fault.ACCESS_VIOLATION;
                    eip = this.resumeFault(cpu, fault, site.eip, trapAddress(this.words, this.abi, cpu, site));
                    if (eip === this.stopAddress || eip === this.yieldAddress) return eip;
                    continue;
                } finally {
                    this.flushSmc(cpu);
                }
                const resume = this.restartAfterSmc;
                if (resume === undefined) {
                    if (result === this.yieldAddress) this.prefetchReturns(cpu);
                    return result;
                }
                this.restartAfterSmc = undefined;
                if (this.hotSmcHits >= 16 && this.hotSmcPage === resume >>> 12 &&
                    !(this.words[(cpu + this.abi.cpu.EFLAGS_SYS) >>> 2] & 0x100) && this.onHotSmc?.(cpu, resume)) {
                    return this.yieldAddress;
                }
                eip = resume;
            }
        } finally {
            this.runDepth--;
            this.runningKernel = wasRunning;
            if (savedDepth !== undefined) this.words[depthWord] = savedDepth;
        }
    }
}
