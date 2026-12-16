import { bindOpcodeAabb } from "./opcode-aabb";
import { bindBlitz3d } from "./blitz3d";
import { bindPhysx, type PhysxMode, type PhysxModule } from "./physx";
import { BottleShipMachine } from "./machine";
import { EmulatorConfig, VER_PLATFORM_WIN32_WINDOWS } from "../core/emulator-config-manager";
import { CPU_VIEW_OFFSETS as V, cpuViewsForBuffer } from "../core/cpu/cpu-views";
import { decodeF80, F80_SIZE, FPU_ST_OFFSET } from "../core/fpu-helper";
import { loadWwtProvider, type WwtMachine } from "./cpu-provider";
import { emulateDescriptorInstruction, deliverProtectedFault, emulateProtectedInstruction, updateSegment } from "./cpu-protected";
import { emulateWwtPortIo } from "./port-io";
import { packMappedPe } from "./pe-aot";
import { PeAotCompileTimeoutError } from "./pe-aot-compiler";
import type { PeAotStatus } from "./pe-aot-progress";
import type { BundlePeAot } from "./pe-aot-layer";
import { PeProfileRecorder, peProfileEntries } from "./pe-profile";
import { peAotCacheStats } from "./pe-aot-cache";
import { WwtHotBlocks } from "./hot-blocks";
import { sha256Hex } from "../savestate/chunk-store";
import { installWwtHypercall, type WwtHypercall } from "./hypercall";
import { WwtMmio } from "./mmio";
import { TimeService } from "../runtime/time";
import type { WwtMode } from "./mode";
import { WWT_WALL_QUANTUM_MS } from "./wall-clock";
import { runSmcPage } from "./protected-smc";

const PAGE = 0x1000;
const ARITHMETIC_FLAGS = 0x8d5;
const SYSTEM_FLAGS = 0x00247300;
const EFLAGS_DIRECTION = 0x400;
const SLICE_MS = 5;
const SYNC_LEAF_TIMEOUT_MS = 50;
const DEFAULT_SLICE_BUDGET = 500_003;
const PE_AOT_WITHOUT_PRESENT_DELAY_MS = 120_000;
// A console executable can finish without ever creating a presenter. Use the
// normal startup lookup so it can reuse an existing translation or warm the cache.
function isConsoleExecutable(file: Uint8Array): boolean {
    if (file.byteLength < 64) return false;
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    if (view.getUint16(0, true) !== 0x5a4d) return false;
    const pe = view.getUint32(0x3c, true);
    if (pe + 24 + 70 > file.byteLength || view.getUint32(pe, true) !== 0x4550) return false;
    const optional = pe + 24;
    return (view.getUint16(pe + 22, true) & 0x2000) === 0 // IMAGE_FILE_DLL
        && view.getUint16(pe + 20, true) >= 70 && view.getUint16(optional, true) === 0x10b
        && view.getUint16(optional + 68, true) === 3; // IMAGE_SUBSYSTEM_WINDOWS_CUI
}

const FPU_STACK_EMPTY = 816;
const FPU_STACK_TOP = 1032;
const FPU_CONTROL = 1036;
const FPU_STATUS = 1040;
const XMM = 832;
const X87_I64_BYTES = 8 * 8 + 1;
const REGISTER_BYTES = FPU_ST_OFFSET + 8 * F80_SIZE + 8 * 8 + X87_I64_BYTES;
// The existing BottleShip FPU helpers use this marker for binary64 values stored in an F80 slot.
const RELAXED_TAG = 0x7ffe;
const EXT_PRESENT = 0x10000;

type WritePort = (value: number) => void;
type ReadPort = () => number;
interface PortDevice {
    device?: unknown;
    read8?: ReadPort;
    read16?: ReadPort;
    read32?: ReadPort;
    write8?: WritePort;
    write16?: WritePort;
    write32?: WritePort;
}

class WwtIo {
    readonly ports: Array<PortDevice | undefined> = [];
    readonly mmio = new WwtMmio();

    constructor(private readonly enableMmio: () => void) {}

    mmap_register(...args: Parameters<WwtMmio["register"]>): () => void {
        const release = this.mmio.register(...args);
        try {
            this.enableMmio();
            return release;
        } catch (error) {
            release();
            throw error;
        }
    }

    register_write(port: number, device: unknown, write8?: WritePort, write16?: WritePort, write32?: WritePort): void {
        this.ports[port] = { ...this.ports[port], device, write8, write16, write32 };
    }

    register_read(port: number, device: unknown, read8?: ReadPort, read16?: ReadPort, read32?: ReadPort): void {
        this.ports[port] = { ...this.ports[port], device, read8, read16, read32 };
    }
}

interface WwtCpuOptions {
    providerBase?: string;
    warmCompiler?: "4b9e181e";
    memorySize: number;
    directHypercall?: boolean;
    mode?: WwtMode;
    flatRam?: boolean;
    beginPeAot?: (name: string) => (status: PeAotStatus) => void;
}

interface ProtectedModeRegisters {
    eip: number;
    esp: number;
    gdtBase: number;
    idtBase: number;
}

export async function createWwtCpu(options: WwtCpuOptions): Promise<WwtCpu> {
    const { memorySize, providerBase = "/wwt-provider/", directHypercall = true } = options;
    if (!Number.isSafeInteger(memorySize) || memorySize <= 0 || memorySize % 0x10000 !== 0) {
        throw new RangeError("WWT guest RAM must be a positive multiple of 64 KiB");
    }
    // BottleShip implements host thunks in its own PE address space. Passing the
    // real RAM limit lets the compiler specialize bounds and lookup-table addresses.
    const machine = await loadWwtProvider(providerBase, memorySize, options.mode ?? options.flatRam, options.warmCompiler);
    try {
        const cpuStateBase = machine.nativeAlloc(PAGE, PAGE);
        const hypercall = await installWwtHypercall(machine, memorySize, cpuStateBase);
        const portable = directHypercall ? hypercall.directInteger : undefined;
        machine.natives.hle_out32 = portable?.dispatch ?? (() => 0);
        machine.natives.hle_out32_config = portable?.configAddress ?? 0;
        return new WwtCpu(machine, memorySize, hypercall, cpuStateBase, options.beginPeAot);
    } catch (error) {
        machine.dispose?.();
        throw error;
    }
}

export class WwtCpu {
    // The WWT compiler's shared bounds check reserves 16 bytes at the RAM end
    // for wide scalar accesses. Keep that tail out of Win32 page allocations.
    readonly guestLayoutTailGuard = PAGE;
    readonly io = new WwtIo(() => {
        if (this.machine.enableMmio()) this.requestYield();
    });
    readonly mem8: Uint8Array;
    readonly mem16: Uint16Array;
    readonly mem32s: Int32Array;
    readonly wasm_memory: WebAssembly.Memory;
    readonly wm;
    readonly reg32;
    readonly reg16: Uint16Array;
    readonly reg8: Uint8Array;
    readonly instruction_pointer;
    readonly previous_ip;
    readonly instruction_counter;
    readonly flags;
    readonly flags_changed;
    readonly last_op1;
    readonly last_op_size;
    readonly last_result;
    readonly segment_offsets;
    readonly segment_is_null;
    readonly segment_limits;
    readonly sreg;
    readonly cr;
    readonly cpl;
    readonly prefixes;
    readonly protected_mode;
    readonly is_32;
    readonly memory_size;
    readonly mxcsr;
    readonly fpu_simd_dirty;
    readonly gdtr_offset: Int32Array;
    readonly gdtr_size: Int32Array;
    readonly idtr_offset: Int32Array;
    readonly idtr_size: Int32Array;
    readonly in_hlt: Uint8Array;
    readonly stack_size_32: Int32Array;
    readonly dreg: Int32Array;
    readonly reg_xmm: Int32Array;
    readonly fpu_stack_empty: Uint8Array;
    readonly fpu_stack_ptr: Uint8Array;
    readonly fpu_control_word: Uint16Array;
    readonly fpu_status_word: Uint16Array;
    readonly independentMmxRegisters: Uint8Array;
    readonly exactX87Integers: Uint8Array;

