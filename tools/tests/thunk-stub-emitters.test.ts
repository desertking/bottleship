// Byte-identity snapshot test for the PUBLIC x86 stub/trampoline emitters that used to
// live on ThunkMemoryManager. Each emitter is
// driven with fixed, representative arguments against a deterministic fake allocator and
// a zeroed guest memory; the SHA-256 of every emitted region plus the returned address
// structure is frozen below.
//
// These hashes pin the EXACT machine code bytes. If a hash changes, the emitter's codegen
// changed — for a mechanical move that means the move is broken. Fix the code, do NOT
// re-freeze the hashes (re-freezing is only legitimate for a deliberate codegen change,
// reviewed as such). To regenerate after a deliberate change:
//   SNAPSHOT_PRINT=1 bun test tools/tests/thunk-stub-emitters.test.ts

import { describe, it, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { writeHeapSlabStubs } from '../../src/worker/modules/kernel32/heap-slab-stubs';
import { writeCrtSlabStubs, writeGetcStub, writeCaseFoldStubs } from '../../src/worker/modules/crt-slab-stubs';
import { writeLocaleStubs } from '../../src/worker/modules/kernel32/locale-stubs';
import { writeMbwcStubs } from '../../src/worker/modules/kernel32/mbwc-stubs';
import { writeTebStubs } from '../../src/worker/modules/kernel32/teb-stubs';
import {
    writeShadowTrampoline,
    writeOwnerDisarmScalarTrampoline,
    writeStructCaptureTrampoline,
    writeMultiStructCaptureTrampoline,
    writeUpDrawCaptureTrampoline,
    writeIncRefStubTrampoline,
    writeDecRefStubTrampoline,
    type StructCaptureScalarGuard,
} from '../../src/worker/modules/d3d9/capture-trampolines';
import type { ShadowTrampolineSpec } from '../../src/worker/modules/d3d9/capture-trampolines';
import { stubsPreserveEflags, type StubAllocator } from '../../src/worker/core/thunking/thunk-memory-manager';
import { LOCALE_STUB_BAIL_REASONS } from '../../src/worker/modules/kernel32/locale-data';
import { GL_EYE_PLANE, GL_OBJECT_PLANE, GL_Q, GL_S, GL_TEXTURE_GEN_MODE } from '../../src/worker/modules/opengl32/constants';

const PRINT = !!process.env.SNAPSHOT_PRINT;

/** 1 MiB guest memory — small, but all fake-allocated addresses land inside it. */
const MEM_SIZE = 1 << 20;

interface Ctx {
    mem: Uint8Array;
    getMemory: () => Uint8Array;
    allocator: StubAllocator;
}

/** Fresh emitter context: zeroed memory + deterministic bump allocator from 0x1000. */
function mkCtx(): Ctx {
    const mem = new Uint8Array(MEM_SIZE);
    let bump = 0x1000;
    const allocator: StubAllocator = {
        alloc(size: number): number {
            const addr = bump;
            bump = (bump + size + 15) & ~15;
            return addr;
        },
    };
    return { mem, getMemory: () => mem, allocator };
}

function sha(mem: Uint8Array, base: number, end: number): string {
    return createHash('sha256').update(mem.subarray(base, end)).digest('hex');
}

interface Snapshot {
    result: unknown;
    hashes: Record<string, string>;
}

// Fixed representative arguments (arbitrary but stable guest addresses; they are baked
// into the emitted code as imm32/disp32, so they are part of the pinned bytes).
const SLAB_CTL = 0x20000;
const LUT = 0x20100;
const TRAP_A = 0x30000;
const TRAP_B = 0x30040;
const RING_CTRL = 0x40000;
const RING_DATA = 0x40010;
const RING_CAP = 0x8000;
const OWNER_GLOBAL = 0x20400;

/** SetSamplerState-shaped spec: two range-guarded key parts folded into one slot. */
const SAMPLER_SPEC: ShadowTrampolineSpec = {
    argCount: 3,
    valueArgIndex: 2,
    slotCount: 256,
    keyParts: [
        { argIndex: 1, shift: 4, max: 16 },
        { argIndex: 2, shift: 0, max: 16 },
    ],
};

/** SetRenderState-shaped spec: single key part with max > 0x7F (imm32 cmp form). */
const RENDERSTATE_SPEC: ShadowTrampolineSpec = {
    argCount: 3,
    valueArgIndex: 2,
    slotCount: 256,
    keyParts: [{ argIndex: 1, shift: 0, max: 256 }],
};

const cases: Record<string, (ctx: Ctx) => Snapshot> = {
    heapSlabStubs: (ctx) => {
        const r = writeHeapSlabStubs(ctx.allocator, ctx.getMemory, SLAB_CTL, LUT, TRAP_A, TRAP_B);
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    crtSlabStubs: (ctx) => {
        const r = writeCrtSlabStubs(ctx.allocator, ctx.getMemory, SLAB_CTL, LUT, TRAP_A, TRAP_B);
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    getcStub: (ctx) => {
        // Borland FILE layout: level @ +0, curp @ +20 (see msvcrt.getBorlandFileLayout).
        const r = writeGetcStub(ctx.allocator, ctx.getMemory, TRAP_A, 0, 20);
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    caseFoldStubs: (ctx) => {
        const r = writeCaseFoldStubs(ctx.allocator, ctx.getMemory, LUT, LUT + 0x100);
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    localeStubs: (ctx) => {
        const r = writeLocaleStubs(ctx.allocator, ctx.getMemory, SLAB_CTL, TRAP_A);
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    mbwcStubs: (ctx) => {
        // cp 1252 with CP_OEMCP aliased in — the shape that emits BOTH extra compares.
        const r = writeMbwcStubs(ctx.allocator, ctx.getMemory, SLAB_CTL, 1252, true, TRAP_A, TRAP_B);
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    tebStubs: (ctx) => {
        const r = writeTebStubs(ctx.allocator, ctx.getMemory, { tlsGetValue: 0x101, tlsSetValue: 0x102, flsSetValue: 0x103 });
        return { result: r, hashes: { region: sha(ctx.mem, r.regionBase, r.regionEnd) } };
    },
    shadowTrampolineSampler: (ctx) => {
        const r = writeShadowTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP, OWNER_GLOBAL, SAMPLER_SPEC);
        return {
            result: r,
            hashes: {
                code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd),
                data: sha(ctx.mem, r.dataRegionBase, r.dataRegionEnd),
            },
        };
    },
    shadowTrampolineRenderStateNoOwner: (ctx) => {
        // lastOwnerGlobal = 0 disables the owner gate (different codegen path).
        const r = writeShadowTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP, 0, RENDERSTATE_SPEC);
        return {
            result: r,
            hashes: {
                code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd),
                data: sha(ctx.mem, r.dataRegionBase, r.dataRegionEnd),
            },
        };
    },
    ownerDisarmScalarTrampoline: (ctx) => {
        const r = writeOwnerDisarmScalarTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP, 1, OWNER_GLOBAL);
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    structCaptureTrampoline: (ctx) => {
        // SetTransform-shaped: (this, pMatrix) with a 16-dword payload.
        const r = writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 2, ptrArgIndex: 1, payloadDwords: 16 });
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    multiStructCaptureTrampoline: (ctx) => {
        // grDrawTriangle-shaped: three GrVertex* and the 12 floats a draw reads from each.
        const r = writeMultiStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndices: [0, 1, 2], payloadDwords: 12 });
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    upDrawCaptureTrampoline: (ctx) => {
        const r = writeUpDrawCaptureTrampoline(ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP);
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    incRefStubTrampoline: (ctx) => {
        // Texture9::AddRef shape: count at +4, stdcall ret 4, vtable gate word at OWNER_GLOBAL.
        const r = writeIncRefStubTrampoline(ctx.allocator, ctx.getMemory,
            { fieldOffset: 4, popBytes: 4, expectVtableAddr: OWNER_GLOBAL });
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    incRefStubTrampolineVerify: (ctx) => {
        const r = writeIncRefStubTrampoline(ctx.allocator, ctx.getMemory,
            { fieldOffset: 4, popBytes: 4, expectVtableAddr: OWNER_GLOBAL, predictAddr: LUT });
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    decRefStubTrampoline: (ctx) => {
        // Texture9::Release shape: count at +4, stdcall ret 4, vtable gate word at OWNER_GLOBAL.
        const r = writeDecRefStubTrampoline(ctx.allocator, ctx.getMemory,
            { fieldOffset: 4, popBytes: 4, expectVtableAddr: OWNER_GLOBAL });
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
    decRefStubTrampolineVerify: (ctx) => {
        const r = writeDecRefStubTrampoline(ctx.allocator, ctx.getMemory,
            { fieldOffset: 4, popBytes: 4, expectVtableAddr: OWNER_GLOBAL, predictAddr: LUT });
        return { result: r, hashes: { code: sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd) } };
    },
};

// Frozen snapshots (generated on the pre-move code; MUST NOT change across the move).
const EXPECTED: Record<string, Snapshot> = {
    heapSlabStubs: {"result":{"heapAllocStub":4096,"heapFreeStub":4263,"regionBase":4096,"regionEnd":4608},"hashes":{"region":"4de9722997e8271084f9315e0fe9e0c3bae177fd2475c18ac2808a4a1ddb1c08"}},
    crtSlabStubs: {"result":{"mallocStub":4096,"freeStub":4245,"regionBase":4096,"regionEnd":4608},"hashes":{"region":"1a43f680b399c70a0ae1f452b9f0940f4978ec37e0b07022ce977dd205329870"}},
    getcStub: {"result":{"getcStub":4096,"regionBase":4096,"regionEnd":4160},"hashes":{"region":"7164114dee4b9bf1cf713e04d53500a1cf0aa472b1aa6cdc1b8a3dfad854f2c0"}},
    caseFoldStubs: {"result":{"tolowerStub":4096,"toupperStub":4108,"regionBase":4096,"regionEnd":4128},"hashes":{"region":"361bd870014fab9f407fc15d3cfe66b4e9468a933f6d6ca6aae0640e20fb0946"}},
    localeStubs: {"result":{"getLocaleInfoWStub":4096,"tableAddr":131072,"regionBase":4096,"regionEnd":4608},"hashes":{"region":"b393bd49291ee6c29070494be5f94fdd2e20de66702baeca337f7f487c6303ab"}},
    mbwcStubs: {"result":{"mbToWcStub":4096,"wcToMbStub":4570,"tableAddr":131072,"codePage":1252,"regionBase":4096,"regionEnd":5632},"hashes":{"region":"60837cbfa0d2213d9d44b4db927a172c19ad782330c129662a1065054d51dc79"}},
    tebStubs: {"result":{"getLastErrorStub":4096,"setLastErrorStub":4103,"tlsGetValueStub":4116,"tlsSetValueStub":4223,"flsGetValueStub":4326,"flsSetValueStub":4392,"regionBase":4096,"regionEnd":4480},"hashes":{"region":"3e3bdcb033282f1222f065710e22ca2a07d345bd68ebed56feb27760f61dbdea"}},
    shadowTrampolineSampler: {"result":{"trampAddr":5136,"shadowBase":4100,"slotCount":256,"sentinel":2147483648,"skipCounterAddr":4096,"dataRegionBase":4096,"dataRegionEnd":5124,"codeRegionBase":5136,"codeRegionEnd":5392},"hashes":{"code":"e20e8f6c5fd9413703a668ac8d6f2b4020da3b7e1a727cbe47ab0c01a6c8fa51","data":"496f0eda84c76c10945e95128f4f8b16a640633720f19ab135d044da70da04fc"}},
    shadowTrampolineRenderStateNoOwner: {"result":{"trampAddr":5136,"shadowBase":4100,"slotCount":256,"sentinel":2147483648,"skipCounterAddr":4096,"dataRegionBase":4096,"dataRegionEnd":5124,"codeRegionBase":5136,"codeRegionEnd":5392},"hashes":{"code":"7597cccb6d6fb035cc72331aa3c084d7ae9a821ff754cfb2271b7d7da068264a","data":"496f0eda84c76c10945e95128f4f8b16a640633720f19ab135d044da70da04fc"}},
    ownerDisarmScalarTrampoline: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4224},"hashes":{"code":"79a3e4be0e25e8a1b31e6301a8f71eb32b5c9dec4c46834baacfc764a9ef2aa2"}},
    structCaptureTrampoline: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4320},"hashes":{"code":"5d293abd758de09ed96fd7f134676f6d330dc1e97ae570b1f8f3bb34b928257a"}},
    multiStructCaptureTrampoline: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4480},"hashes":{"code":"f15062fa65701ca1c3033e2c81bd3c8ed02a102007335fa836622d26a3b0c309"}},
    upDrawCaptureTrampoline: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4480},"hashes":{"code":"b00b7b67d4d3b24635e50aff18d2d926fca36bdeacb3b6c9fbf1e79885d0220a"}},
    incRefStubTrampoline: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4192},"hashes":{"code":"42e25fac653277fa0f5bc7c5d0c3b6761ee9c21b68513615269982e48376e0c6"}},
    incRefStubTrampolineVerify: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4192},"hashes":{"code":"91cc1754b0c9d3e1d6076ca455c4ca097878066bc626173c19390dfe2ea7f439"}},
    decRefStubTrampoline: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4192},"hashes":{"code":"864166f1d6468d4962be68c7ffbed34e245c9980bd9b618d47c871272c6ec49e"}},
    decRefStubTrampolineVerify: {"result":{"trampAddr":4096,"codeRegionBase":4096,"codeRegionEnd":4192},"hashes":{"code":"9c82f5f67c11dec63a3ae2e9f12f5e0732eb1b51d8b1104bd5a108bd05fc12d6"}},
};

