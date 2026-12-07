import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const EXE = process.env.BLITZ3D_EXE ?? `${process.env.HOME}/tools/codex-auftraege/youtestament-online/.arbeit/installed/The You Testament (Windowed).exe`;
const KERNEL = process.env.BLITZ3D_KERNEL ?? new URL("../../src/worker/wwt/blitz3d/kernel.wasm", import.meta.url).pathname;
const ENTRY = 0x1008d1b0;
const CURR = 0x1013867c;
const DEBUGGER = 0x10131280;
const RING = 0x10136660;
const COUNTER = 0x10130e50;

const HEAP = 0x10400000;
const STACK = 0x10800000;
const LIMIT = 0x10a00000;

function loadPe(memory: Uint8Array, file: Uint8Array) {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const pe = view.getUint32(0x3c, true);
    const sections = view.getUint16(pe + 6, true);
    const optional = view.getUint16(pe + 20, true);
    const base = view.getUint32(pe + 52, true);
    memory.set(file.subarray(0, 0x1000), base);
    for (let s = 0; s < sections; s++) {
        const h = pe + 24 + optional + 40 * s;
        const va = view.getUint32(h + 12, true), raw = view.getUint32(h + 16, true), ptr = view.getUint32(h + 20, true);
        memory.set(file.subarray(ptr, ptr + raw), base + va);
    }
}

