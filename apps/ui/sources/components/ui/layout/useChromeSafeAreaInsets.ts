import * as React from 'react';
import { Dimensions, Platform } from 'react-native';
import * as safeAreaContext from 'react-native-safe-area-context';
import type { EdgeInsets } from 'react-native-safe-area-context';

import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';

type Edge = 'top' | 'bottom' | 'left' | 'right';

const CSS_SAFE_AREA_VAR_PREFIX = '--happier-safe-area-';
const UNKNOWN_VIEWPORT_KEY = 'unknown';
const ZERO_INSETS: EdgeInsets = Object.freeze({ top: 0, bottom: 0, left: 0, right: 0 });

function areInsetsEqual(left: EdgeInsets, right: EdgeInsets): boolean {
    return left.top === right.top
        && left.bottom === right.bottom
        && left.left === right.left
        && left.right === right.right;
}

function normalizeInsets(insets: EdgeInsets): EdgeInsets {
    return hasAnyPositiveInset(insets) ? insets : ZERO_INSETS;
}

const webSafeAreaListeners = new Set<() => void>();
let webSafeAreaSnapshot: EdgeInsets | null = null;

function readStableWebSafeAreaSnapshot(): EdgeInsets {
    const next = normalizeInsets(readWebSafeAreaInsetsFromCss());
    if (webSafeAreaSnapshot && areInsetsEqual(webSafeAreaSnapshot, next)) {
        return webSafeAreaSnapshot;
    }
    webSafeAreaSnapshot = next;
    return next;
}

function handleWebSafeAreaViewportChange(): void {
    const previous = webSafeAreaSnapshot;
    const next = readStableWebSafeAreaSnapshot();
    if (previous && areInsetsEqual(previous, next)) return;
    for (const listener of webSafeAreaListeners) listener();
}

function subscribeWebSafeAreaInsets(listener: () => void): () => void {
    if (webSafeAreaListeners.size === 0) {
        if (webSafeAreaSnapshot === null) {
            readStableWebSafeAreaSnapshot();
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('resize', handleWebSafeAreaViewportChange, { passive: true });
            window.addEventListener('orientationchange', handleWebSafeAreaViewportChange, { passive: true });
        }
    }
    webSafeAreaListeners.add(listener);
    return () => {
        webSafeAreaListeners.delete(listener);
        if (webSafeAreaListeners.size === 0) {
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('resize', handleWebSafeAreaViewportChange);
                window.removeEventListener('orientationchange', handleWebSafeAreaViewportChange);
            }
            webSafeAreaSnapshot = null;
        }
    };
}

function getWebSafeAreaSnapshot(): EdgeInsets {
    return webSafeAreaSnapshot ?? readStableWebSafeAreaSnapshot();
}

function getZeroInsets(): EdgeInsets {
    return ZERO_INSETS;
}

type CachedNativeSafeAreaInsets = Readonly<{
    insets: EdgeInsets;
    viewportKey: string;
}>;

let cachedNativeSafeAreaInsets: CachedNativeSafeAreaInsets | null = null;

function parseCssPx(value: string): number {
    const raw = value.trim();
    if (!raw) return 0;
    const normalized = raw.endsWith('px') ? raw.slice(0, -2) : raw;
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function readWebSafeAreaInsetsFromCss(getComputedStyleFn: ((elt: Element) => CSSStyleDeclaration) | null = null): EdgeInsets {
    if (typeof document === 'undefined') {
        return { top: 0, bottom: 0, left: 0, right: 0 };
    }
    if (typeof getComputedStyleFn !== 'function') {
        if (typeof getComputedStyle !== 'function') {
            return { top: 0, bottom: 0, left: 0, right: 0 };
        }
        getComputedStyleFn = getComputedStyle;
    }

    const body = document.body;
    if (!body || typeof document.createElement !== 'function') {
        return { top: 0, bottom: 0, left: 0, right: 0 };
    }

    // NOTE:
    // CSS custom properties preserve the literal token value (e.g. `env(safe-area-inset-top)`), so reading
    // `getComputedStyle(...).getPropertyValue('--foo')` does not reliably give a computed px value.
    //
    // Instead, create a hidden probe element that references the custom properties in a real CSS property,
    // so `getComputedStyle(probe).paddingTop` returns a resolved px value on iOS Safari.
    const probe = document.createElement('div');
    try {
        const probeStyle = probe.style;
        probeStyle.position = 'absolute';
        probeStyle.visibility = 'hidden';
        probeStyle.pointerEvents = 'none';
        probeStyle.paddingTop = `var(${CSS_SAFE_AREA_VAR_PREFIX}top)`;
        probeStyle.paddingBottom = `var(${CSS_SAFE_AREA_VAR_PREFIX}bottom)`;
        probeStyle.paddingLeft = `var(${CSS_SAFE_AREA_VAR_PREFIX}left)`;
        probeStyle.paddingRight = `var(${CSS_SAFE_AREA_VAR_PREFIX}right)`;

        body.appendChild(probe);
        const styles = getComputedStyleFn(probe);
        return {
            top: parseCssPx(styles.paddingTop ?? ''),
            bottom: parseCssPx(styles.paddingBottom ?? ''),
            left: parseCssPx(styles.paddingLeft ?? ''),
            right: parseCssPx(styles.paddingRight ?? ''),
        };
    } catch {
        return { top: 0, bottom: 0, left: 0, right: 0 };
    } finally {
        try {
            body.removeChild(probe);
        } catch {
            // ignore
        }
    }
}

export function mergeSafeAreaInsets(primary: EdgeInsets, fallback: EdgeInsets): EdgeInsets {
    return {
        top: Math.max(primary.top, fallback.top),
        bottom: Math.max(primary.bottom, fallback.bottom),
        left: Math.max(primary.left, fallback.left),
        right: Math.max(primary.right, fallback.right),
    };
}

function hasAnyPositiveInset(insets: EdgeInsets): boolean {
    return insets.top > 0 || insets.bottom > 0 || insets.left > 0 || insets.right > 0;
}

function createViewportKey(width: number, height: number): string {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return UNKNOWN_VIEWPORT_KEY;
    }

    return `${Math.round(width)}x${Math.round(height)}`;
}

