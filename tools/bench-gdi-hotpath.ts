import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { ThunkImplementation } from '../src/worker/core/thunking/thunk-dispatcher';

const root = process.env.GDI_WORKTREE ?? resolve(import.meta.dir, '..');
const canvasModule = process.env.GDI_CANVAS_MODULE ?? '@napi-rs/canvas';
const { Canvas, ImageData, Path2D } = require(canvasModule);
let canvasCount = 0;
const OffscreenCanvasAdapter = new Proxy(Canvas, {
    construct(target, args) {
        canvasCount++;
        return Reflect.construct(target, args);
    },
});
Object.assign(globalThis, { OffscreenCanvas: OffscreenCanvasAdapter, ImageData, Path2D });
Object.assign(globalThis, {
    async createImageBitmap(image: ImageData) {
        const canvas = new Canvas(image.width, image.height);
        canvas.getContext('2d').putImageData(image, 0, 0);
        canvas.close = () => {};
        return canvas;
    },
});

const { System } = await import(resolve(root, 'src/worker/core/system.ts')) as typeof import('../src/worker/core/system');
const { Mem } = await import(resolve(root, 'src/worker/core/memory/mem-accessor.ts')) as typeof import('../src/worker/core/memory/mem-accessor');
const { Logger, LogCategory, LogLevel } = await import(resolve(root, 'src/worker/core/logger.ts')) as typeof import('../src/worker/core/logger');
const { GDIContext } = await import(resolve(root, 'src/worker/modules/gdi32/context.ts')) as typeof import('../src/worker/modules/gdi32/context');
const { createPaintingExports } = await import(resolve(root, 'src/worker/modules/gdi32/painting.ts')) as typeof import('../src/worker/modules/gdi32/painting');
const { createWindowExports, flushHeldWindowDCs } = await import(resolve(root, 'src/worker/modules/user32/window.ts')) as typeof import('../src/worker/modules/user32/window');
const { windows } = await import(resolve(root, 'src/worker/modules/user32/shared-state.ts')) as typeof import('../src/worker/modules/user32/shared-state');
const { invalidateTextExtentCache } = await import(resolve(root, 'src/worker/modules/gdi32/text-extent-cache.ts')) as typeof import('../src/worker/modules/gdi32/text-extent-cache');

const system = System.getInstance();
const gdi = new GDIContext();
system.gdiContext = gdi;
const memory = new Uint8Array(2 * 1024 * 1024);
const view = new DataView(memory.buffer);
system.process = { getCurrentMemory: () => memory, getModule: () => undefined } as never;
Mem.bind(() => memory);
Logger.setCategoryLevel(LogCategory.GDI32, LogLevel.SILENT);
Logger.setCategoryLevel(LogCategory.USER32, LogLevel.SILENT);
Logger.setGlobalEnabled(false);
const api = { ...createWindowExports(), ...createPaintingExports() };
const invoke = (name: string, args: number[]) =>
    api[name]!(null as never, memory, args as Parameters<ThunkImplementation>[2]) as number;
const call = (name: string, ...args: number[]) => invoke(name, args);
function check(value: unknown, label: string): asserts value {
    if (!value) throw new Error(label);
}

