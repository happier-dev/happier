/** Desktop host detection and its bridge globals, also used by the HTML launch shell. */
export type DesktopHostKind = 'tauri' | 'electron';

/** Args are named values, or one raw byte payload the host reads as its request body. */
export type DesktopHostInvokeArgs = Record<string, unknown> | Uint8Array;
type DesktopHostInvoke = (command: string, args?: DesktopHostInvokeArgs) => unknown;

type HostGlobalScope = Readonly<{
    __TAURI_INTERNALS__?: { invoke?: unknown; metadata?: { currentWindow?: { label?: unknown } } } | null;
    __TAURI__?: { core?: { invoke?: unknown } } | null;
    isTauri?: unknown;
}>;

type ParsedUserAgent = Readonly<{
    raw: string;
    isElectron: boolean;
    isTauri: boolean;
    platform: 'macos' | 'windows' | 'linux' | null;
}>;
const EMPTY_PARSED_USER_AGENT: ParsedUserAgent = Object.freeze({
    raw: '',
    isElectron: false,
    isTauri: false,
    platform: null,
});
let cachedParsedUserAgent: ParsedUserAgent = EMPTY_PARSED_USER_AGENT;

function readSeparateWindowScope(): HostGlobalScope | undefined {
    return typeof window !== 'undefined' && (window as unknown) !== globalThis
        ? (window as unknown as HostGlobalScope)
        : undefined;
}

function readTauriInternals(): HostGlobalScope['__TAURI_INTERNALS__'] {
    return (globalThis as unknown as HostGlobalScope).__TAURI_INTERNALS__
        ?? readSeparateWindowScope()?.__TAURI_INTERNALS__;
}

function readTauriApi(): HostGlobalScope['__TAURI__'] {
    return (globalThis as unknown as HostGlobalScope).__TAURI__
        ?? readSeparateWindowScope()?.__TAURI__;
}

function readIsTauriFlag(): unknown {
    return (globalThis as unknown as HostGlobalScope).isTauri
        ?? readSeparateWindowScope()?.isTauri;
}

/** The native host's identity for this renderer, shared by auxiliary-window transports. */
export function getDesktopHostWindowLabel(): string | null {
    const internals = readTauriInternals();
    const label = internals?.metadata?.currentWindow?.label;
    return typeof label === 'string' ? label : null;
}

/**
 * Reads the host's command bridge. Both shells publish it under the same globals, so this is the
 * shared transport rather than a Tauri-only one.
 */
export function readHostInvoke(): DesktopHostInvoke | undefined {
    const internals = readTauriInternals();
    if (typeof internals?.invoke === 'function') {
        return internals.invoke as DesktopHostInvoke;
    }

    const hostApi = readTauriApi();
    const coreInvoke = hostApi?.core?.invoke;
    return typeof coreInvoke === 'function' ? (coreInvoke as DesktopHostInvoke) : undefined;
}

export function readParsedUserAgent(): ParsedUserAgent {
    const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : undefined;
    const raw = typeof userAgent === 'string' ? userAgent : '';
    if (raw === cachedParsedUserAgent.raw) return cachedParsedUserAgent;
    if (raw === '') {
        cachedParsedUserAgent = EMPTY_PARSED_USER_AGENT;
        return EMPTY_PARSED_USER_AGENT;
    }
    const lower = raw.toLowerCase();
    const parsed: ParsedUserAgent = Object.freeze({
        raw,
        isElectron: lower.includes('electron/'),
        isTauri: lower.includes('tauri'),
        platform: lower.includes('windows')
            ? 'windows'
            : lower.includes('macintosh')
                ? 'macos'
                : lower.includes('linux')
                    ? 'linux'
                    : null,
    });
    cachedParsedUserAgent = parsed;
    return parsed;
}

/** The shell hosting this renderer, available before the App loads. */
export function readDesktopHostKind(ua = readParsedUserAgent()): DesktopHostKind | null {
    // Electron is settled first: its preload installs a Tauri-shaped bridge on purpose, so the
    // bridge globals cannot separate the two shells. The renderer user agent can.
    if (ua.isElectron) {
        return 'electron';
    }

    if (readHostInvoke() !== undefined) {
        return 'tauri';
    }

    if (readIsTauriFlag() === true) {
        return 'tauri';
    }

    // In some desktop boot phases the global invoke bridge is not yet ready, but the WebView is
    // already identifiable as a desktop host. This keeps desktop-only UI (settings/overlay) stable
    // during early navigation and native-e2e capture.
    return ua.isTauri ? 'tauri' : null;
}

export function resetDesktopHostUserAgentForTests(): void {
    cachedParsedUserAgent = EMPTY_PARSED_USER_AGENT;
}
