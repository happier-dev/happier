import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { resolveThemeSurfaceState, useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { tabBarLabelPaint } from '@/components/ui/navigation/tabBarPaint';
import { Platform, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';
import { resolveHappierMinimumInteractiveTargetSize } from '@happier-dev/plugin-ui/environment';
import { HappierPressable, HAPPIER_FOCUS_RING_DELEGATED_STYLE, useHappierTabSelection } from '@happier-dev/plugin-ui/presentation';
import { ScrollView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { Text } from '@/components/ui/text/Text';
import { FloatingTabBarSurface } from '@/components/ui/navigation/FloatingTabBarSurface';
import { TabBadge } from '@/components/ui/navigation/tabBadge/TabBadge';
import { TabBarSelectionPill } from '@/components/ui/navigation/TabBarSelectionPill';
import { resolveTabBarMetrics, type TabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { useSetting } from '@/sync/domains/state/storage';
import { Typography } from '@/constants/Typography';
import { resolveGlassRimStyle } from '@/shadowElevation';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ChromeGlyph, useChromeGlyphInk } from '@/components/ui/icons/chromeGlyphInk';
import { useHorizontalScrollEdgeMask } from '@/components/ui/scroll/useHorizontalScrollEdgeMask';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { usePublishCockpitBarScrolls } from './cockpitBarScrollState';
import { NAMED_TRACK_FADE_PX, resolveNamedTrackRevealX, useNamedTabFit, type NamedTabFit, type NamedTabMeasure } from './namedTabTrack';
import { resolveCockpitTrackFadePx, resolveCockpitTrackRevealTarget, resolveCockpitTrackRevealX, resolveCockpitTrackViewportWidth } from './cockpitTrackReveal';
import { CockpitBarFoldedContext } from '../pageBarChromeFold';
import { PhoneMoreOpenProvider, PhoneMoreVeil, useReportPhoneMoreOpen } from './phoneMoreSheet';
import { t } from '@/text';
import { HeldKeyboardCommandHint } from '@/components/ui/keyboard/KeyHint';
import type { KeyboardCommandId } from '@/keyboard/types';


const styles = StyleSheet.create((theme) => ({
    innerContainer: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    // The tabs' own row inside the bar: it yields width as the tabs did when they sat in the bar directly.
    tablist: {
        flexShrink: 1,
        minWidth: 0,
    },
    tab: {
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 1,
        zIndex: 1,
    },
    // A tab outside the scrolling track, or one that says its name, keeps its width: the track yields it.
    tabFixed: {
        flexShrink: 0,
    },
    iconContainer: {
        position: 'relative',
        alignItems: 'center',
        justifyContent: 'center',
    },
    label: {
        marginTop: theme.space.s4,
        textAlign: 'center',
        ...Typography.variant('micro'),
    },
    labelActive: {
        color: tabBarLabelPaint(theme, true).color,
        ...Typography.default('semiBold'),
    },
    labelInactive: {
        color: tabBarLabelPaint(theme, false).color,
    },
    // The leading tab stays put while the rest scroll; a short hairline marks where the track starts.
    trackDivider: {
        width: StyleSheet.hairlineWidth,
        alignSelf: 'center',
        height: 20,
        marginHorizontal: theme.space.s2,
        backgroundColor: theme.colors.border.default,
    },
    track: {
        flexGrow: 0,
        flexShrink: 1,
    },
    // Beside names the hairlines stand on the track's edges and take no room: they come and go without moving a tab.
    trackEdge: {
        position: 'absolute',
        top: 0,
        bottom: 0,
        width: StyleSheet.hairlineWidth,
        justifyContent: 'center',
    },
    trackEdgeStart: { left: 0 },
    trackEdgeEnd: { right: 0 },
    trackEdgeLine: { height: 20, backgroundColor: theme.colors.border.default },
    trackContent: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    trackTrailing: {
        flexDirection: 'row',
        alignItems: 'center',
    },
}));

/**
 * A labelled tab is as wide as its whole name (owner 12-29), at least `tabMinWidth` and the platform's touch target.
 * Icon tabs keep the width their bar gave them.
 */
function tabFloorWidth(metrics: TabBarMetrics): number {
    return metrics.showLabels ? Math.max(metrics.tabMinWidth, resolveHappierMinimumInteractiveTargetSize(Platform.OS)) : metrics.tabMinWidth;
}

export type CockpitTabBadge =
    | Readonly<{ kind: 'count'; value: number }>
    /** Something new behind this tab (the main bar's Inbox and Sessions dots). */
    | Readonly<{ kind: 'dot' }>
    /** Something on this surface is waiting for the person (the Companion's amber dot). */
    | Readonly<{ kind: 'attention' }>
    | Readonly<{ kind: 'diff'; added: number; removed: number; changedFileCount: number }>
    /** A tab's own short status count ("2", "17", "1.8K"); its full words travel in the accessible name. */
    | Readonly<{ kind: 'text'; value: string }>;

export type CockpitTabBarTabDefinition<TSurface extends string> = Readonly<{
    id: TSurface;
    label: string;
    icon: IconName | Readonly<{
        render: (params: Readonly<{
            active: boolean;
            size: number;
            tintColor: string;
        }>) => React.ReactNode;
    }>;
    badge?: CockpitTabBadge;
    /** The announced name when it says more than the visible label ("Companion, 1 waiting for you"). */
    accessibilityLabel?: string;
    disabled?: boolean;
    unavailableReason?: string;
    commandId?: KeyboardCommandId;
}>;

type CockpitTabBarProps<TSurface extends string> = Readonly<{
    activeSurface: TSurface;
    barTestId: string;
    tabs: readonly CockpitTabBarTabDefinition<TSurface>[];
    tabTestIdPrefix: string;
    onSurfacePress: (surface: TSurface) => void;
    /** A held tab (right-click on web): the one way into a tab's own menu, for every bar. `anchor` is the tab. */
    onTabLongPress?: (surface: TSurface, anchor: unknown) => void;
    trailing?: React.ReactNode;
    /**
     * `scroll` when the tabs do not fit the capsule: the first tab stays fixed and the rest (with
     * `trailing`) scroll sideways under an edge fade. The bar's presentation decides this from its width
     * (`resolveDetailPhoneBarFit`, the main bar's own slot count); `fit` (the default) renders one row.
     * With names on, the names' own widths decide instead (`useNamedTabFit`).
     */
    layout?: 'fit' | 'scroll';
    /** What the bar's names measured, for a bar that holds in More what its names leave no room for. */
    onNamesMeasure?: (measure: NamedTabMeasure) => void;
    /** A sibling capsule beside the bar, never a tab (the main bar's "+"; see `FloatingTabBarSurface`). */
    trailingAccessory?: React.ReactNode;
    /** The detail bars' opaque band; the main bar floats over the page without one. */
    opaqueBand?: boolean;
    /**
     * Actions that belong to the BAND rather than to any one tab — today, the lateral
     * session swipe's non-gesture equivalent.
     *
     * They are attached to every tab because a tab is the only thing here a screen
     * reader can focus: the band's own container is `pointerEvents="box-none"` and is
     * not an accessibility element, so actions placed on it would never reach the
     * VoiceOver rotor or the TalkBack context menu. `SessionItem` uses the same shape —
     * actions ride the row's existing `Pressable` rather than a new element — so this
     * adds no resting pixels and no extra focus stop.
     */
    bandAccessibilityActions?: readonly Readonly<{ name: string; label: string }>[];
    onBandAccessibilityAction?: (actionName: string) => void;
}>;

/** The live bar: every phone bar renders through it, and it publishes whether it owns the horizontal axis. */
export function CockpitTabBar<TSurface extends string>(props: CockpitTabBarProps<TSurface> & Readonly<{
    /** The main bar sizes its fitting icons to the room its "+" leaves. */
    metrics?: TabBarMetrics;
}>) {
    const insets = useChromeSafeAreaInsets();
    const settingsMetrics = resolveTabBarMetrics(useSetting('tabBarSize'), useSetting('tabBarShowLabels'));
    // One bottom chrome at a time (FIN N4): inside a page's own bottom bar only the bar's More stands.
    const folded = React.useContext(CockpitBarFoldedContext);
    const metrics = props.metrics ?? settingsMetrics;
    const [namesOverflow, setNamesOverflow] = React.useState(false);
    usePublishCockpitBarScrolls(!folded && (metrics.showLabels ? namesOverflow : cockpitTabBarScrolls(props)));
    if (folded) return <>{props.trailing}</>;
    return <CockpitTabBarView {...props} bottomInset={insets.bottom} metrics={metrics} onNamesOverflow={setNamesOverflow} />;
}

export { resolveCockpitTabBarHeight, useCockpitTabBarHeight } from './cockpitTabBarHeight';

function cockpitTabBarScrolls(props: Pick<CockpitTabBarProps<string>, 'layout' | 'tabs'>): boolean {
    return props.layout === 'scroll' && props.tabs.length > 1;
}

/** Shared controls with captured chrome inputs, including static placement previews. */
export function CockpitTabBarView<TSurface extends string>(controlled: CockpitTabBarProps<TSurface> & Readonly<{
    bottomInset: number;
    metrics: TabBarMetrics;
    onNamesOverflow?: (overflows: boolean) => void;
}>) {
    // The pressed tab shows before its owner builds the surface (`useHappierTabSelection`).
    const [activeSurface, onSurfacePress] = useHappierTabSelection(controlled.activeSurface, controlled.onSurfacePress);
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const props = { ...controlled, activeSurface, onSurfacePress };
    const { theme } = useUnistyles();
    const { metrics } = props;
    // The phone bar is shell chrome too: the same quiet ink at rest, the primary ink for the open tab.
    const restInk = useChromeGlyphInk();
    const [anchors] = React.useState(() => new Map<string, unknown>());
    // With names on, the tabs always stand in the track's row: it hugs them while they fit and slides when they don't,
    // so what fits is the layout's own answer and nothing is swapped once it is known.
    const named = metrics.showLabels && props.tabs.length > 1;
    const peek = metrics.tabPaddingHorizontal + NAMED_TRACK_FADE_PX;
    const names = useNamedTabFit({ enabled: named, ids: props.tabs.map(tab => tab.id), activeId: activeSurface, nodes: anchors, peek,
        onMeasure: props.onNamesMeasure });
    const onNamesOverflow = props.onNamesOverflow;
    React.useEffect(() => { onNamesOverflow?.(names.fit.overflows); }, [names.fit.overflows, onNamesOverflow]);
    // While More is open it is the marked control: the open tab rests, and is still announced as the selected one.
    const [moreOpen, setMoreOpen] = React.useState(false);
    const renderTab = (tab: CockpitTabBarTabDefinition<TSurface>, fixedBesideTrack = false) => {
        const selected = tab.id === props.activeSurface;
        const active = selected && !moreOpen;
        const surfaceState = resolveThemeSurfaceState('tab-bar', { disabled: tab.disabled, selected: active });
        const tintColor = active ? theme.colors.text.primary : restInk.color;
        const hold = props.onTabLongPress && !tab.disabled ? () => props.onTabLongPress?.(tab.id, anchors.get(tab.id) ?? null) : undefined;
        return (
            <HappierPressable
                themeSurface={{ surface: 'tab-bar', part: 'tab' }}
                key={tab.id}
                testID={`${props.tabTestIdPrefix}${tab.id}`}
                controlRef={(node) => {
                    if (node) anchors.set(tab.id, node);
                    else anchors.delete(tab.id);
                }}
                onPress={() => props.onSurfacePress(tab.id)}
                {...(hold ? { onLongPress: hold, onContextMenu: (event: unknown) => {
                    // The web context-menu event is untyped at the Pressable boundary.
                    if (event && typeof event === 'object' && 'preventDefault' in event && typeof event.preventDefault === 'function') event.preventDefault();
                    hold();
                }  } : {})}
                disabled={tab.disabled}
                style={(state) => [styles.tab, fixedBesideTrack || metrics.showLabels ? styles.tabFixed : null, {
                    minWidth: tabFloorWidth(metrics),
                    paddingVertical: metrics.tabPaddingVertical,
                    paddingHorizontal: metrics.tabPaddingHorizontal,
                    borderRadius: metrics.activePillRadius,
                }, HAPPIER_FOCUS_RING_DELEGATED_STYLE,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'tab', state: resolveThemeSurfaceState('tab-bar', state) } : undefined)]}
                accessibilityRole="tab"
                accessibilityLabel={tab.accessibilityLabel ?? tab.label}
                accessibilityHint={tab.unavailableReason}
                selected={selected}
                accessibilityActions={props.bandAccessibilityActions}
                onAccessibilityAction={props.onBandAccessibilityAction
                    ? (event) => props.onBandAccessibilityAction?.(event.nativeEvent.actionName)
                    : undefined}
            >
                {active ? <TabBarSelectionPill radius={metrics.activePillRadius} named={metrics.showLabels} /> : null}
                <View {...{ dataSet: themeSurfaceDataSet('tab-bar', 'icon', surfaceState) }}
                    style={[styles.iconContainer, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'icon', state: surfaceState } : undefined)]}>
                    <View style={active ? null : restInk.style}>
                        {typeof tab.icon === 'string' ? (
                            <Icon name={tab.icon} size={metrics.iconSize} color={tintColor} />
                        ) : (
                            tab.icon.render({ active, size: metrics.iconSize, tintColor })
                        )}
                    </View>
                    {renderTabBadge(tab.badge, `${props.tabTestIdPrefix}${tab.id}-badge`)}
                    {tab.commandId && !tab.disabled ? <HeldKeyboardCommandHint commandId={tab.commandId} /> : null}
                </View>
                {/* Every bar reads the one tab-labels setting (owner 11-15, superseding 11-06's named selected detail tab). */}
                {metrics.showLabels ? (
                    <Text {...{ dataSet: themeSurfaceDataSet('tab-bar', 'label', surfaceState) }} numberOfLines={1}
                        style={[styles.label, active ? styles.labelActive : styles.labelInactive, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'label', state: surfaceState } : undefined)]}>
                        {tab.label}
                    </Text>
                ) : null}
            </HappierPressable>
        );
    };
    const scrolls = !named && cockpitTabBarScrolls(props);
    const trackTabs = names.fit.leadFixed ? props.tabs.slice(1) : props.tabs;

    return (
        <PhoneMoreOpenProvider onOpenChange={setMoreOpen}>
        {moreOpen ? <PhoneMoreVeil /> : null}
        <FloatingTabBarSurface testID={props.barTestId} bottomInset={props.bottomInset} opaqueBand={props.opaqueBand ?? true}
            trailingAccessory={props.trailingAccessory}>
            {/* The phone bar is the app's navigation landmark, as the rail is on a wide window: tabs and More inside it. */}
            <Animated.View {...{ dataSet: themeSurfaceDataSet('tab-bar', 'root', 'default') }}
                {...(Platform.OS === 'web' ? { role: 'navigation' as const, accessibilityLabel: t('settingsKeyboard.paneRegions.rail') } : null)}
                style={[styles.innerContainer, { gap: metrics.rowGap }, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'root' } : undefined)]}>
                {/* The tablist owns only the tabs; More and other trailing controls are buttons beside it (C77). */}
                <View accessibilityRole="tablist" style={[styles.innerContainer, styles.tablist, { gap: metrics.rowGap }]}>
                    {named && props.tabs[0] ? (
                        <>
                            {names.fit.leadFixed
                                ? <View style={styles.tabFixed} onLayout={names.onLayout}>{renderTab(props.tabs[0])}</View> : null}
                            <CockpitTabBarNamedTrack fit={names.fit} width={names.trackWidth} trackRef={names.trackRef} peek={peek}
                                activeId={activeSurface} onPartLayout={names.onLayout}
                                testID={`${props.barTestId}:track`} trailing={Boolean(props.trailing)}>
                                {trackTabs.map(tab => (
                                    <View key={tab.id} style={styles.tabFixed} onLayout={names.onLayout}>{renderTab(tab)}</View>
                                ))}
                            </CockpitTabBarNamedTrack>
                        </>
                    ) : scrolls ? (
                        <>
                            {props.tabs[0] ? renderTab(props.tabs[0], true) : null}
                            <View style={styles.trackDivider} />
                            <CockpitTabBarTrack activeId={resolveCockpitTrackRevealTarget(props.tabs.map(tab => tab.id), props.activeSurface) ?? undefined}
                                lastId={props.tabs.at(-1)?.id} tabMinWidth={metrics.tabMinWidth} iconSize={metrics.iconSize}>
                                {props.tabs.slice(1).map(tab => (
                                    <CockpitTabBarTrackItem key={tab.id} id={tab.id}>{renderTab(tab)}</CockpitTabBarTrackItem>
                                ))}
                            </CockpitTabBarTrack>
                        </>
                    ) : props.tabs.map(tab => renderTab(tab))}
                </View>
                {/* More stands outside the track (owner 11-10): no scroll position hides it. The track visibly ends before
                    it, with the divider the fixed first tab draws, so the peeking next tab reads as more track and never as
                    an icon under ⋯ (UI refinements 12:50Z). */}
                {named
                    ? <View ref={names.trailingRef} style={styles.trackTrailing} onLayout={names.onLayout}>{props.trailing}</View>
                    : scrolls ? props.trailing ? (
                        <View style={styles.trackTrailing}>
                            <View testID={`${props.barTestId}:track-end`} style={styles.trackDivider} />
                            {props.trailing}
                        </View>
                    ) : null
                    : props.trailing}
            </Animated.View>
        </FloatingTabBarSurface>
        </PhoneMoreOpenProvider>
    );
}


