import scanUrl from "./shape_pair.wasm?url";
import scanSignature from "./shape_pair.json";
import dynamicSignature from "./shape_dynamic.json";
import meshSignature from "./shape_mesh.json";
import filterUrl from "./actor_filter.wasm?url";
import boundsUrl from "./shape_bounds.wasm?url";
import fusedUrl from "./shape_transform_bounds.wasm?url";
import actorSignature from "./actor_filter.json";
import boundsSignature from "./shape_bounds.json";
import transformSignature from "./shape_transform.json";
import type { BottleShipMachine } from "../machine";

export type PhysxMode = "filter" | "bounds" | "shape" | "scan";

interface Signature {
    root: number;
    sites: number[];
    blocks: { id: number; bytes: string; links?: number[][] }[];
}

interface Section {
    start: number;
    end: number;
}

export interface PhysxModule {
    isExecutable?: boolean;
    name: string;
    baseAddress: number;
    size: number;
    sections?: { characteristics: number; virtualAddress: number; rawSize: number }[];
}

export function physxMode(value: unknown): PhysxMode | undefined {
    if (value === "filter" || value === "bounds" || value === "shape" || value === "scan") return value;
    return undefined;
}

function matchCode(bytes: Uint8Array, signature: Pick<Signature, "root" | "blocks">, root: number, section: Section, fixedLayout = false) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ids = new Map([[signature.root, root]]);
    const pages = new Set<number>();
    for (const block of signature.blocks) {
        const pc = fixedLayout ? block.id : ids.get(block.id);
        const code = block.bytes.match(/../g)!.map(hex => Number.parseInt(hex, 16));
        if (pc === undefined || pc < section.start || pc + code.length > section.end) return;
        for (let page = pc >>> 12, last = (pc + code.length - 1) >>> 12; page <= last; page++) {
            pages.add(page);
        }
        let i = 0;
        for (const [offset, id] of block.links ?? []) {
            for (; i < offset; i++) if (bytes[pc + i] !== code[i]) return;
            const target = pc + offset + 4 + view.getInt32(pc + offset, true);
            if (target < section.start || target >= section.end || (ids.has(id) && ids.get(id) !== target)) return;
            ids.set(id, target);
            i += 4;
        }
        for (; i < code.length; i++) if (bytes[pc + i] !== code[i]) return;
    }
    return { ids, pages, section, root };
}

function findActor(bytes: Uint8Array, modules: Iterable<PhysxModule>) {
    let found: ReturnType<typeof matchCode>;
    for (const module of modules) {
        if (!module.isExecutable && !/^physx/i.test(module.name)) continue;
        for (const section of module.sections ?? []) {
            if (!(section.characteristics & 0x20000000) || (section.characteristics & 0x80000000)) continue;
            const start = module.baseAddress + section.virtualAddress;
            const end = Math.min(module.baseAddress + module.size, start + section.rawSize, bytes.length);
            for (let pc = bytes.indexOf(0x50, start); pc !== -1 && pc + 8 <= end; pc = bytes.indexOf(0x50, pc + 1)) {
                if (bytes[pc + 1] !== 0x8d || bytes[pc + 2] !== 0x8f || bytes[pc + 3] !== 0xd0 ||
                    bytes[pc + 4] !== 0x15 || bytes[pc + 5] !== 0x02 || bytes[pc + 6] !== 0x00 ||
                    bytes[pc + 7] !== 0xe8) continue;
                const match = matchCode(bytes, actorSignature, pc, { start, end });
                if (!match) continue;
                if (found) return;
                found = match;
            }
        }
    }
    return found;
}

type Kernel = (cpu: number, limit: number, storeMap: number, sites: number) => number;

