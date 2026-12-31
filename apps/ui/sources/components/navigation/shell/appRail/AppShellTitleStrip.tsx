import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { sidebarWrapperPaint } from './sidebarPaint';
import { Platform, View } from 'react-native';
import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native-unistyles';

import { useDesktopWindowDragMouseProps } from '@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion';
import { ActionOperationActivityButton } from '@/components/inbox/actionOperations/ActionOperationActivityButton';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { HeaderLogo } from '@/components/ui/navigation/HeaderLogo';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { desktopHostPlatform } from '@/utils/platform/desktopHost';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { DesktopShellWindowControlsHost } from '../desktopChrome/DesktopShellWindowControlsHost';
import {
    DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX,
    DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX,
} from '../desktopChrome/desktopChromeMetrics';
import { useDesktopSidebarHistoryNavigationAvailability } from '../desktopChrome/useDesktopSidebarHistoryNavigationAvailability';
import { useResolvedDesktopWindowControls } from '../desktopChrome/useResolvedDesktopWindowControls';
import { SidebarCollapseIcon, SidebarExpandIcon } from '../SidebarIcons';
import {
    APP_SHELL_TITLE_STRIP_HEIGHT_PX,
    APP_SHELL_TITLE_STRIP_HISTORY_END_INSET_PX,
    APP_SHELL_TITLE_STRIP_LEADING,
    APP_SHELL_TITLE_STRIP_LOGO_INSET_PX,
    APP_SHELL_TITLE_STRIP_LOGO_PX,
    APP_SHELL_TITLE_STRIP_MAC_CONTROLS_START_PX,
    APP_SHELL_TITLE_STRIP_MAC_FULL_SCREEN_CONTROLS_START_PX,
} from './appRailMetrics';
import { useDesktopWindowChromePolicy } from '@/hooks/ui/useDesktopWindowChromePolicy';
import { DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX } from '../desktopChrome/desktopChromeMetrics';
import { usePaneArrangement, usePaneArrangementAvailable } from '@/components/appShell/panes/arrangement/usePaneArrangement';
import { PANE_ACTION_RAIL_CANVAS_AXIS_FROM_END_PX } from '@/components/appShell/panes/PaneActionRailContext';
import { VOICE_TOP_BAR_PILL_HEIGHT } from '@/components/voice/presence/voicePresenceAnatomy';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { WorkspaceTitleBar } from '@/components/appShell/workspace/titleBar/WorkspaceTitleBar';
import { WORKSPACE_BAR_CONTROL_GAP_PX } from '@/components/appShell/workspace/titleBar/workspaceBarGeometry';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

/**
 * The strip across the top of the window (lab `xrail-R1`, `shell-top-1212`): the window's own controls where the host
 * draws them (macOS traffic lights, or custom controls), the Happier logo (it opens the home screen; not where macOS
 * draws its own window buttons), the column toggle and the layout controls, and back and forward standing against the
 * end of the navigation column, above its own controls. On the web the logo is the top-left corner. Hiding the column
 * keeps the rail; back and forward then follow the toggle. The strip is a window drag region on desktop; with the
 * workspace open it also carries the top-row panes' tabs, each over its pane (workspace lab T/S), and the gaps between
 * them stay part of the drag region.
 */
