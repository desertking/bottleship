import { expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { RootNetworkNamespace } from "../../src/worker/core/network-namespace";
import { LanNetwork } from "../../src/worker/net/lan-network";
import { createWsaActorTable } from "../../src/worker/modules/wsa-actor-table";
import { makeNetworkSelect, makeNetworkSocketExports } from "../../src/worker/modules/wsa-network-api";
import { ipv4Address, WSA, WsaSocketTable } from "../../src/worker/modules/wsa-network";

test("actor recvfrom polls without RPC and observes immediate loopback, errors and mode changes", async () => {
    const network = new LanNetwork();
    const root = new RootNetworkNamespace(network, 16);
    const boot = root.socketActorClient();
    const table = createWsaActorTable(network, boot);
    const rootSockets = new WsaSocketTable(network);
    const postMessage = boot.port.postMessage.bind(boot.port);
    let requests = 0;
    boot.port.postMessage = ((...args: Parameters<typeof postMessage>) => {
        requests++;
        return postMessage(...args);
    }) as typeof postMessage;
    const mem = new Uint8Array(0x4000), view = new DataView(mem.buffer), frame = {} as never;
    const oldMem = Object.getOwnPropertyDescriptors(Mem);
    Mem.bind(() => mem);
    let error = 0;
    const setError = (value: number) => { error = value; };
    const api = makeNetworkSocketExports(table, setError, { started: true }, () => 0);
    const select = makeNetworkSelect(table, setError);
    try {
        const receiver = table.socket(2), sender = table.socket(2);
        const addr = ipv4Address(Uint8Array.of(127, 0, 0, 2), 6120);
        const src = ipv4Address(Uint8Array.of(127, 0, 0, 3), 6121);
        table.bind(receiver, addr);
        table.bind(sender, src);
        const args = [receiver, 0x1000, 16, 0, 0x1100, 0x1120];
        const recv = (flags = 0) => api.recvfrom!(frame, mem, [receiver, args[1], args[2], flags, args[4], args[5]]);
        const fionbio = (enabled: boolean, socket = receiver) => {
            view.setUint32(0x1200, +enabled, true);
            expect(api.ioctlsocket!(frame, mem, [socket, 0x8004667e, 0x1200])).toBe(0);
        };
        view.setUint32(0x1120, 16, true);
        fionbio(true);
        mem.fill(0xa5, 0x1000, 0x1110);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.EWOULDBLOCK);
        const before = requests;
        expect(recv(2)).toBe(-1);
        expect(error).toBe(WSA.EWOULDBLOCK);
        expect(requests).toBe(before);
        expect(mem[0x1000]).toBe(0xa5);
        expect(mem[0x1100]).toBe(0xa5);
        view.setUint32(0x1120, 15, true);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.EFAULT);
        view.setUint32(0x1120, 16, true);

        table.send(sender, new Uint8Array(), addr);
        table.send(sender, Uint8Array.of(7, 8), addr);
        expect(recv(2)).toBe(0);
        expect(recv()).toBe(0);
        expect(recv()).toBe(2);
        expect([...mem.subarray(0x1000, 0x1002)]).toEqual([7, 8]);
        expect([...mem.subarray(0x1104, 0x1108)]).toEqual([127, 0, 0, 3]);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.EWOULDBLOCK);

        const fdSet = 0x1210, timeVal = 0x1220;
        const initSet = () => {
            view.setUint32(fdSet, 1, true);
            view.setUint32(fdSet + 4, receiver, true);
        };
        initSet();
        expect(select(frame, mem, [0, fdSet, 0, 0, timeVal])).toBe(0);
        expect(view.getUint32(fdSet, true)).toBe(0);
        initSet();
        view.setUint32(timeVal + 4, 2000, true);
        const timeout = select(frame, mem, [0, fdSet, 0, 0, timeVal]);
        expect(timeout).toBeInstanceOf(Promise);
        expect(await timeout).toMatchObject({ value: 0, deferredWrites: [{ address: fdSet, value: 0, size: 4 }] });
        initSet();
        const ready = select(frame, mem, [0, fdSet, 0, 0, 0]);
        expect(ready).toBeInstanceOf(Promise);
        table.send(sender, Uint8Array.of(3), addr);
        expect(await ready).toMatchObject({ value: 1 });
        expect(recv()).toBe(1);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.EWOULDBLOCK);

        const rootSender = rootSockets.socket(2);
        rootSockets.bind(rootSender, ipv4Address(Uint8Array.of(127, 0, 0, 4), 6122));
        rootSockets.send(rootSender, Uint8Array.of(5), addr);
        await root.barrier();
        expect(recv()).toBe(1);
        expect(mem[0x1000]).toBe(5);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.EWOULDBLOCK);

        const alias = table.duplicate(receiver, boot.pid);
        table.importDuplicate(alias);
        expect(recv()).toBe(-1);
        fionbio(false, alias);
        const pending = recv();
        expect(pending).toBeInstanceOf(Promise);
        table.send(sender, Uint8Array.of(4), addr);
        expect(await pending).toMatchObject({ value: 1 });
        fionbio(true);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.EWOULDBLOCK);
        table.shutdown(alias, 0);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.ESHUTDOWN);
        table.closesocket(receiver);
        expect(recv()).toBe(-1);
        expect(error).toBe(WSA.ENOTSOCK);
    } finally {
        Object.defineProperties(Mem, oldMem);
        table.reset();
        rootSockets.reset();
        await root.close();
    }
}, 15000);