test.skipIf(!existsSync(EXE) || !existsSync(KERNEL))("Blitz3D TerrainRep::collide nativ bitgleich zur Gastausführung", async () => {
    const [compilerBytes, kernelBytes] = [
        readFileSync(process.env.BLITZ3D_PROVIDER ?? new URL("../../public/wwt-provider/wwt_abi11_function_regions.wasm", import.meta.url)),
        readFileSync(KERNEL),
    ];
    const compiler = await WwtCompiler.fromBytes(compilerBytes, true, false, true);
    const machine = new BottleShipMachine(compiler, LIMIT);
    await machine.init();
    try {
        const memory = machine.bytes;
        const view = new DataView(memory.buffer);
        loadPe(memory, readFileSync(EXE));
        machine.canWriteCode = () => false;
        const { instance } = await WebAssembly.instantiate(kernelBytes, { env: { memory: machine.memory } });
        const run = instance.exports.run as (...args: number[]) => number;
        const cpu = machine.newCpu();
        const abi = machine.abi.cpu;
        const table = HEAP - 0x100;
        [[RING, 64 * 36], [COUNTER, 4], [0, 0]].forEach(([b, l], i) => {
            view.setUint32(table + 8 * i, b, true); view.setUint32(table + 8 * i + 4, l, true);
        });
        const initial = memory.slice(cpu, cpu + abi.SIZE);
        const pristineData = memory.slice(0x10111000, 0x10180000);
        let seed = 1;
        const random = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
        const f32 = (a: number, v: number) => view.setFloat32(a, v, true);
        const u32 = (a: number, v: number) => view.setUint32(a, v >>> 0, true);
        const rep = HEAP, heights = HEAP + 0x1000, errors = HEAP + 0x10000, objs = HEAP + 0x40000;
        const setup = (k: number, cw: number) => {
            memory.set(initial, cpu);
            memory.set(pristineData, 0x10111000);
            memory.fill(0x5a, STACK - 0x4000, STACK + 0x100);
            const size = 1 << k, mask = size - 1;
            u32(rep, heights); u32(rep + 4, errors); u32(rep + 0x10, k); u32(rep + 0x14, mask);
            const endTri = 1 << (2 * k + 1);
            u32(rep + 0x18, endTri);
            for (let i = 0; i < size * size; i++) memory[heights + i] = Math.floor(128 + 100 * Math.sin(i * 0.37 + random()) * random());
            for (let id = 0; id < endTri; id++) {
                const deep = id > endTri / (2 + Math.floor(random() * 6));
                memory[errors + 2 * id] = deep && random() < 0.5 ? 0 : 1 + Math.floor(random() * 250);
                memory[errors + 2 * id + 1] = Math.floor(random() * 256);
            }
            u32(CURR, rep);
            u32(DEBUGGER, 0);
            u32(COUNTER, Math.floor(random() * 1000));
            const line = objs, coll = objs + 0x40, tform = objs + 0x80, box = objs + 0xc0, verts = objs + 0x100;
            const ox = random() * size, oz = random() * size, oy = random() * 1.2;
            [ox, oy, oz, (random() - 0.5) * 4, (random() - 0.6) * 2, (random() - 0.5) * 4].forEach((v, i) => f32(line + 4 * i, v));
            f32(coll, 0.2 + random() * 1.5); [0, 0, 0].forEach((v, i) => f32(coll + 4 + 4 * i, v));
            u32(coll + 0x10, 0x11111111); u32(coll + 0x14, 0x22222222);
            const s = 0.5 + random() * 2;
            [s, 0, 0, 0, s * (0.5 + random()), 0, 0, 0, s, random() * 3, random(), random() * 3].forEach((v, i) => f32(tform + 4 * i, v));
            const r = 0.1 + random() * 3;
            [ox / s - r - 2, -1, oz / s - r - 2, ox / s + r + 3, 2, oz / s + r + 3].forEach((v, i) => f32(box + 4 * i, v));
            const vert = (a: number, x: number, z: number) => {
                view.setInt16(a, x, true); view.setInt16(a + 2, z, true);
                const h = memory[heights + (((z & mask) << k) | (x & mask))] / 255;
                f32(a + 4, x); f32(a + 8, h); f32(a + 12, z); f32(a + 16, h);
            };
            vert(verts, size, 0); vert(verts + 0x20, size, size); vert(verts + 0x40, 0, 0);
            const esp = STACK - 0x40;
            const args = [machine.stopAddress, line, 0, coll, tform, 2, verts, verts + 0x20, verts + 0x40, box];
            args.forEach((v, i) => u32(esp + 4 * i, v));
            f32(esp + 8, r);
            [0x1245, rep, 0x231e, 0x11110, esp, 0x11120, 0x11130, 0x11140].forEach((v, reg) => u32(cpu + abi.GPR + 4 * reg, v));
            view.setUint32(cpu + abi.FPU_TOP, Math.floor(random() * 8), true);
            view.setUint8(cpu + abi.FPU_TAG, 0);
            view.setUint16(cpu + abi.FPU_CW, cw, true);
            view.setUint16(cpu + abi.FPU_SW, 0x20, true);
            view.setUint32(cpu + abi.PREEMPT_AT, 0x70000000, true);
            return { coll };
        };
        const state = (coll: number) => ({
            registers: Array.from(new Uint32Array(memory.slice(cpu + abi.GPR, cpu + abi.GPR + 32).buffer)).map(x => x.toString(16)),
            flags: machine.eflags(cpu),
            lazy: Array.from(new Uint32Array(memory.slice(cpu + abi.FK, cpu + abi.FC + 4).buffer)),
            top: view.getUint32(cpu + abi.FPU_TOP, true),
            status: view.getUint16(cpu + abi.FPU_SW, true),
            tag: view.getUint8(cpu + abi.FPU_TAG),
            x87: Buffer.from(memory.slice(cpu + abi.FPU_ST, cpu + abi.FPU_ST + 64)).toString("hex"),
            stack: Buffer.from(memory.slice(STACK - 0x4000, STACK + 0x100)).toString("base64"),
            coll: Buffer.from(memory.slice(coll, coll + 0x20)).toString("hex"),
            data: Buffer.from(memory.slice(0x10111000, 0x10180000)).toString("base64"),
        });
        const cases: [number, number, number][] = [];
        for (let i = 0; i < 160; i++) cases.push([3 + (i % 5), [0x037f, 0x027f, 0x007f][i % 3], i]);
        let hits = 0, steps = 0, edgeCases = 0, hitCases = 0;
        const diffs: string[] = [];
        for (const [k, cw, i] of cases) {
            seed = 1000 + i; const { coll } = setup(k, cw);
            const counterStart = view.getUint32(COUNTER, true); const collStart = Buffer.from(memory.slice(coll, coll + 4)).toString('hex');
            const t0 = performance.now();
            expect(machine.run(cpu, ENTRY)).toBe(machine.stopAddress);
            steps += performance.now() - t0;
            const expected = state(coll);
            if (view.getUint32(COUNTER, true) !== counterStart) edgeCases++;
            if (expected.coll.slice(0, 8) !== collStart) hitCases++;
            seed = 1000 + i; setup(k, cw);
            const before = state(coll);
            const next = run(cpu, LIMIT, machine.storeMap, ENTRY, DEBUGGER) >>> 0;
            if (next === 0) {
                const after = state(coll);
                for (const key of ["registers", "lazy", "x87", "status", "coll", "data"] as const) {
                    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) diffs.push(`Fall ${i}: Rückfall verändert ${key}`);
                }
                if (cw !== 0x007f) diffs.push(`Fall ${i}: Rückfall`);
                continue;
            }
            hits++;
            expect(next).toBe(machine.stopAddress);
            const actual = state(coll);
            for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
                if (JSON.stringify(actual[key]) !== JSON.stringify(expected[key])) diffs.push(`Fall ${i} k=${k} cw=${cw.toString(16)}: ${key}`);
            }
        }
        console.log("Kantentests", edgeCases, "Kollisionen", hitCases, "Treffer", hits, "von", cases.length, "Unterschiede", diffs.length, diffs.slice(0, 30));
        if (process.env.BLITZ3D_BENCH) {
            const sel = cases.filter(([, cw]) => cw !== 0x007f).slice(0, Number(process.env.BLITZ3D_SEL ?? 80));
            let tg = 0, tk = 0, tr = 0;
            const N = Number(process.env.BLITZ3D_N ?? 40);
            for (const [k, cw, i] of sel) {
                seed = 1000 + i; const { coll } = setup(k, cw);
                const snap = [[cpu, abi.SIZE], [STACK - 0x2100, 0x2200], [coll, 0x20], [COUNTER, 4], [RING, 64 * 36]].map(([a, n]) => [a, memory.slice(a, a + n)] as const);
                const restore = () => { for (const [a, d] of snap) memory.set(d, a); };
                restore(); machine.run(cpu, ENTRY);
                let t = performance.now(); for (let n = 0; n < N; n++) restore(); tr += performance.now() - t;
                t = performance.now(); for (let n = 0; n < N; n++) { restore(); machine.run(cpu, ENTRY); } tg += performance.now() - t;
                t = performance.now(); for (let n = 0; n < N; n++) { restore(); run(cpu, LIMIT, machine.storeMap, ENTRY, DEBUGGER); } tk += performance.now() - t;
            }
            { const t = performance.now(); for (let n = 0; n < 2000; n++) run(cpu, LIMIT, machine.storeMap, 0, DEBUGGER); console.log("Leerlauf je Aufruf µs", ((performance.now() - t) / 2000 * 1000).toFixed(2)); }
            { const t = performance.now(); for (let n = 0; n < 2000; n++) run(cpu, LIMIT, machine.storeMap, 0, DEBUGGER); console.log("Leerlauf ohne Regionen µs", ((performance.now() - t) / 2000 * 1000).toFixed(2)); }
            const calls = sel.length * N;
            console.log("Blöcke gesamt", (instance.exports.last_steps as () => number)());
            console.log(`je Aufruf: Gast ${((tg - tr) / calls * 1000).toFixed(2)} µs, nativ ${((tk - tr) / calls * 1000).toFixed(2)} µs, Faktor ${((tg - tr) / (tk - tr)).toFixed(2)}`);
        }
        expect(diffs.filter(d => !d.endsWith("Rückfall"))).toEqual([]);
        expect(hits).toBeGreaterThan(cases.filter(([, cw]) => cw !== 0x007f).length * 0.9);
    } finally {
        machine.dispose();
    }
});
