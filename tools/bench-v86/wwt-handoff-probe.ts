import { handoffV86ToWwt, type V86HandoffSource } from "../../src/experimental/wwt-handoff";
import { F80_SIZE, FPU_ST_OFFSET } from "../../src/worker/core/fpu-helper";
import { toPlainGuestMemory } from "../../src/worker/core/memory/guest-memory";
import type { WwtCpu } from "../../src/worker/wwt/cpu";
import type { BottleShipMachine } from "../../src/worker/wwt/machine";
import type { WwtCompiler } from "../../src/worker/wwt/translator";

interface ProbeSource extends V86HandoffSource {
    instruction_pointer: Int32Array;
    instruction_counter: Uint32Array;
    fpu_stack_ptr: Uint8Array;
    reboot_internal(): void;
    load_multiboot(image: ArrayBuffer): void;
    wm: { exports: V86HandoffSource["wm"]["exports"] & {
        set_relaxed_fpu(enabled: number): void;
        set_park_eip(address: number): void;
    } };
    io: { register_write(port: number, device: null, write8: () => void): void };
}

export interface ProbeV86 {
    v86: { cpu: ProbeSource; tick_hooks_after?: () => void };
    add_listener(event: string, listener: () => void): void;
    run(): Promise<void>;
    stop(): Promise<void>;
    destroy(): Promise<void>;
}

const BASE = 0x100000;
const ENTRY = BASE + 0x40;
const RESULT = BASE + 0x1000;
const STACK = BASE + 0x2000;
const DIRECTORY = BASE + 0x3000;
const PAGE_TABLE = BASE + 0x4000;
const DATA_FRAME = BASE + 0x5000;
const PATTERN = 0x12345678;
const FS_PATTERN = 0x55667788;
const GDT = BASE + 0x400;
const GDTR = GDT + 32;
const RELEASE = RESULT + 16;
const EXIT_PORT = 0x1234;
const START_PORT = 0xe0;
const HLE_PORT = 0xb077;

