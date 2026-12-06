import { expect, test } from "bun:test";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";

const CODE = 0x20000;
const INPUT = 0x30ffb; // Unaligned. The packed operands cross a page boundary.
const STACK = 0x40000;
const INDEFINITE = 0x80000000;

async function withConverter(run: (fixture: {
    execute(code: number[], mxcsr?: number): number;
    registers: (file: "XMM" | "MMX", lanes: number) => number[];
    data: DataView;
}) => void): Promise<void> {
    const path = process.env.BOTTLESHIP_TEST_WWT_FAST_COMPILER
        ?? new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url);
    const compiler = await WwtCompiler.fromBytes(await Bun.file(path).arrayBuffer(), true);
    const machine = new BottleShipMachine(compiler, 4 << 20);
    await machine.init();
    const cpu = machine.newCpu();
    const mem = new Uint8Array(machine.memory.buffer);
    const data = new DataView(mem.buffer);
    const offsets = machine.abi.cpu;
    const entries = new Map<string, number>();
    try {
        return run({
            execute(code, mxcsr = 0x1f80) {
                const key = code.join(",");
                let address = entries.get(key);
                if (address === undefined) {
                    address = CODE + entries.size * 0x20;
                    mem.set([...code, 0xc3], address);
                    entries.set(key, address);
                }
                data.setUint32(cpu + offsets.GPR + 8, INPUT, true);
                data.setUint32(cpu + offsets.GPR + 16, STACK, true);
                data.setUint32(cpu + offsets.PREEMPT_AT, 0xffffffff, true);
                data.setUint32(cpu + offsets.MXCSR, mxcsr, true);
                data.setUint32(STACK, machine.stopAddress, true);
                expect(machine.run(cpu, address)).toBe(machine.stopAddress);
                return data.getUint32(cpu + offsets.GPR, true);
            },
            registers(file, lanes) {
                return Array.from({ length: lanes }, (_, lane) => data.getUint32(cpu + offsets[file] + 4 * lane, true));
            },
            data,
        });
    } finally {
        machine.dispose();
    }
}

test("ABI 11 CVTTSS2SI and CVTTSD2SI produce the x86 integer-indefinite result", async () => {
    await withConverter(({ execute, data }) => {
        for (const [prefix, set] of [[0xf3, "setFloat32"], [0xf2, "setFloat64"]] as const) {
            for (const [number, expected] of [
                [NaN, INDEFINITE], [Infinity, INDEFINITE], [-Infinity, INDEFINITE],
                [2 ** 31, INDEFINITE], [-(2 ** 31) - 1024, INDEFINITE],
                [2 ** 31 - 128, 0x7fffff80], [-1.75, 0xffffffff], [-0, 0], [1.75, 1],
            ]) {
                data[set](INPUT, number, true);
                expect(execute([prefix, 0x0f, 0x2c, 0x02], 0x5f80)).toBe(expected); // r32, [edx]
                expect(execute([prefix, 0x0f, 0x10, 0x02, prefix, 0x0f, 0x2c, 0xc0])).toBe(expected); // r32, xmm0
            }
        }
        data.setUint32(INPUT, 0x7f800123, true); // signaling NaN payload
        expect(execute([0xf3, 0x0f, 0x2c, 0x02])).toBe(INDEFINITE);
    });
});

test("ABI 11 packed integer conversions repair invalid lanes and clear CVTTPD2DQ upper lanes", async () => {
    await withConverter(({ execute, registers, data }) => {
        data.setFloat32(INPUT, 42.875, true);
        data.setFloat32(INPUT + 4, Infinity, true);
        data.setFloat32(INPUT + 8, -Infinity, true);
        data.setUint32(INPUT + 12, 0xffc00123, true);
        execute([0xf3, 0x0f, 0x5b, 0x02]); // cvttps2dq xmm0, [edx]
        expect(registers("XMM", 4)).toEqual([42, INDEFINITE, INDEFINITE, INDEFINITE]);
        execute([0x0f, 0x2c, 0x02]); // cvttps2pi mm0, [edx]
        expect(registers("MMX", 2)).toEqual([42, INDEFINITE]);

        data.setFloat64(INPUT, -1.75, true);
        data.setFloat64(INPUT + 8, 2 ** 31, true);
        execute([0x66, 0x0f, 0xe6, 0x02]); // cvttpd2dq xmm0, [edx]
        expect(registers("XMM", 4)).toEqual([0xffffffff, INDEFINITE, 0, 0]);
        execute([0x66, 0x0f, 0x2c, 0x02]); // cvttpd2pi mm0, [edx]
        expect(registers("MMX", 2)).toEqual([0xffffffff, INDEFINITE]);
    });
});

test("ABI 11 CVT scalar and packed rounding still follows MXCSR", async () => {
    await withConverter(({ execute, registers, data }) => {
        data.setFloat64(INPUT, 2.5, true);
        data.setFloat64(INPUT + 8, -2.5, true);
        for (const [mode, positive, negative] of [
            [0x1f80, 2, -2], [0x3f80, 2, -3], [0x5f80, 3, -2], [0x7f80, 2, -2],
        ]) {
            expect(execute([0xf2, 0x0f, 0x2d, 0x02], mode)).toBe(positive); // cvtsd2si eax, [edx]
            execute([0xf2, 0x0f, 0xe6, 0x02], mode); // cvtpd2dq xmm0, [edx]
            expect(registers("XMM", 4)).toEqual([positive, negative >>> 0, 0, 0]);
        }
    });
});
