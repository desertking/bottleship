import { expect, test } from "bun:test";
import { sha256Hex } from "../../src/worker/savestate/chunk-store";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { peAotKey } from "../../src/worker/wwt/pe-aot-cache";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { WwtWarmForwarder, WwtWarmPackage, WwtWarmRecorder } from "../../src/worker/wwt/warm-package";

function frame(header: object, module: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    const meta = new TextEncoder().encode(JSON.stringify(header));
    const bytes = new Uint8Array(8 + meta.length + module.length);
    const sizes = new DataView(bytes.buffer);
    sizes.setUint32(0, meta.length, true);
    sizes.setUint32(4, module.length, true);
    bytes.set(meta, 8);
    bytes.set(module, 8 + meta.length);
    return bytes;
}

test("the recorder batches records, exposes a complete upload, and drops a short write", async () => {
    const data = new Uint8Array(2 * 1024 * 1024);
    let size = 0;
    let writes = 0;
    let short = false;
    let closed = false;
    const handle = {
        write(bytes: Uint8Array, { at }: { at: number }) {
            writes++;
            const count = bytes.length - Number(short);
            data.set(bytes.subarray(0, count), at);
            size = Math.max(size, at + count);
            return count;
        },
        read(bytes: Uint8Array, { at }: { at: number }) {
            const available = data.subarray(at, Math.min(size, at + bytes.length));
            bytes.set(available);
            return available.length;
        },
        truncate(length: number) { size = length; },
        flush() {},
        close() { closed = true; },
    };
    const storage = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", {
        configurable: true,
        value: { getDirectory: async () => ({ getFileHandle: async () => ({ createSyncAccessHandle: async () => handle }) }) },
    });
    const compiler = "a".repeat(64);
    let recorder: WwtWarmRecorder | undefined;
    try {
        recorder = await WwtWarmRecorder.open("capture", compiler);
        expect(recorder).toBeDefined();
        const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
        const first = frame({ kind: "pe", key: compiler, seeds: [1] }, wasm);
        const second = frame({ kind: "pe", key: compiler, seeds: [2] }, wasm);
        recorder!.pe(compiler, [1], wasm);
        recorder!.pe(compiler, [1], wasm);
        recorder!.pe(compiler, [2], wasm);
        expect(writes).toBe(1);
        const upload = new Uint8Array(first.length + second.length);
        expect(recorder!["file"].read(upload, { at: 74 })).toBe(upload.length);
        expect(upload).toEqual(Uint8Array.from([...first, ...second]));
        expect(writes).toBe(2);
        const committed = size;
        recorder!.pe(compiler, [3], wasm);
        short = true;
        expect(recorder!.close()).toBe(committed);
        expect(size).toBe(committed);
        expect(closed).toBe(true);
    } finally {
        recorder?.close();
        if (storage) Object.defineProperty(navigator, "storage", storage);
        else Reflect.deleteProperty(navigator, "storage");
    }
});