    is_jumping = false;
    private readonly data: DataView;
    private readonly hostState: DataView;
<<<<<<< HEAD
    private fpuLazyCpu = 0;
    private readonly eagerFpuSync = (globalThis as { __wwtEagerFpuSync?: boolean }).__wwtEagerFpuSync === true;
    private guestStateCpu = -1;
    private guestStateView?: DataView;
    private readonly guestData: DataView;
=======
    private guestStateCpu = -1;
    private guestStateView?: DataView;
>>>>>>> upstream/develop
    private readonly words: Int32Array;
    private readonly bytes: Uint8Array;
    private readonly cycleBudget: Uint32Array;
    private readonly pageTlb: Uint32Array;
    private managedPageDirectory = 0;
    private profileRecorder?: PeProfileRecorder;
    private readonly moduleRanges: Array<{ start: number; end: number; writable: boolean }> = [];
    private readonly pageLimit: number;
    private cpu: number;
    private sliceDeadline = 0;
    private yieldRequested = false;
    private running = false;
    private syncLeaf?: {
        cpu: number;
        abortLo: number;
        abortHi: number;
        trampoline?: number;
        deadline: number;
        remainingPolls: number;
        failure: number;
    };
    private faultCount = 0;
    private readonly recentPorts = new Uint32Array(8 * 6);
    private portCursor = 0;
    private readonly recentMisses = new Uint32Array(12);
    private missCursor = 0;
    private readonly retirePortIo = () => this.retireEmulatedInstruction(this.cpu);

    constructor(
        private readonly machine: WwtMachine,
        memorySize: number,
        readonly wwtHypercall: WwtHypercall,
        readonly cpuStateBase: number,
        private readonly beginPeAot?: WwtCpuOptions["beginPeAot"],
    ) {
        this.wasm_memory = machine.memory;
        const buffer = this.wasm_memory.buffer;
        // Keep the compatibility state in native memory. Guest resets and Win9x
        // accesses can then use page zero without changing host CPU registers.
        this.bytes = new Uint8Array(buffer);
        this.words = new Int32Array(buffer);
        this.data = new DataView(buffer);
<<<<<<< HEAD
        this.hostState = new DataView(buffer, cpuStateBase, REGISTER_BYTES);
        const guestOffset = machine.guestOffset ?? 0;
        this.mem8 = new Uint8Array(buffer, guestOffset, memorySize);
        this.mem16 = new Uint16Array(buffer, guestOffset, memorySize >>> 1);
        this.mem32s = new Int32Array(buffer, guestOffset, memorySize >>> 2);
        this.guestData = guestOffset ? new DataView(buffer, guestOffset, memorySize) : this.data;
=======
        this.hostState = new DataView(buffer, cpuStateBase, PAGE);
        this.mem8 = new Uint8Array(buffer, 0, memorySize);
        this.mem16 = new Uint16Array(buffer, 0, memorySize >>> 1);
        this.mem32s = new Int32Array(buffer, 0, memorySize >>> 2);
>>>>>>> upstream/develop
        this.pageLimit = memorySize / PAGE;
        const views = cpuViewsForBuffer(buffer, cpuStateBase);
        this.reg32 = views.reg32;
        this.reg16 = new Uint16Array(buffer, cpuStateBase + V.reg32, 16);
        this.reg8 = new Uint8Array(buffer, cpuStateBase + V.reg32, 32);
        this.instruction_pointer = views.instructionPointer;
        this.previous_ip = views.previousIp;
        this.instruction_counter = views.instructionCounter;
        this.flags = views.flags;
        this.flags_changed = views.flagsChanged;
        this.last_op1 = views.lastOp1;
        this.last_op_size = views.lastOpSize;
        this.last_result = views.lastResult;
        this.segment_offsets = views.segmentOffsets;
        this.segment_is_null = views.segmentIsNull;
        this.segment_limits = views.segmentLimits;
        this.sreg = views.sreg;
        this.cr = views.cr;
        this.cpl = views.cpl;
        this.prefixes = views.prefixes;
        this.protected_mode = views.protectedMode;
        this.is_32 = views.is32;
        this.memory_size = views.memorySize;
        this.mxcsr = views.mxcsr;
        this.fpu_simd_dirty = views.fpuSimdDirty;
        this.idtr_size = new Int32Array(buffer, cpuStateBase + 564, 1);
        this.idtr_offset = new Int32Array(buffer, cpuStateBase + 568, 1);
        this.gdtr_size = new Int32Array(buffer, cpuStateBase + 572, 1);
        this.gdtr_offset = new Int32Array(buffer, cpuStateBase + 576, 1);
        this.in_hlt = new Uint8Array(buffer, cpuStateBase + 616, 1);
        this.stack_size_32 = new Int32Array(buffer, cpuStateBase + 808, 1);
        this.dreg = new Int32Array(buffer, cpuStateBase + 684, 8);
        this.reg_xmm = new Int32Array(buffer, cpuStateBase + XMM, 32);
        this.fpu_stack_empty = new Uint8Array(buffer, cpuStateBase + FPU_STACK_EMPTY, 1);
        this.fpu_stack_ptr = new Uint8Array(buffer, cpuStateBase + FPU_STACK_TOP, 1);
        this.fpu_control_word = new Uint16Array(buffer, cpuStateBase + FPU_CONTROL, 1);
        this.fpu_status_word = new Uint16Array(buffer, cpuStateBase + FPU_STATUS, 1);
        this.independentMmxRegisters = new Uint8Array(buffer, cpuStateBase + FPU_ST_OFFSET + 8 * F80_SIZE, 8 * 8);
        this.exactX87Integers = new Uint8Array(buffer, cpuStateBase + REGISTER_BYTES - X87_I64_BYTES, X87_I64_BYTES);
        this.cpu = machine.newCpu();
        const budgetAddress = machine.nativeAlloc(4, 4);
        this.cycleBudget = new Uint32Array(buffer, budgetAddress, 1);
        const tlbBytes = (machine.abi.cpu.PAGE_TLB_SLOTS ?? 0) * 8;
        const tlbBase = tlbBytes === 0 ? 0 : machine.nativeAlloc(tlbBytes, 8);
        this.pageTlb = new Uint32Array(buffer, tlbBase, tlbBytes >>> 2);
        this.wm = {
            wasm_table: machine.table,
            exports: {
                memory: this.wasm_memory,
                ...(machine.setParkExit ? {
                    set_wwt_park_exit: (address: number) =>
                        machine.setParkExit!(address, (cpu, eip) => this.publishGuestState(cpu, eip)),
                } : {}),
                get_cycle_budget_ptr: () => budgetAddress,
                full_clear_tlb: () => this.invalidatePaging(),
                get_relaxed_fpu: () => 1,
                jit_dirty_cache: (start: number, end: number) => this.invalidateCode(start, end),
                jit_clear_cache_js: () => this.invalidateCode(0, memorySize),
            },
        };
        machine.codeEnd = address => this.codeEnd(address);
        machine.canExecute = address => address >= 0 && address < this.mem8.length
            && this.translateAddress(address, false) === address;
        const translateMiss = machine.onMiss;
        if (translateMiss) {
            machine.onMiss = (cpu, address) => {
                const leaf = this.syncLeaf;
                if (leaf?.cpu === cpu && address >= leaf.abortLo && address < leaf.abortHi && address !== leaf.trampoline) {
                    leaf.failure = 3;
                    this.setCpuWord(cpu, this.machine.abi.cpu.EIP, this.machine.yieldAddress);
                    return 1;
                }
                this.recentMisses[this.missCursor++ % this.recentMisses.length] = address;
                this.profileRecorder?.miss(address);
                return translateMiss(cpu, address);
            };
        }
        machine.onFault = (cpu, code, eip, info) => this.handleFault(cpu, code, eip, info);
        machine.onPreempt = (cpu, eip) => this.preempt(cpu, eip);
        if (!machine.wallClock && machine.abi.fault.SMC_RESUME !== undefined) {
            machine.onHotSmc = (cpu, eip) => this.runHotSmc(cpu, eip);
        }
        machine.onMmio = (cpu, address, size, write) => {
            const offset = this.machine.abi.cpu.MMIO_DATA;
            if (offset === undefined) return address;
            return this.io.mmio.transfer(address, size, write, this.data, cpu + offset,
                this.mem8.length, this.translateMmio, this.invalidateMmio);
        };
        this.reset();
    }

    private peAotGeneration = 0;
<<<<<<< HEAD
    private deferredPeImages?: Array<{ name: string; base: number; size: number; file: Uint8Array; fromLoader: boolean }>;
    private peImageQueue = Promise.resolve();
    private peAotCanStart = false;
    private pendingPeAotStart?: { ready: Promise<void>; release: () => void; timer: ReturnType<typeof setTimeout> };
    private readonly peImages: Array<{ name: string; base: number; end: number }> = [];
    private readonly untranslatable = new Set<number>();
    private inlineReturn = true;
    private readonly contract = { thunks: 0, integerThunks: 0, inlineReturns: 0, unwinds: 0, thunkYields: 0, preemptYields: 0, timerExtensions: 0 };
    private sliceStart = 0;
    private sliceCapped = false;
    private inbandTimers = true;
    timerFiredByKind?: () => readonly number[];
    onTimerDeadline?: () => number;
=======
    bundlePeAot?: BundlePeAot;
>>>>>>> upstream/develop
    private wallDeadline = 0;
    private timerSliceMs = 0;
    private relocatedClock?: { baseMs: number; baseTsc: bigint };
    private readCodePermission?: (address: number) => boolean;
    private readonly codeWriteOverrides = new Map<number, boolean>();

