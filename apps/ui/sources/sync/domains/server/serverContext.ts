import { readWebRuntimeConfigServerContext } from '@/sync/runtime/webRuntimeConfig';

function isWebRuntime(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function normalize(raw: unknown): string {
    if (raw === undefined || raw === null || raw === '') return '';
    return String(raw).trim().toLowerCase();
}

function readExpoPublicServerContextEnv(): string {
    // In Expo/React Native, `process.env` can be polyfilled; keep access guarded.
    if (typeof process === 'undefined') return '';
    return normalize(process.env?.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT);
}

function readRuntimeConfiguredServerContext(): string {
    return normalize(readWebRuntimeConfigServerContext());
}

let cachedImmutableLocation: Location | null = null;
let cachedImmutableLocationStackContext = false;

function isImmutableBrowserLocation(loc: unknown): loc is Location {
    if (typeof Location === 'undefined' || !(loc instanceof Location)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(loc, 'hostname');
    return descriptor !== undefined && descriptor.configurable === false;
}

function inferStackContextFromWebOrigin(): boolean {
    if (!isWebRuntime()) return false;
    const loc = window.location;
    if (loc && loc === cachedImmutableLocation) {
        return cachedImmutableLocationStackContext;
    }
    const host = normalize(loc?.hostname);
    // Stack-served UIs use a `happier-<stack>.localhost` origin.
    const result = host.startsWith('happier-') && host.endsWith('.localhost');
    if (isImmutableBrowserLocation(loc)) {
        cachedImmutableLocation = loc;
        cachedImmutableLocationStackContext = result;
    }
    return result;
}

export function isStackContext(): boolean {
    const fromRuntimeConfig = readRuntimeConfiguredServerContext();
    if (fromRuntimeConfig === 'stack') return true;
    const fromEnv = readExpoPublicServerContextEnv();
    if (fromEnv === 'stack') return true;
    return inferStackContextFromWebOrigin();
}