export async function bindPhysx(machine: BottleShipMachine, mode: PhysxMode, modules: () => Iterable<PhysxModule>) {
    if (machine.abi.version !== 11 || !machine.compiler.relaxedX87 || !machine.wallClock || machine.guestOffset) return;
    const scan = mode === "scan";
    const fuseShape = scan || mode === "shape";
    const url = scan ? scanUrl : fuseShape ? fusedUrl : mode === "bounds" ? boundsUrl : filterUrl;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`PhysX Wasm: HTTP ${response.status}`);
    const wasm = await WebAssembly.compile(await response.arrayBuffer());
    const bytes = new Uint8Array(machine.memory.buffer, 0, machine.guestLimit);
    const actor = findActor(bytes, modules());
    if (!actor) return;
    const actorSites = actorSignature.sites.map((site, i) => {
        const base = i === 3 || i === 4 ? 0xadd730 : actorSignature.root;
        return actor.ids.get(base)! + site - base;
    });

    let split: number | undefined;
    const outerEntry = 0xacae84;
    let shapeSites: number[] = [];
    if (mode !== "filter") {
        const shapeRoutine = actor.ids.get(0xae11b0);
        if (shapeRoutine === undefined || shapeRoutine + 0xdf !== boundsSignature.root) return;
        const bounds = matchCode(bytes, boundsSignature, boundsSignature.root, actor.section, true);
        if (!bounds) return;
        bounds.pages.forEach(page => actor.pages.add(page));
        split = boundsSignature.root;
        shapeSites = boundsSignature.sites;
        if (fuseShape) {
            const transform = matchCode(bytes, transformSignature, shapeRoutine + 0x97, actor.section);
            if (!transform) return;
            const transformSites = transformSignature.sites.map((site, i) => {
                const base = i < 2 ? 0xa24620 : transformSignature.root;
                return transform.ids.get(base)! + site - base;
            });
            if (transformSites[3] !== boundsSignature.root) return;
            transform.pages.forEach(page => actor.pages.add(page));
            split = transform.root;
            shapeSites = [...transformSites, ...shapeSites];
        }
    }

    if (scan) {
        if (actor.root !== actorSignature.root) return;
        const scanSignatures = [
            scanSignature,
            { root: scanSignature.root, ...dynamicSignature },
            { root: scanSignature.root, ...meshSignature },
        ];
        for (const signature of scanSignatures) {
            const match = matchCode(bytes, signature, signature.root, actor.section, true);
            if (!match) return;
            match.pages.forEach(page => actor.pages.add(page));
        }
    }
    for (const page of actor.pages) {
        const pc = page * 4096;
        if (machine.canWriteCode?.(pc) !== false || machine.canExecute?.(pc) === false) return;
    }
    const { exports } = new WebAssembly.Instance(wasm, { env: { memory: machine.memory } });
    (exports.__stack_pointer as WebAssembly.Global).value = machine.nativeAlloc(16384, 16) + 16384;
    const bind = (fn: Kernel, sites: number[]) => {
        const address = machine.nativeAlloc(sites.length * 4);
        new Uint32Array(machine.memory.buffer, address, sites.length).set(sites);
        return { address, run: (cpu: number) => fn(cpu, machine.guestLimit, machine.storeMap, address) };
    };
    const scanConfig = [1, 3, 0, 0, 0];
    const filter = scan
        ? bind(exports.actor_shape_scan as Kernel, [...actorSites, ...shapeSites, ...scanConfig])
        : bind(exports.actor_filter as Kernel, actorSites);
    const shapeCounters = () => new Uint32Array(machine.memory.buffer,
        filter.address + (actorSites.length + shapeSites.length + 2) * 4, 3);
    const stats = { mode, active: true, filterHits: 0, filterFallback: 0, shapeHits: 0, shapeFallback: 0, outerHits: 0, aotEntries: 0, aotError: undefined as string | undefined,
        get sphereHits() { return scan ? shapeCounters()[0] : 0; },
        get capsuleHits() { return scan ? shapeCounters()[1] : 0; },
        get meshHits() { return scan ? shapeCounters()[2] : 0; },
    };
    const entries = new Map([[actor.root, (cpu: number) => {
        if (!stats.active || machine.hasGuestMmio) return 0;
        const next = filter.run(cpu);
        if (next) stats.filterHits++;
        else stats.filterFallback++;
        return next;
    }]]);
    if (split !== undefined) {
        const shape = bind((fuseShape ? exports.shape_transform_bounds : exports.shape_bounds) as Kernel, shapeSites);
        entries.set(split, cpu => {
            if (!stats.active || machine.hasGuestMmio) return 0;
            const next = shape.run(cpu);
            if (next && next !== boundsSignature.root) stats.shapeHits++;
            else stats.shapeFallback++;
            return next;
        });
    }
    const splits = split === undefined ? [] : [split];
    if (scan) {
        const outer = exports.actor_query_next as Kernel;
        entries.set(outerEntry, cpu => {
            if (!stats.active || machine.hasGuestMmio) return 0;
            const next = outer(cpu, machine.guestLimit, machine.storeMap, 0);
            if (next) stats.outerHits++;
            return next;
        });
        splits.push(outerEntry);
    }
    return { pages: actor.pages, entries, aotEntries: [...entries.keys()], splits, stats };
}

export type PhysxBinding = NonNullable<Awaited<ReturnType<typeof bindPhysx>>>;
