import { invokeDesktopHost, isDesktopHost, listenDesktopHostEvent } from '@/utils/platform/desktopHost';

export const DESKTOP_WINDOW_CHROME_POLICY_COMMAND = 'desktop_get_window_chrome_policy';
export const DESKTOP_WINDOW_SET_NATIVE_TITLE_BAR_COMMAND = 'desktop_set_native_title_bar';
export const DESKTOP_WINDOW_STATE_COMMAND = 'desktop_get_window_state';
export const DESKTOP_WINDOW_SET_TITLE_COMMAND = 'desktop_set_window_title';
export const DESKTOP_WINDOW_MINIMIZE_COMMAND = 'desktop_minimize_window';
export const DESKTOP_WINDOW_TOGGLE_MAXIMIZE_COMMAND = 'desktop_toggle_window_maximize';
export const DESKTOP_WINDOW_CLOSE_COMMAND = 'desktop_close_window';
export const DESKTOP_WINDOW_START_DRAGGING_COMMAND = 'desktop_start_window_dragging';

export const DESKTOP_WINDOW_EVENTS = {
    state: 'desktopWindow://state',
    chromePolicy: 'desktopWindow://chromePolicy',
} as const;

export type DesktopWindowChromeStrategy =
    | 'none'
    | 'native-macos-traffic-lights'
    | 'native-windows-frame'
    | 'custom-controls';

export interface DesktopWindowChromePolicy {
    strategy: DesktopWindowChromeStrategy;
    readFailed?: true;
    canSetNativeTitleBar?: boolean;
    nativeTitleBarPersistenceError?: boolean;
    /** Saved choice when a host can apply the frame only on next window creation. */
    useNativeTitleBar?: boolean;
    nativeTitleBarRestartRequired?: boolean;
}

export interface DesktopWindowState {
    isMaximized: boolean;
    isFullscreen: boolean;
}

const DISABLED_DESKTOP_WINDOW_CHROME_POLICY: DesktopWindowChromePolicy = {
    strategy: 'none',
};

const DEFAULT_DESKTOP_WINDOW_STATE: DesktopWindowState = {
    isMaximized: false,
    isFullscreen: false,
};

function normalizeDesktopWindowChromePolicy(value: unknown): DesktopWindowChromePolicy {
    const strategy = typeof (value as DesktopWindowChromePolicy | null)?.strategy === 'string'
        ? (value as DesktopWindowChromePolicy).strategy
        : 'none';

    if (
        strategy !== 'none'
        && strategy !== 'native-macos-traffic-lights'
        && strategy !== 'native-windows-frame'
        && strategy !== 'custom-controls'
    ) {
        return DISABLED_DESKTOP_WINDOW_CHROME_POLICY;
    }

    const payload = value as Partial<DesktopWindowChromePolicy>;
    return {
        strategy,
        ...(payload.canSetNativeTitleBar === true ? { canSetNativeTitleBar: true } : {}),
        ...(payload.nativeTitleBarPersistenceError === true ? { nativeTitleBarPersistenceError: true } : {}),
        ...(typeof payload.useNativeTitleBar === 'boolean' ? { useNativeTitleBar: payload.useNativeTitleBar } : {}),
        ...(payload.nativeTitleBarRestartRequired === true ? { nativeTitleBarRestartRequired: true } : {}),
    };
}

const chromePolicyListeners = new Set<(policy: DesktopWindowChromePolicy) => void>();
let retainedChromePolicy: DesktopWindowChromePolicy | null = null;
let chromePolicyInFlight: Promise<DesktopWindowChromePolicy> | null = null;
let chromePolicyEventSubscription: Promise<(() => void) | null> | null = null;

function publishDesktopWindowChromePolicy(policy: DesktopWindowChromePolicy): void {
    if (chromePolicyListeners.size === 0) return;
    retainedChromePolicy = policy;
    for (const listener of chromePolicyListeners) listener(policy);
}

export function getCachedDesktopWindowChromePolicy(): DesktopWindowChromePolicy | null {
    if (!isDesktopHost()) {
        return DISABLED_DESKTOP_WINDOW_CHROME_POLICY;
    }
    return chromePolicyListeners.size > 0 ? retainedChromePolicy : null;
}