const hwnd = 0x180;
const screenW = 656, screenH = 496;
windows.set(hwnd, {
    handle: hwnd, title: '', style: 0x10000000, x: 7, y: 5, width: 640, height: 480,
    children: [], visible: true, wndProc: 0,
});
gdi.resizeOverlay(screenW, screenH);
const SRCCOPY = 0x00cc0020, SRCAND = 0x008800c6, SRCPAINT = 0x00ee0086;
const stockBitmap = GDIContext.DEFAULT_BITMAP_HANDLE;
const source = call('CreateCompatibleDC', 0);
const dest = call('CreateCompatibleDC', 0);
const bitmapDest = call('CreateCompatibleDC', 0);
const win = call('GetDC', hwnd);
const fontFace = 64, textAddress = 128, metricsAddress = 256;
memory.set(Buffer.from('DejaVu Sans\0'), fontFace);
memory.set(Buffer.from('Score 42'), textAddress);
const fontFor = (quality: number) => call('CreateFontA', -16, 0, 0, 0, 400, 0, 0, 0, 0, 0, 0, quality, 0, fontFace);
const font = fontFor(0), aliasedFont = fontFor(3);
check(font && aliasedFont, 'CreateFontA');
const bmp = call('CreateCompatibleBitmap', win, 640, 480);
const outputBitmap = call('CreateCompatibleBitmap', win, 640, 480);
check(call('SelectObject', bitmapDest, outputBitmap), 'SelectObject output bitmap');
const dibBits = 4096;
const dibSource = call('CreateCompatibleDC', win);
const dib = system.resourceProvider.registerUserObject({
    type: 'BITMAP', width: 640, height: 480, bitsPtr: dibBits,
    dibStride: 640 * 4, dibBpp: 32, dibTopDown: true,
} as never);
check(call('SelectObject', dibSource, dib), 'SelectObject DIB');
check(call('SelectObject', source, bmp), 'SelectObject bitmap');
const srcCtx = gdi.getDC(source)!;
const sprite = new ImageData(640, 480);
for (let y = 0; y < sprite.height; y++) {
    for (let x = 0; x < sprite.width; x++) {
        const i = (y * sprite.width + x) * 4;
        sprite.data[i] = x * 3 & 255;
        sprite.data[i + 1] = y * 7 & 255;
        sprite.data[i + 2] = (x ^ y) & 255;
        sprite.data[i + 3] = (x + y) % 7 === 0 ? 0 : (x + y) % 5 === 0 ? 128 : 255;
        memory[dibBits + i] = sprite.data[i + 2];
        memory[dibBits + i + 1] = sprite.data[i + 1];
        memory[dibBits + i + 2] = sprite.data[i];
        memory[dibBits + i + 3] = sprite.data[i + 3];
    }
}
srcCtx.putImageData(sprite, 0, 0);
gdi.markDirty(source);

const timing: Record<string, number> = {};
type Bench = { label: string; action: () => void; iterations: number; prepare?: () => void; finish?: () => void };
const benches: Bench[] = [];
function bench(label: string, action: () => void, iterations: number, prepare?: () => void, finish?: () => void) {
    benches.push({ label, action, iterations, prepare, finish });
}

let hdc: number;
const getArgs = [hwnd], releaseArgs = [hwnd, 0], compatibleArgs = [win], deleteArgs = [0];
const getDC = () => { hdc = invoke('GetDC', getArgs); };
const releaseDC = () => { releaseArgs[1] = hdc; invoke('ReleaseDC', releaseArgs); };
const createDC = () => { hdc = invoke('CreateCompatibleDC', compatibleArgs); };
const deleteDC = () => { deleteArgs[0] = hdc; invoke('DeleteDC', deleteArgs); };
const frame = [0, 0, 0, 640, 480, source, 0, 0, SRCCOPY];
const paintWindow = () => { getDC(); frame[0] = hdc; invoke('BitBlt', frame); };
const selectArgs = [dest, bmp];
const select = () => invoke('SelectObject', selectArgs);
const deselect = () => { selectArgs[1] = stockBitmap; select(); selectArgs[1] = bmp; };
const textArgs = [win, 8, 4, 0, 0, textAddress, 8, 0];
const metricsArgs = [win, metricsAddress];

frame[0] = win;
check(invoke('BitBlt', frame), 'window seed blit');
flushHeldWindowDCs();

bench('GetDC seeded 640x480', getDC, 32, undefined, releaseDC);
bench('ReleaseDC clean', releaseDC, 32, getDC);
bench('ReleaseDC dirty 640x480', releaseDC, 32, paintWindow);
bench('CreateCompatibleDC 640x480', createDC, 32, undefined, deleteDC);
bench('DeleteDC clean', deleteDC, 32, createDC);
const deleteDib = () => { createDC(); call('SelectObject', hdc, dib); };
bench('DeleteDC deferred DIB', deleteDC, 32, deleteDib);
bench('SelectObject bitmap reselection', select, 3000, undefined, deselect);
for (const [target, targetDC] of [['window', win], ['memory', dest], ['selected bitmap', bitmapDest]] as const) {
    for (const [w, h] of [[32, 32], [640, 480]]) {
        for (const [input, inputDC] of [['bitmap', source], ['DIB32', dibSource]] as const) {
            const args = [targetDC, 0, 0, w, h, inputDC, 0, 0, SRCCOPY];
            bench(`BitBlt ${w}x${h} ${input} -> ${target}`, () => invoke('BitBlt', args), w === 32 ? 1200 : 32);
        }
    }
}
bench('ExtTextOutA short', () => invoke('ExtTextOutA', textArgs), 1000, () => call('SelectObject', win, font));
bench('ExtTextOutA short aliased', () => invoke('ExtTextOutA', textArgs), 1000, () => call('SelectObject', win, aliasedFont));
bench('GetTextMetricsA warm', () => invoke('GetTextMetricsA', metricsArgs), 3000);
bench('GetTextMetricsA cold', () => invoke('GetTextMetricsA', metricsArgs), 50, invalidateTextExtentCache);

