import * as React from 'react';
import { Platform, type View } from 'react-native';
import { isEligibleFocusTarget, resolveHappierTabKeySelection } from '@happier-dev/plugin-ui/presentation';

import { WEB_MENU_ROW_SELECTOR } from '@/keyboard/webFocusableElements';

// Include the real controls in destination, pin, footer and More compositions.
// Eligibility stays with the shared focus owner; tabindex=-1 is how roving
// controls leave the page's Tab order, not a reason to omit them from arrows. A menu's rows include its choices.
const RAIL_CONTROLS = `button, a[href], [role="button"], [role="link"], [role="checkbox"], [role="radio"], ${WEB_MENU_ROW_SELECTOR}`;

type ViewInstance = React.ComponentRef<typeof View>;

/** A vertical list of controls (a rail, a ⋯ menu) as one Tab stop. Manual activation: arrows move focus; activation runs the control's existing press action. */
export function useVerticalRailNavigation(forwardedRef?: React.Ref<ViewInstance>): React.RefCallback<ViewInstance> {
    const detach = React.useRef<(() => void) | null>(null);
    const attach = React.useCallback((node: ViewInstance | null) => {
        detach.current?.();
        detach.current = null;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
        if (Platform.OS !== 'web' || typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) return;
        const root: HTMLElement = node;
        let lastFocused: HTMLElement | null = null;
        const originalTabIndexes = new Map<HTMLElement, string | null>();
        const restore = (control: HTMLElement, original: string | null) => {
            if (original === null) control.removeAttribute('tabindex');
            else control.setAttribute('tabindex', original);
        };
        const controls = () => Array.from(root.querySelectorAll<HTMLElement>(RAIL_CONTROLS));
        const reconcile = () => {
            const all = controls();
            // Tail slots reparent the same More button into the title strip.
            // Once it leaves this rail it regains its ordinary Tab behavior.
            for (const [control, original] of originalTabIndexes) {
                if (root.contains(control)) continue;
                restore(control, original);
                originalTabIndexes.delete(control);
            }
            const eligible = all.filter(control => isEligibleFocusTarget(control));
            const focused = eligible.find(control => control === root.ownerDocument.activeElement);
            const selected = eligible.find(control => control.getAttribute('aria-pressed') === 'true'
                || control.getAttribute('aria-selected') === 'true'
                || (control.hasAttribute('aria-current') && control.getAttribute('aria-current') !== 'false'));
            const target = focused ?? (lastFocused && eligible.includes(lastFocused) ? lastFocused : null) ?? selected ?? eligible[0];
            for (const control of all) {
                if (!originalTabIndexes.has(control)) originalTabIndexes.set(control, control.getAttribute('tabindex'));
                const nextIndex = control === target ? 0 : -1;
                if (control.tabIndex !== nextIndex) control.tabIndex = nextIndex;
            }
            return eligible;
        };
        const focus = (event: FocusEvent) => {
            const target = event.target;
            if (!(target instanceof HTMLElement) || !target.matches(RAIL_CONTROLS) || !isEligibleFocusTarget(target)) return;
            lastFocused = target;
            reconcile();
        };
        const keydown = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            // RNW's role=link pressables handle Enter but leave Space to scroll.
            // Within a rail Space activates the visited destination too. Buttons
            // retain their own responder/browser activation without a second click.
            if (event.key === ' ' || event.key === 'Spacebar') {
                const target = event.target;
                if (target instanceof HTMLElement && target.matches('a[href], [role="link"]') && isEligibleFocusTarget(target)) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!event.repeat) target.click();
                }
                return;
            }
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
            const eligible = reconcile();
            const currentIndex = eligible.findIndex(control => control === event.target);
            if (currentIndex < 0) return;
            const nextIndex = resolveHappierTabKeySelection({
                tabs: eligible, currentIndex, key: event.key, rtl: false, orientation: 'vertical',
            });
            const target = nextIndex === null ? null : eligible[nextIndex];
            if (!target) return;
            event.preventDefault();
            event.stopPropagation();
            target.focus();
        };
        root.addEventListener('focusin', focus);
        root.addEventListener('keydown', keydown);
        // Descendant-owned controls can arrive without re-rendering the rail.
        // Badge/text mutations do not change this control inventory, and hidden retained rails
        // defer reconciliation until visible/focused/interacted.
        const observer = new MutationObserver(records => {
            if (!root.isConnected) return;
            const checkVisibility = (root as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
            if (typeof checkVisibility === 'function' && !checkVisibility.call(root)) return;
            if (records.some(record => record.type === 'attributes'
                || [...record.addedNodes, ...record.removedNodes].some(changed => changed instanceof Element
                    && (changed.matches(RAIL_CONTROLS) || changed.querySelector(RAIL_CONTROLS))))) reconcile();
        });
        observer.observe(root, { subtree: true, childList: true, attributes: true,
            attributeFilter: ['disabled', 'aria-disabled', 'aria-pressed', 'aria-selected', 'aria-current', 'hidden', 'aria-hidden', 'inert'] });
        reconcile();
        detach.current = () => {
            observer.disconnect();
            root.removeEventListener('focusin', focus);
            root.removeEventListener('keydown', keydown);
            for (const [control, original] of originalTabIndexes) restore(control, original);
        };
    }, [forwardedRef]);
    return attach;
}
