import { resolveThemeSurfaceState, useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { tabBarLabelPaint } from '@/components/ui/navigation/tabBarPaint';
import { Platform, View, useWindowDimensions, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type StyleProp, type ViewStyle } from 'react-native';
import { HappierPressable, HAPPIER_FOCUS_RING_DELEGATED_STYLE, useHappierTabSelection } from '@happier-dev/plugin-ui/presentation';
import { ScrollView } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { Text } from '@/components/ui/text/Text';
import { FloatingTabBarSurface, resolveFloatingTabBarHeight } from '@/components/ui/navigation/FloatingTabBarSurface';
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
import { resolveCockpitTrackFadePx, resolveCockpitTrackRevealTarget, resolveCockpitTrackRevealX, resolveCockpitTrackViewportWidth } from './cockpitTrackReveal';
import { CockpitBarFoldedContext } from '../pageBarChromeFold';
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
    // The leading tab stands outside the scrolling track: the track yields width, never this tab's own name.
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
    trackContent: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    trackTrailing: {
        flexDirection: 'row',
        alignItems: 'center',
    },
}));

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
     */
    layout?: 'fit' | 'scroll';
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
    usePublishCockpitBarScrolls(!folded && cockpitTabBarScrolls(props));
    if (folded) return <>{props.trailing}</>;
    return <CockpitTabBarView {...props} bottomInset={insets.bottom} metrics={props.metrics ?? settingsMetrics} />;
}

/**
 * The height this bar draws at, known before it draws: a tab's padding and glyph, and its label when labels show,
 * in the floating surface. The chrome host reserves it where a Session's bar will stand but has not drawn yet.
 */
export function useCockpitTabBarHeight(): number {
    const insets = useChromeSafeAreaInsets();
    const metrics = resolveTabBarMetrics(useSetting('tabBarSize'), useSetting('tabBarShowLabels'));
    const { theme } = useUnistyles();
    return resolveCockpitTabBarHeight({ metrics, bottomInset: insets.bottom, platformOS: Platform.OS, theme });
}

/**
 * The bar's drawn height: its row (a tab's padding and glyph, and its label when labels show), the floating surface
 * around it, and the glass edge its capsule draws (`GlassPanel`: one line above and below on dark, none on light).
 * A browser draws a border of a pixel or more at whole CSS pixels (dark's 1.5 px edge draws 1 px), so on web the
 * edge counts as drawn.
 */
export function resolveCockpitTabBarHeight(input: Readonly<{
    metrics: Readonly<{ tabPaddingVertical: number; iconSize: number; showLabels: boolean }>;
    bottomInset: number;
    platformOS: string;
    theme: Parameters<typeof resolveGlassRimStyle>[0] & Readonly<{ space: Readonly<{ s4: number }> }>;
}>): number {
    const label = input.metrics.showLabels ? input.theme.space.s4 + (Typography.variant('micro').lineHeight ?? 0) : 0;
    const rim = resolveGlassRimStyle(input.theme).borderWidth ?? 0;
    const edge = input.platformOS === 'web' && rim >= 1 ? Math.floor(rim) : rim;
    return resolveFloatingTabBarHeight({ rowHeight: input.metrics.tabPaddingVertical * 2 + input.metrics.iconSize + label + edge * 2,
        bottomInset: input.bottomInset, isIos: input.platformOS === 'ios' });
}

function cockpitTabBarScrolls(props: Pick<CockpitTabBarProps<string>, 'layout' | 'tabs'>): boolean {
    return props.layout === 'scroll' && props.tabs.length > 1;
}

