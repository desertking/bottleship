import { afterEach, beforeEach, expect, test } from 'bun:test';
import { System } from '../../src/worker/core/system';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import { Ntdll } from '../../src/worker/modules/ntdll';
import { noteBootIdentity } from '../../src/worker/savestate/host';
import { VIRTUAL_CURRENT_PROCESS_ID } from '../../src/worker/modules/kernel32/process/virtual-process-manager';

const system = System.getInstance();
const savedProcess = system.process;
let memory: Uint8Array, ntdll: Ntdll;
const OUT = 256, RETLEN = 512, CURRENT = 0xffffffff;
const view = () => new DataView(memory.buffer);
const queryProcess = (cls: number, length: number, handle = CURRENT) =>
    ntdll.exports.NtQueryInformationProcess(null, memory, [handle, cls, OUT, length, RETLEN]) >>> 0;

beforeEach(() => {
    memory = new Uint8Array(4096);
    const validateRange = (p: number, n: number) => p > 0 && p + n <= memory.length;
    Mem.bind(() => memory, validateRange);
    system.process = { getCurrentMemory: () => memory, addressSpace: { validateRange } } as never;
    ntdll = new Ntdll();
    ntdll.initialize(system.process!);
});
afterEach(() => {
    system.process = savedProcess;
    Mem.bind(() => savedProcess?.getCurrentMemory() ?? new Uint8Array());
});

test('an undebugged process has no debug port, no debug object and NoDebugInherit set', () => {
    view().setUint32(OUT, 0xdeadbeef, true);
    expect(queryProcess(7, 4)).toBe(0);
    expect(view().getUint32(OUT, true)).toBe(0);
    expect(view().getUint32(RETLEN, true)).toBe(4);
    view().setUint32(OUT, 0xdeadbeef, true);
    expect(queryProcess(30, 4)).toBe(0xc0000353);
    expect(view().getUint32(OUT, true)).toBe(0);
    expect(queryProcess(31, 4)).toBe(0);
    expect(view().getUint32(OUT, true)).toBe(1);
    expect(ntdll.exports.ZwQueryInformationProcess).toBe(ntdll.exports.NtQueryInformationProcess);
});

test('basic information names this process and wrong sizes or classes fail like NT', () => {
    expect(queryProcess(0, 24)).toBe(0);
    expect(view().getUint32(OUT + 16, true)).toBe(VIRTUAL_CURRENT_PROCESS_ID);
    expect(queryProcess(7, 8)).toBe(0xc0000004);
    expect(view().getUint32(RETLEN, true)).toBe(4);
    expect(queryProcess(0x7f, 4)).toBe(0xc0000003);
    expect(queryProcess(7, 4, 0x1234)).toBe(0xc0000008);
});

test('no kernel debugger is reported and other system classes stay unimplemented', () => {
    const query = (cls: number, length: number) =>
        ntdll.exports.ZwQuerySystemInformation(null, memory, [cls, OUT, length, RETLEN]) >>> 0;
    memory[OUT] = 0xff; memory[OUT + 1] = 0xff;
    expect(query(35, 2)).toBe(0);
    expect([memory[OUT], memory[OUT + 1]]).toEqual([0, 1]);
    expect(query(35, 1)).toBe(0xc0000004);
    expect(query(5, 0x1000)).toBe(0xc0000002);
    expect(ntdll.exports.NtQuerySystemInformation).toBe(ntdll.exports.ZwQuerySystemInformation);
});

test('images saved before the protection exports existed keep a matching boot layout', async () => {
    const input = { gameId: 'app:protection-compat', manifest: {}, entries: [], config: {} };
    const modules = ['kernel32', 'ntdll', 'msvcrt'];
    const legacy = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'ntdll:NtQueryInformationThread'], [11, 'msvcrt:_heapmin'], [12, 'kernel32:Sleep'],
    ], modules } });
    const current = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'ntdll:NtQueryInformationThread'], [11, 'ntdll:NtQueryInformationProcess'], [12, 'ntdll:ZwQueryInformationProcess'],
        [13, 'ntdll:ZwQuerySystemInformation'], [14, 'msvcrt:_heapmin'], [15, 'msvcrt:_resetstkoflw'], [16, 'kernel32:Sleep'],
    ], modules } });
    expect(current.bootLayout).not.toBe(legacy.bootLayout);
    expect(current.legacyLayouts).toContain(legacy.bootLayout);
});

