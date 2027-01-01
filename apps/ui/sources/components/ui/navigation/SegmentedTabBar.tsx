import { HAPPIER_READ_ONLY_WEB_CURSOR_STYLE, HAPPIER_TYPE_SCALE, resolveThemeSurfaceState, useHappierFieldReadOnly, useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { themeSurfaceDataSet, type SurfaceAddress } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { tabBarLabelPaint } from './tabBarPaint';
import type { Theme } from '@/theme';
import { Dimensions, I18nManager, Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import type { PressableProps, StyleProp, TextStyle, ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { GlassSurface } from '@/components/ui/glass/GlassSurface';
// Selection equality and the RTL-aware roving destination are NOT owned here. `plugin-ui` is the
// single owner for both rules so that core's tablist and the public `HappierTabs` adapter cannot
// drift apart, and `sharedFamilyOwnership.test.ts` names this file as the required core consumer of
// `resolveHappierTabKeySelection` — importing it is the contract, not a convenience.
import {
    HAPPIER_FOCUS_RING_DELEGATED_STYLE,
    resolveHappierThemeSurfaceStyle,
    happierFocusRingStyle,
    HappierControlsInTabOrderContext,
    isHappierFocusVisible,
    HAPPIER_COLLECTION_SPACES_STRIP_METRICS,
    HAPPIER_SEGMENTED_METRICS,
    HAPPIER_FIELD_BOX_METRICS,
    HappierPageRowFieldLayoutContext,
    isHappierTabSelected,
    resolveHappierCollectionSpaceStripRevealX,
    resolveHappierTabGlyphOnly,
    resolveHappierTabKeySelection,
    useHappierHitArea,
    useHappierTabSelection,
    useHappierMaterialColorResolver,
    happierMaterialGradient,
    type HappierTabLabels,
} from '@happier-dev/plugin-ui/presentation';

import { HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { shadowLevelStyle } from '@/shadowElevation';
import { resolveThemeControlRimStyle } from '@/components/ui/surfaces/themeRaisedEdge';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useDeviceType } from '@/utils/platform/responsive';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { GradientSurface, combinedWebGradientStyle, type SurfaceGradient } from '@/components/ui/surfaces/GradientSurface';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
// The motion modules directly, not the instrument barrel: a segmented control must not load the
// gauge and chart components (and their SVG dependency) that the barrel also exports.
import { INSTRUMENT_SPRINGS } from '@/components/instrument/motion/motionTokens';
import { useMotionPreferences } from '@/components/instrument/motion/useMotionPreferences';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon } from '@/components/ui/icons/Icon';
import { KeyCombinationHint } from '@/components/ui/keyboard/KeyHint';
import { TabBadge } from '@/components/ui/navigation/tabBadge/TabBadge';
import { useHorizontalScrollEdgeMask } from '@/components/ui/scroll/useHorizontalScrollEdgeMask';

import { resolveSegmentedTabFit, type SegmentedTabFit } from './segmentedTabFit';
import { t } from '@/text';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';

/**
 * The glyph size for an icon-only segmented bar.
 *
 * Owned here rather than at the call site because the bar reserves the matching slot height below:
 * the two numbers have to move together, and when they lived apart the icons were sized to the
 * LABEL's optical height (16) and then drawn smaller still, so an iconic bar read lighter than the
 * textual one it replaced. A tab is a primary control in its pane — it takes the standard toolbar
 * step.
 */
export const SEGMENTED_TAB_ICON_SIZE_PX = ICON_SIZE.sm;

/**
 * The segmented geometry (track inset, radii, padding-driven heights, label slot and type, segment
 * width floor) is shared presentation: the plugin segmented `Select` draws the same shape. This bar
 * keeps what is its own — the sliding spring thumb, icon-only bars, the press-frame budget below and
 * the theme's gradient/shadow on the active surface.
 *
 * Padding-driven visible heights. These are the numbers that decide how tall the control LOOKS, and
 * they are the only ones allowed to: a segment must never carry a `minHeight`, because a minimum
 * sized for a *touch target* silently becomes the drawn box and inflates every consumer.
 */
const SEGMENT_PADDING_VERTICAL_PX = HAPPIER_SEGMENTED_METRICS.segmentPaddingVerticalPx;

/**
 * The label's optical slot. Nominal — Inter's line box at these sizes — and used only to reason
 * about the press frame below. When the user scales text up the real segment grows past it, which
 * only makes the target larger.
 */
const SEGMENT_LABEL_SLOT_PX = HAPPIER_SEGMENTED_METRICS.labelSlotPx;

/**
 * The track's inset, and therefore the entire vertical budget of the press frame below.
 *
 * One constant because it is one fact wearing three hats: the gap the track paints around its
 * segments, the inset the sliding thumb rides at, and the only space the frame is allowed to claim.
 */
const SEGMENT_TRACK_PADDING_PX = HAPPIER_SEGMENTED_METRICS.trackPaddingPx;
/** A scrolled-to tab leaves this much of its neighbour in sight, so the track reads as going on. */
const SEGMENT_REVEAL_INSET_PX = HAPPIER_COLLECTION_SPACES_STRIP_METRICS.fadePx;

/**
 * The per-segment width floor.
 *
 * NOT the platform touch target. Segments are flush siblings inside one track, so a 44/48 floor
 * multiplies: the six-step effort control needed 6 x 44 + 4 = 268px of track, and because
 * `minWidth` beats `flexShrink` a narrower card overflowed rather than sharing the row. DESIGN.md
 * routes a dense pointer layout to the applicable WCAG requirement instead, and SC 2.5.8 (Level AA)
 * asks for 24 CSS px — six of those need 148px, which fits. Raising this would require every
 * consumer to guarantee `segments x floor + 4` of width, which none of them can.
 */
const SEGMENT_MIN_WIDTH_PX = HAPPIER_SEGMENTED_METRICS.segmentMinWidthPx;

export type SegmentedTab<T extends string = string> = Readonly<{
    id: T;
    label: string;
    /**
     * Optional glyph. When every tab in a bar supplies one, the bar renders icons alone and the
     * label becomes the accessible name — a four-word row of text costs more vertical space than
     * the tabs are worth in a narrow docked panel. Mixed bars keep their labels, so this stays
     * opt-in and the other consumers are unaffected.
     */
    icon?: React.ReactNode;
    /**
     * This one option cannot be chosen right now. It stays visible and announces itself as disabled;
     * presses and arrow keys skip it.
     */
    disabled?: boolean;
    /** Why this disabled option cannot be chosen, announced with its name. */
    unavailableReason?: string;
    /** What choosing this option means, announced with its name; the owner draws it where the row explains itself. */
    description?: string;
    /**
     * A formatted count after the label ("Changes 14"), in the quieter tertiary ink so the label stays
     * the name. Announced with the label.
     */
    count?: string;
    /**
     * The count is how many need the person, drawn after a dot in its state ink and kept with its tab when names
     * no longer fit with their counts: `danger` failed (lab svcHead "Apps • 3"), `warning` waits on the person
     * (lab mOv "Security • 3"). Otherwise the quiet tertiary count.
     */
    countTone?: 'danger' | 'warning';
    /**
     * The key combination that chooses this option ("Cmd+Shift+2"), drawn as its keycaps after the label
     * and announced with it.
     */
    shortcut?: string;
    /** A short recommendation or availability badge, included in the accessible name. */
    badge?: string;
    /** This option's own test id, when its owner already names it (otherwise `${testIDPrefix}:${id}`). */
    testID?: string;
    /**
     * What this view is set to now, under its name (a pipeline stage's chosen engine: "Parakeet v3" · "on-device").
     * The name becomes a quiet line with its glyph, the value leads, and its qualifier stays quieter still (lab v12
     * Hear · Think · Speak). Announced with the name. A bar draws it when any of its tabs carries one; where a page
     * row stacks (a phone), its segments become full-width rows, name beside value, so real values read whole.
     */
    summary?: Readonly<{ value: string; qualifier?: string }>;
}>;

export type SegmentedTabBarProps<T extends string = string> = Readonly<{
    tabs: ReadonlyArray<SegmentedTab<T>>;
    /**
     * The selected tab. `null` only for a value choice (`role="radiogroup"`) the person has not made yet:
     * no segment is selected and no thumb is drawn until they pick one. A view switch always names its tab.
     */
    activeTabId: T | null;
    onSelectTab: (tabId: T) => void;
    /** Wraps each visible tab, whole (a reorder row around a strip tab); the bar keeps its selection and keys. */
    wrapTab?: (tabId: T, tab: React.ReactElement) => React.ReactNode;
    /** A visible tab's place in the row, for a host that scrolls the bar (reveals the selected tab). */
    onTabLayout?: (tabId: T, rect: Readonly<{ x: number; width: number }>) => void;
    /**
     * A tab's secondary activation (right-click, long-press): the owner opens its menu for that option, anchored to
     * the tab. Selection stays the press; nothing is reachable only from here.
     */
    onTabContextMenu?: (tabId: T, anchor: React.ElementRef<typeof Pressable> | null) => void;
    /** Optional testID prefix – tabs get `${testIDPrefix}:${tab.id}` */
    testIDPrefix?: string;
    /** Compact mode with reduced padding and smaller font */
    compact?: boolean;
    /** Configuration choices align their type with the adjacent full-size fields. */
    labelSize?: 'default' | 'field';
    /**
     * `pills`: separate pills for list filters. `plain`: a destination's page tabs — no track, each
     * glyph beside its label, the chosen tab on the ink selection fill (lab `p-overview` header).
     * All keep the same selection and keyboard semantics.
     */
    presentation?: 'segmented' | 'pills' | 'plain';
    /**
     * `pills` only. `outlined` (default): list filters. `filled`: the short answers to a centred question, grey at a
     * control's height; on a phone they share one row, and wrap only when their words need more than it.
     */
    pillLook?: 'outlined' | 'filled';
    /**
     * `plain` only. `'compact'`: a narrow column's filter words (My work's Kinds, lab `shell-top.css` `.kinds`), on the
     * meta type with tighter padding, so the column holds every word whole.
     * `'lined'`: the tabs of a panel that stands on a line (the page editor, lab 14 `.qtabs`): words alone, the chosen
     * one on a mark of its own on that line, a count in a small pill.
     */
    plainDensity?: 'default' | 'compact' | 'lined';
    /**
     * Fit the row to its measured width instead of scrolling or squeezing (D44): glyphs drop first,
     * then the trailing tabs that no longer fit move behind one More menu. The selected tab never
     * goes there: it keeps a place after the tabs that fit, and an explicit-overflow tab the route
     * opened joins the row the same way. Selection and focus are unchanged by a resize. A value choice
     * (`role="radiogroup"`) never hides options behind More: one that no longer fits becomes one
     * bordered field select of every option, which always shows the chosen value.
     *
     * `'scroll'`: a content-sized page switch whose tabs all stay in the track under their whole names
     * (Economics on a phone): the track scrolls sideways and keeps the selected tab in view.
     */
    overflow?: 'scroll' | Readonly<{
        label: string;
        testID?: string;
        /** Admitted explicit-overflow tabs, in addition to the measured fit suffix. */
        items?: readonly SegmentedTab<T>[];
        /** The placement owner's resolved full catalog order for the combined More menu. */
        orderedIds?: readonly T[];
        /** Keep each admitted chip's count visible and move whole chips to More. */
        preserveCounts?: boolean;
        /**
         * Surface operations under the pages, past a hairline (Customize tabs…): menu rows of their own, never a fake
         * destination among the tabs.
         */
        actions?: readonly SegmentedOverflowAction[];
    }>;
    /**
     * Seat the segmented track on the floating glass while true (a bar over atmosphere art); passing false keeps
     * the same mounted bar on its ordinary track. Omit it for a bar that is never over art.
     */
    glassTrack?: boolean;
    /**
     * `'equal'` (default): segments share the row width evenly.
     * `'content'`: each segment hugs its label so short labels never
     * ellipsize (e.g. a "Tokens/Cost" metric toggle).
     * `'equal-or-label'`: an even share while the widest label fits one, else each segment its label's width.
     */
    segmentSizing?: 'equal' | 'content' | 'equal-or-label';
    /** Optional active-label style override for specific consumers */
    /**
     * Where a content-sized track stands in the row it fits to: its start (default), or its end, for a bar that
     * takes a toolbar's free room and sits against the actions after it (lab workflow-canvas-v2 `wc-eh`). `center`: pills
     * under a centred label, whose further lines stay centred too.
     */
    trackAlign?: 'start' | 'center' | 'end';
    activeLabelStyle?: StyleProp<TextStyle>;
    /**
     * `only` (default): when every tab has a glyph, the glyphs replace the labels. `leading`: each
     * glyph leads its label even then, for a choice whose words are short and whose glyphs alone
     * would not say enough (the Look panel's Horizon and Wallpaper).
     */
    iconPlacement?: 'only' | 'leading';
    /**
     * An icon-only bar whose glyphs match the icon buttons beside it (a header's one control size): the glyph slot
     * takes this size and the segment's padding gives it back, so the track keeps its control height.
     */
    iconGlyphPx?: number;
    /**
     * `plain` only. `'none'`: a row with little room shows each tab as its glyph alone (still named
     * for assistive technology and on hover), so a neighbour can keep its own text. Needs a glyph on
     * every tab. Default `'all'`.
     */
    labels?: HappierTabLabels;
    /** Accessible name for the group. */
    accessibilityLabel?: string;
    /**
     * What the bar is. `'tablist'` (default) is a view switch: each segment is a tab that shows a
     * different view of the same content. `'radiogroup'` is a value choice (a setting, a mode, a
     * field): each segment is a radio announcing whether it is checked. A tablist promises panels a
     * value choice never has, so the two must not share a role.
     */
    role?: 'tablist' | 'radiogroup';
    /**
     * Renders the whole bar as a non-interactive, dimmed control that still ANNOUNCES itself as
     * disabled. Owned here rather than left to callers: wrapping the bar in
     * `pointerEvents: 'none'` plus an opacity style silences the pointer but leaves every
     * segment announcing as an enabled tab to a screen reader, and leaves it in the tab order.
     */
    disabled?: boolean;
    /**
     * Where the chosen value comes from (R8). `set` (default) is today's filled thumb. `inherited`: the
     * value follows a default (a tool on its server's default), so the chosen segment is outlined in the
     * ink border role with no fill and no lift, its label in secondary ink, and it announces "default".
     * Selection, keyboard and the thumb's travel are unchanged. Segmented presentation only.
     */
    valueSource?: 'set' | 'inherited';
    /**
     * A pointer press leaves focus where it was (a composer's own choice beside its text, whose caret must stay put),
     * as `HappierPressable`'s `preserveFocusOnPress` does. Keyboard traversal into the bar is unchanged.
     */
    preserveFocusOnPress?: boolean;
}>;

type TabRect = Readonly<{ x: number; width: number }>;


const stylesheet = StyleSheet.create((theme) => ({
    container: {
        width: '100%',
        // Width fills the row; growing on the parent's main axis also steals height in a column.
        flexGrow: 0,
        minWidth: 0,
    },
    tabCaption: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0, maxWidth: '100%' },
    // No cross-axis self-alignment: in a control row it would pin the bar to the row's top instead of
    // the row's own alignment (owner 11-11 #03). The track (`innerContent`) is what hugs its segments.
    containerContent: {
        width: 'auto',
        maxWidth: '100%',
        flexGrow: 0,
    },
    inner: {
        flexDirection: 'row',
        backgroundColor: theme.colors.segmentedControl.trackBackground,
        borderRadius: HAPPIER_SEGMENTED_METRICS.trackRadiusPx.default,
        padding: SEGMENT_TRACK_PADDING_PX,
        width: '100%',
        flexGrow: 1,
        minWidth: 0,
        position: 'relative',
    },
    innerCompact: {
        borderRadius: HAPPIER_SEGMENTED_METRICS.trackRadiusPx.compact,
    },
    innerContent: {
        width: 'auto',
        maxWidth: '100%',
        flexGrow: 0,
        // A fitting bar's container spans the row to measure it; the track itself still hugs its segments.
        alignSelf: 'flex-start',
    },
    // Laid out (so the row takes its place) but not painted until the tabs are measured and fitted.
    innerContentEnd: { alignSelf: 'flex-end' },
    innerAwaitingFit: { opacity: 0 },
    /**
     * A bar with More: the tabs sit in their own row inside the track, so the tablist owns only tabs and
     * More stands beside it (a tablist may hold nothing but tabs). The row lays its tabs out exactly as
     * the track would; the thumb moves in with them so it measures in the same frame.
     */
    tabRow: {
        flexDirection: 'row',
        flexGrow: 1,
        flexShrink: 1,
        minWidth: 0,
        position: 'relative',
        // The row spans the track's padded height, so the thumb and the press frames keep the track's
        // vertical geometry while the row starts at the track's content edge horizontally.
        marginVertical: -SEGMENT_TRACK_PADDING_PX,
        paddingVertical: SEGMENT_TRACK_PADDING_PX,
    },
    tabRowContent: { flexGrow: 0 },
    // The scroller clips at its own box, so it takes the row's reach into the track padding over from the row.
    tabScroller: { flexGrow: 0, flexShrink: 1, minWidth: 0, marginVertical: -SEGMENT_TRACK_PADDING_PX },
    tabRowScrolled: { marginVertical: 0 },
    tabRowPlain: { gap: HAPPIER_SEGMENTED_METRICS.plain.gapPx, marginVertical: 0, paddingVertical: 0 },
    // A compact plain row is a narrow column's filter words (My work's Kinds, lab `shell-top.css` `.kinds`):
    // 24-tall words on the meta type, 6 to each side and 1 apart, so the default column holds all five (the lab's 8 is
    // drawn in a narrower face; at 8 the live row overruns the column by 5 px).
    tabRowPlainCompact: { gap: 1 },
    tabRowPlainLined: { gap: 18 },
    tabRowPills: { gap: HAPPIER_SEGMENTED_METRICS.pills.gapPx, flexWrap: 'wrap' },
    tabRowPillsCentered: { justifyContent: 'center' },
    filledPillRow: { gap: HAPPIER_SEGMENTED_METRICS.filledPills.gapPx },
    filledPillRowPhone: { flexGrow: 1, gap: HAPPIER_SEGMENTED_METRICS.filledPills.phoneGapPx },
    // On a phone the row spans what holds it, so the answers share its width.
    filledPillTrackPhone: { width: '100%', flexGrow: 1 },
    filledPillFramePhone: { flexGrow: 1 },
    filledPill: {
        height: HAPPIER_SEGMENTED_METRICS.filledPills.heightPx,
        paddingVertical: 0,
        paddingHorizontal: HAPPIER_SEGMENTED_METRICS.filledPills.paddingHorizontalPx,
        borderWidth: 0,
        backgroundColor: theme.colors.surface.inset,
    },
    filledPillPhone: {
        height: HAPPIER_SEGMENTED_METRICS.filledPills.phoneHeightPx,
        paddingHorizontal: HAPPIER_SEGMENTED_METRICS.filledPills.phonePaddingHorizontalPx,
    },
    filledPillHovered: { backgroundColor: theme.colors.surface.selected },
    filledPillLabel: { ...Typography.variant('label'), color: theme.colors.text.primary },
    filledPillLabelPhone: { ...Typography.variant('body', 'medium'), color: theme.colors.text.primary },
    glassTrack: {
        borderRadius: HAPPIER_SEGMENTED_METRICS.trackRadiusPx.default,
        width: '100%',
        minWidth: 0,
    },
    innerPills: {
        backgroundColor: 'transparent',
        gap: HAPPIER_SEGMENTED_METRICS.pills.gapPx,
        flexWrap: 'wrap',
    },
    pillSurface: {
        borderRadius: HAPPIER_SEGMENTED_METRICS.pills.radiusPx,
        paddingVertical: HAPPIER_SEGMENTED_METRICS.pills.paddingVerticalPx,
        paddingHorizontal: HAPPIER_SEGMENTED_METRICS.pills.paddingHorizontalPx,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
    },
    // The chosen filter is filled with ink, the one strong mark in the row; the others stay bordered.
    pillActive: {
        backgroundColor: theme.colors.button.primary.background,
        borderColor: theme.colors.button.primary.background,
    },
    pillLabelActive: {
        color: theme.colors.button.primary.tint,
    },
    pillCountActive: {
        color: theme.colors.button.primary.tint,
        opacity: 0.65,
    },
    innerPlain: {
        backgroundColor: 'transparent',
        padding: 0,
        gap: HAPPIER_SEGMENTED_METRICS.plain.gapPx,
        flexWrap: 'nowrap',
    },
    plainSurface: {
        borderRadius: HAPPIER_SEGMENTED_METRICS.plain.radiusPx,
        paddingVertical: HAPPIER_SEGMENTED_METRICS.plain.paddingVerticalPx,
        paddingHorizontal: HAPPIER_SEGMENTED_METRICS.plain.paddingHorizontalPx,
    },
    plainActive: {
        backgroundColor: theme.colors.surface.selected,
    },
    plainCaption: {
        gap: HAPPIER_SEGMENTED_METRICS.plain.iconGapPx,
    },
    plainLabel: {
        fontSize: HAPPIER_SEGMENTED_METRICS.plain.labelFontSizePx,
        lineHeight: HAPPIER_SEGMENTED_METRICS.plain.labelSlotPx,
    },
    plainSurfaceCompact: {
        paddingHorizontal: theme.space.s6,
        paddingVertical: (24 - HAPPIER_TYPE_SCALE.meta.lineHeight) / 2,
    },
    plainLabelCompact: {
        fontSize: HAPPIER_TYPE_SCALE.meta.fontSize,
        lineHeight: HAPPIER_TYPE_SCALE.meta.lineHeight,
    },
    plainSurfaceLined: {
        height: 42,
        paddingHorizontal: 0,
        paddingVertical: 0,
        borderRadius: 0,
        borderBottomWidth: 2,
        borderBottomColor: 'transparent',
        // The same room above, so the words stand in the middle of the row.
        borderTopWidth: 2,
        borderTopColor: 'transparent',
    },
    plainActiveLined: { borderBottomColor: theme.colors.text.primary },
    plainCountLined: { minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5, borderRadius: 9, backgroundColor: theme.colors.surface.selected },
    plainCountLinedText: { fontSize: 11, lineHeight: 14, color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    plainThumb: {
        top: 0,
        bottom: 0,
        borderWidth: 0,
        borderRadius: HAPPIER_SEGMENTED_METRICS.plain.radiusPx,
        backgroundColor: theme.colors.surface.selected,
        shadowOpacity: 0,
        elevation: 0,
    },
    measureClip: {
        position: 'absolute',
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        overflow: 'hidden',
    },
    measureLayer: {
        position: 'absolute',
        left: 0,
        top: 0,
        opacity: 0,
        flexDirection: 'row',
        alignItems: 'flex-start',
    },
    pillLabel: {
        fontSize: HAPPIER_SEGMENTED_METRICS.pills.labelFontSizePx,
        lineHeight: HAPPIER_SEGMENTED_METRICS.pills.labelSlotPx,
    },
    // One dim on the track, not per segment: stacking opacity on each Pressable would double up
    // behind the active thumb and read as two different greys.
    innerDisabled: {
        opacity: HAPPIER_SEGMENTED_METRICS.disabledOpacity,
    },
    /** One unavailable segment in an otherwise usable bar: the same dim as a disabled bar. */
    tabDisabled: {
        opacity: HAPPIER_SEGMENTED_METRICS.disabledOpacity,
    },
    /** The drawn frame keeps its geometry; useHappierHitArea supplies native slop or a web hit frame. */
    tabFrame: {
        // Equal mode: grow/shrink/basis as longhands (NOT the `flex: 1`
        // shorthand). On react-native-web the shorthand emits CSS `flex: 1`
        // which forces `flex-basis: 0%`; the content-mode longhand override
        // below then can't reliably win the basis, so content tabs collapse.
        // All-longhands here keeps `flex-basis: auto` unambiguous in content mode.
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 0,
        minWidth: SEGMENT_MIN_WIDTH_PX,
        // Stretch, so the drawn surface fills the frame's width exactly: the frame never grows
        // sideways (see the horizontal budget where it is computed), so the two boxes share an edge.
        alignItems: 'stretch',
        justifyContent: 'center',
    },
    /** Each segment its own label's width, sharing whatever the track has left. */
    tabFrameLabel: {
        flexBasis: 'auto',
    },
    tabFrameContent: {
        // Hug the label so a short 6-char label ("Tokens") never ellipsizes
        // (D-R3-3). CRITICAL: use `flexBasis: 'auto'`, never `flex: 0` — RNW
        // maps `flex: 0` to CSS `flex: 0` which sets `flex-basis: 0%`, and with
        // the surface's `overflow: 'hidden'` that collapses the segment to
        // padding-only width and CLIPS the label to nothing (the "naked Switch"
        // regression). `auto` basis sizes the segment to its content.
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: 'auto',
    },
    /** The box that actually paints: background, radius, focus ring, and the visible height. */
    // The hairline is part of the drawn height, so the padding gives it back: the track stays the
    // control height the metrics name (2 + 6 + 16 + 6 + 2 = 32), level with fields and menus beside
    // it, as the plugin segmented choice already draws it.
    tabSurface: {
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: 'transparent',
        paddingVertical: SEGMENT_PADDING_VERTICAL_PX.default - StyleSheet.hairlineWidth,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: HAPPIER_SEGMENTED_METRICS.segmentRadiusPx.default,
        overflow: 'hidden',
    },
    // An icon bar is as tall as a label bar (the lab draws both at 28 in a 32 track): the glyph's own
    // slot plus padding that makes up the label slot's difference.
    tabSurfaceIcon: {
        paddingVertical: (SEGMENT_LABEL_SLOT_PX.default + SEGMENT_PADDING_VERTICAL_PX.default * 2 - SEGMENTED_TAB_ICON_SIZE_PX) / 2 - StyleSheet.hairlineWidth,
    },
    tabSurfaceIconCompact: {
        paddingVertical: Math.max(0, (SEGMENT_LABEL_SLOT_PX.compact + SEGMENT_PADDING_VERTICAL_PX.compact * 2 - SEGMENTED_TAB_ICON_SIZE_PX) / 2 - StyleSheet.hairlineWidth),
    },
    tabSurfaceCompact: {
        paddingVertical: SEGMENT_PADDING_VERTICAL_PX.compact - StyleSheet.hairlineWidth,
        borderRadius: HAPPIER_SEGMENTED_METRICS.segmentRadiusPx.compact,
    },
    tabSurfaceContent: {
        paddingHorizontal: HAPPIER_SEGMENTED_METRICS.segmentPaddingHorizontalPx,
    },
    tabSurfaceTight: {
        paddingHorizontal: HAPPIER_SEGMENTED_METRICS.segmentPaddingTightPx,
    },
    // A summarized segment reads as two lines from its leading edge: the name, then its value (lab v12 `.hts`).
    // It fills its segment, so every name starts on one line however far a neighbour's value wraps.
    tabSurfaceSummary: {
        flexGrow: 1,
        alignItems: 'stretch',
        justifyContent: 'flex-start',
        paddingTop: theme.space.s6,
        paddingBottom: theme.space.s8,
        paddingHorizontal: theme.space.s10,
    },
    summaryCaption: { alignItems: 'flex-start', gap: theme.space.s2, minWidth: 0 },
    // The stacked form: one full-width row per segment, the names in one column and the values in the next.
    tabRowStacked: { flexDirection: 'column' },
    tabFrameStacked: { flexGrow: 0, flexBasis: 'auto' },
    summaryCaptionStacked: { flexDirection: 'row', gap: theme.space.s12 },
    // As tall as the value's first line, so the two read as one line.
    summaryNameColumn: { width: '34%', minHeight: HAPPIER_TYPE_SCALE.label.lineHeight },
    summaryValueColumn: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    summaryIcon: { alignItems: 'center', justifyContent: 'center' },
    summaryName: { flexShrink: 1, color: theme.colors.text.secondary },
    summaryNameActive: { color: theme.colors.text.primary },
    summaryValue: { maxWidth: '100%', color: theme.colors.text.primary },
    summaryQualifier: { maxWidth: '100%', color: theme.colors.text.tertiary },
    // A content-sized glyph segment hugs its glyph (lab `clviews`' Projects/Recent pair): two thirds of a
    // label's padding, so the pair sits beside a column title without crowding it.
    tabSurfaceIconContent: {
        paddingHorizontal: Math.round(HAPPIER_SEGMENTED_METRICS.segmentPaddingHorizontalPx * 2 / 3),
    },
    // The chosen segment has no ring (owner 2026-12-11): its fill and lowest, softest shadow carry the selection,
    // with the control rim on dark.
    tabActive: {
        backgroundColor: theme.colors.segmentedControl.activeBackground,
        ...shadowLevelStyle(theme.colors.shadowLevels[1]),
    },
    thumb: {
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: 'transparent',
        position: 'absolute',
        top: SEGMENT_TRACK_PADDING_PX,
        bottom: SEGMENT_TRACK_PADDING_PX,
        left: 0,
        borderRadius: HAPPIER_SEGMENTED_METRICS.segmentRadiusPx.default,
        backgroundColor: theme.colors.segmentedControl.activeBackground,
        overflow: 'hidden',
        ...shadowLevelStyle(theme.colors.shadowLevels[1]),
    },
    // An inherited value (R8): the chosen segment is outlined in the ink border role, no fill, no lift.
    thumbOutlined: {
        backgroundColor: 'transparent',
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        boxShadow: 'none',
        shadowOpacity: 0,
        elevation: 0,
    },
    thumbCompact: {
        borderRadius: HAPPIER_SEGMENTED_METRICS.segmentRadiusPx.compact,
    },
    // Sized to the glyph, not to the label it replaces. Holding the slot at the label's 16px optical
    // height kept an iconic bar exactly as tall as a textual one, which sounds right and is not: the
    // glyph then has to shrink below its own step to fit, and the bar reads weaker than the words.
    tabIcon: {
        alignItems: 'center',
        justifyContent: 'center',
        height: SEGMENTED_TAB_ICON_SIZE_PX,
    },
    // The pill stands over the label's slot, so a badge that comes or goes never changes the bar's height.
    tabBadge: {
        justifyContent: 'center',
        height: SEGMENT_LABEL_SLOT_PX.compact,
    },
    // The label's line box is its slot, so the drawn segment is exactly padding + slot.
    tabLabel: {
        flexShrink: 1,
        fontSize: HAPPIER_SEGMENTED_METRICS.labelFontSizePx.default,
        lineHeight: SEGMENT_LABEL_SLOT_PX.default,
        color: tabBarLabelPaint(theme, false).color,
    },
    tabLabelCompact: {
        fontSize: HAPPIER_SEGMENTED_METRICS.labelFontSizePx.compact,
        lineHeight: SEGMENT_LABEL_SLOT_PX.compact,
    },
    tabLabelField: {
        fontSize: HAPPIER_FIELD_BOX_METRICS.fontSizePx,
        lineHeight: HAPPIER_FIELD_BOX_METRICS.lineHeightPx,
        color: theme.colors.text.primary,
    },
    tabCountDanger: {
        color: theme.colors.state.danger.textForeground,
    },
    tabCountWarning: {
        color: theme.colors.state.warning.textForeground,
    },
    tabCount: {
        color: theme.colors.text.tertiary,
        // Regular even inside the chosen (semibold) label: the face, not a numeric weight.
        ...Typography.default(),
        fontVariant: ['tabular-nums'],
    },
    tabLabelInherited: {
        color: tabBarLabelPaint(theme, false).color,
    },
    tabLabelActive: {
        color: tabBarLabelPaint(theme, true).color,
        // The semibold face itself; a numeric weight over the regular face would synthesize bold.
        ...Typography.default(HAPPIER_SEGMENTED_METRICS.labelActiveEmphasis),
    },
}));

/**
 * Shared spring-translated thumb (only mounted when `slidingThumb` is on, once its segment is
 * measured). It mounts AT that first rect: a thumb mounted earlier starts zero-wide and paints one
 * frame as a stray hairline on the track's leading edge before its first placement lands.
 */
const SEGMENT_HIT_REACH = Object.freeze({ left: 0, right: 0 });

const SlidingThumb = React.memo(function SlidingThumb(props: Readonly<{
    rect: TabRect;
    /** The chosen segment. The thumb travels only when the choice changes; layout settling snaps. */
    tabId: string;
    themeSurface: Extract<SurfaceAddress, { surface: 'tab-bar' }>;
    compact: boolean;
    plain?: boolean;
    /** An inherited value: the thumb is an outline, no fill and no lift. */
    outlined?: boolean;
    /** On a glass track the chosen segment is a step of ink over the glass, never a solid island. */
    glass?: boolean;
    testID?: string;
}>) {
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    const overrideBackgroundColor = surfaceOverridesEnabled
        ? resolveHappierThemeSurfaceStyle(theme, props.themeSurface, Platform.OS)?.backgroundColor
        : undefined;
    const gradient = props.plain || props.outlined || props.glass ? null
        : happierMaterialGradient(theme.colors.segmentedControl.activeGradient, color => paintColor(color, undefined, 'solidControl'));
    const motion = useMotionPreferences();
    const reduced = motion.level === 'minimal';
    const thumbX = useSharedValue(props.rect.x);
    const thumbWidth = useSharedValue(props.rect.width);
    const placedTabId = React.useRef(props.tabId);

    React.useEffect(() => {
        const { x, width } = props.rect;
        const choiceChanged = placedTabId.current !== props.tabId;
        placedTabId.current = props.tabId;
        // Motion explains a change of choice. The same segment re-measured (the row settling its equal
        // widths on arrival, a resize) is not a change and lands in place, so a first partial
        // measurement never draws a narrow thumb that then grows (DESIGN-14 D13).
        if (reduced || !choiceChanged) {
            // Reduce-motion: position without travel.
            thumbX.value = x;
            thumbWidth.value = width;
            return;
        }
        thumbX.value = withSpring(x, INSTRUMENT_SPRINGS.standard);
        thumbWidth.value = withSpring(width, INSTRUMENT_SPRINGS.standard);
    }, [props.rect, props.tabId, reduced, thumbX, thumbWidth]);

    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: thumbX.value }],
        width: thumbWidth.value,
    }), [thumbWidth, thumbX]);

    return (
        <Animated.View
            testID={props.testID}
            pointerEvents="none"
            style={[styles.thumb, props.compact ? styles.thumbCompact : null, props.plain ? styles.plainThumb : null, props.outlined ? styles.thumbOutlined : props.glass ? { backgroundColor: theme.colors.surface.selectedFocused } : { backgroundColor: paintColor(props.plain ? theme.colors.surface.selected : theme.colors.segmentedControl.activeBackground, undefined, props.plain ? undefined : 'solidControl') },
                // The raised thumb is a raised control: on dark it catches the control rim (owner 2026-12-11).
                props.outlined || props.glass || props.plain ? null : resolveThemeControlRimStyle(theme),
                animatedStyle,
                Platform.OS === 'web' ? combinedWebGradientStyle(gradient, null, true) : null,
                overrideBackgroundColor === undefined ? null : { backgroundColor: 'transparent' }]}
        >
            {Platform.OS === 'web' || props.plain || props.outlined || props.glass ? null : <GradientSurface
                themeSurface={props.themeSurface}
                fallbackColor={paintColor(theme.colors.segmentedControl.activeBackground, undefined, 'solidControl')}
                gradient={gradient}
                borderRadius={HAPPIER_SEGMENTED_METRICS.segmentRadiusPx[props.compact ? 'compact' : 'default']}
                style={StyleSheet.absoluteFill}
            />}
        </Animated.View>
    );
});