/**
 * The scrolling part of an overflowing bar. Gesture-handler's ScrollView so it takes part in
 * arbitration with the band's pan, which stays off the horizontal axis while the bar scrolls
 * (`usePublishCockpitBarScrolls`). The fades say "more this way" only while there is more. They mask
 * the track's own pixels (CSS mask on web, `HorizontalScrollEdgeMask` natively): a painted fade has no
 * colour to paint over the bar's glass, and the last item read as hidden under the "+" beside it.
 */
const TrackRevealContext = React.createContext<((id: string, x: number, width: number) => void) | null>(null);
/** Each track tab's width: the bar's own tab width, so a scrolling bar spaces its tabs like every other bar. */
const TrackItemWidthContext = React.createContext<number | null>(null);

/** Reports where a tab sits in the track, so the track can bring the selected one into view. */
const CockpitTabBarTrackItem = React.memo(function CockpitTabBarTrackItem(props: Readonly<{ id: string; children: React.ReactNode; style?: StyleProp<ViewStyle> }>) {
    const report = React.useContext(TrackRevealContext);
    const width = React.useContext(TrackItemWidthContext);
    const itemStyle = React.useMemo(
        () => (width === null ? props.style : [props.style, { width }]),
        [props.style, width],
    );
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        report?.(props.id, event.nativeEvent.layout.x, event.nativeEvent.layout.width);
    }, [props.id, report]);
    return (
        <View style={itemStyle} onLayout={report ? handleLayout : undefined}>
            {props.children}
        </View>
    );
});

