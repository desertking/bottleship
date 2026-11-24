/**
 * Opt-in Pointer Lock on a plain left click, for games that steer by relative mouse motion
 * without telling the runtime (no hidden cursor, clip, capture or warp). Enabled per game by
 * `data-bs-pointer-lock="click"` on the page's html element. The guest-driven path stays in
 * charge whenever the guest asks for relative input itself.
 */
export interface PlayerMouseCapture {
    request(canvas: HTMLCanvasElement, event: PointerEvent): void;
    owns(canvas: HTMLCanvasElement | null): boolean;
    update(canvas: HTMLCanvasElement, guestWantsLock: boolean): void;
    reset(): void;
}

export function createPlayerMouseCapture(opts: { isPlaying: () => boolean; isHostHeld: () => boolean }): PlayerMouseCapture {
    let requestedCanvas: HTMLCanvasElement | null = null;
    const enabled = () => document.documentElement.dataset.bsPointerLock === "click" && opts.isPlaying() && !opts.isHostHeld();
    const reset = () => { requestedCanvas = null; };
    return {
        request(canvas, event) {
            if (!enabled() || !event.isTrusted || event.pointerType !== "mouse" || event.button !== 0
                || document.pointerLockElement || !canvas.requestPointerLock) return;
            canvas.focus({ preventScroll: true });
            requestedCanvas = canvas;
            const onFailure = () => {
                if (requestedCanvas === canvas && document.pointerLockElement !== canvas) reset();
            };
            try {
                Promise.resolve(canvas.requestPointerLock()).catch(onFailure);
            } catch {
                onFailure();
            }
        },
        owns(canvas) {
            return !!canvas && enabled() && requestedCanvas === canvas && document.pointerLockElement === canvas;
        },
        update(canvas, guestWantsLock) {
            if (guestWantsLock || document.pointerLockElement !== canvas) reset();
        },
        reset,
    };
}