function exercise({ action, iterations, prepare, finish }: Bench): number {
    let elapsed = 0;
    const batchSize = iterations <= 50 ? 8 : iterations;
    for (let first = 0; first < iterations; first += batchSize) {
        if (iterations <= 50) Bun.gc(true);
        const end = Math.min(iterations, first + batchSize);
        if (!prepare && !finish) {
            const start = performance.now();
            for (let i = first; i < end; i++) action();
            elapsed += performance.now() - start;
        } else {
            for (let i = first; i < end; i++) {
                prepare?.();
                const start = performance.now();
                action();
                elapsed += performance.now() - start;
                finish?.();
            }
        }
    }
    return elapsed * 1000 / iterations;
}

const filter = process.env.GDI_BENCH_FILTER;
for (const sample of process.env.GDI_SKIP_TIMING ? [] : benches) {
    if (filter && !sample.label.includes(filter)) continue;
    Bun.gc(true);
    exercise(sample);
    const rounds = Array.from({ length: 7 }, () => exercise(sample)).sort((a, b) => a - b);
    timing[sample.label] = Number(rounds[3]!.toFixed(3));
}

const native = Object.getPrototypeOf(srcCtx);
const operations = ['drawImage', 'measureText', 'fillText', 'getImageData', 'putImageData', 'reset'];
const counts: Record<string, number> = {};
for (const name of operations) {
    const original = native[name];
    if (typeof original !== 'function') continue;
    native[name] = function (...args: unknown[]) {
        counts[name] = (counts[name] ?? 0) + 1;
        return original.apply(this, args);
    };
}
const operationCounts: Record<string, Record<string, number>> = {};
for (const { label, action, prepare, finish } of benches) {
    prepare?.();
    action();
    finish?.();
    prepare?.();
    for (const name of operations) counts[name] = 0;
    const beforeCanvasCount = canvasCount;
    action();
    operationCounts[label] = { ...counts, canvas: canvasCount - beforeCanvasCount };
    finish?.();
}

const pixels: Record<string, string> = {};
const record = (label: string, ctx: OffscreenCanvasRenderingContext2D) => {
    const bytes = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
    pixels[label] = createHash('sha256').update(bytes).digest('hex');
};
const origin = (dc: number, x: number, y: number) => {
    call('SetWindowOrgEx', dc, 3, -4, 0);
    call('SetViewportOrgEx', dc, x + 3, y - 4, 0);
};

for (const size of [[32, 32], [640, 480]]) {
    const [w, h] = size;
    for (const props of [[SRCCOPY, false], [SRCCOPY, true], [SRCAND, true], [SRCPAINT, true]] as const) {
        const [rop, clipped] = props;
        for (const target of ['window', 'memory', 'selected-bitmap'] as const) {
            for (const [input, from] of [[source, 'canvas'], [dibSource, 'DIB']] as const) {
                const dc = target === 'window' ? call('GetDC', hwnd) : call('CreateCompatibleDC', win);
                const selected = target === 'selected-bitmap'
                    ? call('CreateCompatibleBitmap', dc, 640, 480) : 0;
                if (selected) check(call('SelectObject', dc, selected), 'destination bitmap');
                const targetCtx = gdi.getDC(dc)!;
                targetCtx.clearRect(0, 0, targetCtx.canvas.width, targetCtx.canvas.height);
                targetCtx.fillStyle = '#395b7d';
                targetCtx.fillRect(0, 0, 640, 480);
                origin(dc, 4, 7);
                origin(input, 2, 3);
                if (clipped) {
                    call('IntersectClipRect', dc, 1, 1, w - 5, h - 8);
                    call('ExcludeClipRect', dc, 8, 5, 12, 10);
                }
                check(call('BitBlt', dc, 0, 0, w, h, input, 0, 0, rop), 'BitBlt');
                const label = `${target}-${from}-${w}x${h}-${rop.toString(16)}-clip${+clipped}`;
                record(label, targetCtx);
                if (target === 'window') {
                    call('ReleaseDC', hwnd, dc);
                    record(label + '-overlay', gdi.getOverlayCtx()!);
                } else {
                    if (selected) {
                        const mirror = (targetCtx.canvas as OffscreenCanvas & { __bitmapCanvas: OffscreenCanvas }).__bitmapCanvas;
                        record(label + '-mirror', mirror.getContext('2d')!);
                    }
                    call('DeleteDC', dc);
                    if (selected) call('DeleteObject', selected);
                }
            }
        }
    }
}

