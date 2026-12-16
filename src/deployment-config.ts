/**
 * Per-DEPLOYMENT policy, fetched from deployment.json next to games-catalog.json.
 *
 * The browser gate in browser-support.ts is capability-based on purpose — any browser that
 * ships the required APIs passes. That is right for the emulator, but a specific deployment
 * (a partner demo stand) may need to admit only the browser it was actually rehearsed on,
 * regardless of what other engines advertise. That is a deployment decision, so it lives in
 * a file the operator writes, not in the engine's support logic.
 *
 * Absent file = no policy. The public build configures a shared General MIDI bank.
 */

import type { MovementKeyCondition } from "./input/controls/move-keys";

export interface DeploymentConfig {
    /** Browser names (as detectBrowserName reports them) allowed to run games here. */
    allowedBrowsers?: string[];
    /** Shown instead of the app when the browser is not on the list. */
    blockedMessage?: string;
    soundFonts?: string[];
    reExecImages?: string[];
    registryOnce?: boolean;
    version?: string;
    keyMap?: "physical";
    movementKeysWhen?: MovementKeyCondition[];
    registry?: { root: string; path: string; values: { name: string; type: string; data: unknown }[] }[];
    codegenSwitches?: Record<string, number>;
    /** Set false to disable background AOT page seeding for this deployment. */
    aotPageSeed?: boolean;
    wwtWarm?: string;
    /** Optional hint for downloading packed start-image files during a URL bundle load. */
    startImagePrefetch?: { gameId: string; key: string };
    wwtWarmCompiler?: "4b9e181e";
    /** Keep bulk WWT demand artifacts off the first-frame network path. */
    wwtWarmDeferDemand?: boolean;
    wwtHot?: boolean;
    spielerpakete?: boolean;
    wwtPhysx?: "off" | "filter" | "bounds" | "shape" | "scan";
    wwtAot?: "off";
    /** Minimum guest RAM in MiB for WWT, including room for the DirectDraw surface pool. */
    wwtMinimumRamMiB?: number;
    /** Worker flags set before the game boots, as names (true) or a name→value map. */
    workerFlags?: string[] | Record<string, unknown>;
}

export function deploymentWorkerFlags(config: DeploymentConfig): Array<[string, unknown]> {
    const flags = config.workerFlags;
    const entries: Array<[string, unknown]> = config.wwtAot === "off" ? [["__wwtPeAot", false]] : [];
    if (Array.isArray(flags)) {
        entries.push(...flags.filter((name): name is string => typeof name === "string" && /^__\w+$/.test(name)).map((name): [string, boolean] => [name, true]));
    } else if (flags && typeof flags === "object") {
        entries.push(...Object.entries(flags).filter(([name]) => /^__\w+$/.test(name)));
    }
    return entries;
}

export function wwtDeploymentRam(configuredBytes: number, deployment: DeploymentConfig | null): number {
    const minimumMiB = deployment?.wwtMinimumRamMiB;
    if (typeof minimumMiB !== "number" || !Number.isInteger(minimumMiB) || minimumMiB < 1 || minimumMiB > 2048) {
        return configuredBytes;
    }
    return Math.max(configuredBytes, minimumMiB * 1024 * 1024);
}

export function startImageFirst(deployment: DeploymentConfig, skipStartImage: boolean, boots: number): boolean {
    if (skipStartImage || boots !== 1) return false;
    const flags = deploymentWorkerFlags(deployment);
    const on = (name: string) => {
        const set = (globalThis as Record<string, unknown>)[name];
        return set !== undefined ? set === true : flags.some(([flag, value]) => flag === name && value === true);
    };
    return on("__savestates") && on("__startImage");
}

let cached: DeploymentConfig | null = null;

export const DEPLOYMENT_CONFIG_URL = "/deployment.json";

export function gameBaseUrl(): string | null {
    const base = (globalThis as { __bsGameBase?: unknown }).__bsGameBase;
    return typeof base === "string" && base.length > 0 ? base : null;
}

export function deploymentConfigUrl(): string {
    const base = gameBaseUrl();
    if (base) {
        try { return new URL("deployment.json", base).href; } catch { /* fall back to the build path */ }
    }
    return DEPLOYMENT_CONFIG_URL;
}

export async function peekDeploymentConfig(): Promise<DeploymentConfig | null> {
    if (cached) return cached;
    if (!gameBaseUrl()) return null;
    try {
        const resp = await fetch(deploymentConfigUrl());
        if (!resp.ok || /text\/html/i.test(resp.headers.get("content-type") ?? "")) return null;
        cached = await resp.json();
        return cached;
    } catch {
        return null;
    }
}

export async function loadDeploymentConfig(): Promise<DeploymentConfig> {
    if (cached) return cached;
    try {
        const resp = await fetch(deploymentConfigUrl());
        cached = resp.ok ? await resp.json() : {};
    } catch {
        cached = {};
    }
    return cached!;
}

/** null = allowed. A string = the reason to show instead of running anything. */
export function browserPolicyBlock(config: DeploymentConfig, detectedBrowser: string): string | null {
    const allowed = config.allowedBrowsers;
    if (!allowed?.length) return null;
    if (allowed.some((name) => name.toLowerCase() === detectedBrowser.toLowerCase())) return null;
    return config.blockedMessage
        ?? `This installation supports ${allowed.join(" / ")} only. Detected browser: ${detectedBrowser}.`;
}
