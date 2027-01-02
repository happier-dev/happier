import type { DetailsOpenerRegion } from '@/components/ui/panels/paneBreakpoints';
import { PaneRegionProvider } from './paneRegion';
import * as React from 'react';
import { Animated, Platform, View, useWindowDimensions } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { AppShellMaterialPlane, useAppShellCanvasCoat } from '@/components/navigation/shell/appShellMaterialPlane';

import { MultiPaneHostWithBottom } from '@/components/ui/panels/MultiPaneHostWithBottom';
import { resolveDestinationListYields, resolvePaneLayout, type ResolvePaneLayoutInput, type PaneArrangement } from '@/components/ui/panels/paneBreakpoints';
import { resolveBottomPaneLayout } from '@/components/ui/panels/resolveBottomPaneLayout';
import type { FocusReturnMutableRef } from '@/keyboard/focusReturn';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { paneGeometryDefaults, usePaneGeometry, writePaneGeometry } from '@/sync/domains/state/paneGeometryUiState';
import { useDeviceType } from '@/utils/platform/responsive';

import { AppPaneScopeLayoutProvider, type AppPaneScopeLayoutState } from './hooks/useAppPaneScopeLayout';
import { applyMainHiddenLayoutOverride } from './layout/applyMainHiddenLayoutOverride';
import {
    PANE_SIZING_DEFAULTS,
    resolveDockedPaneSizing,
    resolveDetailsDockPreferredPx,
    resolveRightDockPreferredPx,
} from './layout/paneSizing';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { resolveMultiPaneDeviceType } from './layout/resolveMultiPaneDeviceType';
import { useReportSessionCockpitActionRailRect } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { PaneActionRailContext, PANE_ACTION_RAIL_WIDTH, type RightPaneHiddenByDetails } from './PaneActionRailContext';
import { captureArrangementTravelStart, playArrangementTravel, type ArrangementTravelStart } from './arrangement/arrangementTravel';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { RightPanePlacement, RightPaneSurface } from './rightPanePlacement';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useHappierCollectionDetailWidth } from '@happier-dev/plugin-ui/presentation';
import { AppShellTailContext, AppShellTailSlot, useAppShellTail } from '@/components/navigation/shell/appShellTail';
import { useDestinationFocusSignal, type DestinationFocusSignal } from '@/components/appShell/workspace/destinationInstanceContext';
import { useOptionalWorkspaceNavigation, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { ScreenBackdropBoundary } from '@/components/navigation/safeArea/HorizontalSafeArea';

/**
 * The one pane primitive: a main column plus the side columns every destination shares — the
 * right sidebar, the wider details pane, an optional bottom pane and the action rail at the far
 * right. It owns measuring, the docked/overlay decision, widths (with their min/max, the drag and
 * the persisted width of each pane) and the column chrome. What a pane shows, and whether it is
 * open, belongs to the caller: `AppPaneScopeHost` for scoped Session/Project panes,
 * `DetailsPaneHost` for a destination opening its own details.
 */
export type PaneColumnsHostProps = Readonly<{
    main: React.ReactNode;
    /** The rendered right sidebar, or null when it has nothing to show. */
    rightPane?: React.ReactNode | null;
    rightSurfaces?: readonly RightPaneSurface[];
    onCloseMainSurface?: () => void;
    /** The rendered details pane, or null when it has nothing to show. */
    detailsPane?: React.ReactNode | null;
    bottomPane?: React.ReactNode | null;
    /** The owner's open state. A pane can be open but hidden by the layout (narrow overlay stacks). */
    rightOpen?: boolean;
    /**
     * `main`: the open right pane presents inside the session column, over the transcript and beside
     * the composer (Editor first, lab AR1 EFv). The same mounted pane, laid out over main.
     */
    rightPlacement?: RightPanePlacement;
    detailsOpen?: boolean;
    detailsWorkspaceScopeId?: string;
    /** A destination's selected content survives losing the optional side-panel presentation. */
    destinationOwnsDetails?: boolean;
    detailsArePage?: boolean;
    /** The open details float over a page that keeps its width, position and presses. */
    detailsOverPage?: boolean;
    /** Details is a companion beside the page's own content (Workflow settings): closing it never leaves that content. */
    detailsCompanion?: boolean;
    /** The open details can gain a companion in the action rail after first paint (a plugin page's item). */
    detailsHostPluginNavigation?: boolean;
    bottomOpen?: boolean;
    /** The open neighbours take the retained main column's place. */
    mainHidden?: boolean;
    arrangement?: PaneArrangement;
    onSetMainHidden?: (hidden: boolean) => void;
    onMainDrawerControlsChange?: (controls: Readonly<{ open: () => void; close: () => void }> | null) => void;
    emptyEditorPane?: React.ReactNode;
    mainAccessibilityLabel?: string;
    mainOverlayFocusReturnRef?: FocusReturnMutableRef;
    onBeforeMainDrawerOpen?: () => void;
    /** Where Details was last opened from; keeps it off that column when all three cannot dock. */
    detailsOpenedFrom?: DetailsOpenerRegion | null;
    /** The action rail column at the far right, or null for none. */
    actionRail?: React.ReactNode | null;
    /**
     * The main content's own minimum width. It is the threshold at which a widened details pane
     * becomes an overlay and the limit a widened sidebar stops at. Defaults to the canonical
     * main minimum.
     */
    mainMinWidthPx?: number;
    /**
     * The details column's width in this destination until the person drags it (an item opened beside its list reads
     * in the larger share). Without it the column opens at the app-wide stored width.
     */
    detailsPreferredWidthPx?: number;
    onCloseRight?: () => void;
    onCloseDetails?: () => void;
    onCloseBottom?: () => void;
    rightOverlayFocusReturnRef?: FocusReturnMutableRef;
    detailsOverlayFocusReturnRef?: FocusReturnMutableRef;
    bottomOverlayFocusReturnRef?: FocusReturnMutableRef;
    /** Native capture props for the root that contains a pane opener. */
    rootProps?: Readonly<Record<string, unknown>>;
    /** Installs caller context around main and every pane. Must return the given content once. */
    wrapContent?: (content: React.ReactElement) => React.ReactNode;
    testID?: string;
}>;

const NOOP = () => {};
const EMPTY_EDITOR = <></>;

/** Whether this page is the only one on screen; a tab's own write (a Session side tab) does not change it. */
const selectSoleScope = (workspace: WorkspaceNavigationContextValue | null) => !workspace?.active
    || workspace.state.maximizedGroupId !== null || workspace.state.root.kind === 'leaf';

export const PaneColumnsHost = React.memo(function PaneColumnsHost(props: PaneColumnsHostProps) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const railCoat = useAppShellCanvasCoat();
    const deviceType = useDeviceType();
    const multiPaneDeviceType = resolveMultiPaneDeviceType({ platform: Platform.OS, deviceType });
    const { width: windowWidthPx, height: windowHeightPx } = useWindowDimensions();
    const [measuredHostWidthPx, setHostWidthPx] = React.useState<number>(windowWidthPx);
    const [containerHeightPx, setContainerHeightPx] = React.useState<number>(windowHeightPx);
    const hostRef = React.useRef<View | null>(null);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        // The DOM adapter supplies the measured host before its first painted clamp.
        const rect = (hostRef.current as unknown as HTMLElement | null)?.getBoundingClientRect?.();
        if (rect && rect.width > 0) setHostWidthPx(Math.round(rect.width));
        if (rect && rect.height > 0) setContainerHeightPx(Math.round(rect.height));
    }, []);
    const [rightDragWidthPx, setRightDragWidthPx] = React.useState<number | null>(null);
    const [detailsDragWidthPx, setDetailsDragWidthPx] = React.useState<number | null>(null);
    const [bottomDragHeightPx, setBottomDragHeightPx] = React.useState<number | null>(null);
    // `useLocalSetting` may return `undefined` transiently during hydration. Treat the setting as
    // enabled unless it has been explicitly disabled to avoid hiding panes on initial load.
    const multiPaneEnabled = useLocalSetting('uiMultiPanePanelsEnabled') !== false;

    // Phone-width web still uses the tablet overlay rules for auxiliary panes.
    const besidePage = deviceType !== 'phone';
    const arrangement = props.arrangement === 'editor' && multiPaneEnabled && besidePage ? 'editor' : 'session';
    const mirrored = arrangement === 'editor';
    // The shell's tail (calm-shell R4-2, R11-1): this page's rail stands there, on the canvas beside the page
    // sheet, and with the `canvas` placement its docked right column too; only for the one page on screen at
    // the trailing edge (not Editor first, not one pane of a split). The layout keeps budgeting the
    // width the sheet has when the tail is empty, so every placement resolves the same columns.
    const shellTail = useAppShellTail();
    // The tail slots draw this page's rail and docked column only while it is focused; they read that
    // themselves by subscription, so a tab switch renders the slots, not this host.
    const destinationFocus = useDestinationFocusSignal();
    const soleScope = useOptionalWorkspaceNavigation(selectSoleScope);
    const railTail = shellTail?.railOnCanvas === true && Platform.OS === 'web' && !mirrored && soleScope ? shellTail : null;
    const canvasTail = railTail?.placement === 'canvas' ? railTail : null;
    const hostWidthPx = railTail?.containerWidthPx ?? measuredHostWidthPx;
    const rightTail = React.useMemo(() => (canvasTail ? { host: canvasTail.rightHost, focus: destinationFocus } : undefined),
        [canvasTail, destinationFocus]);
    // The swap travels (lab FL): read the columns where they are before the new order commits, then
    // slide each from there once it has.
    const reducedMotion = useReducedMotionPreference();
    const committedArrangementRef = React.useRef(arrangement);
    const travelStartRef = React.useRef<ArrangementTravelStart | null>(null);
    if (Platform.OS === 'web' && committedArrangementRef.current !== arrangement && travelStartRef.current === null) {
        travelStartRef.current = captureArrangementTravelStart(hostRef.current);
    }
    // Native has no DOM planes to travel: the sheet cross-fades instead, the web's reduced-motion form
    // (opacity only, on the native driver), so the swap still reads as one change.
    const nativeSheetOpacity = React.useRef(new Animated.Value(1)).current;
    React.useLayoutEffect(() => {
        const previous = committedArrangementRef.current;
        committedArrangementRef.current = arrangement;
        const start = travelStartRef.current;
        travelStartRef.current = null;
        if (start) playArrangementTravel(hostRef.current, start, reducedMotion);
        if (Platform.OS === 'web' || previous === arrangement) return;
        nativeSheetOpacity.setValue(0.4);
        const fade = Animated.timing(nativeSheetOpacity, {
            toValue: 1,
            duration: motionTokens.overlay.panel.reducedMotionFadeMs,
            easing: motionTokens.easing.standard,
            useNativeDriver: true,
        });
        fade.start();
        return () => fade.stop();
    }, [arrangement, nativeSheetOpacity, reducedMotion]);
    const [mainDrawerOpen, setMainDrawerOpen] = React.useState(false);
    const mainDrawerOpenRef = React.useRef(mainDrawerOpen);
    mainDrawerOpenRef.current = mainDrawerOpen;
    const beforeMainDrawerOpenRef = React.useRef(props.onBeforeMainDrawerOpen);
    beforeMainDrawerOpenRef.current = props.onBeforeMainDrawerOpen;
    const [sessionDragWidthPx, setSessionDragWidthPx] = React.useState<number | null>(null);
    const sessionColumnWidthPx = usePaneGeometry('sessionColumnWidthPx');
    const mainPresentationRef = React.useRef<'docked' | 'overlay'>('docked');
    const drawerControls = React.useMemo(() => ({ open: () => {
        if (mainPresentationRef.current !== 'overlay' || mainDrawerOpenRef.current) return;
        beforeMainDrawerOpenRef.current?.();
        mainDrawerOpenRef.current = true;
        setMainDrawerOpen(true);
    }, close: () => { mainDrawerOpenRef.current = false; setMainDrawerOpen(false); } }), []);
    React.useLayoutEffect(() => { if (!mirrored) drawerControls.close(); }, [drawerControls, mirrored]);
    React.useEffect(() => { props.onMainDrawerControlsChange?.(drawerControls); return () => props.onMainDrawerControlsChange?.(null); }, [drawerControls, props.onMainDrawerControlsChange]);
    const rightPaneWidthPx = usePaneGeometry('rightPaneWidthPx');
    const detailsPaneWidthPx = usePaneGeometry('detailsPaneWidthPx');
    const bottomPaneHeightPx = usePaneGeometry('bottomPaneHeightPx');

    const rightPane = props.rightPane ?? null;
    const detailsPane = props.detailsPane ?? (mirrored ? props.emptyEditorPane ?? EMPTY_EDITOR : null);
    const bottomPane = props.bottomPane ?? null;
    // A pane presented over the session column takes no column of its own.
    const rightInMain = props.rightSurfaces === undefined && props.rightPlacement === 'main' && mirrored && rightPane !== null;
    const rightOpen = (props.rightOpen ?? rightPane !== null) && !rightInMain;
    const detailsOpen = mirrored || (props.detailsOpen ?? detailsPane !== null);
    const bottomOpen = props.bottomOpen ?? bottomPane !== null;
    // A page shown beside another list (an item open in the Inbox) is there for its item alone: the item fills the
    // pane, and the page's own list and rail wait on its full page.
    const besideOtherList = useHappierCollectionDetailWidth() !== null;
    const detailAlone = besidePage && besideOtherList && props.destinationOwnsDetails === true && detailsOpen;
    const requestedMainHidden = detailAlone || (besidePage && props.mainHidden === true && (rightOpen || detailsOpen));
    const actionRail = detailAlone ? null : props.actionRail;
    // Resolve the optional rail's layout first; destination-only content takes the whole host.
    const [railReportsVacant, setRailVacant] = React.useState(false);
    // Treat the rail as vacant only when More has another home, so panels and Customize stay reachable.
    const railVacant = railReportsVacant && railTail?.railMoreHost != null;
    // A plugin detail can acquire a companion after its first paint. Its rail keeps the same slot while
    // vacant, so neither the split width nor the dock/overlay decision changes when the icon arrives.
    const collapseVacantRail = railVacant && !(detailsOpen && props.detailsHostPluginNavigation);
    const railWidthPx = actionRail != null && !collapseVacantRail ? PANE_ACTION_RAIL_WIDTH : 0;
    const dockContainerWidthPx = Math.max(0, hostWidthPx - railWidthPx);
    const mainMinPx = requestedMainHidden ? 0 : (props.mainMinWidthPx ?? PANE_SIZING_DEFAULTS.mainMinPx);
    // With both side panes docked the canonical main column may run a little narrower; a caller's
    // own minimum is the content's real floor and holds in every layout.
    const mainMinPxThreePane = requestedMainHidden
        ? 0
        : (props.mainMinWidthPx ?? PANE_SIZING_DEFAULTS.mainMinThreePanePx);
    const right = PANE_SIZING_DEFAULTS.right;
    const details = PANE_SIZING_DEFAULTS.details;

    // The main column's reading width: an undragged right pane takes the canvas a wide window leaves beyond it.
    const mainReadingWidthPx = useLayoutMaxWidth('conversation');
    const storedEffectiveDetailsDockWidthPx = Math.max(details.minPx, resolveDetailsDockPreferredPx({
        storedPx: detailsPaneWidthPx ?? details.minPx,
        storedDefaultPx: paneGeometryDefaults.detailsPaneWidthPx,
        destinationPreferredPx: props.detailsPreferredWidthPx,
        budgetMaxPx: dockContainerWidthPx - mainMinPx,
    }));
    const storedEffectiveRightDockWidthPx = Math.max(right.minPx, resolveRightDockPreferredPx({
        storedPx: rightPaneWidthPx ?? right.defaultPx,
        storedDefaultPx: paneGeometryDefaults.rightPaneWidthPx,
        containerWidthPx: dockContainerWidthPx,
        mainReadingWidthPx,
        besidePx: detailsOpen ? storedEffectiveDetailsDockWidthPx : 0,
    }));
    const effectiveRightDockWidthPx = rightDragWidthPx ?? storedEffectiveRightDockWidthPx;
    const effectiveDetailsDockWidthPx = detailsDragWidthPx ?? storedEffectiveDetailsDockWidthPx;
    const rightPreferredPxForLayout = effectiveRightDockWidthPx;
    const detailsPreferredPxForLayout = effectiveDetailsDockWidthPx;
    const bottomPreferredPxForLayout = bottomDragHeightPx ?? Math.max(PANE_SIZING_DEFAULTS.bottom.minPx, bottomPaneHeightPx ?? PANE_SIZING_DEFAULTS.bottom.minPx);
    const resolvedBottomLayout = resolveBottomPaneLayout({
        containerHeightPx,
        mainMinHeightPx: PANE_SIZING_DEFAULTS.mainMinPx,
        bottomMinHeightPx: PANE_SIZING_DEFAULTS.bottom.minPx,
        preferredHeightPx: bottomPreferredPxForLayout,
    });
    // A side pane that opts into the overlay-at-threshold behavior becomes an overlay once its preferred
    // width would leave the main content narrower than its minimum. A pane that does not opt in stays
    // docked and is clamped at that budget instead. (Details decides per open, below.)
    const singlePaneBudgetMaxPx = React.useMemo(() => {
        const clamp = (value: number, minPx: number, maxPx: number) => Math.min(maxPx, Math.max(minPx, value));
        return { rightMax: clamp(dockContainerWidthPx - mainMinPx, right.minPx, right.maxPx) };
    }, [dockContainerWidthPx, mainMinPx, right.maxPx, right.minPx]);
    const rightPrefersOverlay = right.overlayWhenWiderThanBudget
        && (rightDragWidthPx != null || storedEffectiveRightDockWidthPx > singlePaneBudgetMaxPx.rightMax + 1);
    // One decision per open (UI refinements 2026-11-18): Details docks whenever its minimum fits beside main with the
    // rail reserved, its stored width clamped to that budget; a stored width never floats it. A person pulling the pane
    // past the budget floats it for the rest of this open, and pulling it back under docks it again.
    const [detailsPulledPastBudget, setDetailsPulledPastBudget] = React.useState(false);
    if (!detailsOpen && detailsPulledPastBudget) setDetailsPulledPastBudget(false);
    const detailsPrefersOverlay = details.overlayWhenWiderThanBudget
        && (detailsDragWidthPx != null || detailsPulledPastBudget);

    const paneLayoutInput = {
        arrangement,
        sessionWidthPx: sessionDragWidthPx ?? sessionColumnWidthPx ?? PANE_SIZING_DEFAULTS.session.defaultPx,
        containerWidthPx: dockContainerWidthPx,
        deviceType: multiPaneDeviceType,
        multiPaneEnabled,
        rightOpen,
        detailsOpen,
        destinationOwnsDetails: props.destinationOwnsDetails,
        rightPreferOverlayWhenPreferredDoesNotFit: rightPrefersOverlay,
        detailsPreferOverlayWhenPreferredDoesNotFit: detailsPrefersOverlay,
        detailsOverPage: props.detailsOverPage,
        detailsOpenedFrom: props.detailsOpenedFrom ?? null,
        mainMinPx,
        mainMinPxThreePane,
        rightMinPx: right.minPx,
        detailsMinPx: details.minPx,
        rightPreferredPx: rightPreferredPxForLayout,
        detailsPreferredPx: detailsPreferredPxForLayout,
    } satisfies ResolvePaneLayoutInput;
    const baseLayout = resolvePaneLayout(paneLayoutInput);
    mainPresentationRef.current = baseLayout.main;
    const destinationDetailOnly = baseLayout.kind === 'single' && baseLayout.details === 'overlay';
    const mainCanHide = besidePage && baseLayout.kind !== 'single';
    // A page's list steps aside when its detail and the detail's companion cannot both dock beside it.
    const mainHidden = mainCanHide && (requestedMainHidden || resolveDestinationListYields(baseLayout, paneLayoutInput));
    const { kind, main: mainPresentation, right: rightPresentation, details: detailsPresentation } = applyMainHiddenLayoutOverride({
        arrangement,
        mainHidden,
        containerWidthPx: paneLayoutInput.containerWidthPx,
        rightOpen,
        detailsOpen,
        baseLayout,
    });
    // Page content changes independently of pane geometry. Publish the same
    // resolved layout to the pane hosts and context until its three facts change.
    const resolvedLayout = React.useMemo(() => ({
        kind,
        main: mainPresentation,
        right: rightPresentation,
        details: detailsPresentation,
    }), [detailsPresentation, kind, mainPresentation, rightPresentation]);
    // The rail stays mounted while vacant, so it can say when it has an action again.
    const mountActionRail = actionRail != null && !destinationDetailOnly;
    const showActionRail = mountActionRail && !railVacant;
    // A floating companion (the Voice Orb) keeps clear of the rail: its window rectangle is published.
    const railColumnRef = React.useRef<View | null>(null);
    const reportRailRectValue = useReportSessionCockpitActionRailRect(showActionRail);
    const reportRailRect = React.useCallback(() => {
        railColumnRef.current?.measureInWindow((x, y, width, height) => {
            reportRailRectValue(width > 0 && height > 0 ? { x, y, width, height } : null);
        });
    }, [reportRailRectValue]);
    const containerWidthPx = destinationDetailOnly ? Math.max(0, hostWidthPx) : dockContainerWidthPx;
    const effectiveBottomPresentation = destinationDetailOnly ? 'hidden' : resolvedBottomLayout.presentation;

    const bottomStoredMaxHeightPxForSizing =
        effectiveBottomPresentation === 'docked'
            ? resolvedBottomLayout.dockMaxHeightPx
            : resolvedBottomLayout.overlayMaxHeightPx;
    const storedEffectiveBottomDockHeightPx = Math.min(bottomStoredMaxHeightPxForSizing, Math.max(PANE_SIZING_DEFAULTS.bottom.minPx, bottomPaneHeightPx ?? PANE_SIZING_DEFAULTS.bottom.minPx));
    const effectiveBottomDockHeightPx = bottomDragHeightPx ?? storedEffectiveBottomDockHeightPx;
    const mainRegionHeightPx = Math.max(
        0,
        containerHeightPx - (
            bottomOpen && Boolean(bottomPane) && effectiveBottomPresentation === 'docked'
                ? effectiveBottomDockHeightPx
                : 0
        ),
    );
    const bottomResizeMaxHeightPx =
        bottomDragHeightPx != null
            ? resolvedBottomLayout.overlayMaxHeightPx
            : bottomStoredMaxHeightPxForSizing;

    // NOTE: When both panes are open on narrow widths, `resolvePaneLayout` can return `overlayStack`
    // with `right: 'hidden'` + `details: 'overlay'`. We intentionally keep the right pane "open"
    // in state (but hidden by layout) so that closing details returns the user back to the right
    // pane on small screens.

    const dockSizing = resolveDockedPaneSizing({
        arrangement,
        sessionWidthPx: sessionDragWidthPx ?? sessionColumnWidthPx ?? PANE_SIZING_DEFAULTS.session.defaultPx,
        mainDocked: !mainHidden && resolvedLayout.main === 'docked',
        containerWidthPx,
        mainMinPx: mainHidden ? 0 : mainMinPx,
        rightMinPx: right.minPx,
        detailsMinPx: details.minPx,
        rightWidthPx: effectiveRightDockWidthPx,
        detailsWidthPx: effectiveDetailsDockWidthPx,
        rightGlobalMinPx: right.minPx,
        rightGlobalMaxPx: right.maxPx,
        detailsGlobalMinPx: details.minPx,
        detailsGlobalMaxPx: details.maxPx,
        rightDocked: resolvedLayout.right === 'docked' && Boolean(rightPane),
        detailsDocked: resolvedLayout.details === 'docked' && Boolean(detailsPane),
    });

    const mainRegionWidthPx = mirrored ? (resolvedLayout.main === 'overlay' ? Math.min(PANE_SIZING_DEFAULTS.mainMinPx, containerWidthPx * 0.9) : dockSizing.mainWidthPx ?? 0) : Math.max(
        0,
        containerWidthPx
            - (resolvedLayout.right === 'docked' && Boolean(rightPane) ? dockSizing.rightWidthPx : 0)
            - (resolvedLayout.details === 'docked' && Boolean(detailsPane) ? dockSizing.detailsWidthPx : 0),
    );

    // On a phone an overlay fills its region whatever width it asks for, so it has no edge to drag.
    const prefersFullScreenOverlay = deviceType === 'phone';
    const baseSizing = React.useMemo(() => {
        const overlayRegionWidthPx = mirrored ? dockSizing.detailsWidthPx : mainRegionWidthPx;
        const clampOverlayWidth = (value: number, minPx: number) => {
            if (destinationDetailOnly) return containerWidthPx;
            if (prefersFullScreenOverlay) return Math.max(minPx, overlayRegionWidthPx);
            if (!Number.isFinite(value)) return minPx;
            return Math.min(overlayRegionWidthPx, Math.max(minPx, value));
        };
        const rightWidthPx = resolvedLayout.right === 'docked'
            ? dockSizing.rightWidthPx
            : resolvedLayout.right === 'overlay'
                ? clampOverlayWidth(rightPreferredPxForLayout, right.minPx)
                : 0;
        const detailsWidthPx = resolvedLayout.details === 'docked'
            ? dockSizing.detailsWidthPx
            : resolvedLayout.details === 'overlay'
                ? clampOverlayWidth(detailsPreferredPxForLayout, details.minPx)
                : 0;
        const rightMaxWidthPx = resolvedLayout.right === 'docked'
            ? dockSizing.rightMaxWidthPx
            : resolvedLayout.right === 'overlay'
                ? Math.max(right.minPx, overlayRegionWidthPx)
                : right.maxPx;
        const detailsMaxWidthPx = resolvedLayout.details === 'docked'
            ? dockSizing.detailsMaxWidthPx
            : resolvedLayout.details === 'overlay'
                ? Math.max(details.minPx, overlayRegionWidthPx)
                : details.maxPx;
        return { rightWidthPx, detailsWidthPx, rightMaxWidthPx, detailsMaxWidthPx };
    }, [
        prefersFullScreenOverlay,
        mirrored,
        destinationDetailOnly,
        containerWidthPx,
        details.maxPx,
        details.minPx,
        detailsPreferredPxForLayout,
        dockSizing.detailsMaxWidthPx,
        dockSizing.detailsWidthPx,
        dockSizing.rightMaxWidthPx,
        dockSizing.rightWidthPx,
        mainRegionWidthPx,
        resolvedLayout.details,
        resolvedLayout.right,
        right.maxPx,
        right.minPx,
        rightPreferredPxForLayout,
    ]);

    const effectivePaneSizing = React.useMemo(() => {
        let rightWidthPx = baseSizing.rightWidthPx;
        let detailsWidthPx = baseSizing.detailsWidthPx;
        let rightMaxWidthPx = baseSizing.rightMaxWidthPx;
        let detailsMaxWidthPx = baseSizing.detailsMaxWidthPx;
        let rightMinWidthPx: number | undefined = undefined;
        let detailsMinWidthPx: number | undefined = undefined;

        // A docked pane never grows past its budget, even mid-drag: widening it past that point is
        // the overlay decision (see `onDragDetailsDockWidthPx`), never a wider docked column that
        // would crowd the columns around this host. An overlay can be resized up to the available
        // main-region width (a details overlay dragged back under its budget docks again), except a
        // phone overlay, whose width is the region's.
        const overlayMainRegionWidthPx = Math.max(
            0,
            containerWidthPx
                - (resolvedLayout.right === 'docked' ? rightWidthPx : 0)
                - (resolvedLayout.details === 'docked' ? detailsWidthPx : 0),
        );
        if (resolvedLayout.details === 'overlay') {
            if (prefersFullScreenOverlay) {
                detailsMinWidthPx = detailsWidthPx;
                detailsMaxWidthPx = detailsWidthPx;
            } else detailsMaxWidthPx = Math.max(detailsMaxWidthPx, overlayMainRegionWidthPx);
        }
        if (resolvedLayout.right === 'overlay') {
            if (prefersFullScreenOverlay) {
                rightMinWidthPx = rightWidthPx;
                rightMaxWidthPx = rightWidthPx;
            } else rightMaxWidthPx = Math.max(rightMaxWidthPx, overlayMainRegionWidthPx);
        }

        if (mainHidden && !mirrored) {
            const rightDocked = Boolean(rightPane) && resolvedLayout.right === 'docked';
            const detailsPresent = Boolean(detailsPane) && resolvedLayout.details !== 'hidden';
            const rightPresent = Boolean(rightPane) && resolvedLayout.right !== 'hidden';
            if (detailsPresent) {
                // With main hidden, stretch the visible details pane to avoid empty space
                // to the maximum available width (including widths above the default global max).
                const available = containerWidthPx - (rightDocked ? rightWidthPx : 0);
                detailsWidthPx = available;
                detailsMaxWidthPx = available;
                detailsMinWidthPx = available;
            } else if (rightPresent) {
                const available = containerWidthPx;
                rightWidthPx = available;
                rightMaxWidthPx = available;
                rightMinWidthPx = available;
            }
        }
        if (destinationDetailOnly) {
            detailsWidthPx = containerWidthPx;
            detailsMinWidthPx = containerWidthPx;
            detailsMaxWidthPx = containerWidthPx;
        }
        return { rightWidthPx, detailsWidthPx, rightMaxWidthPx, detailsMaxWidthPx, rightMinWidthPx, detailsMinWidthPx };
    }, [
        baseSizing.detailsMaxWidthPx,
        baseSizing.detailsWidthPx,
        baseSizing.rightMaxWidthPx,
        baseSizing.rightWidthPx,
        containerWidthPx,
        detailsPane,
        destinationDetailOnly,
        mainHidden,
        mirrored,
        prefersFullScreenOverlay,
        resolvedLayout.details,
        resolvedLayout.right,
        rightPane,
    ]);

    const onCommitRightDockWidthPx = React.useCallback((nextWidthPx: number) => {
        writePaneGeometry('rightPaneWidthPx', nextWidthPx);
    }, [containerWidthPx]);
    const onCommitDetailsDockWidthPx = React.useCallback((nextWidthPx: number) => {
        writePaneGeometry('detailsPaneWidthPx', nextWidthPx);
    }, [containerWidthPx]);
    // The docked budget is what main's minimum leaves (minus a docked neighbour). A pull past it
    // (`exceededMaxPx`) carries the attempted width, which is what flips the layout to an overlay for a
    // pane that opts in; the docked handle then unmounts mid-drag, so the pulled width is kept.
    const detailsDockBudgetRef = React.useRef({ budgetPx: 0, docked: false });
    detailsDockBudgetRef.current = {
        budgetPx: Math.max(
            details.minPx,
            dockContainerWidthPx - mainMinPx - (resolvedLayout.right === 'docked' && rightPane ? effectivePaneSizing.rightWidthPx : 0),
        ),
        docked: resolvedLayout.details === 'docked',
    };
    const lastDetailsDragWidthRef = React.useRef<number | null>(null);
    const onDragDetailsDockWidthPx = React.useCallback((
        nextWidthPx: number | null,
        meta?: Readonly<{ attemptedSizePx: number; exceededMaxPx: boolean }> | null,
    ) => {
        if (nextWidthPx == null) {
            const pulled = lastDetailsDragWidthRef.current;
            lastDetailsDragWidthRef.current = null;
            setDetailsDragWidthPx(null);
            if (pulled == null) return;
            const pastBudget = details.overlayWhenWiderThanBudget && pulled > detailsDockBudgetRef.current.budgetPx + 1;
            setDetailsPulledPastBudget(pastBudget);
            if (pastBudget) onCommitDetailsDockWidthPx(pulled);
            return;
        }
        const width = details.overlayWhenWiderThanBudget && detailsDockBudgetRef.current.docked && meta?.exceededMaxPx === true
            ? meta.attemptedSizePx
            : nextWidthPx;
        lastDetailsDragWidthRef.current = width;
        setDetailsDragWidthPx(width);
    }, [details.overlayWhenWiderThanBudget, onCommitDetailsDockWidthPx]);
    const onCommitBottomDockHeightPx = React.useCallback((nextHeightPx: number) => {
        writePaneGeometry('bottomPaneHeightPx', nextHeightPx);
    }, [containerHeightPx]);
    const onResetRightDockWidthPx = React.useCallback(() => {
        writePaneGeometry('rightPaneWidthPx', paneGeometryDefaults.rightPaneWidthPx);
    }, []);
    const onResetDetailsDockWidthPx = React.useCallback(() => {
        writePaneGeometry('detailsPaneWidthPx', paneGeometryDefaults.detailsPaneWidthPx);
    }, []);
    const onResetMainDockWidthPx = React.useCallback(() => {
        writePaneGeometry('sessionColumnWidthPx', paneGeometryDefaults.sessionColumnWidthPx);
    }, []);
    const onResetBottomDockHeightPx = React.useCallback(() => {
        writePaneGeometry('bottomPaneHeightPx', paneGeometryDefaults.bottomPaneHeightPx);
    }, []);
    const onCommitMainDockWidthPx = React.useCallback((widthPx: number) => {
        writePaneGeometry('sessionColumnWidthPx', widthPx);
    }, []);
    const onCloseMain = React.useCallback(() => {
        drawerControls.close(); props.onSetMainHidden?.(true);
    }, [drawerControls, props.onSetMainHidden]);

    // Opening the side column unfolds one that Details opened from main folded (`appPaneReducer`), so
    // the rail asks the layout without that opener before deciding whether Details must go.
    const rightHiddenWithDetails = (input: ResolvePaneLayoutInput) => applyMainHiddenLayoutOverride({
        arrangement,
        mainHidden,
        containerWidthPx: input.containerWidthPx,
        rightOpen: true,
        detailsOpen,
        baseLayout: resolvePaneLayout({ ...input, rightOpen: true }),
    }).right === 'hidden';
    const rightPaneHiddenByDetails: RightPaneHiddenByDetails = !detailsOpen || !rightHiddenWithDetails(paneLayoutInput)
        ? false
        : paneLayoutInput.detailsOpenedFrom === 'main' && !rightHiddenWithDetails({ ...paneLayoutInput, detailsOpenedFrom: null })
            ? 'folded'
            : true;
    const railOnCanvas = railTail !== null;
    // Focus reaches the rail only through the vacant ⋯ host it chooses: a tab switch that leaves that host
    // unchanged keeps the rail's context, so its consumers (the whole action rail) do not render.
    // Only a vacant rail follows focus here (its ⋯ moves to the title bar of the focused page).
    const destinationFocusedWhileVacant = React.useSyncExternalStore(
        railVacant ? destinationFocus.subscribe : subscribeToNothing,
        () => railVacant && destinationFocus.get(), () => railVacant && destinationFocus.get());
    const vacantMoreHost = destinationFocusedWhileVacant ? railTail?.railMoreHost ?? null : null;
    const railContext = React.useMemo(() => ({
        visible: showActionRail,
        mirrored,
        onCanvas: railOnCanvas,
        onVacantChange: setRailVacant,
        vacantMoreHost,
        contentWidthPx: containerWidthPx,
        rightPaneHiddenByDetails,
    }), [showActionRail, mirrored, railOnCanvas, containerWidthPx, rightPaneHiddenByDetails, vacantMoreHost]);
    const detailsAvailable = resolvePaneLayout({ ...paneLayoutInput, rightOpen: true, detailsOpen: true }).details === 'docked';
    const layoutContext = React.useMemo<AppPaneScopeLayoutState>(() => ({
        // An item alone in another list's pane has no list of its own to hide or bring back there.
        arrangement, mainHidden: mainHidden && !detailAlone, mainCanHide: mainCanHide && !detailAlone, mainDrawerOpen, effectiveDetailsOpen: detailsOpen,
        detailsAvailable,
        detailsWorkspaceScopeId: props.detailsWorkspaceScopeId,
        containerWidthPx,
        containerHeightPx,
        mainRegionWidthPx,
        sideRegionWidthPx: effectivePaneSizing.rightWidthPx,
        detailsRegionWidthPx: effectivePaneSizing.detailsWidthPx,
        mainRegionHeightPx,
        multiPaneEnabled,
        deviceType: multiPaneDeviceType,
        layout: resolvedLayout,
        bottomPresentation: effectiveBottomPresentation,
    }), [
        arrangement, mainHidden, mainCanHide, detailAlone, mainDrawerOpen, detailsOpen, detailsAvailable, props.detailsWorkspaceScopeId,
        containerHeightPx,
        containerWidthPx,
        mainRegionHeightPx,
        mainRegionWidthPx,
        effectivePaneSizing.rightWidthPx,
        effectivePaneSizing.detailsWidthPx,
        multiPaneDeviceType,
        multiPaneEnabled,
        effectiveBottomPresentation,
        resolvedLayout,
    ]);

    // Each column tells what it opens where it was opened from (Details' opener rule). Memoized on
    // the caller's nodes so the columns keep their identity between renders.
    const regionMain = React.useMemo(
        () => <PaneRegionProvider region="main">{props.main}</PaneRegionProvider>,
        [props.main],
    );
    const regionRightPane = React.useMemo(
        () => (rightPane ? <ScreenBackdropBoundary><PaneRegionProvider region={rightInMain ? 'main' : 'side'}>{rightPane}</PaneRegionProvider></ScreenBackdropBoundary> : null),
        [rightInMain, rightPane],
    );
    const regionRightSurfaces = React.useMemo(() => props.rightSurfaces?.map(surface => ({
        ...surface,
        content: <ScreenBackdropBoundary><PaneRegionProvider region={surface.placement === 'main' ? 'main' : 'side'}>{surface.content}</PaneRegionProvider></ScreenBackdropBoundary>,
    })), [props.rightSurfaces]);
    const regionDetailsPane = React.useMemo(
        () => (detailsPane ? <ScreenBackdropBoundary><PaneRegionProvider region="details">{detailsPane}</PaneRegionProvider></ScreenBackdropBoundary> : null),
        [detailsPane],
    );

    const isolatedBottomPane = React.useMemo(
        () => bottomPane == null ? null : <ScreenBackdropBoundary>{bottomPane}</ScreenBackdropBoundary>,
        [bottomPane],
    );
    const columnsContent = (
        <>
            <MultiPaneHostWithBottom
                main={regionMain}
                hideMain={mainHidden || (resolvedLayout.main === 'overlay' && !mainDrawerOpen)}
                mainOwnsDetails={props.destinationOwnsDetails}
                mirrored={mirrored}
                detailsClosable={!mirrored}
                mainDrawerOpen={mainDrawerOpen}
                mainAccessibilityLabel={props.mainAccessibilityLabel}
                mainOverlayFocusReturnRef={props.mainOverlayFocusReturnRef}
                mainDockWidthPx={mainRegionWidthPx}
                mainDockMaxWidthPx={dockSizing.mainMaxWidthPx}
                onCommitMainDockWidthPx={onCommitMainDockWidthPx}
                onDragMainDockWidthPx={setSessionDragWidthPx}
                onResetMainDockWidthPx={onResetMainDockWidthPx}
                onResetRightDockWidthPx={onResetRightDockWidthPx}
                onResetDetailsDockWidthPx={onResetDetailsDockWidthPx}
                onResetBottomDockHeightPx={onResetBottomDockHeightPx}
                onCloseMain={onCloseMain}
                rightPane={regionRightPane}
                rightSurfaces={regionRightSurfaces}
                onCloseMainSurface={props.onCloseMainSurface}
                rightInMain={rightInMain}
                detailsPane={regionDetailsPane}
                // A drawer beside the docked side column only quiets main (lab FB1), however Details was opened
                // (the side list, a cold file link); a drawer alone over main shades it.
                detailsScrim={!mirrored && resolvedLayout.right === 'docked' ? 'soft' : 'standard'}
                detailsArePage={props.detailsArePage}
                detailsOverPage={props.detailsOverPage}
                detailsCompanion={props.detailsCompanion}
                // A phone's overlay pane takes the whole region, as a details-only destination does (`dockSizing`).
                overlayFillsRegion={prefersFullScreenOverlay || destinationDetailOnly}
                layout={resolvedLayout}
                rightDockWidthPx={effectivePaneSizing.rightWidthPx}
                detailsDockWidthPx={effectivePaneSizing.detailsWidthPx}
                rightDockMinWidthPx={effectivePaneSizing.rightMinWidthPx}
                detailsDockMinWidthPx={mirrored ? effectivePaneSizing.detailsWidthPx : effectivePaneSizing.detailsMinWidthPx}
                rightDockMaxWidthPx={effectivePaneSizing.rightMaxWidthPx}
                detailsDockMaxWidthPx={effectivePaneSizing.detailsMaxWidthPx}
                onCloseRight={props.onCloseRight ?? NOOP}
                onCloseDetails={props.onCloseDetails ?? NOOP}
                onCommitRightDockWidthPx={onCommitRightDockWidthPx}
                onCommitDetailsDockWidthPx={onCommitDetailsDockWidthPx}
                onDragRightDockWidthPx={setRightDragWidthPx}
                onDragDetailsDockWidthPx={onDragDetailsDockWidthPx}
                bottomPane={isolatedBottomPane}
                bottomPresentation={effectiveBottomPresentation}
                bottomDockHeightPx={effectiveBottomDockHeightPx}
                bottomDockMinHeightPx={PANE_SIZING_DEFAULTS.bottom.minPx}
                bottomDockMaxHeightPx={bottomResizeMaxHeightPx}
                onCloseBottom={props.onCloseBottom ?? NOOP}
                onCommitBottomDockHeightPx={onCommitBottomDockHeightPx}
                onDragBottomDockHeightPx={setBottomDragHeightPx}
                rightOverlayFocusReturnRef={props.rightOverlayFocusReturnRef}
                detailsOverlayFocusReturnRef={props.detailsOverlayFocusReturnRef}
                rightTail={rightTail}
                rightDivider={railTail?.divider ?? 'line'}
                bottomOverlayFocusReturnRef={props.bottomOverlayFocusReturnRef}
            />
            {mountActionRail ? (
                <RailTailSlot focus={railTail ? destinationFocus : undefined} host={railTail?.railHost ?? null}>
                <View
                    ref={railColumnRef}
                    testID="pane-action-rail-column"
                    onLayout={reportRailRect}
                    style={[styles.railColumn, collapseVacantRail ? styles.railColumnVacant : null]}
                >
                    {/* On the canvas the rail paints nothing of its own: it coats the canvas around its panel's tab
                        (R11-1/R11-2). Inside a page (native, Editor first, a split pane) it stands on the same chrome coat
                        as the app rail, never on a content plate (owner 2026-11-11, desktop #25a). */}
                    {railTail ? null : <AppShellMaterialPlane group={railCoat.group} color={railCoat.color}
                        translucentColor={railCoat.translucentColor} style={StyleSheet.absoluteFill} />}
                    {/* One parent in every placement, so a placement change never remounts the rail. */}
                    <View style={styles.railSurface}>
                        <PaneRegionProvider region="main">{actionRail}</PaneRegionProvider>
                    </View>
                </View>
                </RailTailSlot>
            ) : null}
        </>
    );
    // A page that wraps the columns puts them in a box of its own, which stacks its children: they bring their row.
    const columns = Platform.OS === 'web' ? props.wrapContent ? (
        <View style={[styles.root, mirrored ? { flexDirection: 'row-reverse' } : null]}>{columnsContent}</View>
    ) : columnsContent : (
        <Animated.View style={[styles.root, mirrored ? { flexDirection: 'row-reverse' } : null, { opacity: nativeSheetOpacity }]}>
            {columnsContent}
        </Animated.View>
    );

    return (
        <PaneActionRailContext.Provider value={railContext}>
            <View
                testID={props.testID}
                style={[styles.root, mirrored ? { flexDirection: 'row-reverse' } : null]}
                {...props.rootProps}
                ref={hostRef}
                onLayout={(event) => {
                    const next = Math.round(event?.nativeEvent?.layout?.width ?? 0);
                    if (Number.isFinite(next) && next > 0) {
                        setHostWidthPx((prev) => (Math.abs(prev - next) > 1 ? next : prev));
                    }
                    const nextHeight = Math.round(event?.nativeEvent?.layout?.height ?? 0);
                    if (Number.isFinite(nextHeight) && nextHeight > 0) {
                        setContainerHeightPx((prev) => (Math.abs(prev - nextHeight) > 1 ? nextHeight : prev));
                    }
                }}
            >
                <AppPaneScopeLayoutProvider value={layoutContext}>
                    {/* One page takes the shell's tail; a pane host nested inside it never does. */}
                    <AppShellTailContext.Provider value={null}>
                        {props.wrapContent ? props.wrapContent(columns) : columns}
                    </AppShellTailContext.Provider>
                </AppPaneScopeLayoutProvider>
            </View>
        </PaneActionRailContext.Provider>
    );
});

function RailTailSlot(props: Readonly<{
    focus: DestinationFocusSignal | undefined;
    host: HTMLElement | null;
    children: React.ReactElement;
}>): React.ReactNode {
    const focused = React.useSyncExternalStore(props.focus?.subscribe ?? subscribeToNothing,
        () => props.focus?.get() ?? null, () => props.focus?.get() ?? null);
    return <AppShellTailSlot host={props.host} hidden={focused === null ? undefined : !focused}>{props.children}</AppShellTailSlot>;
}

const subscribeToNothing = () => () => {};

const stylesheet = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        flexDirection: 'row',
    },
    // The rail is its own full-height column: one hairline against the column before it, the
    // same paper as the rest of the sheet.
    railColumn: {
        // Exactly the width the layout budgets for the rail; its hairline is drawn inside it.
        width: PANE_ACTION_RAIL_WIDTH,
        overflow: 'hidden',
        flexShrink: 0,
        alignSelf: 'stretch',
    },
    railColumnVacant: { display: 'none' },
    railSurface: { flex: 1, minHeight: 0 },
}));