    get wallClockQuantumMs(): number | undefined {
        return this.machine.wallClock ? WWT_WALL_QUANTUM_MS : undefined;
    }

    get supportsPagedExecution(): boolean {
        return this.machine.abi.cpu.PAGE_DIRECTORY !== undefined;
    }

    setTimerSliceMs(ms: number): void { this.timerSliceMs = ms; }

    setClockRunning(running: boolean): void { this.machine.wallClock?.setRunning(running); }
    dispose(): void { this.machine.dispose?.(); }

    get renderProbeMachine(): BottleShipMachine | undefined {
        return this.machine instanceof BottleShipMachine ? this.machine : undefined;
    }

    setCodePermissionReader(canWrite: (address: number) => boolean): void {
        this.readCodePermission = canWrite;
        this.machine.canWriteCode = address => this.canWriteCode(address);
    }

    updateCodePermissions(base: number, size: number): void {
        if (!this.machine.wallClock || !this.readCodePermission || size <= 0) return;
        const first = base >>> 12;
        const end = Math.min(this.pageLimit, Math.ceil((base + size) / PAGE));
        // The Windows loader's allocation record normally covers the whole image.
        // Once VirtualProtect changes an executable page, use its explicit protection.
        for (const range of this.moduleRanges) {
            const from = Math.max(first, range.start >>> 12);
            const to = Math.min(end, Math.ceil(range.end / PAGE));
            for (let page = from; page < to; page++) {
                this.codeWriteOverrides.set(page, this.readCodePermission(page * PAGE));
            }
        }
        if (this.machine.updateCodePermissions?.(first, end) && this.running) this.requestYield();
    }

    private canWriteCode(address: number): boolean {
        const overridden = this.codeWriteOverrides.get(address >>> 12);
        if (overridden !== undefined) return overridden;
        let executable = false;
        for (const range of this.moduleRanges) {
            if (range.start >= address + PAGE || address >= range.end) continue;
            if (range.writable) return true;
            executable = true;
        }
        return executable ? false : (this.readCodePermission?.(address) ?? true);
    }

    reset(): void {
        this.peAotGeneration++;
<<<<<<< HEAD
        this.startBackgroundPeAot();
        this.peAotCanStart = false;
        this.peImageQueue = Promise.resolve();
        this.deferredPeImages = undefined;
        this.machine.hotBlocks?.clearImages();
=======
        this.bundlePeAot = undefined;
>>>>>>> upstream/develop
        this.profileRecorder?.reset();
        this.profileRecorder = undefined;
        this.bytes.fill(0, this.cpuStateBase, this.cpuStateBase + PAGE);
        this.invalidatePaging();
        this.managedPageDirectory = 0;
        this.memory_size[0] = this.mem8.length;
        this.flags[0] = 2;
        this.mxcsr[0] = 0x1f80;
        this.fpu_control_word[0] = 0x037f;
        this.fpu_stack_empty[0] = 0xff;
        this.cycleBudget[0] = DEFAULT_SLICE_BUDGET;
        this.moduleRanges.length = 0;
        this.codeWriteOverrides.clear();
        this.timerSliceMs = 0;
        this.relocatedClock = undefined;
        this.peImages.length = 0;
        this.untranslatable.clear();
        this.machine.wallClock?.reset();
        this.invalidateCode(0, this.mem8.length);
        this.machine.freeCpu(this.cpu);
        this.cpu = this.machine.newCpu();
        this.yieldRequested = false;
        this.faultCount = 0;
        this.portCursor = 0;
        this.missCursor = 0;
    }

    enterProtectedMode({ eip, esp, gdtBase, idtBase }: ProtectedModeRegisters): void {
        this.instruction_pointer[0] = eip;
        this.previous_ip[0] = eip;
        this.reg32[4] = esp;
        this.gdtr_offset[0] = gdtBase;
        this.gdtr_size[0] = 31;
        this.idtr_offset[0] = idtBase;
        this.idtr_size[0] = 2047;
        this.sreg.set([0x10, 0x08, 0x10, 0x10, 0x18, 0x10]);
        for (let segment = 0; segment < 6; segment++) {
            updateSegment(this, this.guestData, segment, this.sreg[segment]);
        }
        this.cr[0] = 0x23; // PE, MP and NE; no x87 emulation.
        this.protected_mode[0] = 1;
        this.is_32[0] = 1;
        this.stack_size_32[0] = 1;
        this.in_hlt[0] = 0;
    }

    /** Captured between worker turns, after WWT has published its architectural registers. */
    saveRegisters(override: import("../savestate/participant").CpuOverride | null) {
        if (this.running) throw new Error("WWT register capture inside an active CPU slice");
        this.materializeFpu();
        const registers = this.bytes.slice(this.cpuStateBase, this.cpuStateBase + REGISTER_BYTES);
        if (override) {
            const copy = cpuViewsForBuffer(registers.buffer);
            const {eax, ecx, edx, ebx, esp, ebp, esi, edi, eip, eflags} = override;
            copy.reg32.set([eax, ecx, edx, ebx, esp, ebp, esi, edi]);
            copy.instructionPointer[0] = copy.previousIp[0] = eip;
            copy.flags[0] = eflags;
            copy.flagsChanged[0] = 0;
        }
        const scratch = this.machine.abi.cpu.SCRATCH;
        const tsc = scratch === undefined ? new Uint32Array(2) : this.words.slice((this.cpu + scratch) >>> 2, ((this.cpu + scratch) >>> 2) + 2);
        return { format: "wwt-i386-2", memorySize: this.mem8.length, registers, tsc: new Uint32Array(tsc) };
    }

    migrateRegisterSnapshot(snapshot: unknown): ReturnType<WwtCpu["saveRegisters"]> {
        const s = snapshot as { format?: string; memorySize?: number; registers?: unknown } | null;
        if (!s || s.format !== "wwt-i386-1" || s.memorySize !== this.mem8.length ||
            !(s.registers instanceof Uint8Array) || s.registers.length !== PAGE) {
            throw new Error("Incompatible WWT register snapshot");
        }
        const registers = new Uint8Array(REGISTER_BYTES);
        registers.set(s.registers.subarray(0, REGISTER_BYTES - X87_I64_BYTES));
        return { format: "wwt-i386-2", memorySize: s.memorySize, registers, tsc: new Uint32Array(2) };
    }

    validateRegisterSnapshot(snapshot: unknown): ReturnType<WwtCpu["saveRegisters"]> {
        const s = snapshot as Partial<ReturnType<WwtCpu["saveRegisters"]>> | null;
        if (!s || s.format !== "wwt-i386-2" || s.memorySize !== this.mem8.length ||
            !(s.registers instanceof Uint8Array) || s.registers.length !== REGISTER_BYTES ||
            !(s.tsc instanceof Uint32Array) || s.tsc.length !== 2 ||
            new DataView(s.registers.buffer, s.registers.byteOffset).getUint32(V.memorySize, true) !== this.mem8.length) {
            throw new Error("Incompatible WWT register snapshot");
        }
        return s as ReturnType<WwtCpu["saveRegisters"]>;
    }

    restoreRegisters(snapshot: unknown): void {
        if (this.running) throw new Error("WWT register restore inside an active CPU slice");
        const { registers, tsc } = this.validateRegisterSnapshot(snapshot);
        this.fpuLazyCpu = 0;
        this.bytes.set(registers, this.cpuStateBase);
        this.peAotGeneration++;
        this.invalidatePaging();
        // OSR ids, Wasm table slots and native call depths belong to the old run.
        this.invalidateCode(0, this.mem8.length);
        this.machine.freeCpu(this.cpu);
        this.cpu = this.machine.newCpu();
        this.applyHostState(this.cpu);
        const { RETIRED_INSNS, SCRATCH } = this.machine.abi.cpu;
        if (RETIRED_INSNS !== undefined) this.setCpuWord(this.cpu, RETIRED_INSNS, this.instruction_counter[0]);
        if (SCRATCH !== undefined) {
            this.setCpuWord(this.cpu, SCRATCH, tsc[0]);
            this.setCpuWord(this.cpu, SCRATCH + 4, tsc[1]);
            this.machine.wallClock?.reset(Math.floor((tsc[1] * 2 ** 32 + tsc[0]) / 3_000_000));
            if (this.machine.guestOffset) {
                this.relocatedClock = {
                    baseMs: TimeService.getInstance().nowMs(),
                    baseTsc: (BigInt(tsc[1]) << 32n) | BigInt(tsc[0]),
                };
            }
        }
        this.yieldRequested = false;
    }

