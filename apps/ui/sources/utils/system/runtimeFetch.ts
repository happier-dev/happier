import { Platform } from 'react-native';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { resolveTauriRuntimeFetch } from '@/utils/platform/tauri/transferFetch';

export type RuntimeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
export type RuntimeFetchAtIssue = (input: RequestInfo | URL, init?: RequestInit, onIssued?: () => void) => Promise<Response>;

/**
 * What Expo's native fetch says when the network, not the Home, ended a request before any answer. It rejects with
 * a plain Error and drops the native code, so only the text is left: Android's exception class, iOS's URLError text
 * (English: the App's bundle declares no other language). TLS, redirect, blocked-HTTP and cancel failures are not listed.
 */
const NATIVE_TRANSPORT_FAILURES: readonly RegExp[] = [
    /^java\.net\.(?:UnknownHost|Connect|NoRouteToHost|SocketTimeout|Socket)Exception\b/,
    /^java\.io\.(?:EOFException\b|IOException: unexpected end of stream\b)/,
    /^okhttp3\.internal\.http2\.(?:ConnectionShutdown|StreamReset)Exception\b/,
    // The connection went away below TLS; the certificate was not refused.
    /^javax\.net\.ssl\.SSL\w*Exception: .*(?:Software caused connection abort|Connection timed out)/,
    /^The Internet connection appears to be offline\.$/,
    /^The network connection was lost\.$/,
    /^Could not connect to the server\.$/,
    /^A server with the specified hostname could not be found\.$/,
    /^The request timed out\.$/,
];

/** Gives a native fetch failure the same shape as the web's: the abort reason, or React Native's own network TypeError. */
function rethrowNativeFetchFailure(error: unknown, signal?: AbortSignal | null): never {
    throwIfAborted(signal);
    const text = error instanceof Error && error.message.startsWith('fetch failed: ')
        ? error.message.slice('fetch failed: '.length) : null;
    if (text !== null && NATIVE_TRANSPORT_FAILURES.some(failure => failure.test(text))) {
        throw new TypeError('Network request failed', { cause: error });
    }
    throw error;
}

type ExpoFetchPool = Readonly<{ retireConnections?(): Promise<void> }>;
let nativeFetchRetirement: Promise<void> | null = null;

/** A foreground transition can leave idle connections pointing at a dead peer. */
export function retireNativeRuntimeFetchConnections(): void {
    if ((Platform.OS !== 'ios' && Platform.OS !== 'android') || nativeFetchRetirement) return;
    nativeFetchRetirement = import('expo-modules-core').then(({ requireOptionalNativeModule }) => (
        requireOptionalNativeModule<ExpoFetchPool>('ExpoFetchModule')?.retireConnections?.()
    )).catch(() => {
        console.warn('[runtimeFetch] Could not retire native idle HTTP connections');
    }).finally(() => { nativeFetchRetirement = null; });
}

async function waitForNativeFetchRetirement(retirement: Promise<void>, signal?: AbortSignal | null): Promise<void> {
    throwIfAborted(signal);
    if (!signal) return retirement;
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
        abort = () => {
            try { throwIfAborted(signal); }
            catch (error) { reject(error); }
        };
        signal.addEventListener('abort', abort, { once: true });
    });
    try { await Promise.race([retirement, cancelled]); }
    finally { signal.removeEventListener('abort', abort); }
}

/** Credentialed HTTP uses the same manual-redirect adapter; reading it never makes a request. */
export async function readRuntimeFetchHost(input: RequestInfo | URL): Promise<'browser' | 'native'> {
    return (await resolveDefaultRuntimeFetch(input)).host;
}

