import { Inflate } from 'pako';
import { readXBinary, XBinaryFormatError } from './x-binary';
import { readXBinaryData } from './x-binary-data';
import type { XDataObject } from './x-data';
import type { XTemplate } from './x-templates';
import { readXText } from './x-text';

const MAX_DECOMPRESSED = 256 * 1024 * 1024;

export function inflateXFile(bytes: Uint8Array): Uint8Array {
    if (bytes.length < 20) throw new XBinaryFormatError('truncated compressed header');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const total = view.getUint32(16, true);
    if (total < 16 || total > MAX_DECOMPRESSED) throw new XBinaryFormatError('invalid decompressed size');
    const out = new Uint8Array(total);
    const format = bytes[8] === 0x74 ? 'txt ' : 'bin ';
    out.set(bytes.subarray(0, 8));
    out.set(new TextEncoder().encode(format), 8);
    out.set(bytes.subarray(12, 16), 12);
    let at = 20, written = 16;
    while (at < bytes.length) {
        if (bytes.length - at < 6) throw new XBinaryFormatError('truncated compressed chunk');
        const size = view.getUint16(at, true), packed = view.getUint16(at + 2, true);
        at += 4;
        if (packed < 2 || packed > bytes.length - at || bytes[at] !== 0x43 || bytes[at + 1] !== 0x4b)
            throw new XBinaryFormatError('invalid compressed chunk');
        if (size > total - written) throw new XBinaryFormatError('compressed chunk overflows file');
        const inflater = new Inflate({ raw: true, ...(written > 16 ? { dictionary: out.subarray(Math.max(16, written - 32768), written) } : {}) });
        inflater.push(bytes.subarray(at + 2, at + packed), true);
        const chunk = inflater.result as Uint8Array;
        if (inflater.err || !(chunk instanceof Uint8Array) || chunk.length !== size)
            throw new XBinaryFormatError('compressed chunk does not inflate');
        out.set(chunk, written);
        written += size;
        at += packed;
    }
    if (written !== total) throw new XBinaryFormatError('compressed file is truncated');
    return out;
}

export function readXFile(bytes: Uint8Array, templates: Map<string, XTemplate>): XDataObject[] {
    if (bytes.length < 16) throw new XBinaryFormatError('truncated header');
    const format = String.fromCharCode(...bytes.subarray(8, 12));
    if (format === 'tzip' || format === 'bzip') return readXFile(inflateXFile(bytes), templates);
    if (format === 'bin ') return readXBinaryData(readXBinary(bytes), templates);
    return readXText(bytes, templates);
}
