import { afterEach, expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { readExternalManifest, resolveProcessSxSDlls } from "../../src/worker/modules/kernel32/process/actctx";

const system = System.getInstance() as any;
const saved = { process: system.process, fileSystem: system.fileSystem };
afterEach(() => { system.process = saved.process; system.fileSystem = saved.fileSystem; });

function install(files: Record<string, string>) {
    const opened: string[] = [];
    system.process = { moduleRegistry: { getByBase: (base: number) => (base === 0x400000 ? { path: "C:\\Game.exe" } : undefined) } };
    system.fileSystem = {
        open: async (path: string) => { opened.push(path); return path in files ? { path } : null; },
        getFileSize: (path: string) => files[path]?.length ?? 0,
        read: async (h: { path: string }) => new TextEncoder().encode(files[h.path]),
    };
    return opened;
}

test("the manifest beside the executable is read when the image embeds none", async () => {
    const xml = '\uFEFF<assembly><dependency><dependentAssembly><assemblyIdentity name="Microsoft.VC80.CRT"/></dependentAssembly></dependency></assembly>';
    const opened = install({ "C:/Game.exe.manifest": xml });
    expect(await readExternalManifest(0x400000)).toBe(xml.slice(1));
    expect(opened).toEqual(["C:/Game.exe.manifest"]);
});

test("no file, or an unknown module, gives no manifest", async () => {
    install({});
    expect(await readExternalManifest(0x400000)).toBeUndefined();
    expect(await readExternalManifest(0x10000000)).toBeUndefined();
});


test("publisher policy binds imports to the matching installed assembly", async () => {
    const root = "C:\\Windows\\WinSxS";
    const version = "9.0.30729.6161";
    const id = 'name="Microsoft.VC90.CRT" publicKeyToken="1fc8b3b9a1e18e3b" processorArchitecture="x86" type="win32"';
    const assembly = `${root}\\x86_microsoft.vc90.crt_1fc8b3b9a1e18e3b_${version}_none_test`;
    const policy = `${root}\\Policies\\x86_policy.9.0.microsoft.vc90.crt_1fc8b3b9a1e18e3b_test`;
    const manifest = `${assembly}\\assembly.manifest`;
    const policyFile = `${policy}\\${version}.policy`;
    const dll = `${assembly}\\msvcp90.dll`;
    const unrelated = `${assembly}\\unrelated.dll`;
    const appManifest = "C:/Game.exe.manifest";
    const files = {
        [appManifest]: `<assembly><dependentAssembly><assemblyIdentity ${id} version="9.0.21022.8"/></dependentAssembly></assembly>`,
        [manifest]: `<assembly><assemblyIdentity ${id} version="${version}"/><file name="msvcp90.dll"/></assembly>`,
        [policyFile]: `<assembly><dependentAssembly><assemblyIdentity ${id}/><bindingRedirect oldVersion="9.0.20718.0-9.0.21022.8" newVersion="${version}"/></dependentAssembly></assembly>`,
    };
    install(files);
    system.process.moduleRegistry.resolvePeModuleBase = (base: number) => base;
    const entries = (paths: string[], kind: 'dir' | 'file') => paths.map(path => ({
        name: path.split("\\").at(-1),
        path, kind, size: files[path as keyof typeof files]?.length ?? 0,
    }));
    system.fileSystem.listDirectory = (path: string) => {
        if (path === root) return entries([assembly], 'dir');
        if (path === `${root}\\Policies`) return entries([policy], 'dir');
        if (path === policy) return entries([policyFile], 'file');
        if (path === assembly) return entries([manifest, dll, unrelated], 'file');
        return [];
    };
    system.fileSystem.statEntry = (path: string) => entries([path], 'file')[0];
    const memory = new Uint8Array(0x401000);
    expect(await resolveProcessSxSDlls(memory, 0x400000)).toEqual(new Map([["msvcp90.dll", dll]]));
    files[policyFile] = '';
    expect((await resolveProcessSxSDlls(memory, 0x400000)).size).toBe(0);
});
