/**
 * Canonical JS -> native seam for every desktop shell that hosts this renderer.
 *
 * Two desktop targets ship the same bundle: the Tauri target (`apps/ui/src-tauri`) and the
 * Electron target (`apps/desktop`). Both expose the same `__TAURI_INTERNALS__`-shaped bridge —
 * Electron's preload mirrors that shape deliberately — so command invocation and event
 * subscription stay a single implementation here instead of one path per shell.
 *
 * Host identity is the one thing the shells do not share, and {@link desktopHostKind} is the only
 * place that decides it. A caller that must diverge asks here rather than re-sniffing globals.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';

export type DesktopHostKind = 'tauri' | 'electron';

export type DesktopHostRole = 'activity' | 'pet' | 'windows';
export type DesktopHostRoleAvailability =
    | Readonly<{ kind: 'available' }>
    | Readonly<{ kind: 'unavailable'; reason: string }>;
export type DesktopHostAvailability = Readonly<Record<DesktopHostRole, DesktopHostRoleAvailability>>;

/** Args are named values, or one raw byte payload the host reads as its request body. */
type DesktopHostInvokeArgs = Record<string, unknown> | Uint8Array;
type DesktopHostInvoke = (command: string, args?: DesktopHostInvokeArgs) => unknown;

type HostGlobalScope = Readonly<{
    __TAURI_INTERNALS__?: { invoke?: unknown; metadata?: { currentWindow?: { label?: unknown } } } | null;
    __TAURI__?: { core?: { invoke?: unknown } } | null;
    isTauri?: unknown;
}>;

const IS_TEST_HARNESS = typeof process !== 'undefined'
    && typeof process.env === 'object'
    && process.env !== null
    && Boolean(process.env.VITEST || process.env.JEST_WORKER_ID);

let immutableHostCacheActive = !IS_TEST_HARNESS;
let cachedHostKindResolved = false;
let cachedHostKind: DesktopHostKind | null = null;
let cachedHostPlatformResolved = false;
let cachedHostPlatform: 'macos' | 'windows' | 'linux' | null = null;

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
function readHostInvoke(): DesktopHostInvoke | undefined {
    const internals = readTauriInternals();
    if (typeof internals?.invoke === 'function') {
        return internals.invoke as DesktopHostInvoke;
    }

    const hostApi = readTauriApi();
    const coreInvoke = hostApi?.core?.invoke;
    return typeof coreInvoke === 'function' ? (coreInvoke as DesktopHostInvoke) : undefined;
}

