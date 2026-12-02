import type { Process } from "../core/process";
import { Mem } from "../core/memory/mem-accessor";
import { writeGuestCode } from "../core/memory/guest-code";
import type { ThunkImplementation } from "../core/thunking/thunk-dispatcher";

const InvalidParameter = 2;
const OutOfMemory = 3;
const GenericError = 1;
const readSize = 64 * 1024;
const maxStreamSize = 64 * 1024 * 1024;

interface EncodedImage {
    chunks: Uint8Array[];
    out: number;
}

export function createImageStreamLoader(
    process: Process,
    decode: (image: EncodedImage) => Promise<number>,
): ThunkImplementation {
    const jobs = new Map<number, EncodedImage>();
    const internalModule = "__gdiplus_stream";
    const internalExport = "Decode";
    let decoderEntry = 0;

    return (ctx, _mem, [stream, out]) => {
        stream >>>= 0;
        out >>>= 0;
        if (!stream || !out || !Mem.writeUint32(out, 0)) return InvalidParameter;
        const table = Mem.readUint32(stream);
        const read = table ? Mem.readUint32(table + 3 * 4) : 0;
        const seek = table ? Mem.readUint32(table + 5 * 4) : 0;
        const manager = process.dispatcher.callbackManager;
        if (!read || !seek || !manager) return InvalidParameter;

        let scratch: number;
        try {
            if (!decoderEntry) {
                const stub = process.thunkGenerator.allocateOneStub(internalModule, internalExport, 1, "stdcall", 4);
                if (!writeGuestCode(process.getCurrentMemory(), stub.code, stub.address)) return OutOfMemory;
                process.dispatcher.register(internalModule, internalExport, (_ctx, _mem, [id]) => {
                    const image = jobs.get(id);
                    jobs.delete(id);
                    return image ? decode(image) : InvalidParameter;
                });
                // The async thunk returns to executable code before the normal
                // callback return stub completes the outer GDI+ call.
                const code = Uint8Array.of(
                    0xff, 0x74, 0x24, 0x04, // push dword ptr [esp+4]
                    0xb8, 0, 0, 0, 0,      // mov eax, decoder
                    0xff, 0xd0,            // call eax
                    0xc2, 0x04, 0x00,      // ret 4
                );
                new DataView(code.buffer).setUint32(5, stub.address, true);
                const entry = process.memory.alloc(code.length, "THUNK_CODE", "rx");
                if (!entry || !writeGuestCode(process.getCurrentMemory(), code, entry)) return OutOfMemory;
                decoderEntry = entry;
            }
            scratch = process.memory.alloc(readSize + 4, "THUNK_DATA");
        } catch {
            return OutOfMemory;
        }
        if (!scratch) return OutOfMemory;

        const name = "GdipLoadImageFromStream";
        const frame = manager.saveSuspendedThunkContext(ctx, 8, name);
        const finish = (status: number) => {
            process.memory.free(scratch);
            return status;
        };
        if (!frame) return finish(GenericError);

        const transferred = scratch + readSize;
        const chunks: Uint8Array[] = [];
        let total = 0;
        const invoke = (address: number, args: number[], done: (value: number) => number | null): number => {
            try {
                return manager.invokeCallback(address, args, args.length * 4, done, false, name, frame).callbackId;
            } catch {
                return 0;
            }
        };
        const readNext = (): number => {
            Mem.writeUint32(transferred, 0);
            return invoke(read, [stream, scratch, readSize, transferred], hr => {
                const count = Mem.readUint32(transferred) ?? 0;
                if ((hr | 0) < 0 || count > readSize) return finish(GenericError);
                total += count;
                if (total > maxStreamSize) return finish(OutOfMemory);
                if (count) {
                    const data = Mem.readBytes(scratch, count);
                    if (!data || data.length !== count) return finish(GenericError);
                    chunks.push(data.slice());
                }
                if (count === readSize && hr === 0) return readNext() ? null : finish(GenericError);

                // Run decoding in a normal async thunk so the guest sleeps on its
                // owning thread while the browser decodes the stream.
                jobs.set(frame, { chunks, out });
                const id = invoke(decoderEntry, [frame], status => status);
                if (!id) jobs.delete(frame);
                process.memory.free(scratch);
                return id ? null : GenericError;
            });
        };
        const id = invoke(seek, [stream, 0, 0, 0, 0], hr =>
            (hr | 0) >= 0 && readNext() ? null : finish(GenericError));
        if (!id) {
            manager.abandonSuspendedFrame(frame);
            return finish(GenericError);
        }
        return { value: 0, stackCleanup: 8, suspendedForCallback: true, callbackId: id };
    };
}
