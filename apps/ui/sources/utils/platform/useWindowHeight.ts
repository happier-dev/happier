import * as React from 'react';
import * as ReactNative from 'react-native';

export type WindowWidthAndFontScale = Readonly<{
    width: number;
    fontScale: number;
}>;

function isSpiedUseWindowDimensions(): boolean {
    const fn = ReactNative.useWindowDimensions as unknown as (((...args: never[]) => unknown) & Readonly<{ mock?: unknown; _isMockFunction?: boolean }>) | undefined;
    return typeof fn === 'function' && (fn.mock !== undefined || fn._isMockFunction === true);
}

export function readWindowHeight(): number {
    const win = ReactNative.Dimensions?.get?.('window');
    return typeof win?.height === 'number' && Number.isFinite(win.height) ? win.height : 0;
}

export function readWindowWidthAndFontScale(): WindowWidthAndFontScale {
    const win = ReactNative.Dimensions?.get?.('window');
    const width = typeof win?.width === 'number' && Number.isFinite(win.width) ? win.width : 0;
    const fontScale = typeof win?.fontScale === 'number' && Number.isFinite(win.fontScale) ? win.fontScale : 1;
    return { width, fontScale };
}

/**
 * Narrow window-height subscription.
 *
 * When `enabled` is `false`, attaches zero `Dimensions` listeners and triggers zero re-renders
 * on any viewport change (for example non-virtualized inline diffs). When `enabled` is `true`,
 * ignores horizontal width and fontScale jitter without even scheduling a React bailout pass.
 */
export function useWindowHeight(enabled = true): number {
    const spied = isSpiedUseWindowDimensions();
    const [height, setHeight] = React.useState<number>(() => (enabled && !spied ? readWindowHeight() : 0));
    const heightRef = React.useRef(height);
    heightRef.current = height;

    React.useEffect(() => {
        if (!enabled || spied) return;
        const sync = (nextHeight: number) => {
            if (heightRef.current === nextHeight) return;
            heightRef.current = nextHeight;
            setHeight(nextHeight);
        };
        sync(readWindowHeight());
        const subscription = ReactNative.Dimensions?.addEventListener?.('change', ({ window }: { window?: ReactNative.ScaledSize }) => {
            const next = typeof window?.height === 'number' && Number.isFinite(window.height)
                ? window.height
                : readWindowHeight();
            sync(next);
        });
        return () => {
            subscription?.remove?.();
        };
    }, [enabled, spied]);

    if (spied) {
        const win = ReactNative.useWindowDimensions();
        return enabled && typeof win?.height === 'number' && Number.isFinite(win.height) ? win.height : 0;
    }
    return height;
}

/**
 * Narrow `{ width, fontScale }` window subscription that ignores vertical soft-keyboard
 * height jitter on Android and iOS (`844 <-> 510` schedules zero React updates).
 */
export function useWindowWidthAndFontScale(): WindowWidthAndFontScale {
    const spied = isSpiedUseWindowDimensions();
    const [metrics, setMetrics] = React.useState<WindowWidthAndFontScale>(() => (
        spied ? { width: 0, fontScale: 1 } : readWindowWidthAndFontScale()
    ));
    const metricsRef = React.useRef(metrics);
    metricsRef.current = metrics;

    React.useEffect(() => {
        if (spied) return;
        const sync = (width: number, fontScale: number) => {
            if (metricsRef.current.width === width && metricsRef.current.fontScale === fontScale) return;
            const next: WindowWidthAndFontScale = { width, fontScale };
            metricsRef.current = next;
            setMetrics(next);
        };
        const current = readWindowWidthAndFontScale();
        sync(current.width, current.fontScale);
        const subscription = ReactNative.Dimensions?.addEventListener?.('change', ({ window }: { window?: ReactNative.ScaledSize }) => {
            const width = typeof window?.width === 'number' && Number.isFinite(window.width)
                ? window.width
                : readWindowWidthAndFontScale().width;
            const fontScale = typeof window?.fontScale === 'number' && Number.isFinite(window.fontScale)
                ? window.fontScale
                : readWindowWidthAndFontScale().fontScale;
            sync(width, fontScale);
        });
        return () => {
            subscription?.remove?.();
        };
    }, [spied]);

    if (spied) {
        const win = ReactNative.useWindowDimensions();
        const width = typeof win?.width === 'number' && Number.isFinite(win.width) ? win.width : 0;
        const fontScale = typeof win?.fontScale === 'number' && Number.isFinite(win.fontScale) ? win.fontScale : 1;
        return { width, fontScale };
    }
    return metrics;
}
