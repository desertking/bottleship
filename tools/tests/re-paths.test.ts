import { describe, expect, test } from "bun:test";
import { posix, win32 } from "node:path";
import { hasDotElement, reProjectRoot } from "../re/paths";

describe("RE service project location", () => {
    test("a checkout without dot-leading path elements keeps its in-repo cache", () => {
        expect(reProjectRoot("/src/bottleship", {}, "linux", "/tmp")).toBe(posix.join("/src/bottleship", "tmp", "ghidra_project"));
    });

    test("a worktree under .wt gets a dot-free per-checkout directory", () => {
        const a = reProjectRoot("C:/Projects/bottleship/.wt/one", { LOCALAPPDATA: "C:/Users/u/AppData/Local" }, "win32");
        const b = reProjectRoot("C:/Projects/bottleship/.wt/two", { LOCALAPPDATA: "C:/Users/u/AppData/Local" }, "win32");
        expect(hasDotElement(a, "win32")).toBe(false);
        expect(a.startsWith(win32.join("C:/Users/u/AppData/Local", "bottleship-re"))).toBe(true);
        expect(a).not.toBe(b);
        // Windows paths are case-insensitive: one checkout, one project.
        expect(reProjectRoot("c:/projects/BOTTLESHIP/.wt/one", { LOCALAPPDATA: "C:/Users/u/AppData/Local" }, "win32")).toBe(a);
        const posix = reProjectRoot("/home/u/bottleship/.wt/one", {}, "linux", "/tmp");
        expect(posix.startsWith("/tmp/bottleship-re/")).toBe(true);
        expect(hasDotElement(posix, "linux")).toBe(false);
    });

    test("an explicit BS_RE_PROJECT_ROOT wins", () => {
        expect(reProjectRoot("/x/.wt/y", { BS_RE_PROJECT_ROOT: "/cache/re" }, "linux", "/tmp")).toBe("/cache/re");
    });
});
