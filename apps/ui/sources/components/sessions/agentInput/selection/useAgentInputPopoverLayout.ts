import * as React from 'react';
import { Platform, useWindowDimensions } from 'react-native';

import {
    MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
    type PopoverPortalOptions,
} from '@/components/ui/popover';
import { POPOVER_PREFERRED_ROOM_PX } from '@/components/ui/popover/popoverPreferredRoom';
import { useComposerKeyboardLayout } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardContext';
import { isMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { useHeaderHeight } from '@/utils/platform/responsive';
import { useKeyboardHeight } from '@/hooks/ui/useKeyboardHeight';
import { useAppShellBottomInset, useWindowSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { DESKTOP_MAIN_CONTENT_DRAG_HEIGHT_PX } from '@/components/navigation/shell/desktopChrome/desktopChromeMetrics';
import { SUBMENU_POPOVER_GAP_PX } from '@/components/ui/forms/dropdown/useSubmenuHoverIntent';
import { AgentInputActionMenuSubmenuContext } from './agentInputActionMenuSubmenu';

const MOBILE_AGENT_INPUT_POPOVER_EDGE_PADDING = 12;
const DEFAULT_AGENT_INPUT_POPOVER_EDGE_PADDING = 16;
const DEFAULT_POPOVER_MAX_HEIGHT = 400;
const NATIVE_KEYBOARD_VISIBLE_POPOVER_FRACTION = 0.5;
/** The space between a composer popover and its anchor; a surface that covers the transcript reports it with its height. */
export const AGENT_INPUT_POPOVER_GAP_PX = 8;
const DEFAULT_POPOVER_GAP = AGENT_INPUT_POPOVER_GAP_PX;
/**
 * A caret-anchored menu (slash/@ autocomplete) opens toward the roomier side of the composer: no
 * side is "enough" on its own, so the bottom placement flips whenever the top has more.
 */
const AGENT_INPUT_CARET_MENU_ROOMIER_SIDE_WINS = Number.POSITIVE_INFINITY;

/**
 * The composer a caret-anchored menu belongs to. That menu opens beyond the composer's edge, never
 * over the text being written. Chip pickers ignore it: they hang directly above their chip.
 */
/** A chip's picker width (New Session's Machine, folder and Agent pickers); a field's picker opens at least this wide. */
export const AGENT_INPUT_POPOVER_WIDTH_PX = 420;

export const AgentInputPopoverClearanceContext = React.createContext<React.RefObject<any> | undefined>(undefined);

/**
 * True inside a document composer (`AgentInput` `panelPresentation="document"`): a form card in a page or
 * a floating form, not the chat composer at the bottom of the window.
 */
export const AgentInputDocumentPanelContext = React.createContext(false);

/** The composer's own column (the card, not the full-width row around it): the width a chip picker stays within. */
export const AgentInputPopoverColumnContext = React.createContext<React.RefObject<any> | undefined>(undefined);

/**
 * How wide a chip picker may run. `column` (default): within the composer's own column. `window`: where the
 * composer floats as a narrow card in a corner of the window (Docked New), so its pickers extend past the card
 * and only the window bounds them. The presentation that places the composer decides it once.
 */
export const AgentInputPopoverWidthContext = React.createContext<'column' | 'window'>('column');

export type AgentInputPopoverLayout = Readonly<{
    maxHeightCap?: number;
    keyboardBottomInset: number;
    /**
     * Chip popovers: above the chip unless that room cannot hold them. Caret menus on web: the roomier side.
     * A + menu row's picker: beside its row, on the side with room, like every shared submenu.
     */
    placement: 'top' | 'bottom' | 'auto-horizontal';
    /** See `Popover.placementMinSpace`: for a caret menu on web, the roomier side always wins. */
    placementMinSpace?: number;
    /** See `Popover.flip`: a chip popover moves below its chip when the room above is short of `placementMinSpace`. */
    flip: boolean;
    gap: number;
    edgePadding: Readonly<{ horizontal: number; vertical: number; top?: number }>;
    portal: PopoverPortalOptions;
    clearanceRef?: React.RefObject<any>;
    /**
     * Chip pickers stay within the composer's width: a chip near its end does not hang a wide picker past it.
     * `null`: a + menu row's picker opens beside the menu it renders in, not within that menu's width.
     */
    horizontalBoundaryRef?: React.RefObject<any> | null;
}>;

export function useAgentInputPopoverLayout(input: Readonly<{
    open: boolean;
    maxHeightCap?: number;
    portalTopBottomLayout?: 'anchored' | 'boundary';
    /**
     * `chip` (default): a composer picker opens directly above its chip and may overlap the composer
     * (the 0.2 composition, owner 2026-10-18). `caret`: the slash/@ menu clears the whole composer.
     * `field`: a form field's picker hangs below its field, as every form select does (bc270db50c).
     * `row`: a surface that rises from the composer's status row (the side question, lab btw-1129): it
     * stands just above the row at the row's width, the composer field's width.
     */
    anchor?: 'chip' | 'caret' | 'field' | 'row';
    /**
     * The room the content needs to show whole, when it is known up front (a list that keeps its whole
     * height needs its whole cap). A chip popover whose side above cannot hold it opens below when that
     * side has more room. Otherwise a side counts as enough once it has the usual popover room.
     */
    contentRoom?: number;
}>): AgentInputPopoverLayout {
    const keyboardHeight = useKeyboardHeight();
    const composerKeyboardLayout = useComposerKeyboardLayout();
    const clearanceRef = React.useContext(AgentInputPopoverClearanceContext);
    const columnRef = React.useContext(AgentInputPopoverColumnContext);
    const pickerWidth = React.useContext(AgentInputPopoverWidthContext);
    const submenu = React.useContext(AgentInputActionMenuSubmenuContext) !== null;
    const retainedNativeKeyboardHeightRef = React.useRef(0);
    const { height: windowHeight, width: windowWidth } = useWindowDimensions();
    const safeAreaTop = useWindowSafeAreaInsets().top;
    const shellBottomInset = useAppShellBottomInset();
    const headerHeight = useHeaderHeight();
    const phone = isMobileLayoutWidth(windowWidth);
    const normalizedKeyboardHeight = Number.isFinite(keyboardHeight)
        ? Math.max(0, keyboardHeight)
        : 0;
    const observeComposerKeyboard = input.open && Platform.OS !== 'web';
    const subscribeComposerKeyboard = React.useCallback((listener: () => void) => {
        if (!observeComposerKeyboard) return () => {};
        return composerKeyboardLayout?.subscribeKeyboardHeight?.(listener) ?? (() => {});
    }, [composerKeyboardLayout, observeComposerKeyboard]);
    const readComposerKeyboardHeight = React.useCallback(() => (
        observeComposerKeyboard ? composerKeyboardLayout?.getKeyboardHeight?.() ?? 0 : 0
    ), [composerKeyboardLayout, observeComposerKeyboard]);
    const composerKeyboardHeight = React.useSyncExternalStore(subscribeComposerKeyboard, readComposerKeyboardHeight, readComposerKeyboardHeight);

    // Every composer popover keeps the keyboard and the field's focus (owner 2026-11-11, reversing the 2026-11-10
    // dismissal): it opens above the keyboard, and the composer stays lifted where it was, so nothing jumps.
    React.useEffect(() => {
        if (Platform.OS === 'web') {
            retainedNativeKeyboardHeightRef.current = 0;
            return;
        }
        if (!input.open) {
            retainedNativeKeyboardHeightRef.current = 0;
            return;
        }
        if (normalizedKeyboardHeight > 0) {
            retainedNativeKeyboardHeightRef.current = normalizedKeyboardHeight;
        }
    }, [normalizedKeyboardHeight, input.open]);

    const effectiveKeyboardHeight =
        Platform.OS === 'web'
            ? 0
            : normalizedKeyboardHeight > 0
                ? normalizedKeyboardHeight
                : composerKeyboardHeight > 0
                    ? composerKeyboardHeight + shellBottomInset
                    : input.open
                        ? retainedNativeKeyboardHeightRef.current
                        : 0;

    // One margin on every side: a tall popover stops short of the window's top and bottom edges as
    // it does of the sides (for a top/bottom placement the vertical inset only bounds its height).
    const edgePadding = React.useMemo(() => {
        const inset = Platform.OS === 'web' && phone
            ? MOBILE_AGENT_INPUT_POPOVER_EDGE_PADDING
            : DEFAULT_AGENT_INPUT_POPOVER_EDGE_PADDING;
        // A desktop-width web window keeps its title strip (tabs, window controls) clear above, and a phone-width
        // browser its page's header band (the Home status line, PICKER-ACCEPT-1120). A native app may grow up to
        // the top safe area (the status bar) and never runs under it (owner 2026-11-10, PHONE-POPOVERS).
        const top = Platform.OS !== 'web'
            ? Math.max(inset, safeAreaTop)
            : Math.max(inset, phone ? headerHeight : DESKTOP_MAIN_CONTENT_DRAG_HEIGHT_PX);
        return top === inset ? { horizontal: inset, vertical: inset } : { horizontal: inset, vertical: inset, top };
    }, [headerHeight, phone, safeAreaTop]);

    const maxHeightCap = React.useMemo(() => {
        if (Platform.OS === 'web' || effectiveKeyboardHeight <= 0) {
            // A native phone's chip picker may grow up to the top safe area (owner 2026-11-10, PHONE-POPOVERS): the
            // window bounds it, not the caller's desktop-sized cap.
            return Platform.OS !== 'web' && phone ? undefined : input.maxHeightCap;
        }

        const visibleHeight = Math.max(0, windowHeight - effectiveKeyboardHeight);
        if (visibleHeight <= 0) {
            return input.maxHeightCap;
        }

        const requestedCap = input.maxHeightCap ?? DEFAULT_POPOVER_MAX_HEIGHT;
        const shallowViewportCap = Math.floor(visibleHeight * NATIVE_KEYBOARD_VISIBLE_POPOVER_FRACTION);
        return Math.min(requestedCap, shallowViewportCap);
    }, [effectiveKeyboardHeight, input.maxHeightCap, phone, windowHeight]);

    React.useEffect(() => {
        if (Platform.OS === 'web') return undefined;
        if (!input.open) return undefined;
        if (effectiveKeyboardHeight <= 0) return undefined;
        return composerKeyboardLayout?.retainKeyboardLift?.();
    }, [composerKeyboardLayout, effectiveKeyboardHeight, input.open]);

    const portal = React.useMemo((): PopoverPortalOptions => {
        // A submenu starts at its row's top edge, as the shared dropdown's submenus do.
        if (submenu) return { ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS, anchorAlignVertical: 'start' };
        if (!input.portalTopBottomLayout) {
            return MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS;
        }
        return {
            ...MODAL_AWARE_FLOATING_POPOVER_PORTAL_OPTIONS,
            topBottomLayout: input.portalTopBottomLayout,
        };
    }, [input.portalTopBottomLayout, submenu]);

    if (submenu) {
        return {
            maxHeightCap,
            keyboardBottomInset: effectiveKeyboardHeight,
            placement: 'auto-horizontal',
            placementMinSpace: POPOVER_PREFERRED_ROOM_PX,
            flip: true,
            gap: SUBMENU_POPOVER_GAP_PX,
            edgePadding,
            portal,
            // It renders inside the + menu, whose width bounds the menus opened within it, but opens beside it.
            horizontalBoundaryRef: null,
        };
    }

    if (input.anchor === 'field') {
        return {
            maxHeightCap,
            keyboardBottomInset: effectiveKeyboardHeight,
            placement: 'bottom',
            placementMinSpace: input.contentRoom ?? POPOVER_PREFERRED_ROOM_PX,
            flip: true,
            gap: DEFAULT_POPOVER_GAP,
            edgePadding,
            // A field's picker opens from the field's own edge at the field's width, never narrower than New Session's
            // chip picker, so a narrow field (a workflow's Machine) does not wrap every row.
            portal: { ...portal, matchAnchorWidth: true, anchoredMinWidth: AGENT_INPUT_POPOVER_WIDTH_PX },
            ...(pickerWidth === 'window' ? {} : { horizontalBoundaryRef: columnRef }),
        };
    }
    if (input.anchor === 'row') {
        return {
            maxHeightCap,
            keyboardBottomInset: effectiveKeyboardHeight,
            placement: 'top',
            placementMinSpace: input.contentRoom ?? POPOVER_PREFERRED_ROOM_PX,
            // It always rises from the row: below the row is the composer field it belongs to.
            flip: false,
            gap: DEFAULT_POPOVER_GAP,
            edgePadding,
            portal: { ...portal, matchAnchorWidth: true },
        };
    }
    const caretAnchored = input.anchor === 'caret';
    // A chip's popover opens above its chip (owner 2026-10-18). A composer high in the window (first-run Home,
    // New Session, a Run now form under the page header) leaves less room there than a popover's content needs:
    // it then opens below instead of clipping (calm-shell ruling 2026-11-01). One rule for every chip: "enough" is
    // what the content needs when it is known (`contentRoom`), else its designed height (`maxHeightCap`), else the
    // usual popover room; a side short of that yields to the opposite side when that one has more room (BC-D4).
    return {
        maxHeightCap,
        keyboardBottomInset: effectiveKeyboardHeight,
        placement: caretAnchored && Platform.OS === 'web' ? 'bottom' : 'top',
        ...(caretAnchored && Platform.OS === 'web' ? { placementMinSpace: AGENT_INPUT_CARET_MENU_ROOMIER_SIDE_WINS }
            : { placementMinSpace: input.contentRoom ?? maxHeightCap ?? POPOVER_PREFERRED_ROOM_PX }),
        flip: true,
        // A chip's picker stands on its chip: it covers the composer it overlaps, and any gap would show a clipped
        // band of the draft between them (R4-4, UI SYSTEM ORCH 12-14). A caret menu clears the whole composer
        // (`clearanceRef`), so its gap shows nothing. The anchor resolves alike on every platform
        // (`resolvePortalRelativeAnchorRect`), so neither needs a platform pad.
        gap: caretAnchored ? DEFAULT_POPOVER_GAP : 0,
        edgePadding,
        portal,
        // Outside a composer the window alone bounds a chip's picker, never the dialog or panel its chip stands in.
        ...(caretAnchored ? { clearanceRef } : { horizontalBoundaryRef: pickerWidth === 'window' ? null : columnRef ?? null }),
    };
}
