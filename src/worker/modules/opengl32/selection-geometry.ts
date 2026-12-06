import type { OpenGLContext } from "./context";
import { GL_CLIP_PLANE0, GL_CULL_FACE } from "./constants";
import { selectDraw, selectionDepth } from "./selection";

const MAX_TRANSFORMS = 8;
const MAX_ARRAY_GEOMETRIES = 256;
const MAX_ARRAY_VERTICES = 4096;

type Pick = {
    modelview: Float32Array;
    projection: Float32Array;
    near: number;
    far: number;
    cull: number;
    front: number;
    min: number;
    max: number;
};

export function selectionListsEnabled(): boolean {
    return (globalThis as { __glSelectLists?: boolean }).__glSelectLists !== false;
}

export class SelectionGeometry {
    private readonly bounds = new Float64Array(8);
    private readonly eye = new Float64Array(8);
    private readonly clip = new Float64Array(8);
    private readonly picks: Pick[] = [];
    private nextPick = 0;

    constructor(readonly positions: Float32Array, private readonly mode: number,
        private readonly count: number, private readonly stride: number) {
        const box = this.bounds;
        box.fill(Infinity, 0, 4);
        box.fill(-Infinity, 4);
        for (let i = 0; i < count * stride; i += stride) {
            for (let axis = 0; axis < 4; axis++) {
                const value = positions[i + axis];
                box[axis] = Math.min(box[axis], value);
                box[axis + 4] = Math.max(box[axis + 4], value);
            }
        }
    }

    draw(ctx: OpenGLContext): void {
        for (let p = 0; p < 6; p++) {
            if (ctx.enableFlags.has(GL_CLIP_PLANE0 + p)) {
                selectDraw(ctx, this.mode, this.positions, 0, this.count, this.stride);
                return;
            }
        }

        const mv = ctx.modelviewStack.stack[ctx.modelviewStack.top];
        const pr = ctx.projectionStack.stack[ctx.projectionStack.top];
        const near = ctx.depthRangeNear, far = ctx.depthRangeFar;
        const cull = ctx.enableFlags.has(GL_CULL_FACE) ? ctx.cullFace : 0;
        const front = cull ? ctx.frontFace : 0;
        let pick = this.picks.find(p => p.near === near && p.far === far && p.cull === cull &&
            p.front === front && sameMatrix(p.modelview, mv) && sameMatrix(p.projection, pr));
        if (!pick) {
            pick = { modelview: mv.slice(), projection: pr.slice(), near, far, cull, front, min: 1, max: 0 };
            if (!this.outside(mv, pr)) {
                const { selectHit, selectMinZ, selectMaxZ } = ctx;
                ctx.selectHit = false;
                ctx.selectMinZ = 1;
                ctx.selectMaxZ = 0;
                selectDraw(ctx, this.mode, this.positions, 0, this.count, this.stride);
                pick.min = ctx.selectMinZ;
                pick.max = ctx.selectMaxZ;
                ctx.selectHit = selectHit;
                ctx.selectMinZ = selectMinZ;
                ctx.selectMaxZ = selectMaxZ;
            }
            this.picks[this.nextPick] = pick;
            this.nextPick = (this.nextPick + 1) % MAX_TRANSFORMS;
        }
        if (pick.min <= pick.max) {
            selectionDepth(ctx, pick.min);
            selectionDepth(ctx, pick.max);
        }
    }

    private outside(mv: Float32Array, pr: Float32Array): boolean {
        transformBounds(this.bounds, mv, this.eye);
        const clip = this.clip;
        transformBounds(this.eye, pr, clip);
        for (const bound of clip) if (!Number.isFinite(bound)) return false;
        // An earlier plane that can cut a primitive introduces interpolated vertices.
        // In that case run the original clipper in its original order, including rounding.
        for (let axis = 0; axis < 3; axis++) {
            const plusMax = clip[7] + clip[axis + 4];
            if (plusMax < 0) return true;
            if (!(clip[3] + clip[axis] >= 0)) return false;
            const minusMax = clip[7] - clip[axis];
            if (minusMax < 0) return true;
            if (!(clip[3] - clip[axis + 4] >= 0)) return false;
        }
        return false;
    }
}

function sameMatrix(a: Float32Array, b: Float32Array): boolean {
    for (let i = 0; i < 16; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
}

// Bound each product and sum in the same order as the two vertex transforms.
// IEEE rounding is monotonic on finite inputs, so these also bound rounded positions.
function transformBounds(box: Float64Array, matrix: Float32Array, out: Float64Array): void {
    for (let row = 0; row < 4; row++) {
        const x = matrix[row], y = matrix[row + 4], z = matrix[row + 8], w = matrix[row + 12];
        out[row] = x * box[x < 0 ? 4 : 0] + y * box[y < 0 ? 5 : 1] +
            z * box[z < 0 ? 6 : 2] + w * box[w < 0 ? 7 : 3];
        out[row + 4] = x * box[x < 0 ? 0 : 4] + y * box[y < 0 ? 1 : 5] +
            z * box[z < 0 ? 2 : 6] + w * box[w < 0 ? 3 : 7];
    }
}

export function createArraySelectionCache() {
    // @transient(bounded, and every cache lookup checks all live positions)
    const geometry = new Map<number[], { mesh: SelectionGeometry; words: Uint32Array }>();
    let scratch: Float32Array | undefined;
    let words: Uint32Array<ArrayBufferLike> = new Uint32Array(0);

    return (ctx: OpenGLContext, args: number[], src: Float32Array, count: number): boolean => {
        if (count > MAX_ARRAY_VERTICES) return false;
        const size = count * 4;
        if (scratch !== src) {
            scratch = src;
            words = new Uint32Array(src.buffer, src.byteOffset, src.length);
        }
        const cached = geometry.get(args);
        if (cached?.words.length === size) {
            const prev = cached.words;
            let i = 0;
            while (i < size && prev[i] === words[i]) i++;
            if (i === size) {
                cached.mesh.draw(ctx);
                return true;
            }
        }

        const positions = src.slice(0, size);
        const mesh = new SelectionGeometry(positions, args[0] >>> 0, count, 4);
        if (geometry.size >= MAX_ARRAY_GEOMETRIES && !cached) {
            geometry.delete(geometry.keys().next().value!);
        }
        geometry.set(args, { mesh, words: new Uint32Array(positions.buffer) });
        mesh.draw(ctx);
        return true;
    };
}
