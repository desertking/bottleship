import { expect, test } from "bun:test";
import { OpenGL32 } from "../../src/worker/modules/opengl32";
import { CMD_F32, CMD_I32 } from "../../src/worker/modules/opengl32/context";

const float = new Float32Array(1);
const uint = new Uint32Array(float.buffer);
const bits = (value: number) => { float[0] = value; return uint[0]; };

function createRig() {
    const mem = new Uint8Array(4096);
    const gl = new OpenGL32();
    gl.initialize({ getCurrentMemory: () => mem, dispatcher: {}, getModule: () => gl } as never);
    const ctx = gl.getContext()!;
    const call = (name: string, ...args: number[]) => gl.exports[name](null as never, mem, args);
    const floats = (name: string, ...values: number[]) => call(name, ...values.map(bits));
    const compile = (id: number, code: () => void, mode = 0x1300) => {
        call("glNewList", id, mode);
        code();
        call("glEndList");
    };
    const state = () => ({
        color: ctx.currentColor.slice(),
        normal: ctx.currentNormal.slice(),
        texCoords: ctx.currentTexCoord.map(coords => coords.slice()),
        emission: ctx.materialFrontEmission.slice(),
        diffuse: ctx.materialFrontDiffuse.slice(),
        base: ctx.listBase,
        error: ctx.error,
    });
    const output = () => ({
        ints: new Uint8Array(ctx.commands.i32.slice(0, ctx.commands.count * CMD_I32).buffer),
        floats: new Uint8Array(ctx.commands.f32.slice(0, ctx.commands.count * CMD_F32).buffer),
        vertices: new Uint8Array(ctx.vertArena.data.slice(0, ctx.vertArena.used).buffer),
        state: state(),
    });
    const clear = () => { ctx.commands.reset(); ctx.vertArena.reset(); };
    const track = (...names: string[]) => {
        const calls: string[] = [];
        for (const name of names) {
            const impl = gl.exports[name];
            gl.exports[name] = (...args) => { calls.push(name); return impl(...args); };
        }
        return calls;
    };
    return { mem, ctx, call, floats, compile, output, clear, state, track };
}

type Rig = ReturnType<typeof createRig>;

function mesh({ call, floats }: Rig, z = 0) {
    call("glBegin", 5);
    floats("glVertex3f", 0, 0, z);
    floats("glNormal3f", 0, 0, 1);
    floats("glColor3f", 0.75, 0.25, 0.5);
    call("glMaterialf", 0x0408, 0x1601, bits(16));
    floats("glTexCoord1i", 0);
    floats("glVertex3f", 1, 0, z);
    call("glMultiTexCoord4fARB", 0x84c1, bits(0.125), bits(0.25), bits(0.5), bits(1));
    call("glMaterialfv", 0x0408, 0x1600, 256);
    floats("glColor3f", 0.25, 0.5, 0.75);
    floats("glVertex3f", 0, 1, z);
    floats("glVertex3f", 1, 1, z);
    call("glEnd");
}

test("lit prebake matches direct replay for inherited attributes, matrices and per-vertex materials", () => {
    const baked = createRig();
    const replay = createRig();
    const list = (r: Rig) => {
        r.call("glEnable", 0x0b50);
        mesh(r);
        r.call("glDisable", 0x0b50);
        mesh(r, 0.25);
    };
    baked.compile(1, () => list(baked));
    const rawCalls = baked.track("glBegin", "glEnd", "glVertex3f", "glNormal3f");
    for (const unit of [0, 1, 0]) {
        for (const r of [baked, replay]) {
            r.clear();
            new Float32Array(r.mem.buffer, 256, 4).set([0.2, 0.4, 0.6, 1]);
            r.call("glEnable", 0x0b57);
            r.call("glColorMaterial", 0x0408, 0x1201);
            r.call("glEnable", 0x4000);
            r.call("glEnable", 0x0b60);
            r.call("glLightModeli", 0x0b52, 1);
            r.call("glLoadIdentity");
            r.floats("glTranslatef", unit, 0.25, 0.5 + unit);
            r.call("glActiveTexture", 0x84c0 + unit);
            r.floats("glColor4f", 0.4 + unit, 0.3, 0.2, 0.5);
            r.floats("glNormal3f", 0, 0.25 + unit, -1);
            r.floats("glTexCoord4f", 0.4, 0.5 + unit, 0.6, 0.7);
        }
        rawCalls.length = 0;
        baked.call("glCallList", 1);
        list(replay);
        expect(baked.output()).toEqual(replay.output());
        expect(rawCalls).toEqual([]);
    }
});