describe('an emitter that outgrows its region writes nothing outside it', () => {
    // The region check used to run AFTER the overflowing bytes had landed, and pe-loader
    // downgrades the throw to a warn — so the damage stayed in whatever THUNK_CODE follows.
    // Forcing an overflow is the only way to see the difference: the locale stub emits one
    // 11-byte landing pad per bail reason, so extra reasons grow it past its 512B region.
    it('the GetLocaleInfoW stub refuses to emit past its region', () => {
        const ctx = mkCtx();
        const reasons = LOCALE_STUB_BAIL_REASONS as unknown as string[];
        const added = 64;
        for (let i = 0; i < added; i++) reasons.push(`overflowProbe${i}`);
        try {
            const base = 0x1000;
            const REGION_SIZE = 512;   // writeLocaleStubs' own region
            const tail = base + REGION_SIZE;
            ctx.mem.fill(0xA5, tail, tail + 0x400);
            expect(() => writeLocaleStubs(ctx.allocator, ctx.getMemory, SLAB_CTL, TRAP_A))
                .toThrow(/emit past/);
            for (let i = 0; i < 0x400; i++) {
                expect(`+${i}:${ctx.mem[tail + i]}`).toBe(`+${i}:165`);
            }
        } finally {
            reasons.length -= added;
        }
    });
});