/** Shared controls with captured chrome inputs, including static placement previews. */
export function CockpitTabBarView<TSurface extends string>(controlled: CockpitTabBarProps<TSurface> & Readonly<{
    bottomInset: number;
    metrics: TabBarMetrics;
}>) {
    // The pressed tab shows before its owner builds the surface (`useHappierTabSelection`).
    const [activeSurface, onSurfacePress] = useHappierTabSelection(controlled.activeSurface, controlled.onSurfacePress);
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const props = { ...controlled, activeSurface, onSurfacePress };
    const { theme } = useUnistyles();
    const { metrics } = props;
    // The phone bar is shell chrome too: the same quiet ink at rest, the primary ink for the open tab.
    const restInk = useChromeGlyphInk();
    const anchors = React.useRef(new Map<string, unknown>());
    const renderTab = (tab: CockpitTabBarTabDefinition<TSurface>, fixedBesideTrack = false) => {
        const active = tab.id === props.activeSurface;
        const surfaceState = resolveThemeSurfaceState('tab-bar', { disabled: tab.disabled, selected: active });
        const tintColor = active ? theme.colors.text.primary : restInk.color;
        const hold = props.onTabLongPress && !tab.disabled ? () => props.onTabLongPress?.(tab.id, anchors.current.get(tab.id) ?? null) : undefined;
        return (
            <HappierPressable
                themeSurface={{ surface: 'tab-bar', part: 'tab' }}
                key={tab.id}
                testID={`${props.tabTestIdPrefix}${tab.id}`}
                controlRef={(node) => {
                    if (node) anchors.current.set(tab.id, node);
                    else anchors.current.delete(tab.id);
                }}
                onPress={() => props.onSurfacePress(tab.id)}
                {...(hold ? { onLongPress: hold, onContextMenu: (event: unknown) => {
                    // The web context-menu event is untyped at the Pressable boundary.
                    if (event && typeof event === 'object' && 'preventDefault' in event && typeof event.preventDefault === 'function') event.preventDefault();
                    hold();
                }  } : {})}
                disabled={tab.disabled}
                style={(state) => [styles.tab, fixedBesideTrack ? styles.tabFixed : null, {
                    minWidth: metrics.tabMinWidth,
                    paddingVertical: metrics.tabPaddingVertical,
                    paddingHorizontal: metrics.tabPaddingHorizontal,
                    borderRadius: metrics.activePillRadius,
                }, HAPPIER_FOCUS_RING_DELEGATED_STYLE,
                focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
                themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'tab', state: resolveThemeSurfaceState('tab-bar', state) } : undefined)]}
                accessibilityRole="tab"
                accessibilityLabel={tab.accessibilityLabel ?? tab.label}
                accessibilityHint={tab.unavailableReason}
                selected={active}
                accessibilityActions={props.bandAccessibilityActions}
                onAccessibilityAction={props.onBandAccessibilityAction
                    ? (event) => props.onBandAccessibilityAction?.(event.nativeEvent.actionName)
                    : undefined}
            >
                {active ? <TabBarSelectionPill radius={metrics.activePillRadius} /> : null}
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
                    <Text {...{ dataSet: themeSurfaceDataSet('tab-bar', 'label', surfaceState) }}
                        style={[styles.label, active ? styles.labelActive : styles.labelInactive, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'label', state: surfaceState } : undefined)]}>
                        {tab.label}
                    </Text>
                ) : null}
            </HappierPressable>
        );
    };
    const scrolls = cockpitTabBarScrolls(props);

    return (
        <FloatingTabBarSurface testID={props.barTestId} bottomInset={props.bottomInset} opaqueBand={props.opaqueBand ?? true}
            trailingAccessory={props.trailingAccessory}>
            {/* The phone bar is the app's navigation landmark, as the rail is on a wide window: tabs and More inside it. */}
            <Animated.View {...{ dataSet: themeSurfaceDataSet('tab-bar', 'root', 'default') }}
                {...(Platform.OS === 'web' ? { role: 'navigation' as const, accessibilityLabel: t('settingsKeyboard.paneRegions.rail') } : null)}
                style={[styles.innerContainer, { gap: metrics.rowGap }, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'root' } : undefined)]}>
                {/* The tablist owns only the tabs; More and other trailing controls are buttons beside it (C77). */}
                <View accessibilityRole="tablist" style={[styles.innerContainer, styles.tablist, { gap: metrics.rowGap }]}>
                    {scrolls ? (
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
                {scrolls
                    ? props.trailing ? (
                        <View style={styles.trackTrailing}>
                            <View testID={`${props.barTestId}:track-end`} style={styles.trackDivider} />
                            {props.trailing}
                        </View>
                    ) : null
                    : props.trailing}
            </Animated.View>
        </FloatingTabBarSurface>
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
    const layouts = React.useRef(new Map<string, Readonly<{ x: number; width: number }>>());
    const childrenRef = React.useRef(props.children);
    childrenRef.current = props.children;
    const getItems = React.useCallback(() => React.Children.toArray(childrenRef.current).flatMap(child => {
        const box = React.isValidElement<{ id: string }>(child) ? layouts.current.get(child.props.id) : undefined;
        return box ? [box] : [];
    }).sort((a, b) => a.x - b.x), []);
    const mask = useHorizontalScrollEdgeMask({ fadePx: edgeFade.fadeSize, getItems });
    const reveal = React.useCallback(() => {
        const active = props.activeId === undefined ? undefined : layouts.current.get(props.activeId);
        if (!active || viewport.current <= 0) return;
        const x = resolveCockpitTrackRevealX({ ...active, offset: offset.current, viewport: viewport.current, fade: edgeFade.fadeSize,
            ...(content.current > 0 ? { content: content.current } : {}) });
        if (x === null) return;
        // The last tab (the open item from More rides there) is the track's end, wherever its content ends.
        if (props.activeId === props.lastId) scrollRef.current?.scrollToEnd({ animated: false });
        else scrollRef.current?.scrollTo({ x, animated: false });
    }, [props.activeId, props.lastId, edgeFade.fadeSize]);
    React.useEffect(reveal, [reveal]);
    const report = React.useCallback((id: string, x: number, width: number) => {
        layouts.current.set(id, { x, width });
        mask.onItemsLayout();
        if (id === props.activeId) reveal();
    }, [mask.onItemsLayout, props.activeId, reveal]);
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
    const windowWidth = useWindowDimensions().width;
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
            style={(state) => [styles.tab, {
                minWidth: metrics.tabMinWidth,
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
            {props.selected ? <TabBarSelectionPill radius={metrics.activePillRadius} /> : null}
            <View style={styles.iconContainer}>
                <ChromeGlyph name={props.icon} size={metrics.iconSize} active={props.selected === true} />
            </View>
            {metrics.showLabels ? (
                <Text style={[styles.label, props.selected ? styles.labelActive : styles.labelInactive]}>{props.visibleLabel ?? props.label}</Text>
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
