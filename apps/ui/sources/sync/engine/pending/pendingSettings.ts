import { Platform } from 'react-native';

import { runAfterInteractionsWithFallback } from '@/utils/timing/runAfterInteractionsWithFallback';

type PendingFlushTimer = ReturnType<typeof setTimeout>;

export const ACCOUNT_SETTINGS_QUIET_FLUSH_DELAY_MS = 900;

type ScheduleDebouncedPendingSettingsFlushParams = {
    getTimer: () => PendingFlushTimer | null;
    setTimer: (timer: PendingFlushTimer) => void;
    markDirty: () => void;
    consumeDirty: () => boolean;
    flush: () => void;
    delayMs: number;
};

export function scheduleDebouncedPendingSettingsFlush({
    getTimer,
    setTimer,
    markDirty,
    consumeDirty,
    flush,
    delayMs,
}: ScheduleDebouncedPendingSettingsFlushParams) {
    const timer = getTimer();
    if (timer) {
        clearTimeout(timer);
    }

    markDirty();

    // Several changes right after each other go to the Home together. They are stored on this device at once.
    setTimer(
        setTimeout(() => {
            if (!consumeDirty()) {
                return;
            }

            if (Platform.OS === 'web') {
                flush();
            } else {
                // Timeout fallback guarantees the flush still runs when
                // interactions never settle (hang class).
                runAfterInteractionsWithFallback(flush);
            }
        }, delayMs),
    );
}
