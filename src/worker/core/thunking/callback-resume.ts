export interface CallbackResume {
    kind: string;
    data: Record<string, number | boolean>;
}

type ResumeFactory = (data: Record<string, number | boolean>) => (callbackReturnValue: number) => number | null;

// @transient(handlers are registered at module initialisation, the same in every session)
const kinds = new Map<string, ResumeFactory>();

export function registerCallbackResume(kind: string, make: ResumeFactory): void {
    kinds.set(kind, make);
}

export function callbackResumeFor(r: CallbackResume): ((callbackReturnValue: number) => number | null) | null {
    const make = kinds.get(r.kind);
    return make ? make(r.data) : null;
}

export function dispatchFrameSavestates(): boolean {
    return (globalThis as { __savestateDispatchFrame?: boolean }).__savestateDispatchFrame === true;
}
