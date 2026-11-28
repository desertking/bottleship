/** The worker's perf_hint payload (core/execution-health.ts PerfHintMessage), as the page keeps it. */
export interface PerfHint {
    jit: "on" | "off" | "notail" | "nochain" | "unknown";
    reason: "default" | "query" | "ios-webkit-27" | "mobile" | "runtime";
    mips: number;
}

type HintLang = "de" | "en" | "es";

function hintLang(): HintLang {
    const raw = (typeof document !== "undefined" && document.documentElement.lang) || (typeof navigator !== "undefined" ? navigator.language : "") || "en";
    const lang = raw.slice(0, 2).toLowerCase();
    return lang === "de" || lang === "es" ? lang : "en";
}

const JIT_OFF_TEXT: Record<HintLang, { title: string; body: (mips: number, why: string) => string; why: Record<PerfHint["reason"], string> }> = {
    de: {
        title: "Das Spiel läuft langsam: JIT ist aus",
        body: (mips, why) => `Der Spielcode wird interpretiert (${mips} MIPS), weil ${why}. Spiele laufen so um ein Vielfaches langsamer.`,
        why: {
            query: "die Seitenadresse ?jit=0 enthält",
            runtime: "er während des Laufs abgeschaltet wurde (Debugger oder Entwicklereinstellung)",
            default: "die Browser-Richtlinie für dieses Gerät es verlangt",
            "ios-webkit-27": "die Browser-Richtlinie für dieses Gerät es verlangt",
            mobile: "die Browser-Richtlinie für dieses Gerät es verlangt",
        },
    },
    en: {
        title: "Game is running slowly: JIT is off",
        body: (mips, why) => `Guest code is interpreted (${mips} MIPS) because ${why}. Games run several times slower this way.`,
        why: {
            query: "the page address contains ?jit=0",
            runtime: "it was switched off while running (debugger or developer setting)",
            default: "of the browser policy for this device",
            "ios-webkit-27": "of the browser policy for this device",
            mobile: "of the browser policy for this device",
        },
    },
    es: {
        title: "El juego va lento: el JIT está desactivado",
        body: (mips, why) => `El código del juego se interpreta (${mips} MIPS) porque ${why}. Así los juegos van varias veces más lentos.`,
        why: {
            query: "la dirección de la página contiene ?jit=0",
            runtime: "se desactivó durante la ejecución (depurador o ajuste de desarrollador)",
            default: "lo exige la política del navegador para este dispositivo",
            "ios-webkit-27": "lo exige la política del navegador para este dispositivo",
            mobile: "lo exige la política del navegador para este dispositivo",
        },
    },
};

/** Title and body for a hint. Only the JIT-off case is shown to players; slow-but-JIT cases are logged. */
export function perfHintText(h: PerfHint, lang: HintLang = hintLang()): { title: string; body: string } {
    const text = JIT_OFF_TEXT[lang];
    return { title: text.title, body: text.body(h.mips, text.why[h.reason] ?? text.why.default) };
}