    setIdentityPageTableDirectory(address: number): void {
        this.managedPageDirectory = address >>> 0;
        this.invalidatePaging();
    }

    invalidatePaging(): void {
        this.pageTlb.fill(0);
    }

    get_eflags(): number { return this.flags[0] >>> 0; }
    get_seg_base(index: number): number { return this.segment_offsets[index] >>> 0; }
    translate_address_system_read(address: number): number {
        const physical = this.translateAddress(address >>> 0, false);
        if (physical === undefined) throw new RangeError("WWT unreadable guest address");
        return physical;
    }
    translate_address_system_write(address: number): number {
        const physical = this.translateAddress(address >>> 0, true);
        if (physical === undefined) throw new RangeError("WWT unwritable guest address");
        return physical;
    }

    private readonly translateMmio = (address: number, write: boolean) => this.translateAddress(address, write, true);
    private readonly invalidateMmio = (start: number, end: number) => this.invalidateCode(start, end);

    private translateAddress(address: number, write: boolean, external = false): number | undefined {
        if (!(this.cr[0] & 0x80000000)) return address < this.mem8.length ? address : undefined;
        const directory = (this.cr[3] & -PAGE) >>> 0;
        if (directory === 0) return undefined;
        const pdeAt = directory + (address >>> 22) * 4;
        if (pdeAt + 4 > this.mem8.length) return undefined;
        const pde = this.guestData.getUint32(pdeAt, true);
        if ((pde & 0x81) !== 1 || (write && !(pde & 2))) return undefined;
        const pteAt = ((pde & -PAGE) >>> 0) + ((address >>> 12) & 1023) * 4;
        if (pteAt + 4 > this.mem8.length) return undefined;
        const pte = this.guestData.getUint32(pteAt, true);
        if ((pte & 1) === 0 || (write && !(pte & 2))) return undefined;
        const physical = ((pte & -PAGE) | (address & (PAGE - 1))) >>> 0;
        return physical < this.mem8.length || external ? physical : undefined;
    }

    fpu_get_sti_f64(index: number): number {
        this.materializeFpu();
        return this.readFpuSlot((this.fpu_stack_ptr[0] + index) & 7);
    }

    foregroundCompileMs(): number {
        const stats = this.machine.translationStats;
        return stats ? stats.compilerMs + stats.installMs : 0;
    }

    getTranslationStats() {
        return { ...this.machine.translationStats, contract: { ...this.contract }, untranslatable: [...this.untranslatable], peAotCache: peAotCacheStats(), warmPackage: this.machine.warmStats?.() };
    }

    async enablePhysx(mode: PhysxMode, modules: () => Iterable<PhysxModule>) {
        if (!(this.machine instanceof BottleShipMachine)) return;
        const binding = await bindPhysx(this.machine, mode, modules);
        if (!binding) return;
        this.machine.setPhysx(binding);
        return binding.stats;
    }

    prepareWarmPackage(url?: string, recording?: unknown, hot = false, deferDemand = false) {
        if (!this.machine.wallClock) return;
        this.machine.hotBlocks = hot ? new WwtHotBlocks() : undefined;
        return this.machine.prepareWarmPackage?.(url, recording, hot, deferDemand);
    }

    startWarmDemand(): void { this.machine.startWarmDemand?.(); }

    recordForeignWarm(...args: Parameters<import("./warm-package").WarmRecordSink>): boolean {
        return this.machine.recordForeignWarm?.(...args) ?? false;
    }

    drainWarmActivity() {
        return { blocks: this.machine.hotBlocks?.drain(), stats: this.machine.warmStats?.() };
    }

    async closeWarmRecording() {
        await this.flushPeProfile();
        return this.machine.closeWarmRecording?.();
    }

    requestYield(): void {
        this.yieldRequested = true;
    }

    stop(): void { this.requestYield(); }

    flushPeProfile(): Promise<void> | undefined { return this.profileRecorder?.flush(); }

    /** The integer-port bridge also receives OUTs from ABI 11 compilers
     * that do not expose an instruction counter to the direct Wasm import. */
    supportsIntegerHandler(handler: number): boolean {
        return this.wwtHypercall.supportsHandler(handler);
    }

    get syncGuestLeafSentinel(): number | undefined {
        return this.machine.wallClock && this.wwtHypercall.suspendDispatch ? this.machine.stopAddress : undefined;
    }

    /** Run a synchronous library leaf on a separate native CPU state. The
     * caller owns the guest ABI frame and restores the interrupted registers. */
    runSyncGuestLeaf(maxPolls: number, abortLo: number, abortHi: number, trampoline?: number): number {
        const entry = this.instruction_pointer[0] >>> 0;
        if (this.syncGuestLeafSentinel === undefined || this.syncLeaf || !maxPolls) return 1;
        if (entry >= abortLo && entry < abortHi && entry !== trampoline) return 3;
        const cpu = this.machine.newCpu();
        const leaf = { cpu, abortLo, abortHi, trampoline, deadline: performance.now() + SYNC_LEAF_TIMEOUT_MS,
            remainingPolls: maxPolls, failure: 1 };
        const restoreDispatch = this.wwtHypercall.suspendDispatch!();
        this.syncLeaf = leaf;
        try {
            this.applyHostState(cpu);
            const A = this.machine.abi.cpu;
            // Poll at every generated check while the scheduler's clock is
            // paused or already past the interrupted outer slice's deadline.
            this.setCpuWord(cpu, A.PREEMPT_AT, 0);
            const result = this.machine.run(cpu, entry);
            if (result !== this.machine.stopAddress) return leaf.failure;
            this.reg32[0] = this.cpuWord(cpu, A.GPR);
            this.reg32[4] = this.cpuWord(cpu, A.GPR + 16);
            return 0;
        } finally {
            this.syncLeaf = undefined;
            restoreDispatch();
            this.machine.freeCpu(cpu);
        }
    }

    main_loop(): number {
        if (this.running || this.in_hlt[0] || this.cycleBudget[0] === 0) return 0;
        this.yieldRequested = false;
        const clock = this.machine.wallClock;
        if (clock) {
            clock.setRunning(true);
            const flags = globalThis as { __wwtNoInlineReturn?: boolean; __wwtNoInbandTimers?: boolean };
            this.inlineReturn = !flags.__wwtNoInlineReturn;
            this.inbandTimers = !flags.__wwtNoInbandTimers;
            const duration = this.timerSliceMs > 0 ? Math.min(this.timerSliceMs, SLICE_MS) : SLICE_MS;
            const deadline = clock.arm(duration);
            if (deadline === undefined) return 1;
            this.wallDeadline = deadline;
            this.sliceStart = deadline - Math.ceil(duration);
            this.sliceCapped = duration < SLICE_MS;
        } else {
            this.sliceDeadline = performance.now() + SLICE_MS;
        }
        this.running = true;
        try {
            // RDTSC uses the same virtual clock as QPC and GetTickCount.
            if (!clock) {
                const now = TimeService.getInstance().nowMs();
                if (this.relocatedClock) {
                    const { baseMs, baseTsc } = this.relocatedClock;
                    // The running guest has already calibrated against v86's 2^32 cycles/s.
                    const elapsed = Math.max(0, now - baseMs);
                    const tsc = baseTsc + BigInt(Math.floor(elapsed * (2 ** 32 / 1000)));
                    this.data.setBigUint64(this.machine.tickAddr, tsc, true);
                } else {
                    this.words[this.machine.tickAddr >>> 2] = now;
                }
            }
            const A = this.machine.abi.cpu;
            if (clock) {
                this.setCpuWord(this.cpu, A.PREEMPT_AT, this.wallDeadline);
            } else if (A.RETIRED_INSNS !== undefined) {
                const deadline = (this.cpuWord(this.cpu, A.RETIRED_INSNS) + this.cycleBudget[0]) >>> 0;
                this.setCpuWord(this.cpu, A.PREEMPT_AT, deadline);
            } else {
                this.setCpuWord(this.cpu, A.PREEMPT_AT, 0);
            }
            this.applyHostState(this.cpu);
            const eip = this.instruction_pointer[0] >>> 0;
            const result = this.machine.run(this.cpu, eip);
            if (result === this.machine.stopAddress) {
                this.publishGuestState(this.cpu, eip);
                this.in_hlt[0] = 1;
            }
        } finally {
            this.running = false;
        }
        return 0;
    }

    cycle(): void { this.main_loop(); }
    do_many_cycles(): void { this.main_loop(); }

    clearPeCodeRanges(): void {
        this.machine.hotBlocks?.clearImages();
        this.moduleRanges.length = 0;
        this.codeWriteOverrides.clear();
    }