/**
 * One segment's press target. The segment keeps its designed height under every pointer; the shared
 * hit-area owner reaches the finger target vertically without reaching sideways over a flush sibling.
 */
const SegmentedTabPressable = React.forwardRef<React.ElementRef<typeof Pressable>, PressableProps & Readonly<{
    style: StyleProp<ViewStyle>;
    preserveFocusOnPress?: boolean;
}>>(function SegmentedTabPressable(props, ref) {
    const { style, children, onLayout, preserveFocusOnPress, ...rest } = props;
    const hitArea = useHappierHitArea({
        restingStyle: () => style,
        hitTarget: HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE,
        hitReach: SEGMENT_HIT_REACH,
    });
    const measure = hitArea.onLayout;
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        measure?.(event);
        onLayout?.(event);
    }, [measure, onLayout]);
    return (
        <Pressable ref={ref} {...rest} hitSlop={hitArea.hitSlop} onLayout={measure || onLayout ? handleLayout : undefined} style={style}
            {...(Platform.OS === 'web' && preserveFocusOnPress ? { onPointerDown: (event: Readonly<{ preventDefault(): void }>) => event.preventDefault() } as object : {})}>
            {hitArea.frame}
            {children as React.ReactNode}
        </Pressable>
    );
});

function SegmentedTabBarInner<T extends string>(controlled: SegmentedTabBarProps<T>) {
    // A view switch shows the pressed segment before its owner builds the chosen view (`useHappierTabSelection`); every
    // press path below (segment, arrow keys, More) goes through the same `select`. A value choice builds no view: its
    // owner takes the value at once, as a field does.
    const [pressedTabId, selectPressed] = useHappierTabSelection(controlled.activeTabId, controlled.onSelectTab);
    const viewSwitch = controlled.role !== 'radiogroup';
    const props = viewSwitch ? { ...controlled, activeTabId: pressedTabId, onSelectTab: selectPressed } : controlled;
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    const pills = props.presentation === 'pills';
    const plain = props.presentation === 'plain';
    const filledPills = pills && props.pillLook === 'filled';
    const phonePills = useDeviceType() === 'phone' && filledPills;
    // A glass track (the project header over art) keeps the glass under its chosen segment (owner 11-11 #11).
    const glassThumb = props.glassTrack === true && !pills && !plain;
    const compact = pills || plain ? false : props.compact;
    const plainCompact = plain && props.plainDensity === 'compact';
    const plainLined = plain && props.plainDensity === 'lined';
    const iconGlyphPx = props.iconGlyphPx;
    const iconGlyphStyles = React.useMemo(() => {
        if (iconGlyphPx === undefined) return null;
        const step = compact ? 'compact' : 'default';
        return {
            surface: { paddingVertical: Math.max(0, (SEGMENT_LABEL_SLOT_PX[step] + SEGMENT_PADDING_VERTICAL_PX[step] * 2 - iconGlyphPx) / 2 - StyleSheet.hairlineWidth) },
            icon: { height: iconGlyphPx },
        };
    }, [compact, iconGlyphPx]);
    const disabled = props.disabled === true;
    const inTabOrder = React.useContext(HappierControlsInTabOrderContext);
    // A bar drawn in a read-only field (R4-2) shows its choice at full ink, announces read-only, and takes no press,
    // key or focus. Disabled keeps its own meaning and wins.
    const readOnly = useHappierFieldReadOnly() && !disabled;
    const valueChoice = props.role === 'radiogroup';
    const inherited = props.valueSource === 'inherited' && !pills && !plain;
    const hugsLabels = pills || plain || props.segmentSizing === 'content';
    // Equal segments (a view switch or a value choice) share the row evenly and draw the tight padding.
    const equalRow = !hugsLabels;
    // Icons replace labels only when the whole bar is iconic; a half-iconic row reads as broken.
    // Page tabs keep both: the glyph leads its label.
    // A bar of summaries keeps each name beside its glyph, above the value it summarizes.
    const summarized = !plain && !pills && props.tabs.some((tab) => tab.summary !== undefined);
    const [rowWidth, setRowWidth] = React.useState<number | null>(null);
    // The window stands in until the bar is measured, so a phone opens on its rows.
    const stacked = summarized && (rowWidth ?? Dimensions.get('window').width) < PAGE_LIST_METRICS.rowStackBelowWidthPx;
    // Every segmented bar slides one shared thumb to the choice (ui-craft: the indicator follows the
    // choice rather than cross-fading between separate highlights); pills have no track to slide in, and
    // stacked rows have no shared line to slide along.
    const slidingThumb = !pills && !stacked;
    const iconOnly = !plain && !summarized && props.iconPlacement !== 'leading' && props.tabs.length > 0 && props.tabs.every((tab) => tab.icon != null);
    const scrolls = props.overflow === 'scroll';
    // Under its label on a phone, a bar that hugs its labels fills the row in equal parts while they fit; it measures
    // them to know, and past the row it becomes the one field select, like every fitted choice.
    const fillsRow = React.useContext(HappierPageRowFieldLayoutContext)?.fillsRow === true
        && hugsLabels && !pills && !plain && !summarized && !scrolls;
    const overflow = props.overflow === 'scroll' ? undefined
        : props.overflow ?? (fillsRow ? { label: t('common.more') } : undefined);
    const TabsFrame: React.ElementType = scrolls ? SegmentedTabScroller : React.Fragment;
    const hasOverflow = overflow !== undefined;
    const preserveCounts = overflow?.preserveCounts;
    const overflowItems = overflow?.items;
    const overflowOrderedIds = overflow?.orderedIds;
    // The selected tab is never parked behind More: an explicit-overflow tab the route opened joins the
    // row after the others, and the fit keeps the selected tab's place (`keep`). A value choice needs
    // neither: it becomes one field select that shows its value.
    const promoted = React.useMemo(() => valueChoice || props.tabs.some((tab) => isHappierTabSelected(props.activeTabId, tab.id)) ? null
        : overflowItems?.find((tab) => isHappierTabSelected(props.activeTabId, tab.id)) ?? null, [overflowItems, props.activeTabId, props.tabs, valueChoice]);
    const rowTabs = React.useMemo(() => (promoted ? [...props.tabs, promoted] : props.tabs), [promoted, props.tabs]);
    const keep = valueChoice ? -1 : rowTabs.findIndex((tab) => isHappierTabSelected(props.activeTabId, tab.id));
    const hasOverflowActions = (overflow?.actions?.length ?? 0) > 0;
    const reserveMore = hasOverflowActions || overflowItems?.some((tab) => tab !== promoted) === true;
    const [measured, setMeasured] = React.useState<Readonly<Record<string, number>>>({});
    const recordMeasure = React.useCallback((key: string, event: LayoutChangeEvent) => {
        const width = event.nativeEvent.layout.width;
        setMeasured((current) => (current[key] === width ? current : { ...current, [key]: width }));
    }, []);
    // A scale of short steps (Codex's six effort tiers) stays one row while its labels fit, even when
    // the widest would not fit an equal share: each segment then takes its own label's width.
    const availableForSegments = rowWidth === null ? null : rowWidth - (plain ? 0 : SEGMENT_TRACK_PADDING_PX * 2);
    const labelWidths = rowTabs.map((tab) => measured[`l:${tab.id}`]);
    const labelSized = props.segmentSizing === 'equal-or-label' && availableForSegments !== null
        && labelWidths.every((width) => width !== undefined)
        && Math.max(...(labelWidths as number[])) * labelWidths.length > availableForSegments;
    // The measured copies draw the roomy padding; an equal part draws the tight one.
    const equalTrimPx = 2 * (HAPPIER_SEGMENTED_METRICS.segmentPaddingHorizontalPx - HAPPIER_SEGMENTED_METRICS.segmentPaddingTightPx);
    const drawnWidths = rowTabs.map((tab) => measured[`i:${tab.id}`]);
    const fillsEqual = fillsRow && availableForSegments !== null && drawnWidths.every((width) => width !== undefined)
        && (iconOnly || (Math.max(...(drawnWidths as number[])) - equalTrimPx) * drawnWidths.length <= availableForSegments);
    const contentSized = hugsLabels && !fillsEqual;
    const resolvedFit = React.useMemo(() => {
        if (!hasOverflow) return null;
        const complete = rowTabs.every((tab) => measured[`i:${tab.id}`] !== undefined && measured[`l:${tab.id}`] !== undefined
            && (!tab.count || measured[`b:${tab.id}`] !== undefined))
            && measured.more !== undefined;
        if (!complete || rowWidth === null) return null;
        // An equal-width row gives every segment the same share, so it fits only while its widest segment does: summing
        // natural widths kept a count that then cut the selected name ("Needs you 15…").
        const segmentWidths = (widths: readonly number[]) => fillsEqual ? widths.map((width) => width - equalTrimPx)
            : equalRow && !labelSized ? widths.map(() => Math.max(...widths)) : widths;
        return resolveSegmentedTabFit({
            // The track's own padding is not room for segments: counting it let a row that "fit" squeeze
            // every label ("Overvi…") instead of dropping the glyphs first.
            available: availableForSegments ?? rowWidth,
            withIcons: segmentWidths(rowTabs.map((tab) => measured[`i:${tab.id}`] ?? 0)),
            labelsOnly: segmentWidths(rowTabs.map((tab) => measured[`l:${tab.id}`] ?? 0)),
            // A needs-you count is part of its name (it is why the person opens that tab); only quiet counts give way.
            labelsWithoutCounts: segmentWidths(rowTabs.map((tab) => (tab.countTone ? undefined : measured[`b:${tab.id}`]) ?? measured[`l:${tab.id}`] ?? 0)),
            gap: plain ? HAPPIER_SEGMENTED_METRICS.plain.gapPx : 0,
            more: measured.more ?? 0,
            reserveMore,
            preserveCounts,
            keep: keep >= 0 ? keep : null,
        });
    }, [availableForSegments, equalRow, equalTrimPx, fillsEqual, hasOverflow, keep, labelSized, measured, plain, preserveCounts, reserveMore, rowTabs, rowWidth]);
    // A tab set that changes (a count arriving) is measured again; until then the last resolved fit stands,
    // never a row that paints every tab squeezed. Before the first fit the row is laid out but not painted.
    const lastFit = React.useRef<SegmentedTabFit | null>(null);
    if (resolvedFit) lastFit.current = resolvedFit;
    const settledFit = resolvedFit ?? lastFit.current;
    const awaitingFit = hasOverflow && settledFit === null;
    const fit: SegmentedTabFit = hasOverflow && settledFit ? settledFit : { icons: true, counts: true, visibleCount: rowTabs.length };
    const showIcons = plain && fit.icons;
    const glyphOnly = plain && resolveHappierTabGlyphOnly({ labels: props.labels, tabs: props.tabs });
    // The selected tab past the fitting tabs is drawn after them, even on a last fit still standing while a
    // changed tab set is measured.
    const keptPastFit = hasOverflow && keep >= fit.visibleCount;
    const visibleTabs = React.useMemo(() => {
        if (!hasOverflow) return props.tabs;
        const lead = rowTabs.slice(0, fit.visibleCount);
        return keptPastFit ? [...lead, rowTabs[keep]!] : lead;
    }, [fit.visibleCount, hasOverflow, keep, keptPastFit, props.tabs, rowTabs]);
    const hiddenTabs = React.useMemo(() => {
        if (!hasOverflow) return [];
        const visibleIds = new Set(visibleTabs.map(tab => tab.id));
        const suffix = rowTabs.filter(tab => !visibleIds.has(tab.id));
        if (!overflowItems?.length && !overflowOrderedIds) return suffix;
        const byId = new Map(suffix.map(tab => [tab.id, tab]));
        for (const tab of overflowItems ?? []) {
            if (!visibleIds.has(tab.id) && !byId.has(tab.id)) byId.set(tab.id, tab);
        }
        const ordered: SegmentedTab<T>[] = [];
        for (const id of overflowOrderedIds ?? []) {
            const tab = byId.get(id);
            if (tab) {
                ordered.push(tab);
                byId.delete(id);
            }
        }
        return [...ordered, ...byId.values()];
    }, [hasOverflow, overflowItems, overflowOrderedIds, rowTabs, visibleTabs]);
    // A value choice must always show its value, so it never parks options behind More.
    const asSelect = valueChoice && overflow != null && hiddenTabs.length > 0;
    // The segment is drawn at its design height under every pointer; its hit area (the shared owner's) reaches
    // the target through the track padding it owns. Neither axis is free beyond that: segments are flush
    // siblings, so nothing reaches sideways, and the control above and below this bar sits ~13px away (a model
    // card's control list), so claiming more than the padding would overlap its neighbour's target.
    // The dense default meets the WCAG 2.2 pointer floor (24); a finger gets the platform target where the
    // padding allows.

    // RN Web's Pressable hands `focused` to its own style callback only, and the ring belongs on the
    // drawn surface — around the frame it would outline a box the user cannot see.
    const [focusedTabId, setFocusedTabId] = React.useState<T | null>(null);
    const [hoveredPillId, setHoveredPillId] = React.useState<T | null>(null);
    const surfaceStateFor = (tab: SegmentedTab<T> | undefined) => {
        const active = tab !== undefined && isHappierTabSelected(props.activeTabId, tab.id);
        return resolveThemeSurfaceState('tab-bar', {
            disabled: disabled || tab?.disabled === true, selected: active,
        });
    };
    const [tabRects, setTabRects] = React.useState<Readonly<Record<string, TabRect>>>({});
    const [tabRefs] = React.useState(() => ({ current: new Map<T, React.ElementRef<typeof Pressable> | null>() }));

    const recordTabRect = React.useCallback((tabId: string, { x, width }: TabRect) => {
        setTabRects((current) => {
            const existing = current[tabId];
            if (existing && existing.x === x && existing.width === width) return current;
            return { ...current, [tabId]: { x, width } };
        });
    }, []);

    // On web a View reports layout only when its own size changes. A tab that arrives, grows or leaves before the
    // chosen one moves it without a report, so its place is read again whenever the row or a measured tab changed.
    const [tabPlaces] = React.useState(() => new Map<string, unknown>());
    const rowSignature = visibleTabs.map((tab) => tab.id).join('\u0000');
    React.useLayoutEffect(() => {
        const activeTabId = props.activeTabId;
        const node = Platform.OS === 'web' && activeTabId !== null && tabRects[activeTabId] ? tabPlaces.get(activeTabId) : null;
        if (activeTabId === null || typeof HTMLElement === 'undefined' || !(node instanceof HTMLElement)) return;
        const row = node.parentElement;
        // A hidden pane has no boxes; the last known place stays until it is shown again.
        if (!row || node.offsetWidth === 0) return;
        const x = node.offsetParent === row ? node.offsetLeft : node.offsetLeft - row.offsetLeft;
        recordTabRect(activeTabId, { x, width: node.offsetWidth });
    }, [props.activeTabId, recordTabRect, rowSignature, tabPlaces, tabRects]);

    const activeRect = props.activeTabId === null ? null : tabRects[props.activeTabId] ?? null;
    // Roving tabindex: the active segment takes focus; when the value names no enabled segment (a
    // custom value, or a choice that cannot apply now) the first enabled one does, so the group
    // never drops out of the tab order.
    const activeEnabledIndex = visibleTabs.findIndex((tab) => tab.disabled !== true && isHappierTabSelected(props.activeTabId, tab.id));
    const focusableIndex = activeEnabledIndex >= 0 ? activeEnabledIndex : visibleTabs.findIndex((tab) => tab.disabled !== true);
    const activateTabAt = React.useCallback((index: number, focus: boolean) => {
        if (props.disabled === true || readOnly) return;
        const tab = visibleTabs[index];
        if (!tab || tab.disabled === true) return;
        props.onSelectTab(tab.id);
        if (focus) tabRefs.current.get(tab.id)?.focus?.();
    }, [props, readOnly, visibleTabs]);
    const handleTabKeyDown = React.useCallback((tabIndex: number, event: any) => {
        if (Platform.OS !== 'web') return;
        if (props.disabled === true || readOnly) return;
        const key = event?.nativeEvent?.key ?? event?.key;
        const nextIndex = resolveHappierTabKeySelection({
            tabs: visibleTabs,
            currentIndex: tabIndex,
            key,
            rtl: I18nManager.isRTL,
            orientation: stacked ? 'vertical' : 'horizontal',
        });
        if (nextIndex === null || visibleTabs.length === 0) return;
        event?.preventDefault?.();
        activateTabAt(nextIndex, nextIndex !== tabIndex);
    }, [activateTabAt, props.disabled, readOnly, stacked, visibleTabs]);

    return (
        <View
            style={[styles.container, contentSized && !overflow && !phonePills ? styles.containerContent : null]}
            onLayout={overflow || summarized ? (event) => {
                const width = event.nativeEvent.layout.width;
                setRowWidth((current) => (current === width ? current : width));
            } : undefined}
        >
            {overflow ? (
                // The tabs' natural widths, with and without glyphs, measured off-screen so the visible
                // row can decide what fits without first drawing a row that does not.
                // The clip keeps those copies out of the page's scrollable width (a bar near a column's edge
                // otherwise let the whole pane scroll sideways).
                <View style={styles.measureClip} pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                <View style={styles.measureLayer}>
                    {rowTabs.map((tab) => {
                        // The selected tab draws its label in the active weight, which is wider: measured
                        // regular, the row that "fits" would cut the selected name short ("Overvi…").
                        const active = isHappierTabSelected(props.activeTabId, tab.id);
                        return (
                            <React.Fragment key={tab.id}>
                                <View onLayout={(event) => recordMeasure(`i:${tab.id}`, event)}>
                                    <PlainTabCaption surfaceState={surfaceStateFor(tab)} tab={tab} icon active={active} measuring segmented={!plain} compact={compact} plainCompact={plainCompact} plainLined={plainLined} tight={equalRow} />
                                </View>
                                <View onLayout={(event) => recordMeasure(`l:${tab.id}`, event)}>
                                    <PlainTabCaption surfaceState={surfaceStateFor(tab)} tab={tab} icon={false} active={active} measuring segmented={!plain} compact={compact} plainCompact={plainCompact} plainLined={plainLined} tight={equalRow} />
                                </View>
                                {tab.count ? (
                                    <View onLayout={(event) => recordMeasure(`b:${tab.id}`, event)}>
                                        <PlainTabCaption surfaceState={surfaceStateFor(tab)} tab={tab} icon={false} count={false} active={active} measuring segmented={!plain} compact={compact} plainCompact={plainCompact} plainLined={plainLined} tight={equalRow} />
                                    </View>
                                ) : null}
                            </React.Fragment>
                        );
                    })}
                    <View onLayout={(event) => recordMeasure('more', event)}>
                        <PlainTabCaption tab={{ id: OVERFLOW_KEY, label: overflow.label }} icon={false} active={false} measuring more />
                    </View>
                </View>
                </View>
            ) : null}
            {asSelect ? (
                <SegmentedValueSelect
                    tabs={overflow?.items?.length ? [...visibleTabs, ...hiddenTabs] : props.tabs}
                    activeTabId={props.activeTabId}
                    onSelectTab={props.onSelectTab}
                    disabled={disabled}
                    accessibilityLabel={props.accessibilityLabel}
                    testID={props.testIDPrefix ? `${props.testIDPrefix}:select` : undefined}
                />
            ) : (
            <SegmentedTrackGlass glass={props.glassTrack} contentSized={contentSized} compact={compact === true}>
            <View
                {...{ dataSet: themeSurfaceDataSet('tab-bar', 'root', 'default') }}
                style={[
                    styles.inner,
                    compact ? styles.innerCompact : null,
                    contentSized ? styles.innerContent : null,
                    pills ? styles.innerPills : null,
                    phonePills ? styles.filledPillTrackPhone : null,
                    plain ? styles.innerPlain : null,
                    contentSized && props.trackAlign === 'end' ? styles.innerContentEnd : null,
                    // The track is a recess under the chosen segment. A containing panel's control fill (the default
                    // translucent colour) would lift it to or above the segment in dark, so it keeps its own colour.
                    !pills && !plain ? { backgroundColor: paintColor(theme.colors.segmentedControl.trackBackground, theme.colors.segmentedControl.trackBackground) } : null,
                    disabled ? styles.innerDisabled : null,
                    awaitingFit ? styles.innerAwaitingFit : null,
                    themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'root' } : undefined),
                ]}
            >
                <TabsFrame {...(scrolls ? { selected: activeRect } : null)}>
                <SegmentedTabRow
                    role={valueChoice ? 'radiogroup' : 'tablist'}
                    readOnly={readOnly}
                    accessibilityLabel={props.accessibilityLabel}
                    vertical={stacked}
                    style={[
                        styles.tabRow,
                        stacked ? styles.tabRowStacked : null,
                        contentSized ? styles.tabRowContent : null,
                        plain ? styles.tabRowPlain : null,
                        plainCompact ? styles.tabRowPlainCompact : null,
                        plainLined ? styles.tabRowPlainLined : null,
                        pills ? styles.tabRowPills : null,
                        pills && props.trackAlign === 'center' ? styles.tabRowPillsCentered : null,
                        filledPills ? styles.filledPillRow : null,
                        phonePills ? styles.filledPillRowPhone : null,
                        scrolls ? styles.tabRowScrolled : null,
                    ]}
                >
                {slidingThumb && !plainLined && activeRect ? (
                    <SlidingThumb
                        rect={activeRect}
                        tabId={String(props.activeTabId)}
                        compact={compact === true}
                        plain={plain}
                        outlined={inherited}
                        glass={glassThumb}
                        themeSurface={{ surface: 'tab-bar', part: 'tab', state: surfaceStateFor(visibleTabs.find(tab => isHappierTabSelected(props.activeTabId, tab.id))) }}
                        testID={props.testIDPrefix ? `${props.testIDPrefix}:thumb` : undefined}
                    />
                ) : null}
                {visibleTabs.map((tab, tabIndex) => {
                    const active = isHappierTabSelected(props.activeTabId, tab.id);
                    const tabDisabled = disabled || tab.disabled === true;
                    const surfaceState = surfaceStateFor(tab);
                    const activeGradient = active && !pills && !plain && !inherited && !glassThumb
                        ? happierMaterialGradient(theme.colors.segmentedControl.activeGradient, color => paintColor(color, undefined, 'solidControl')) : null;
                    // Until the chosen segment is measured it paints itself, so the selection is visible on
                    // the first frame; the thumb then mounts at that rect and takes the surface over.
                    const showOwnActiveSurface = active && (!slidingThumb || activeRect === null);
                    const baseName = [tab.label, tab.summary?.value, tab.summary?.qualifier, tab.count, tab.shortcut, tab.badge].filter(Boolean).join(' ');
                    const tabName = active && inherited ? `${baseName}, ${t('capabilities.detail.inheritedValue')}` : baseName;
                    const unavailableReason = tab.disabled === true ? tab.unavailableReason : undefined;
                    const pointerTitle = iconOnly || glyphOnly ? tab.label : !fit.counts && tab.count ? baseName : undefined;
                    const webKeyDownProps = Platform.OS === 'web'
                        ? ({ onKeyDown: (event: any) => handleTabKeyDown(tabIndex, event) } as Record<string, unknown>)
                        : {};
                    const tabNode = (
                        <SegmentedTabPressable
                            key={tab.id}
                            ref={(node) => {
                                if (node) tabRefs.current.set(tab.id, node);
                                else tabRefs.current.delete(tab.id);
                                if (!props.wrapTab) tabPlaces.set(tab.id, node);
                                // React Native Web filters title props before rendering the host press target.
                                if (Platform.OS === 'web' && typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
                                    if (pointerTitle === undefined) node.removeAttribute('title');
                                    else node.title = pointerTitle;
                                }
                            }}
                            testID={tab.testID ?? (props.testIDPrefix ? `${props.testIDPrefix}:${tab.id}` : undefined)}
                            preserveFocusOnPress={props.preserveFocusOnPress}
                            disabled={tabDisabled}
                            onPress={readOnly ? undefined : () => {
                                if (tabDisabled) return;
                                props.onSelectTab(tab.id);
                            }}
                            {...(props.onTabContextMenu && !tabDisabled && !readOnly ? {
                                onLongPress: () => props.onTabContextMenu?.(tab.id, tabRefs.current.get(tab.id) ?? null),
                                // React Native Web forwards the DOM event; the browser's own menu yields to the owner's.
                                onContextMenu: (event: Readonly<{ preventDefault?: () => void }>) => {
                                    event.preventDefault?.();
                                    props.onTabContextMenu?.(tab.id, tabRefs.current.get(tab.id) ?? null);
                                },
                            } as object : {})}
                            // The ring is for keyboard focus only; a click on a segment focuses it too.
                            onFocus={(event) => setFocusedTabId(isHappierFocusVisible(event?.target) ? tab.id : null)}
                            onBlur={() => setFocusedTabId((current) => (current === tab.id ? null : current))}
                            {...(filledPills ? {
                                onHoverIn: () => setHoveredPillId(tab.id),
                                onHoverOut: () => setHoveredPillId((current) => (current === tab.id ? null : current)),
                            } : {})}
                            {...webKeyDownProps}
                            onLayout={(slidingThumb || props.onTabLayout) && !props.wrapTab ? (event) => {
                                if (slidingThumb) recordTabRect(tab.id, event.nativeEvent.layout);
                                props.onTabLayout?.(tab.id, event.nativeEvent.layout);
                            } : undefined}
                            style={[
                                styles.tabFrame,
                                contentSized ? styles.tabFrameContent : null,
                                phonePills ? styles.filledPillFramePhone : null,
                                labelSized ? styles.tabFrameLabel : null,
                                stacked ? styles.tabFrameStacked : null,
                                HAPPIER_FOCUS_RING_DELEGATED_STYLE,
                                readOnly && Platform.OS === 'web' ? HAPPIER_READ_ONLY_WEB_CURSOR_STYLE : null,
                            ]}
                            accessibilityRole={valueChoice ? 'radio' : 'tab'}
                            accessibilityLabel={[tabName, unavailableReason ?? tab.description].filter(Boolean).join(', ')}
                            accessibilityState={valueChoice
                                ? { checked: active, disabled: tabDisabled }
                                : { selected: active, disabled: tabDisabled }}
                            {...(valueChoice ? { 'aria-checked': active } : { 'aria-selected': active })}
                            aria-disabled={tabDisabled || undefined}
                            tabIndex={Platform.OS === 'web' ? (disabled || readOnly || !inTabOrder || tabIndex !== focusableIndex ? -1 : 0) : undefined}
                        >
                            <View
                                {...{ dataSet: themeSurfaceDataSet('tab-bar', 'tab', surfaceState) }}
                                style={[
                                    styles.tabSurface,
                                    compact ? styles.tabSurfaceCompact : null,
                                    iconOnly ? (compact ? styles.tabSurfaceIconCompact : styles.tabSurfaceIcon) : null,
                                    iconOnly ? iconGlyphStyles?.surface ?? null : null,
                                    contentSized ? (iconOnly ? styles.tabSurfaceIconContent : styles.tabSurfaceContent) : null,
                                    // A segment that shares the row (equal or label-sized) keeps the tight padding the shared
                                    // segmented choice draws when it stretches, so a cut-short name never meets its neighbour.
                                    labelSized || (!contentSized && !iconOnly) ? styles.tabSurfaceTight : null,
                                    summarized ? styles.tabSurfaceSummary : null,
                                    showOwnActiveSurface && !pills && !plain ? (inherited ? styles.thumbOutlined : styles.tabActive) : null,
                                    showOwnActiveSurface && !pills && !plain && !inherited && !glassThumb ? resolveThemeControlRimStyle(theme) : null,
                                    plain ? styles.plainSurface : null,
                                    plainCompact ? styles.plainSurfaceCompact : null,
                                    plainLined ? styles.plainSurfaceLined : null,
                                    plainLined && active ? styles.plainActiveLined : null,
                                    plain && !plainLined && showOwnActiveSurface ? styles.plainActive : null,
                                    pills ? styles.pillSurface : null,
                                    filledPills ? styles.filledPill : null,
                                    phonePills ? styles.filledPillPhone : null,
                                    filledPills && hoveredPillId === tab.id && !tabDisabled ? styles.filledPillHovered : null,
                                    pills && active ? styles.pillActive : null,
                                    showOwnActiveSurface && !pills && !plainLined && !inherited ? { backgroundColor: glassThumb ? theme.colors.surface.selectedFocused : paintColor(plain ? theme.colors.surface.selected : theme.colors.segmentedControl.activeBackground, undefined, plain ? undefined : 'solidControl') } : null,
                                    happierFocusRingStyle({ visible: !tabDisabled && focusedTabId === tab.id, color: theme.colors.border.focus }),
                                    !disabled && tab.disabled === true ? styles.tabDisabled : null,
                                    Platform.OS === 'web' && showOwnActiveSurface ? combinedWebGradientStyle(activeGradient, null, true) : null,
                                    themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'tab', state: surfaceState } : undefined),
                                ]}
                            >
                                {Platform.OS !== 'web' && showOwnActiveSurface && !pills && !plain && !inherited && !glassThumb ? (
                                    <GradientSurface
                                        themeSurface={{ surface: 'tab-bar', part: 'tab', state: surfaceState }}
                                        fallbackColor={paintColor(theme.colors.segmentedControl.activeBackground, undefined, 'solidControl')}
                                        gradient={activeGradient}
                                        borderRadius={HAPPIER_SEGMENTED_METRICS.segmentRadiusPx[compact ? 'compact' : 'default']}
                                        style={StyleSheet.absoluteFill}
                                    />
                                ) : null}
                                {plain ? (
                                    <PlainTabCaption surfaceState={surfaceStateFor(tab)} tab={tab} icon={showIcons} count={fit.counts || tab.countTone !== undefined} active={active} label={!glyphOnly} plainCompact={plainCompact} plainLined={plainLined} />
                                ) : summarized ? (
                                    <View style={[styles.summaryCaption, stacked ? styles.summaryCaptionStacked : null]}>
                                        <View style={[styles.tabCaption, stacked ? styles.summaryNameColumn : null]}>
                                            {tab.icon ? <View {...{ dataSet: themeSurfaceDataSet('tab-bar', 'icon', surfaceState) }}
                                                style={styles.summaryIcon}>{chosenTabIcon(tab.icon, active, theme)}</View> : null}
                                            <Text variant="meta" numberOfLines={1}
                                                style={[styles.summaryName, active ? styles.summaryNameActive : null]}>{tab.label}</Text>
                                        </View>
                                        {tab.summary ? (
                                            // Real values ("This device's speech") outgrow a third of the row: the value keeps two
                                            // lines and the qualifier sits under it, so neither ellipsizes the other.
                                            <View style={stacked ? styles.summaryValueColumn : styles.summaryCaption}>
                                                <Text variant="label" numberOfLines={2} ellipsizeMode="tail" style={styles.summaryValue}>
                                                    {tab.summary.value}
                                                </Text>
                                                {tab.summary.qualifier ? (
                                                    <Text variant="micro" style={styles.summaryQualifier}>
                                                        {tab.summary.qualifier}
                                                    </Text>
                                                ) : null}
                                            </View>
                                        ) : null}
                                    </View>
                                ) : iconOnly ? (
                                    <View {...{ dataSet: themeSurfaceDataSet('tab-bar', 'icon', surfaceState) }}
                                        style={[styles.tabIcon, iconGlyphStyles?.icon ?? null, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'icon', state: surfaceState } : undefined)]}>{chosenTabIcon(tab.icon, active, theme)}</View>
                                ) : (
                                    <View style={styles.tabCaption}>
                                    {/* A mark that identifies one option (a dashboard's owner) leads its label. */}
                                    {/* In a bar that fits itself, glyphs drop first when the names don't fit with them. */}
                                    {tab.icon && (!overflow || fit.icons) ? <View {...{ dataSet: themeSurfaceDataSet('tab-bar', 'icon', surfaceState) }}
                                        style={[styles.tabIcon, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'icon', state: surfaceState } : undefined)]}>{chosenTabIcon(tab.icon, active, theme)}</View> : null}
                                    <Text
                                        {...{ dataSet: themeSurfaceDataSet('tab-bar', 'label', surfaceState) }}
                                        // Value choices keep their full names visible when the row
                                        // stacks into a narrow slot; view tabs remain single-line.
                                        numberOfLines={valueChoice ? undefined : 1}
                                        ellipsizeMode="tail"
                                        style={[
                                            styles.tabLabel,
                                            compact ? styles.tabLabelCompact : null,
                                            plainCompact ? styles.plainLabelCompact : null,
                                            props.labelSize === 'field' ? styles.tabLabelField : null,
                                            pills ? styles.pillLabel : null,
                                            active ? styles.tabLabelActive : null,
                                            filledPills ? styles.filledPillLabel : null,
                                            phonePills ? styles.filledPillLabelPhone : null,
                                            pills && active ? styles.pillLabelActive : null,
                                            active && inherited ? styles.tabLabelInherited : null,
                                            active ? props.activeLabelStyle : null,
                                            themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'label', state: surfaceState } : undefined),
                                        ]}
                                    >
                                        {tab.label}
                                        {tab.count && (fit.counts || tab.countTone !== undefined) ? <TabCount tab={tab} onInk={pills && active} /> : null}
                                    </Text>
                                    {tab.shortcut ? <KeyCombinationHint label={tab.shortcut} /> : null}
                                    {tab.badge ? <View style={styles.tabBadge}><StatusPill variant="info" hideDot label={tab.badge} /></View> : null}
                                    </View>
                                )}
                            </View>
                        </SegmentedTabPressable>
                    );
                    // A wrapped tab is measured at its wrapper, the item that sits in the row, so the thumb lands on it.
                    return props.wrapTab ? (
                        <View key={tab.id} ref={(node) => { tabPlaces.set(tab.id, node); }} onLayout={slidingThumb || props.onTabLayout ? (event) => {
                            if (slidingThumb) recordTabRect(tab.id, event.nativeEvent.layout);
                            props.onTabLayout?.(tab.id, event.nativeEvent.layout);
                        } : undefined}>
                            {props.wrapTab(tab.id, tabNode)}
                        </View>
                    ) : tabNode;
                })}
                </SegmentedTabRow>
                </TabsFrame>
                {overflow && (hiddenTabs.length > 0 || hasOverflowActions) ? (
                    <SegmentedTabOverflowMore
                        label={overflow.label}
                        testID={overflow.testID ?? (props.testIDPrefix ? `${props.testIDPrefix}:more` : undefined)}
                        tabs={hiddenTabs}
                        disabled={disabled}
                        actions={overflow.actions}
                        onSelectTab={props.onSelectTab}
                    />
                ) : null}
            </View>
            </SegmentedTrackGlass>
            )}
        </View>
    );
}

