import * as SplashScreen from 'expo-splash-screen';

import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';

export async function hideAppSplash(): Promise<void> {
    await SplashScreen.hideAsync();
    syncPerformanceTelemetry.recordAppPhase('splash-hidden');
}

/** Releases the native splash on the next animation frame instead of waiting behind a fixed timer. */
export function scheduleHideAppSplashOnNextFrame(): () => void {
    let cancelled = false;
    const run = () => {
        if (cancelled) return;
        void hideAppSplash().catch(() => {});
    };
    if (typeof requestAnimationFrame === 'function') {
        const frame = requestAnimationFrame(run);
        return () => {
            cancelled = true;
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
        };
    }
    const timer = setTimeout(run, 0);
    return () => {
        cancelled = true;
        clearTimeout(timer);
    };
}
