import * as React from 'react';
import { PanResponder, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import Animated, {
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
    type WithTimingConfig,
} from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type {
    BrowserDiagnosticFamilyProjection,
    BrowserDiagnosticsPanelProjection,
    BrowserViewDiagnosticsProjection,
    BrowserDiagnosticsUiStore,
    UseBrowserDiagnosticsDaemonSnapshotInput,
} from '@/sync/domains/browser/diagnostics';
import { selectBrowserDiagnosticsForView, useBrowserDiagnosticsDaemonSnapshot } from '@/sync/domains/browser/diagnostics';
import { browserViewKey } from '@happier-dev/protocol/browser/view/key';
import type { StoreApi } from 'zustand/vanilla';
import { t } from '@/text';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

import { BrowserHoveredLinkText } from '../BrowserHoveredLinkText';
import { BROWSER_DRAWER_MAX_HEIGHT_FRACTION } from '../browserChromeDensity';
import { BrowserDiagnosticsPanel } from './BrowserDiagnosticsPanel';
import { BrowserAutomationTimelinePanel, type ReadBrowserAutomationTimeline } from './BrowserAutomationTimelinePanel';
import type { BrowserDiagnosticsAvailability } from '@/sync/domains/browser/adapters/capabilities';
import { BrowserDiagnosticsRequestDetailSourceContext, type BrowserDiagnosticsRequestDetailSource } from './BrowserNetworkRequestExtras';
import type {
    BrowserDiagnosticsInteractionControls,
    BrowserDiagnosticsInteractionSurface,
} from './BrowserDiagnosticsInteractionPanel';

type DrawerState = 'expanded' | 'collapsed' | 'closed';

/** Opens the drawer from the Browser chrome's ⋯ item at every width. */
export type BrowserDiagnosticsDrawerHandle = Readonly<{ open: () => void }>;

const SECTION_FAMILY_ORDER = [
    'console',
    'pageError',
    'network',
    'elements',
    'resources',
    'storage',
    'pageInfo',
    'performance',
] as const;

type SectionFamily = (typeof SECTION_FAMILY_ORDER)[number];

/**
 * The supplemental preview-proxy projection is a whole second diagnostics source, not a family of
 * the host one. It used to be rendered by a SECOND drawer stacked under the first, with the same
 * title — two identical "Diagnostics" headers, one above the other. It is a section now.
 */
const PREVIEW_PROXY_SECTION = 'previewProxy' as const;
type DiagnosticsSectionKey = SectionFamily | typeof PREVIEW_PROXY_SECTION;
type SectionKey = DiagnosticsSectionKey | 'automation';

const SECTION_FAMILY_SET: ReadonlySet<BrowserDiagnosticFamilyProjection['family']> = new Set(SECTION_FAMILY_ORDER);

function isSectionFamily(family: BrowserDiagnosticFamilyProjection['family']): family is SectionFamily {
    return SECTION_FAMILY_SET.has(family);
}

// Interactive controls stay family-scoped: Console owns eval/object inspection;
// Elements owns the trusted injected-diagnostics picker. Other sections are
// read-only projections.
const CONSOLE_SECTION: SectionFamily = 'console';
const ELEMENTS_SECTION: SectionFamily = 'elements';

/**
 * Height, as a FRACTION of the surface rather than a fixed 320px.
 *
 * 320px is a third of a 960pt desktop pane and three quarters of a 430pt phone: one number cannot
 * be right on both, and on the phone the drawer was eating the page it was reporting on. The
 * fraction comes from the chrome-density owner so the drawer and the collapsed-chrome rules move
 * together. `COLLAPSED_RATIO` keeps the original E1-lunel peek proportion.
 */
const COLLAPSED_RATIO = 0.58;
/** Used only until the surface reports its height, and as the floor for a very short surface. */
const FALLBACK_EXPANDED_HEIGHT_PX = 320;
/** Below this the body cannot show a row, so a drag that goes under it closes the drawer instead. */
const MIN_DRAGGABLE_HEIGHT_PX = 96;

const HEIGHT_ANIMATION_DURATION_MS = 200;
const TIMING_CONFIG: WithTimingConfig = { duration: HEIGHT_ANIMATION_DURATION_MS };

/**
 * Remembered drawer state per view.
 *
 * Bounded: a long session opens many views, and an unbounded module-level `Map` retained one entry
 * for every view the user had ever opened for the lifetime of the tab. Insertion order is eviction
 * order, and re-setting a key moves it to the end, so this is a plain LRU.
 */
const DRAWER_STATE_CACHE_LIMIT = 32;
const drawerStateByDiagnosticsViewKey = new Map<string, Readonly<{
    drawerState: DrawerState;
    activeSection: SectionKey | null;
}>>();

function rememberDrawerState(key: string, value: Readonly<{ drawerState: DrawerState; activeSection: SectionKey | null }>): void {
    if (drawerStateByDiagnosticsViewKey.has(key)) {
        drawerStateByDiagnosticsViewKey.delete(key);
    }
    drawerStateByDiagnosticsViewKey.set(key, value);
    while (drawerStateByDiagnosticsViewKey.size > DRAWER_STATE_CACHE_LIMIT) {
        const oldest = drawerStateByDiagnosticsViewKey.keys().next();
        if (oldest.done) break;
        drawerStateByDiagnosticsViewKey.delete(oldest.value);
    }
}

export function resetBrowserDiagnosticsDrawerStateForTests(): void {
    drawerStateByDiagnosticsViewKey.clear();
}

const stylesheet = StyleSheet.create((theme) => ({
    // One of the shell column's flexible regions: on a short pane the drawer yields with the page and
    // the plugin panels. Its floor is its own header (grabber, title, Hide, section bar), measured,
    // so only the body ever gives way and the header is never pushed under the next row.
    root: {
        flexShrink: 1,
        overflow: 'hidden',
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    // The grab strip. It is the whole header row, not a decorative pill: a 6pt grabber is a target
    // nobody can hit, and the row is already there.
    header: {
        flexShrink: 0,
    },
    handleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s6,
    },
    grabberSlot: {
        alignItems: 'center',
        paddingTop: theme.space.s6,
        paddingBottom: theme.space.s2,
    },
    grabber: {
        width: 36,
        height: 4,
        borderRadius: 2,
        backgroundColor: theme.colors.border.strong,
    },
    grabberActive: {
        backgroundColor: theme.colors.text.secondary,
    },
    sectionScroll: {
        flex: 1,
        minWidth: 0,
    },
    hoveredLink: {
        ...StyleSheet.absoluteFill,
        justifyContent: 'center',
        backgroundColor: theme.colors.surface.base,
    },
    sectionBarContent: {
        alignItems: 'center',
    },
    bodyClip: {
        flexShrink: 1,
        minHeight: 0,
        overflow: 'hidden',
    },
    bodyScroll: {
        flexGrow: 0,
    },
}));

function sectionLabel(section: SectionKey): string {
    switch (section) {
        case 'console':
            return t('browserShell.devtools.section.console');
        case 'pageError':
            return t('browserShell.devtools.section.pageErrors');
        case 'network':
            return t('browserShell.devtools.section.network');
        case 'elements':
            return t('browserShell.devtools.section.elements');
        case 'resources':
            return t('browserShell.devtools.section.resources');
        case 'storage':
            return t('browserShell.devtools.section.storage');
        case 'pageInfo':
            return t('browserShell.devtools.section.info');
        case 'performance':
            return t('browserShell.devtools.section.performance');
        case PREVIEW_PROXY_SECTION:
            return t('browserShell.origin.localPreview');
        case 'automation':
            return t('browserShell.devtools.automation.title');
    }
}

function diagnosticsViewKey(diagnostics: BrowserDiagnosticsPanelProjection): string {
    if (diagnostics.sourceKind === 'browserDiagnostics') {
        return `browserDiagnostics:${diagnostics.browserSessionId}:${diagnostics.viewId}`;
    }
    return 'previewProxy';
}

function projectionForSection(
    diagnostics: BrowserViewDiagnosticsProjection,
    family: SectionFamily,
): BrowserViewDiagnosticsProjection {
    return {
        ...diagnostics,
        families: diagnostics.families.filter((candidate) => candidate.family === family),
        events: diagnostics.events.filter((event) => event.family === family),
    };
}

type DiagnosticsEventSource = Pick<StoreApi<BrowserDiagnosticsUiStore>, 'getState' | 'subscribe'>;
const noSubscribe = () => () => {};
const noDaemonSnapshot: UseBrowserDiagnosticsDaemonSnapshotInput = { view: null, enabled: false, onEvents: () => {} };

/** Mounted only while open: acquire the daemon's ring here; collectors keep their own lifetime. */
function BrowserDiagnosticsDrawerBody(props: Readonly<{
    diagnostics: BrowserDiagnosticsPanelProjection;
    state?: BrowserDiagnosticsUiStore;
    eventSource?: DiagnosticsEventSource;
    diagnosticsAvailability?: BrowserDiagnosticsAvailability;
    daemonSnapshot?: UseBrowserDiagnosticsDaemonSnapshotInput;
    section: DiagnosticsSectionKey | null;
    interaction?: BrowserDiagnosticsInteractionControls;
    interactionSurface?: BrowserDiagnosticsInteractionSurface;
    testID: string;
}>): React.ReactElement {
    useBrowserDiagnosticsDaemonSnapshot(props.daemonSnapshot ?? noDaemonSnapshot);
    const viewKey = props.diagnostics.sourceKind === 'browserDiagnostics' ? browserViewKey(props.diagnostics) : null;
    const readView = React.useCallback(() => viewKey
        ? (props.eventSource?.getState() ?? props.state)?.viewsByKey[viewKey] ?? null
        : null, [props.eventSource, props.state, viewKey]);
    const view = React.useSyncExternalStore(props.eventSource?.subscribe ?? noSubscribe, readView, readView);
    const diagnostics = React.useMemo(() => {
        const storedProjection = props.diagnostics.sourceKind === 'browserDiagnostics' && (props.eventSource || props.state)
            ? selectBrowserDiagnosticsForView({ viewsByKey: view && viewKey ? { [viewKey]: view } : {} }, {
                browserSessionId: props.diagnostics.browserSessionId,
                viewId: props.diagnostics.viewId,
                ...(props.section && props.section !== PREVIEW_PROXY_SECTION ? { consumedFamilies: [props.section] } : {}),
            })
            : props.diagnostics;
        const projection = storedProjection.sourceKind === 'browserDiagnostics' && props.diagnosticsAvailability?.status === 'unavailable'
            ? { ...storedProjection, status: 'unavailable' as const, reasonCode: props.diagnosticsAvailability.reasonCode }
            : storedProjection;
        return projection.sourceKind === 'browserDiagnostics' && props.section && props.section !== PREVIEW_PROXY_SECTION
            ? projectionForSection(projection, props.section)
            : projection;
    }, [props.diagnostics, props.eventSource, props.state, props.section, props.diagnosticsAvailability, view, viewKey]);
    const daemonView = props.daemonSnapshot?.view ?? null;
    const daemonMachineId = props.daemonSnapshot?.machineId;
    const daemonServerId = props.daemonSnapshot?.serverId;
    const daemonEnabled = props.daemonSnapshot?.enabled;
    const requestDetailSource = React.useMemo<BrowserDiagnosticsRequestDetailSource | null>(() => (daemonView
        ? { view: daemonView, machineId: daemonMachineId, serverId: daemonServerId, enabled: daemonEnabled }
        : null), [daemonEnabled, daemonMachineId, daemonServerId, daemonView]);
    return (
        <BrowserDiagnosticsRequestDetailSourceContext.Provider value={requestDetailSource}>
            <BrowserDiagnosticsPanel diagnostics={diagnostics} interaction={props.interaction}
                interactionSurface={props.interactionSurface} testID={props.testID} />
        </BrowserDiagnosticsRequestDetailSourceContext.Provider>
    );
}

export function BrowserDiagnosticsDrawer(props: Readonly<{
    diagnostics: BrowserDiagnosticsPanelProjection;
    state?: BrowserDiagnosticsUiStore;
    eventSource?: DiagnosticsEventSource;
    diagnosticsAvailability?: BrowserDiagnosticsAvailability;
    daemonSnapshot?: UseBrowserDiagnosticsDaemonSnapshotInput;
    /**
     * A second diagnostics source (the preview proxy). Rendered as an extra SECTION of this drawer,
     * never as a second drawer: two stacked panels with the same title is what the surface used to
     * do, and there was no way to tell them apart.
     */
    supplemental?: BrowserDiagnosticsPanelProjection | null;
    readAutomationTimeline?: ReadBrowserAutomationTimeline;
    interaction?: BrowserDiagnosticsInteractionControls;
    /**
     * Height of the surface the drawer sits in. The drawer takes a fraction of it rather than a
     * fixed 320px. Omitted (or zero) falls back to the historical fixed height.
     */
    surfaceHeightPx?: number;
    handleRef?: React.Ref<BrowserDiagnosticsDrawerHandle>;
    hoveredLink?: string | null;
    closedFooter?: React.ReactElement | null;
    testID?: string;
}>): React.ReactElement | null {
    const testID = props.testID ?? 'browser-diagnostics-drawer';
    const bodyTestID = `${testID}-body`;
    const reducedMotion = useReducedMotionPreference();

    const expandedHeight = React.useMemo(() => {
        const fromSurface = Number.isFinite(props.surfaceHeightPx) && (props.surfaceHeightPx ?? 0) > 0
            ? Math.round((props.surfaceHeightPx ?? 0) * BROWSER_DRAWER_MAX_HEIGHT_FRACTION)
            : FALLBACK_EXPANDED_HEIGHT_PX;
        return Math.max(MIN_DRAGGABLE_HEIGHT_PX, fromSurface);
    }, [props.surfaceHeightPx]);
    const collapsedHeight = Math.round(expandedHeight * COLLAPSED_RATIO);

    const bodyHeightForState = React.useCallback((state: DrawerState): number => {
        switch (state) {
            case 'expanded':
                return expandedHeight;
            case 'collapsed':
                return collapsedHeight;
            case 'closed':
                return 0;
        }
    }, [collapsedHeight, expandedHeight]);

    const isHost = props.diagnostics.sourceKind === 'browserDiagnostics';
    const hasAutomationTimeline = isHost && props.readAutomationTimeline !== undefined;
    const sections = React.useMemo<readonly SectionKey[]>(() => {
        const hostSections: SectionKey[] = [];
        if (isHost) {
            const present = new Set(
                (props.diagnostics as BrowserViewDiagnosticsProjection).families
                    .map((family) => family.family)
                    .filter(isSectionFamily),
            );
            hostSections.push(...SECTION_FAMILY_ORDER.filter((family) => present.has(family)));
            if (hasAutomationTimeline) hostSections.push('automation');
        }
        if (props.supplemental) {
            hostSections.push(PREVIEW_PROXY_SECTION);
        }
        return hostSections;
    }, [hasAutomationTimeline, isHost, props.diagnostics, props.supplemental]);

    const persistenceKey = React.useMemo(() => diagnosticsViewKey(props.diagnostics), [props.diagnostics]);
    const persistedState = drawerStateByDiagnosticsViewKey.get(persistenceKey);
    // Opens closed: the page leads until Diagnostics is requested from ⋯.
    // Opening it is remembered per view.
    const [drawerState, setDrawerState] = React.useState<DrawerState>(
        persistedState?.drawerState ?? 'closed',
    );
    const [activeSection, setActiveSection] = React.useState<SectionKey | null>(
        persistedState?.activeSection && sections.includes(persistedState.activeSection)
            ? persistedState.activeSection
            : (sections[0] ?? null),
    );

    // Keep the active section valid as the projection's families change (a new
    // navigation generation may drop the previously-selected family). Never
    // remount the body — only repoint the selection.
    React.useEffect(() => {
        if (sections.length === 0) {
            if (activeSection !== null) setActiveSection(null);
            return;
        }
        if (activeSection === null || !sections.includes(activeSection)) {
            setActiveSection(sections[0] ?? null);
        }
    }, [activeSection, sections]);

    React.useEffect(() => {
        rememberDrawerState(persistenceKey, { drawerState, activeSection });
    }, [activeSection, drawerState, persistenceKey]);

    const animatedHeight = useSharedValue(bodyHeightForState('collapsed'));
    const draggingRef = React.useRef(false);
    const [dragging, setDragging] = React.useState(false);

    React.useEffect(() => {
        if (draggingRef.current) return;
        const target = bodyHeightForState(drawerState);
        if (reducedMotion) {
            animatedHeight.value = target;
            return;
        }
        animatedHeight.value = withTiming(target, TIMING_CONFIG);
    }, [animatedHeight, bodyHeightForState, drawerState, reducedMotion]);

    React.useEffect(() => () => {
        cancelAnimation(animatedHeight);
    }, [animatedHeight]);

    // Drag to resize. The gesture writes the height directly so the drawer tracks the finger, then
    // snaps to the nearest committed state on release — the state, not the raw pixel height, is
    // what persists, so the drawer never reopens at an arbitrary size.
    const dragStartHeightRef = React.useRef(0);
    const dragResponder = React.useMemo(() => PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_event, gesture) => Math.abs(gesture.dy) > 2,
        onPanResponderGrant: () => {
            draggingRef.current = true;
            setDragging(true);
            dragStartHeightRef.current = animatedHeight.value;
        },
        onPanResponderMove: (_event, gesture) => {
            const next = dragStartHeightRef.current - gesture.dy;
            animatedHeight.value = Math.max(0, Math.min(expandedHeight, next));
        },
        onPanResponderRelease: () => {
            draggingRef.current = false;
            setDragging(false);
            const height = animatedHeight.value;
            const next: DrawerState = height < MIN_DRAGGABLE_HEIGHT_PX / 2
                ? 'closed'
                : height < (collapsedHeight + expandedHeight) / 2
                    ? 'collapsed'
                    : 'expanded';
            const target = bodyHeightForState(next);
            animatedHeight.value = reducedMotion ? target : withTiming(target, TIMING_CONFIG);
            setDrawerState(next);
        },
        onPanResponderTerminate: () => {
            draggingRef.current = false;
            setDragging(false);
        },
    }), [animatedHeight, bodyHeightForState, collapsedHeight, expandedHeight, reducedMotion]);

    const [headerHeightPx, setHeaderHeightPx] = React.useState(0);
    const onHeaderLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.ceil(event.nativeEvent.layout.height);
        setHeaderHeightPx((current) => (current === height ? current : height));
    }, []);

    const bodyAnimatedStyle = useAnimatedStyle(() => ({
        height: animatedHeight.value,
    }), []);

    const showingSupplemental = activeSection === PREVIEW_PROXY_SECTION && props.supplemental != null;
    const bodyDiagnostics = React.useMemo<BrowserDiagnosticsPanelProjection>(() => {
        if (showingSupplemental && props.supplemental) {
            return props.supplemental;
        }
        if (!isHost || activeSection === null || activeSection === PREVIEW_PROXY_SECTION) {
            return props.diagnostics;
        }
        return props.diagnostics;
    }, [activeSection, isHost, props.diagnostics, props.supplemental, showingSupplemental]);

    const bodyInteractionSurface: BrowserDiagnosticsInteractionSurface | undefined = (
        activeSection === CONSOLE_SECTION
            ? 'console'
            : activeSection === ELEMENTS_SECTION
                ? 'elements'
                : undefined
    );
    const bodyInteraction = isHost && !showingSupplemental && bodyInteractionSurface
        ? props.interaction
        : undefined;

    const bodyVisible = drawerState !== 'closed';
    const collapseDrawer = () => setDrawerState('collapsed');
    const expandDrawer = () => setDrawerState('expanded');
    const commands = useCurrentUiContextLocalCommands([
        { key: 'open', title: t('browserShell.devtools.title'), invoke: () => setDrawerState('expanded') },
        ...(bodyVisible ? [
            { key: 'close', title: t('browserShell.devtools.close'), invoke: () => setDrawerState('closed') },
            drawerState === 'expanded'
                ? { key: 'collapse', title: t('browserShell.devtools.collapse'), invoke: collapseDrawer }
                : { key: 'expand', title: t('browserShell.devtools.expand'), invoke: expandDrawer },
            ...sections.map(section => ({ key: `section:${section}`, title: sectionLabel(section), invoke: () => setActiveSection(section) })),
        ] : []),
    ], { contextKey: persistenceKey, unbound: 'local' });
    React.useImperativeHandle(props.handleRef, () => ({ open: () => { void commands.invoke('open'); } }), [commands]);
    const tabs = React.useMemo<readonly SegmentedTab<SectionKey>[]>(
        () => sections.map((section) => ({ id: section, label: sectionLabel(section) })),
        [sections],
    );

    if (!bodyVisible) return props.closedFooter ?? null;

    return (
        <View testID={`${testID}-container-${drawerState}`} style={[stylesheet.root, { minHeight: headerHeightPx }]}>
            <View testID={`${testID}-header`} style={stylesheet.header} onLayout={onHeaderLayout}>
                <View {...dragResponder.panHandlers}>
                    <View
                        style={stylesheet.grabberSlot}
                        accessibilityElementsHidden
                        importantForAccessibility="no-hide-descendants"
                    >
                        <View
                            testID={`${testID}-grabber`}
                            style={[stylesheet.grabber, dragging ? stylesheet.grabberActive : null]}
                        />
                    </View>
                </View>
                {/*
                  * One row: the sections (⋯ → Diagnostics already named the drawer, so it carries no
                  * title of its own) and the drawer's two controls. The canonical tab bar brings the
                  * tablist, roving focus, the sliding thumb and target sizing.
                  */}
                <View style={stylesheet.handleRow}>
                    <View style={stylesheet.sectionScroll}>
                        {activeSection !== null && tabs.length > 0 ? (
                            <ScrollView
                                testID={`${testID}-sections`}
                                horizontal
                                showsHorizontalScrollIndicator={false}
                                style={stylesheet.sectionScroll}
                                contentContainerStyle={stylesheet.sectionBarContent}
                            >
                                <SegmentedTabBar<SectionKey>
                                    testIDPrefix={`${testID}-tab`}
                                    tabs={tabs}
                                    activeTabId={activeSection}
                                    onSelectTab={section => { void commands.invoke(`section:${section}`); }}
                                    compact
                                    segmentSizing="content"
                                    accessibilityLabel={t('browserShell.devtools.title')}
                                />
                            </ScrollView>
                        ) : null}
                        {props.hoveredLink ? (
                            <View style={stylesheet.hoveredLink} pointerEvents="none">
                                <BrowserHoveredLinkText destination={props.hoveredLink} testID={`${testID}-hovered-link`} />
                            </View>
                        ) : null}
                    </View>
                    {drawerState === 'expanded' ? (
                        <IconButton
                            testID={`${testID}-collapse`}
                            iconName="caret-down"
                            accessibilityLabel={t('browserShell.devtools.collapse')}
                            tooltip={t('browserShell.devtools.collapse')}
                            size={30}
                            interactiveTargetGapPx={8}
                            iconSize={16}
                            onPress={collapseDrawer}
                        />
                    ) : (
                        <IconButton
                            testID={`${testID}-expand`}
                            iconName="caret-up"
                            accessibilityLabel={t('browserShell.devtools.expand')}
                            tooltip={t('browserShell.devtools.expand')}
                            size={30}
                            interactiveTargetGapPx={8}
                            iconSize={16}
                            onPress={expandDrawer}
                        />
                    )}
                    <IconButton
                        testID={`${testID}-close`}
                        iconName="x"
                        accessibilityLabel={t('browserShell.devtools.close')}
                        tooltip={t('browserShell.devtools.close')}
                        size={30}
                        interactiveTargetGapPx={8}
                        iconSize={16}
                        onPress={() => { void commands.invoke('close'); }}
                    />
                </View>
            </View>

            {bodyVisible ? (
                <Animated.View testID={`${testID}-body-clip`} style={[stylesheet.bodyClip, bodyAnimatedStyle]}>
                    <ScrollView style={stylesheet.bodyScroll}>
                        {activeSection === 'automation' && props.readAutomationTimeline
                            && props.diagnostics.sourceKind === 'browserDiagnostics' ? (
                            <BrowserAutomationTimelinePanel
                                key={persistenceKey}
                                browserSessionId={props.diagnostics.browserSessionId}
                                viewId={props.diagnostics.viewId}
                                read={props.readAutomationTimeline}
                                testID={bodyTestID}
                            />
                        ) : (
                            <BrowserDiagnosticsDrawerBody
                                diagnostics={bodyDiagnostics}
                                state={showingSupplemental ? undefined : props.state}
                                eventSource={showingSupplemental ? undefined : props.eventSource}
                                diagnosticsAvailability={showingSupplemental ? undefined : props.diagnosticsAvailability}
                                daemonSnapshot={props.daemonSnapshot}
                                section={activeSection === 'automation' ? null : activeSection}
                                interaction={bodyInteraction}
                                interactionSurface={bodyInteractionSurface}
                                testID={bodyTestID}
                            />
                        )}
                    </ScrollView>
                </Animated.View>
            ) : null}
        </View>
    );
}