/**
 * The tabs keep one semantic row whether or not fit measurement is enabled. More stands beside it,
 * so enabling overflow never replaces the mounted tabs or puts the menu inside their tablist.
 */
function SegmentedTabRow(props: Readonly<{
    role: 'tablist' | 'radiogroup';
    accessibilityLabel?: string;
    readOnly: boolean;
    vertical: boolean;
    style: React.ComponentProps<typeof View>['style'];
    children: React.ReactNode;
}>) {
    return (
        <View style={props.style} accessibilityRole={props.role} accessibilityLabel={props.accessibilityLabel}
            {...(props.readOnly ? ({ 'aria-readonly': true } as Record<string, unknown>) : {})}
            {...(props.vertical ? ({ 'aria-orientation': 'vertical' } as Record<string, unknown>) : {})}>
            {props.children}
        </View>
    );
}

/**
 * The track's own sideways scroller. The selected tab stays in view however it was chosen (a press, the route, the
 * keyboard); the first reveal lands instantly. The shared edge mask marks the ends that hide more tabs.
 */
function SegmentedTabScroller(props: Readonly<{ selected: TabRect | null; children: React.ReactNode }>) {
    const { selected } = props;
    const reduced = useMotionPreferences().level === 'minimal';
    const scrollRef = React.useRef<ScrollView>(null);
    const viewport = React.useRef({ x: 0, width: 0 });
    const contentWidth = React.useRef(Number.POSITIVE_INFINITY);
    const settled = React.useRef(false);
    const mask = useHorizontalScrollEdgeMask({ fadePx: SEGMENT_REVEAL_INSET_PX, style: stylesheet.tabScroller });
    const attachScroller = React.useCallback((node: ScrollView | null) => {
        if (node && node !== scrollRef.current) {
            // The native mask seats a new ScrollView when overflow first becomes measurable.
            // Reveal from the new view's origin instead of reusing the old view's offset.
            viewport.current = { x: 0, width: 0 };
            settled.current = false;
        }
        scrollRef.current = node;
    }, []);
    const reveal = React.useCallback(() => {
        if (!selected || viewport.current.width <= 0) return;
        const x = resolveHappierCollectionSpaceStripRevealX(selected, viewport.current, {
            edgeInsetPx: SEGMENT_REVEAL_INSET_PX,
            contentWidth: contentWidth.current,
        });
        if (x !== null) {
            scrollRef.current?.scrollTo({ x, animated: settled.current && !reduced });
            viewport.current = { ...viewport.current, x };
        }
        settled.current = true;
    }, [reduced, selected]);
    React.useEffect(reveal, [reveal]);
    return mask.wrapScroller(
        <ScrollView
            ref={attachScroller}
            horizontal
            showsHorizontalScrollIndicator={false}
            style={mask.scrollerStyle}
            scrollEventThrottle={32}
            onScroll={(event) => {
                viewport.current = { ...viewport.current, x: event.nativeEvent.contentOffset.x };
                mask.onScroll(event);
            }}
            onLayout={(event) => {
                viewport.current = { ...viewport.current, width: event.nativeEvent.layout.width };
                mask.onViewportLayout(event);
                reveal();
            }}
            onContentSizeChange={(width, height) => {
                contentWidth.current = width;
                mask.onContentSizeChange(width, height);
            }}
        >
            {props.children}
        </ScrollView>
    );
}

