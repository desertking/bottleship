/**
 * D3DX math helpers (matrices, vectors, planes).
 */

import { fvfVertexSize } from '../../backends/webgpu/d3d9/shader/fvf-layout';
import { Mem } from '../../core/memory/mem-accessor';
import { overlapsThunkReturn, type FastPathRegistrar, type ThunkImplementation } from '../../core/thunking/thunk-dispatcher';

function readMatrix(addr: number, out = new Float32Array(16)): Float32Array | null {
    return addr && Mem.readFloat32Into(addr, 16, out) ? out : null;
}

/** @transient(synchronous scratch storage) */
const matrixWriteBytes = new Uint8Array(64);
/** @transient(synchronous scratch storage) */
const matrixWriteView = new DataView(matrixWriteBytes.buffer);

function writeMatrix(addr: number, m: Float32Array): boolean {
    if (!addr) return false;
    for (let i = 0; i < 16; i++) {
        matrixWriteView.setFloat32(i * 4, m[i], true);
    }
    return Mem.writeBytes(addr, matrixWriteBytes) === matrixWriteBytes.length;
}

/** Reinterpret a stack dword as the FLOAT the caller pushed (cdecl passes it by value). */
export function u32AsFloat(bits: number): number {
    f32ScratchU32[0] = bits >>> 0;
    return f32ScratchF32[0]!;
}
/** @transient(synchronous scratch storage) */
const f32ScratchBuffer = new ArrayBuffer(4);
/** @transient(synchronous scratch storage) */
const f32ScratchU32 = new Uint32Array(f32ScratchBuffer);
/** @transient(synchronous scratch storage) */
const f32ScratchF32 = new Float32Array(f32ScratchBuffer);

function readVec3(addr: number): [number, number, number] | null {
    if (!addr) return null;
    const x = Mem.readFloat32(addr);
    const y = Mem.readFloat32(addr + 4);
    const z = Mem.readFloat32(addr + 8);
    if (x === null || y === null || z === null) return null;
    return [x, y, z];
}

function readVec4(addr: number): [number, number, number, number] | null {
    const xyz = readVec3(addr);
    if (!xyz) return null;
    const w = Mem.readFloat32(addr + 12);
    return w === null ? null : [...xyz, w];
}

function writeVec3(addr: number, x: number, y: number, z: number): boolean {
    if (!addr) return false;
    return Mem.writeFloat32(addr, x)
        && Mem.writeFloat32(addr + 4, y)
        && Mem.writeFloat32(addr + 8, z);
}

function multiplyMatrices(a: Float32Array, b: Float32Array, out = new Float32Array(16)): Float32Array {
    for (let row = 0; row < 4; row++) {
        const i = row * 4;
        const x = a[i], y = a[i + 1], z = a[i + 2], w = a[i + 3];
        for (let col = 0; col < 4; col++) {
            out[i + col] = 0 + x * b[col] + y * b[col + 4] + z * b[col + 8] + w * b[col + 12];
        }
    }
    return out;
}

function transposeMatrix(matrix: Float32Array): Float32Array {
    const out = new Float32Array(16);
    for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
            out[row * 4 + col] = matrix[col * 4 + row];
        }
    }
    return out;
}

