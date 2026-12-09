/**
 * Which runtimes may use the browser Iroh carrier (Lane 06 amendment A7).
 *
 * Pure browser web only. Recognized Tauri and Electron desktop hosts run the
 * same web bundle but keep the native Iroh implementation, which can bind a
 * local listener and use direct-or-relay paths; giving them a relay-only browser
 * endpoint as well would be a second transport owner for the same concept.
 * Native mobile targets never reach this path at all.
 *
 * `desktopHostKind` stays the single host-identity decision; this module asks it
 * rather than re-sniffing host globals.
 */

import { Platform } from 'react-native';

import { desktopHostKind } from '@/utils/platform/desktopHost';

export type BrowserIrohHostIneligibility =
    | 'not_web'
    | 'desktop_host'
    | 'shared_worker_unsupported';

export type BrowserIrohHostDecision =
    | Readonly<{ eligible: true }>
    | Readonly<{ eligible: false; reason: BrowserIrohHostIneligibility }>;

/**
 * The capabilities the cross-tab owner actually needs, read from the runtime.
 * Injectable so a test can describe a browser without pretending to be one.
 */
export type BrowserIrohHostCapabilities = Readonly<{
    hasSharedWorker: boolean;
}>;

const IS_TEST_HARNESS = typeof process !== 'undefined'
    && typeof process.env === 'object'
    && process.env !== null
    && Boolean(process.env.VITEST || process.env.JEST_WORKER_ID);

const ELIGIBLE_DECISION: BrowserIrohHostDecision = Object.freeze({ eligible: true });
const NOT_WEB_DECISION: BrowserIrohHostDecision = Object.freeze({ eligible: false, reason: 'not_web' });
const DESKTOP_HOST_DECISION: BrowserIrohHostDecision = Object.freeze({ eligible: false, reason: 'desktop_host' });
const SHARED_WORKER_UNSUPPORTED_DECISION: BrowserIrohHostDecision = Object.freeze({ eligible: false, reason: 'shared_worker_unsupported' });
const CAPABILITIES_WITH_SHARED_WORKER: BrowserIrohHostCapabilities = Object.freeze({ hasSharedWorker: true });
const CAPABILITIES_WITHOUT_SHARED_WORKER: BrowserIrohHostCapabilities = Object.freeze({ hasSharedWorker: false });

let immutableCapabilitiesCacheActive = !IS_TEST_HARNESS;
let cachedCapabilities: BrowserIrohHostCapabilities | null = null;

export function resetBrowserIrohHostCapabilitiesCacheForTests(): void {
    cachedCapabilities = null;
}

export function withImmutableBrowserIrohCapabilitiesCacheForTests<T>(run: () => T): T {
    const previous = immutableCapabilitiesCacheActive;
    cachedCapabilities = null;
    immutableCapabilitiesCacheActive = true;
    try {
        return run();
    } finally {
        cachedCapabilities = null;
        immutableCapabilitiesCacheActive = previous;
    }
}

export function readBrowserIrohHostCapabilities(): BrowserIrohHostCapabilities {
    if (immutableCapabilitiesCacheActive && cachedCapabilities !== null) {
        return cachedCapabilities;
    }
    const scope = globalThis as Record<string, unknown>;
    const capabilities = typeof scope.SharedWorker === 'function'
        ? CAPABILITIES_WITH_SHARED_WORKER
        : CAPABILITIES_WITHOUT_SHARED_WORKER;
    if (immutableCapabilitiesCacheActive) {
        cachedCapabilities = capabilities;
    }
    return capabilities;
}

export function resolveBrowserIrohHostDecision(
    capabilities?: BrowserIrohHostCapabilities,
): BrowserIrohHostDecision {
    if (Platform.OS !== 'web') {
        return NOT_WEB_DECISION;
    }
    if (desktopHostKind() !== null) {
        return DESKTOP_HOST_DECISION;
    }
    // A single endpoint per live browser worker is the contract, not an
    // aspiration: without SharedWorker there is no place to share one endpoint
    // across tabs, so the carrier is unavailable rather than silently per-tab.
    const resolvedCapabilities = capabilities ?? readBrowserIrohHostCapabilities();
    if (!resolvedCapabilities.hasSharedWorker) {
        return SHARED_WORKER_UNSUPPORTED_DECISION;
    }
    return ELIGIBLE_DECISION;
}

export function isBrowserIrohHost(capabilities?: BrowserIrohHostCapabilities): boolean {
    return resolveBrowserIrohHostDecision(capabilities).eligible;
}