/**
 * A bar over atmosphere art seats its track on the floating glass, the Look chip's material (lab `at-chip`), so its
 * labels read through blur rather than over the art. Only a bar that asks for it is wrapped, and its wrapper stays
 * mounted with no coat while the art is away, so the tabs never remount when the art arrives.
 */
function SegmentedTrackGlass(props: Readonly<{ glass: boolean | undefined; contentSized: boolean; compact: boolean; children: React.ReactNode }>) {
    if (props.glass === undefined) return <>{props.children}</>;
    return (
        <GlassSurface surfaceGroup="floating" noCoat={!props.glass}
            style={[stylesheet.glassTrack, props.compact ? stylesheet.innerCompact : null, props.contentSized ? stylesheet.innerContent : null]}>
            {props.children}
        </GlassSurface>
    );
}

/**
 * A value choice too wide for its row, or with more choices than one segmented control holds
 * (`resolveHappierChoiceControl`): the page's bordered field select over the same options.
 */
export function SegmentedValueSelect<T extends string>(props: Readonly<{
    tabs: ReadonlyArray<SegmentedTab<T>>;
    activeTabId: T | null;
    onSelectTab: (tabId: T) => void;
    disabled: boolean;
    accessibilityLabel?: string;
    testID?: string;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const [focusVisible, setFocusVisible] = React.useState(false);
    // In a read-only field (R4-2) the box shows the choice without its caret (the field box's) and does not open.
    const readOnly = useHappierFieldReadOnly() && !props.disabled;
    const field = React.useMemo(() => resolveFieldBoxColors(theme, 'idle'), [theme]);
    const items = React.useMemo(() => props.tabs.map((tab) => ({
        id: tab.id,
        title: tab.label,
        subtitle: tab.unavailableReason,
        checked: isHappierTabSelected(props.activeTabId, tab.id),
        disabled: tab.disabled === true,
        testID: props.testID ? `${props.testID}:${tab.id}` : undefined,
    })), [props.activeTabId, props.tabs, props.testID]);
    const activeTab = props.tabs.find((tab) => isHappierTabSelected(props.activeTabId, tab.id)) ?? null;
    const name = [props.accessibilityLabel, activeTab?.label].filter(Boolean).join(', ');
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={items}
            selectedId={activeTab?.id ?? null}
            onSelect={(id) => { setOpen(false); props.onSelectTab(id as T); }}
            placement="bottom"
            // A value select also sits inside floating surfaces (the engine popover's selected model card): a
            // screen-local host paints its menu under that surface, so it opens at body level, which still
            // stacks above a dialog it was opened from.
            popoverPortalWebTarget="body"
            trigger={({ toggle }) => (
                <Pressable
                    testID={props.testID}
                    disabled={props.disabled}
                    onPress={readOnly ? undefined : toggle}
                    onFocus={(event) => setFocusVisible(isHappierFocusVisible(event?.target))}
                    onBlur={() => setFocusVisible(false)}
                    style={[HAPPIER_FOCUS_RING_DELEGATED_STYLE, props.disabled ? stylesheet.innerDisabled : null,
                        readOnly && Platform.OS === 'web' ? HAPPIER_READ_ONLY_WEB_CURSOR_STYLE : null]}
                    accessibilityRole="button"
                    accessibilityLabel={name || undefined}
                    accessibilityState={{ expanded: open, disabled: props.disabled }}
                    {...(readOnly ? ({ 'aria-readonly': true, focusable: false, tabIndex: -1 } as Record<string, unknown>)
                        : Platform.OS === 'web' ? ({ 'aria-haspopup': 'listbox', 'aria-expanded': open } as Record<string, unknown>) : {})}
                >
                    <View style={happierFocusRingStyle({ visible: focusVisible, color: theme.colors.border.focus })}>
                        {renderDropdownItemTriggerRightElement({
                            detail: activeTab?.label ?? null,
                            open,
                            detailColor: theme.colors.text.primary,
                            chevronColor: theme.colors.text.secondary,
                            field,
                            fieldSpan: 'row',
                        })}
                    </View>
                </Pressable>
            )}
        />
    );
}