const CockpitTabBarTrack = React.memo(function CockpitTabBarTrack(props: Readonly<{ children: React.ReactNode; activeId?: string; lastId?: string; tabMinWidth: number; iconSize: number }>) {
    // The track's edge fade: its own items fade out, so none reads as cut off at the bar's end; the peek keeps its glyph.
    const edgeFade = React.useMemo(() => ({ fadeSize: resolveCockpitTrackFadePx({ glyph: props.iconSize }) }), [props.iconSize]);
    // The selected tab is scrolled into view (Plan 30 §457) when it, or the track's width, changes; a person's own
    // scroll is left alone until then.
    const scrollRef = React.useRef<React.ComponentRef<typeof ScrollView> | null>(null);
    const offset = React.useRef(0);
    const viewport = React.useRef(0);
    const content = React.useRef(0);
    const [layouts] = React.useState(() => new Map<string, Readonly<{ x: number; width: number }>>());
    const childrenRef = React.useRef(props.children);
    childrenRef.current = props.children;
    const getItems = React.useCallback(() => React.Children.toArray(childrenRef.current).flatMap(child => {
        const box = React.isValidElement<{ id: string }>(child) ? layouts.get(child.props.id) : undefined;
        return box ? [box] : [];
    }).sort((a, b) => a.x - b.x), [layouts]);
    const mask = useHorizontalScrollEdgeMask({ fadePx: edgeFade.fadeSize, getItems });
    const reveal = React.useCallback(() => {
        const active = props.activeId === undefined ? undefined : layouts.get(props.activeId);
        if (!active || viewport.current <= 0) return;
        const x = resolveCockpitTrackRevealX({ ...active, offset: offset.current, viewport: viewport.current, fade: edgeFade.fadeSize,
            ...(content.current > 0 ? { content: content.current } : {}) });
        if (x === null) return;
        // The last tab (the open item from More rides there) is the track's end, wherever its content ends.
        if (props.activeId === props.lastId) scrollRef.current?.scrollToEnd({ animated: false });
        else scrollRef.current?.scrollTo({ x, animated: false });
    }, [edgeFade.fadeSize, layouts, props.activeId, props.lastId]);
    React.useEffect(reveal, [reveal]);
    const report = React.useCallback((id: string, x: number, width: number) => {
        layouts.set(id, { x, width });
        mask.onItemsLayout();
        if (id === props.activeId) reveal();
    }, [layouts, mask.onItemsLayout, props.activeId, reveal]);
    const maskOnScroll = mask.onScroll;
    const onScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = event.nativeEvent.contentOffset.x;
        maskOnScroll(event);
    }, [maskOnScroll]);
    const maskOnContentSizeChange = mask.onContentSizeChange;
    const onContentSizeChange = React.useCallback((width: number, height: number) => {
        content.current = width;
        maskOnContentSizeChange(width, height);
        reveal();
    }, [maskOnContentSizeChange, reveal]);
    // The room the track has, measured while it is unconstrained, and the window it was measured on: a constrained
    // track measures only itself, so a new window width lets it take its room again before it is narrowed once more.
    const windowWidth = useWindowWidth();
    const [room, setRoom] = React.useState<Readonly<{ width: number; window: number }> | null>(null);
    const trackWidth = room !== null && room.window === windowWidth
        ? resolveCockpitTrackViewportWidth({ room: room.width, minWidth: props.tabMinWidth }) : null;
    const maskOnViewportLayout = mask.onViewportLayout;
    const onViewportLayout = React.useCallback((event: LayoutChangeEvent) => {
        maskOnViewportLayout(event);
        viewport.current = event.nativeEvent.layout.width;
        if (trackWidth === null) {
            const width = event.nativeEvent.layout.width;
            setRoom(current => current?.width === width && current.window === windowWidth ? current : { width, window: windowWidth });
        }
        reveal();
    }, [maskOnViewportLayout, reveal, trackWidth, windowWidth]);
    const trackScrollStyle = React.useMemo(
        () => [mask.scrollerStyle, trackWidth === null ? null : { width: trackWidth }],
        [mask.scrollerStyle, trackWidth],
    );
    const track = (
        <ScrollView
            ref={scrollRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            style={trackScrollStyle}
            // At rest the track starts on a whole tab and the next one peeks; scrolled to its end the last tab sits flush
            // and the one before peeks under the start fade (ORCH-TOP D2 ruling 11-29: no empty room after the last tab).
            contentContainerStyle={styles.trackContent}
            onContentSizeChange={onContentSizeChange}
            onScroll={onScroll}
            scrollEventThrottle={32}
        >
            <TrackItemWidthContext.Provider value={props.tabMinWidth}>
                <TrackRevealContext.Provider value={report}>{props.children}</TrackRevealContext.Provider>
            </TrackItemWidthContext.Provider>
        </ScrollView>
    );
    return (
        <View style={styles.track} onLayout={onViewportLayout}>
            {mask.wrapScroller(track)}
        </View>
    );
});