test('images saved with the wide CRT exports but before the protection and glyph exports keep a matching boot layout', async () => {
    const input = { gameId: 'app:protection-compat-wide', manifest: {}, entries: [], config: {} };
    const modules = ['kernel32', 'gdi32', 'mss32', 'msvcrt'];
    const legacy = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'gdi32:GetGlyphOutlineA'], [11, 'msvcrt:_unlink'], [12, 'msvcrt:_wunlink'], [13, 'msvcrt:wcstok_s'],
        [14, 'mss32:_AIL_startup@0'], [15, 'kernel32:Sleep'],
    ], modules } });
    const current = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'gdi32:GetGlyphOutlineA'], [11, 'gdi32:GetGlyphIndicesW'], [12, 'msvcrt:_unlink'], [13, 'msvcrt:_wunlink'],
        [14, 'msvcrt:wcstok_s'], [15, 'msvcrt:wcstok'], [16, 'msvcrt:__security_error_handler'], [17, 'mss32:_AIL_startup@0'],
        [18, 'mss32:_AIL_lock_mutex@0'], [19, 'kernel32:Sleep'],
    ], modules } });
    expect(current.bootLayout).not.toBe(legacy.bootLayout);
    expect(current.legacyLayouts).toContain(legacy.bootLayout);
});

test('a Miles export bound at run time in older images keeps its late slot when the descriptor now lists it', async () => {
    const input = { gameId: 'app:protection-compat-miles', manifest: {}, entries: [], config: {} };
    const modules = ['kernel32', 'mss32'];
    const legacy = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'mss32:_AIL_startup@0'], [11, 'kernel32:Sleep'], [12, 'mss32:_AIL_set_3D_user_data@12'],
    ], modules } });
    const current = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'mss32:_AIL_startup@0'], [11, 'mss32:_AIL_set_3D_user_data@12'], [12, 'kernel32:Sleep'],
        [13, 'mss32:_AIL_set_3D_user_data@12'],
    ], modules } });
    expect(current.legacyLayouts).toContain(legacy.bootLayout);
});

test('images whose CRT bound a wide directory export at run time before the descriptor listed it keep a matching boot layout', async () => {
    const input = { gameId: 'app:wide-crt-runtime', manifest: {}, entries: [], config: {} };
    const modules = ['kernel32', 'msvcrt'];
    const legacy = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'msvcrt:_unlink'], [11, 'kernel32:Sleep'], [12, 'msvcrt:_wchdir'],
    ], modules } });
    const current = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'msvcrt:_unlink'], [11, 'msvcrt:_wchdir'], [12, 'kernel32:Sleep'], [13, 'msvcrt:_wchdir'],
    ], modules } });
    expect(current.legacyLayouts).toContain(legacy.bootLayout);
});

test('images from before the MPR image keep an MPR import that the game still binds late', async () => {
    const input = { gameId: 'app:mpr-late', manifest: {}, entries: [], config: {} };
    const legacy = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'kernel32:Sleep'], [11, 'mpr:WNetGetConnectionA'], [12, 'kernel32:lstrcpyA'],
    ], modules: ['kernel32'] } });
    const current = await noteBootIdentity({ ...input, layout: { thunks: [
        [10, 'kernel32:Sleep'], [11, 'mpr:WNetGetConnectionA'], [12, 'mpr:WNetGetConnectionW'], [13, 'mpr:WNetGetConnectionA'],
        [14, 'kernel32:lstrcpyA'],
    ], modules: ['kernel32', 'mpr'] } });
    expect(current.legacyLayouts).toContain(legacy.bootLayout);
});