function resolveNativeSafeAreaInsets(
    primary: EdgeInsets,
    fallback: EdgeInsets,
    viewportKey: string,
): EdgeInsets {
    const merged = mergeSafeAreaInsets(primary, fallback);
    if (hasAnyPositiveInset(merged)) {
        cachedNativeSafeAreaInsets = { insets: merged, viewportKey };
        return merged;
    }

    if (cachedNativeSafeAreaInsets?.viewportKey === viewportKey) {
        return mergeSafeAreaInsets(merged, cachedNativeSafeAreaInsets.insets);
    }

    return merged;
}

function useWebChromeSafeAreaInsets(): EdgeInsets {
    const insets = safeAreaContext.useSafeAreaInsets();
    const webFallback = React.useSyncExternalStore(
        subscribeWebSafeAreaInsets,
        getWebSafeAreaSnapshot,
        getZeroInsets,
    );
    const top = Math.max(insets.top, webFallback.top);
    const bottom = Math.max(insets.bottom, webFallback.bottom);
    const left = Math.max(insets.left, webFallback.left);
    const right = Math.max(insets.right, webFallback.right);
    return React.useMemo<EdgeInsets>(
        () => (top === 0 && bottom === 0 && left === 0 && right === 0 ? ZERO_INSETS : { top, bottom, left, right }),
        [top, bottom, left, right],
    );
}

function readCurrentNativeViewportKey(): string {
    try {
        const windowSize = Dimensions.get('window');
        return createViewportKey(windowSize.width, windowSize.height);
    } catch {
        return UNKNOWN_VIEWPORT_KEY;
    }
}

function useNativeChromeSafeAreaInsets(): EdgeInsets {
    const insets = safeAreaContext.useSafeAreaInsets();
    const nativeFallback = React.useMemo<EdgeInsets>(() => {
        const moduleShape = safeAreaContext as unknown as {
            initialWindowMetrics?: unknown;
            default?: { initialWindowMetrics?: unknown };
        };
        const initialWindowMetrics = (() => {
            try {
                const direct = moduleShape.initialWindowMetrics;
                if (direct != null) return direct;
            } catch {
                // ignore
            }
            try {
                const fallback = moduleShape.default?.initialWindowMetrics;
                if (fallback != null) return fallback;
            } catch {
                // ignore
            }
            return null;
        })();
        const initial = (initialWindowMetrics as { insets?: EdgeInsets } | null)?.insets ?? null;
        if (!initial) {
            return ZERO_INSETS;
        }
        const top = typeof initial.top === 'number' ? initial.top : 0;
        const bottom = typeof initial.bottom === 'number' ? initial.bottom : 0;
        const left = typeof initial.left === 'number' ? initial.left : 0;
        const right = typeof initial.right === 'number' ? initial.right : 0;
        return top === 0 && bottom === 0 && left === 0 && right === 0 ? ZERO_INSETS : { top, bottom, left, right };
    }, []);
    const resolved = resolveNativeSafeAreaInsets(
        insets,
        nativeFallback,
        readCurrentNativeViewportKey(),
    );
    return React.useMemo<EdgeInsets>(
        () => (
            resolved.top === 0 && resolved.bottom === 0 && resolved.left === 0 && resolved.right === 0
                ? ZERO_INSETS
                : { top: resolved.top, bottom: resolved.bottom, left: resolved.left, right: resolved.right }
        ),
        [resolved.top, resolved.bottom, resolved.left, resolved.right],
    );
}

export function useChromeSafeAreaInsets(): EdgeInsets {
    if (resolveDesktopWindowContext().chrome === 'destination') {
        return ZERO_INSETS;
    }
    return Platform.OS === 'web'
        ? useWebChromeSafeAreaInsets()
        : useNativeChromeSafeAreaInsets();
}
