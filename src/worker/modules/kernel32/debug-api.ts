import type { ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { System } from '../../core/system';
import { Mem } from '../../core/memory/mem-accessor';
import { Logger, LogCategory } from '../../core/logger';
import { getVirtualProcessManager } from './process/virtual-process-manager';

const INFINITE = 0xFFFFFFFF;
const ERROR_INVALID_PARAMETER = 87, ERROR_SEM_TIMEOUT = 121;
const EXCEPTION_DEBUG_EVENT = 1, CREATE_PROCESS_DEBUG_EVENT = 3;
const EXCEPTION_BREAKPOINT = 0x80000003;
const DEBUG_EVENT_SIZE = 96;

interface PendingDebugEvent { code: number; pid: number; tid: number; fill(out: number): void; }

// @transient(debugger stub of a helper process: no savestate covers child processes)
const pending: PendingDebugEvent[] = [];
// @transient(debugger stub of a helper process: no savestate covers child processes)
const attached = new Set<number>();

function write(out: number, words: number[]): void {
    for (let i = 0; i < words.length; i++) Mem.writeUint32(out + i * 4, words[i]! >>> 0);
}

export function registerDebugApiExports(exports: Record<string, ThunkImplementation>): void {
    exports['DebugActiveProcess'] = (_ctx, _mem, args) => {
        const pid = args[0] >>> 0;
        const process = getVirtualProcessManager().openProcessById(pid);
        if (!process || attached.has(pid)) {
            System.getInstance().scheduler.setLastError(ERROR_INVALID_PARAMETER);
            return 0;
        }
        attached.add(pid);
        Logger.log(LogCategory.KERNEL32, `DebugActiveProcess(${pid}) -> attached without debug events after the attach sequence`);
        pending.push({ code: CREATE_PROCESS_DEBUG_EVENT, pid, tid: 1, fill: out => write(out + 12, [0, process, 0, 0x400000, 0, 0, 0, 0, 0, 0]) });
        pending.push({ code: EXCEPTION_DEBUG_EVENT, pid, tid: 1, fill: out => write(out + 12, [EXCEPTION_BREAKPOINT, 0, 0, 0, 0, ...new Array(15).fill(0), 1]) });
        return 1;
    };

    exports['WaitForDebugEvent'] = async (_ctx, _mem, args) => {
        const out = args[0] >>> 0, timeout = args[1] >>> 0;
        const next = pending.shift();
        if (next) {
            if (!out) return 0;
            for (let i = 0; i < DEBUG_EVENT_SIZE; i += 4) Mem.writeUint32(out + i, 0);
            write(out, [next.code, next.pid, next.tid]);
            next.fill(out);
            Logger.log(LogCategory.KERNEL32, `WaitForDebugEvent -> event ${next.code} for process ${next.pid}`);
            return 1;
        }
        if (timeout === INFINITE) return new Promise<number>(() => undefined);
        if (timeout) await new Promise(resolve => setTimeout(resolve, Math.min(timeout, 0x7fffffff)));
        System.getInstance().scheduler.setLastError(ERROR_SEM_TIMEOUT);
        return 0;
    };

    exports['ContinueDebugEvent'] = () => 1;
    exports['DebugActiveProcessStop'] = (_ctx, _mem, args) => {
        attached.delete(args[0] >>> 0);
        return 1;
    };
    exports['DebugSetProcessKillOnExit'] = () => 1;
}
