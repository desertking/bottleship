import { markRestartable } from "../../core/thunking/restartable";
import type { ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { System } from '../../core/system';
import { Mem } from '../../core/memory/mem-accessor';
import { Logger, LogCategory } from '../../core/logger';
import { getProcessIpc } from '../../core/process-ipc';
import { currentProcessId } from '../../core/process-identity';
import { invalidateGuestCode } from '../../core/memory/guest-code';
import { setWaitCompletionHandler } from '../../core/scheduler/wait-completion';
import { WaitCompletionKind, type CpuContext } from '../../core/scheduler/types';
import { getVirtualProcessManager } from './process/virtual-process-manager';
import { hleImageBase } from '../../core/hle-module-images';
import { applyBfmeDiscPatchIfPresent } from './bfme-disc-patch';

const TOPIC = 'kernel32.debug';
const INFINITE = 0xFFFFFFFF;
const ERROR_INVALID_PARAMETER = 87, ERROR_SEM_TIMEOUT = 121, ERROR_INVALID_HANDLE = 6, ERROR_PARTIAL_COPY = 299;
const EXCEPTION_DEBUG_EVENT = 1, CREATE_THREAD_DEBUG_EVENT = 2, CREATE_PROCESS_DEBUG_EVENT = 3;
const EXIT_THREAD_DEBUG_EVENT = 4, EXIT_PROCESS_DEBUG_EVENT = 5, LOAD_DLL_DEBUG_EVENT = 6;
const EXCEPTION_BREAKPOINT = 0x80000003;
const DBG_CONTINUE = 0x00010002;
const DEBUG_EVENT_SIZE = 96;
const ATTACH_BREAK_TID = 0x7ff0;
const CONTEXT_INTEGER = 0x00010002, CONTEXT_CONTROL = 0x00010001, CONTEXT_SEGMENTS = 0x00010004;

interface DebugEventRecord { code: number; pid: number; tid: number; words: number[]; local?: boolean; }
interface DebugAttachInfo { imageBase: number; threads: Array<{ tid: number; teb: number; start: number }>; modules: Array<{ base: number }>; }
type Request =
    | { op: 'attach' }
    | { op: 'detach' }
    | { op: 'continue'; tid: number; status: number }
    | { op: 'getContext'; tid: number }
    | { op: 'setContext'; tid: number; ctx: Partial<CpuContext>; flags: number }
    | { op: 'read'; addr: number; size: number }
    | { op: 'write'; addr: number; bytes: Uint8Array }
    | { op: 'event'; event: DebugEventRecord };

interface ParkedThread { event: number; reraiseEip: number; }

// @transient(cross-process debug session; a savestate does not cover child processes)
let debuggerPid = 0;
// @transient(cross-process debug session; a savestate does not cover child processes)
const parked = new Map<number, ParkedThread>();
// @transient(cross-process debug session; a savestate does not cover child processes)
const rethrowOnce = new Set<number>();
// @transient(cross-process debug session; a savestate does not cover child processes)
const events: DebugEventRecord[] = [];
// @transient(cross-process debug session; a savestate does not cover child processes)
const eventWaiters: Array<() => void> = [];
// @transient(cross-process debug session; a savestate does not cover child processes)
const debuggees = new Map<number, { process: number; threads: Map<number, number> }>();
// @transient(cross-process debug session; a savestate does not cover child processes)
const foreignThreads = new Map<number, { pid: number; tid: number }>();
// @transient(cross-process debug session)
let serviceGeneration = -1;
// @transient(cross-process debug session; a savestate does not cover child processes)
let attachBreakContext: CpuContext | null = null;

function attachBreakAddress(): number { return ((hleImageBase('ntdll') ?? 0x7c900000) + 0x1000) >>> 0; }

export function saveDebugConnections(peers: number[]) {
    if (events.length || parked.size || rethrowOnce.size) throw new Error('savestate: a debug event is in progress');
    if ((debuggerPid && !peers.includes(debuggerPid)) || [...debuggees.keys()].some(pid => !peers.includes(pid))) {
        throw new Error('savestate: debug connection extends outside this group');
    }
    return {
        debuggerPid, attachBreakContext,
        clients: Array.from(debuggees, ([pid, d]) => ({ pid, process: d.process, threads: [...d.threads] })),
        foreign: [...foreignThreads],
    };
}

export function loadDebugConnections(data: ReturnType<typeof saveDebugConnections>): void {
    if (debuggerPid || debuggees.size || events.length || eventWaiters.length) throw new Error('savestate: debug session already active');
    if ((data.debuggerPid || data.clients.length) && !ensureService()) throw new Error('savestate: debug service missing');
    debuggerPid = data.debuggerPid;
    attachBreakContext = data.attachBreakContext;
    for (const client of data.clients) debuggees.set(client.pid, { process: client.process, threads: new Map(client.threads) });
    for (const [handle, thread] of data.foreign) foreignThreads.set(handle, thread);
}

export function resetDebugState(): void {
    debuggerPid = 0; parked.clear(); rethrowOnce.clear(); events.length = 0; eventWaiters.length = 0;
    debuggees.clear(); foreignThreads.clear(); serviceGeneration = -1; attachBreakContext = null;
}

/** Whether a debugger in another process is attached to this one. Read only on exception paths. */
export function isDebuggerAttached(): boolean { return debuggerPid !== 0; }

function ensureService(): boolean {
    const ipc = getProcessIpc();
    if (serviceGeneration === ipc.guestGeneration) return true;
    try {
        ipc.register(TOPIC, serve);
    } catch (error) {
        Logger.warn(LogCategory.KERNEL32, `Debug API: IPC service unavailable (${error})`);
        return false;
    }
    ipc.onProcessExit((pid, exitCode) => {
        if (pid === debuggerPid) debuggerPid = 0;
        if (debuggees.has(pid)) queueEvent({ code: EXIT_PROCESS_DEBUG_EVENT, pid, tid: 0, words: [exitCode ?? 0], local: true });
    });
    serviceGeneration = ipc.guestGeneration;
    return true;
}

export function startDebugService(): void { ensureService(); }

function queueEvent(event: DebugEventRecord): void {
    events.push(event);
    for (const wake of eventWaiters.splice(0)) wake();
}

setWaitCompletionHandler(WaitCompletionKind.DEBUG_CONTINUE, completion => {
    const ctx = System.getInstance().scheduler.debugGetContext(completion.a);
    return { value: ctx ? ctx.eax >>> 0 : 0 };
});

/**
 * Debuggee side, from the CPU-exception path: hand a first-chance exception to the attached
 * debugger and park the faulting thread until ContinueDebugEvent. Returns false when the
 * exception goes to SEH as usual (no debugger, or the debugger passed it back).
 */
export function routeExceptionToDebugger(cpu: any, record: { code: number; address: number; params: number[] },
    regs: { eip: number; esp: number; eax: number; edx: number; eflags: number }, reraiseEip: number): boolean {
    if (!debuggerPid) return false;
    applyBfmeDiscPatchIfPresent();
    const scheduler = System.getInstance().scheduler;
    const thread = scheduler.getCurrentThread();
    if (!thread) return false;
    if (rethrowOnce.delete(thread.id)) return false;
    const wakeEvent = scheduler.createEvent(true, false);
    const tid = scheduler.parkThreadForDebugger(cpu, regs, wakeEvent, { kind: WaitCompletionKind.DEBUG_CONTINUE, a: thread.id, b: 0, c: 0 });
    if (!tid) { System.getInstance().resourceProvider.unregisterKernelObject(wakeEvent); return false; }
    parked.set(tid, { event: wakeEvent, reraiseEip: reraiseEip >>> 0 });
    const words = [record.code >>> 0, 0, 0, record.address >>> 0, record.params.length, ...record.params, ...new Array(15 - record.params.length).fill(0), 1];
    const sent = getProcessIpc().post(debuggerPid, TOPIC, { op: 'event', event: { code: EXCEPTION_DEBUG_EVENT, pid: currentProcessId, tid, words } } satisfies Request);
    Logger.log(LogCategory.KERNEL32, `Debug: exception 0x${(record.code >>> 0).toString(16)} at 0x${(record.address >>> 0).toString(16)} on T${tid} -> debugger ${debuggerPid}${sent ? '' : ' (send failed)'}`);
    if (!sent) resumeParked(tid, false);
    return true;
}

function resumeParked(tid: number, handled: boolean): boolean {
    const entry = parked.get(tid);
    if (!entry) return false;
    parked.delete(tid);
    const scheduler = System.getInstance().scheduler;
    if (!handled) {
        rethrowOnce.add(tid);
        scheduler.debugSetContext(tid, { eip: entry.reraiseEip }, CONTEXT_CONTROL);
    }
    scheduler.setEvent(entry.event);
    System.getInstance().resourceProvider.unregisterKernelObject(entry.event);
    return true;
}

function attachInfo(): DebugAttachInfo {
    const system = System.getInstance();
    const scheduler = system.scheduler;
    const threads = scheduler.debugThreadIds().map(tid => ({ tid, ...(scheduler.debugThreadInfo(tid) ?? { teb: 0, start: 0 }) }));
    const modules = [...(system.process?.moduleRegistry?.getAllModules?.() ?? [])]
        .map((m: { baseAddress: number }) => ({ base: m.baseAddress >>> 0 }))
        .filter(m => m.base !== 0x400000);
    return { imageBase: 0x400000, threads, modules };
}

function serve(payload: unknown, source: number): unknown {
    const message = payload as Request;
    const system = System.getInstance();
    switch (message?.op) {
        case 'attach':
            if (debuggerPid && debuggerPid !== source) return null;
            debuggerPid = source;
            Logger.log(LogCategory.KERNEL32, `Debug: process ${source} attached as debugger`);
            return attachInfo();
        case 'detach':
            if (debuggerPid === source) {
                debuggerPid = 0;
                for (const tid of [...parked.keys()]) resumeParked(tid, false);
            }
            return true;
        case 'continue':
            return resumeParked(message.tid, message.status === DBG_CONTINUE);
        case 'getContext': {
            const ctx = system.scheduler.debugGetContext(message.tid);
            return ctx ? { eax: ctx.eax, ecx: ctx.ecx, edx: ctx.edx, ebx: ctx.ebx, esp: ctx.esp, ebp: ctx.ebp,
                esi: ctx.esi, edi: ctx.edi, eip: ctx.eip, eflags: ctx.eflags } : null;
        }
        case 'setContext':
            return system.scheduler.debugSetContext(message.tid, message.ctx, message.flags);
        case 'read':
            return Mem.readBytes(message.addr >>> 0, message.size >>> 0) ?? null;
        case 'write': {
            const written = Mem.writeBytes(message.addr >>> 0, new Uint8Array(message.bytes));
            if (written > 0) invalidateGuestCode(message.addr >>> 0, written);
            return written;
        }
        case 'event':
            queueEvent(message.event);
            return true;
    }
    return null;
}

function foreignThreadHandle(pid: number, tid: number): number {
    const session = debuggees.get(pid);
    const existing = session?.threads.get(tid);
    if (existing) return existing;
    const handle = System.getInstance().resourceProvider.registerKernelObject({ kind: 'event', manualReset: true, signaled: false } as never);
    foreignThreads.set(handle >>> 0, { pid, tid });
    session?.threads.set(tid, handle >>> 0);
    return handle >>> 0;
}

function foreignProcessPid(handle: number): number | null {
    const pid = getVirtualProcessManager().getProcessIdByHandle(handle >>> 0);
    return pid !== null && debuggees.has(pid) ? pid : null;
}

function writeEvent(out: number, event: DebugEventRecord): void {
    for (let i = 0; i < DEBUG_EVENT_SIZE; i += 4) Mem.writeUint32(out + i, 0);
    const words = [event.code, event.pid, event.tid, ...event.words];
    for (let i = 0; i < words.length && i * 4 < DEBUG_EVENT_SIZE; i++) Mem.writeUint32(out + i * 4, words[i]! >>> 0);
}

function request(pid: number, message: Request): Promise<unknown> {
    return getProcessIpc().request(pid, TOPIC, message, 15000).catch(() => null);
}

export function installDebugApi(exports: Record<string, ThunkImplementation>): void {
    const original = {
        GetThreadContext: exports['GetThreadContext'], SetThreadContext: exports['SetThreadContext'],
        ReadProcessMemory: exports['ReadProcessMemory'], WriteProcessMemory: exports['WriteProcessMemory'],
    };

    exports['DebugActiveProcess'] = async (_ctx, _mem, args) => {
        const pid = args[0] >>> 0;
        const system = System.getInstance();
        const process = getVirtualProcessManager().openProcessById(pid);
        if (!process || debuggees.has(pid) || !ensureService()) {
            system.scheduler.setLastError(ERROR_INVALID_PARAMETER);
            return 0;
        }
        const info = await request(pid, { op: 'attach' }) as DebugAttachInfo | null;
        if (!info) {
            system.scheduler.setLastError(ERROR_INVALID_PARAMETER);
            return 0;
        }
        debuggees.set(pid, { process, threads: new Map() });
        const [main, ...others] = info.threads;
        const mainHandle = main ? foreignThreadHandle(pid, main.tid) : 0;
        queueEvent({ code: CREATE_PROCESS_DEBUG_EVENT, pid, tid: main?.tid ?? 0, local: true,
            words: [0, process, mainHandle, info.imageBase, 0, 0, main?.teb ?? 0, main?.start ?? 0, 0, 0] });
        for (const thread of others) {
            queueEvent({ code: CREATE_THREAD_DEBUG_EVENT, pid, tid: thread.tid, local: true,
                words: [foreignThreadHandle(pid, thread.tid), thread.teb, thread.start] });
        }
        for (const module of info.modules) {
            queueEvent({ code: LOAD_DLL_DEBUG_EVENT, pid, tid: main?.tid ?? 0, local: true, words: [0, module.base, 0, 0, 0, 0] });
        }
        const breakHandle = foreignThreadHandle(pid, ATTACH_BREAK_TID);
        queueEvent({ code: CREATE_THREAD_DEBUG_EVENT, pid, tid: ATTACH_BREAK_TID, local: true, words: [breakHandle, 0, 0] });
        queueEvent({ code: EXCEPTION_DEBUG_EVENT, pid, tid: ATTACH_BREAK_TID, local: true,
            words: [EXCEPTION_BREAKPOINT, 0, 0, attachBreakAddress(), 0, ...new Array(15).fill(0), 1] });
        attachBreakContext = { eax: 0, ecx: 0, edx: 0, ebx: 0, esp: 0x00affff0, ebp: 0x00affff8, esi: 0, edi: 0,
            eip: (attachBreakAddress() + 1) >>> 0, eflags: 0x246 };
        queueEvent({ code: EXIT_THREAD_DEBUG_EVENT, pid, tid: ATTACH_BREAK_TID, local: true, words: [0] });
        Logger.log(LogCategory.KERNEL32, `DebugActiveProcess(${pid}) -> attached, ${info.threads.length} thread(s), ${info.modules.length} module(s)`);
        return 1;
    };

    const waitForEvent = async (out: number, timeout: number) => {
        if (!events.length && timeout !== 0) {
            await new Promise<void>(resolve => {
                eventWaiters.push(resolve);
                if (timeout !== INFINITE) setTimeout(resolve, Math.min(timeout, 0x7fffffff));
            });
        }
        const next = events.shift();
        if (!next) {
            System.getInstance().scheduler.setLastError(ERROR_SEM_TIMEOUT);
            return 0;
        }
        if (out) writeEvent(out, next);
        Logger.verbose(LogCategory.KERNEL32, `WaitForDebugEvent -> code ${next.code} pid ${next.pid} tid ${next.tid} ${next.code === EXCEPTION_DEBUG_EVENT ? `0x${(next.words[0]! >>> 0).toString(16)} at 0x${(next.words[3]! >>> 0).toString(16)}` : ''}`);
        return 1;
    };

    exports['WaitForDebugEvent'] = (_ctx, _mem, args) => {
        const timeout = args[1] >>> 0;
        const pending = waitForEvent(args[0] >>> 0, timeout);
        return timeout === INFINITE && (globalThis as { __processGroupSave?: boolean }).__processGroupSave === true
            ? markRestartable(pending, () => !events.length && eventWaiters.length === 1)
            : pending;
    };

    exports['ContinueDebugEvent'] = async (_ctx, _mem, args) => {
        const pid = args[0] >>> 0, tid = args[1] >>> 0, status = args[2] >>> 0;
        if (!debuggees.has(pid)) {
            System.getInstance().scheduler.setLastError(ERROR_INVALID_PARAMETER);
            return 0;
        }
        Logger.verbose(LogCategory.KERNEL32, `ContinueDebugEvent(${pid}, ${tid}, 0x${status.toString(16)})`);
        if (tid === ATTACH_BREAK_TID) return 1;
        await request(pid, { op: 'continue', tid, status });
        return 1;
    };

    exports['DebugActiveProcessStop'] = async (_ctx, _mem, args) => {
        const pid = args[0] >>> 0;
        if (!debuggees.delete(pid)) {
            System.getInstance().scheduler.setLastError(ERROR_INVALID_PARAMETER);
            return 0;
        }
        await request(pid, { op: 'detach' });
        return 1;
    };

    exports['DebugSetProcessKillOnExit'] = () => 1;

    exports['GetThreadContext'] = (ctx, mem, args) => {
        const target = foreignThreads.size ? foreignThreads.get(args[0] >>> 0) : undefined;
        if (!target) return original.GetThreadContext!(ctx, mem, args);
        return remoteGetThreadContext(target, args);
    };
    const remoteGetThreadContext = async (target: { pid: number; tid: number }, args: number[]): Promise<number> => {
        const out = args[1] >>> 0;
        const flags = Mem.readUint32(out) ?? 0;
        const remote = target.tid === ATTACH_BREAK_TID ? attachBreakContext
            : await request(target.pid, { op: 'getContext', tid: target.tid }) as CpuContext | null;
        Logger.verbose(LogCategory.KERNEL32, `GetThreadContext(remote T${target.tid}) eip=0x${(remote?.eip ?? 0).toString(16)}`);
        if (!remote) { System.getInstance().scheduler.setLastError(ERROR_INVALID_HANDLE); return 0; }
        const put = (offset: number, value: number) => Mem.writeUint32(out + offset, value >>> 0);
        if ((flags & CONTEXT_INTEGER) === CONTEXT_INTEGER) {
            put(156, remote.edi); put(160, remote.esi); put(164, remote.ebx);
            put(168, remote.edx); put(172, remote.ecx); put(176, remote.eax);
        }
        if ((flags & CONTEXT_CONTROL) === CONTEXT_CONTROL) {
            put(180, remote.ebp); put(184, remote.eip); put(188, 0x1b); put(192, remote.eflags); put(196, remote.esp); put(200, 0x23);
        }
        if ((flags & CONTEXT_SEGMENTS) === CONTEXT_SEGMENTS) { put(140, 0); put(144, 0x3b); put(148, 0x23); put(152, 0x23); }
        return 1;
    };

    exports['SetThreadContext'] = (ctx, mem, args) => {
        const target = foreignThreads.size ? foreignThreads.get(args[0] >>> 0) : undefined;
        if (!target) return original.SetThreadContext!(ctx, mem, args);
        return remoteSetThreadContext(target, args);
    };
    const remoteSetThreadContext = async (target: { pid: number; tid: number }, args: number[]): Promise<number> => {
        const input = args[1] >>> 0;
        const flags = Mem.readUint32(input) ?? 0;
        const get = (offset: number) => (Mem.readUint32(input + offset) ?? 0) >>> 0;
        const partial: Partial<CpuContext> = {};
        if ((flags & CONTEXT_INTEGER) === CONTEXT_INTEGER) {
            Object.assign(partial, { edi: get(156), esi: get(160), ebx: get(164), edx: get(168), ecx: get(172), eax: get(176) });
        }
        if ((flags & CONTEXT_CONTROL) === CONTEXT_CONTROL) {
            Object.assign(partial, { ebp: get(180), eip: get(184), eflags: get(192), esp: get(196) });
        }
        if (target.tid === ATTACH_BREAK_TID) {
            if (attachBreakContext) Object.assign(attachBreakContext, partial);
            return 1;
        }
        const ok = await request(target.pid, { op: 'setContext', tid: target.tid, ctx: partial, flags });
        Logger.verbose(LogCategory.KERNEL32, `SetThreadContext(remote T${target.tid}) eip=0x${(partial.eip ?? 0).toString(16)} ok=${!!ok}`);
        if (!ok) System.getInstance().scheduler.setLastError(ERROR_INVALID_HANDLE);
        return ok ? 1 : 0;
    };

    exports['ReadProcessMemory'] = (ctx, mem, args) => {
        const pid = debuggees.size ? foreignProcessPid(args[0] >>> 0) : null;
        if (pid === null) return original.ReadProcessMemory!(ctx, mem, args);
        return remoteReadProcessMemory(pid, args);
    };
    const remoteReadProcessMemory = async (pid: number, args: number[]): Promise<number> => {
        const base = args[1] >>> 0, buffer = args[2] >>> 0, size = args[3] >>> 0, done = args[4] >>> 0;
        const bytes = await request(pid, { op: 'read', addr: base, size }) as Uint8Array | null;
        const copied = bytes ? Mem.writeBytes(buffer, new Uint8Array(bytes)) : 0;
        if (done) Mem.writeUint32(done, copied);
        if (copied !== size) { System.getInstance().scheduler.setLastError(ERROR_PARTIAL_COPY); return 0; }
        return 1;
    };

    exports['WriteProcessMemory'] = (ctx, mem, args) => {
        const pid = debuggees.size ? foreignProcessPid(args[0] >>> 0) : null;
        if (pid === null) return original.WriteProcessMemory!(ctx, mem, args);
        return remoteWriteProcessMemory(pid, args);
    };
    const remoteWriteProcessMemory = async (pid: number, args: number[]): Promise<number> => {
        const base = args[1] >>> 0, buffer = args[2] >>> 0, size = args[3] >>> 0, done = args[4] >>> 0;
        const source = Mem.readBytes(buffer, size);
        const written = source ? (await request(pid, { op: 'write', addr: base, bytes: new Uint8Array(source) }) as number | null) ?? 0 : 0;
        if (done) Mem.writeUint32(done, written);
        if (written !== size) { System.getInstance().scheduler.setLastError(ERROR_PARTIAL_COPY); return 0; }
        return 1;
    };

}