export function subscribeDesktopWindowChromePolicy(listener: (policy: DesktopWindowChromePolicy) => void): () => void {
    chromePolicyListeners.add(listener);
    if (chromePolicyEventSubscription === null && isDesktopHost()) {
        const subscription = listenDesktopHostEvent<unknown>(DESKTOP_WINDOW_EVENTS.chromePolicy, (payload) => {
            if (chromePolicyEventSubscription === subscription) {
                publishDesktopWindowChromePolicy(normalizeDesktopWindowChromePolicy(payload));
            }
        }).catch(() => null);
        chromePolicyEventSubscription = subscription;
    }
    return () => {
        chromePolicyListeners.delete(listener);
        if (chromePolicyListeners.size === 0) {
            retainedChromePolicy = null;
            const subscription = chromePolicyEventSubscription;
            chromePolicyEventSubscription = null;
            void subscription?.then((unlisten) => unlisten?.()).catch(() => {});
        }
    };
}

export function desktopWindowChromeUsesAppDragRegions(policy: DesktopWindowChromePolicy): boolean {
    return policy.strategy === 'custom-controls' || policy.strategy === 'native-macos-traffic-lights';
}

export async function setDesktopNativeTitleBar(useNativeTitleBar: boolean): Promise<DesktopWindowChromePolicy> {
    const policy = normalizeDesktopWindowChromePolicy(await invokeDesktopHost<unknown>(
        DESKTOP_WINDOW_SET_NATIVE_TITLE_BAR_COMMAND, { useNativeTitleBar },
    ));
    if (policy.canSetNativeTitleBar !== true) {
        throw new Error('Native title bar preference is unavailable');
    }
    // The caller gets the same effective policy that native sends to its peers.
    publishDesktopWindowChromePolicy(policy);
    return policy;
}

function normalizeDesktopWindowState(value: unknown): DesktopWindowState {
    return {
        isMaximized: (value as DesktopWindowState | null)?.isMaximized === true,
        isFullscreen: (value as DesktopWindowState | null)?.isFullscreen === true,
    };
}

async function resolveDesktopWindowChromePolicy(): Promise<DesktopWindowChromePolicy> {
    if (!isDesktopHost()) {
        retainedChromePolicy = null;
        return DISABLED_DESKTOP_WINDOW_CHROME_POLICY;
    }

    if (chromePolicyListeners.size > 0 && retainedChromePolicy !== null) {
        return retainedChromePolicy;
    }

    if (chromePolicyInFlight !== null) {
        return chromePolicyInFlight;
    }

    const request = (async () => {
        try {
            // Listen before reading so a change from a peer is visible during the first read.
            if (chromePolicyEventSubscription) await chromePolicyEventSubscription;
            if (retainedChromePolicy !== null) return retainedChromePolicy;
            const resolved = normalizeDesktopWindowChromePolicy(
                await invokeDesktopHost<DesktopWindowChromePolicy>(DESKTOP_WINDOW_CHROME_POLICY_COMMAND),
            );
            if (retainedChromePolicy === null) {
                publishDesktopWindowChromePolicy(resolved);
            }
            return retainedChromePolicy ?? resolved;
        } catch {
            return retainedChromePolicy ?? { strategy: 'none', readFailed: true };
        } finally {
            // Only one read is ever under way: a second caller joins it above.
            chromePolicyInFlight = null;
        }
    })();

    chromePolicyInFlight = request;
    return request;
}

function desktopWindowChromePolicySupportsControls(
    policy: DesktopWindowChromePolicy,
): boolean {
    return policy.strategy !== 'none';
}

async function invokeDesktopWindowCommand(command: string): Promise<boolean> {
    const policy = await resolveDesktopWindowChromePolicy();
    if (!desktopWindowChromePolicySupportsControls(policy)) {
        return false;
    }

    try {
        return (await invokeDesktopHost<boolean>(command)) === true;
    } catch {
        return false;
    }
}

async function getDesktopWindowStateForPolicy(
    policy: DesktopWindowChromePolicy,
): Promise<DesktopWindowState> {
    if (!desktopWindowChromePolicySupportsControls(policy)) {
        return DEFAULT_DESKTOP_WINDOW_STATE;
    }

    try {
        return normalizeDesktopWindowState(
            await invokeDesktopHost<DesktopWindowState>(DESKTOP_WINDOW_STATE_COMMAND),
        );
    } catch {
        return DEFAULT_DESKTOP_WINDOW_STATE;
    }
}