describe('the TEB stubs refuse to emit past their region', () => {
    it('throws before the first byte past the region lands', () => {
        const ctx = mkCtx();
        const base = 0x1000, REGION = 128;   // the real emission is ~316B
        ctx.mem.fill(0xA5, base + REGION, base + REGION + 0x400);
        expect(() => writeTebStubs(ctx.allocator, ctx.getMemory,
            { tlsGetValue: 1, tlsSetValue: 2, flsSetValue: 3 }, REGION)).toThrow(/emit past/);
        for (let i = 0; i < 0x400; i++) expect(`+${i}:${ctx.mem[base + REGION + i]}`).toBe(`+${i}:165`);
    });
});

describe('thunk stub emitters — byte-identity snapshots', () => {
    for (const [name, run] of Object.entries(cases)) {
        it(name, () => {
            const actual = run(mkCtx());
            if (PRINT) {
                console.log(`    ${name}: ${JSON.stringify(actual)},`);
                return;
            }
            expect(actual).toEqual(EXPECTED[name]);
        });
    }
});

interface ExecResult {
    eax: number;
    esp: number;
    eflags: number;
    outCalled: boolean;
    outPort: number;
    outFuncId: number;
    retImm: number;
}

/**
 * Minimal deterministic x86-32 executor covering the exact instruction subset emitted by
 * `writeStructCaptureTrampoline` so guarded stubs can be executed without v86.
 */