    deferStartupPeAot(): void {
        this.deferredPeImages = [];
    }

    async finishStartupPeAot(useBootImages: boolean): Promise<void> {
        const images = this.deferredPeImages;
        this.deferredPeImages = undefined;
        if (!useBootImages || !images) return;
        for (const { name, base, size, file, fromLoader } of images) {
            await this.registerPeImage(name, base, size, file, false, fromLoader);
        }
    }

    startBackgroundPeAot(): void {
        this.peAotCanStart = true;
        const pending = this.pendingPeAotStart;
        if (pending) {
            clearTimeout(pending.timer);
            pending.release();
            this.pendingPeAotStart = undefined;
        }
    }

    private waitForBackgroundPeAot(): Promise<void> {
        if (this.peAotCanStart) return Promise.resolve();
        if (!this.pendingPeAotStart) {
            // Console programs and other guests without a presenter can still warm the cache.
            let release!: () => void;
            const ready = new Promise<void>(resolve => { release = resolve; });
            const timer = setTimeout(() => this.startBackgroundPeAot(), PE_AOT_WITHOUT_PRESENT_DELAY_MS);
            this.pendingPeAotStart = { ready, release, timer };
        }
        return this.pendingPeAotStart.ready;
    }

    async registerPeImage(name: string, base: number, size: number, file: Uint8Array, cacheOnly = false, fromLoader = false): Promise<void> {
        if (!this.peImages.some(range => range.base === base && range.end === base + size)) this.peImages.push({ name, base, end: base + size });
        if (this.deferredPeImages) {
            this.deferredPeImages.push({ name, base, size, file, fromLoader });
            return;
        }
        const flags = globalThis as { __wwtOpcodeAabb?: boolean; __wwtPhysx?: unknown };
        // Let a demand-only boot reach its first frame before competing for CPU with local PE AOT.
        // Preserve the early installation path for portable PE and the PhysX scan.
        if (fromLoader && !isConsoleExecutable(file) && this.machine.wallClock && typeof Worker !== "undefined"
            && this.machine instanceof BottleShipMachine && !this.machine.hasWarmPeArtifacts()
            && !this.machine.physxActive() && !flags.__wwtPhysx && !flags.__wwtOpcodeAabb
            && (globalThis as { __wwtPeAot?: boolean }).__wwtPeAot !== false && !this.machine.hotBlocks) {
            const generation = this.peAotGeneration;
            const early = (globalThis as { __wwtEarlyPeCache?: boolean }).__wwtEarlyPeCache !== false;
            let pristine: Uint8Array<ArrayBuffer> | undefined;
            try {
                if (early && base >= 0 && size > 0 && base + size <= this.mem8.length) {
                    pristine = packMappedPe(this.mem8.subarray(base, base + size), file, base);
                }
            } catch {
                pristine = undefined;
            }
            const installed = early && await this.preparePeImage(name, base, size, file, true, true, false, pristine);
            if (installed && cacheOnly) return;
            const ready = this.waitForBackgroundPeAot();
            this.peImageQueue = this.peImageQueue.then(async () => {
                await ready;
                await new Promise<void>(resolve => setTimeout(resolve, 0));
                if (this.peAotGeneration === generation) {
                    await this.preparePeImage(name, base, size, file, cacheOnly, true, installed, pristine);
                }
            });
            return;
        }
        await this.preparePeImage(name, base, size, file, cacheOnly);
    }

    private async preparePeImage(name: string, base: number, size: number, file: Uint8Array,
        cacheOnly: boolean, background = false, refreshOnly = false, pristine?: Uint8Array<ArrayBuffer>): Promise<boolean> {
        const options = globalThis as { __wwtPeAot?: boolean | "learn" | "auto" | string[]; __wwtPeAotLinkage?: "page-local" | "full" };
        const fast = this.machine.wallClock !== undefined;
        const defaultFast = fast && options.__wwtPeAot === undefined;
        const hasOpfs = typeof globalThis.navigator?.storage?.getDirectory === "function";
        const selector = options.__wwtPeAot ?? (fast ? true : hasOpfs ? "auto" : undefined);
        const aotEnabled = selector === true || selector === "learn" || selector === "auto"
            || (Array.isArray(selector) && selector.includes(name.toLowerCase()));
        const hot = this.machine.hotBlocks;
        const opcodeAabbMachine = (globalThis as { __wwtOpcodeAabb?: boolean }).__wwtOpcodeAabb !== false
            && this.machine instanceof BottleShipMachine && !this.machine.opcodeAabbStats?.active
            ? this.machine : undefined;
        if (!aotEnabled && !hot && !opcodeAabbMachine) return false;
        if (this.machine.guestOffset || base < 0 || size <= 0 || base + size > this.mem8.length) return false;
        const ranges = this.moduleRanges.filter(range => range.start >= base && range.end <= base + size);
        if (ranges.length === 0) return false;
        const reportFailure = (error: unknown) => console.warn(`[WWT AOT] ${name}: ${String(error)}`);
        const generation = this.peAotGeneration;
        const bundle = this.bundlePeAot;
        let onStatus: ((status: PeAotStatus) => void) | undefined;
        if (opcodeAabbMachine) {
            try {
                const binding = await bindOpcodeAabb(opcodeAabbMachine, ranges)
                    ?? ((globalThis as { __wwtBlitz3d?: boolean }).__wwtBlitz3d !== false
                        ? await bindBlitz3d(opcodeAabbMachine, ranges) as unknown as Awaited<ReturnType<typeof bindOpcodeAabb>>
                        : undefined);
                if (binding && this.peAotGeneration === generation) opcodeAabbMachine.setOpcodeAabb(binding);
            } catch (error) {
                console.warn(`[WWT OPCODE] ${String(error)}`);
            }
        }
        try {
            const digest = await sha256Hex(file);
            if (this.peAotGeneration !== generation) return false;
            hot?.addImage(file, digest, base, size);
            if (!aotEnabled) return false;
            const executable = (pc: number) => ranges.some(range => range.start <= pc && pc < range.end);
            const saved = selector === "learn" ? [] : await peProfileEntries(digest, base, size, this.machine.warmProfile?.(digest));
            // Keep the canonical RVA order and leave obsolete, non-executable entries
            // out of the cache key for the current image.
            const profile = defaultFast ? saved.filter(executable) : saved;
            if (this.peAotGeneration !== generation) return false;
            const learnOnly = selector === "learn" || (selector === "auto" && !profile.length);
            if (!learnOnly && fast && options.__wwtPeAotLinkage === "page-local") return false;
            if (learnOnly || (defaultFast && hasOpfs)) {
                this.profileRecorder ??= new PeProfileRecorder();
                this.profileRecorder.watch(digest, base, ranges);
            }
<<<<<<< HEAD
            if (learnOnly) return false;
            const publish = cacheOnly || background ? undefined : this.beginPeAot?.(name);
=======
            if (learnOnly && (selector === "learn" || !bundle?.hasLayer)) return;
            const publish = this.beginPeAot?.(name);
>>>>>>> upstream/develop
            if (publish) {
                onStatus = status => {
                    if (this.peAotGeneration === generation) publish(status);
                };
                onStatus({ phase: "lookup" });
            }
            const packed = pristine ?? packMappedPe(this.mem8.subarray(base, base + size), file, base);
            const linkage = fast ? "full" : (options.__wwtPeAotLinkage ?? (selector === "auto" ? "full" : "page-local"));
            const imageBounds = linkage === "full" ? { base, end: base + size, executableRanges: ranges } : undefined;
            return await this.machine.loadPeAot(packed, name, executable, () => {
                if (this.peAotGeneration !== generation) return false;
                const fresh = packMappedPe(this.mem8.subarray(base, base + size), file, base);
                return fresh.length === packed.length && fresh.every((byte, index) => byte === packed[index]);
<<<<<<< HEAD
            }, profile, imageBounds, onStatus, cacheOnly, refreshOnly);
=======
            }, profile, imageBounds, onStatus, bundle, !learnOnly);
>>>>>>> upstream/develop
        } catch (error) {
            reportFailure(error);
            onStatus?.(error instanceof PeAotCompileTimeoutError
                ? { phase: "fallback", reason: "timeout", budgetMs: error.budgetMs }
                : { phase: "fallback", reason: "error" });
            return false;
        }
    }

    registerCodeRange(start: number, end: number, writable = true): void {
        if (start < 0 || end > this.mem8.length || start >= end) return;
        if (this.machine.wallClock) {
            for (let page = start >>> 12; page < Math.ceil(end / PAGE); page++) this.codeWriteOverrides.delete(page);
        }
        this.moduleRanges.push({ start, end, writable });
    }

    private codeEnd(address: number): number {
        for (let i = this.moduleRanges.length - 1; i >= 0; i--) {
            const range = this.moduleRanges[i];
            if (range.start <= address && address < range.end) return range.end;
        }
        // Keep default translation local to a page, with room to decode a straddling instruction.
        return this.machine.wallClock ? this.mem8.length : Math.min((address & ~(PAGE - 1)) + PAGE + 14, this.mem8.length);
    }

    invalidateCode(start: number, end: number): void {
        if (this.machine.invalidateTranslationPages) {
            const invalidated = this.machine.invalidateTranslationPages(start >>> 12,
                Math.min(this.pageLimit, Math.ceil(end / PAGE)));
            if (invalidated && this.running) this.requestYield();
            return;
        }
        // Include the preceding page: the final instruction there may straddle the write.
        const firstPage = Math.max(0, (start >>> 12) - 1);
        const endPage = Math.min(this.pageLimit, Math.ceil(end / PAGE));
        for (let page = firstPage; page < endPage; page++) {
            if (this.machine.l1At(page) !== this.machine.zeroL2) this.machine.setL1(page, this.machine.zeroL2);
        }
    }

    private cpuWord(cpu: number, offset: number): number { return this.words[(cpu + offset) >>> 2]; }
    private setCpuWord(cpu: number, offset: number, value: number): void { this.words[(cpu + offset) >>> 2] = value; }

