import { afterEach, expect, test } from 'bun:test';
import { startChildExecution, stopChildProcesses, liveChildProcessCount } from '../../src/worker/core/child-process';
import { VirtualFileSystem } from '../../src/worker/runtime/filesystem/vfs';
import { holdGroup, registerProcessGroup, standaloneChildren } from '../../src/worker/savestate/process-group';
import { scopedGlobals } from './helpers/scoped-globals';
import { preserveSavestateParticipants } from './helpers/scoped-process-state';

preserveSavestateParticipants();
scopedGlobals({ __processGroupSave: true, __savestates: true });
afterEach(async () => { await stopChildProcesses(); });

function background() {
    const req = { imagePath: 'C:\\second.exe', commandLine: '', currentDirectory: 'C:\\', processId: 6 };
    const task = startChildExecution(new VirtualFileSystem(), req, ctx => new Promise<number>(ok => {
        ctx.signal.addEventListener('abort', () => ok(0));
    }));
    void task.completion.catch(() => {});
    task.memberRequest = req;
    return task;
}

test('the process must join the group and implement a capture protocol', () => {
    const second = background();
    expect(standaloneChildren()).toBe(1);
    registerProcessGroup();
    expect(standaloneChildren()).toBe(1);
    second.freezeMember = () => {};
    expect(standaloneChildren()).toBe(0);
    expect(liveChildProcessCount()).toBe(1);
    second.record.session = true;
    expect(standaloneChildren()).toBe(1);
    second.record.session = false;
    background();
    expect(standaloneChildren()).toBe(2);
});

test('both processes resume exactly once on release and lose their frozen state', async () => {
    registerProcessGroup();
    const child = background();
    let released = 0;
    const message = new Promise<string>(ok => {
        child.freezeMember = port => {
            port.onmessage = ({ data }) => { port.close(); ok(data); };
            port.postMessage({ snapshot: { image: new Uint8Array([1]), bytes: new Uint8Array([4]), chunks: [] } });
        };
    });
    const point = await holdGroup(async () => ({ release() { released++; }, stillReady() {} }));
    point.stillReady();
    expect(child.frozen?.bytes[0]).toBe(4);
    expect(released).toBe(0);
    point.release();
    point.release();
    expect(await message).toBe('release');
    expect(released).toBe(1);
    expect(child.frozen).toBeUndefined();
});

test('a refused child capture releases the parent and cannot produce a partial save', async () => {
    registerProcessGroup();
    const task = background();
    task.freezeMember = port => {
        port.postMessage({ error: 'busy' });
        port.close();
    };
    let released = 0;
    await expect(holdGroup(async () => ({ release() { released++; }, stillReady() {} }))).rejects.toThrow('busy');
    expect(released).toBe(1);
    expect(task.frozen).toBeUndefined();
});

test('a late promotion cancels the group and releases both workers', async () => {
    registerProcessGroup();
    const child = background();
    let released = 0;
    const message = new Promise<string>(ok => {
        child.freezeMember = port => {
            port.onmessage = ({ data }) => { port.close(); ok(data); };
            child.record.session = true;
            port.postMessage({ snapshot: { image: new Uint8Array([1]), bytes: new Uint8Array([4]), chunks: [] } });
        };
    });
    await expect(holdGroup(async () => ({ release() { released++; }, stillReady() {} }))).rejects.toThrow('group changed');
    expect(await message).toBe('release');
    expect(released).toBe(1);
    expect(child.frozen).toBeUndefined();
});

test('unsupported inherited objects prevent grouping a child', () => {
    registerProcessGroup();
    const child = background();
    child.freezeMember = () => {};
    child.memberRequest!.inheritedHandles = [{ kind: 'event', handle: 10, access: 7, ownerPid: 1, id: 8, signaled: false, manualReset: false }];
    expect(standaloneChildren()).toBe(1);
    child.memberRequest!.inheritedHandles = [{ kind: 'section', handle: 10, access: 7, size: 2, protect: 4, bytes: new Uint8Array(1) }];
    expect(standaloneChildren()).toBe(1);
    child.memberRequest!.inheritedHandles[0] = { kind: 'section', handle: 10, access: 7, size: 2, protect: 4, bytes: new Uint8Array(2) };
    expect(standaloneChildren()).toBe(0);
});

test('empty capture replies release the parent without a partial snapshot', async () => {
    registerProcessGroup();
    const child = background();
    let released = 0;
    child.freezeMember = port => {
        port.postMessage({ snapshot: { bytes: new Uint8Array(), chunks: [] } });
        port.close();
    };
    let point;
    try {
        point = await holdGroup(async () => ({ release() { released++; }, stillReady() {} }));
        throw new Error('incomplete snapshot accepted');
    } catch (error) {
        expect(String(error)).toContain('invalid member snapshot');
    } finally {
        point?.release();
    }
    expect(released).toBe(1);
    expect(child.frozen).toBeUndefined();
});