test("child process records reach the root recording with their image path", async () => {
    const data = new Uint8Array(1024 * 1024);
    let size = 0;
    const handle = {
        write(bytes: Uint8Array, { at }: { at: number }) {
            data.set(bytes, at);
            size = Math.max(size, at + bytes.length);
            return bytes.length;
        },
        read(bytes: Uint8Array, { at }: { at: number }) {
            const available = data.subarray(at, Math.min(size, at + bytes.length));
            bytes.set(available);
            return available.length;
        },
        truncate(length: number) { size = length; },
        flush() {},
        close() {},
    };
    const storage = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", {
        configurable: true,
        value: { getDirectory: async () => ({ getFileHandle: async () => ({ createSyncAccessHandle: async () => handle }) }) },
    });
    const compiler = "c".repeat(64);
    let root: WwtWarmRecorder | undefined;
    try {
        root = await WwtWarmRecorder.open("capture", compiler) as WwtWarmRecorder;
        const patched: string[] = [];
        const append = root["append"];
        Object.assign(root, { append(this: WwtWarmRecorder, key: string, header: never, wasm: Uint8Array<ArrayBuffer>) {
            patched.push(key);
            append.call(this, key, header, wasm);
        } });
        const forwarded: unknown[] = [];
        const sink = (from: string, key: string, header: Parameters<WwtWarmRecorder["foreign"]>[2], wasm: Uint8Array<ArrayBuffer>) => {
            forwarded.push(header);
            root!.foreign(from, key, header, wasm);
        };
        const child = await WwtWarmRecorder.open({ sink, process: "C:\\game.dat" }, compiler);
        const stranger = await WwtWarmRecorder.open({ sink, process: "C:\\other.exe" }, "d".repeat(64));
        expect(child).toBeInstanceOf(WwtWarmForwarder);
        const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
        const code = Uint8Array.of(0x90, 0xc3);
        root.demand(0x401000, code, [0x401000], 0x800010, 0, 2, wasm);
        child!.demand(0x501000, code, [0x501000], 0x800010, 0, 3, wasm);
        child!.demand(0x501000, code, [0x501000], 0x800010, 0, 3, wasm);
        child!.pe(compiler, [7], wasm);
        stranger!.demand(0x601000, code, [], 0x800010, 0, 1, wasm);
        root.foreign(compiler, "x", { kind: "pe", key: compiler, seeds: [9] }, wasm);
        expect(forwarded.length).toBe(3);
        expect(patched.length).toBe(3);
        const body = new Uint8Array(root.close() - 74);
        data.subarray(74, 74 + body.length).forEach((value, index) => { body[index] = value; });
        const headers: Record<string, unknown>[] = [];
        for (let at = 0; at < body.length;) {
            const view = new DataView(body.buffer, at);
            const json = view.getUint32(0, true);
            const module = view.getUint32(4, true);
            headers.push(JSON.parse(new TextDecoder().decode(body.subarray(at + 8, at + 8 + json))));
            at += 8 + json + module;
        }
        const knownHash = (value: number) => sha256Hex(new TextEncoder().encode(String(value)));
        expect(Object.keys(headers[0]!)).toEqual(["kind", "address", "length", "knownHash", "flags", "opt", "code", "compilerMs"]);
        expect(headers[0]).toEqual({ kind: "demand", address: 0x401000, length: 2, knownHash: await knownHash(0x401000),
            flags: 0x800010, opt: 0, code: await sha256Hex(code), compilerMs: 2 });
        expect(headers[1]).toMatchObject({ kind: "demand", address: 0x501000, process: "C:\\game.dat" });
        expect(headers[2]).toEqual({ kind: "pe", key: compiler, seeds: [7], process: "C:\\game.dat" });
        expect(headers.length).toBe(3);
    } finally {
        root?.close();
        if (storage) Object.defineProperty(navigator, "storage", storage);
        else Reflect.deleteProperty(navigator, "storage");
    }
});