function runStructCaptureStub(
    mem: Uint8Array,
    trampAddr: number,
    funcId: number,
    args: number[],
    initialEflags = 0x246,
): ExecResult {
    const dv = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
    let eax = funcId >>> 0;
    let ecx = 0;
    let edx = 0;
    let ebx = 0;
    let esi = 0;
    let edi = 0;
    let eflags = initialEflags >>> 0;
    let eip = trampAddr >>> 0;
    let esp = 0x18000;
    const STACK_RET = 0xDEADBEEF;

    const push32 = (v: number) => {
        esp = (esp - 4) >>> 0;
        dv.setUint32(esp, v >>> 0, true);
    };
    const pop32 = () => {
        const v = dv.getUint32(esp, true);
        esp = (esp + 4) >>> 0;
        return v;
    };
    const setSubFlags = (a: number, b: number) => {
        const ua = a >>> 0;
        const ub = b >>> 0;
        const res = (ua - ub) >>> 0;
        const cf = ua < ub ? 1 : 0;
        const zf = res === 0 ? 0x40 : 0;
        const sf = (res & 0x80000000) !== 0 ? 0x80 : 0;
        const sa = (ua & 0x80000000) !== 0;
        const sb = (ub & 0x80000000) !== 0;
        const sr = (res & 0x80000000) !== 0;
        const of = (sa !== sb && sa !== sr) ? 0x800 : 0;
        eflags = (eflags & ~0x8D5) | cf | zf | sf | of;
        return res;
    };
    const flag = (mask: number) => (eflags & mask) !== 0;

    for (let i = args.length - 1; i >= 0; i--) push32(args[i]);
    push32(STACK_RET);

    let outCalled = false;
    let outPort = 0;
    let outFuncId = 0;

    for (let step = 0; step < 512; step++) {
        const op = mem[eip++];
        switch (op) {
            case 0x9C: push32(eflags); break;
            case 0x9D: eflags = pop32(); break;
            case 0x51: push32(ecx); break;
            case 0x52: push32(edx); break;
            case 0x53: push32(ebx); break;
            case 0x56: push32(esi); break;
            case 0x57: push32(edi); break;
            case 0x59: ecx = pop32(); break;
            case 0x5A: edx = pop32(); break;
            case 0x5B: ebx = pop32(); break;
            case 0x5E: esi = pop32(); break;
            case 0x5F: edi = pop32(); break;
            case 0x2D: { const imm = dv.getUint32(eip, true); eip += 4; eax = setSubFlags(eax, imm); break; }
            case 0x3D: { const imm = dv.getUint32(eip, true); eip += 4; setSubFlags(eax, imm); break; }
            case 0xBB: { ebx = dv.getUint32(eip, true); eip += 4; break; }
            case 0xBA: { edx = dv.getUint32(eip, true); eip += 4; break; }
            case 0xB9: { ecx = dv.getUint32(eip, true); eip += 4; break; }
            case 0x03: {
                const modrm = mem[eip++];
                if (modrm !== 0xDA) throw new Error(`unexpected 03 modrm ${modrm.toString(16)}`);
                ebx = (ebx + edx) >>> 0;
                break;
            }
            case 0x31: {
                const modrm = mem[eip++];
                if (modrm !== 0xC0) throw new Error(`unexpected 31 modrm ${modrm.toString(16)}`);
                eax = 0;
                eflags = (eflags & ~0x8D5) | 0x40;
                break;
            }
            case 0x85: {
                const modrm = mem[eip++];
                if (modrm !== 0xF6) throw new Error(`unexpected 85 modrm ${modrm.toString(16)}`);
                eflags = (eflags & ~0x8D5) | (esi === 0 ? 0x40 : 0) | ((esi & 0x80000000) !== 0 ? 0x80 : 0);
                break;
            }
            case 0x81: {
                const modrm = mem[eip++];
                if (modrm === 0xFE) { const imm = dv.getUint32(eip, true); eip += 4; setSubFlags(esi, imm); }
                else if (modrm === 0xFA) { const imm = dv.getUint32(eip, true); eip += 4; setSubFlags(edx, imm); }
                else if (modrm === 0x05) {
                    const addr = dv.getUint32(eip, true); eip += 4;
                    const imm = dv.getUint32(eip, true); eip += 4;
                    dv.setUint32(addr, (dv.getUint32(addr, true) + imm) >>> 0, true);
                } else {
                    throw new Error(`unexpected 81 modrm ${modrm.toString(16)}`);
                }
                break;
            }
            case 0x89: {
                const modrm = mem[eip++];
                if (modrm === 0xC7) edi = eax;
                else if (modrm === 0xF8) eax = edi;
                else if (modrm === 0x03) dv.setUint32(ebx, eax, true);
                else if (modrm === 0x3B) dv.setUint32(ebx, edi, true);
                else if (modrm === 0x43) { const d = dv.getInt8(eip++); dv.setUint32(ebx + d, eax, true); }
                else throw new Error(`unexpected 89 modrm ${modrm.toString(16)}`);
                break;
            }
            case 0x8B: {
                const modrm = mem[eip++];
                if (modrm === 0x15) { const addr = dv.getUint32(eip, true); eip += 4; edx = dv.getUint32(addr, true); }
                else if (modrm === 0x44 && mem[eip++] === 0x24) { eax = dv.getUint32(esp + dv.getInt8(eip++), true); }
                else if (modrm === 0x74 && mem[eip++] === 0x24) { esi = dv.getUint32(esp + dv.getInt8(eip++), true); }
                else throw new Error(`unexpected 8B modrm ${modrm.toString(16)}`);
                break;
            }
            case 0x8D: {
                const modrm = mem[eip++];
                if (modrm !== 0x7B) throw new Error(`unexpected 8D modrm ${modrm.toString(16)}`);
                edi = (ebx + dv.getInt8(eip++)) >>> 0;
                break;
            }
            case 0xF3: {
                const op2 = mem[eip++];
                if (op2 !== 0xA5) throw new Error(`unexpected F3 ${op2.toString(16)}`);
                while (ecx > 0) {
                    if (esi + 4 > mem.length) throw new Error(`rep movsd OOB read at 0x${esi.toString(16)}`);
                    dv.setUint32(edi, dv.getUint32(esi, true), true);
                    esi = (esi + 4) >>> 0;
                    edi = (edi + 4) >>> 0;
                    ecx--;
                }
                break;
            }
            case 0x0F: {
                const cc = mem[eip++];
                const rel = dv.getInt32(eip, true); eip += 4;
                const take = cc === 0x84 ? flag(0x40)
                    : cc === 0x85 ? !flag(0x40)
                    : cc === 0x87 ? (!flag(1) && !flag(0x40))
                    : cc === 0x8D ? (flag(0x80) === flag(0x800))
                    : (() => { throw new Error(`unexpected 0F ${cc.toString(16)}`); })();
                if (take) eip = (eip + rel) >>> 0;
                break;
            }
            case 0xEF: {
                outCalled = true;
                outPort = edx >>> 0;
                outFuncId = eax >>> 0;
                break;
            }
            case 0xC2: {
                const retImm = dv.getUint16(eip, true);
                const retAddr = pop32();
                expect(retAddr).toBe(STACK_RET);
                esp = (esp + retImm) >>> 0;
                return { eax, esp, eflags, outCalled, outPort, outFuncId, retImm };
            }
            default:
                throw new Error(`unexpected opcode 0x${op.toString(16)} at 0x${(eip - 1).toString(16)}`);
        }
    }
    throw new Error('stub execution did not terminate');
}

