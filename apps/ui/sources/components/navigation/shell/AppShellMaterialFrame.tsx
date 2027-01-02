import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { APP_SHELL_CONTENT_SHEET_TEST_ID } from './desktopChrome/desktopChromeMetrics';
import { Platform, View, type ViewStyle } from 'react-native';
import { HappierShellTitleRowContext, resolveVerticalScrollEdgeMaskStyle } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { DesktopMainContentDragSurface } from '@/components/navigation/desktopWindowChrome/DesktopMainContentDragSurface';
import { AtmosphereLayer } from '@/components/atmosphere/AtmosphereLayer';
import { glassSurfacePlaneStyle } from '@/components/ui/glass/glassSurfacePaint';
import { appShellColumnPlaneColor, appShellColumnSurface } from './appRail/appShellColumnSurface';
import { APP_RAIL_WIDTH_PX } from './appRail/appRailMetrics';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { SidebarCollapseIcon } from './SidebarIcons';
import { AppShellTailContext, AppShellTitleMoreHostProvider, type AppShellRightPanelPlacement, type AppShellTail } from './appShellTail';
import { AppShellContentPaneContext } from './appShellContentPane';
import { resolveRightPanelPlacement, RightPanelPlacementAvailabilityContext, type RightPanelPlacement } from '@/components/appShell/panes/arrangement/useRightPanelPlacement';
import { APP_SHELL_SHEET_INSET_PX, APP_SHELL_SHEET_RADIUS_PX, AppShellMaterialPlane, AppShellSheetCorners, useAppShellCanvasCoat, type AppShellPlaneCoat } from './appShellMaterialPlane';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { HorizontalSafeAreaProvider, useHorizontalSafeArea, useHorizontalSafeAreaContentPadding } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { resolveSidebarInsetSplit } from '@/components/navigation/safeArea/horizontalSafeAreaGeometry';
import { AppShellSafeAreaProvider, useWindowSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { AppShellSkipLink } from './AppShellSkipLink';

/**
 * The page is the one lifted sheet: it lies on the window's canvas, inset from the window's right and
 * bottom edges with rounded corners. The rail, the title strip and the navigation column stand around
 * it on that canvas plane (labs `xrail-R1`, calm-shell `csedge.S1`).
 */
const CONTENT_SHEET_RADIUS_PX = APP_SHELL_SHEET_RADIUS_PX;
const CONTENT_SHEET_WINDOW_INSET_PX = APP_SHELL_SHEET_INSET_PX;

/**
 * The column stands above the page (`zIndex: 1` on the web) so its resize handle's target, which reaches past
 * the page edge, stays reachable over the page. React Native Web gives every View `z-index: 0`, a stacking
 * context; the page's slot opts out so the seam cast it holds still paints over the column. React Native's
 * style types have no `auto`, which only the web reads.
 */
const WEB_NO_STACKING_CONTEXT = Platform.OS === 'web' ? { zIndex: 'auto' as unknown as number } : null;

/**
 * The line between the rail and the open column (owner 2026-12-10): a hairline in the seam border role (`border.subtle`,
 * half of `border.default`; owner 2026-12-12) on the rail's trailing edge, faded out toward both ends so it reads as a seam, not a frame. Web and desktop only: on native the
 * column's own plane already parts the two.
 */
const RAIL_COLUMN_DIVIDER_FADE_PX = 48;
const RAIL_COLUMN_DIVIDER_MASK = resolveVerticalScrollEdgeMaskStyle(
    { top: true, bottom: true, left: false, right: false }, { fadeSize: RAIL_COLUMN_DIVIDER_FADE_PX },
);

const stylesheet = StyleSheet.create((theme) => ({
    columnContent: { flex: 1, minHeight: 0, minWidth: 0 },
    railColumnDivider: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        right: 0,
        // Half a CSS pixel: one device pixel on the 2x screens the shell is designed at, like the page sheet's ring.
        width: 0.5,
        backgroundColor: theme.colors.border.subtle,
    },
    // Armed to hide: the rows step back so the capsule's sentence leads (lab D2).
    columnArmed: { opacity: 0.38 },
    releaseLayer: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
    releaseCapsule: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s6,
        paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s6,
        borderRadius: 999, borderWidth: StyleSheet.hairlineWidth,
    },
    releaseLabel: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.primary },
    root: {
        flexDirection: 'column',
        minWidth: 0,
        minHeight: 0,
        flex: 1,
        position: 'relative',
    },
    systemBarPlane: {
        position: 'absolute',
        left: 0,
        right: 0,
    },
    body: {
        flexDirection: 'row',
        minWidth: 0,
        minHeight: 0,
        flex: 1,
        position: 'relative',
    },
    chromePlane: {
        ...glassSurfacePlaneStyle(theme.colors.background.canvas, 'chrome'),
    },
    /**
     * The page's slot beside the column. It owns the sheet's place in the row, so the page and its
     * seam move together through ordinary layout when the column's drawn width changes.
     */
    pageSlot: {
        flex: 1,
        flexDirection: 'row',
        minWidth: 0,
        minHeight: 0,
        ...WEB_NO_STACKING_CONTEXT,
    },
    sheetColumn: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        position: 'relative',
        ...WEB_NO_STACKING_CONTEXT,
    },
    sheetColumnInset: {
        paddingBottom: CONTENT_SHEET_WINDOW_INSET_PX,
    },
    bottomChrome: {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: CONTENT_SHEET_WINDOW_INSET_PX,
        ...glassSurfacePlaneStyle(theme.colors.background.canvas, 'chrome'),
    },
    /**
     * The trailing slot: the window's right inset and the page's action rail before it, on the canvas like
     * the app rail; with the `canvas` placement the page's docked right panel before them.
     */
    tail: {
        flexDirection: 'row',
        flexShrink: 0,
    },
    tailInset: {
        width: CONTENT_SHEET_WINDOW_INSET_PX,
        flexShrink: 0,
        alignSelf: 'stretch',
        ...glassSurfacePlaneStyle(theme.colors.background.canvas, 'chrome'),
    },
    tailHost: {
        flexDirection: 'row',
        flexShrink: 0,
        alignSelf: 'stretch',
    },
    content: {
        flex: 1,
        minWidth: 0,
        minHeight: 0,
    },
    contentPlane: {
        ...glassSurfacePlaneStyle(theme.colors.surface.base, 'content'),
    },
    contentSheet: {
        borderRadius: CONTENT_SHEET_RADIUS_PX,
        overflow: 'hidden',
    },
    /** A joined right panel's first-action tab continues the page's top edge (R11-2): that corner is square. */
    /**
     * The seam shadow. An inert overlay tracing the page sheet's exact footprint (same corners,
     * transparent fill) whose only job is to cast the sheet's lift onto the navigation plane around it.
     * It is the sheet's sibling, not its child, so the clip never cuts the cast; it lives in the page's
     * slot, so it follows the page edge wherever the column's drawn width puts it.
     */
    contentSheetSeamShadow: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: CONTENT_SHEET_WINDOW_INSET_PX,
        borderRadius: CONTENT_SHEET_RADIUS_PX,
        zIndex: 2,
        boxShadow: theme.colors.shadowSeamCastBoxShadow,
    },
    /**
     * With the column collapsed the peek floats over the page's leading edge, right after the rail. It
     * slides out from under the rail: the rail's edge clips it, so it never crosses the icons.
     */
    peekLayer: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        right: 0,
        zIndex: 3,
        overflow: 'hidden',
    },
}));