function makeImage(paged: boolean, aliasDataPage: boolean): { image: ArrayBuffer; resume: number; end: number; physicalResult: number } {
    const image = new ArrayBuffer(paged ? 0x6000 : 0x2000);
    const data = new DataView(image);
    const bytes = new Uint8Array(image);
    const header = [0x1badb002, 0x10000, -0x1baeb002, BASE, BASE, BASE + image.byteLength, BASE + image.byteLength, ENTRY];
    header.forEach((value, i) => data.setUint32(i * 4, value, true));
    const physicalResult = paged && aliasDataPage ? DATA_FRAME : RESULT;
    data.setFloat64(physicalResult + 24 - BASE, 1.25, true);
    const descriptor = (entry: number, base: number, access: number) => {
        const offset = GDT - BASE + entry * 8;
        data.setUint16(offset, 0xffff, true);
        data.setUint16(offset + 2, base & 0xffff, true);
        data.setUint8(offset + 4, base >>> 16 & 0xff);
        data.setUint8(offset + 5, access);
        data.setUint8(offset + 6, 0xcf); // 32-bit, 4 KiB granularity, 4 GiB limit
        data.setUint8(offset + 7, base >>> 24);
    };
    descriptor(1, 0, 0x9a);
    descriptor(2, 0, 0x92);
    descriptor(3, RESULT, 0x92);
    data.setUint16(GDTR - BASE, 31, true);
    data.setUint32(GDTR - BASE + 2, GDT, true);
    if (paged) {
        data.setUint32(DIRECTORY - BASE, PAGE_TABLE | 3, true);
        for (let i = 0; i < 1024; i++) {
            data.setUint32(PAGE_TABLE - BASE + i * 4, (i * 4096 === RESULT ? physicalResult : i * 4096) | 3, true);
        }
    }
    let cursor = ENTRY - BASE;
    const emit = (...code: number[]) => { bytes.set(code, cursor); cursor += code.length; };
    const imm = (value: number) => { data.setUint32(cursor, value, true); cursor += 4; };
    emit(0xfa, 0xbc); imm(STACK);                         // cli; mov esp, STACK
    emit(0x0f, 0x01, 0x15); imm(GDTR);                    // lgdt [gdtr]
    emit(0x66, 0xb8, 0x18, 0x00, 0x8e, 0xe0);             // mov ax, 0x18; mov fs, ax
    emit(0x0f, 0x20, 0xe0, 0x0d); imm(0x200);             // mov eax, cr4; or eax, OSFXSR
    emit(0x0f, 0x22, 0xe0);                               // mov cr4, eax
    if (paged) {
        emit(0xb8); imm(DIRECTORY);
        emit(0x0f, 0x22, 0xd8);                           // mov cr3, eax
        emit(0x0f, 0x20, 0xc0, 0x0d); imm(0x80010000);    // mov eax, cr0; or eax, PG|WP
        emit(0x0f, 0x22, 0xc0);                           // mov cr0, eax
    }
    emit(0xb9); imm(250_000);
    emit(0x49, 0x75, 0xfd);                               // dec ecx; jnz loop
    emit(0xe6, START_PORT);                              // out START_PORT, al
    emit(0x83, 0x3d); imm(RELEASE); emit(0, 0x74, 0xf7);  // wait for the target compiler
    emit(0xc7, 0x05); imm(RESULT); imm(41);                // mov dword [result], 41
    emit(0x64, 0xc7, 0x05); imm(64); imm(FS_PATTERN);      // mov dword fs:[64], PATTERN
    emit(0xbb); imm(PATTERN);                             // mov ebx, PATTERN
    emit(0x66, 0x0f, 0x6e, 0xc3);                         // movd xmm0, ebx
    emit(0xdb, 0xe3, 0xdd, 0x05); imm(RESULT + 24);        // fninit; fld qword [result+24]
    emit(0xb8); imm(-1);
    emit(0x83, 0xc0, 0x01, 0xe6, 0xe1);                   // add eax, 1; out 0xe1, al (block boundary)
    const resume = BASE + cursor;
    emit(0x83, 0x15); imm(RESULT); emit(0x00);             // adc dword [result], 0
    emit(0x66, 0x0f, 0x7e, 0x05); imm(RESULT + 4);         // movd [result+4], xmm0
    emit(0xdd, 0x1d); imm(RESULT + 8);                    // fstp qword [result+8]
    emit(0x64, 0xa1); imm(64);                           // mov eax, fs:[64]
    emit(0xa3); imm(RESULT + 20);                         // mov [result+20], eax
    emit(0x0f, 0x31, 0xa3); imm(RESULT + 80);            // rdtsc; mov [result+80], eax
    emit(0x89, 0x15); imm(RESULT + 84);                   // mov [result+84], edx
    emit(0xba); imm(HLE_PORT);
    emit(0xb8); imm(17);
    emit(0xe8); imm(18);                                 // call the usual OUT/RET thunk
    emit(0xa3); imm(RESULT + 28);                        // caller sees the thunk result
    emit(0xba); imm(EXIT_PORT);
    emit(0xa1); imm(RESULT);                              // mov eax, [result]
    emit(0xef, 0xf4);                                    // out dx, eax; hlt
    emit(0x90, 0xef, 0xc3);                              // padding; thunk: out dx, eax; ret
    return { image, resume, end: BASE + cursor, physicalResult };
}

export interface HandoffProbeCode {
    address: number;
    bytes: Uint8Array<ArrayBuffer>;
}

export function compileHandoffProbe(compiler: WwtCompiler, ramSize: number, code: HandoffProbeCode, relocatedRam = false) {
    return WebAssembly.compile(compiler.translate(code.bytes, code.address, [], ramSize, false, 0, relocatedRam));
}

export interface PreparedHandoffProbe {
    cpu: WwtCpu;
    machine: BottleShipMachine;
    compiled: WebAssembly.Module;
}