async function resolveDefaultRuntimeFetch(input: RequestInfo | URL): Promise<Readonly<{
    fetch: RuntimeFetchAtIssue;
    host: 'browser' | 'native';
}>> {
    // A static import: the desktop transport is tiny and loads nothing on web. On web an
    // `import()` here was a separate chunk fetched before the first request of every load.
    const tauriRuntimeFetch = await resolveTauriRuntimeFetch(input);
    if (tauriRuntimeFetch) {
        return { fetch: tauriRuntimeFetch, host: 'native' };
    }

    // React Native's XHR-backed fetch lacks response streams and ignores redirect
    // control. Expo supplies both for bounded decoding and credentialed requests.
    if (Platform.OS === 'ios' || Platform.OS === 'android') {
        const { fetch: nativeFetch } = await import('expo/fetch');
        // Expo's native Response uses its own implementation of the Fetch API.
        const expoFetch = nativeFetch as unknown as RuntimeFetch;
        return {
            // Expo accepts only include/omit. Native has no browser origin to
            // authorize ambient cookies; callers can still opt in with include.
            fetch: (input, init, onIssued) => {
                onIssued?.();
                return expoFetch(input, init?.credentials === 'same-origin' ? { ...init, credentials: 'omit' } : init)
                    .catch((error: unknown) => rethrowNativeFetchFailure(error, init?.signal));
            },
            host: 'native',
        };
    }

    if (typeof globalThis.fetch !== 'function') {
        throw new Error('globalThis.fetch is not available');
    }

    return {
        fetch: (input, init, onIssued) => {
            onIssued?.();
            return globalThis.fetch(input, init);
        },
        host: 'browser',
    };
}

const defaultRuntimeFetch: RuntimeFetchAtIssue = async (input, init, onIssued) => {
    // Some fetch implementations (notably in certain Expo/React Native web builds) default `credentials`
    // to `include`, which breaks cross-origin requests against servers that correctly use
    // `Access-Control-Allow-Origin: *` (wildcard is not permitted when credentials are included).
    //
    // The WHATWG Fetch default is `same-origin`. Enforce that default unless a caller explicitly
    // overrides it to keep CORS behavior predictable.
    const mergedInit = init
        ? ({ ...init, credentials: init.credentials ?? 'same-origin' } satisfies RequestInit)
        : ({ credentials: 'same-origin' } satisfies RequestInit);
    // Platform adapters retain their required receiver, even when passed as ports.
    const { fetch: resolvedFetch } = await resolveDefaultRuntimeFetch(input);
    if (nativeFetchRetirement) await waitForNativeFetchRetirement(nativeFetchRetirement, init?.signal);
    throwIfAborted(init?.signal ?? undefined);
    return resolvedFetch(input, mergedInit, onIssued);
};

let activeRuntimeFetch = defaultRuntimeFetch;

export function setRuntimeFetch(next: RuntimeFetch): void {
    // Register the instance that received the override even if a test clears its module cache.
    (globalThis as unknown as { [key: symbol]: Map<string, () => void> | undefined })[Symbol.for('happier.vitest.testResets')]
        ?.set('runtimeFetch', resetRuntimeFetch);
    activeRuntimeFetch = (input, init, onIssued) => {
        throwIfAborted(init?.signal ?? undefined);
        onIssued?.();
        return next(input, init);
    };
}

export function resetRuntimeFetch(): void {
    activeRuntimeFetch = defaultRuntimeFetch;
}

/** Layer a scoped fetch overlay on top of the current runtimeFetch and return a disposer that restores it. */
export function pushRuntimeFetchOverlay(
    overlay: (next: RuntimeFetch) => RuntimeFetch,
): () => void {
    const previous = activeRuntimeFetch;
    const nextFetch: RuntimeFetch = (input, init) => previous(input, init);
    const wrapped = overlay(nextFetch);
    const installed: typeof activeRuntimeFetch = (input, init, onIssued) => {
        throwIfAborted(init?.signal ?? undefined);
        onIssued?.();
        return wrapped(input, init);
    };
    activeRuntimeFetch = installed;
    return () => {
        if (activeRuntimeFetch === installed) {
            activeRuntimeFetch = previous;
        }
    };
}

export function runtimeFetch(input: RequestInfo | URL, init?: RequestInit, onIssued?: () => void): Promise<Response> {
    return activeRuntimeFetch(input, init, onIssued);
}

/** Browsers follow opaque hops; native responses use the shared HTTP redirect owner. */
export async function runtimeFetchManualResponse(input: RequestInfo | URL, init?: RequestInit, onIssued?: () => void): Promise<Response> {
    const redirect = init?.redirect ?? 'manual';
    // Expo's URLSession delegate does not establish cross-origin credential stripping.
    // Native manual responses let nextPluginHttpRedirect apply that policy itself.
    const nativeFollow = redirect === 'follow' && await readRuntimeFetchHost(input) === 'native';
    return activeRuntimeFetch(input, { ...init, redirect: nativeFollow ? 'manual' : redirect }, onIssued);
}
