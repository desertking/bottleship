import type { PeAotCompileRequest, PeAotCompileMessage } from "./pe-aot-compiler";
import { WwtCompiler } from "./translator";
import type { PeAotWork } from "./pe-aot-progress";

const stages = ["discover", "lift", "optimize", "emit"] as const;

const scope = self as unknown as {
    onmessage: ((event: MessageEvent<PeAotCompileRequest>) => void) | null;
    postMessage(message: PeAotCompileMessage, transfer?: Transferable[]): void;
};

scope.onmessage = async (event: MessageEvent<PeAotCompileRequest>) => {
    try {
<<<<<<< HEAD
        const { module, cacheId, relaxedX87, compactX87Compare, file, profile, guestLimit, lateBound } = event.data;
=======
        const { module, cacheId, file, profile, guestLimit, preciseSmc } = event.data;
>>>>>>> upstream/develop
        const startedAt = performance.timeOrigin + performance.now();
        let pending: PeAotWork | undefined;
        let lastUpdate = -Infinity;
        const publish = () => {
            if (!pending) return;
            scope.postMessage({ type: "compiling", startedAt, work: pending });
            lastUpdate = performance.now();
            pending = undefined;
        };
        let lastStage: PeAotWork["stage"] | undefined;
        const compiler = WwtCompiler.fromAbi11Module(module, cacheId, (phase, completed, total) => {
            const stage = stages[phase];
            if (!stage) return;
            const changed = stage !== lastStage;
            if (changed) publish();
            pending = { stage, completed, total: total || undefined };
            lastStage = stage;
            if (changed || performance.now() - lastUpdate >= 125) publish();
        }, relaxedX87, compactX87Compare);
        scope.postMessage({ type: "compiling", startedAt });
<<<<<<< HEAD
        let retained = lateBound?.retained;
        if (lateBound && !retained) {
            const ordinary = compiler.translatePe(file, profile, guestLimit, false, false);
            const baseline = await WebAssembly.compile(ordinary);
            const [section] = WebAssembly.Module.customSections(baseline, compiler.abi.funcs_section);
            if (!section) throw new Error("Missing baseline PE entry map");
            retained = new Uint32Array(section).subarray(1);
        }
        const wasm = compiler.translatePe(file, profile, guestLimit, false, false,
            lateBound && retained ? { targets: lateBound.targets, retained } : undefined);
=======
        const wasm = compiler.translatePe(file, profile, guestLimit, false, false, preciseSmc);
>>>>>>> upstream/develop
        publish();
        scope.postMessage({ type: "done", wasm }, [wasm.buffer]);
    } catch (error) {
        scope.postMessage({ type: "error", error: String(error) });
    }
};