export async function runHandoffProbe(makeV86: () => ProbeV86,
    prepareWwt: (code: HandoffProbeCode, source: V86HandoffSource) => Promise<PreparedHandoffProbe>, relaxed: boolean,
    { changeCode = false, paged = false, aliasDataPage = false } = {}) {
    const { image, resume, end, physicalResult } = makeImage(paged, aliasDataPage);
    const code = { address: resume, bytes: new Uint8Array(image.slice(resume - BASE, end - BASE)) };
    const started = performance.now();
    const globals = globalThis as { __jitCompileStats?: { count: number; bytes: number } };
    const previousStats = globals.__jitCompileStats;
    const jitStats = { count: 0, bytes: 0 };
    const v86 = makeV86();
    let preparing: Promise<PreparedHandoffProbe | { error: unknown }> | undefined;
    try {
        globals.__jitCompileStats = jitStats;
        await new Promise<void>(resolve => v86.add_listener("emulator-loaded", resolve));
        const source = v86.v86.cpu;
        source.reboot_internal();
        source.load_multiboot(image);
        source.wm.exports.set_relaxed_fpu(Number(relaxed));
        source.wm.exports.set_park_eip(resume);
        let firstAt = 0;
        let readyAt = 0;
        let v86WhilePreparing = 0;
        let v86CompiledAtStart = 0;
        source.io.register_write(START_PORT, null, () => {
            if (preparing) return;
            firstAt = performance.now() - started;
            v86CompiledAtStart = jitStats.count;
            const retiredAtStart = source.instruction_counter[0];
            preparing = Promise.resolve().then(() => prepareWwt(code, source))
                .catch((error: unknown) => ({ error }))
                .then(result => {
                    readyAt = performance.now() - started;
                    v86WhilePreparing = (source.instruction_counter[0] - retiredAtStart) >>> 0;
                    toPlainGuestMemory(source.mem8)[physicalResult + RELEASE - RESULT] = 1;
                    return result;
                });
        });
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("v86 did not reach the handoff")), 10_000);
            v86.v86.tick_hooks_after = () => {
                if (source.instruction_pointer[0] >>> 0 !== resume) return;
                clearTimeout(timer);
                void v86.stop().then(resolve, reject);
            };
            void v86.run().catch(error => { clearTimeout(timer); reject(error); });
        });
        const parkedAt = performance.now() - started;
        const resumedPc = source.instruction_pointer[0] >>> 0;
        if (resumedPc !== resume) throw new Error(`v86 parked at 0x${resumedPc.toString(16)}, expected 0x${resume.toString(16)}`);
        const prepared = await preparing;
        if (!prepared) throw new Error("v86 did not signal the first stage");
        if ("error" in prepared) throw prepared.error;
        const sourceRam = toPlainGuestMemory(source.mem8);
        const before = new DataView(sourceRam.buffer, sourceRam.byteOffset + physicalResult, 4).getUint32(0, true);
        const flags = source.get_eflags();
        const retired = source.instruction_counter[0];
        const fpuTag = new DataView(source.wasm_memory.buffer)
            .getUint16(FPU_ST_OFFSET + source.fpu_stack_ptr[0] * F80_SIZE + 8, true);
        // Change the ADC immediate after preparation to exercise the demand fallback.
        if (changeCode) sourceRam[resume + 6] = 1;
        const { cpu, machine, compiled } = prepared;
        const handoffStarted = performance.now();
        handoffV86ToWwt(source, cpu);
        const v86Tsc = source.current_tsc[1] * 2 ** 32 + source.current_tsc[0];
        // The fixture assigns this range to code. Verify the captured source
        // against the transferred RAM before publishing the compiled entries.
        const warm = code.bytes.every((byte, i) => cpu.mem8[resume + i] === byte);
        if (machine.guestOffset) {
            machine.seedPreparedDemand(new Map([[resume, { address: resume, bytes: code.bytes, module: compiled }]]));
        } else if (warm) {
            machine.loadModuleSync(compiled, "handoff probe", address => address >= resume && address < end);
        }
        const handoffMs = performance.now() - handoffStarted;
        cpu.io.register_write(HLE_PORT, null, undefined, undefined, value => { cpu.reg32[0] = value + 5; });
        let port: number | undefined;
        cpu.io.register_write(EXIT_PORT, null, undefined, undefined, value => {
            port = value;
            cpu.requestYield();
        });
        for (let slices = 0; slices < 100 && port === undefined; slices++) {
            cpu.main_loop();
            if (port === undefined) await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        const result = new DataView(cpu.mem8.buffer, cpu.mem8.byteOffset + physicalResult, 88);
        return {
            relaxed, ramBytes: cpu.mem8.length, firstAt, parkedAt, readyAt, v86WhilePreparing, v86CompiledAtStart, handoffMs,
            finishedAt: performance.now() - started, warm, flags, retired, fpuTag, before,
            port, integer: result.getUint32(0, true),
            sharedRam: cpu.wasm_memory === source.wasm_memory && cpu.mem8.byteOffset === sourceRam.byteOffset,
            resultInV86Ram: new DataView(sourceRam.buffer, sourceRam.byteOffset + physicalResult, 4).getUint32(0, true),
            v86Tsc, wwtTsc: Number(result.getBigUint64(80, true)),
            xmm: result.getUint32(4, true), x87: result.getFloat64(8, true), fs: result.getUint32(20, true),
            compiled: cpu.getTranslationStats().compiled,
            stagedHits: machine.stagedDemandHits,
            hleResult: result.getUint32(28, true),
        };
    } finally {
        globals.__jitCompileStats = previousStats;
        try {
            await v86.destroy();
        } finally {
            const prepared = await preparing;
            if (prepared && "cpu" in prepared) prepared.cpu.dispose();
        }
    }
}
