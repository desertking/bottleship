import type { InheritedHandleSpec } from '../core/child-process';

export function childSectionLayout(handles: readonly InheritedHandleSpec[] = []) {
    const layout: Array<{ handle: number; access: number; size: number; protect: number }> = [];
    for (const spec of handles) {
        if (spec.kind !== 'section' || spec.size !== spec.bytes.byteLength) return null;
        const { handle, access, size, protect } = spec;
        layout.push({ handle, access, size, protect });
    }
    return layout.sort((a, b) => a.handle - b.handle);
}

export function temporaryChildDirectory(path: string): string | null {
    return /^[a-z]:[\\/](?:temp|tmp)[\\/][^\\/]+(?=[\\/])/i.exec(path)?.[0] ?? null;
}

export function childLaunchValue(value: string, temporaryDirectory: string | null): string {
    if (!temporaryDirectory) return value;
    const pattern = temporaryDirectory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return value.replace(new RegExp(pattern + '(?=[\\\\/"\\s;]|$)', 'gi'), '<child-temp>');
}

export function temporaryChildRoot(directory: string): string {
    return directory.replace(/\//g, '\\').toLowerCase().split('\\').slice(0, 2).join('\\');
}

export function sameTemporaryChildImage(a: string, b: string): boolean {
    const left = temporaryChildDirectory(a);
    const right = temporaryChildDirectory(b);
    if (!left || !right) return false;
    return temporaryChildRoot(left) === temporaryChildRoot(right) &&
        a.slice(left.length).replace(/\//g, '\\').toLowerCase() === b.slice(right.length).replace(/\//g, '\\').toLowerCase();
}

/** The restored child keeps its guest-visible paths while the launcher owns a new extraction. */
export function remapTemporaryChildPath(path: string, fromExecutable: string, toExecutable: string): string {
    if (fromExecutable === toExecutable || !sameTemporaryChildImage(fromExecutable, toExecutable)) return path;
    const from = temporaryChildDirectory(fromExecutable)!;
    const to = temporaryChildDirectory(toExecutable)!;
    const key = path.replace(/\//g, '\\').toLowerCase();
    const prefix = from.replace(/\//g, '\\').toLowerCase();
    return key === prefix || key.startsWith(prefix + '\\') ? to + path.slice(from.length) : path;
}
