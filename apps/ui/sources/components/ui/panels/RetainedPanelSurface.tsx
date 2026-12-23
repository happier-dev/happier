import * as React from 'react';
import { Platform, View } from 'react-native';
import { Freeze } from 'react-freeze';
import { StyleSheet } from 'react-native-unistyles';

import { PluginSurfaceFocusEligibilityProvider, useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';

/**
 * `flow` fills the height its host gives it (a pane). `content` takes its own content's height, for a surface that sits
 * in a page's scroll with other blocks after it (a page's tab body and the block that closes it).
 */
type RetainedPanelSurfaceMode = 'absolute-overlay' | 'flow' | 'content';

const WebInertView = View as React.ComponentType<
    React.ComponentPropsWithRef<typeof View> & Pick<React.HTMLAttributes<HTMLElement>, 'inert'>
>;

const RETAINED_SCROLL_ROOT = 'data-retained-panel-surface';

type RetainedScrollPosition = { top: number; left: number; maxTop: number };

function readScrollPosition(node: HTMLElement): RetainedScrollPosition {
    return { top: node.scrollTop, left: node.scrollLeft, maxTop: Math.max(0, node.scrollHeight - node.clientHeight) };
}

/** Hidden DOM moves can reset native scroll offsets without a scroll event. Keep only presented view state. */
function useRetainedWebScroll(active: boolean, isWeb: boolean) {
    const presented = useLayoutPresentationActive() && active;
    const rootRef = React.useRef<HTMLElement | null>(null);
    const [positions] = React.useState(() => ({ current: new Map<HTMLElement, RetainedScrollPosition>() }));
    const attach = React.useCallback((node: React.ComponentRef<typeof View> | null) => {
        if (!isWeb || typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) {
            rootRef.current = null;
            return;
        }
        node.setAttribute(RETAINED_SCROLL_ROOT, '');
        rootRef.current = node;
    }, [isWeb]);

    React.useLayoutEffect(() => {
        const root = rootRef.current;
        if (!isWeb || !root) return;
        const owns = (node: HTMLElement) => root.contains(node) && node.closest(`[${RETAINED_SCROLL_ROOT}]`) === root;
        const prune = () => {
            for (const node of positions.current.keys()) {
                if (!owns(node)) positions.current.delete(node);
            }
        };
        prune();
        if (!presented) return;
        const pending = new Map<HTMLElement, Readonly<RetainedScrollPosition>>();
        for (const [node, position] of positions.current) pending.set(node, { ...position });
        const nonOwned = new WeakSet<HTMLElement>();
        let observer: ResizeObserver | undefined;
        const inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
        const cancelPending = (event: Event) => {
            if (!(event.target instanceof Node)) return;
            for (const node of pending.keys()) {
                if (!node.contains(event.target)) continue;
                positions.current.set(node, readScrollPosition(node));
                pending.delete(node);
            }
            if (pending.size === 0) stopRestoring();
        };
        const stopRestoring = () => {
            observer?.disconnect();
            for (const type of inputEvents) root.removeEventListener(type, cancelPending, true);
        };
        const restore = () => {
            for (const [node, position] of pending) {
                if (!node.isConnected || !owns(node)) {
                    pending.delete(node);
                    positions.current.delete(node);
                    continue;
                }
                node.scrollTop = position.top;
                node.scrollLeft = position.left;
                const current = readScrollPosition(node);
                if (current.top === position.top && current.left === position.left && current.maxTop === position.maxTop) {
                    pending.delete(node);
                }
            }
            if (pending.size === 0) stopRestoring();
        };
        restore();
        // The first revealed frame can have a temporary extent even if it accepts the saved offset.
        // Keep restoring on geometry changes until the previous extent returns or the reader acts.
        if (pending.size > 0 && typeof ResizeObserver !== 'undefined') {
            observer = new ResizeObserver(restore);
            for (const node of pending.keys()) {
                observer.observe(node);
                for (const child of Array.from(node.children)) observer.observe(child);
            }
            for (const type of inputEvents) root.addEventListener(type, cancelPending, { capture: true, passive: true });
        } else {
            pending.clear();
        }
        const capture = (event: Event) => {
            const node = event.target;
            if (!(node instanceof HTMLElement) || pending.has(node)) return;
            // Established scrollers stay O(1) with no closest() walk on scroll.
            const existing = positions.current.get(node);
            if (existing) {
                const top = node.scrollTop;
                const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
                // The outgoing phone chrome can shrink content one frame before the retained
                // page hides. A clamp to the new end is not a new reader position.
                if (top === maxTop && maxTop < existing.top && maxTop < existing.maxTop) return;
                existing.top = top;
                existing.left = node.scrollLeft;
                existing.maxTop = maxTop;
                return;
            }
            if (nonOwned.has(node)) return;
            if (!owns(node)) {
                nonOwned.add(node);
                return;
            }
            prune();
            positions.current.set(node, readScrollPosition(node));
        };
        root.addEventListener('scroll', capture, { capture: true, passive: true });
        return () => {
            root.removeEventListener('scroll', capture, true);
            stopRestoring();
        };
    }, [isWeb, presented]);

    return attach;
}

export const RetainedPanelSurface = React.memo((props: Readonly<{
    isActive: boolean;
    /** Interaction eligibility can stay withdrawn during a required close-time lifecycle commit. */
    focusActive?: boolean;
    /** The hidden body is still presented elsewhere (a hidden list whose open detail is on screen). Defaults to `isActive`. */
    presentationActive?: boolean;
    /** Overlay hosts can leave space outside their children available to the page. */
    activePointerEvents?: 'auto' | 'box-none';
    testID?: string;
    mode?: RetainedPanelSurfaceMode;
    /** Opt in only for bodies proven safe to suspend, including their layout-effect lifetimes. */
    suspendWhenHidden?: boolean;
    /** Activity withdraws effects while preserving previously presented local state. */
    hiddenMode?: 'activity';
    children: React.ReactNode;
}>) => {
    const active = props.isActive;
    const [hasMounted, setHasMounted] = React.useState(active);
    const [frozen, setFrozen] = React.useState(!active);
    const mode = props.mode ?? 'flow';
    const isWeb = Platform.OS === 'web';
    const pointer = resolveOverlayPointerEvents(active ? props.activePointerEvents ?? 'auto' : 'none');
    const attachScrollRoot = useRetainedWebScroll(active && (props.presentationActive ?? active), isWeb);

    // Activation resets both flags during render so revealing a surface costs one commit.
    if (active && !hasMounted) {
        setHasMounted(true);
    }
    if (active && frozen) {
        setFrozen(false);
    }

    // Deactivation stays deferred: let children commit the inactive presentation before either
    // suspension boundary disconnects them. Freeze preserves passive effects but disconnects
    // layout effects. Generic retained content (including external plugin renderers) must stay connected.
    React.useEffect(() => {
        if (!active) {
            setFrozen(true);
        }
    }, [active]);

    if (!active && !hasMounted) {
        return null;
    }

    const wrappedChildren = props.hiddenMode === 'activity'
        ? <React.Activity mode={!active && frozen ? 'hidden' : 'visible'}>{props.children}</React.Activity>
        : props.suspendWhenHidden === true
            ? <Freeze freeze={!active && frozen}>{props.children}</Freeze>
            : props.children;
    const content = (
        <PluginSurfaceFocusEligibilityProvider active={props.focusActive ?? active} presentationActive={props.presentationActive ?? active}>
            {wrappedChildren}
        </PluginSurfaceFocusEligibilityProvider>
    );

    if (mode === 'absolute-overlay') {
        return (
            <WebInertView
                ref={attachScrollRoot}
                testID={props.testID}
                pointerEvents={pointer.nativePointerEvents}
                inert={isWeb && !active ? true : undefined}
                aria-hidden={isWeb && !active ? true : undefined}
                accessibilityElementsHidden={isWeb ? undefined : !active}
                importantForAccessibility={isWeb ? undefined : active ? 'auto' : 'no-hide-descendants'}
                style={[
                    StyleSheet.absoluteFill,
                    pointer.webStyle,
                    {
                        opacity: active ? 1 : 0,
                        display: isWeb ? (active ? 'flex' : 'none') : 'flex',
                    },
                ]}
            >
                {content}
            </WebInertView>
        );
    }

    return (
        <WebInertView
            ref={attachScrollRoot}
            testID={props.testID}
            pointerEvents={pointer.nativePointerEvents}
            inert={isWeb && !active ? true : undefined}
            aria-hidden={isWeb && !active ? true : undefined}
            accessibilityElementsHidden={isWeb ? undefined : !active}
            importantForAccessibility={isWeb ? undefined : active ? 'auto' : 'no-hide-descendants'}
            style={[
                mode === 'content' ? { minWidth: 0 } : { flex: 1, minHeight: 0, minWidth: 0 },
                pointer.webStyle,
                !active ? { display: 'none' } : null,
            ]}
        >
            {content}
        </WebInertView>
    );
});
