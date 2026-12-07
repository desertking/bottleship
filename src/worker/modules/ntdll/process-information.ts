import type { ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { System } from '../../core/system';
import { Mem } from '../../core/memory/mem-accessor';
import { getProcessIdentity } from '../../core/process-identity';
import { getVirtualProcessManager, VIRTUAL_CURRENT_PROCESS_ID } from '../kernel32/process/virtual-process-manager';

const CURRENT_PROCESS = 0xFFFFFFFF;
const STATUS_INVALID_INFO_CLASS = 0xC0000003, STATUS_INFO_LENGTH_MISMATCH = 0xC0000004;
const STATUS_ACCESS_VIOLATION = 0xC0000005, STATUS_INVALID_HANDLE = 0xC0000008;
const STATUS_PORT_NOT_SET = 0xC0000353;

const ProcessBasicInformation = 0;
const ProcessDebugPort = 7;
const ProcessWow64Information = 26;
const ProcessBreakOnTermination = 29;
const ProcessDebugObjectHandle = 30;
const ProcessDebugFlags = 31;

const CLASS_SIZE: Readonly<Record<number, number>> = {
    [ProcessBasicInformation]: 24,
    [ProcessDebugPort]: 4,
    [ProcessWow64Information]: 4,
    [ProcessBreakOnTermination]: 4,
    [ProcessDebugObjectHandle]: 4,
    [ProcessDebugFlags]: 4,
};

function writable(system: System, memoryLength: number, ptr: number, size: number): boolean {
    return ptr > 0 && ptr + size <= memoryLength
        && (!system.process?.addressSpace || system.process.addressSpace.validateRange(ptr, size, 'w'));
}

function processIdFor(handle: number): number | null {
    if (handle === CURRENT_PROCESS) return VIRTUAL_CURRENT_PROCESS_ID;
    return getVirtualProcessManager().getProcessIdByHandle(handle);
}

export const queryProcessInformation: ThunkImplementation = (_ctx, mem, args): number => {
    const handle = args[0] >>> 0, infoClass = args[1] >>> 0;
    const out = args[2] >>> 0, length = args[3] >>> 0, returnLength = args[4] >>> 0;
    const size = CLASS_SIZE[infoClass];
    if (size === undefined) return STATUS_INVALID_INFO_CLASS;
    const system = System.getInstance();
    if (length !== size) {
        if (returnLength && writable(system, mem.length, returnLength, 4)) Mem.writeUint32(returnLength, size);
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    if (!writable(system, mem.length, out, size)
        || (returnLength && !writable(system, mem.length, returnLength, 4))) return STATUS_ACCESS_VIOLATION;
    const pid = processIdFor(handle);
    if (pid === null) return STATUS_INVALID_HANDLE;
    const own = pid === VIRTUAL_CURRENT_PROCESS_ID;
    let status = 0;
    switch (infoClass) {
        case ProcessBasicInformation: {
            const peb = own ? (system.scheduler?.tebManager?.getPebAddress() ?? 0) : 0;
            const parent = own ? getProcessIdentity().parentPid : VIRTUAL_CURRENT_PROCESS_ID;
            if (!Mem.writeUint32(out, 0x103)
                || !Mem.writeUint32(out + 4, peb)
                || !Mem.writeUint32(out + 8, 1)
                || !Mem.writeUint32(out + 12, 8)
                || !Mem.writeUint32(out + 16, pid)
                || !Mem.writeUint32(out + 20, parent >>> 0)) return STATUS_ACCESS_VIOLATION;
            break;
        }
        case ProcessDebugFlags:
            if (!Mem.writeUint32(out, 1)) return STATUS_ACCESS_VIOLATION;
            break;
        case ProcessDebugObjectHandle:
            if (!Mem.writeUint32(out, 0)) return STATUS_ACCESS_VIOLATION;
            status = STATUS_PORT_NOT_SET;
            break;
        default:
            if (!Mem.writeUint32(out, 0)) return STATUS_ACCESS_VIOLATION;
    }
    if (returnLength && !Mem.writeUint32(returnLength, size)) return STATUS_ACCESS_VIOLATION;
    return status;
};