<<<<<<< HEAD
=======
    // A CPU state above 2 GiB makes absolute typed-array and DataView offsets
    // non-int32, and V8 then deoptimizes the per-exit sync code for good. Views
    // based at the state blocks keep every offset small.
>>>>>>> upstream/develop
    private guestState(cpu: number): DataView {
        if (cpu !== this.guestStateCpu || !this.guestStateView) {
            this.guestStateView = new DataView(this.data.buffer, cpu, this.machine.abi.cpu.SIZE);
            this.guestStateCpu = cpu;
        }
        return this.guestStateView;
    }

    private readFpuSlot(index: number): number {
        const at = FPU_ST_OFFSET + index * F80_SIZE;
        const exponent = this.hostState.getUint16(at + 8, true);
<<<<<<< HEAD
        return exponent === RELAXED_TAG && this.hostState.getUint16(at + 10, true) === 0
=======
        return exponent === RELAXED_TAG
>>>>>>> upstream/develop
            ? this.hostState.getFloat64(at, true)
            : decodeF80(this.hostState.getUint32(at, true), this.hostState.getUint32(at + 4, true), exponent);
    }

    private applyHostState(cpu: number): void {
        const A = this.machine.abi.cpu;
        const g = this.guestState(cpu);
<<<<<<< HEAD
        const h = this.hostState;
=======
>>>>>>> upstream/develop
        this.words.set(this.reg32, (cpu + A.GPR) >>> 2);
        this.setCpuWord(cpu, A.EIP, this.instruction_pointer[0]);
        this.setCpuWord(cpu, A.FS_BASE, this.segment_offsets[4]);
        this.setCpuWord(cpu, A.GS_BASE, this.segment_offsets[5]);
        if (A.PAGE_DIRECTORY !== undefined) {
            const directory = (this.cr[0] & 0x80000000) ? ((this.cr[3] & -PAGE) || -1) >>> 0 : 0;
            this.setCpuWord(cpu, A.PAGE_DIRECTORY, directory);
            this.setCpuWord(cpu, A.PAGE_RAM_SIZE, this.mem8.length);
            if (A.PAGE_TLB !== undefined) {
                const cache = directory !== 0 && directory === this.managedPageDirectory && this.pageTlb.length > 0
                    && !(globalThis as { __wwtNoTlb?: boolean }).__wwtNoTlb;
                this.setCpuWord(cpu, A.PAGE_TLB, cache ? this.pageTlb.byteOffset : 0);
            }
            if (A.PAGE_HAS_MMIO !== undefined) this.setCpuWord(cpu, A.PAGE_HAS_MMIO, Number(this.io.mmio.hasApertures));
        }
        for (let segment = 0; segment < 6; segment++) g.setUint16(A.SEG_SEL + 2 * segment, this.sreg[segment], true);
        const flags = this.flags[0];
        this.setCpuWord(cpu, A.FK, 0);
        this.setCpuWord(cpu, A.FR, flags & ARITHMETIC_FLAGS);
        this.setCpuWord(cpu, A.DF, (flags & EFLAGS_DIRECTION) >>> 10);
        this.setCpuWord(cpu, A.EFLAGS_SYS, flags & SYSTEM_FLAGS);
        if (this.fpuLazyCpu === cpu) return;
        this.materializeFpu();
        this.applyHostFpu(cpu, A, g, h);
    }

    private applyHostFpu(cpu: number, A: BottleShipMachine["abi"]["cpu"], g: DataView, h: DataView): void {
        this.setCpuWord(cpu, A.FPU_TOP, this.fpu_stack_ptr[0] & 7);
        g.setUint16(A.FPU_CW, this.fpu_control_word[0], true);
        g.setUint16(A.FPU_SW, this.fpu_status_word[0] & ~0x3800, true);
        g.setUint8(A.FPU_TAG, ~this.fpu_stack_empty[0]);
<<<<<<< HEAD
        let i64Valid = this.exactX87Integers[64];
        const extHi = A.FPU_EXT_HI;
        const extLo = A.FPU_EXT_LO;
        const extended = extHi !== undefined && extLo !== undefined;
        for (let i = 0; i < 8; i++) {
            const at = FPU_ST_OFFSET + i * F80_SIZE;
            const exponent = h.getUint16(at + 8, true);
            const raw = exponent !== RELAXED_TAG || h.getUint16(at + 10, true) !== 0;
            const low = raw ? h.getUint32(at, true) : 0;
            const high = raw ? h.getUint32(at + 4, true) : 0;
            const value = raw ? decodeF80(low, high, exponent) : h.getFloat64(at, true);
            g.setFloat64(A.FPU_ST + i * 8, value, true);
            const bit = 1 << i;
            const integer = i64Valid & bit ? h.getBigInt64(REGISTER_BYTES - X87_I64_BYTES + i * 8, true) : undefined;
            if (integer !== undefined && Number(integer) !== value) i64Valid &= ~bit;
            if (extended) {
                const destination = extLo + i * 8;
                if (raw) {
                    this.setCpuWord(cpu, extHi + 4 * i, exponent | EXT_PRESENT);
                    g.setUint32(destination, low, true);
                    g.setUint32(destination + 4, high, true);
                } else if (integer !== undefined && (i64Valid & bit)) {
                    const negative = integer < 0n;
                    const magnitude = negative ? -integer : integer;
                    const exponent = magnitude === 0n ? 0 : magnitude.toString(2).length - 1;
                    const hi = EXT_PRESENT | (negative ? 0x8000 : 0) | (magnitude === 0n ? 0 : 0x3fff + exponent);
                    this.setCpuWord(cpu, extHi + 4 * i, hi);
                    g.setBigUint64(destination, magnitude << BigInt(63 - exponent), true);
                } else {
                    this.setCpuWord(cpu, extHi + 4 * i, 0);
                }
            }
        }
        if (A.FPU_I64_VALID !== undefined && A.FPU_I64 !== undefined) {
            const source = this.exactX87Integers.byteOffset;
            this.bytes.copyWithin(cpu + A.FPU_I64, source, source + 64);
            g.setUint8(A.FPU_I64_VALID, i64Valid);
        }
=======
        let i64Valid = A.FPU_I64_VALID !== undefined ? g.getUint8(A.FPU_I64_VALID) : 0;
        for (let i = 0; i < 8; i++) {
            const at = A.FPU_ST + i * 8;
            const value = this.readFpuSlot(i);
            if ((i64Valid & (1 << i)) !== 0 &&
                !Object.is(g.getFloat64(at, true), value)) i64Valid &= ~(1 << i);
            g.setFloat64(at, value, true);
        }
        if (A.FPU_I64_VALID !== undefined) g.setUint8(A.FPU_I64_VALID, i64Valid & g.getUint8(A.FPU_TAG));
>>>>>>> upstream/develop
        this.setCpuWord(cpu, A.MXCSR, this.mxcsr[0]);
        this.bytes.copyWithin(cpu + A.XMM, this.reg_xmm.byteOffset, this.reg_xmm.byteOffset + 128);
        this.bytes.set(this.independentMmxRegisters, cpu + A.MMX);
    }

    publishGuestState(cpu: number, eip: number, lazyFpu = false): void {
        const A = this.machine.abi.cpu;
        const g = this.guestState(cpu);
        const h = this.hostState;
        if (A.RETIRED_INSNS !== undefined) this.instruction_counter[0] = this.cpuWord(cpu, A.RETIRED_INSNS) >>> 0;
        const gpr = (cpu + A.GPR) >>> 2;
        this.words.copyWithin(this.reg32.byteOffset >>> 2, gpr, gpr + 8);
        this.instruction_pointer[0] = eip;
        this.flags[0] = this.machine.eflags(cpu);
        this.flags_changed[0] = 0;
        this.segment_offsets[4] = this.cpuWord(cpu, A.FS_BASE);
        this.segment_offsets[5] = this.cpuWord(cpu, A.GS_BASE);
        for (let segment = 0; segment < 6; segment++) this.sreg[segment] = g.getUint16(A.SEG_SEL + 2 * segment, true);
<<<<<<< HEAD
        if (lazyFpu) {
            if (this.fpuLazyCpu !== cpu) this.materializeFpu();
            this.fpuLazyCpu = cpu;
            return;
        }
        this.fpuLazyCpu = 0;
        this.publishGuestFpu(cpu, A, g, h);
    }

    materializeFpu(): void {
        const cpu = this.fpuLazyCpu;
        if (!cpu) return;
        this.fpuLazyCpu = 0;
        this.publishGuestFpu(cpu, this.machine.abi.cpu, this.guestState(cpu), this.hostState);
    }

    private publishGuestFpu(cpu: number, A: BottleShipMachine["abi"]["cpu"], g: DataView, h: DataView): void {
        this.fpu_stack_ptr[0] = this.cpuWord(cpu, A.FPU_TOP) & 7;
        this.fpu_control_word[0] = g.getUint16(A.FPU_CW, true);
=======
        this.fpu_stack_ptr[0] = this.cpuWord(cpu, A.FPU_TOP) & 7;
        this.fpu_control_word[0] = g.getUint16(A.FPU_CW, true);
        this.precisionControlExits[(this.fpu_control_word[0] >> 8) & 3]++;
>>>>>>> upstream/develop
        this.fpu_status_word[0] = g.getUint16(A.FPU_SW, true);
        this.fpu_stack_empty[0] = ~g.getUint8(A.FPU_TAG);
        for (let i = 0; i < 8; i++) {
            const at = FPU_ST_OFFSET + i * F80_SIZE;
<<<<<<< HEAD
            const hi = A.FPU_EXT_HI === undefined ? 0 : this.cpuWord(cpu, A.FPU_EXT_HI + i * 4);
            if (hi && A.FPU_EXT_LO !== undefined) {
                const source = A.FPU_EXT_LO + i * 8;
                h.setUint32(at, g.getUint32(source, true), true);
                h.setUint32(at + 4, g.getUint32(source + 4, true), true);
                h.setUint16(at + 8, hi, true);
                h.setUint16(at + 10, 1, true);
            } else {
                h.setFloat64(at, g.getFloat64(A.FPU_ST + i * 8, true), true);
                h.setUint16(at + 8, RELAXED_TAG, true);
                h.setUint16(at + 10, 0, true);
            }
        }
        if (A.FPU_I64_VALID !== undefined && A.FPU_I64 !== undefined) {
            const valid = g.getUint8(A.FPU_I64_VALID);
            this.exactX87Integers[64] = valid;
            const source = cpu + A.FPU_I64;
            if (valid) this.bytes.copyWithin(this.exactX87Integers.byteOffset, source, source + 64);
=======
            h.setFloat64(at, g.getFloat64(A.FPU_ST + i * 8, true), true);
            h.setUint16(at + 8, RELAXED_TAG, true);
>>>>>>> upstream/develop
        }
        this.mxcsr[0] = this.cpuWord(cpu, A.MXCSR);
        this.bytes.copyWithin(this.reg_xmm.byteOffset, cpu + A.XMM, cpu + A.XMM + 128);
        const mmx = cpu + A.MMX;
        this.bytes.copyWithin(this.independentMmxRegisters.byteOffset, mmx, mmx + this.independentMmxRegisters.byteLength);
        this.fpu_simd_dirty[0] = 1;
    }

    private runHotSmc(cpu: number, entry: number): boolean {
        const { abi } = this.machine;
        const A = abi.cpu;
        const directory = this.cpuWord(cpu, A.PAGE_DIRECTORY) >>> 0;
        if ((directory && directory !== this.managedPageDirectory) || this.io.mmio.hasApertures ||
            this.segment_offsets[1] !== 0 || this.segment_offsets[2] !== 0 || this.segment_offsets[3] !== 0) return false;
        if (this.shouldYield()) return this.preempt(cpu, entry);

        const retired = this.cpuWord(cpu, A.RETIRED_INSNS) >>> 0;
        const remaining = (this.cpuWord(cpu, A.PREEMPT_AT) - retired) >>> 0;
        if (remaining === 0 || remaining > 0x7fffffff) return this.preempt(cpu, entry);
        const firstReg = (cpu + A.GPR) >>> 2;
        const result = runSmcPage(this.data, this.words.subarray(firstReg, firstReg + 8),
            entry, this.machine.eflags(cpu), Math.min(remaining, 16384),
            (address, write) => address >= abi.null_limit && address + 4 <= this.mem8.length &&
                !(write && directory && address >= directory && address < directory + 1025 * PAGE) &&
                this.translateAddress(address, write) === address);
        if (!result.retired) return false;

        for (const page of result.writtenPages) {
            this.invalidateCode(page * PAGE, (page + 1) * PAGE);
        }
        this.setCpuWord(cpu, A.RETIRED_INSNS, retired + result.retired);
        this.setCpuWord(cpu, A.FK, 0);
        this.setCpuWord(cpu, A.FR, result.flags & ARITHMETIC_FLAGS);
        this.setCpuWord(cpu, A.EIP, result.pc);
        this.publishGuestState(cpu, result.pc);
        return true;
    }

    private shouldYield(): boolean {
        if (this.yieldRequested || this.cycleBudget[0] === 0) return true;
        const clock = this.machine.wallClock;
        return clock ? clock.now() >= this.wallDeadline : performance.now() >= this.sliceDeadline;
    }

    private readonly allowOpenBus = () =>
        EmulatorConfig.getInstance().osVersion.platformId === VER_PLATFORM_WIN32_WINDOWS;

    private preempt(cpu: number, eip: number): boolean {
        const leaf = this.syncLeaf;
        if (leaf?.cpu === cpu) return --leaf.remainingPolls <= 0 || performance.now() >= leaf.deadline;
        const A = this.machine.abi.cpu;
        if (this.machine.wallClock) {
            if (!this.yieldAtDeadline(cpu, eip, true)) return false;
            this.contract.preemptYields++;
            this.publishGuestState(cpu, eip);
            return true;
        }
        // A provider without instruction budgets calls here at backward edges, with
        // PREEMPT_AT set to the frozen tick. Count those observed retirements only.
        if (A.RETIRED_INSNS === undefined) {
            this.instruction_counter[0]++;
            if (!this.shouldYield()) return false;
        }
        this.publishGuestState(cpu, eip);
        return true;
    }

    private yieldAtDeadline(cpu: number, eip: number, publish: boolean): boolean {
        if (!this.shouldYield()) return false;
        const clock = this.machine.wallClock;
        if (this.yieldRequested || this.cycleBudget[0] === 0 || !clock || !this.sliceCapped || !this.onTimerDeadline
            || !this.inbandTimers) return true;
        const now = clock.now();
        // Timer polling may extend a shortened slice only up to the host loop budget.
        const end = this.sliceStart + SLICE_MS;
        if (now >= end) return true;
        if (publish) this.publishGuestState(cpu, eip);
        const ip = this.instruction_pointer[0], sp = this.reg32[4], fs = this.segment_offsets[4];
        const budget = this.onTimerDeadline();
        // A timer that redirected this thread or woke another needs the boundary.
        if (budget < 0 || this.yieldRequested || ip !== this.instruction_pointer[0] || sp !== this.reg32[4]
            || fs !== this.segment_offsets[4]) return true;
        const next = budget > 0 ? Math.min(end, now + Math.ceil(budget)) : end;
        this.sliceCapped = next < end;
        this.wallDeadline = next;
        this.setCpuWord(cpu, this.machine.abi.cpu.PREEMPT_AT, next);
        this.contract.timerExtensions++;
        return false;
    }

    private retireEmulatedInstruction(cpu: number): void {
        const retired = this.machine.abi.cpu.RETIRED_INSNS;
        this.instruction_counter[0]++;
        if (retired !== undefined) this.setCpuWord(cpu, retired, this.instruction_counter[0]);
    }

    /** Bytes a RET at `at` pops after the return address, or -1 when `at` holds no RET. */
    private returnPop(at: number): number {
        if (at + 3 > this.mem8.length) return -1;
        const opcode = this.mem8[at];
        if (opcode === 0xc3) return 0;
        return opcode === 0xc2 ? this.mem8[at + 1] | (this.mem8[at + 2] << 8) : -1;
    }

    /** Exact OUT DX,EAX used by the BottleShip thunk stubs. Leaves that only
     *  consume integer state can stay in the native WWT register file.
     *  Returns the next guest address, false when declined, null when not a stub. */
    private dispatchIntegerPort(cpu: number, eip: number): number | false | null {
        if (this.mem8[eip] !== 0xef || !this.io.ports[0xb077]?.write32) return null;
        const A = this.machine.abi.cpu;
        const regs = (cpu + A.GPR) >>> 2;
        if ((this.words[regs + 2] & 0xffff) !== 0xb077) return null;
        const functionId = this.words[regs] >>> 0;
        if (functionId === 0 || functionId >= 65536) return null;
        const oldCounter = this.instruction_counter[0];
        const retired = A.RETIRED_INSNS;
        const nextCounter = ((retired === undefined ? oldCounter : this.cpuWord(cpu, retired)) + 1) >>> 0;
        this.reg32[0] = functionId;
        this.reg32[1] = this.words[regs + 1];
        this.reg32[4] = this.words[regs + 4];
        this.instruction_counter[0] = nextCounter;
        const dispatched = this.wwtHypercall.dispatchInteger(functionId);
        if (!dispatched) {
            this.instruction_counter[0] = oldCounter;
            return dispatched;
        }
        this.words[regs] = this.reg32[0];
        let next = eip + 1;
        let counter = nextCounter;
        const pop = this.inlineReturn ? this.returnPop(next) : -1;
        const esp = this.words[regs + 4] >>> 0;
        if (pop >= 0 && esp + 4 <= this.mem8.length) {
            next = this.guestData.getUint32(esp, true);
            this.words[regs + 4] = esp + 4 + pop;
            this.instruction_counter[0] = counter = (counter + 1) >>> 0;
            this.contract.inlineReturns++;
        }
        this.contract.integerThunks++;
        this.setCpuWord(cpu, A.EIP, next);
        if (retired !== undefined) this.setCpuWord(cpu, retired, counter);
        return next;
    }

    private handleFault(cpu: number, code: number, eip: number, info: number): number | undefined {
        // Misses between a slice resuming and its first HLE call are mostly the outer frames
        // of an unwound stack re-entering at their return addresses.
        const F = this.machine.abi.fault;
        const leaf = this.syncLeaf;
        if (leaf?.cpu === cpu) {
            leaf.failure = (eip >= leaf.abortLo && eip < leaf.abortHi) || code === F.PORT_OUT32 ? 3 : 2;
            return this.machine.yieldAddress;
        }
        const directDeclined = code === F.PORT_OUT32 && (info | 0) < 0;
        if (code === F.PORT_OUT32) code = F.PRIVILEGED_INSTRUCTION;
        const portable = directDeclined ? false
            : code === F.PRIVILEGED_INSTRUCTION ? this.dispatchIntegerPort(cpu, eip) : null;
        if (typeof portable === "number") {
            if (!this.yieldAtDeadline(cpu, portable, true)) return portable;
            this.contract.thunkYields++;
            this.publishGuestState(cpu, portable);
            this.previous_ip[0] = eip;
            return this.machine.yieldAddress;
        }
        this.publishGuestState(cpu, eip, code === F.PRIVILEGED_INSTRUCTION && !this.eagerFpuSync);
        this.previous_ip[0] = eip;

        const id = this.reg32[0];
        const esp = this.reg32[4] >>> 0;
        const returnAddress = esp + 4 <= this.mem8.length ? this.guestData.getUint32(esp, true) : 0;
        const portIo = (code === F.PRIVILEGED_INSTRUCTION || code === F.ILLEGAL_INSTRUCTION)
            && emulateWwtPortIo(this, eip, this.retirePortIo, portable !== false, this.allowOpenBus);
        if (portIo) {
            const index = (this.portCursor++ % (this.recentPorts.length / 6)) * 6;
            this.recentPorts[index] = id;
            this.recentPorts[index + 1] = eip;
            this.recentPorts[index + 2] = esp;
            this.recentPorts[index + 3] = returnAddress;
            this.recentPorts[index + 4] = this.instruction_pointer[0];
            this.recentPorts[index + 5] = this.reg32[4];
        }
        const privileged = ((code === F.GENERAL_PROTECTION || code === F.PRIVILEGED_INSTRUCTION)
            && emulateProtectedInstruction(this, this.guestData, eip))
            || ((code === F.GENERAL_PROTECTION || code === F.UNSUPPORTED || code === F.ILLEGAL_INSTRUCTION)
                && emulateDescriptorInstruction(this, this.guestData, eip));
        if (!portIo && !privileged) {
            if (code === F.UNSUPPORTED) this.logUntranslatable(eip);
            if (this.faultCount++ < 8) this.logGuestFault(code, eip, info);
            const present = (this.cr[0] & 0x80000000) !== 0 && this.translateAddress(info, false, true) !== undefined;
            if (!deliverProtectedFault(this, this.guestData, F, code, eip, info, present)) return undefined;
        } else if (privileged) {
            this.retireEmulatedInstruction(cpu);
        }
        if (portIo) {
            this.contract.thunks++;
            // A handler that completed synchronously leaves EIP on the instruction after OUT.
            // Running that RET here is what the guest would execute next, including a parked
            // thunk whose [ESP] now names the spin loop.
            const after = (eip + 1) >>> 0;
            const pop = this.inlineReturn && this.mem8[eip] === 0xef && (this.instruction_pointer[0] >>> 0) === after
                ? this.returnPop(after) : -1;
            const esp = this.reg32[4] >>> 0;
            if (pop >= 0 && esp + 4 <= this.mem8.length) {
                this.instruction_pointer[0] = this.guestData.getUint32(esp, true);
                this.reg32[4] = esp + 4 + pop;
                this.retireEmulatedInstruction(cpu);
                this.contract.inlineReturns++;
            } else {
                this.contract.unwinds++;
            }
        }
        const yieldNow = this.in_hlt[0] !== 0 || this.yieldAtDeadline(cpu, this.instruction_pointer[0] >>> 0, false);
        this.applyHostState(cpu);
        if (yieldNow) {
            if (portIo) this.contract.thunkYields++;
            return this.machine.yieldAddress;
        }
        return this.instruction_pointer[0] >>> 0;
    }

    /** Once per address: the instruction the compiler could not translate, raised as #UD. */
    private logUntranslatable(eip: number): void {
        if (this.untranslatable.has(eip)) return;
        this.untranslatable.add(eip);
        const image = this.peImages.find(range => range.base <= eip && eip < range.end);
        const at = image ? `${image.name}+0x${(eip - image.base).toString(16)}` : `0x${eip.toString(16)}`;
        const bytes = Array.from(this.mem8.subarray(eip, eip + 15), value => value.toString(16).padStart(2, "0")).join(" ");
        console.warn(`[WWT] untranslatable instruction at ${at} bytes=[${bytes}]: raising #UD (STATUS_ILLEGAL_INSTRUCTION)`);
    }

    private logGuestFault(code: number, eip: number, info: number): void {
        const hex = (value: number) => (value >>> 0).toString(16);
        const regs = Array.from(this.reg32, hex);
        const bytes = Array.from(this.mem8.subarray(eip, eip + 15), value => hex(value).padStart(2, "0")).join(" ");
        console.warn(`[WWT] guest fault code=0x${hex(code)} eip=0x${hex(eip)} info=0x${hex(info)}`
            + ` flags=0x${hex(this.flags[0])} fs=0x${hex(this.segment_offsets[4])} bytes=[${bytes}]`
            + ` EAX=${regs[0]} ECX=${regs[1]} EDX=${regs[2]} EBX=${regs[3]}`
            + ` ESP=${regs[4]} EBP=${regs[5]} ESI=${regs[6]} EDI=${regs[7]}`);
        if (this.faultCount === 1) {
            const ports: string[] = [];
            for (let i = Math.max(0, this.portCursor - this.recentPorts.length / 6); i < this.portCursor; i++) {
                const at = (i % (this.recentPorts.length / 6)) * 6;
                ports.push(Array.from(this.recentPorts.subarray(at, at + 6), hex).join(":"));
            }
            const misses: string[] = [];
            for (let i = Math.max(0, this.missCursor - this.recentMisses.length); i < this.missCursor; i++) {
                misses.push(hex(this.recentMisses[i % this.recentMisses.length]));
            }
            console.warn(`[WWT] last ports (id:EIP:ESP:return:resume EIP:resume ESP) ${ports.join(" ")}; misses ${misses.join(" ")}`);
        }
    }
}
