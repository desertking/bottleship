import type { ThunkDispatcher } from "../core/thunking/thunk-dispatcher";
import { registerWin32GeometryFastPaths } from "./user32/window-geometry";
import { registerWin32InputFastPaths } from "./user32/input";
import { registerWin32WindowQueryFastPaths } from "./user32/window-query";
import { registerWin32GdiFastPaths } from "./gdi32/painting-dc-state";
import { registerWin32TlsFastPaths } from "./kernel32/tls";
import { registerWin32JoystickFastPaths } from "./winmm-joystick";
import { registerWin32SyncFastPaths } from "./kernel32/sync";
import { registerWin32SystemTimeFastPaths } from "./kernel32/time/time";
import { registerWin32LocaleFastPaths } from "./kernel32/locale";

/** Bind after Win32 module exports are available, before the guest starts. */
export function registerWin32FastDispatch(dispatcher: ThunkDispatcher): void {
    registerWin32GeometryFastPaths(dispatcher);
    registerWin32InputFastPaths(dispatcher);
    registerWin32WindowQueryFastPaths(dispatcher);
    registerWin32GdiFastPaths(dispatcher);
    registerWin32TlsFastPaths(dispatcher);
    registerWin32JoystickFastPaths(dispatcher);
    registerWin32SyncFastPaths(dispatcher);
    registerWin32SystemTimeFastPaths(dispatcher);
    registerWin32LocaleFastPaths(dispatcher);
}
