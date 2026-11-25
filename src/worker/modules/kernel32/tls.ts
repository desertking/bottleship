/**
 * Kernel32 TLS (Thread Local Storage) functions
 *
 * Atomic implementation for thread-local storage
 */

import { overlapsThunkReturn, type ThunkDispatcher, type ThunkImplementation } from '../../core/thunking/thunk-dispatcher';
import { Logger, LogCategory } from '../../core/logger';
import { System } from '../../core/system';
import { TEB_OFFSETS, TLS_INDEX_LIMIT } from '../../core/teb-manager';
import { preemptionManager } from '../../core/cpu/preemption-manager';

const ERROR_INVALID_PARAMETER = 87;

function tlsGetValue(scheduler: System["scheduler"], dwTlsIndex: number): number {
    Logger.verboseLazy(LogCategory.KERNEL32, () => `TlsGetValue(${dwTlsIndex})`);
    // As NT (and the guest stub, kernel32/teb-stubs.ts): the allocation bitmap is not
    // consulted — only an index past the expansion range fails.
    if ((dwTlsIndex >>> 0) >= TLS_INDEX_LIMIT) {
        scheduler.setLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    // A NULL value is a successful result. Win32 makes it distinguishable from
    // failure by clearing LastError on every successful TlsGetValue call.
    scheduler.setLastError(0);
    return scheduler.tlsGetValue(dwTlsIndex);
}

export function registerWin32TlsFastPaths(dispatcher: ThunkDispatcher): void {
    dispatcher.registerWin32FastPath("kernel32", "TlsGetValue", 1, (esp, view) => {
        const scheduler = System.getInstance().scheduler;
        const teb = scheduler.getCurrentThread()?.tebAddress ?? 0;
        const hypercallPage = preemptionManager.getHypercallPageBase();
        if ((teb && overlapsThunkReturn(esp, teb + TEB_OFFSETS.lastError, 4)) ||
            (hypercallPage && overlapsThunkReturn(esp, hypercallPage, 0x1000))) return null;
        return tlsGetValue(scheduler, view.getUint32(esp + 4, true));
    });
}

export const exports: Record<string, ThunkImplementation> = (() => {
    const exports: Record<string, ThunkImplementation> = {};

    exports['TlsAlloc'] = (ctx, mem, args) => {
        Logger.verbose(LogCategory.KERNEL32, 'TlsAlloc()');
        return System.getInstance().scheduler.tlsAlloc();
    };

    exports['TlsFree'] = (ctx, mem, args) => {
        const dwTlsIndex = args[0];

        Logger.verbose(LogCategory.KERNEL32, `TlsFree(${dwTlsIndex})`);

        return System.getInstance().scheduler.tlsFree(dwTlsIndex) ? 1 : 0;
    };

    exports['TlsGetValue'] = (_ctx, _mem, args) => tlsGetValue(System.getInstance().scheduler, args[0]);

    exports['TlsSetValue'] = (ctx, mem, args) => {
        const dwTlsIndex = args[0];
        const lpTlsValue = args[1];

        Logger.verbose(LogCategory.KERNEL32, `TlsSetValue(${dwTlsIndex}, 0x${lpTlsValue.toString(16)})`);

        const scheduler = System.getInstance().scheduler;
        if (scheduler.tlsSetValue(dwTlsIndex, lpTlsValue)) return 1;
        scheduler.setLastError((dwTlsIndex >>> 0) < TLS_INDEX_LIMIT && scheduler.getCurrentThread() ? 8 : ERROR_INVALID_PARAMETER);
        return 0;
    };

    return exports;
})();