for (const selectedFont of [font, aliasedFont]) {
    for (const opaque of [false, true]) {
        const dc = call('GetDC', hwnd);
        check(call('SelectObject', dc, selectedFont), 'font select');
        origin(dc, 3, 7);
        call('IntersectClipRect', dc, 8, 2, 84, 60);
        call('ExcludeClipRect', dc, 21, 10, 29, 16);
        call('SetTextColor', dc, 0x19a783);
        call('SetBkColor', dc, 0x1a2b3c);
        call('SetBkMode', dc, opaque ? 2 : 1);
        const rect = 512;
        [10, 6, 73, 40].forEach((n, i) => view.setInt32(rect + i * 4, n, true));
        const args = [dc, 7, 5, opaque ? 6 : 4, rect, textAddress, 8, 0];
        check(invoke('ExtTextOutA', args), 'ExtTextOutA first');
        args[2] += 17;
        check(invoke('ExtTextOutA', args), 'ExtTextOutA second');
        const label = `text-quality${selectedFont === font ? 0 : 3}-opaque${+opaque}`;
        record(label, gdi.getDC(dc)!);
        call('GetTextMetricsA', dc, metricsAddress);
        pixels[label + '-metrics'] = createHash('sha256').update(memory.subarray(metricsAddress, metricsAddress + 53)).digest('hex');
        call('ReleaseDC', hwnd, dc);
        const seededDC = call('GetDC', hwnd);
        record(label + '-reacquired', gdi.getDC(seededDC)!);
        call('ReleaseDC', hwnd, seededDC);
    }
}

const blankDC = call('CreateCompatibleDC', win);
record('new-compatible-after-reuse', gdi.getDC(blankDC)!);
check(call('DeleteDC', blankDC), 'DeleteDC');
let publishCopies = 0;
const flush = gdi.flushWindowMemoryDCToOverlay.bind(gdi);
gdi.flushWindowMemoryDCToOverlay = (...args) => {
    const result = flush(...args);
    if (result) publishCopies++;
    return result;
};
for (let i = 0; i < 10; i++) call('BitBlt', win, i, i, 32, 32, source, 2, 2, SRCCOPY);
check(publishCopies === 0, 'BitBlt published early');
flushHeldWindowDCs();
flushHeldWindowDCs();
check(Number(publishCopies) === 1, 'held window DC did not publish exactly once');
record('batched-held-window', gdi.getOverlayCtx()!);
if (process.env.GDI_COMPARE_JSON) {
    const previous = await Bun.file(process.env.GDI_COMPARE_JSON).json();
    const labels = new Set([...Object.keys(previous.pixels), ...Object.keys(pixels)]);
    const changed = [...labels].filter(label => previous.pixels[label] !== pixels[label]);
    check(changed.length === 0, 'Pixel or metric differences: ' + changed.join(', '));
    check(previous.publishCopies === publishCopies, 'Different present count');
    console.error(`Identical pixel and metric hashes: ${labels.size}`);
}
const result = JSON.stringify({ timing, operationCounts, publishCopies, pixels }, null, 2);
if (process.env.GDI_BENCH_JSON) await Bun.write(process.env.GDI_BENCH_JSON, result + '\n');
else console.log(result);
