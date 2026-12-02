import { deflate } from './chunk-store';

const scope = self as unknown as {
    onmessage: (event: MessageEvent<Uint8Array[]>) => void;
    postMessage(data: Uint8Array[] | { error: string }, transfer?: Transferable[]): void;
};

scope.onmessage = async event => {
    try {
        const compressed = await Promise.all(event.data.map(bytes => deflate(bytes)));
        scope.postMessage(compressed, compressed.map(bytes => bytes.buffer as ArrayBuffer));
    } catch (error) {
        scope.postMessage({ error: String(error) });
    }
};
