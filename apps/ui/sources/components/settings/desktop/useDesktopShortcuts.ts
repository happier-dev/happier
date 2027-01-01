import { useSyncExternalStore } from 'react';

import {
    NativeCaptureError,
    readNativeCaptureShortcuts,
    subscribeNativeCaptureShortcuts,
    type NativeCaptureErrorCode,
    type NativeCaptureShortcutSnapshot,
} from '@/desktop/capture/nativeCapture';
import { desktopHostKind } from '@/utils/platform/desktopHost';

export type CaptureSettingsRead<T> = Readonly<{ status: 'loading' }>
    | Readonly<{ status: 'ready'; value: T }>
    | Readonly<{ status: 'failed'; reason: NativeCaptureErrorCode }>;

export function failedDesktopSettingsRead(error: unknown): CaptureSettingsRead<never> {
    return { status: 'failed', reason: error instanceof NativeCaptureError ? error.code : 'native_failure' };
}

const loading = { status: 'loading' } as const;
let snapshot: CaptureSettingsRead<NativeCaptureShortcutSnapshot> = loading;
const listeners = new Set<() => void>();
let stopWatching: (() => void) | undefined;

function watch() {
    let active = true;
    let receivedEvent = false;
    let stop: (() => void) | undefined;
    const publish = (next: typeof snapshot) => {
        snapshot = next;
        listeners.forEach(listener => listener());
    };
    void subscribeNativeCaptureShortcuts(value => {
        if (!active) return;
        receivedEvent = true;
        publish({ status: 'ready', value });
    }).then(async dispose => {
        if (!active) { dispose(); return; }
        stop = dispose;
        if (receivedEvent) return;
        const value = await readNativeCaptureShortcuts();
        if (active && !receivedEvent) publish({ status: 'ready', value });
    }).catch(error => {
        if (active && !receivedEvent) publish(failedDesktopSettingsRead(error));
    });
    return () => { active = false; stop?.(); snapshot = loading; };
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    stopWatching ??= watch();
    return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopWatching?.();
        stopWatching = undefined;
    };
}

const getSnapshot = () => snapshot;
const getLoading = () => loading;
const subscribeUnsupported = () => () => undefined;

/** Capture and main-window settings observe the same native registration owner. */
export function useDesktopShortcuts() {
    const supported = desktopHostKind() === 'tauri';
    const shortcuts = useSyncExternalStore(
        supported ? subscribe : subscribeUnsupported, supported ? getSnapshot : getLoading, getLoading,
    );
    return { supported, shortcuts };
}