/** The key under which the More trigger's own box is laid out for the sliding selection. */
const OVERFLOW_KEY = '\u0000more';

/** A page tab's caption: its glyph (when the row has room), label and quiet count. */
function countToneStyle(tone: 'danger' | 'warning') {
    return tone === 'danger' ? stylesheet.tabCountDanger : stylesheet.tabCountWarning;
}

/** A tab's count after its label: quiet, or the needs-you count alone in its tone (`countTone`; owner: "N", no dot). */
function TabCount(props: Readonly<{ tab: Pick<SegmentedTab, 'count' | 'countTone'>; onInk?: boolean }>) {
    const styles = stylesheet;
    return props.tab.countTone
        ? <Text style={[styles.tabCount, countToneStyle(props.tab.countTone)]}>{` ${props.tab.count}`}</Text>
        : <Text style={[styles.tabCount, props.onInk ? styles.pillCountActive : null]}>{` ${props.tab.count}`}</Text>;
}

/**
 * A chosen segment's glyph takes the ink of its chosen label, so the pair steps up together. A glyph the caller
 * drew in the quiet ink (the default) follows; one in a deliberate tone (a danger mark, an identity mark) keeps it.
 */
function chosenTabIcon(icon: React.ReactNode, active: boolean, theme: Theme): React.ReactNode {
    if (!active || !React.isValidElement<{ color?: string }>(icon) || icon.type !== Icon) return icon;
    const quiet = tabBarLabelPaint(theme, false).color;
    const given = icon.props.color;
    return given === undefined || given === quiet ? React.cloneElement(icon, { color: tabBarLabelPaint(theme, true).color }) : icon;
}