export const AppShellTitleStrip = React.memo(function AppShellTitleStrip(props: Readonly<{
    columnVisible: boolean;
    /** False when the destinations are in the column (no rail): the logo and controls then follow the column's grid. */
    railShown?: boolean;
    /** False where the open destination has no column to show or hide. */
    columnToggleAvailable: boolean;
    onToggleColumn: () => void;
    /**
     * Where the open navigation column ends, from the window's leading edge (the rail and the column); back and
     * forward stand against it. `null` while no column is shown: they follow the toggle.
     */
    columnEndPx?: number | null;
    navigation?: Readonly<{
        canGoBack: boolean;
        canGoForward: boolean;
        back: () => void;
        forward: () => void;
        openHref: (href: string) => void;
    }>;
    /**
     * The destination catalog, when the open workspace's top-row tabs live in this strip (workspace
     * lab T). The strip then carries those tabs after its own controls.
     */
    workspaceCatalog?: readonly CompactAppDestination[];
    /** Interactive trailing chrome; its measured span is reserved from workspace tabs. */
    trailing?: React.ReactNode;
}>) {
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const styles = stylesheet;
    const router = useRouter();
    const presentationActive = useLayoutPresentationActive();
    const presentationActiveRef = React.useRef(presentationActive);
    presentationActiveRef.current = presentationActive;
    const dragProps = useDesktopWindowDragMouseProps();
    const history = useDesktopSidebarHistoryNavigationAvailability();
    const windowControls = useResolvedDesktopWindowControls({ variant: 'expanded', desktopWindowControls: undefined, hasDesktopWindowControlsOverride: false });
    const controlsAtEnd = desktopHostPlatform() === 'windows';
    const hasTrailingChrome = Boolean(props.trailing || (controlsAtEnd && windowControls));
    const home = React.useCallback(() => {
        if (props.navigation) { props.navigation.openHref('/'); return; }
        const result = runGuardedNavigation(() => router.push('/'));
        if (result !== true) fireAndForget(result, { tag: 'AppShellTitleStrip.home' });
    }, [props.navigation, router]);
    const back = React.useCallback(() => {
        if (props.navigation) { props.navigation.back(); return; }
        const result = runGuardedNavigation(() => router.back(), 'history');
        if (result !== true) fireAndForget(result, { tag: 'AppShellTitleStrip.back' });
    }, [props.navigation, router]);
    const forward = React.useCallback(() => {
        if (props.navigation) { props.navigation.forward(); return; }
        const result = runGuardedNavigation(() => {
            (globalThis as { history?: { forward?: () => void } }).history?.forward?.();
        });
        if (result !== true) fireAndForget(result, { tag: 'AppShellTitleStrip.forward' });
    }, [props.navigation]);
    const mac = useDesktopWindowChromePolicy().strategy === 'native-macos-traffic-lights';
    const [leadingWidthPx, setLeadingWidthPx] = React.useState(0);
    // The trailing accessories sit at the strip's end, so their start follows from the strip's and
    // their own widths. Both are sizes, which the web reports on every change; the accessories' own
    // position is not (widening the window moves them without resizing them).
    const [stripWidthPx, setStripWidthPx] = React.useState<number | undefined>(undefined);
    const [trailingWidthPx, setTrailingWidthPx] = React.useState<number | undefined>(undefined);
    const onStripLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        if (!presentationActiveRef.current) return;
        const next = Math.round(event.nativeEvent.layout.width);
        setStripWidthPx((current) => current === next ? current : next);
    }, []);
    const onTrailingLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        if (!presentationActiveRef.current) return;
        const next = Math.round(event.nativeEvent.layout.width);
        setTrailingWidthPx((current) => current === next ? current : next);
    }, []);
    const trailingStartPx = stripWidthPx === undefined || trailingWidthPx === undefined ? undefined
        : Math.max(0, stripWidthPx - TITLE_STRIP_END_PADDING_PX - trailingWidthPx - WORKSPACE_BAR_CONTROL_GAP_PX);
    // Back and forward end the leading row. The row is measured, because a control appearing before them moves them
    // without resizing them.
    const onLeadingLayout = React.useCallback((event: { nativeEvent: { layout: { width: number } } }) => {
        if (!presentationActiveRef.current) return;
        const next = Math.round(event.nativeEvent.layout.width);
        setLeadingWidthPx((current) => current === next ? current : next);
    }, []);
    const backLabel = t('common.previous');
    const forwardLabel = t('common.next');
    const toggleLabel = props.columnVisible ? t('common.collapse') : t('common.expand');
    const leading = props.railShown === false ? 'column' : 'rail';
    // macOS draws the window buttons (or none, in full screen), so the strip carries no logo and its first control
    // stands where the lab puts it; elsewhere the logo leads and the control follows the shell's grid.
    const controlsMarginLeft = !mac ? undefined
        : windowControls
            ? APP_SHELL_TITLE_STRIP_MAC_CONTROLS_START_PX - DESKTOP_WINDOW_CONTROLS_SLOT_MIN_WIDTH_PX - TITLE_STRIP_GAP_PX
            : APP_SHELL_TITLE_STRIP_MAC_FULL_SCREEN_CONTROLS_START_PX;
    const columnEndPx = props.columnEndPx ?? null;
    const clusterEndPx = columnEndPx === null ? leadingWidthPx : columnEndPx - APP_SHELL_TITLE_STRIP_HISTORY_END_INSET_PX;
    return (
        <View {...dragProps} testID="app-shell-title-strip" {...{ dataSet: themeSurfaceDataSet('sidebar', 'header', 'default') }}
            style={[styles.strip, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'sidebar', part: 'header' } : undefined)]} onLayout={onStripLayout}>
            <View testID="app-shell-title-strip-leading" onLayout={onLeadingLayout}
                style={[styles.leading, columnEndPx === null ? null : { width: columnEndPx }]}>
                <DesktopShellWindowControlsHost>{controlsAtEnd ? null : windowControls}</DesktopShellWindowControlsHost>
                {mac ? null : <View style={leading === 'rail' ? styles.logoSlotRail : styles.logoSlotColumn}>
                    <HappierPressable
                        testID="app-shell-logo"
                        accessibilityRole="button"
                        accessibilityLabel={t('common.home')}
                        onPress={home}
                    >
                        <HeaderLogo size={APP_SHELL_TITLE_STRIP_LOGO_PX} inset={APP_SHELL_TITLE_STRIP_LOGO_INSET_PX} />
                    </HappierPressable>
                </View>}
                <View style={[styles.controls, controlsMarginLeft === undefined
                    ? (leading === 'rail' ? styles.controlsRail : styles.controlsColumn)
                    : { marginLeft: controlsMarginLeft }]}>
                    {props.columnToggleAvailable ? (
                        <IconButton
                            testID="app-shell-column-toggle"
                            variant="plain"
                            size={DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX}
                            interactiveTargetGapPx={TITLE_STRIP_CONTROL_GAP_PX}
                            accessibilityLabel={toggleLabel}
                            // Named by its command, as Settings → Keyboard names it; the key is added by the tooltip owner.
                            tooltip={t('settingsKeyboard.commands.shellColumnToggle')}
                            shortcutCommandId="shell.column.toggle"
                            tooltipPlacement="bottom"
                            icon={<ChromeGlyph size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX}>{ink => <View style={ink.style}>
                                {props.columnVisible
                                    ? <SidebarCollapseIcon size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX} color={ink.color} />
                                    : <SidebarExpandIcon size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX} color={ink.color} />}
                            </View>}</ChromeGlyph>}
                            onPress={props.onToggleColumn}
                        />
                    ) : null}
                    <PaneArrangementToggle />
                    <ActionOperationActivityButton
                        testID="app-shell-action-operations"
                        buttonSize={DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX}
                        interactiveTargetGapPx={TITLE_STRIP_CONTROL_GAP_PX}
                        iconSize={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX}
                    />
                </View>
                <View style={[styles.controls, styles.history, columnEndPx === null ? null : styles.historyAtColumnEnd]}>
                    <IconButton
                        testID="app-shell-back"
                        variant="plain"
                        size={DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX}
                        interactiveTargetGapPx={TITLE_STRIP_CONTROL_GAP_PX}
                        accessibilityLabel={backLabel}
                        tooltip={backLabel}
                        shortcutCommandId="workspace.history.back"
                        disabled={!(props.navigation?.canGoBack ?? history.canNavigateBack)}
                        icon={<ChromeGlyph name="arrow-left" size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX} />}
                        onPress={back}
                    />
                    <IconButton
                        testID="app-shell-forward"
                        variant="plain"
                        size={DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX}
                        interactiveTargetGapPx={TITLE_STRIP_CONTROL_GAP_PX}
                        accessibilityLabel={forwardLabel}
                        tooltip={forwardLabel}
                        shortcutCommandId="workspace.history.forward"
                        disabled={!(props.navigation?.canGoForward ?? history.canNavigateForward)}
                        icon={<ChromeGlyph name="arrow-right" size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX} />}
                        onPress={forward}
                    />
                </View>
            </View>
            {props.workspaceCatalog ? (
                <WorkspaceTitleBar
                    catalog={props.workspaceCatalog}
                    clusterEndPx={clusterEndPx}
                    stripHeightPx={APP_SHELL_TITLE_STRIP_HEIGHT_PX}
                    trailingStartPx={hasTrailingChrome ? trailingStartPx : undefined}
                />
            ) : null}
            {hasTrailingChrome ? (
                <View testID="app-shell-title-strip-trailing" style={styles.trailing} onLayout={onTrailingLayout}
                    {...(Platform.OS === 'web' ? { dataSet: { desktopWindowNoDrag: 'true' } } : {})}>
                    {props.trailing}
                    <DesktopShellWindowControlsHost>{controlsAtEnd ? windowControls : null}</DesktopShellWindowControlsHost>
                </View>
            ) : null}
        </View>
    );
});

