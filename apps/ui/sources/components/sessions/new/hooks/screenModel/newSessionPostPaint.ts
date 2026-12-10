import * as React from "react";
import { Platform } from "react-native";

/**
 * Schedules non-blocking New Session hydration work after the composer's initial frame paints
 * on web/desktop (where synchronous frame-1 RPCs delay composer paint & focus), and uses a
 * cancellable microtask on native platforms (matching `runAfterInteractionsWithFallback`).
 */
export function scheduleNewSessionAfterFirstPaint(fn: () => void): () => void {
    let cancelled = false;
    const run = () => {
        if (!cancelled) fn();
    };
    if (Platform.OS === "web") {
        if (typeof requestAnimationFrame === "function") {
            const frameId = requestAnimationFrame(run);
            return () => {
                cancelled = true;
                if (typeof cancelAnimationFrame === "function") {
                    cancelAnimationFrame(frameId);
                }
            };
        }
        const timerId = setTimeout(run, 0);
        return () => {
            cancelled = true;
            clearTimeout(timerId);
        };
    }
    queueMicrotask(run);
    return () => {
        cancelled = true;
    };
}

/**
 * Defers non-blocking New Session probes and inventory demands past initial composer paint
 * on web/desktop while keeping the single existing optimistic composer owner.
 */
export function useNewSessionAfterFirstPaint(active: boolean): boolean {
    const defersToNextFrame = Platform.OS === "web";
    const [ready, setReady] = React.useState(() => !defersToNextFrame && active);
    React.useEffect(() => {
        if (!active) {
            setReady(false);
            return;
        }
        if (Platform.OS !== "web") {
            setReady(true);
            return;
        }
        return scheduleNewSessionAfterFirstPaint(() => {
            React.startTransition(() => {
                setReady(true);
            });
        });
    }, [active]);
    return active && ready;
}
