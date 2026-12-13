/**
 * Per-thread COM apartment state, shared by ole32 (CoInitialize*, OleInitialize) and
 * combase (RoInitialize) — on Windows both are views of the one TLS apartment.
 *
 * Semantics of combase enter_apartment/leave_apartment: the first initialization fixes
 * the thread's model, a matching re-initialization answers S_FALSE and is counted, a
 * different model is RPC_E_CHANGED_MODE and is NOT counted, and the apartment is left
 * when the count returns to zero.
 */

export const S_OK = 0x00000000;
export const S_FALSE = 0x00000001;
export const RPC_E_CHANGED_MODE = 0x80010106;
export const CO_E_NOTINITIALIZED = 0x800401f0;

export const COINIT_MULTITHREADED = 0x0;
export const COINIT_APARTMENTTHREADED = 0x2;

export type ApartmentModel = "sta" | "mta";
type ApartmentKind = "mainSta" | "secondarySta" | "mta";

interface ThreadApartment {
    kind: ApartmentKind;
    inits: number;
    oleInits: number;
}

export type ApartmentRow = [threadId: number, kind: ApartmentKind | "sta", inits: number, oleInits: number];

const APTTYPE_CURRENT = -1;
const APTTYPE_STA = 0;
const APTTYPE_MTA = 1;
const APTTYPE_MAINSTA = 3;
const APTTYPEQUALIFIER_NONE = 0;
const APTTYPEQUALIFIER_IMPLICIT_MTA = 1;

export class ComApartments {
    private threads = new Map<number, ThreadApartment>();
    private mta: object | undefined;

    static modelFromCoInit(dwCoInit: number): ApartmentModel {
        return (dwCoInit & COINIT_APARTMENTTHREADED) ? "sta" : "mta";
    }

    enter(threadId: number, model: ApartmentModel): number {
        const apt = this.threads.get(threadId);
        if (!apt) {
            this.threads.set(threadId, { kind: model === "mta" ? "mta" : this.newStaKind(), inits: 1, oleInits: 0 });
            if (model === "mta") this.mta ??= {};
            return S_OK;
        }
        if (this.model(threadId) !== model) return RPC_E_CHANGED_MODE;
        apt.inits++;
        return S_FALSE;
    }

    /** CoUninitialize: a call on an uninitialized thread is ignored. */
    leave(threadId: number): void {
        const apt = this.threads.get(threadId);
        if (!apt) return;
        if (--apt.inits <= 0) this.leaveThread(threadId);
    }

    /** OleInitialize: S_FALSE reports a repeated OLE initialization, not a repeated COM one. */
    enterOle(threadId: number): number {
        const hr = this.enter(threadId, "sta");
        if ((hr >>> 0) & 0x80000000) return hr;
        const apt = this.threads.get(threadId)!;
        return apt.oleInits++ === 0 ? S_OK : S_FALSE;
    }

    /** OleUninitialize without a matching OleInitialize leaves COM alone too. */
    leaveOle(threadId: number): void {
        const apt = this.threads.get(threadId);
        if (!apt || apt.oleInits === 0) return;
        apt.oleInits--;
        this.leave(threadId);
    }

    /** An STA identity changes when its thread leaves and enters COM again. */
    identity(threadId: number): object | undefined {
        const apt = this.threads.get(threadId);
        return apt && apt.kind !== "mta" ? apt : this.mta;
    }

    leaveThread(threadId: number): void {
        const wasMta = this.threads.get(threadId)?.kind === "mta";
        this.threads.delete(threadId);
        if (wasMta && !this.hasMta()) this.mta = undefined;
    }

    model(threadId: number): ApartmentModel | undefined {
        const apt = this.threads.get(threadId);
        if (apt) return apt.kind === "mta" ? "mta" : "sta";
    }

    describe(threadId: number): { type: number; qualifier: number; hr: number } {
        switch (this.threads.get(threadId)?.kind) {
            case "mainSta": return { type: APTTYPE_MAINSTA, qualifier: APTTYPEQUALIFIER_NONE, hr: S_OK };
            case "secondarySta": return { type: APTTYPE_STA, qualifier: APTTYPEQUALIFIER_NONE, hr: S_OK };
            case "mta": return { type: APTTYPE_MTA, qualifier: APTTYPEQUALIFIER_NONE, hr: S_OK };
        }
        if (this.hasMta()) return { type: APTTYPE_MTA, qualifier: APTTYPEQUALIFIER_IMPLICIT_MTA, hr: S_OK };
        return { type: APTTYPE_CURRENT, qualifier: APTTYPEQUALIFIER_NONE, hr: CO_E_NOTINITIALIZED };
    }

    isOleInitialized(threadId: number): boolean {
        return (this.threads.get(threadId)?.oleInits ?? 0) > 0;
    }

    /** Nested initialization and every other initialized apartment still own COM state. */
    hasApartments(): boolean { return this.threads.size !== 0; }

    /** Any thread in the MTA — which is what lets an uninitialized thread use it implicitly. */
    hasMta(): boolean {
        for (const apt of this.threads.values()) if (apt.kind === "mta") return true;
        return false;
    }

    private newStaKind(): ApartmentKind {
        for (const apt of this.threads.values()) if (apt.kind === "mainSta") return "secondarySta";
        return "mainSta";
    }

    reset(): void {
        this.threads.clear();
        this.mta = undefined;
    }

    captureState(): ApartmentRow[] {
        return [...this.threads].map(([threadId, a]) => [threadId, a.kind, a.inits, a.oleInits]);
    }

    restoreState(rows: readonly ApartmentRow[]): void {
        this.threads.clear();
        for (const [threadId, savedKind, inits, oleInits] of rows) {
            // Older states recorded each STA as "sta", in initialization order.
            const kind = savedKind === "sta" ? this.newStaKind() : savedKind;
            this.threads.set(threadId, { kind, inits, oleInits });
        }
        this.mta = this.hasMta() ? {} : undefined;
    }
}

/** The process's apartments. One instance because ole32 and combase must agree. */
// @participant(ole32)
export const comApartments = new ComApartments();