test("a 2 GiB warm package prepares demand modules before the rest of the stream arrives", async () => {
    const maxPackage = 2 * 1024 * 1024 * 1024;
    const compiler = "a".repeat(64);
    const address = 0x20000;
    const code = Uint8Array.of(0xc3);
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const record = frame({
        kind: "demand", address, length: code.length, flags: 0, opt: 0,
        code: await sha256Hex(code), knownHash: await sha256Hex(new Uint8Array()),
        sha256: await sha256Hex(wasm),
    }, wasm);
    const manifest = {
        version: 1, compiler,
        pe: { [compiler]: { size: 1, sha256: compiler, seeds: [address] } },
        demand: { size: maxPackage - 1, sha256: compiler },
    };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const originalFetch = globalThis.fetch;
    let demandRequests = 0;
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    globalThis.fetch = (async (input: URL) => {
        if (input.pathname.endsWith("/index.json")) return Response.json(manifest);
        demandRequests++;
        return new Response(new ReadableStream({
            start(controller) {
                stream = controller;
                controller.enqueue(record.subarray(0, 3));
                controller.enqueue(record.subarray(3));
            },
        }));
    }) as typeof fetch;
    const server = new WwtWarmPackage("/game/wwt", compiler);
    try {
        await server.ready;
        for (let i = 0; i < 100 && server.stats.demandCompiled === 0; i++) await Bun.sleep(5);
        expect(server.lookupDemand(address, code, [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.stats.demandBytes).toBe(wasm.length);

        stream?.close();
        const deferred = new WwtWarmPackage("/game/wwt", compiler, false, true);
        try {
            await deferred.ready;
            expect(demandRequests).toBe(1);
            expect(deferred.stats.demandPending).toBe(false);
            deferred.startDemand();
            deferred.startDemand();
            for (let i = 0; i < 100 && deferred.stats.demandCompiled === 0; i++) await Bun.sleep(5);
            expect(demandRequests).toBe(2);
            expect(deferred.lookupDemand(address, code, [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        } finally {
            deferred.close();
        }

        manifest.demand.size++;
        const oversized = new WwtWarmPackage("/game/wwt", compiler);
        try {
            await oversized.ready;
            expect(oversized.stats.errors).toBe(1);
            expect(demandRequests).toBe(2);
        } finally {
            oversized.close();
        }
    } finally {
        stream?.close();
        server.close();
        globalThis.fetch = originalFetch;
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});

test.each([false, true])("warm demand (bounded=%p) reuses exact Wasm and falls back after a guest code edit", async (bounded) => {
    const bytes = await Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url)).arrayBuffer();
    const compiler = await WwtCompiler.fromBytes(bytes, true);
    const guestLimit = 4 << 20;
    const address = 0x20000;
    const code = Uint8Array.of(0xb8, 42, 0, 0, 0, 0xc3);
    const liveFlags = compiler.flags(guestLimit) >>> 0;
    const flags = compiler.portableFlags(liveFlags);
    const demand = compiler.translate(code, address, [], guestLimit, false, 0);
    const known = [address + code.length - 1];
    const legacy = compiler.translate(code, address, known, guestLimit, false, 0);
    const header = { kind: "demand", address, length: code.length, flags, opt: 0, code: await sha256Hex(code) };
    const aliasedHash = await sha256Hex(new TextEncoder().encode(String(address)));
    const compactFrame = frame({ ...header, knownHash: await sha256Hex(new Uint8Array()), knownAliases: [aliasedHash],
        sha256: await sha256Hex(demand) }, demand);
    const legacyFrame = frame({ ...header, known, sha256: await sha256Hex(legacy) }, legacy);
    const demandPack = new Uint8Array(compactFrame.length + legacyFrame.length);
    demandPack.set(compactFrame);
    demandPack.set(legacyFrame, compactFrame.length);
    const demandSha = await sha256Hex(demandPack);
    const gzip = Bun.gzipSync(demandPack);
    const peInput = Uint8Array.of(42);
    const peKey = await peAotKey(peInput, "mode");
    const peSha = await sha256Hex(demand);
    const originalImageHash = "c".repeat(64);
    const manifest = {
        version: 1,
        compiler: compiler.cacheId,
        pe: { [peKey]: { size: demand.length, sha256: peSha, seeds: [address] } },
        demand: { size: demandPack.length, sha256: demandSha, gzipSize: gzip.length },
        profile: { [originalImageHash]: [123] },
    };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const flag = Object.getOwnPropertyDescriptor(globalThis, "__wwtBoundedWarmDemand");
    const originalFetch = globalThis.fetch;
    const fetched: string[] = [];
    const expected = `/game/wwt/${compiler.cacheId}/`;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    Object.defineProperty(globalThis, "__wwtBoundedWarmDemand", { configurable: true, value: bounded });
    globalThis.fetch = (async (input: URL) => {
        const path = input.pathname;
        fetched.push(path);
        if (path.endsWith("/index.json")) return Response.json(manifest);
        if (path === expected + `demand-${demandSha}-gzip.bin`) return new Response(gzip);
        if (path === expected + `${peKey}-${peSha}.wasm`) return new Response(demand);
        return new Response(null, { status: 404 });
    }) as typeof fetch;
    const machine = new BottleShipMachine(compiler, guestLimit, 4096, 0);
    const server = new WwtWarmPackage("https://game.test/game/wwt", compiler.cacheId);
    try {
        await server.ready;
        expect(server.profile(originalImageHash)).toEqual([123]);
        expect(await server.pe(peKey)).toEqual({ bytes: demand, seeds: [address] });
        expect(await server.pe(await peAotKey(Uint8Array.of(43), "mode"))).toBeNull();
        expect(await server.pe(await peAotKey(peInput, "other-flags"))).toBeNull();
        for (let i = 0; i < 100 && server.stats.demandCompiled < 2; i++) await Bun.sleep(5);
        expect(server.lookupDemand(address, code, known, flags, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.lookupDemand(address, code, known, liveFlags, 0, flags)).toBeInstanceOf(WebAssembly.Module);
        expect(server.lookupDemand(address, code, [address], flags, 0)).toBe(server.lookupDemand(address, code, [], flags, 0));
        expect(server.lookupDemand(address, code, [address + 2], flags, 0)).toBeUndefined();
        expect(server.lookupDemand(address, code, [], flags + 1, 0)).toBeUndefined();
        expect(server.lookupDemand(address, code, [], flags, 1)).toBeUndefined();
        server.close();

        const otherCompiler = new WwtWarmPackage("/game/wwt/", "1".repeat(64));
        await otherCompiler.ready;
        expect(await otherCompiler.pe(peKey)).toBeNull();
        expect(otherCompiler.stats.errors).toBe(1);
        expect(fetched).toContain("/game/wwt/" + "1".repeat(64) + "/index.json");
        otherCompiler.close();

        await machine.init();
        await machine.prepareWarmPackage("/game/wwt/");
        for (let i = 0; i < 100 && (machine.warmStats()?.demandCompiled ?? 0) < 2; i++) await Bun.sleep(5);
        expect(machine.warmStats()?.demandPrepared).toBe(2);
        machine.codeEnd = () => address + code.length;
        const ram = new Uint8Array(machine.memory.buffer);
        const view = new DataView(machine.memory.buffer);
        ram.set(code, address);
        const cpu = machine.newCpu();
        const stack = 0x40000;
        const a = machine.abi.cpu;
        const run = () => {
            view.setUint32(cpu + a.GPR + 16, stack, true);
            view.setUint32(stack, machine.stopAddress, true);
            expect(machine.run(cpu, address)).toBe(machine.stopAddress);
            return view.getUint32(cpu + a.GPR, true);
        };
        expect(run()).toBe(42);
        expect(machine.warmStats()?.demandHits).toBe(1);
        expect(machine.translationStats.compiled).toBe(0);
        machine.invalidateTranslationPages(address >>> 12, (address >>> 12) + 1);
        ram[address + 1] = 43;
        expect(run()).toBe(43);
        expect(machine.translationStats.compiled).toBe(1);
        expect(machine.warmStats()?.demandHits).toBe(1);
    } finally {
        machine.dispose();
        server.close();
        globalThis.fetch = originalFetch;
        if (flag) Object.defineProperty(globalThis, "__wwtBoundedWarmDemand", flag);
        else Reflect.deleteProperty(globalThis, "__wwtBoundedWarmDemand");
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});

test("demand records compile one at a time in the background and follow the latest hit", async () => {
    const compiler = "b".repeat(64);
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const codes = [1, 2, 3, 4].map(n => new Uint8Array(n).fill(0x90));
    const empty = await sha256Hex(new Uint8Array());
    const frames = await Promise.all(codes.map(async (code, i) => frame({
        kind: "demand", address: 0x20000 + i * 0x100, length: code.length, flags: 0, opt: 0,
        code: await sha256Hex(code), knownHash: empty, sha256: await sha256Hex(wasm),
    }, wasm)));
    const broken = frame({
        kind: "demand", address: 0x30000, length: 1, flags: 0, opt: 0,
        code: await sha256Hex(codes[0]), knownHash: empty, sha256: "f".repeat(64),
    }, wasm);
    const pack = new Uint8Array([...frames, broken].reduce((n, f) => n + f.length, 0));
    let at = 0;
    for (const f of [...frames, broken]) { pack.set(f, at); at += f.length; }
    const manifest = { version: 1, compiler, pe: {}, demand: { size: pack.length, sha256: compiler } };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const originalFetch = globalThis.fetch;
    const originalCompile = WebAssembly.compile;
    const originalModule = WebAssembly.Module;
    const gates: (() => void)[] = [];
    let active = 0, peak = 0, syncCompiles = 0;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    globalThis.fetch = (async (input: URL) => input.pathname.endsWith("/index.json")
        ? Response.json(manifest) : new Response(pack)) as typeof fetch;
    WebAssembly.compile = (async (bytes: BufferSource) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>(resolve => gates.push(resolve));
        active--;
        return originalCompile(bytes);
    }) as typeof WebAssembly.compile;
    WebAssembly.Module = new Proxy(originalModule, {
        construct(target, args) { syncCompiles++; return Reflect.construct(target, args); },
    });
    const release = async () => {
        for (let i = 0; i < 100 && !gates.length; i++) await Bun.sleep(2);
        const before = server.stats.demandCompiled;
        gates.shift()?.();
        for (let i = 0; i < 100 && server.stats.demandCompiled === before; i++) await Bun.sleep(2);
    };
    (globalThis as { __wwtSyncWarmDemand?: boolean }).__wwtSyncWarmDemand = false;
    const server = new WwtWarmPackage("/game/wwt", compiler);
    try {
        await server.ready;
        for (let i = 0; i < 100 && (server.stats.demandPending || server.stats.errors < 1); i++) await Bun.sleep(5);
        expect(server.stats.demandPrepared).toBe(4);
        expect(server.stats.errors).toBe(1);
        expect(server.lookupDemand(0x30000, codes[0], [], 0, 0)).toBeUndefined();

        await release();
        expect(server.stats.demandCompiled).toBe(1);
        expect(server.lookupDemand(0x20000, codes[0], [], 0, 0)).toBeInstanceOf(WebAssembly.Module);

        expect(server.lookupDemand(0x20200, codes[2], [], 0, 0)).toBeUndefined();
        expect(server.stats.demandNotReady).toBe(1);
        await release();
        await release();
        expect(server.stats.demandCompiled).toBe(3);
        expect(server.lookupDemand(0x20300, codes[3], [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.lookupDemand(0x20100, codes[1], [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.lookupDemand(0x20200, codes[2], [], 0, 0)).toBeUndefined();
        await release();
        expect(server.stats.demandCompiled).toBe(4);
        expect(server.lookupDemand(0x20200, codes[2], [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(peak).toBe(1);
        expect(syncCompiles).toBe(0);
    } finally {
        delete (globalThis as { __wwtSyncWarmDemand?: boolean }).__wwtSyncWarmDemand;
        server.close();
        while (gates.length) gates.shift()!();
        WebAssembly.compile = originalCompile;
        WebAssembly.Module = originalModule;
        globalThis.fetch = originalFetch;
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});

test("bounded warm demand compiles ahead only after an exact cache match", async () => {
    const compiler = "b".repeat(64);
    const code = Uint8Array.of(0x90);
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const base = 0x20000;
    const records = 500;
    const header = {
        kind: "demand", length: code.length, flags: 0, opt: 0, code: await sha256Hex(code),
        knownHash: await sha256Hex(new Uint8Array()), sha256: await sha256Hex(wasm),
    };
    const frames = Array.from({ length: records }, (_, index) => frame({ ...header, address: base + index }, wasm));
    const pack = new Uint8Array(frames.flatMap(bytes => [...bytes]));
    const manifest = { version: 1, compiler, pe: {}, demand: { size: pack.length, sha256: compiler } };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const flag = Object.getOwnPropertyDescriptor(globalThis, "__wwtBoundedWarmDemand");
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    Object.defineProperty(globalThis, "__wwtBoundedWarmDemand", { configurable: true, value: true });
    globalThis.fetch = (async (input: URL) => input.pathname.endsWith("/index.json")
        ? Response.json(manifest) : new Response(pack)) as typeof fetch;
    (globalThis as { __wwtSyncWarmDemand?: boolean }).__wwtSyncWarmDemand = false;
    const server = new WwtWarmPackage("/game/wwt", compiler);
    const waitForCompiles = async (count: number) => {
        for (let i = 0; i < 200 && server.stats.demandCompiled < count; i++) await Bun.sleep(5);
        await Bun.sleep(20);
        expect(server.stats.demandCompiled).toBe(count);
    };
    try {
        await server.ready;
        await waitForCompiles(128);
        expect(server.lookupDemand(base + 350, Uint8Array.of(0xcc), [], 0, 0)).toBeUndefined();
        await waitForCompiles(128);
        expect(server.lookupDemand(base + 127, code, [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        await waitForCompiles(256);
        expect(server.lookupDemand(base + 350, code, [], 0, 0)).toBeUndefined();
        await waitForCompiles(384);
        expect(server.lookupDemand(base + 351, code, [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.stats.errors).toBe(0);
    } finally {
        delete (globalThis as { __wwtSyncWarmDemand?: boolean }).__wwtSyncWarmDemand;
        server.close();
        globalThis.fetch = originalFetch;
        if (flag) Object.defineProperty(globalThis, "__wwtBoundedWarmDemand", flag);
        else Reflect.deleteProperty(globalThis, "__wwtBoundedWarmDemand");
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});

test("demand prewarming only compiles records for this guest RAM limit", async () => {
    const compiler = "b".repeat(64);
    const code = Uint8Array.of(0x90);
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const base = 0x20000;
    const ram = 832;
    const flags = [1536 << 16, ram << 16, (ram << 16) | 2];
    const header = {
        kind: "demand", length: code.length, opt: 0, code: await sha256Hex(code),
        knownHash: await sha256Hex(new Uint8Array()), sha256: await sha256Hex(wasm),
    };
    const frames = flags.map((flags, index) => frame({ ...header, flags, address: base + index }, wasm));
    const pack = Uint8Array.from(frames.flatMap(record => [...record]));
    const manifest = { version: 1, compiler, pe: {}, demand: { size: pack.length, sha256: compiler } };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    const boundary = frames[0].length - 4;
    globalThis.fetch = (async (input: URL) => input.pathname.endsWith("/index.json")
        ? Response.json(manifest) : new Response(new ReadableStream({
            start(controller) {
                controller.enqueue(pack.subarray(0, boundary));
                controller.enqueue(pack.subarray(boundary));
                controller.close();
            },
        }))) as typeof fetch;
    const server = new WwtWarmPackage("/game/wwt", compiler, false, false, undefined, ram);
    try {
        await server.ready;
        for (let i = 0; i < 100 && (server.stats.demandPending || server.stats.demandCompiled < 2); i++) {
            await Bun.sleep(5);
        }
        expect(server.stats.demandPrepared).toBe(2);
        expect(server.stats.demandCompiled).toBe(2);
        expect(server.stats.errors).toBe(0);
        expect(server.lookupDemand(base, code, [], flags[0], 0)).toBeUndefined();
        expect(server.lookupDemand(base + 1, code, [], flags[1], 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.lookupDemand(base + 2, code, [], flags[2], 0)).toBeInstanceOf(WebAssembly.Module);
    } finally {
        server.close();
        globalThis.fetch = originalFetch;
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});

test("a demand record recorded with other known entries matches only through the loose lookup", async () => {
    const compiler = "b".repeat(64);
    const code = Uint8Array.of(0x90, 0x90, 0xc3);
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const recordedKnown = await sha256Hex(new TextEncoder().encode([0x20001].join(",")));
    const pack = frame({ kind: "demand", address: 0x20000, length: code.length, flags: 0, opt: 0,
        code: await sha256Hex(code), knownHash: recordedKnown, sha256: await sha256Hex(wasm) }, wasm);
    const manifest = { version: 1, compiler, pe: {}, demand: { size: pack.length, sha256: compiler } };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const originalFetch = globalThis.fetch;
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    globalThis.fetch = (async (input: URL) => input.pathname.endsWith("/index.json")
        ? Response.json(manifest) : new Response(pack)) as typeof fetch;
    const server = new WwtWarmPackage("/game/wwt", compiler);
    try {
        await server.ready;
        for (let i = 0; i < 200 && server.stats.demandCompiled < 1; i++) await Bun.sleep(5);
        const known = [0x20001];
        let serialized = 0;
        known.join = separator => { serialized++; return Array.prototype.join.call(known, separator); };
        expect(server.lookupDemand(0x20000, code.subarray(1), known, 0, 0)).toBeUndefined();
        expect(server.lookupDemand(0x20000, code, known, 1, 0, 2, true)).toBeUndefined();
        expect(server.lookupDemand(0x20000, code, known, 0, 1)).toBeUndefined();
        expect(serialized).toBe(0);
        expect(server.lookupDemand(0x20000, code, known, 1, 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(serialized).toBe(1);
        expect(server.lookupDemand(0x20000, code, [0x20001], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.stats.demandLooseHits).toBe(0);
        expect(server.lookupDemand(0x20000, code, [], 0, 0)).toBeUndefined();
        expect(server.lookupDemand(0x20000, code, [0x20002], 0, 0, 0, false)).toBeUndefined();
        expect(server.lookupDemand(0x20000, code, [0x20002], 0, 0, 0, true)).toBeInstanceOf(WebAssembly.Module);
        expect(server.lookupDemand(0x20000, code, [], 0, 0, 0, true)).toBeInstanceOf(WebAssembly.Module);
        expect(server.stats.demandLooseHits).toBe(2);
        expect(server.lookupDemand(0x20000, Uint8Array.of(0x90, 0x90, 0xcc), [], 0, 0, 0, true)).toBeUndefined();
        expect(server.lookupDemand(0x20000, Uint8Array.of(0x90, 0x90), [], 0, 0, 0, true)).toBeUndefined();
        expect(server.lookupDemand(0x20000, code, [], 0, 1, 0, true)).toBeUndefined();
        expect(server.lookupDemand(0x20000, code, [], 1, 0, 1, true)).toBeUndefined();
        expect(server.stats.demandLooseHits).toBe(2);
    } finally {
        server.close();
        globalThis.fetch = originalFetch;
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});

test("a module translated with other known entries runs correctly and is not used across a probe or park boundary", async () => {
    const file = Bun.file(new URL("../../public/wwt-provider/wwt_abi11.wasm", import.meta.url));
    const wwt = await WwtCompiler.fromBytes(await file.arrayBuffer(), true);
    const guestLimit = 16 << 20, CODE = 0x200000, STACK = 0x60000;
    const program = [0xb8, 1, 0, 0, 0, 0xeb, 0x00, 0x83, 0xc0, 0x02, 0x83, 0xc0, 0x04, 0xc3];
    const boundary = CODE + 7;
    const setup = async () => {
        const machine = new BottleShipMachine(wwt, guestLimit, 0x40000, 0);
        await machine.init();
        const cpu = machine.newCpu();
        const words = new Uint32Array(machine.memory.buffer);
        const view = new DataView(machine.memory.buffer);
        new Uint8Array(machine.memory.buffer).set(program, CODE);
        const run = () => {
            words[((machine.abi.cpu.GPR + cpu) >>> 2) + 4] = STACK;
            view.setUint32(STACK, machine.stopAddress, true);
            words[(cpu + machine.abi.cpu.PREEMPT_AT) >>> 2] = 0x70000000;
            expect(machine.run(cpu, CODE)).toBe(machine.stopAddress);
            return words[(cpu + machine.abi.cpu.GPR) >>> 2];
        };
        return { machine, run };
    };
    let captured: { code: Uint8Array; flags: number; opt: number } | undefined;
    const spy = await setup();
    const stats = { demandHits: 0, errors: 0 };
    (spy.machine as unknown as { warmPackage: unknown }).warmPackage = {
        stats, close: () => undefined,
        lookupDemand: (_a: number, code: Uint8Array, _k: number[], flags: number, opt: number) => {
            captured ??= { code: code.slice(), flags, opt };
            return undefined;
        },
    };
    expect(spy.run()).toBe(7);
    spy.machine.dispose();
    expect(captured).toBeDefined();
    const recorded = new WebAssembly.Module(wwt.translate(captured!.code, CODE, [boundary], guestLimit, false, captured!.opt));
    for (const variant of ["loose", "probe", "park", "off"] as const) {
        const { machine, run } = await setup();
        const calls: boolean[] = [];
        const internals = machine as unknown as { warmPackage: unknown; parkExit?: unknown };
        internals.warmPackage = {
            stats, close: () => undefined,
            lookupDemand: (_a: number, code: Uint8Array, _k: number[], _f: number, _o: number, _p: number, loose: boolean) => {
                calls.push(loose);
                return loose && code.length === captured!.code.length ? recorded : undefined;
            },
        };
        const flag = globalThis as { __wwtLooseWarmDemand?: boolean };
        if (variant === "probe") machine.setProbeEntry(boundary, () => 0, () => undefined);
        if (variant === "park") internals.parkExit = { address: boundary, publish: () => undefined };
        if (variant === "off") flag.__wwtLooseWarmDemand = false;
        const hits = stats.demandHits;
        try {
            expect(run()).toBe(7);
        } finally {
            delete flag.__wwtLooseWarmDemand;
            machine.dispose();
        }
        expect(calls[0]).toBe(variant === "loose");
        expect(stats.demandHits - hits).toBe(variant === "loose" ? 1 : 0);
    }
});

test("a matching demand record that the background has not compiled yet is compiled on the spot", async () => {
    const compiler = "b".repeat(64);
    const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
    const codes = [1, 2].map(n => new Uint8Array(n).fill(0x90));
    const empty = await sha256Hex(new Uint8Array());
    const frames = await Promise.all(codes.map(async (code, i) => frame({
        kind: "demand", address: 0x20000 + i * 0x100, length: code.length, flags: 0, opt: 0,
        code: await sha256Hex(code), knownHash: empty, sha256: await sha256Hex(wasm),
    }, wasm)));
    const pack = new Uint8Array(frames.flatMap(bytes => [...bytes]));
    const manifest = { version: 1, compiler, pe: {}, demand: { size: pack.length, sha256: compiler } };
    const location = Object.getOwnPropertyDescriptor(globalThis, "location");
    const originalFetch = globalThis.fetch;
    const originalCompile = WebAssembly.compile;
    const gates: (() => void)[] = [];
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("https://game.test/engine/worker.js") });
    globalThis.fetch = (async (input: URL) => input.pathname.endsWith("/index.json")
        ? Response.json(manifest) : new Response(pack)) as typeof fetch;
    WebAssembly.compile = (async (bytes: BufferSource) => {
        await new Promise<void>(resolve => gates.push(resolve));
        return originalCompile(bytes);
    }) as typeof WebAssembly.compile;
    const server = new WwtWarmPackage("/game/wwt", compiler);
    try {
        await server.ready;
        for (let i = 0; i < 100 && server.stats.demandPrepared < 2; i++) await Bun.sleep(5);
        expect(server.stats.demandCompiled).toBe(0);
        expect(server.lookupDemand(0x20100, codes[1], [], 0, 0)).toBeInstanceOf(WebAssembly.Module);
        expect(server.stats.demandSyncCompiled).toBe(1);
        expect(server.stats.demandNotReady).toBe(0);
        const compiled = server.lookupDemand(0x20100, codes[1], [], 0, 0);
        expect(compiled).toBeInstanceOf(WebAssembly.Module);
        expect(server["demandOrder"][1].wasm).toBeUndefined();
        expect(server.lookupDemand(0x20100, codes[1], [1], 0, 0, 0, true)).toBe(compiled);
        expect(server.stats.demandSyncCompiled).toBe(1);
        server.close();
        expect(server["demandLoose"].size).toBe(0);
        expect(server.lookupDemand(0x20100, codes[1], [], 0, 0)).toBeUndefined();
    } finally {
        server.close();
        while (gates.length) gates.shift()!();
        WebAssembly.compile = originalCompile;
        globalThis.fetch = originalFetch;
        if (location) Object.defineProperty(globalThis, "location", location);
        else Reflect.deleteProperty(globalThis, "location");
    }
});
