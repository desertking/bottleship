/**
 * argv[0] quoting — the command line we hand the guest, and the one we read back
 * from CreateProcess, must agree.
 *
 * Win32 has no argv array: a child gets ONE string, and argv[0] ends at the first
 * space unless it is quoted. An image path with a space that we publish unquoted is
 * therefore mis-split by every guest that parses its own command line — and a
 * launcher that strips its argv[0] to build a child's command line keeps the tail
 * as an argument, permanently. Warcraft III Demo relaunched itself forever on it,
 * accumulating one more "III Demo.exe" per restart.
 *
 * The invariant is a ROUND TRIP: what we build, our own CreateProcess tokenizer
 * must split back into exactly the name and the arguments that went in.
 */

import { describe, expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { System } from "../../src/worker/core/system";
import { buildGuestCommandLine } from "../../src/worker/modules/kernel32/command/command";
import { firstCommandLineToken, stripFirstCommandLineToken } from "../../src/worker/modules/kernel32/process/process";
import { readWideFromGuest } from "../../src/worker/modules/codepage-utils";
import { Shell32 } from "../../src/worker/modules/shell32";

describe("guest command line: argv[0] quoting", () => {
    test("a name with spaces is quoted", () => {
        expect(buildGuestCommandLine("Warcraft III Demo.exe", "")).toBe('"Warcraft III Demo.exe"');
        expect(buildGuestCommandLine("Warcraft III Demo.exe", "-opengl")).toBe('"Warcraft III Demo.exe" -opengl');
    });

    test("a name without spaces is left bare", () => {
        expect(buildGuestCommandLine("war3demo.exe", "")).toBe("war3demo.exe");
        expect(buildGuestCommandLine("war3demo.exe", "-opengl")).toBe("war3demo.exe -opengl");
    });
});

describe("CommandLineToArgvW", () => {
    const cases: Array<[string, string[]]> = [
        ['"C:\\Program Files\\Setup.exe" /EULA', ['C:\\Program Files\\Setup.exe', '/EULA']],
        ['app.exe ""\t"zwei Wörter"   ', ['app.exe', '', 'zwei Wörter']],
        ['  app.exe /EULA', ['', 'app.exe', '/EULA']],
        ['app.exe\rone\rtwo', ['app.exe', 'one\rtwo']],
        [String.raw`app.exe a\"b "C:\a b\\" "x""y"`, ['app.exe', 'a"b', 'C:\\a b\\', 'x"y']],
        ['', ['C:\\app.exe']],
    ];

    for (const [commandLine, expected] of cases) {
        test(JSON.stringify(commandLine), () => {
            const system = System.getInstance();
            const savedProcess = system.process;
            const savedExecutablePath = system.executablePath;
            const mem = new Uint8Array(0x10000);
            const view = new DataView(mem.buffer);
            const input = 0x3000;
            const argc = 0x5000;
            const allocation = 0x7000;
            system.process = { memory: { alloc: () => allocation } } as never;
            system.executablePath = "C:\\app.exe";
            try {
                Mem.bind(() => mem);
                for (let i = 0; i < commandLine.length; i++) {
                    view.setUint16(input + 2 * i, commandLine.charCodeAt(i), true);
                }
                const shell = new Shell32();
                shell.initialize(system.process);
                const argv = shell.exports.CommandLineToArgvW({} as never, mem, [input, argc]) as number;
                expect(argv).toBe(allocation);
                expect(view.getUint32(argc, true)).toBe(expected.length);
                for (const [index, arg] of expected.entries()) {
                    expect(readWideFromGuest(mem, view.getUint32(argv + 4 * index, true))).toBe(arg);
                }
                expect(view.getUint32(argv + 4 * expected.length, true)).toBe(0);
            } finally {
                system.process = savedProcess;
                system.executablePath = savedExecutablePath;
                Mem.bind(() => savedProcess?.getCurrentMemory?.() ?? new Uint8Array(0));
            }
        });
    }
});

describe("guest command line: round trip through the CreateProcess tokenizer", () => {
    const CASES: Array<[name: string, args: string]> = [
        ["war3demo.exe", ""],
        ["war3demo.exe", "-opengl -window"],
        ["Warcraft III Demo.exe", ""],
        ["Warcraft III Demo.exe", "-opengl"],
        ["C:\\Program Files\\Game\\game.exe", "-nocd"],
    ];

    for (const [name, args] of CASES) {
        test(`"${name}" + "${args}"`, () => {
            const line = buildGuestCommandLine(name, args);
            expect(firstCommandLineToken(line)).toBe(name);
            expect(stripFirstCommandLineToken(line)).toBe(args);
        });
    }

    test("the accumulation the bug produced does not survive one round trip", () => {
        // Unquoted, argv[0] stops at "Warcraft" and "III Demo.exe" becomes an argument
        // the launcher then passes on — the growth loop's first step.
        expect(stripFirstCommandLineToken("Warcraft III Demo.exe")).toBe("III Demo.exe");
        expect(stripFirstCommandLineToken(buildGuestCommandLine("Warcraft III Demo.exe", ""))).toBe("");
    });
});