function readParsedUserAgent(): ParsedUserAgent {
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

function computeDesktopHostKind(): DesktopHostKind | null {
    const ua = readParsedUserAgent();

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

/** Which desktop shell is hosting this renderer, or `null` in a browser/native runtime. */
export function desktopHostKind(): DesktopHostKind | null {
    if (immutableHostCacheActive) {
        if (!cachedHostKindResolved) {
            cachedHostKind = computeDesktopHostKind();
            cachedHostKindResolved = true;
            cachedHostPlatform = cachedParsedUserAgent.platform;
            cachedHostPlatformResolved = true;
        }
        return cachedHostKind;
    }
    return computeDesktopHostKind();
}

/** OS of the desktop webview. Callers have already established the desktop host. */
export function desktopHostPlatform(): 'macos' | 'windows' | 'linux' | null {
    if (immutableHostCacheActive) {
        if (!cachedHostPlatformResolved) {
            cachedHostPlatform = readParsedUserAgent().platform;
            cachedHostPlatformResolved = true;
        }
        return cachedHostPlatform;
    }
    return readParsedUserAgent().platform;
}

export function resetDesktopHostCacheForTests(): void {
    cachedHostKindResolved = false;
    cachedHostKind = null;
    cachedHostPlatformResolved = false;
    cachedHostPlatform = null;
    cachedParsedUserAgent = EMPTY_PARSED_USER_AGENT;
    clearMultiplexedHostEventChannels();
}

export function withImmutableDesktopHostCacheForTests<T>(run: () => T): T {
    const previous = immutableHostCacheActive;
    resetDesktopHostCacheForTests();
    immutableHostCacheActive = true;
    try {
        return run();
    } finally {
        resetDesktopHostCacheForTests();
        immutableHostCacheActive = previous;
    }
}

/** Whether this renderer is hosted by a desktop shell at all, whichever one it is. */
export function isDesktopHost(): boolean {
    return desktopHostKind() !== null;
}

let tauriCoreModulePromise: Promise<typeof import('@tauri-apps/api/core')> | null = null;
let tauriEventModulePromise: Promise<typeof import('@tauri-apps/api/event')> | null = null;

function loadTauriCoreModule(): Promise<typeof import('@tauri-apps/api/core')> {
    tauriCoreModulePromise ??= import('@tauri-apps/api/core').catch((error) => {
        tauriCoreModulePromise = null;
        throw error;
    });
    return tauriCoreModulePromise;
}

function loadTauriEventModule(): Promise<typeof import('@tauri-apps/api/event')> {
    tauriEventModulePromise ??= import('@tauri-apps/api/event').catch((error) => {
        tauriEventModulePromise = null;
        throw error;
    });
    return tauriEventModulePromise;
}

export async function invokeDesktopHost<T>(command: string, args?: DesktopHostInvokeArgs | (() => DesktopHostInvokeArgs)): Promise<T> {
    const invoke = readHostInvoke();
    if (invoke !== undefined) {
        return invoke(command, typeof args === 'function' ? args() : args) as T;
    }

    const mod = await loadTauriCoreModule();
    return mod.invoke<T>(command, typeof args === 'function' ? args() : args);
}

type MultiplexedHostEventChannel = {
    subscribers: Set<(payload: unknown) => void>;
    unlisten: (() => void) | null;
    pending: Promise<() => void> | null;
    disposed: boolean;
};

const multiplexedHostEventChannels = new Map<string, MultiplexedHostEventChannel>();

function clearMultiplexedHostEventChannels(): void {
    for (const channel of multiplexedHostEventChannels.values()) {
        channel.disposed = true;
        channel.subscribers.clear();
        const stop = channel.unlisten;
        channel.unlisten = null;
        stop?.();
    }
    multiplexedHostEventChannels.clear();
}

/**
 * Subscribes to a host event. The event plugin commands this drives (`plugin:event|listen` and
 * `plugin:event|unlisten`) are implemented by both shells, so one path serves both.
 * Bind to this renderer's label: an Any subscription also receives events addressed to other
 * windows. Native broadcasts still reach label-bound listeners.
 *
 * Multiple callers in the same renderer listening to the same `(windowLabel, event)` share one
 * native `plugin:event|listen` registration and fan out in JS, eliminating redundant IPC setup,
 * teardown, and per-listener native bridge serialization.
 */
export async function listenDesktopHostEvent<T>(
    event: string,
    handler: (payload: T) => void,
): Promise<() => void> {
    const windowLabel = getDesktopHostWindowLabel();
    const channelKey = `${windowLabel ?? ''}\0${event}`;
    let channel = multiplexedHostEventChannels.get(channelKey);
    if (!channel || channel.disposed) {
        channel = {
            subscribers: new Set(),
            unlisten: null,
            pending: null,
            disposed: false,
        };
        multiplexedHostEventChannels.set(channelKey, channel);
    }

    const subscriber = (payload: unknown): void => {
        handler(payload as T);
    };
    channel.subscribers.add(subscriber);

    const activeChannel = channel;
    if (!activeChannel.unlisten && !activeChannel.pending) {
        activeChannel.pending = loadTauriEventModule()
            .then((mod) =>
                mod.listen<unknown>(
                    event,
                    (hostEvent) => {
                        for (const listener of [...activeChannel.subscribers]) {
                            listener(hostEvent.payload);
                        }
                    },
                    windowLabel === null ? undefined : { target: windowLabel },
                ),
            )
            .then(
                (unlisten) => {
                    activeChannel.pending = null;
                    if (activeChannel.disposed || activeChannel.subscribers.size === 0) {
                        if (multiplexedHostEventChannels.get(channelKey) === activeChannel) {
                            multiplexedHostEventChannels.delete(channelKey);
                        }
                        activeChannel.disposed = true;
                        unlisten();
                    } else {
                        activeChannel.unlisten = unlisten;
                    }
                    return unlisten;
                },
                (error) => {
                    activeChannel.pending = null;
                    activeChannel.disposed = true;
                    activeChannel.subscribers.clear();
                    if (multiplexedHostEventChannels.get(channelKey) === activeChannel) {
                        multiplexedHostEventChannels.delete(channelKey);
                    }
                    throw error;
                },
            );
    }

    if (activeChannel.pending) {
        try {
            await activeChannel.pending;
        } catch (error) {
            activeChannel.subscribers.delete(subscriber);
            throw error;
        }
    }

    let unsubscribed = false;
    return () => {
        if (unsubscribed) return;
        unsubscribed = true;
        activeChannel.subscribers.delete(subscriber);
        if (activeChannel.subscribers.size > 0) return;
        activeChannel.disposed = true;
        if (multiplexedHostEventChannels.get(channelKey) === activeChannel) {
            multiplexedHostEventChannels.delete(channelKey);
        }
        const stop = activeChannel.unlisten;
        activeChannel.unlisten = null;
        stop?.();
    };
}

let availability: DesktopHostAvailability | null = null;
let availabilityAcquisition: Promise<DesktopHostAvailability> | null = null;
const availabilitySubscribers = new Set<() => void>();

function unavailableHost(reason: string): DesktopHostAvailability {
    const role = { kind: 'unavailable', reason } as const;
    return { activity: role, pet: role, windows: role };
}

const demoHostAvailability = unavailableHost(DEMO_UNAVAILABLE);

export function getDesktopHostAvailabilitySnapshot(): DesktopHostAvailability | null {
    if (isDemoRuntimeInstalled() && !isDesktopHost()) return demoHostAvailability;
    if (availability === null) {
        const kind = desktopHostKind();
        if (kind !== 'tauri') availability = unavailableHost(kind === 'electron' ? 'electron_overlay_unavailable' : 'not_desktop');
    }
    return availability;
}

function sameRole(left: DesktopHostRoleAvailability, right: DesktopHostRoleAvailability): boolean {
    return left.kind === right.kind
        && (left.kind !== 'unavailable' || (right.kind === 'unavailable' && left.reason === right.reason));
}

function publishHostAvailability(update: Partial<DesktopHostAvailability>, initial?: DesktopHostAvailability): void {
    const previous = getDesktopHostAvailabilitySnapshot();
    if (!previous) {
        if (!initial) return; // The following native read includes failures emitted while loading.
        availability = initial;
        for (const subscriber of availabilitySubscribers) subscriber();
        return;
    }
    const next = { ...previous };
    let changed = false;
    for (const role of ['activity', 'pet', 'windows'] as const) {
        const value = update[role];
        if (value && !sameRole(previous[role], value)) {
            next[role] = value;
            changed = true;
        }
    }
    if (!changed) return;
    availability = next;
    for (const subscriber of availabilitySubscribers) subscriber();
}

/** One acquisition per renderer realm; runtime failures update the same role leaves. */
export function getDesktopHostAvailability(): Promise<DesktopHostAvailability> {
    const current = getDesktopHostAvailabilitySnapshot();
    if (current && availabilityAcquisition === null) {
        return Promise.resolve(current);
    }
    if (availabilityAcquisition === null) {
        availabilityAcquisition = (async () => {
            try {
                // Listen before reading: the native read includes any already-settled panel failure.
                await Promise.all(
                    (['activityOverlay://state', 'desktop_pet_overlay_window_state_changed'] as const).map((event) =>
                        listenDesktopHostEvent<{ availability?: Partial<DesktopHostAvailability> }>(event, payload => {
                            if (payload.availability) publishHostAvailability(payload.availability);
                        }),
                    ),
                );
                const result = await invokeDesktopHost<DesktopHostAvailability>('desktop_host_get_availability');
                publishHostAvailability(result, result);
                return result;
            } catch {
                const result = unavailableHost('host_availability_unavailable');
                publishHostAvailability(result, result);
                return result;
            }
        })();
    }
    return availabilityAcquisition.then(result => availability ?? result);
}

function subscribeHostAvailability(subscriber: () => void): () => void {
    availabilitySubscribers.add(subscriber);
    return () => { availabilitySubscribers.delete(subscriber); };
}

export function useDesktopHostAvailability(): DesktopHostAvailability | null {
    const result = useSyncExternalStore(subscribeHostAvailability, getDesktopHostAvailabilitySnapshot, getDesktopHostAvailabilitySnapshot);
    useEffect(() => { void getDesktopHostAvailability(); }, []);
    return result;
}

export function useDesktopHostRoleAvailability(role: DesktopHostRole): DesktopHostRoleAvailability | null {
    const result = useSyncExternalStore(subscribeHostAvailability, () => getDesktopHostAvailabilitySnapshot()?.[role] ?? null, () => getDesktopHostAvailabilitySnapshot()?.[role] ?? null);
    useEffect(() => { void getDesktopHostAvailability(); }, []);
    return result;
}

export class DesktopHostUnavailableError extends Error {
    readonly code = 'desktop_host_unavailable';
    constructor(readonly role: DesktopHostRole, readonly reason: string) {
        super(reason);
        this.name = 'DesktopHostUnavailableError';
    }
}

export async function requireDesktopHostRole(role: DesktopHostRole): Promise<void> {
    const result = (await getDesktopHostAvailability())[role];
    if (result.kind !== 'available') {
        throw new DesktopHostUnavailableError(role, result.reason);
    }
}
