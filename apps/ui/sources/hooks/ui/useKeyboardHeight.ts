import * as React from 'react';

import { useAppShellBottomInset } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { resolveKeyboardHeightWithinScaffold } from '@/components/sessions/keyboardAvoidance/composerKeyboardGeometry';

import { isWebMobileHost } from '@/utils/platform/webMobileHeuristics';

import { resolveWebVisualViewportKeyboardInset } from './resolveWebVisualViewportKeyboardInset';

type EditableElement = Element & {
    isContentEditable?: boolean;
};

function isEditableElementFocused(element: Element | null): boolean {
    if (element == null) return false;
    if ((element as EditableElement).isContentEditable === true) return true;
    const tagName = typeof element.tagName === 'string' ? element.tagName.toLowerCase() : '';
    if (tagName === 'textarea') return true;
    if (tagName !== 'input') return false;
    const input = element as HTMLInputElement;
    return input.disabled !== true && input.readOnly !== true;
}

function readWebKeyboardHeight(): number {
    if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
    const visualViewport = window.visualViewport;
    if (visualViewport == null) return 0;

    return resolveWebVisualViewportKeyboardInset({
        layoutViewportHeight: window.innerHeight,
        visualViewportHeight: visualViewport.height,
        visualViewportOffsetTop: visualViewport.offsetTop,
        isEditableElementFocused: isEditableElementFocused(document.activeElement),
        isMobileLikeHost: isWebMobileHost(),
    });
}

const listeners = new Set<() => void>();
let currentHeight = 0;
let initialized = false;
let detachSharedListeners: (() => void) | null = null;

function publishHeight(next: number): void {
    if (next === currentHeight) return;
    currentHeight = next;
    for (const listener of listeners) listener();
}

function attachSharedListeners(): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') return () => {};

    let frame = 0;
    const win = window;
    const doc = document;
    const visualViewport = win.visualViewport;

    const scheduleUpdate = () => {
        if (frame !== 0 && typeof win.cancelAnimationFrame === 'function') {
            win.cancelAnimationFrame(frame);
            frame = 0;
        }
        if (typeof win.requestAnimationFrame === 'function') {
            frame = win.requestAnimationFrame(() => {
                frame = 0;
                publishHeight(readWebKeyboardHeight());
            });
            return;
        }
        publishHeight(readWebKeyboardHeight());
    };

    currentHeight = readWebKeyboardHeight();
    initialized = true;
    scheduleUpdate();

    visualViewport?.addEventListener('resize', scheduleUpdate, { passive: true });
    visualViewport?.addEventListener('scroll', scheduleUpdate, { passive: true });
    win.addEventListener('resize', scheduleUpdate, { passive: true });
    doc.addEventListener('focusin', scheduleUpdate);
    doc.addEventListener('focusout', scheduleUpdate);

    return () => {
        if (frame !== 0 && typeof win.cancelAnimationFrame === 'function') {
            win.cancelAnimationFrame(frame);
            frame = 0;
        }
        visualViewport?.removeEventListener('resize', scheduleUpdate);
        visualViewport?.removeEventListener('scroll', scheduleUpdate);
        win.removeEventListener('resize', scheduleUpdate);
        doc.removeEventListener('focusin', scheduleUpdate);
        doc.removeEventListener('focusout', scheduleUpdate);
    };
}

export function subscribeWebKeyboardHeight(listener: () => void): () => void {
    if (listeners.size === 0 && detachSharedListeners === null) {
        detachSharedListeners = attachSharedListeners();
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
            detachSharedListeners?.();
            detachSharedListeners = null;
            initialized = false;
            currentHeight = 0;
        }
    };
}

export function getWebKeyboardHeightSnapshot(): number {
    if (!initialized) {
        currentHeight = readWebKeyboardHeight();
        initialized = true;
    }
    return currentHeight;
}

function getServerKeyboardHeightSnapshot(): number {
    return 0;
}

export function useKeyboardHeight(relativeTo: 'window' | 'layout' = 'window'): number {
    const shellBottomInset = useAppShellBottomInset();
    const height = React.useSyncExternalStore(
        subscribeWebKeyboardHeight,
        getWebKeyboardHeightSnapshot,
        getServerKeyboardHeightSnapshot,
    );
    return resolveKeyboardHeightWithinScaffold(height, relativeTo === 'layout' ? shellBottomInset : 0);
}

function getKeyboardOpenSnapshot(): boolean {
    return getWebKeyboardHeightSnapshot() > 0;
}

function getServerKeyboardOpenSnapshot(): boolean {
    return false;
}

/** Boolean soft-keyboard visibility signal; re-renders only on open/closed transitions. */
export function useKeyboardOpen(): boolean {
    return React.useSyncExternalStore(
        subscribeWebKeyboardHeight,
        getKeyboardOpenSnapshot,
        getServerKeyboardOpenSnapshot,
    );
}