/** The track of a bar with names: it hugs them while they fit, and slides under edge fades when they don't. */
function CockpitTabBarNamedTrack(props: Readonly<{
    children: React.ReactNode;
    fit: NamedTabFit;
    width: number | null;
    trackRef: React.RefObject<View | null>;
    peek: number;
    activeId: string;
    onPartLayout: () => void;
    testID: string;
    /** More follows the track. */
    trailing: boolean;
}>) {
    const { fit, width, activeId, peek, onPartLayout } = props;
    // A name fades out at any letter, so no item is measured for the icon bar's half-tab clip.
    const mask = useHorizontalScrollEdgeMask({ fadePx: NAMED_TRACK_FADE_PX, keepNativeMaskMounted: true });
    const scrollRef = React.useRef<React.ComponentRef<typeof ScrollView> | null>(null);
    const offset = React.useRef(0);
    const reveal = React.useCallback(() => {
        if (width === null) return;
        const x = resolveNamedTrackRevealX({ boxes: fit.boxes, activeId, offset: offset.current, viewport: width, peek });
        if (x === null) return;
        if (activeId === fit.boxes.at(-1)?.id) scrollRef.current?.scrollToEnd({ animated: false });
        else scrollRef.current?.scrollTo({ x, animated: false });
    }, [activeId, fit.boxes, peek, width]);
    // Before the paint that shows the open tab; a person's own scroll is left alone until it changes.
    React.useLayoutEffect(reveal, [reveal]);
    const maskOnScroll = mask.onScroll;
    const onScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        offset.current = event.nativeEvent.contentOffset.x;
        maskOnScroll(event);
    }, [maskOnScroll]);
    const maskOnViewportLayout = mask.onViewportLayout;
    const onViewportLayout = React.useCallback((event: LayoutChangeEvent) => {
        maskOnViewportLayout(event);
        onPartLayout();
    }, [maskOnViewportLayout, onPartLayout]);
    const maskOnContentSizeChange = mask.onContentSizeChange;
    const onContentSizeChange = React.useCallback((contentWidth: number, height: number) => {
        maskOnContentSizeChange(contentWidth, height);
        // A native scroller takes an offset only once its content is there.
        reveal();
    }, [maskOnContentSizeChange, reveal]);
    return (
        <View ref={props.trackRef} testID={props.testID} style={[styles.track, width === null ? null : { maxWidth: width }]} onLayout={onViewportLayout}>
            {mask.wrapScroller(
                <ScrollView
                    ref={scrollRef}
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={mask.scrollerStyle}
                    contentContainerStyle={styles.trackContent}
                    onContentSizeChange={onContentSizeChange}
                    onScroll={onScroll}
                    scrollEventThrottle={32}
                >
                    {props.children}
                </ScrollView>,
            )}
            {fit.overflows && fit.leadFixed
                ? <View pointerEvents="none" style={[styles.trackEdge, styles.trackEdgeStart]}><View style={styles.trackEdgeLine} /></View> : null}
            {fit.overflows && props.trailing
                ? <View pointerEvents="none" testID={`${props.testID}-end`} style={[styles.trackEdge, styles.trackEdgeEnd]}><View style={styles.trackEdgeLine} /></View> : null}
        </View>
    );
}