describe('writeStructCaptureTrampoline scalar guards', () => {
    const texGenGuards: StructCaptureScalarGuard[] = [
        { argIndex: 0, min: GL_S, max: GL_Q },
        { argIndex: 1, min: GL_OBJECT_PLANE, max: GL_EYE_PLANE },
    ];

    it('empty guards keep exact 224-byte unguarded snapshot unchanged', () => {
        const ctx = mkCtx();
        const r = writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 2, ptrArgIndex: 1, payloadDwords: 16, guards: [] });
        expect(r).toEqual(EXPECTED.structCaptureTrampoline.result);
        expect(sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd))
            .toBe(EXPECTED.structCaptureTrampoline.hashes.code);
    });

    it('validates guard argIndex and inclusive ranges and clones guard metadata', () => {
        const ctx = mkCtx();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: -1, min: 0, max: 1 }] })).toThrow();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: 3, min: 0, max: 1 }] })).toThrow();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: 2, min: 0, max: 1 }] })).toThrow();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: 0, min: 10, max: 5 }] })).toThrow();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: 0, min: -1, max: 5 }] })).toThrow();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: 0, min: 0, max: 0x100000000 }] })).toThrow();
        expect(() => writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: [{ argIndex: 0.5, min: 0, max: 1 }] })).toThrow();

        const callerGuards = texGenGuards.map(g => ({ ...g }));
        const r = writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: callerGuards });
        expect(r.codeRegionEnd - r.codeRegionBase).toBeGreaterThan(224);
        // Mutating caller metadata after emission cannot alter the emitted code.
        const beforeHash = sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd);
        callerGuards[0].min = 0xFFFF;
        callerGuards.push({ argIndex: 1, min: 0, max: 0 });
        expect(sha(ctx.mem, r.codeRegionBase, r.codeRegionEnd)).toBe(beforeHash);
    });

    it('captures valid glTexGenfv/glLoadMatrixf and falls back before ptr read on bad coord/pname/MODE/OOB/overflow', () => {
        const ctx = mkCtx();
        const dv = new DataView(ctx.mem.buffer);
        const texGenStub = writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 3, ptrArgIndex: 2, payloadDwords: 4, guards: texGenGuards });
        const matStub = writeStructCaptureTrampoline(
            ctx.allocator, ctx.getMemory, RING_CTRL, RING_DATA, RING_CAP,
            { argCount: 1, ptrArgIndex: 0, payloadDwords: 16 });

        const PLANE_PTR = 0x50000;
        const planeBits = [0x3F800000, 0x80000000, 0x40000000, 0x7FC00000];
        for (let i = 0; i < 4; i++) dv.setUint32(PLANE_PTR + i * 4, planeBits[i], true);

        const initialEflags = 0x247;
        // 1. Valid glTexGenfv (GL_Q, GL_EYE_PLANE) writes [funcId, coord, pname, ptr, 4 dwords]
        dv.setUint32(RING_CTRL, 0, true);
        const okPlane = runStructCaptureStub(
            ctx.mem, texGenStub.trampAddr, 0x77, [GL_Q, GL_EYE_PLANE, PLANE_PTR], initialEflags);
        expect(okPlane.outCalled).toBe(false);
        expect(okPlane.eax).toBe(0);
        expect(okPlane.esp).toBe(0x18000);
        expect(okPlane.retImm).toBe(12);
        expect(dv.getUint32(RING_CTRL, true)).toBe(32);
        expect(dv.getUint32(RING_DATA, true)).toBe(0x77);
        expect(dv.getUint32(RING_DATA + 4, true)).toBe(GL_Q);
        expect(dv.getUint32(RING_DATA + 8, true)).toBe(GL_EYE_PLANE);
        expect(dv.getUint32(RING_DATA + 12, true)).toBe(PLANE_PTR);
        for (let i = 0; i < 4; i++) {
            expect(dv.getUint32(RING_DATA + 16 + i * 4, true)).toBe(planeBits[i]);
        }
        if (stubsPreserveEflags()) {
            expect(okPlane.eflags).toBe(initialEflags);
        }

        // 2. Invalid coord + bad pointer falls back BEFORE reading pointer, preserving head/funcId/ESP
        for (const badCoord of [GL_S - 1, GL_Q + 1, 0xFFFFFFFF]) {
            for (const badPtr of [0, 0xDEAD0000]) {
                const res = runStructCaptureStub(
                    ctx.mem, texGenStub.trampAddr, 0x77, [badCoord, GL_OBJECT_PLANE, badPtr], initialEflags);
                expect(res.outCalled).toBe(true);
                expect(res.outPort).toBe(0xB077);
                expect(res.outFuncId).toBe(0x77);
                expect(res.esp).toBe(0x18000);
                expect(res.retImm).toBe(12);
                expect(dv.getUint32(RING_CTRL, true)).toBe(32);
                if (stubsPreserveEflags()) expect(res.eflags).toBe(initialEflags);
            }
        }

        // 3. Invalid pname + bad pointer falls back BEFORE reading pointer
        for (const badPname of [0x2503, 0x1000]) {
            const res = runStructCaptureStub(
                ctx.mem, texGenStub.trampAddr, 0x77, [GL_S, badPname, 0xDEAD0000], initialEflags);
            expect(res.outCalled).toBe(true);
            expect(res.outFuncId).toBe(0x77);
            expect(res.esp).toBe(0x18000);
            expect(dv.getUint32(RING_CTRL, true)).toBe(32);
        }

        // 4. GL_TEXTURE_GEN_MODE (0x2500) with pointer at ramEnd - 4 (only 4 bytes) falls back cleanly
        const modePtr = MEM_SIZE - 4;
        dv.setUint32(modePtr, 0x46160000, true);
        const modeRes = runStructCaptureStub(
            ctx.mem, texGenStub.trampAddr, 0x77, [GL_S, GL_TEXTURE_GEN_MODE, modePtr], initialEflags);
        expect(modeRes.outCalled).toBe(true);
        expect(modeRes.outPort).toBe(0xB077);
        expect(modeRes.outFuncId).toBe(0x77);
        expect(modeRes.esp).toBe(0x18000);
        expect(dv.getUint32(RING_CTRL, true)).toBe(32);

        // 5. Valid coord+pname with null/OOB ptr falls back preserving head/funcId/ESP
        for (const badPtr of [0, MEM_SIZE - 12]) {
            const res = runStructCaptureStub(
                ctx.mem, texGenStub.trampAddr, 0x77, [GL_S, GL_OBJECT_PLANE, badPtr], initialEflags);
            expect(res.outCalled).toBe(true);
            expect(res.outFuncId).toBe(0x77);
            expect(res.esp).toBe(0x18000);
            expect(dv.getUint32(RING_CTRL, true)).toBe(32);
        }

        // 6. Ring overflow fallback preserves head/funcId/ESP
        dv.setUint32(RING_CTRL, RING_CAP - 16, true);
        const ovfPlane = runStructCaptureStub(
            ctx.mem, texGenStub.trampAddr, 0x77, [GL_S, GL_OBJECT_PLANE, PLANE_PTR], initialEflags);
        expect(ovfPlane.outCalled).toBe(true);
        expect(ovfPlane.outFuncId).toBe(0x77);
        expect(ovfPlane.esp).toBe(0x18000);
        expect(dv.getUint32(RING_CTRL, true)).toBe(RING_CAP - 16);

        // 7. glLoadMatrixf valid capture & OOB/overflow fallback
        const MAT_PTR = 0x51000;
        for (let i = 0; i < 16; i++) dv.setUint32(MAT_PTR + i * 4, 0x3F800000 + i, true);
        dv.setUint32(RING_CTRL, 0, true);
        const okMat = runStructCaptureStub(ctx.mem, matStub.trampAddr, 0x88, [MAT_PTR], initialEflags);
        expect(okMat.outCalled).toBe(false);
        expect(okMat.eax).toBe(0);
        expect(okMat.retImm).toBe(4);
        expect(okMat.esp).toBe(0x18000);
        expect(dv.getUint32(RING_CTRL, true)).toBe(72);
        expect(dv.getUint32(RING_DATA, true)).toBe(0x88);
        expect(dv.getUint32(RING_DATA + 4, true)).toBe(MAT_PTR);
        for (let i = 0; i < 16; i++) {
            expect(dv.getUint32(RING_DATA + 8 + i * 4, true)).toBe(0x3F800000 + i);
        }

        const oobMat = runStructCaptureStub(ctx.mem, matStub.trampAddr, 0x88, [MEM_SIZE - 60], initialEflags);
        expect(oobMat.outCalled).toBe(true);
        expect(oobMat.outFuncId).toBe(0x88);
        expect(oobMat.esp).toBe(0x18000);
        expect(dv.getUint32(RING_CTRL, true)).toBe(72);
    });
});