/** A retained column that is not presented takes no layout and leaves the accessibility tree. */
const HIDDEN_COLUMN = { display: 'none' } as const;

/** The page sheet stands above the bottom inset strip in its column. */
const SHEET_CORNER_INSET = { bottom: CONTENT_SHEET_WINDOW_INSET_PX } as const;

/** How much the column edge follows the pointer past its bounds while dragging (lab ade-shell D2). */
const COLUMN_RUBBER_BAND_RESISTANCE = 0.55;

/** The column's drawn width while a drag gives past a bound: a pure function of the core's overshoot. */
export function resolveColumnDrawnWidthPx(widthPx: number, overshootPx: number): number {
    return Math.max(0, widthPx + overshootPx * COLUMN_RUBBER_BAND_RESISTANCE);
}

/**
 * The armed collapse's hint (lab ade-shell D2): while the drag has passed half the column's minimum,
 * the rows fade and this capsule says what releasing does; moving back disarms it.
 */
function ColumnReleaseToHide() {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    return (
        <View pointerEvents="none" style={styles.releaseLayer} accessibilityLiveRegion="polite">
            <View style={[styles.releaseCapsule, { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.strong }]}>
                <SidebarCollapseIcon size={16} color={theme.colors.text.primary} />
                <Text numberOfLines={1} style={styles.releaseLabel}>{t('panes.mainColumn.sidebarReleaseToHide')}</Text>
            </View>
        </View>
    );
}

