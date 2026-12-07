/** File-backed demand entry points. The wire format contains no guest bytes. */
export type HotBlock = [module: string, rva: number, length: number, ramMiB: number,
    memTraps: 0 | 1, known: number[], count: number];

interface Image {
    digest: string;
    base: number;
    end: number;
}

const MAX_BLOCKS = 192;
const FLAG_SIMD_CVTT = 1 << 5;
const MAX_KNOWN = 8;
const MEMORY_SIZES = [64, 128, 256, 512, 768, 1024, 1536, 2048];

export class WwtHotBlocks {
    private readonly images = new Map<number, Image>();
    private readonly blocks = new Map<string, HotBlock>();

    clearImages(): void {
        this.images.clear();
    }

    addImage(file: Uint8Array, digest: string, base: number, size: number): void {
        if (this.images.size >= 128 || file.byteLength < 64) return;
        const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
        const pe = view.getUint32(60, true);
        // The offline builder can reproduce this variant at the PE's preferred base.
        if (pe + 56 > file.byteLength || view.getUint32(pe + 52, true) !== base) return;
        this.images.set(base, { digest, base, end: base + size });
    }

    note(address: number, length: number, flags: number, opt: number, known: readonly number[]): void {
        flags = (flags & ~FLAG_SIMD_CVTT) >>> 0;
        const ramMiB = flags >>> 16;
        if (opt !== 0 || flags & 0xfbef || !MEMORY_SIZES.includes(ramMiB) || known.length > MAX_KNOWN) return;
        for (const { digest, base, end } of this.images.values()) {
            if (address < base || address + length > end) continue;
            const rva = address - base;
            const knownRvas = known.map(pc => pc - base);
            const memTraps = flags & 0x10 ? 1 : 0;
            const key = `${digest}/${rva}/${length}/${ramMiB}/${memTraps}/${knownRvas.join(",")}`;
            const block = this.blocks.get(key);
            if (block) block[6] = Math.min(255, block[6] + 1);
            else if (this.blocks.size < MAX_BLOCKS) this.blocks.set(key, [digest, rva, length, ramMiB, memTraps, knownRvas, 1]);
            return;
        }
    }

    drain(): HotBlock[] {
        const blocks = [...this.blocks.values()];
        this.blocks.clear();
        return blocks;
    }
}
