import { createChildVfsClient } from '../../../src/worker/core/child-vfs';
import { remapTemporaryChildPath } from '../../../src/worker/savestate/child-image-path';

self.onmessage = async (event: MessageEvent) => {
    try {
        const { buffer, restored } = event.data;
        const vfs = createChildVfsClient(buffer, request => self.postMessage({ type: 'io', request }), 'C:\\',
            restored && ((path, direction) => direction === 'toParent'
                ? remapTemporaryChildPath(path, restored.saved, restored.boot)
                : remapTemporaryChildPath(path, restored.boot, restored.saved)));
        if (restored) {
            const handle = vfs.rehydrateSavestateHandle({
                kind: 'file', path: restored.saved, access: 0x80000000, source: 'rom', position: 2,
            });
            const bytes = vfs.readSync(handle, 2);
            const position = vfs.tell(handle);
            const reopened = await vfs.open(restored.saved, 0x80000000, 3);
            const sibling = vfs.fileExists(restored.saved.replace('OLD', 'OLD-more'));
            self.postMessage({ type: 'done', bytes: [...bytes], position, path: handle.path,
                reopened: reopened?.path, sibling });
            return;
        }
        const opened = vfs.open('helper.exe', 0x80000000, 3);
        const isPromise = opened instanceof Promise;
        const file = (await opened)!;
        const bytes = vfs.readSync(file, 140_000)!;
        const duplicate = vfs.duplicateHandle(file, 42);
        const target = new Uint8Array(12);
        target.fill(0xee);
        const read = await vfs.readInto(duplicate, target, 2, 8);
        self.postMessage({ type: 'done', isPromise, size: bytes.length,
            mismatch: bytes.findIndex((byte, index) => byte !== (index & 255)),
            position: file.position, duplicatePosition: duplicate.position,
            read, target: Array.from(target), cwd: vfs.currentDir });
    } catch (error) {
        self.postMessage({ type: 'failed', error: String(error) });
    }
};
