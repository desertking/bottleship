/**
 * Where the RE service keeps its Ghidra projects. Ghidra refuses a project path with an
 * element starting with '.', and every agent worktree lives under `.wt/`, so a checkout
 * whose in-repo default has such an element gets a per-checkout directory outside it
 * instead: under %LOCALAPPDATA% on Windows, the system temp directory elsewhere, keyed by
 * a hash of the checkout root so two worktrees never share (or lock) one project.
 */
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { posix, win32 } from "node:path";

export function hasDotElement(path: string, platform: string = process.platform): boolean {
    const paths = platform === "win32" ? win32 : posix;
    return paths.resolve(path).split(paths.sep).some(part => part.startsWith("."));
}

export function reProjectRoot(
    repo: string,
    env: Record<string, string | undefined> = process.env,
    platform: string = process.platform,
    systemTemp: string = tmpdir(),
): string {
    if (env.BS_RE_PROJECT_ROOT) return env.BS_RE_PROJECT_ROOT;
    const paths = platform === "win32" ? win32 : posix;
    const inRepo = paths.join(repo, "tmp", "ghidra_project");
    if (!hasDotElement(inRepo, platform)) return inRepo;
    const root = paths.resolve(repo);
    const key = createHash("sha256").update(platform === "win32" ? root.toLowerCase() : root).digest("hex").slice(0, 12);
    const base = (platform === "win32" ? env.LOCALAPPDATA : undefined) ?? systemTemp;
    return paths.join(base, "bottleship-re", key, "ghidra_project");
}
