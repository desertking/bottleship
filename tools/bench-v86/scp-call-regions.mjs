// Fixed-work x86 CALL/RET benchmark. Pass the baseline and experimental kernel paths.
// Timing and dispatch-census runs are separate. Run with Node 22 or newer.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { V86 } from '../../vendor/v86/build/libv86.mjs';
import { applyShape } from '../aot-oracle/lib/engine-unit.mjs';
import { SHIPPING_CODEGEN_SWITCHES, shippingWith } from '../jit-config/shipping.mjs';

const [, , beforeWasm, afterWasm, roundsArg = '8', iterationsArg = '4000000', scenario = 'all', timing = 'warm'] = process.argv;
const rounds = Number(roundsArg);
const iterations = Number(iterationsArg);
assert(beforeWasm && afterWasm, 'usage: node scp-call-regions.mjs before.wasm after.wasm [rounds] [iterations] [scenario] [warm|cold]');
assert(Number.isInteger(rounds) && rounds > 0 && rounds <= 100);
assert(Number.isInteger(iterations) && iterations >= 1_000_000 && iterations <= 100_000_000);
assert(timing === 'warm' || timing === 'cold');

const base = 0x100000;
const boot = base + 0x20;
const entry = base + 0x80;
const loopEntry = entry + 14;
const returnEip = loopEntry + 5;
const stack = base + 0x4000;
const directory = 0x300000;
const pageTable = 0x301000;
const warmCalls = 500_000;
const variants = [
    { name: 'cross-page cap 1', leaf: base + 0x1000, pages: 1 },
    { name: 'cross-page cap 3', leaf: base + 0x1000, pages: 3 },
    { name: 'same page cap 1', leaf: base + 0x100, pages: 1 },
    { name: 'SCP threshold', leaf: base + 0x1000, pages: 3, threshold: 50_000 },
].filter(variant => scenario === 'all' || variant.name === scenario);
assert(variants.length > 0, 'unknown scenario');
const arms = [
    { name: 'before', wasm: resolve(beforeWasm), regions: 0 },
    { name: 'after off', wasm: resolve(afterWasm), regions: 0 },
    { name: 'after on', wasm: resolve(afterWasm), regions: 1 },
];

function image(leaf, n) {
    const bytes = new Uint8Array(leaf - base + 8);
    const view = new DataView(bytes.buffer);
    const magic = 0x1BADB002;
    const flags = 0x10000;
    const header = [magic, flags, -(magic + flags), base, base, base + bytes.length, stack + 0x1000, boot];
    header.forEach((word, index) => view.setUint32(index * 4, word, true));

    // mov eax, directory; mov cr3, eax; mov eax, cr0; or eax, PG; mov cr0, eax; jmp entry
    bytes.set([0xb8, 0, 0, 0, 0, 0x0f, 0x22, 0xd8, 0x0f, 0x20, 0xc0,
        0x0d, 0, 0, 0, 0x80, 0x0f, 0x22, 0xc0, 0xeb, entry - boot - 21], boot - base);
    view.setUint32(boot - base + 1, directory, true);

    const caller = entry - base;
    // mov esp, stack; mov ecx, n; xor eax, eax; xor edx, edx
    // loop: call leaf; inc edx; dec ecx; jnz loop; hlt
    bytes.set([0xbc, 0, 0, 0, 0, 0xb9, 0, 0, 0, 0, 0x31, 0xc0, 0x31, 0xd2,
        0xe8, 0, 0, 0, 0, 0x42, 0x49, 0x75, 0xf7, 0xf4], caller);
    view.setUint32(caller + 1, stack, true);
    view.setUint32(caller + 6, n, true);
    view.setInt32(caller + 15, leaf - returnEip, true);
    // push ebp; mov ebp, esp; add eax, 3; pop ebp; ret
    bytes.set([0x55, 0x89, 0xe5, 0x83, 0xc0, 3, 0x5d, 0xc3], leaf - base);
    return bytes.buffer;
}

function runToHalt(emulator) {
    return new Promise((done, reject) => {
        const timeout = setTimeout(() => reject(new Error('guest did not halt')), 60_000);
        const start = performance.now();
        const cpuStart = process.cpuUsage();
        const halt = () => {
            const ms = performance.now() - start;
            const usage = process.cpuUsage(cpuStart);
            emulator.bus.unregister('cpu-event-halt', halt);
            clearTimeout(timeout);
            emulator.stop();
            done({ ms, cpuMs: (usage.user + usage.system) / 1000 });
        };
        emulator.bus.register('cpu-event-halt', halt);
        emulator.run();
    });
}

function enterLoop(cpu, n) {
    cpu.reg32[0] = 0;
    cpu.reg32[1] = n;
    cpu.reg32[2] = 0;
    cpu.instruction_pointer[0] = loopEntry;
    cpu.in_hlt[0] = 0;
}

