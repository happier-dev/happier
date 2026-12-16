import * as React from 'react';
import { Platform, View } from 'react-native';
import { ModalPortalTargetProvider, useModalLayerZIndex } from '@/modal/portal/ModalPortalTarget';
import { resolveOverlayPointerEvents } from '@/components/ui/overlays/resolveOverlayPointerEvents';
import { OverlayPortalHost, OverlayPortalProvider } from './OverlayPortal';
import { PopoverPortalTargetContextProvider } from './PopoverPortalTarget';
import { POPOVER_PORTAL_Z_INDEX } from './portal';
import { POPOVER_PORTAL_HOST_ATTRIBUTE, resolveBodyFloatingZIndex } from '@/components/ui/overlays/overlayLayers';

/**
 * Creates a screen-local portal host for native popovers/dropdowns.
 *
 * Why this exists:
 * - On iOS, screens presented as `containedModal` / sheet-like presentations can live in a
 *   different native coordinate space than the app root.
 * - If popovers portal to an app-root host, anchor measurements and overlay positioning can
 *   mismatch (menus appear vertically offset).
 *
 * By scoping an `OverlayPortalProvider` + `OverlayPortalHost` to the current screen subtree,
 * popovers render in the same coordinate space as their anchors.
 */
export function PopoverPortalTargetProvider(props: { children: React.ReactNode }) {
    if (Platform.OS === 'web') {
        const rootPointerEvents = resolveOverlayPointerEvents('box-none');
        // A screen opened inside a dialog (a details pane in a modal card) keeps its host on the body like any other
        // screen, so the host takes the layer above that dialog: at the plain popover layer the dialog covered every
        // menu opened from it and took its clicks.
        const hostZIndex = resolveBodyFloatingZIndex(POPOVER_PORTAL_Z_INDEX, useModalLayerZIndex());
        const webPortalTarget = React.useMemo(() => {
            if (typeof document === 'undefined') return null;

            const host = document.createElement('div');
            host.setAttribute(POPOVER_PORTAL_HOST_ATTRIBUTE, '');
            Object.assign(host.style, {
                position: 'absolute',
                top: '0px',
                left: '0px',
                width: '0px',
                height: '0px',
                overflow: 'visible',
                pointerEvents: 'none',
            } satisfies Partial<CSSStyleDeclaration>);
            return host;
        }, []);
        const anchorRef = React.useRef<HTMLElement | null>(null);

        React.useLayoutEffect(() => {
            if (webPortalTarget) webPortalTarget.style.zIndex = String(hostZIndex);
        }, [hostZIndex, webPortalTarget]);

        React.useLayoutEffect(() => {
            if (typeof document === 'undefined') return;
            if (!webPortalTarget) return;

            const resolveDialogContentTarget = (): HTMLElement | null => {
                const anchor = anchorRef.current;
                if (anchor && typeof (anchor as any).closest === 'function') {
                    // Expo Router web modals use Vaul for the dismissable boundary. Resolve it by
                    // DOM ownership before style-based clipping heuristics, which can run before styles load.
                    const dialogContent = anchor.closest(
                        '[data-vaul-drawer], [data-radix-dialog-content]',
                    ) as HTMLElement | null;
                    if (dialogContent) return dialogContent;
                }
                return null;
            };

            const resolveHostContainer = (): HTMLElement | null => {
                const anchor = anchorRef.current;
                const dialogContent = resolveDialogContentTarget();

                // Ordinary workspace panes are not modal containment boundaries. Keeping their
                // portal inside a clipped pane also traps it in that pane's stacking context,
                // below body-portalled chrome regardless of the dialog's own z-index.
                if (!dialogContent) return document.body;

                if (!anchor || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
                    return dialogContent ?? document.body;
                }

                // Find the closest ancestor that clips overflow (common in sheet-like modal cards),
                // then mount the portal host just outside the *outermost* clipping ancestor while
                // staying within the dialog subtree. (Many modal cards have multiple nested
                // overflow:auto/hidden wrappers.)
                let node: HTMLElement | null = anchor;
                const stopAt = dialogContent ?? document.body;
                let outermostClip: HTMLElement | null = null;
                while (node && node !== stopAt && node !== document.body) {
                    try {
                        const style = window.getComputedStyle(node);
                        const overflow = style.overflow;
                        const overflowX = style.overflowX;
                        const overflowY = style.overflowY;
                        const clips =
                            (overflow && overflow !== 'visible')
                            || (overflowX && overflowX !== 'visible')
                            || (overflowY && overflowY !== 'visible');
                        if (clips) {
                            outermostClip = node;
                        }
                    } catch {
                        // Ignore style access failures and keep walking.
                    }
                    node = node.parentElement;
                }

                if (outermostClip) {
                    const parent = outermostClip.parentElement;
                    if (parent) {
                        if (dialogContent && dialogContent.contains(parent)) return parent;
                        return dialogContent ?? parent;
                    }
                }

                return dialogContent ?? document.body;
            };

            const container = resolveHostContainer();

            try {
                (container ?? document.body).appendChild(webPortalTarget);
            } catch {
                // If we can't append (should be extremely rare), fall back to body.
                try {
                    document.body.appendChild(webPortalTarget);
                } catch {
                    // give up
                }
            }

            return () => {
                try {
                    webPortalTarget.remove();
                } catch {
                    // ignore
                }
            };
        }, [webPortalTarget]);

        return (
            <ModalPortalTargetProvider target={webPortalTarget}>
                <View
                    pointerEvents={rootPointerEvents.nativePointerEvents}
                    style={[{ flex: 1 }, rootPointerEvents.webStyle]}
                >
                    {props.children}
                    <div
                        data-happy-popover-portal-anchor=""
                        ref={(node) => {
                            anchorRef.current = node;
                        }}
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: 0,
                            height: 0,
                            overflow: 'hidden',
                            pointerEvents: 'none',
                        }}
                    />
                </View>
            </ModalPortalTargetProvider>
        );
    }

    const rootRef = React.useRef<any>(null);
    const [layout, setLayout] = React.useState(() => ({ width: 0, height: 0 }));
    const portalTarget = React.useMemo(() => ({ rootRef, layout }), [layout]);
    const rootPointerEvents = resolveOverlayPointerEvents('box-none');

    return (
        <PopoverPortalTargetContextProvider value={portalTarget}>
            <OverlayPortalProvider scope="local">
                <View
                    ref={rootRef}
                    // Required on native: Popover measures the portal root to derive anchor-relative coordinates.
                    // Collapsable views can be optimized away, producing invalid measurements (e.g. y=0 in contained modals).
                    collapsable={false}
                    // Keep intrinsic picker content in the basis; flex: 1 collapses this
                    // scope to zero height inside a max-height-only native sheet.
                    style={[{ flexGrow: 1, flexShrink: 1 }, rootPointerEvents.webStyle]}
                    pointerEvents={rootPointerEvents.nativePointerEvents}
                    onLayout={(e) => {
                        const next = e?.nativeEvent?.layout;
                        if (!next) return;
                        setLayout((prev) => {
                            if (prev.width === next.width && prev.height === next.height) return prev;
                            return { width: next.width, height: next.height };
                        });
                    }}
                >
                    {props.children}
                    <OverlayPortalHost />
                </View>
            </OverlayPortalProvider>
        </PopoverPortalTargetContextProvider>
    );
}
