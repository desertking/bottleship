import { hasInstalledFonts, installedFontAdvances } from './font-resource';
import { measureTextMetricsCached, fontBaselineDrop, textCacheGeneration, type TextMeasurer } from './text-extent-cache';

// @transient(host advance corrections, rebuilt after font changes)
const corrections = new Map<string, number>();
// @transient(text-cache generation the corrections belong to)
let correctionGeneration = -1;

export function installedAdvanceCorrections(ctx: TextMeasurer, face: () => string, emPx: number, text: string): number[] | null {
    if (!text || !(emPx > 0) || !hasInstalledFonts()) return null;
    const font = installedFontAdvances(face());
    if (!font) return null;
    if (correctionGeneration !== textCacheGeneration) {
        corrections.clear();
        correctionGeneration = textCacheGeneration;
    }
    let out: number[] | null = null;
    for (let i = 0; i < text.length; i++) {
        const unit = text.charCodeAt(i);
        const glyph = font.glyphs[unit];
        if (!glyph) continue;
        const key = ctx.font + '\0' + unit;
        let delta = corrections.get(key);
        if (delta === undefined) {
            const wanted = font.advances[Math.min(glyph, font.advances.length - 1)]! * emPx / font.upm;
            let actual = wanted;
            try { actual = ctx.measureText(text[i]!).width; } catch { actual = wanted; }
            delta = Math.abs(wanted - actual) > Math.max(0.5, emPx * 0.04) ? wanted - actual : 0;
            if (corrections.size >= 8192) corrections.clear();
            corrections.set(key, delta);
        }
        if (delta) (out ??= new Array<number>(text.length).fill(0))[i] = delta;
    }
    return out;
}

export function correctionTotal(deltas: number[] | null): number {
    if (!deltas) return 0;
    let sum = 0;
    for (const d of deltas) sum += d;
    return sum;
}

export function installedTopShift(ctx: TextMeasurer, face: () => string): number {
    if (!hasInstalledFonts() || !installedFontAdvances(face())) return 0;
    const drop = fontBaselineDrop(ctx);
    if (drop === undefined) return 0;
    const { ascent } = measureTextMetricsCached(ctx, { ascent: Math.ceil(drop), descent: 0, aveWidth: 0, maxWidth: 0 });
    return Math.max(0, ascent - drop);
}