function checkRemappedReturn(cpu, leaf, n) {
    const wasm = cpu.wm.exports;
    const meta = wasm.jit_debug_meta_lo(leaf >>> 12) >>> 0;
    const activation = cpu.wm.wasm_table.get(1024 + (meta >>> 16));
    const hostMemory = new DataView(cpu.wasm_memory.buffer);
    const slab = (wasm.jit_get_dispatch_slabs_ptr() >>> 0) + (meta & 0xffff) * 0x2000;
    const state = hostMemory.getUint16(slab + (leaf & 0xfff) * 2, true) - 1;
    assert(activation && state >= 0, 'joined callee entry missing');

    const target = returnEip;
    const guestMemory = new DataView(cpu.mem8.buffer, cpu.mem8.byteOffset);
    const pte = pageTable + (target >>> 12) * 4;
    const original = guestMemory.getUint32(pte, true);
    guestMemory.setUint32(pte, 0x200003, true);
    cpu.full_clear_tlb();
    guestMemory.setUint32(stack - 4, target, true);
    cpu.instruction_pointer[0] = leaf;
    cpu.reg32[4] = stack - 4;
    cpu.in_hlt[0] = 0;
    activation(state);
    assert.equal(cpu.reg32[0] >>> 0, n * 3 + 3, 'callee ran after remap');
    assert.equal(cpu.reg32[2] >>> 0, n, 'stale caller ran after remap');
    assert.equal(cpu.instruction_pointer[0] >>> 0, target, 'remapped return left the module at its guest EIP');
    assert.equal(cpu.reg32[4] >>> 0, stack, 'remapped RET balances the stack');
    guestMemory.setUint32(pte, original, true);
    cpu.full_clear_tlb();
}

