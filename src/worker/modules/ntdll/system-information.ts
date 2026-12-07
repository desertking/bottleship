import type { ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { System } from '../../core/system';
import { Mem } from '../../core/memory/mem-accessor';

const STATUS_NOT_IMPLEMENTED = 0xC0000002, STATUS_INFO_LENGTH_MISMATCH = 0xC0000004;
const STATUS_ACCESS_VIOLATION = 0xC0000005;
const SystemKernelDebuggerInformation = 35;
const KERNEL_DEBUGGER_INFORMATION_SIZE = 2;

function writable(system: System, memoryLength: number, ptr: number, size: number): boolean {
    return ptr > 0 && ptr + size <= memoryLength
        && (!system.process?.addressSpace || system.process.addressSpace.validateRange(ptr, size, 'w'));
}

export const querySystemInformation: ThunkImplementation = (_ctx, mem, args): number => {
    const infoClass = args[0] >>> 0, out = args[1] >>> 0, length = args[2] >>> 0, returnLength = args[3] >>> 0;
    if (infoClass !== SystemKernelDebuggerInformation) return STATUS_NOT_IMPLEMENTED;
    const system = System.getInstance();
    if (length < KERNEL_DEBUGGER_INFORMATION_SIZE) {
        if (returnLength && writable(system, mem.length, returnLength, 4)) Mem.writeUint32(returnLength, KERNEL_DEBUGGER_INFORMATION_SIZE);
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    if (!writable(system, mem.length, out, KERNEL_DEBUGGER_INFORMATION_SIZE)
        || (returnLength && !writable(system, mem.length, returnLength, 4))) return STATUS_ACCESS_VIOLATION;
    if (!Mem.writeUint8(out, 0) || !Mem.writeUint8(out + 1, 1)) return STATUS_ACCESS_VIOLATION;
    if (returnLength && !Mem.writeUint32(returnLength, KERNEL_DEBUGGER_INFORMATION_SIZE)) return STATUS_ACCESS_VIOLATION;
    return 0;
};
