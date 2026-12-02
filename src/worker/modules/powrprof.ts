import { GUEST_NUMBER_OF_PROCESSORS } from "../core/guest-cpu-identity";
import { isValidUserAddress } from "../core/memory/address-guard";
import { Mem } from "../core/memory/mem-accessor";
import type { IModule } from "../core/module";
import type { Process } from "../core/process";
import type { ThunkImplementation } from "../core/thunking/thunk-dispatcher";

const PROCESSOR_INFORMATION = 11;
const PROCESSOR_POWER_INFORMATION_SIZE = 24;
const VIRTUAL_PROCESSOR_MHZ = 1000;
const STATUS_ACCESS_VIOLATION = 0xc0000005;
const STATUS_INVALID_PARAMETER = 0xc000000d;
const STATUS_NOT_IMPLEMENTED = 0xc0000002;
const STATUS_BUFFER_TOO_SMALL = 0xc0000023;

const callNtPowerInformation: ThunkImplementation = (_ctx, mem, args) => {
    const [level, input, inputLength, output, outputLength] = args;
    if (level !== PROCESSOR_INFORMATION) return STATUS_NOT_IMPLEMENTED;
    if (input || inputLength || !output || !outputLength) return STATUS_INVALID_PARAMETER;

    const size = GUEST_NUMBER_OF_PROCESSORS * PROCESSOR_POWER_INFORMATION_SIZE;
    if ((outputLength >>> 0) < size) return STATUS_BUFFER_TOO_SMALL;
    const dest = output >>> 0;
    if (!isValidUserAddress(mem, dest, size, "rw")) return STATUS_ACCESS_VIOLATION;

    const buffer = new Uint8Array(size);
    const view = new DataView(buffer.buffer);
    for (let cpu = 0; cpu < GUEST_NUMBER_OF_PROCESSORS; cpu++) {
        const offset = cpu * PROCESSOR_POWER_INFORMATION_SIZE;
        view.setUint32(offset, cpu, true);
        view.setUint32(offset + 4, VIRTUAL_PROCESSOR_MHZ, true); // MaxMhz
        view.setUint32(offset + 8, VIRTUAL_PROCESSOR_MHZ, true); // CurrentMhz
        view.setUint32(offset + 12, VIRTUAL_PROCESSOR_MHZ, true); // MhzLimit
        // The guest CPU has no frequency scaling or idle-state management.
    }
    return Mem.writeBytes(dest, buffer) === size ? 0 : STATUS_ACCESS_VIOLATION;
};

export class Powrprof implements IModule {
    name = "powrprof";
    exports = { CallNtPowerInformation: callNtPowerInformation };

    initialize(_process: Process): void {}
}
