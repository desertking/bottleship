import { childSectionLayout } from './child-image-path';
import { captureChildPaths, restoreChildPaths } from '../modules/kernel32/process/process';
import { liveChildProcessCount, runningTasks, type ChildProcessRequest, type ChildProcessTask, type MemberSnapshot } from '../core/child-process';
import { getProcessIdentity } from '../core/process-identity';
import { processIpcState } from '../core/process-ipc';
import { System } from '../core/system';
import { getVirtualProcessManager } from '../modules/kernel32/process/virtual-process-manager';
import { startProcessRuntime } from '../modules/kernel32/process/runtime-child';
import { loadDebugConnections, saveDebugConnections } from '../modules/kernel32/debug-api';
import { savestateParticipants, type CaptureContext, type RestoreContext } from './participant';
import type { SafePoint } from './halt';
import type { SaveValue } from './value-codec';

export function groupEnabled(): boolean {
    return (globalThis as { __processGroupSave?: boolean }).__processGroupSave === true &&
        savestateParticipants.all().some(p => p.id === 'process-group');
}

function candidate(): ChildProcessTask | undefined {
    if (!groupEnabled() || liveChildProcessCount() !== 1) return;
    const [task] = runningTasks();
    if (!task?.freezeMember || task.record.session || !task.memberRequest?.processId || task.record.finished) return;
    if (!childSectionLayout(task.memberRequest.inheritedHandles)) return;
    return task;
}

export function standaloneChildren(): number {
    return candidate() ? 0 : liveChildProcessCount();
}

export async function holdGroup(halt: () => Promise<SafePoint>): Promise<SafePoint> {
    const safe = await halt();
    const task = candidate();
    if (!task) return safe;
    const channel = new MessageChannel();
    const deadline = performance.now() + 25000;
    let released = false;
    const release = () => {
        if (released) return;
        released = true;
        task.frozen = undefined;
        channel.port1.postMessage('release');
        channel.port1.close();
        safe.release();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const response = new Promise<MemberSnapshot>((ok, fail) => {
            timer = setTimeout(() => fail(new Error('savestate: child capture timed out')), 15000);
            channel.port1.onmessage = ({ data }) => {
                if (data?.error) return fail(new Error('savestate: member: ' + data.error));
                const snapshot = data?.snapshot as MemberSnapshot | undefined;
                if (!(snapshot?.image instanceof Uint8Array) || !snapshot.image.length || !(snapshot.bytes instanceof Uint8Array) || !snapshot.bytes.length || !Array.isArray(snapshot.chunks)) {
                    return fail(new Error('savestate: invalid member snapshot'));
                }
                ok(snapshot);
            };
        });
        task.freezeMember!(channel.port2);
        task.frozen = await response;
        const stillReady = () => {
            safe.stillReady();
            if (released || performance.now() >= deadline) throw new Error('savestate: group capture expired');
            if (candidate() !== task || !task.frozen || processIpcState()?.pending) throw new Error('savestate: group changed during capture');
        };
        stillReady();
        return { stillReady, release };
    } catch (error) {
        release();
        throw error;
    } finally {
        clearTimeout(timer);
    }
}

function captureGroup(ctx: CaptureContext) {
    const { pid, parentPid, ids } = getProcessIdentity();
    const tasks = runningTasks();
    if (tasks.length !== liveChildProcessCount() || processIpcState()?.pending) throw new Error('savestate: unstable process group');
    const children = tasks.map(task => {
        if (!task.frozen?.image || !task.memberRequest?.processId || task !== candidate()) throw new Error('savestate: missing frozen child');
        const { imagePath, processId, commandLine, currentDirectory, rawCommandLine, environment, startupInfo, inheritedHandles } = task.memberRequest;
        const request: ChildProcessRequest = { imagePath, processId, commandLine, currentDirectory, rawCommandLine, environment, startupInfo, inheritedHandles };
        return {
            request, image: ctx.blob(task.frozen.image), state: ctx.blob(task.frozen.bytes),
            chunks: task.frozen.chunks.map(([hash, bytes]) => [hash, ctx.blob(bytes)] as const),
        };
    });
    const childIds = children.map(c => c.request.processId!);
    return {
        pid, parentPid, nextPid: Atomics.load(new Int32Array(ids), 0), children,
        paths: captureChildPaths(),
        manager: getVirtualProcessManager().captureProcessRecords(childIds),
        connections: saveDebugConnections([...childIds, parentPid]),
    };
}

async function restoreGroup(saved: ReturnType<typeof captureGroup>, ctx: RestoreContext) {
    const { pid, parentPid, ids } = getProcessIdentity();
    if (pid !== saved.pid || parentPid !== saved.parentPid || saved.children.length > 1 || liveChildProcessCount()) {
        throw new Error('savestate: wrong process group');
    }
    const counter = new Int32Array(ids);
    if (!Number.isInteger(saved.nextPid) || saved.nextPid < Atomics.load(counter, 0) || saved.nextPid > 0x7fffffff) {
        throw new Error('savestate: wrong process allocator');
    }
    for (const { request } of saved.children) {
        const childId = request.processId;
        if (!childId || !Number.isInteger(childId) || childId < 1 || childId === pid || childId === parentPid || childId >= saved.nextPid) {
            throw new Error('savestate: bad child PID');
        }
        if (!childSectionLayout(request.inheritedHandles)) throw new Error('savestate: unsupported child handles');
    }
    Atomics.store(counter, 0, saved.nextPid);
    getVirtualProcessManager().restoreProcessRecords(saved.manager);
    loadDebugConnections(saved.connections);
    restoreChildPaths(saved.paths);
    for (const child of saved.children) {
        const processId = child.request.processId!;
        const resumeMember: MemberSnapshot = {
            image: child.image === undefined ? undefined : ctx.blob(child.image),
            bytes: ctx.blob(child.state),
            chunks: child.chunks.map(([hash, ref]) => [hash, ctx.blob(ref)]),
        };
        const task = startProcessRuntime(System.getInstance().fileSystem, processId, { ...child.request, resumeMember });
        const exited = task.completion.then(() => { throw new Error('savestate: child exited before restore'); });
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            if (!task.memberRestored) throw new Error('savestate: missing child restore channel');
            await Promise.race([task.memberRestored, exited, new Promise<never>((_, fail) => {
                timer = setTimeout(() => fail(new Error('savestate: child restore timed out')), 15000);
            })]);
        } catch (error) {
            task.cancel();
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }
}

export function registerProcessGroup(): void {
    savestateParticipants.add({
        id: 'process-group', version: 2, order: 105,
        migrations: { 1: { schemaHash: '41e6c1c6f38cddd8', migrate: saved => saved } },
        schema: ['pid', 'parentPid', 'nextPid', 'children', 'manager', 'connections', 'paths', 'children.image'],
        capture: ctx => captureGroup(ctx) as unknown as SaveValue,
        restore: (state, ctx) => restoreGroup(state as unknown as ReturnType<typeof captureGroup>, ctx),
    });
}