export function createMathExports(dispatcher?: FastPathRegistrar): Record<string, ThunkImplementation> {
    const exports: Record<string, ThunkImplementation> = {};

    exports['D3DXMatrixIdentity'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const m = new Float32Array([
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    // The synchronous multiply reads both inputs before it writes, including aliased outputs.
    // @transient(scratch overwritten on every matrix multiply)
    const multiplyLeft = new Float32Array(16);
    // @transient(scratch overwritten on every matrix multiply)
    const multiplyRight = new Float32Array(16);
    // @transient(scratch overwritten on every matrix multiply)
    const multiplyResult = new Float32Array(16);
    exports['D3DXMatrixMultiply'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const m1 = readMatrix(args[1] >>> 0, multiplyLeft);
        const m2 = readMatrix(args[2] >>> 0, multiplyRight);
        if (!m1 || !m2) return 0;
        return writeMatrix(pOut, multiplyMatrices(m1, m2, multiplyResult)) ? pOut : 0;
    };

    exports['D3DXMatrixTranspose'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const matrix = readMatrix(args[1] >>> 0);
        if (!matrix) return 0;
        return writeMatrix(pOut, transposeMatrix(matrix)) ? pOut : 0;
    };

    exports['D3DXMatrixMultiplyTranspose'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const m1 = readMatrix(args[1] >>> 0);
        const m2 = readMatrix(args[2] >>> 0);
        if (!m1 || !m2) return 0;
        return writeMatrix(pOut, transposeMatrix(multiplyMatrices(m1, m2))) ? pOut : 0;
    };

    exports['D3DXMatrixTranslation'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const x = u32AsFloat(args[1]);
        const y = u32AsFloat(args[2]);
        const z = u32AsFloat(args[3]);
        const m = new Float32Array([
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            x, y, z, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixScaling'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const m = new Float32Array([
            u32AsFloat(args[1]), 0, 0, 0,
            0, u32AsFloat(args[2]), 0, 0,
            0, 0, u32AsFloat(args[3]), 0,
            0, 0, 0, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixRotationX'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const angle = u32AsFloat(args[1]);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const m = new Float32Array([
            1, 0, 0, 0,
            0, c, s, 0,
            0, -s, c, 0,
            0, 0, 0, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixRotationY'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const angle = u32AsFloat(args[1]);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const m = new Float32Array([
            c, 0, -s, 0,
            0, 1, 0, 0,
            s, 0, c, 0,
            0, 0, 0, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixRotationZ'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const angle = u32AsFloat(args[1]);
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const m = new Float32Array([
            c, s, 0, 0,
            -s, c, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixRotationQuaternion'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const q = readVec4(args[1] >>> 0);
        if (!q) return 0;
        const [x, y, z, w] = q;
        const m = new Float32Array([
            1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
            2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
            2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
            0, 0, 0, 1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixPerspectiveFovLH'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const fovy = u32AsFloat(args[1]);
        const aspect = u32AsFloat(args[2]);
        const zn = u32AsFloat(args[3]);
        const zf = u32AsFloat(args[4]);
        const yScale = 1 / Math.tan(fovy * 0.5);
        const xScale = aspect !== 0 ? yScale / aspect : yScale;
        const m = new Float32Array(16);
        m[0] = xScale;
        m[5] = yScale;
        m[10] = zf / (zf - zn);
        m[11] = 1;
        m[14] = (-zn * zf) / (zf - zn);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    exports['D3DXMatrixPerspectiveFovRH'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const fovy = u32AsFloat(args[1]);
        const aspect = u32AsFloat(args[2]);
        const zn = u32AsFloat(args[3]);
        const zf = u32AsFloat(args[4]);
        const yScale = 1 / Math.tan(fovy * 0.5);
        const xScale = aspect !== 0 ? yScale / aspect : yScale;
        const m = new Float32Array(16);
        m[0] = xScale;
        m[5] = yScale;
        m[10] = zf / (zn - zf);
        m[11] = -1;
        m[14] = (zn * zf) / (zn - zf);
        return writeMatrix(pOut, m) ? pOut : 0;
    };

    const lookAt = (args: number[], rightHanded: boolean): number => {
        const pOut = args[0] >>> 0;
        const eye = readVec3(args[1] >>> 0);
        const at = readVec3(args[2] >>> 0);
        const up = readVec3(args[3] >>> 0);
        if (!eye || !at || !up) return 0;

        const sign = rightHanded ? 1 : -1;
        let zx = sign * (eye[0] - at[0]);
        let zy = sign * (eye[1] - at[1]);
        let zz = sign * (eye[2] - at[2]);
        let len = Math.hypot(zx, zy, zz);
        if (len === 0) return 0;
        zx /= len; zy /= len; zz /= len;

        let xx = up[1] * zz - up[2] * zy;
        let xy = up[2] * zx - up[0] * zz;
        let xz = up[0] * zy - up[1] * zx;
        len = Math.hypot(xx, xy, xz);
        if (len === 0) return 0;
        xx /= len; xy /= len; xz /= len;

        const yx = zy * xz - zz * xy;
        const yy = zz * xx - zx * xz;
        const yz = zx * xy - zy * xx;

        const m = new Float32Array([
            xx, yx, zx, 0,
            xy, yy, zy, 0,
            xz, yz, zz, 0,
            -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
            -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
            -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
            1,
        ]);
        return writeMatrix(pOut, m) ? pOut : 0;
    };
    exports['D3DXMatrixInverse'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const pDeterminant = args[1] >>> 0;
        const m = readMatrix(args[2] >>> 0);
        if (!pOut || !m) return 0;
        const inv = new Float64Array(16);
        inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
        inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
        inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
        inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
        inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
        inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
        inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
        inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
        inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
        inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
        inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
        inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
        inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
        inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
        inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
        inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
        const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
        if (pDeterminant) Mem.writeFloat32(pDeterminant, det);
        if (det === 0 || !Number.isFinite(det)) return 0;
        const out = new Float32Array(16);
        for (let i = 0; i < 16; i++) out[i] = inv[i] / det;
        return writeMatrix(pOut, out) ? pOut : 0;
    };

    exports['D3DXMatrixLookAtLH'] = (_ctx, _mem, args) => lookAt(args, false);
    exports['D3DXMatrixLookAtRH'] = (_ctx, _mem, args) => lookAt(args, true);

    const orthoOffCenter = (pOut: number, l: number, r: number, b: number, t: number, zn: number, zf: number, rightHanded: boolean): number => {
        const m = new Float32Array(16);
        m[0] = 2 / (r - l);
        m[5] = 2 / (t - b);
        m[10] = (rightHanded ? 1 : -1) / (zn - zf);
        m[12] = (l + r) / (l - r);
        m[13] = (t + b) / (b - t);
        m[14] = zn / (zn - zf);
        m[15] = 1;
        return writeMatrix(pOut, m) ? pOut : 0;
    };
    exports['D3DXMatrixOrthoLH'] = (_ctx, _mem, args) => {
        const w = u32AsFloat(args[1]), h = u32AsFloat(args[2]);
        return orthoOffCenter(args[0] >>> 0, -w / 2, w / 2, -h / 2, h / 2, u32AsFloat(args[3]), u32AsFloat(args[4]), false);
    };
    exports['D3DXMatrixOrthoRH'] = (_ctx, _mem, args) => {
        const w = u32AsFloat(args[1]), h = u32AsFloat(args[2]);
        return orthoOffCenter(args[0] >>> 0, -w / 2, w / 2, -h / 2, h / 2, u32AsFloat(args[3]), u32AsFloat(args[4]), true);
    };
    exports['D3DXMatrixOrthoOffCenterLH'] = (_ctx, _mem, args) => orthoOffCenter(args[0] >>> 0,
        u32AsFloat(args[1]), u32AsFloat(args[2]), u32AsFloat(args[3]), u32AsFloat(args[4]), u32AsFloat(args[5]), u32AsFloat(args[6]), false);
    exports['D3DXMatrixOrthoOffCenterRH'] = (_ctx, _mem, args) => orthoOffCenter(args[0] >>> 0,
        u32AsFloat(args[1]), u32AsFloat(args[2]), u32AsFloat(args[3]), u32AsFloat(args[4]), u32AsFloat(args[5]), u32AsFloat(args[6]), true);

    /**
     * Catmull-Rom spline through V1..V2 with V0/V3 as the outer control points, exactly as
     * d3dx9 spells it. A title interpolating a camera or an animation track calls this per
     * object per frame and uses the OUT-PARAM, not the return value — leaving it unwritten
     * hands back whatever was on the caller's stack.
     */
    exports['D3DXVec3CatmullRom'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const v0 = readVec3(args[1] >>> 0);
        const v1 = readVec3(args[2] >>> 0);
        const v2 = readVec3(args[3] >>> 0);
        const v3 = readVec3(args[4] >>> 0);
        // The weight is a FLOAT argument; it arrives as the raw 32-bit pattern in the slot.
        const s = u32AsFloat(args[5] >>> 0);
        if (!pOut || !v0 || !v1 || !v2 || !v3) return 0;
        const s2 = s * s;
        const s3 = s2 * s;
        const out: [number, number, number] = [0, 0, 0];
        for (let i = 0; i < 3; i++) {
            out[i] = 0.5 * (
                2 * v1[i]
                + (-v0[i] + v2[i]) * s
                + (2 * v0[i] - 5 * v1[i] + 4 * v2[i] - v3[i]) * s2
                + (-v0[i] + 3 * v1[i] - 3 * v2[i] + v3[i]) * s3
            );
        }
        return writeVec3(pOut, out[0], out[1], out[2]) ? pOut : 0;
    };

    exports['D3DXVec3Normalize'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const v = readVec3(args[1] >>> 0);
        if (!v) return 0;
        const len = Math.hypot(v[0], v[1], v[2]);
        if (len === 0) return 0;
        return writeVec3(pOut, v[0] / len, v[1] / len, v[2] / len) ? pOut : 0;
    };

    exports['D3DXVec3TransformCoord'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const v = readVec3(args[1] >>> 0);
        const m = readMatrix(args[2] >>> 0);
        if (!v || !m) return 0;
        const x = v[0] * m[0] + v[1] * m[4] + v[2] * m[8] + m[12];
        const y = v[0] * m[1] + v[1] * m[5] + v[2] * m[9] + m[13];
        const z = v[0] * m[2] + v[1] * m[6] + v[2] * m[10] + m[14];
        const w = v[0] * m[3] + v[1] * m[7] + v[2] * m[11] + m[15];
        if (w === 0) return 0;
        return writeVec3(pOut, x / w, y / w, z / w) ? pOut : 0;
    };

    exports['D3DXQuaternionSlerp'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const first = readVec4(args[1] >>> 0);
        const second = readVec4(args[2] >>> 0);
        if (!pOut || !first || !second) return 0;
        const t = u32AsFloat(args[3]);
        const dot = first.reduce((sum, component, i) => sum + component * second[i], 0);
        let a = 1 - t;
        let b = dot < 0 ? -t : t;
        const cosine = Math.abs(dot);
        if (1 - cosine > 0.001) {
            const angle = Math.acos(cosine);
            const sine = Math.sin(angle);
            a = Math.sin(angle * a) / sine;
            b = Math.sin(angle * b) / sine;
        }
        const values = first.map((component, i) => component * a + second[i] * b);
        return values.every((value, i) => Mem.writeFloat32(pOut + 4 * i, value)) ? pOut : 0;
    };

    exports['D3DXVec3TransformNormal'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const v = readVec3(args[1] >>> 0);
        const m = readMatrix(args[2] >>> 0);
        if (!v || !m) return 0;
        const [x, y, z] = v;
        return writeVec3(pOut, x * m[0] + y * m[4] + z * m[8],
            x * m[1] + y * m[5] + z * m[9], x * m[2] + y * m[6] + z * m[10]) ? pOut : 0;
    };

    exports['D3DXGetFVFVertexSize'] = (_ctx, _mem, args) => fvfVertexSize(args[0] >>> 0);

    exports['D3DXPlaneNormalize'] = (_ctx, _mem, args) => {
        const out = args[0] >>> 0;
        const plane = args[1] >>> 0;
        if (!out || !plane) return 0;
        const normal = readVec3(plane);
        const d = Mem.readFloat32(plane + 12);
        if (!normal || d === null) return 0;
        const length = Math.hypot(...normal);
        const [a, b, c] = normal;
        const written = length === 0
            ? writeVec3(out, 0, 0, 0) && Mem.writeFloat32(out + 12, 0)
            : writeVec3(out, a / length, b / length, c / length) && Mem.writeFloat32(out + 12, d / length);
        return written ? out : 0;
    };

    exports['D3DXPlaneIntersectLine'] = (_ctx, _mem, args) => {
        const pOut = args[0] >>> 0;
        const pPlane = args[1] >>> 0;
        const pv1 = args[2] >>> 0;
        const pv2 = args[3] >>> 0;
        if (!pOut || !pPlane || !pv1 || !pv2) return 0;

        const a = Mem.readFloat32(pPlane);
        const b = Mem.readFloat32(pPlane + 4);
        const c = Mem.readFloat32(pPlane + 8);
        const d = Mem.readFloat32(pPlane + 12);
        const v1 = readVec3(pv1);
        const v2 = readVec3(pv2);
        if (a === null || b === null || c === null || d === null || !v1 || !v2) return 0;

        const dx = v2[0] - v1[0];
        const dy = v2[1] - v1[1];
        const dz = v2[2] - v1[2];
        const denom = a * dx + b * dy + c * dz;
        if (Math.abs(denom) < 1e-8) {
            writeVec3(pOut, 0, 0, 0);
            return 0;
        }
        const t = -(a * v1[0] + b * v1[1] + c * v1[2] + d) / denom;
        writeVec3(pOut, v1[0] + dx * t, v1[1] + dy * t, v1[2] + dz * t);
        return pOut;
    };

    if (dispatcher?.registerFastPath) {
        const matrixCalls = [
            ['D3DXMatrixMultiply', 3],
            ['D3DXMatrixTranslation', 4],
            ['D3DXMatrixScaling', 4],
            ['D3DXMatrixRotationX', 2],
            ['D3DXMatrixRotationY', 2],
            ['D3DXMatrixRotationZ', 2],
        ] as const;
        for (const [name, argCount] of matrixCalls) {
            const call = exports[name]!;
            const args = new Array<number>(argCount).fill(0);
            const context = { esp: 0 } as Parameters<ThunkImplementation>[0];
            dispatcher.registerFastPath('d3dx9', name, (esp, view, memory) => {
                if (esp < 0 || esp + 4 + argCount * 4 > view.byteLength) return null;
                const output = view.getUint32(esp + 4, true);
                if (overlapsThunkReturn(esp, output, 16 * 4)) return null;
                for (let i = 0; i < argCount; i++) args[i] = view.getUint32(esp + 4 + i * 4, true);
                context.esp = esp;
                return call(context, memory, args) as number;
            }, { trivial: true });
        }
    }
    return exports;
}