// The page sheet is the document's one main landmark and the title strip its banner, so screen-reader
// landmark navigation reaches the page directly. The column names its own navigation landmark.
const WEB_MAIN_LANDMARK = Platform.OS === 'web' ? { role: 'main' as const } : null;
const WEB_BANNER_LANDMARK = Platform.OS === 'web' ? { role: 'banner' as const } : null;
// The tail beside the page (its side panel and pane rail) is the page's complementary landmark.
const WEB_COMPLEMENTARY_LANDMARK = Platform.OS === 'web' ? { role: 'complementary' as const } : null;

/** Paint and geometry for the real shell, independent of navigation/settings subscriptions. */
export function AppShellMaterialFrame(props: Readonly<{
    showChrome: boolean;
    dragEnabled: boolean;
    leftOffsetPx: number;
    sidebarWidth: number;
    /** Resize feedback supplied by the shared core; the sidebar presentation owns its paint. */
    columnResizeState?: Readonly<{ collapseArmed: boolean; overshootPx: number; dragging: boolean }>;
    titleStrip: React.ReactNode;
    rail: React.ReactNode;
    column: React.ReactNode;
    /**
     * Whether the column is presented. Defaults to having a column; a navigator that retains its column across
     * destinations without one passes false, and the plane stays mounted at its place in the tree, hidden.
     */
    columnShown?: boolean;
    peek: React.ReactNode;
    /** The person's right panel separation; the frame resolves it for this window (joined by a line without chrome or off the web). */
    rightPanelPlacement?: RightPanelPlacement;
    children: React.ReactNode;
}>) {
    const styles = stylesheet;
    const columnShown = props.column ? props.columnShown ?? true : false;
    const horizontalArea = useHorizontalSafeArea();
    const titlePadding = useHorizontalSafeAreaContentPadding();
    const windowInsets = useWindowSafeAreaInsets();
    const topBar = props.showChrome ? Math.max(0, windowInsets.top) : 0;
    const bottomBar = props.showChrome ? Math.max(0, windowInsets.bottom) : 0;
    const reservesSystemBars = topBar > 0 || bottomBar > 0;
    // The rail owns the leading window edge even while its neighbouring column is collapsed.
    const insetSplit = resolveSidebarInsetSplit(horizontalArea, { sidebarShown: Boolean(props.rail) });
    const { theme } = useUnistyles();
    // The seam lift and the tail hosts are web only, and a phone has no side panel: those keep the sheet.
    const webChrome = props.showChrome && Platform.OS === 'web';
    const separation = resolveRightPanelPlacement(webChrome, props.rightPanelPlacement);
    const placement: AppShellRightPanelPlacement = separation === 'separate' ? 'canvas' : 'sheet';
    const divider = separation === 'shadow' ? 'shadow' : 'line';
    const [rightHost, setRightHost] = React.useState<HTMLElement | null>(null);
    const [railHost, setRailHost] = React.useState<HTMLElement | null>(null);
    // On the web a View's ref is its element: the tail hosts a page's panel and rail portal into.
    const attachRightHost = React.useCallback((node: unknown) => setRightHost(node as HTMLElement | null), []);
    const attachRailHost = React.useCallback((node: unknown) => setRailHost(node as HTMLElement | null), []);
    const [titleMoreHost, setTitleMoreHost] = React.useState<HTMLElement | null>(null);
    const attachTitleMoreHost = React.useCallback((node: unknown) => setTitleMoreHost(node as HTMLElement | null), []);
    const contentSheet = React.useRef<View>(null);
    const [sheetLayoutListeners] = React.useState(() => ({ current: new Set<() => void>() }));
    const subscribeSheetLayout = React.useCallback((listener: () => void) => {
        sheetLayoutListeners.current.add(listener);
        return () => { sheetLayoutListeners.current.delete(listener); };
    }, []);
    const onSheetLayout = React.useCallback(() => {
        for (const listener of sheetLayoutListeners.current) listener();
    }, []);
    const contentPane = React.useMemo(() => ({ ref: contentSheet, radius: props.showChrome ? CONTENT_SHEET_RADIUS_PX : 0,
        subscribeLayout: subscribeSheetLayout }), [props.showChrome, subscribeSheetLayout]);
    const [pageSlotWidthPx, setPageSlotWidthPx] = React.useState<number | null>(null);
    const handlePageSlotLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        const next = Math.round(event.nativeEvent.layout.width);
        setPageSlotWidthPx((previous) => (previous === next ? previous : next));
    }, []);
    const containerWidthPx = pageSlotWidthPx === null ? null : Math.max(0, pageSlotWidthPx - CONTENT_SHEET_WINDOW_INSET_PX);
    // The cutouts outside the page's corners take the coat of the plane beside them: the column (or, with it
    // hidden, the canvas) on the leading side, the canvas the rail and the window inset stand on at the trailing side.
    const columnCoat = React.useMemo<AppShellPlaneCoat>(() => ({ group: 'sidebar', color: appShellColumnPlaneColor(theme.colors), translucentColor: theme.colors.surface.selected }), [theme.colors]);
    const chromeCoat = useAppShellCanvasCoat();
    const tail = React.useMemo<AppShellTail>(() => ({
        placement,
        divider,
        railOnCanvas: webChrome,
        rightHost: placement === 'canvas' ? rightHost : null,
        railHost: webChrome ? railHost : null,
        railMoreHost: webChrome ? titleMoreHost : null,
        containerWidthPx: webChrome ? containerWidthPx : null,
    }), [containerWidthPx, divider, placement, railHost, rightHost, titleMoreHost, webChrome]);
    const reducedMotion = useReducedMotionPreference();
    // Released past a bound, the edge springs back to the width it kept instead of snapping; while the
    // pointer holds it, it follows 1:1. Reduced motion: it is placed at once.
    const columnSpringBack = Platform.OS === 'web' && !reducedMotion && props.columnResizeState?.dragging !== true ? {
        transitionProperty: 'width',
        transitionDuration: `${motionTokens.spring.travel.durationMs}ms`,
        transitionTimingFunction: motionTokens.easingCss.standard,
    // react-native-web transition style keys; React Native's ViewStyle does not declare them.
    } as unknown as ViewStyle : null;
    return <RightPanelPlacementAvailabilityContext.Provider value={webChrome}>
    <AppShellSafeAreaProvider windowInsets={reservesSystemBars ? windowInsets : null}>
    <DesktopMainContentDragSurface enabled={props.dragEnabled} leftOffsetPx={props.leftOffsetPx}
        style={reservesSystemBars ? [styles.root, { paddingTop: topBar, paddingBottom: bottomBar }] : styles.root}>
        {/* A skip link only where chrome stands before the page; the signed-out Welcome has nothing to skip. */}
        {props.titleStrip || props.rail || props.column ? <AppShellSkipLink topInset={topBar} /> : null}
        {/* The atmosphere's picture lies under every plane; route changes only change the content coat. */}
        <AtmosphereLayer sheetRadius={CONTENT_SHEET_RADIUS_PX} chrome={props.showChrome}
            resizing={props.columnResizeState?.dragging === true} />
        {topBar > 0 ? <AppShellMaterialPlane {...chromeCoat} pointerEvents="none"
            style={[styles.systemBarPlane, { top: 0, height: topBar }]} /> : null}
        {bottomBar > 0 ? <AppShellMaterialPlane {...chromeCoat} pointerEvents="none"
            style={[styles.systemBarPlane, { bottom: 0, height: bottomBar }]} /> : null}
        {props.titleStrip ? <AppShellMaterialPlane group="chrome" color={theme.colors.background.canvas} translucentColor={theme.colors.surface.selected} style={styles.chromePlane}>
            <RetainedPanelSurface isActive={props.showChrome}>
                <View style={titlePadding} {...WEB_BANNER_LANDMARK}><AppShellTitleMoreHostProvider value={attachTitleMoreHost}>{props.titleStrip}</AppShellTitleMoreHostProvider></View>
            </RetainedPanelSurface>
        </AppShellMaterialPlane> : null}
        <View key="shell-body" style={styles.body}>
            {props.rail ? <AppShellMaterialPlane group="chrome" color={theme.colors.background.canvas} translucentColor={theme.colors.surface.selected} style={[styles.chromePlane, {
                width: APP_RAIL_WIDTH_PX + insetSplit.sidebar.padding,
                paddingLeft: insetSplit.sidebar.padding,
                flexShrink: 0,
            }]}>
                {props.rail}
                {columnShown && Platform.OS === 'web' ? <View testID="app-rail-column-divider" pointerEvents="none"
                    style={[styles.railColumnDivider, RAIL_COLUMN_DIVIDER_MASK as ViewStyle]} /> : null}
            </AppShellMaterialPlane> : null}
            {props.column ? <AppShellMaterialPlane key="column" testID="navigation-sidebar" themeSurface={{ surface: 'sidebar', part: 'root', state: 'default' }} group="sidebar" color={appShellColumnPlaneColor(theme.colors)}
                translucentColor={theme.colors.surface.selected} style={[appShellColumnSurface.column, {
                    // Past either bound the edge gives a little (rubber band), a pure function of the drag.
                    width: resolveColumnDrawnWidthPx(props.sidebarWidth, props.columnResizeState?.overshootPx ?? 0),
                    ...(Platform.OS === 'web' ? { zIndex: 1 } : null),
                }, columnShown ? columnSpringBack : HIDDEN_COLUMN]}>
                <View {...{ dataSet: themeSurfaceDataSet('sidebar', 'section', 'default') }} style={[styles.columnContent, props.columnResizeState?.collapseArmed ? styles.columnArmed : null]}>
                    {props.column}
                </View>
                {props.columnResizeState?.collapseArmed ? <ColumnReleaseToHide /> : null}
                {/* A peek over the open column stands in its place, on its plane (`AppShellPeekLayer`). */}
                {columnShown ? props.peek : null}
            </AppShellMaterialPlane> : null}
            <View key="page-slot" style={styles.pageSlot} onLayout={webChrome ? handlePageSlotLayout : undefined}>
                <View key="sheet-column" style={[styles.sheetColumn, props.showChrome && styles.sheetColumnInset]}>
                    {props.showChrome ? <AppShellMaterialPlane group="chrome" color={theme.colors.background.canvas} translucentColor={theme.colors.surface.selected} pointerEvents="none" style={styles.bottomChrome} /> : null}
                    <View key="sheet" testID={APP_SHELL_CONTENT_SHEET_TEST_ID} {...{ dataSet: themeSurfaceDataSet('app-content', 'root', 'default') }} ref={contentSheet} onLayout={onSheetLayout} style={[styles.content, props.showChrome && styles.contentSheet]} {...WEB_MAIN_LANDMARK}
                        {...(Platform.OS === 'web' ? { nativeID: APP_SHELL_CONTENT_SHEET_TEST_ID, tabIndex: -1 as const } : null)}>
                        <AppShellMaterialPlane key="route-content" group="content" color={theme.colors.surface.base} translucentColor={theme.colors.surface.selected} style={[styles.content, styles.contentPlane]}>
                            <AppShellTailContext.Provider value={tail}>
                                <AppShellContentPaneContext.Provider value={contentPane}>
                                    <HorizontalSafeAreaProvider value={insetSplit.content}>
                                        {/* A page heading this pane puts its title on the shell's one title row. */}
                                        <HappierShellTitleRowContext.Provider value={props.showChrome}>{props.children}</HappierShellTitleRowContext.Provider>
                                    </HorizontalSafeAreaProvider>
                                </AppShellContentPaneContext.Provider>
                            </AppShellTailContext.Provider>
                        </AppShellMaterialPlane>
                    </View>
                    {props.showChrome ? <AppShellSheetCorners testIDPrefix="app-shell-sheet-corner" inset={SHEET_CORNER_INSET}
                        leading={columnShown ? columnCoat : chromeCoat} trailing={chromeCoat} /> : null}
                    {Platform.OS === 'web' && props.showChrome ? <View pointerEvents="none"
                        style={styles.contentSheetSeamShadow} /> : null}
                </View>
                {/* The tail paints nothing itself: a canvas panel is its own sheet with its own coats (no canvas
                    behind its translucent page coat), the rail coats the canvas around its tab, and the window inset its strip. */}
                {props.showChrome ? <View key="tail" testID="app-shell-tail" style={styles.tail} {...WEB_COMPLEMENTARY_LANDMARK}>
                    <View ref={attachRightHost} testID="app-shell-tail-right" style={styles.tailHost} />
                    <View ref={attachRailHost} testID="app-shell-tail-rail" style={styles.tailHost} />
                    <AppShellMaterialPlane testID="app-shell-tail-inset" group={chromeCoat.group} color={chromeCoat.color}
                        translucentColor={chromeCoat.translucentColor} style={styles.tailInset} />
                </View> : null}
            </View>
            {props.peek && !columnShown ? <View pointerEvents="box-none" style={[styles.peekLayer, { left: props.rail ? APP_RAIL_WIDTH_PX + insetSplit.sidebar.padding : 0 }]}>
                {props.peek}
            </View> : null}
        </View>
    </DesktopMainContentDragSurface>
    </AppShellSafeAreaProvider>
    </RightPanelPlacementAvailabilityContext.Provider>;
}