async function run(arm, variant, n, census = false) {
    const crossPage = (variant.leaf >>> 12) !== (entry >>> 12);
    const warm = !census && timing === 'warm';
    const emulator = new V86({
        autostart: false, memory_size: 16 << 20, log_level: 0, wasm_path: arm.wasm,
    });
    try {
        await new Promise(done => emulator.add_listener('emulator-loaded', done));
        const cpu = emulator.v86.cpu;
        const wasm = cpu.wm.exports;
        cpu.reboot_internal();
        cpu.reset_memory();
        const switches = new Map(SHIPPING_CODEGEN_SWITCHES).set('jit_hot_edge_regions', arm.regions);
        if (variant.threshold) switches.set('jit_threshold', variant.threshold);
        applyShape(wasm, { flags: shippingWith([1, variant.pages]), switches, relaxed: 1 });
        wasm.set_dispatch_stats(Number(census));
        if (census) wasm.profiler_init();
        const fingerprint = [wasm.jit_codegen_fingerprint_hi() >>> 0, wasm.jit_codegen_fingerprint_lo() >>> 0];
        if (census && arm.regions) {
            wasm.set_jit_hot_edge_regions(0);
            const offLo = wasm.jit_codegen_fingerprint_lo();
            const offHi = wasm.jit_codegen_fingerprint_hi();
            wasm.set_jit_hot_edge_regions(1);
            assert.notEqual(wasm.jit_aot_tx_begin(898, 1, offLo, offHi), 0, 'ON accepted an OFF AOT transaction');
        }
        let published = 0;
        cpu.test_hook_did_finalize_wasm = () => { published++; };
        globalThis.__jitCompileStats = { count: 0, bytes: 0 };
        cpu.load_multiboot(image(variant.leaf, warm ? warmCalls : n));
        const guestMemory = new DataView(cpu.mem8.buffer, cpu.mem8.byteOffset);
        guestMemory.setUint32(directory, pageTable | 3, true);
        for (let i = 0; i < 1024; i++) guestMemory.setUint32(pageTable + 4 * i, i * 4096 | 3, true);
        if (warm) {
            await runToHalt(emulator);
            assert.equal(cpu.reg32[0] >>> 0, warmCalls * 3, 'boot warmup completed');
            // Warm the precise re-entry used by the timed pass as well as the
            // path entered at guest boot.
            enterLoop(cpu, warmCalls);
            await runToHalt(emulator);
            assert.equal(cpu.reg32[0] >>> 0, warmCalls * 3, 'loop re-entry warmup completed');
            enterLoop(cpu, n);
        }
        const instructionsBefore = cpu.instruction_counter[0] >>> 0;
        const compilesBefore = globalThis.__jitCompileStats.count;
        const { ms, cpuMs } = await runToHalt(emulator);

        assert(cpu.cr[0] & 0x80000000, 'guest paging enabled');
        assert.equal(cpu.reg32[0] >>> 0, n * 3, 'callee checksum');
        assert.equal(cpu.reg32[1] >>> 0, 0, 'loop completed');
        assert.equal(cpu.reg32[2] >>> 0, n, 'caller continuation executed');
        assert.equal(cpu.reg32[4] >>> 0, stack, 'architectural stack balanced');
        assert(published > 0, 'JIT published executable code');
        const callerSlot = wasm.jit_debug_meta_lo(entry >>> 12) >>> 16;
        const calleeSlot = wasm.jit_debug_meta_lo(variant.leaf >>> 12) >>> 16;
        const joins = wasm.get_jit_hot_edge_stat(0);
        const joinedCompiles = wasm.get_jit_hot_edge_stat(3);
        const sameOwner = callerSlot !== 0 && callerSlot === calleeSlot;
        if (arm.regions && crossPage) {
            assert(joins > 0 && joinedCompiles > 0 && sameOwner, 'cross-page region formed and published');
        }
        if (!crossPage) assert.equal(joins, 0, 'same-page call triggered a join');
        const result = {
            ms, cpuMs, nsPerCall: ms * 1e6 / n, cpuNsPerCall: cpuMs * 1e6 / n,
            retired: (cpu.instruction_counter[0] - instructionsBefore) >>> 0,
            timedCompiles: globalThis.__jitCompileStats.count - compilesBefore,
            published, bytes: globalThis.__jitCompileStats.bytes, fingerprint, joins, joinedCompiles, sameOwner,
        };
        if (census) {
            const get = wasm.profiler_dispatch_stat_get;
            Object.assign(result, {
                reentries: get(1), directChains: get(5), dynamicChains: get(11), samples: wasm.get_jit_hot_edge_stat(7),
            });
            if (crossPage) {
                if (arm.regions) {
                    assert(result.directChains < n / 2 && result.dynamicChains < n / 2, 'joined run still changing modules');
                    if (variant.pages === 1) {
                        // add dword [esp], 1; add eax, 7; ret. The new RET skips inc edx.
                        const replacement = [0x83, 0x04, 0x24, 1, 0x83, 0xc0, 7, 0xc3];
                        cpu.mem8.set(replacement, variant.leaf);
                        cpu.jit_dirty_cache(variant.leaf, variant.leaf + replacement.length);
                        assert.notEqual(wasm.jit_debug_meta_lo(entry >>> 12) >>> 16, callerSlot, 'caller mapping survived callee invalidation');
                        cpu.instruction_pointer[0] = entry;
                        cpu.in_hlt[0] = 0;
                        await runToHalt(emulator);
                        assert.equal(cpu.reg32[0] >>> 0, n * 7, 'modified callee executes after invalidation');
                        assert.equal(cpu.reg32[2] >>> 0, 0, 'RET honors guest-written return addresses');
                        assert.equal(cpu.reg32[4] >>> 0, stack, 'modified RET balances the stack');
                    } else {
                        checkRemappedReturn(cpu, variant.leaf, n);
                    }
                } else {
                    assert(result.directChains > n / 2 && result.dynamicChains > n / 2, 'baseline missed cross-module path');
                }
            }
        }
        return result;
    } finally {
        emulator.destroy();
    }
}

for (const variant of variants) {
    const evidence = [];
    for (const arm of arms) {
        const row = await run(arm, variant, 500_000, true);
        evidence.push(row);
        console.log(JSON.stringify({ variant: variant.name, arm: arm.name, phase: 'census', ...row }));
    }
    assert.deepEqual(evidence[0].fingerprint, evidence[1].fingerprint, 'OFF fingerprint changed');
    assert.notDeepEqual(evidence[1].fingerprint, evidence[2].fingerprint, 'ON fingerprint missing');
    assert(evidence.every(row => row.retired === evidence[0].retired), 'census guest work changed');

    const samples = new Map(arms.map(arm => [arm.name, []]));
    for (let round = 0; round < rounds; round++) {
        const order = round % 2 ? arms.toReversed() : arms;
        let retired;
        for (const arm of order) {
            const row = await run(arm, variant, iterations);
            retired ??= row.retired;
            assert.equal(row.retired, retired, 'timed guest work changed');
            samples.get(arm.name).push(row);
            console.log(JSON.stringify({ variant: variant.name, arm: arm.name, phase: 'time', timing, round, ...row }));
        }
    }
    for (const [arm, rows] of samples) {
        const range = key => {
            const times = rows.map(row => row[key]).sort((a, b) => a - b);
            const median = (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2;
            return { min: times[0], median, max: times.at(-1) };
        };
        console.log(JSON.stringify({
            variant: variant.name, arm, phase: 'summary', wallNs: range('nsPerCall'), cpuNs: range('cpuNsPerCall'),
        }));
    }
}