function PlainTabCaption(props: Readonly<{
    tab: Pick<SegmentedTab, 'label' | 'icon' | 'count' | 'id' | 'countTone'> & Partial<Pick<SegmentedTab, 'badge' | 'shortcut'>>;
    icon: boolean;
    surfaceState?: Extract<SurfaceAddress, { surface: 'tab-bar' }>['state'];
    active: boolean;
    /** The words are drawn (false: the glyph stands alone for a tab that is not chosen). */
    label?: boolean;
    /** The quiet count is drawn (false: the row had no room for it; it stays in the accessible name). */
    count?: boolean;
    /** Off-screen measuring copy: drawn with the surface's own padding so widths match. */
    measuring?: boolean;
    /** Measure as a content-sized segment on the track (its padding and label), not a plain page tab. */
    segmented?: boolean;
    /** Measure at the compact label size the row draws: measured larger, a compact row that fits reads as too wide. */
    compact?: boolean;
    /** A compact plain row's words, measured at the size they draw. */
    plainCompact?: boolean;
    plainLined?: boolean;
    /** Measure at the tight padding: a track that spreads its segments never needs the roomy one. */
    tight?: boolean;
    more?: boolean;
    /** The worst needs-you tone among the tabs More holds (a failure outranks a wait). */
    moreTone?: SegmentedTab['countTone'];
}>) {
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const surfaceState = props.surfaceState ?? 'default';
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const caption = (
        <View style={[styles.tabCaption, styles.plainCaption]}>
            {props.icon && props.tab.icon ? <View
                {...{ dataSet: themeSurfaceDataSet('tab-bar', 'icon', surfaceState) }}
                style={[styles.tabIcon, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'icon', state: surfaceState } : undefined)]}>{chosenTabIcon(props.tab.icon, props.active, theme)}</View> : null}
            {/* More's glyph carries the tab dot (`TabBadge`) in the worst tone behind it: rose for a failure, else amber. */}
            {props.more ? (
                <View>
                    <Icon name="dots-three" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    {props.moreTone ? <TabBadge variant="dot" tone={props.moreTone === 'danger' ? 'danger' : 'attention'} /> : null}
                </View>
            ) : null}
            {/* The overflow trigger is the glyph alone everywhere; its word is the accessible name. */}
            {props.label === false || props.more ? null : (
                <Text {...{ dataSet: themeSurfaceDataSet('tab-bar', 'label', surfaceState) }}
                    numberOfLines={1} style={[styles.tabLabel, props.segmented ? null : styles.plainLabel, props.compact ? styles.tabLabelCompact : null, props.plainCompact ? styles.plainLabelCompact : null, props.active ? styles.tabLabelActive : null,
                        themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'tab-bar', part: 'label', state: surfaceState } : undefined)]}>
                    {props.tab.label}
                    {props.tab.count && props.count !== false && !props.plainLined ? <TabCount tab={props.tab} /> : null}
                </Text>
            )}
            {props.plainLined && props.tab.count ? <View style={styles.plainCountLined}><Text style={styles.plainCountLinedText}>{props.tab.count}</Text></View> : null}
            {props.label !== false && props.tab.shortcut ? <KeyCombinationHint label={props.tab.shortcut} /> : null}
            {/* A segment's badge ("Recommended") is part of its width: measured without it, a row "fit" and then wrapped. */}
            {props.segmented && props.tab.badge ? <View style={styles.tabBadge}><StatusPill variant="info" hideDot label={props.tab.badge} /></View> : null}
        </View>
    );
    return props.measuring
        ? <View style={[styles.tabSurface, props.tight ? styles.tabSurfaceTight : props.segmented ? styles.tabSurfaceContent : styles.plainSurface,
            props.plainCompact ? styles.plainSurfaceCompact : null, props.plainLined ? styles.plainSurfaceLined : null]}>{caption}</View>
        : caption;
}

