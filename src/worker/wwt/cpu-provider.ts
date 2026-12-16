import { BottleShipMachine } from "./machine";
import type { PeAotStatus } from "./pe-aot-progress";
import type { BundlePeAot } from "./pe-aot-layer";
import { WwtCompiler } from "./translator";
import type { WwtMode } from "./mode";
import type { WwtWallClock } from "./wall-clock";
import type { WarmPackageStats } from "./warm-package";

<<<<<<< HEAD
export const WWT_ABI11_SHA256 = "7568ae2cf49bc9f88829b445da57c3399821f0479413c9bc172e91c7217e6cd3";
const WWT_COMPACT_ABI11_SHA256 = "e4023cf766bedfbcb7bda588f32096559067e0d36882a2dbf34d829fa588c2ac";
const WWT_INDIRECT_CACHE_ABI11_SHA256 = "af5a3cef6e50d4b23878cb7994d67ec4b84c1ce3f46231f31170424083e52b55";
export const WWT_MEMORY_ABI11_SHA256 = "905640b7068fe08d42c16bd005a6c04a930faeb5c5be8a2dbd8ddb92f8c36839";
export const WWT_FUNCTION_REGIONS_ABI11_SHA256 = "64aadb790ddaec4bead9bc9bd0f355fc2065e15a6b959f337375d804721e51d6";
const WWT_CODE_PAGE_BITS_ABI11_SHA256 = "77cf32333f3e8cd50c981e2be4bd159c8a8ad1348f8256be50945671bb0d7b48";

const WWT_R_PACKAGE_SHA256 = "4b9e181e8ade44af83d82858c21cc4975471b7dba61864b757f428b3ae96a938";
=======
export const WWT_ABI11_SHA256 = "043ffc56f5426370ee55d3187ff1b1ca3aeb85288f284a5609f794c741435fc8";
>>>>>>> upstream/develop

export interface WwtAbi {
    version: number;
    traps_section?: string;
    trap?: Record<string, number>;
    stop_address: number;
    yield_address: number;
    funcs_section: string;
    null_limit: number;
    native_layout: Record<string, number>;
    cpu: Record<string, number>;
    fault: Record<string, number>;
}

export interface WwtPeImageBounds {
    base: number;
    end: number;
    executableRanges?: readonly { start: number; end: number }[];
}

export interface WwtModule {
    instance: WebAssembly.Instance;
}

export interface WwtMachine {
    abi: WwtAbi;
    memory: WebAssembly.Memory;
    guestOffset?: number;
    table: WebAssembly.Table;
    natives: WebAssembly.ModuleImports;
    readonly translationStats?: Readonly<{ compiled: number; compilerMs: number; installMs: number; wasmBytes: number;
        demandPoolSubmitted?: number; demandPoolInstalled?: number; demandPoolEntries?: number; demandPoolFailed?: number;
        demandPoolTranslateMs?: number; demandPoolCompileMs?: number; demandPoolInstallMs?: number }>;
    guestLimit: number;
    stopAddress: number;
    yieldAddress: number;
    zeroL2: number;
    storeMap: number;
    tickAddr: number;
    wallClock?: WwtWallClock;
    refreshWallTimers?: () => void;
    canWriteCode?: (pageAddress: number) => boolean;
    updateCodePermissions?(firstPage: number, endPage: number): boolean;
    setParkExit?(address: number, publish: (cpu: number, pc: number) => void): () => void;
    dispose?(): void;
    codeEnd?: (address: number) => number;
    hotBlocks?: import("./hot-blocks").WwtHotBlocks;
    invalidateTranslationPages?(first: number, end: number): boolean;
    canExecute?: (address: number) => boolean;
    onMiss?: (cpu: number, address: number) => number;
    onFault?: (cpu: number, code: number, eip: number, info: number) => number | undefined;
    onPreempt?: (cpu: number, eip: number) => boolean;
    onMmio?: (cpu: number, address: number, size: number, write: boolean) => number;
    prepareWarmPackage?(url?: string, recording?: unknown, measure?: boolean, deferDemand?: boolean): Promise<void>;
    startWarmDemand?(): void;
    warmProfile?(digest: string): readonly number[];
    warmStats?(): WarmPackageStats | undefined;
    closeWarmRecording?(): number | undefined;
    recordForeignWarm?(...args: Parameters<import("./warm-package").WarmRecordSink>): boolean;
    onHotSmc?: (cpu: number, eip: number) => boolean;
    init(): Promise<void>;
    enableMmio(): boolean;
    newCpu(): number;
    freeCpu(cpu: number): void;
    nativeAlloc(size: number, alignment?: number): number;
    lookup(address: number): number;
    l1At(page: number): number;
    setL1(page: number, value: number): void;
    loadModuleSync(bytes: Uint8Array, name: string): WwtModule;
    loadPeAot(file: Uint8Array<ArrayBuffer>, name: string, executable: (address: number) => boolean,
        verifyCurrent: () => boolean, profile?: number[], fullImage?: WwtPeImageBounds,
<<<<<<< HEAD
        onStatus?: (status: PeAotStatus) => void, cacheOnly?: boolean, refreshOnly?: boolean): Promise<boolean>;
=======
        onStatus?: (status: PeAotStatus) => void, bundle?: BundlePeAot, allowCompile?: boolean): Promise<void>;