function triangle({ call, floats }: Rig, x: number) {
    call("glBegin", 4);
    floats("glVertex3f", x, 0, 0);
    floats("glVertex3f", x + 1, 0, 0);
    floats("glVertex3f", x, 1, 0);
    call("glEnd");
}

test("nested glCallList flattens once and refreshes missing, redefined and deleted descendants", () => {
    const baked = createRig();
    const replay = createRig();
    baked.compile(3, () => triangle(baked, 1));
    baked.compile(2, () => {
        baked.floats("glTranslatef", 0, 0.5, 0);
        baked.call("glCallList", 3);
    });
    baked.compile(1, () => baked.call("glCallList", 2));
    expect(baked.ctx.commands.count).toBe(0);
    const rawCalls = baked.track("glBegin", "glVertex3f", "glEnd");
    const compare = (x?: number) => {
        for (const r of [baked, replay]) { r.clear(); r.call("glLoadIdentity"); }
        rawCalls.length = 0;
        baked.call("glCallList", 1);
        replay.floats("glTranslatef", 0, 0.5, 0);
        if (x !== undefined) triangle(replay, x);
        expect(baked.output()).toEqual(replay.output());
        expect(rawCalls).toEqual([]);
    };
    compare(1);
    compare(1);
    baked.compile(3, () => triangle(baked, 5));
    compare(5);
    baked.call("glDeleteLists", 3, 1);
    compare();
    baked.compile(3, () => triangle(baked, 8));
    compare(8);
});

test("nested glCallLists snapshots offsets and resolves call-time list base in command order", () => {
    const baked = createRig();
    const replay = createRig();

    baked.compile(10, () => {
        triangle(baked, 1);
        baked.call("glListBase", 20);
    });
    baked.compile(21, () => triangle(baked, 2));
    baked.compile(30, () => triangle(baked, 3));
    baked.compile(31, () => triangle(baked, 4));
    baked.mem.set([0, 1], 128);
    baked.compile(1, () => baked.call("glCallLists", 2, 0x1401, 128));
    expect(baked.ctx.commands.count).toBe(0);
    baked.mem.set([6, 7], 128);

    const rawCalls = baked.track("glBegin", "glVertex3f", "glEnd", "glCallLists");
    for (const base of [10, 30, 10]) {
        for (const r of [baked, replay]) { r.clear(); r.call("glListBase", base); }
        baked.call("glCallList", 1);
        if (base === 10) {
            triangle(replay, 1);
            replay.call("glListBase", 20);
            triangle(replay, 2);
        } else {
            triangle(replay, 3);
            triangle(replay, 4);
        }
        expect(baked.output()).toEqual(replay.output());
    }
    expect(rawCalls).toEqual([]);

    baked.clear();
    replay.clear();
    baked.call("glListBase", 30);
    replay.call("glListBase", 30);
    baked.mem[128] = 1;
    baked.call("glCallLists", 1, 0x1401, 128);
    triangle(replay, 4);
    expect(baked.output()).toEqual(replay.output());
    expect(rawCalls).toEqual(["glCallLists"]);
});

test("a nested call inside a primitive can supply vertices through raw replay", () => {
    const baked = createRig();
    const replay = createRig();
    baked.compile(2, () => baked.floats("glVertex3f", 0, 0, 0));
    baked.compile(1, () => {
        baked.call("glBegin", 0);
        baked.call("glCallList", 2);
        baked.call("glEnd");
    }, 0x1301);
    replay.call("glBegin", 0);
    replay.floats("glVertex3f", 0, 0, 0);
    replay.call("glEnd");
    expect(baked.output()).toEqual(replay.output());
    baked.clear();
    baked.call("glCallList", 1);
    expect(baked.output()).toEqual(replay.output());
});
