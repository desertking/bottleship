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