type CockpitTabBarActionProps = Readonly<{
    testID: string;
    label: string;
    icon: IconName;
    expanded?: boolean;
    /** The open surface lives behind this action (a tool opened from More): it looks like the active tab and is announced as the current page. */
    selected?: boolean;
    /** The visible name when the accessible `label` carries more (a count read after the name). */
    visibleLabel?: string;
    onPress: () => void;
}>;

export const CockpitTabBarAction = React.forwardRef<View, CockpitTabBarActionProps>((props, ref) => {
    const metrics = resolveTabBarMetrics(useSetting('tabBarSize'), useSetting('tabBarShowLabels'));
    return <CockpitTabBarActionView {...props} metrics={metrics} ref={ref} />;
});
CockpitTabBarAction.displayName = 'CockpitTabBarAction';

export const CockpitTabBarActionView = React.forwardRef<View, CockpitTabBarActionProps & Readonly<{ metrics: TabBarMetrics }>>((props, ref) => {
    const { theme } = useUnistyles();
    const { metrics } = props;
    useReportPhoneMoreOpen(props.expanded === true);
    // An open menu marks its button as the open tab is marked; only the open item is the current page.
    const active = props.selected === true || props.expanded === true;
    return (
        <HappierPressable
            controlRef={(node) => {
                // The shared portable focus handle is this concrete native/Web View.
                const view = node as View | null;
                if (typeof ref === 'function') ref(view);
                else if (ref) ref.current = view;
            }}
            testID={props.testID}
            onPress={props.onPress}
            style={(state) => [styles.tab, metrics.showLabels ? styles.tabFixed : null, {
                minWidth: tabFloorWidth(metrics),
                paddingVertical: metrics.tabPaddingVertical,
                paddingHorizontal: metrics.tabPaddingHorizontal,
                borderRadius: metrics.activePillRadius,
            }, HAPPIER_FOCUS_RING_DELEGATED_STYLE,
            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}
            // More opens a menu beside the tablist: a menu button, never a tab or a toggle. Standing for the open
            // item, it is that page's current control (C77).
            accessibilityRole="button"
            hasPopup="menu"
            accessibilityLabel={props.label}
            expanded={props.expanded}
            {...(props.selected ? { current: 'page' as const } : {})}
        >
            {active ? <TabBarSelectionPill radius={metrics.activePillRadius} named={metrics.showLabels} /> : null}
            <View style={styles.iconContainer}>
                <ChromeGlyph name={props.icon} size={metrics.iconSize} active={active} />
            </View>
            {metrics.showLabels ? (
                <Text numberOfLines={1} style={[styles.label, active ? styles.labelActive : styles.labelInactive]}>{props.visibleLabel ?? props.label}</Text>
            ) : null}
        </HappierPressable>
    );
});
CockpitTabBarActionView.displayName = 'CockpitTabBarActionView';

function renderTabBadge(badge: CockpitTabBadge | undefined, testID: string): React.ReactNode {
    if (!badge) {
        return null;
    }
    if (badge.kind === 'count') {
        return <TabBadge variant="count" value={badge.value} tone="neutral" testID={testID} />;
    }
    if (badge.kind === 'dot') {
        return <TabBadge variant="dot" testID={testID} />;
    }
    if (badge.kind === 'text') {
        return <TabBadge variant="count" value={0} text={badge.value} tone="neutral" testID={testID} />;
    }
    if (badge.kind === 'attention') {
        return <TabBadge variant="dot" tone="attention" testID={testID} />;
    }
    return (
        <TabBadge
            variant="diff"
            added={badge.added}
            removed={badge.removed}
            changedFileCount={badge.changedFileCount}
            testID={testID}
        />
    );
}
