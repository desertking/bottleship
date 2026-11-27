/** @transient(callbacks a load queues for the moment the guest resumes; drained by runResumeHooks, never carried) */
const pending: Array<() => void> = [];

export function onRestoredResume(fn: () => void): void {
    pending.push(fn);
}

export function runResumeHooks(): number {
    const list = pending.splice(0);
    for (const fn of list) fn();
    return list.length;
}