>>>>>>> upstream/develop
    eflags(cpu: number): number;
    run(cpu: number, eip: number): number;
}

export async function loadWwtProvider(base: string, guestLimit: number, mode: WwtMode | boolean = "fast",
    warmCompiler?: "4b9e181e"): Promise<WwtMachine> {
    const prefix = base.endsWith("/") ? base : base + "/";
    const fast = mode === "fast";
    const inlinePageWalk = Boolean((globalThis as { __wwtInlinePageWalk?: boolean }).__wwtInlinePageWalk);
    if (typeof SharedArrayBuffer === "undefined" || globalThis.crossOriginIsolated === false) {
        throw new Error("WWT needs cross-origin isolation (COOP and COEP) for shared WebAssembly memory");
    }
    const relaxedX87 = fast && (globalThis as { __x87Strict?: boolean }).__x87Strict !== true;
    const useWarmCompiler = fast && warmCompiler === "4b9e181e";
    const experiments = globalThis as {
        __wwtCodePageBits?: boolean; __wwtIndirectCache?: boolean; __wwtCompactX87Compare?: boolean; __wwtMemoryExecution?: boolean;
    };
    const codePageBits = fast && !useWarmCompiler && experiments.__wwtCodePageBits === true;
    const indirectCache = fast && !useWarmCompiler && !codePageBits && experiments.__wwtIndirectCache === true;
    const compactX87Compare = relaxedX87 && !useWarmCompiler && !codePageBits && !indirectCache &&
        experiments.__wwtCompactX87Compare === true;
    const memoryExecution = fast && !useWarmCompiler && !codePageBits && !indirectCache && !compactX87Compare &&
        experiments.__wwtMemoryExecution === true;
    const [abi11File, abi11Digest] = useWarmCompiler ? ["wwt_abi11_4b9e181e.wasm", WWT_R_PACKAGE_SHA256]
        : codePageBits ? ["wwt_abi11_page_bits.wasm", WWT_CODE_PAGE_BITS_ABI11_SHA256]
        : indirectCache ? ["wwt_abi11_ic.wasm", WWT_INDIRECT_CACHE_ABI11_SHA256]
        : compactX87Compare ? ["wwt_abi11_compact.wasm", WWT_COMPACT_ABI11_SHA256]
        : memoryExecution ? ["wwt_abi11_memory.wasm", WWT_MEMORY_ABI11_SHA256]
        : ["wwt_abi11_function_regions.wasm", WWT_FUNCTION_REGIONS_ABI11_SHA256];
    const compiler = await WwtCompiler.load(prefix + (fast ? abi11File : "wwt_wasm.wasm"),
        fast || mode === true, inlinePageWalk, relaxedX87, compactX87Compare);
    if (fast && compiler.sourceDigest !== abi11Digest) {
        throw new Error("Unexpected SHA-256 for the pinned WWT ABI11 provider");
    }
    if (fast ? compiler.abi.version !== 11 : compiler.abi.version !== 12) {
        throw new Error(`Unexpected WWT ABI ${compiler.abi.version} for the selected execution mode`);
    }
    const debug = globalThis as { __wwtRegionWindow?: number; __wwtRegionOpt?: number };
    const machine = new BottleShipMachine(compiler, guestLimit,
        fast ? 0x40000 : debug.__wwtRegionWindow, fast ? 0 : debug.__wwtRegionOpt);
    try {
        await machine.init();
        if (fast && (globalThis as { __wwtDemandPool?: boolean }).__wwtDemandPool !== false) {
            machine.enableDemandPool();
        }
        await machine.wallClock?.init();
        return machine;
    } catch (error) {
        machine.dispose();
        throw error;
    }
}
