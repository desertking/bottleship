const MAX_SITES = 1024;
const MAX_VARIANTS = 24;
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_MODULE_BYTES = 128 * 1024;

interface DemandVariant {
    module: WebAssembly.Module;
    inputLength: number;
    known: number[];
    calls: readonly number[];
    opt: number;
    source: { offset: number; bytes: Uint8Array }[];
    size: number;
}

interface Site {
    variants: DemandVariant[];
    size: number;
}

function equalEntries(left: readonly number[], right: readonly number[]): boolean {
    return left.length === right.length && left.every((entry, i) => entry === right[i]);
}

/** Reuses compiled modules at repeated misses within one machine and compiler. */
export class WwtDemandReuse {
    private readonly sites = new Map<number, Site>();
    private bytes = 0;

    lookup(address: number, input: Uint8Array, known: number[], calls: readonly number[], opt: number):
        { site: Site; known: number[]; module?: WebAssembly.Module } | undefined {
        const site = this.sites.get(address);
        if (!site) {
            if (this.sites.size === MAX_SITES) this.evictOldest();
            this.sites.set(address, { variants: [], size: 0 });
            return undefined;
        }
        this.sites.delete(address);
        this.sites.set(address, site);
        const sorted = known.slice().sort((a, b) => a - b);
        const match = site.variants.findIndex(variant => variant.inputLength === input.length && variant.opt === opt &&
            equalEntries(variant.calls, calls) && equalEntries(variant.known, sorted) &&
            variant.source.every(({offset, bytes}) => bytes.every((byte, i) => input[offset + i] === byte)));
        if (match < 0) return { site, known: sorted };

        const [variant] = site.variants.splice(match, 1);
        site.variants.unshift(variant);
        return { site, known: sorted, module: variant.module };
    }

    remember(site: Site, address: number, input: Uint8Array, known: number[], calls: readonly number[], opt: number,
        module: WebAssembly.Module, wasmBytes: number): void {
        if (wasmBytes > MAX_MODULE_BYTES) return;
        // The ABI 11 SMC section includes decoded instructions and inlined jump tables.
        const [section] = WebAssembly.Module.customSections(module, "wwt.smc_ranges");
        if (!section?.byteLength || section.byteLength % 8) return;
        const ranges = new Uint32Array(section);
        const source = [];
        let size = wasmBytes + section.byteLength + (known.length + calls.length) * 4;
        for (let i = 0; i < ranges.length; i += 2) {
            const offset = ranges[i] - address;
            const end = ranges[i + 1] - address;
            if (offset < 0 || offset >= end || end > input.length) return;
            size += end - offset;
            if (size > MAX_MODULE_BYTES) return;
            source.push({ offset, bytes: input.slice(offset, end) });
        }

        if (site.variants.length === MAX_VARIANTS) {
            const evicted = site.variants.pop()!;
            site.size -= evicted.size;
            this.bytes -= evicted.size;
        }
        site.variants.unshift({ module, inputLength: input.length, known, calls, opt, source, size });
        this.bytes += size;
        site.size += size;
        while (this.bytes > MAX_BYTES) this.evictOldest();
    }

    clear(): void {
        this.sites.clear();
        this.bytes = 0;
    }

    private evictOldest(): void {
        const address = this.sites.keys().next().value!;
        this.bytes -= this.sites.get(address)!.size;
        this.sites.delete(address);
    }
}