/**
 * "Editor first" as a pressed/unpressed toggle (lab ade-shell T1): in the strip's layout group,
 * right of the column button, because both say how the window is laid out. Shown only where the
 * focused destination follows the arrangement; it is the group's last item, so nothing shifts.
 */
const PaneArrangementToggle = React.memo(function PaneArrangementToggle() {
    const available = usePaneArrangementAvailable();
    const { arrangement, toggle } = usePaneArrangement();
    if (!available) return null;
    const editorFirst = arrangement === 'editor';
    const label = editorFirst ? t('settingsAppearance.paneArrangementSession') : t('settingsAppearance.paneArrangementEditor');
    return (
        <IconButton
            testID="app-shell-arrangement-toggle"
            variant="plain"
            size={DESKTOP_SIDEBAR_CHROME_TOP_NAV_ICON_TARGET_SIZE_PX}
            interactiveTargetGapPx={TITLE_STRIP_CONTROL_GAP_PX}
            accessibilityLabel={t('settingsAppearance.paneArrangementEditor')}
            checked={editorFirst}
            selected={editorFirst}
            tooltip={label}
            shortcutCommandId="panes.arrangement.toggle"
            tooltipPlacement="bottom"
            icon={<ChromeGlyph name="square-split-horizontal" size={DESKTOP_SIDEBAR_CHROME_ICON_GLYPH_SIZE_PX} />}
            onPress={toggle}
        />
    );
});

