import * as React from 'react';
import { Dimensions } from 'react-native';

import { useSetting } from '@/sync/domains/state/storage';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import {
    applyTranscriptDensityOverlay,
    resolveTranscriptDensity,
    type TranscriptDensity,
    type TranscriptDensitySettingKey,
} from '@/sync/domains/settings/transcriptDensity';
import type { Settings } from '@/sync/domains/settings/settings';
import { getDeviceType } from '@/utils/platform/responsive';

let cachedWindowDeviceType: 'phone' | 'tablet' | null = null;
let stopWindowClassWatch: (() => void) | null = null;
const windowClassListeners = new Set<() => void>();

function readWindowDeviceTypeSnapshot(): 'phone' | 'tablet' {
    if (stopWindowClassWatch !== null && cachedWindowDeviceType !== null) {
        return cachedWindowDeviceType;
    }
    return getDeviceType();
}

function subscribeWindowClass(notify: () => void): () => void {
    if (windowClassListeners.size === 0) {
        cachedWindowDeviceType = getDeviceType();
        const subscription = Dimensions.addEventListener('change', () => {
            const next = getDeviceType();
            if (next === cachedWindowDeviceType) return;
            cachedWindowDeviceType = next;
            for (const listener of windowClassListeners) {
                listener();
            }
        });
        stopWindowClassWatch = () => {
            subscription?.remove();
        };
    }
    windowClassListeners.add(notify);
    return () => {
        windowClassListeners.delete(notify);
        if (windowClassListeners.size === 0) {
            stopWindowClassWatch?.();
            stopWindowClassWatch = null;
            cachedWindowDeviceType = null;
        }
    };
}

/**
 * The window class from the responsive owner, as a store: readers render only when the class flips, never on
 * every resize, so a transcript row can read its density without joining the window's resize stream.
 */
export function useWindowDeviceType(): 'phone' | 'tablet' {
    return React.useSyncExternalStore(subscribeWindowClass, readWindowDeviceTypeSnapshot, getDeviceType);
}

/** The transcript's density on this device now: the saved choice, with Auto resolved by the window class. */
export function useTranscriptDensity(): TranscriptDensity {
    const preference = useLocalSetting('transcriptDensity');
    const deviceType = useWindowDeviceType();
    return resolveTranscriptDensity(preference, deviceType);
}

/**
 * A transcript setting as the transcript reads it: the saved value with this device's density applied
 * (`applyTranscriptDensityOverlay`). Every transcript reader of these keys reads them here, so no consumer
 * branches on the device itself. Settings pages read the saved value (`useSettingMutable`) to edit it.
 */
export function useTranscriptSetting<K extends TranscriptDensitySettingKey>(key: K): Settings[K] {
    const value = useSetting(key);
    const density = useTranscriptDensity();
    return applyTranscriptDensityOverlay(key, value, density);
}
