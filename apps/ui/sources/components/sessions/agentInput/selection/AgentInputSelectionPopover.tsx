import * as React from 'react';

import { Platform, View } from 'react-native';
import { Popover } from '@/components/ui/popover';
import { PopoverBoundaryProvider } from '@/components/ui/popover/PopoverBoundary';
import { SessionModelSourceBrowseHandoffContext } from '@/components/sessions/modelPicker/SessionModelSourceBrowseHandoff';
import { handleSubmenuBackKey } from '@/components/ui/forms/dropdown/useSubmenuHoverIntent';
import { AgentInputActionMenuSubmenuContext } from './agentInputActionMenuSubmenu';
import { useAgentInputPopoverLayout } from './useAgentInputPopoverLayout';

export type AgentInputSelectionPopoverProps = Readonly<{
    open: boolean;
    autoFocusOnOpen?: boolean;
    /** A hover preview's stacking, under every popover someone opened (`Popover`'s `layer`). */
    layer?: 'hoverCard';
    anchorRef: React.RefObject<any>;
    boundaryRef?: React.RefObject<any> | null;
    clearanceRef?: React.RefObject<any>;
    onRequestClose: () => void;
    onRequestDismiss?: () => void;
    maxHeightCap?: number;
    maxWidthCap?: number;
    /** `shift`: keeps its whole content height and slides inside the window when no side of its anchor holds it (`Popover`'s `fit`). */
    fit?: 'shift';
    /** The room the content needs to show whole, when known up front (see `useAgentInputPopoverLayout`). */
    contentRoom?: number;
    /**
     * `field`: a form field's picker hangs below it; `row`: a surface rises just above the composer's status row at
     * its width (see `useAgentInputPopoverLayout`); default: a chip's, above.
     */
    anchor?: 'field' | 'row';
    portalTopBottomLayout?: 'anchored' | 'boundary';
    /**
     * How it sits on a phone (`Popover`'s `phonePresentation`): `panel` (default) spans the screen above its chip;
     * `sheet` is the shared bottom sheet, for a reading surface with its own header (the side question).
     */
    phonePresentation?: 'panel' | 'sheet';
    /** `none`: an undimmed phone sheet about the screen, which stays readable above it (`Popover`'s `sheetBackdrop`). */
    sheetBackdrop?: 'scrim' | 'none';
    /** See `Popover`'s `sheetHeightFraction`. */
    sheetHeightFraction?: number;
    /** A pushed view's name: the title beside its Back (default) or `none` when the content draws its own. */
    sheetHeader?: 'band' | 'none';
    sheetSubtitle?: string;
    onSheetHeightChange?: (height: number) => void;
    accessibilityLabel?: string;
    children: (args: Readonly<{
        maxHeight: number;
        /** The width the popover may take: its cap within the host that bounds it (a narrow Side Chat, a phone). */
        maxWidth: number;
        presentation: 'popover' | 'sheet';
        /**
         * The popover's own dismissal, for content that dismisses (a list's Escape) rather than chooses: for a
         * + menu row's picker it returns to the menu. Absent outside a submenu, where both mean close.
         */
        dismiss?: () => void;
        /** The popover pushes the submenus opened inside it in place (a phone): it has no hover intent. */
        pushesSubmenus?: boolean;
    }>) => React.ReactNode;
}>;

