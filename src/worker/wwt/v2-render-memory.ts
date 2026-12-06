export function sameV2Bytes(
    source: Uint8Array<ArrayBufferLike>, sourceOffset: number,
    target: Uint8Array<ArrayBufferLike>, targetOffset: number, length: number,
): boolean {
    const left = new DataView(source.buffer, source.byteOffset + sourceOffset, length);
    const right = new DataView(target.buffer, target.byteOffset + targetOffset, length);
    const wordEnd = length - length % 4;
    for (let offset = 0; offset < wordEnd; offset += 4) {
        if (left.getUint32(offset, true) !== right.getUint32(offset, true)) return false;
    }
    for (let offset = wordEnd; offset < length; offset++) {
        if (left.getUint8(offset) !== right.getUint8(offset)) return false;
    }
    return true;
}