/** The gap between the strip's controls: their hit areas split it, so neighbours never overlap. */
const TITLE_STRIP_CONTROL_GAP_PX = 8;

/** Between the strip's own pieces: the logo's slot, the controls, the workspace tabs and the trailing accessories. */
const TITLE_STRIP_GAP_PX = 4;

/**
 * The strip's own end inset, after its trailing accessories: its last control (Voice's 28 px mark) centres on the right
 * rail's axis below it (owner, 2026-12-01).
 */
const TITLE_STRIP_END_PADDING_PX = PANE_ACTION_RAIL_CANVAS_AXIS_FROM_END_PX - VOICE_TOP_BAR_PILL_HEIGHT / 2;

function logoSlotStyle(leading: keyof typeof APP_SHELL_TITLE_STRIP_LEADING) {
    return {
        // The mark stands on the leading edge; its pressable box reaches half its inset past it.
        paddingLeft: APP_SHELL_TITLE_STRIP_LEADING[leading].logoStartPx - APP_SHELL_TITLE_STRIP_LOGO_INSET_PX / 2,
        alignItems: 'flex-start',
        justifyContent: 'center',
    } as const;
}

function controlsMarginLeft(leading: keyof typeof APP_SHELL_TITLE_STRIP_LEADING) {
    const { logoStartPx, controlsStartPx } = APP_SHELL_TITLE_STRIP_LEADING[leading];
    return controlsStartPx - (logoStartPx + APP_SHELL_TITLE_STRIP_LOGO_PX + APP_SHELL_TITLE_STRIP_LOGO_INSET_PX / 2) - TITLE_STRIP_GAP_PX;
}

const stylesheet = StyleSheet.create(() => ({
    // The window's controls, the logo and the strip's own controls: one row, as wide as the rail and column when they stand.
    leading: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        gap: TITLE_STRIP_GAP_PX,
    },
    strip: {
        backgroundColor: sidebarWrapperPaint().color,
        position: 'relative',
        height: APP_SHELL_TITLE_STRIP_HEIGHT_PX,
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        paddingRight: TITLE_STRIP_END_PADDING_PX,
        gap: TITLE_STRIP_GAP_PX,
    },
    // Over the rail the logo heads the rail's icons; without it, the column's text edge (`APP_SHELL_TITLE_STRIP_LEADING`).
    logoSlotRail: logoSlotStyle('rail'),
    logoSlotColumn: logoSlotStyle('column'),
    controls: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: TITLE_STRIP_CONTROL_GAP_PX,
    },
    // Back and forward follow the toggle, or stand against the end of the open column.
    history: { marginLeft: TITLE_STRIP_CONTROL_GAP_PX },
    historyAtColumnEnd: { marginLeft: 'auto', marginRight: APP_SHELL_TITLE_STRIP_HISTORY_END_INSET_PX },
    // The first control's glyph stands on the shell grid.
    controlsRail: { marginLeft: controlsMarginLeft('rail') },
    controlsColumn: { marginLeft: controlsMarginLeft('column') },
    trailing: {
        marginLeft: 'auto',
        flexShrink: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: TITLE_STRIP_GAP_PX,
    },
}));