export async function getDesktopWindowChromePolicy(): Promise<DesktopWindowChromePolicy> {
    return resolveDesktopWindowChromePolicy();
}

export async function setDesktopWindowTitle(title: string): Promise<void> {
    if (!isDesktopHost()) {
        return;
    }

    await invokeDesktopHost<void>(DESKTOP_WINDOW_SET_TITLE_COMMAND, { title });
}

export async function minimizeDesktopWindow(): Promise<void> {
    await invokeDesktopWindowCommand(DESKTOP_WINDOW_MINIMIZE_COMMAND);
}

export async function toggleDesktopWindowMaximize(): Promise<void> {
    await invokeDesktopWindowCommand(DESKTOP_WINDOW_TOGGLE_MAXIMIZE_COMMAND);
}

export async function closeDesktopWindow(): Promise<boolean> {
    return invokeDesktopWindowCommand(DESKTOP_WINDOW_CLOSE_COMMAND);
}

export async function startDesktopWindowDragging(): Promise<void> {
    await invokeDesktopWindowCommand(DESKTOP_WINDOW_START_DRAGGING_COMMAND);
}

export async function getDesktopWindowState(): Promise<DesktopWindowState> {
    return getDesktopWindowStateForPolicy(await resolveDesktopWindowChromePolicy());
}

const windowStateListeners = new Set<(state: DesktopWindowState) => void>();
let sharedWindowState: DesktopWindowState | null = null;
let sharedWindowStateInit: Promise<void> | null = null;
let sharedWindowStateUnlisten: (() => void) | null = null;
let sharedWindowStateEpoch = 0;

function publishSharedWindowState(next: DesktopWindowState): void {
    sharedWindowState = next;
    for (const listener of windowStateListeners) {
        listener(next);
    }
}

export async function listenDesktopWindowState(
    handler: (state: DesktopWindowState) => void,
): Promise<() => Promise<void>> {
    const policy = await resolveDesktopWindowChromePolicy();
    if (!desktopWindowChromePolicySupportsControls(policy)) {
        handler(DEFAULT_DESKTOP_WINDOW_STATE);
        return async () => {};
    }

    let disposed = false;
    let delivered = false;
    const listener = (state: DesktopWindowState) => {
        if (disposed) return;
        delivered = true;
        handler(state);
    };
    windowStateListeners.add(listener);

    if (sharedWindowState !== null) {
        listener(sharedWindowState);
    } else if (sharedWindowStateInit === null) {
        const epoch = sharedWindowStateEpoch;
        let receivedLiveEvent = false;
        const init = (async () => {
            const [initialState, unlisten] = await Promise.all([
                getDesktopWindowStateForPolicy(policy),
                listenDesktopHostEvent<DesktopWindowState>(
                    DESKTOP_WINDOW_EVENTS.state,
                    (payload) => {
                        if (sharedWindowStateEpoch !== epoch) return;
                        receivedLiveEvent = true;
                        publishSharedWindowState(normalizeDesktopWindowState(payload));
                    },
                ).catch(() => null),
            ]);

            if (sharedWindowStateEpoch !== epoch) {
                if (unlisten) {
                    try {
                        await unlisten();
                    } catch {
                        // Keep teardown resilient during window shutdown and test fakes.
                    }
                }
                return;
            }

            sharedWindowStateUnlisten = unlisten;
            if (!receivedLiveEvent) {
                publishSharedWindowState(initialState);
            }
        })();
        sharedWindowStateInit = init;
    }

    if (sharedWindowStateInit !== null) {
        await sharedWindowStateInit;
    }
    if (!disposed && !delivered) {
        listener(sharedWindowState ?? DEFAULT_DESKTOP_WINDOW_STATE);
    }

    return async () => {
        if (disposed) return;
        disposed = true;
        windowStateListeners.delete(listener);
        if (windowStateListeners.size === 0) {
            sharedWindowStateEpoch += 1;
            sharedWindowState = null;
            sharedWindowStateInit = null;
            const unlisten = sharedWindowStateUnlisten;
            sharedWindowStateUnlisten = null;
            if (unlisten) {
                try {
                    await unlisten();
                } catch {
                    // Keep teardown resilient during window shutdown and test fakes.
                }
            }
        }
    };
}