function OpenAgentInputSelectionPopover(props: AgentInputSelectionPopoverProps) {
    const popoverLayout = useAgentInputPopoverLayout({
        open: true,
        maxHeightCap: props.maxHeightCap,
        portalTopBottomLayout: props.portalTopBottomLayout,
        contentRoom: props.contentRoom,
        ...(props.anchor === undefined ? {} : { anchor: props.anchor }),
    });
    // On web, agent-input popovers should be constrained to the viewport (not to an in-modal boundary
    // provider), so they can extend outside sheet-like modal cards.
    const boundaryRef =
        Platform.OS === 'web' && props.boundaryRef === undefined
            ? null
            : props.boundaryRef;
    // Native popovers render through the overlay portal host, outside the composer's subtree, so the
    // composer's browse hand-off is read here and provided again inside the portalled content.
    const modelSourceBrowseHandoff = React.useContext(SessionModelSourceBrowseHandoffContext);
    // A picker opened from a + menu row is that row's submenu. The popover's own dismissals (Escape, an
    // outside press, the sheet's close) return to the menu; a choice made in the content (its own
    // `onRequestClose`) closes both.
    const submenu = React.useContext(AgentInputActionMenuSubmenuContext);
    const { onRequestClose, onRequestDismiss, anchorRef } = props;
    const requestPopoverClose = React.useMemo(() => onRequestDismiss ?? (submenu ? () => {
        submenu.returnToMenu();
        onRequestClose();
    } : onRequestClose), [onRequestClose, onRequestDismiss, submenu]);
    // Left from inside the submenu returns to its row, unless the content used the key (a field's caret,
    // a list stepping back).
    const handleSubmenuKeyDown = React.useCallback((event: unknown) => {
        handleSubmenuBackKey(event, () => {
            requestPopoverClose();
            if (!onRequestDismiss) anchorRef.current?.focus?.();
        });
    }, [anchorRef, onRequestDismiss, requestPopoverClose]);
    // The picker's own surface: a menu opened inside it (Filter, then its Kind submenu) opens on the side with
    // room within the picker's width, never past its edge (machine-pick-1204 p-menu); the window sets its height.
    const surfaceRef = React.useRef<View>(null);
    return (
        <Popover
            open={props.open}
            // A submenu takes focus as it opens, like the shared dropdown's, so Left and Escape work from inside it.
            autoFocusOnOpen={props.autoFocusOnOpen ?? (submenu ? true : undefined)}
            layer={props.layer}
            anchorRef={props.anchorRef}
            // IMPORTANT:
            // Forward `undefined` so Popover can fall back to PopoverBoundaryProvider context.
            // Passing `null` explicitly disables boundary clamping/measurement, which breaks
            // new-session popover anchoring on native where we rely on a scroll boundary.
            boundaryRef={boundaryRef}
            placement={popoverLayout.placement}
            gap={popoverLayout.gap}
            maxHeightCap={popoverLayout.maxHeightCap}
            maxWidthCap={props.maxWidthCap}
            placementMinSpace={popoverLayout.placementMinSpace}
            flip={popoverLayout.flip}
            {...(props.fit ? { fit: props.fit } : {})}
            horizontalBoundaryRef={popoverLayout.horizontalBoundaryRef}
            clearanceRef={props.clearanceRef}
            // Every composer picker is a phone panel: it spans the screen above its chip, and a + menu row's
            // picker pushes inside the menu, where there is no room beside it.
            phonePresentation={props.phonePresentation ?? 'panel'}
            sheetBackdrop={props.sheetBackdrop}
            sheetHeightFraction={props.sheetHeightFraction}
            sheetHeader={props.sheetHeader}
            sheetSubtitle={props.sheetSubtitle}
            onSheetHeightChange={props.onSheetHeightChange}
            accessibilityLabel={props.accessibilityLabel ?? submenu?.title}
            edgePadding={popoverLayout.edgePadding}
            closeOnAnchorPress={false}
            // IMPORTANT:
            // Do not force portaling to `document.body`. In Expo Router web modals, Radix focus/pointer
            // management will block interaction with inputs rendered outside the modal subtree.
            // Let Popover pick the best target (screen-local modal host from PopoverPortalTargetProvider).
            portal={popoverLayout.portal}
            onRequestClose={requestPopoverClose}
            onRequestDismiss={onRequestDismiss}
            consumeOutsidePointerDown={onRequestDismiss !== undefined}
            // Ordinary pickers let a single click switch between chips. The editor must settle
            // its own dismissal before another control can take its place.
            backdrop={{
                style: { backgroundColor: 'transparent' },
                blockOutsidePointerEvents: onRequestDismiss ? true : Platform.OS === 'web' ? false : 'above-anchor',
            }}
            containerStyle={{ paddingHorizontal: 0 }}
            keyboardBottomInset={popoverLayout.keyboardBottomInset}
        >
            {({ maxHeight, maxWidth, presentation, pushesSubmenus }) => {
                const content = props.children({
                    maxHeight,
                    maxWidth,
                    presentation: presentation === 'sheet' ? 'sheet' : 'popover',
                    ...(pushesSubmenus ? { pushesSubmenus: true } : {}),
                    ...(submenu ? { dismiss: requestPopoverClose } : {}),
                });
                // A sheet pushes the menus opened inside it in place; it needs no width to keep them within.
                if (presentation === 'sheet') {
                    return (
                        <SessionModelSourceBrowseHandoffContext.Provider value={modelSourceBrowseHandoff}>
                            {content}
                        </SessionModelSourceBrowseHandoffContext.Provider>
                    );
                }
                const submenuSurface = submenu && Platform.OS === 'web';
                return (
                    <SessionModelSourceBrowseHandoffContext.Provider value={modelSourceBrowseHandoff}>
                        <PopoverBoundaryProvider boundaryRef={surfaceRef} axis="horizontal">
                            <View
                                ref={surfaceRef}
                                collapsable={false}
                                testID={submenuSurface ? 'agent-input-submenu-surface' : 'agent-input-selection-surface'}
                                {...(submenuSurface ? {
                                    onPointerEnter: (event: unknown) => submenu.onSurfacePointerChange(true, event),
                                    onPointerLeave: (event: unknown) => submenu.onSurfacePointerChange(false, event),
                                    // react-native-web forwards key events on a View; RN's ViewProps does not declare them.
                                    onKeyDown: handleSubmenuKeyDown,
                                } : {})}
                            >
                                {content}
                            </View>
                        </PopoverBoundaryProvider>
                    </SessionModelSourceBrowseHandoffContext.Provider>
                );
            }}
        </Popover>
    );
}

export function AgentInputSelectionPopover(props: AgentInputSelectionPopoverProps) {
    if (!props.open) return null;
    return <OpenAgentInputSelectionPopover {...props} />;
}
