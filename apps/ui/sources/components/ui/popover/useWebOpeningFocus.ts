import * as React from 'react';
import { Platform } from 'react-native';
import { isHappierFocusVisible } from '@happier-dev/plugin-ui/presentation';

const WEB_OPENING_FOCUS_SELECTOR = [
    'button:not([disabled])',
    '[href]',
    'input:not([disabled])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(',');

export type FocusableForOpen = { focus?: (options?: FocusOptions) => void };

/**
 * Moves focus into an opening overlay without scrolling. The popover is focused before it is
 * measured and placed, so a scrolling focus makes the browser scroll the page to reveal the
 * still-unplaced popover: the whole app jumps sideways for a frame and then snaps back.
 */
export function focusWithoutScrolling(target: FocusableForOpen): void {
    if (Platform.OS === 'web') target.focus?.({ preventScroll: true });
    else target.focus?.();
}

/** Give a keyboard opening one chance to take focus, even if its content mounts later. */
export function useWebOpeningFocus(openingKey: string | true | null, options: Readonly<{
    getContentDomElement: () => HTMLElement | null;
    focusInitialTarget?: () => boolean;
}>): void {
    const openingFocus = React.useRef(options);
    openingFocus.current = options;

    // Arm cancellation in the opening commit, before the browser can deliver
    // input to the still-focused field while the asynchronous content is empty.
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || openingKey === null || typeof document === 'undefined') {
            return;
        }

        let pending = true;
        const stopPendingFocus = () => {
            pending = false;
            observer?.disconnect();
            document.removeEventListener('keydown', stopPendingFocus, true);
            document.removeEventListener('pointerdown', stopPendingFocus, true);
            document.removeEventListener('input', stopPendingFocus, true);
            document.removeEventListener('focusin', stopPendingFocus, true);
        };

        const focusFirstInteractiveDescendant = () => {
            if (!pending) return;

            const content = openingFocus.current.getContentDomElement();
            const activeElement = document.activeElement;
            if (content && activeElement && content.contains(activeElement)) {
                stopPendingFocus();
                return;
            }

            // Menus nominate their roving row through the adapter. Prefer it
            // over generic DOM discovery so controlled radio selection and
            // initial keyboard focus remain one fact.
            if (openingFocus.current.focusInitialTarget?.()) {
                stopPendingFocus();
                return;
            }

            const focusableCandidates = content
                ? Array.from(content.querySelectorAll<HTMLElement>(WEB_OPENING_FOCUS_SELECTOR)).filter((candidate) => (
                    candidate.getAttribute('aria-disabled') !== 'true'
                    && !candidate.hasAttribute('disabled')
                ))
                : [];
            const target = focusableCandidates.find((candidate) => (
                candidate.getAttribute('aria-selected') === 'true'
            // A roving list offers one Tab stop, on its current choice; its other buttons match too.
            )) ?? focusableCandidates.find((candidate) => candidate.tabIndex >= 0) ?? focusableCandidates[0] ?? null;
            if (target) {
                focusWithoutScrolling(target);
                stopPendingFocus();
            }
        };

        // Content may mount after an asynchronous options read, or in a portal
        // committed after this effect. Observe readiness until the opening focus
        // intent is fulfilled; any subsequent user input/focus cancels it.
        const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(focusFirstInteractiveDescendant);
        observer?.observe(openingFocus.current.getContentDomElement() ?? document.documentElement, {
            childList: true, subtree: true, attributes: true,
            attributeFilter: ['disabled', 'aria-disabled', 'tabindex', 'aria-selected'],
        });
        document.addEventListener('keydown', stopPendingFocus, true);
        document.addEventListener('pointerdown', stopPendingFocus, true);
        document.addEventListener('input', stopPendingFocus, true);
        document.addEventListener('focusin', stopPendingFocus, true);
        focusFirstInteractiveDescendant();
        return stopPendingFocus;
        // Rendered options and focus adapters may change while this intent is
        // pending or cancelled. Only a new opening intent may arm it again.
    }, [openingKey]);
}

/** Phone presentations transfer focus into the body after a keyboard opening. */
export function usePhonePopoverOpeningFocus(
    open: boolean,
    autoFocusOnOpen: boolean | undefined,
    initialFocusRef: React.RefObject<FocusableForOpen | null> | undefined,
): React.RefObject<HTMLDivElement | null> {
    const bodyRef = React.useRef<HTMLDivElement>(null);
    const keyboardOpening = React.useMemo(
        () => Platform.OS === 'web' && open && autoFocusOnOpen === true && isHappierFocusVisible(),
        [open, autoFocusOnOpen],
    );
    useWebOpeningFocus(keyboardOpening ? true : null, {
        getContentDomElement: () => bodyRef.current,
        focusInitialTarget: () => {
            const target = initialFocusRef?.current;
            if (typeof target?.focus !== 'function') return false;
            focusWithoutScrolling(target);
            return true;
        },
    });
    return bodyRef;
}