/** An operation in the More menu below its pages ("Customize tabs…"). */
export type SegmentedOverflowAction = Readonly<{
    id: string;
    label: string;
    icon?: React.ReactNode;
    testID?: string;
    onPress: () => void;
}>;

const OVERFLOW_PAGES_CATEGORY = 'pages';
const OVERFLOW_ACTIONS_CATEGORY = 'actions';
const OVERFLOW_ACTION_ID_PREFIX = '\u0000action:';

/** The tabs that no longer fit, in one menu; the selected tab is never among them. */
function SegmentedTabOverflowMore<T extends string>(props: Readonly<{
    label: string;
    testID?: string;
    tabs: ReadonlyArray<SegmentedTab<T>>;
    disabled: boolean;
    onSelectTab: (tabId: T) => void;
    actions?: readonly SegmentedOverflowAction[];
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const [focusVisible, setFocusVisible] = React.useState(false);
    // A tab that needs the person keeps speaking from More: its dot on the trigger, its name and count in More's name.
    const needsYou = props.tabs.filter((tab) => tab.countTone !== undefined);
    const tone = needsYou.some((tab) => tab.countTone === 'danger') ? 'danger' : needsYou.length > 0 ? 'warning' : undefined;
    const accessibilityLabel = [props.label, ...needsYou.map((tab) => [tab.label, tab.count].filter(Boolean).join(' '))].join(', ');
    const items = React.useMemo((): DropdownMenuItem[] => [
        ...props.tabs.map((tab) => ({
            id: tab.id as string,
            // The name leads; the quiet count stands in the row's trailing meta column, as on the tab itself.
            title: [tab.label, tab.badge].filter(Boolean).join(' '),
            accessibilityLabel: [tab.label, tab.count, tab.badge].filter(Boolean).join(' '),
            subtitle: tab.disabled === true ? tab.unavailableReason : undefined,
            icon: tab.icon ?? undefined,
            rightElement: tab.count ? <Text numberOfLines={1} style={[styles.tabCount, tab.countTone ? countToneStyle(tab.countTone) : null]}>{tab.count}</Text> : undefined,
            category: OVERFLOW_PAGES_CATEGORY,
            disabled: tab.disabled === true,
            testID: props.testID ? `${props.testID}:${tab.id}` : undefined,
        })),
        ...(props.actions ?? []).map((action) => ({
            id: `${OVERFLOW_ACTION_ID_PREFIX}${action.id}`,
            title: action.label,
            icon: action.icon,
            category: OVERFLOW_ACTIONS_CATEGORY,
            testID: action.testID,
        })),
    ], [props.actions, props.tabs, props.testID, styles.tabCount]);
    const onSelect = (id: string) => {
        setOpen(false);
        if (id.startsWith(OVERFLOW_ACTION_ID_PREFIX)) {
            props.actions?.find(action => `${OVERFLOW_ACTION_ID_PREFIX}${action.id}` === id)?.onPress();
            return;
        }
        props.onSelectTab(id as T);
    };
    return (
        <View>
            <DropdownMenu
                open={open}
                onOpenChange={setOpen}
                items={items}
                separateCategories
                selectedId={null}
                onSelect={onSelect}
                placement="bottom"
                matchTriggerWidth={false}
                trigger={({ toggle }) => (
                    <Pressable
                        testID={props.testID}
                        disabled={props.disabled}
                        onPress={toggle}
                        onFocus={(event) => setFocusVisible(isHappierFocusVisible(event?.target))}
                        onBlur={() => setFocusVisible(false)}
                        style={[styles.tabFrameContent, HAPPIER_FOCUS_RING_DELEGATED_STYLE]}
                        accessibilityRole="button"
                        accessibilityLabel={accessibilityLabel}
                        accessibilityState={{ expanded: open, disabled: props.disabled }}
                        {...(Platform.OS === 'web' ? ({ 'aria-haspopup': 'menu', 'aria-expanded': open } as Record<string, unknown>) : {})}
                    >
                        <View style={[styles.tabSurface, styles.plainSurface, happierFocusRingStyle({ visible: focusVisible, color: theme.colors.border.focus })]}>
                            <PlainTabCaption tab={{ id: OVERFLOW_KEY, label: props.label }} icon={false} active={false} more moreTone={tone} />
                        </View>
                    </Pressable>
                )}
            />
        </View>
    );
}

export const SegmentedTabBar = React.memo(SegmentedTabBarInner) as typeof SegmentedTabBarInner;
