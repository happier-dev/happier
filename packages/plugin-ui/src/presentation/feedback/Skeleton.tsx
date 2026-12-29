import { useContext, useEffect, useRef, type ReactNode } from 'react';
import { Animated, Platform, StyleSheet, View, type ViewStyle } from 'react-native';

import {
  useHappierUiAnimationActivityInternal,
  useOptionalHappierUiAccessibility,
  useOptionalHappierUiPalette,
} from '../../environment/context.js';
import type { HappierUiTheme } from '../../environment/types.js';
import { HappierBodyEdgeContext } from '../layout/columnEdge.js';
import type { HappierDimension, HappierStyleProp } from '../portableTypes.js';

/**
 * The single implementation owner for Happier's loading skeleton (UI-T27).
 *
 * Extracted from `apps/ui/sources/components/ui/selectionList/SelectionListSkeletonRow.tsx`
 * with its measured behaviour intact — an opacity pulse between 0.4 and 0.8
 * over 800 ms in a yoyo loop, and a static 0.4 bar under reduced motion — so the
 * host's selection lists, the host's plugin-surface fallback and every plugin's
 * `LoadingState rows` draw one placeholder rather than three that drift.
 *
 * Web runs the pulse as a compositor CSS animation (`happierSkeletonPulse` in
 * `apps/ui/sources/theme.css`, beside the status-dot pulse); native runs it on
 * the native driver. Neither is a JavaScript-driven loop. `animationEnabled`
 * lets a surface stop it, and like the spinner and the status dot it holds
 * still while the enclosing presentation is inactive (a hidden window, a parked
 * surface): an infinite CSS animation otherwise keeps the host's display link
 * running for a page nobody sees.
 */
export const HAPPIER_SKELETON_PULSE_V1 = Object.freeze({
  durationMs: 800,
  opacityLow: 0.4,
  opacityHigh: 0.8,
});

export type HappierSkeletonBlockProps = Readonly<{
  color: string;
  width: HappierDimension;
  height: number;
  radius?: number;
  /** Stops the pulse while the owning surface is hidden or inactive. */
  animationEnabled?: boolean;
  /** Resolved reduced-motion preference; defaults to the environment value. */
  reducedMotion?: boolean;
  style?: HappierStyleProp;
  testID?: string;
}>;

/** A loading shape's motion, shared by individual bars and composed placeholders. */
export type HappierSkeletonPulseProps = Readonly<{
  children?: ReactNode;
  animationEnabled?: boolean;
  reducedMotion?: boolean;
  style?: HappierStyleProp;
  testID?: string;
}>;

type WebPulseStyle = ViewStyle & {
  animationDirection?: 'alternate';
  animationDuration?: string;
  animationIterationCount?: string;
  animationName?: string;
  animationTimingFunction?: string;
};

const webPulseStyle: WebPulseStyle = {
  animationDirection: 'alternate',
  animationDuration: `${HAPPIER_SKELETON_PULSE_V1.durationMs}ms`,
  animationIterationCount: 'infinite',
  animationName: 'happierSkeletonPulse',
  animationTimingFunction: 'ease-in-out',
};

function blockStyle(props: HappierSkeletonBlockProps) {
  return {
    width: props.width,
    height: props.height,
    borderRadius: props.radius ?? Math.min(6, props.height / 2),
    backgroundColor: props.color,
  };
}

/** One pulsing placeholder bar. Always hidden from assistive technology. */
export function HappierSkeletonBlock(props: HappierSkeletonBlockProps) {
  return <HappierSkeletonPulse
    animationEnabled={props.animationEnabled}
    reducedMotion={props.reducedMotion}
    testID={props.testID}
    style={[blockStyle(props), props.style]}
  />;
}

/** Pulse an existing loading shape without scheduling React work on each web frame. */
export function HappierSkeletonPulse(props: HappierSkeletonPulseProps) {
  const environmentAccessibility = useOptionalHappierUiAccessibility();
  const presentationActive = useHappierUiAnimationActivityInternal();
  const reducedMotion = props.reducedMotion ?? environmentAccessibility?.reducedMotion ?? false;
  const animate = props.animationEnabled !== false && !reducedMotion && presentationActive;
  if (!animate) {
    return (
      <View
        testID={props.testID}
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={[{ opacity: HAPPIER_SKELETON_PULSE_V1.opacityLow }, props.style]}
      >{props.children}</View>
    );
  }
  if (Platform.OS === 'web') {
    return (
      <View
        testID={props.testID}
        aria-hidden
        style={[{ opacity: HAPPIER_SKELETON_PULSE_V1.opacityHigh }, webPulseStyle, props.style]}
      >{props.children}</View>
    );
  }
  return <NativeSkeletonPulse {...props} />;
}

function NativeSkeletonPulse(props: HappierSkeletonPulseProps) {
  const opacity = useRef(new Animated.Value(HAPPIER_SKELETON_PULSE_V1.opacityLow)).current;
  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: HAPPIER_SKELETON_PULSE_V1.opacityHigh,
          duration: HAPPIER_SKELETON_PULSE_V1.durationMs,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: HAPPIER_SKELETON_PULSE_V1.opacityLow,
          duration: HAPPIER_SKELETON_PULSE_V1.durationMs,
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => {
      animation.stop();
    };
  }, [opacity]);
  return (
    <Animated.View
      testID={props.testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ opacity }, props.style]}
    >{props.children}</Animated.View>
  );
}

/** Consecutive rows read as real content of different lengths, not a uniform bar. */
const SKELETON_TITLE_WIDTHS: readonly HappierDimension[] = ['62%', '48%', '71%', '55%', '66%', '44%'];
/** The meta line under a two-line row's title. */
const SKELETON_META_WIDTH: HappierDimension = '34%';
/** One quiet bar: the lab's thin line (8 px, radius 4), the same for title and meta. */
export const HAPPIER_SKELETON_BAR = Object.freeze({ height: 8, radius: 4 });
const SKELETON_BAR = HAPPIER_SKELETON_BAR;
/**
 * A loaded row whose name is still arriving (a record that is still decrypting): its title line holds the loading
 * rows' own title bar, centred in the title's line box, so the row keeps its height and the name lands in place.
 * Its other facts stay live beside it; the row's accessible name says what it is, the bar says nothing.
 */
export function HappierSkeletonTitle(props: Readonly<{
  theme: HappierUiTheme;
  /** The title's line height: the bar stands centred in it. */
  lineHeight: number;
  /**
   * Which line it holds. `title` (default) varies its length by `index`, so consecutive rows of a list or table read
   * as content of different lengths; `meta` is the short line under a title (a description, a caption); `whole`
   * fills the room it stands in (a figure's room, held by its own text).
   */
  line?: 'title' | 'meta' | 'whole';
  index?: number;
  reducedMotion?: boolean;
  testID?: string;
}>) {
  const palette = useOptionalHappierUiPalette(props.theme);
  const width = props.line === 'whole' ? '100%' : props.line === 'meta' ? SKELETON_META_WIDTH
    : SKELETON_TITLE_WIDTHS[(props.index ?? 0) % SKELETON_TITLE_WIDTHS.length]!;
  return (
    <View style={{ height: props.lineHeight, justifyContent: 'center', flexGrow: 1, flexShrink: 1, minWidth: 0 }}>
      <HappierSkeletonBlock color={palette?.skeleton ?? props.theme.colors.control} width={width}
        height={SKELETON_BAR.height} radius={SKELETON_BAR.radius} reducedMotion={props.reducedMotion} {...(props.testID === undefined ? {} : { testID: props.testID })} />
    </View>
  );
}

/** The glyph placeholder: the small glyph step, on the one small radius. */
const SKELETON_GLYPH = Object.freeze({ size: 16, radius: 4 });

/** Where a row's content sits: the host row's insets, glyph column and gap, so loaded rows land in place. */
export type HappierSkeletonRowGeometry = Readonly<{
  insetStart: number;
  insetEnd: number;
  /** The leading glyph column's width; `0` draws no glyph. */
  glyphColumn: number;
  /** The glyph square's size (the host's mark); defaults to the small glyph step. */
  glyphSize?: number;
  /** `round` for a mark the arriving rows draw as a circle (a person's avatar); defaults to the small radius. */
  glyphShape?: 'square' | 'round';
  /** Vertical alignment of the row's columns; `'top'` aligns the glyph with the title's first line (choice rows). */
  align?: 'center' | 'top';
  /** Top offset for the leading glyph when `align: 'top'` (e.g. centering a radio mark on the title line). */
  glyphOffsetTop?: number;
  /** Optional inline mark drawn before the title bar on the first line (e.g. a choice row's brand/icon slot). */
  titleLeading?: Readonly<{ size: number; gap: number }>;
  /** Gap between explicit `lineHeights` rows (defaults to 0). */
  lineGap?: number;
  /** When true, the row divider spans edge-to-edge across the container rather than stopping at the text inset. */
  dividerFullBleed?: boolean;
  gap: number;
}>;

export type HappierSkeletonRowsProps = Readonly<{
  rows: number;
  theme: HappierUiTheme;
  /** The bars' ink. Omit it for the host palette's skeleton ink (or the snapshot's control fill). */
  color?: string;
  /** Each row's exact height (the collection's own row metric). Omit it for a two-line list row from the theme's roles. */
  rowHeight?: number;
  /**
   * A row that sizes like the host's own: its least height and vertical padding around the line boxes
   * (a page row, a navigation row). Used instead of `rowHeight`.
   */
  rowBox?: Readonly<{ minHeight: number; paddingVertical: number }>;
  /** `2` adds the quieter meta line under the title. Defaults to `2`. */
  lines?: 1 | 2;
  /**
   * The loaded row's line heights (title, then meta): each bar stands centred in its own line box, so the
   * row takes the loaded row's height. Its length sets the number of lines.
   */
  lineHeights?: readonly [number] | readonly [number, number];
  /** The hairline the collection draws: under each row, or only between rows (a page section's sheet). */
  dividerColor?: string;
  dividerPlacement?: 'below' | 'between';
  /** The first row's index, for a host that renders one placeholder row per virtualized cell. */
  firstIndex?: number;
  /** The host row's geometry. Omit it for the theme's list row (medium inset, small gap, glyph column). */
  geometry?: HappierSkeletonRowGeometry;
  /**
   * What is loading. Present: the placeholder is announced once as a busy
   * progress region with this name. Absent: it is decoration and hidden.
   */
  accessibilityLabel?: string;
  animationEnabled?: boolean;
  reducedMotion?: boolean;
  testID?: string;
  /** Each row's test id (or one per row index); defaults to `${testID}:skeleton-row`. */
  rowTestID?: string | ((index: number) => string | undefined);
  style?: HappierStyleProp;
}>;

/**
 * The one placeholder for rows that are coming (list columns, collections, loading states, pane
 * fallbacks): each row stands in its host's geometry — its height, insets, glyph column and hairline —
 * with a glyph square, a title bar of varied length and, for two-line rows, a quieter meta bar. Nothing
 * moves when the real rows land. The bars pulse through {@link HappierSkeletonBlock}.
 */
export function HappierSkeletonRows(props: HappierSkeletonRowsProps) {
  const { theme } = props;
  const palette = useOptionalHappierUiPalette(theme);
  const color = props.color ?? palette?.skeleton ?? theme.colors.control;
  const lineHeights = props.lineHeights;
  const lines = lineHeights?.length ?? props.lines ?? 2;
  const firstIndex = props.firstIndex ?? 0;
  const dividerPlacement = props.dividerPlacement ?? 'below';
  // The theme's list row stands on a widget body's edge (as `HappierListItem` does), so the real rows land in place.
  const bodyEdge = useContext(HappierBodyEdgeContext);
  const geometry = props.geometry ?? {
    insetStart: bodyEdge ? 0 : theme.spacing.medium,
    insetEnd: bodyEdge ? 0 : theme.spacing.medium,
    glyphColumn: SKELETON_GLYPH.size,
    gap: theme.spacing.small,
  };
  const rowSize = props.rowHeight !== undefined
    ? { height: props.rowHeight }
    : props.rowBox !== undefined
      ? { minHeight: props.rowBox.minHeight, paddingTop: props.rowBox.paddingVertical, paddingBottom: props.rowBox.paddingVertical }
      : { height: theme.typography.label.lineHeight + theme.typography.body.lineHeight + 2 * theme.spacing.small + theme.spacing.xsmall };
  const glyphSize = geometry.glyphSize ?? SKELETON_GLYPH.size;
  const rowTestID = props.rowTestID ?? (props.testID === undefined ? undefined : `${props.testID}:skeleton-row`);
  const rows = Array.from({ length: Math.max(0, Math.floor(props.rows)) }, (_, index) => firstIndex + index);
  const testIDFor = (index: number) => typeof rowTestID === 'function' ? rowTestID(index) : rowTestID;
  const bar = (index: number, line: 0 | 1) => (
    <HappierSkeletonBlock
      {...common}
      width={line === 0 ? SKELETON_TITLE_WIDTHS[index % SKELETON_TITLE_WIDTHS.length]! : SKELETON_META_WIDTH}
      height={SKELETON_BAR.height}
      radius={SKELETON_BAR.radius}
    />
  );
  const common = {
    color,
    ...(props.animationEnabled === undefined ? {} : { animationEnabled: props.animationEnabled }),
    ...(props.reducedMotion === undefined ? {} : { reducedMotion: props.reducedMotion }),
  };
  return (
    <View
      testID={props.testID}
      {...(props.accessibilityLabel
        ? {
            accessibilityRole: 'progressbar' as const,
            role: 'progressbar',
            accessibilityLabel: props.accessibilityLabel,
            'aria-label': props.accessibilityLabel,
            'aria-busy': true,
            accessibilityState: { busy: true },
          }
        : {
            'aria-hidden': true,
            accessibilityElementsHidden: true,
            importantForAccessibility: 'no-hide-descendants' as const,
          })}
      style={[{ width: '100%', minWidth: 0 }, props.style]}
    >
      {rows.map((index) => {
        const hasDivider = props.dividerColor !== undefined && (dividerPlacement === 'below' || index > firstIndex);
        // Full-bleed between-rows rules (e.g. choice-row sheets) sit in layout via borderTopWidth so arriving rows replace them with 0 px shift.
        const layoutBetweenDivider = hasDivider && geometry.dividerFullBleed === true && dividerPlacement === 'between';
        return (
        <View
          key={index}
          {...(testIDFor(index) === undefined ? {} : { testID: testIDFor(index) })}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            ...rowSize,
            flexDirection: 'row',
            alignItems: geometry.align === 'top' ? 'flex-start' : 'center',
            gap: geometry.gap,
            paddingLeft: geometry.insetStart,
            paddingRight: geometry.insetEnd,
            ...(layoutBetweenDivider ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: props.dividerColor } : {}),
          }}
        >
          {/* Inset hairlines stay overlaid so existing list-row heights remain unchanged. */}
          {hasDivider && !layoutBetweenDivider ? (
            <View style={{
              position: 'absolute',
              height: geometry.dividerFullBleed ? StyleSheet.hairlineWidth : 1,
              backgroundColor: props.dividerColor,
              left: geometry.dividerFullBleed ? 0 : geometry.insetStart + (geometry.glyphColumn > 0 ? geometry.glyphColumn + geometry.gap : 0),
              right: geometry.dividerFullBleed ? 0 : geometry.insetEnd,
              ...(dividerPlacement === 'below' ? { bottom: 0 } : { top: 0 }),
            }} />
          ) : null}
          {geometry.glyphColumn > 0 ? (
            <View
              style={{
                width: geometry.glyphColumn,
                alignItems: 'flex-start',
                justifyContent: 'center',
                ...(geometry.glyphOffsetTop ? { marginTop: geometry.glyphOffsetTop } : {}),
              }}
            >
              <HappierSkeletonBlock {...common} width={glyphSize} height={glyphSize}
                radius={geometry.glyphShape === 'round' ? glyphSize / 2 : SKELETON_GLYPH.radius} />
            </View>
          ) : null}
          {lineHeights ? (
            <View style={{ flex: 1, minWidth: 0, ...(geometry.lineGap ? { gap: geometry.lineGap } : {}) }}>
              {lineHeights.map((lineHeight, line) => (
                line === 0 && geometry.titleLeading ? (
                  <View key={line} style={{ height: lineHeight, flexDirection: 'row', alignItems: 'center', gap: geometry.titleLeading.gap }}>
                    <HappierSkeletonBlock {...common} width={geometry.titleLeading.size} height={geometry.titleLeading.size} radius={SKELETON_GLYPH.radius} />
                    <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>{bar(index, 0)}</View>
                  </View>
                ) : (
                  <View key={line} style={{ height: lineHeight, justifyContent: 'center' }}>{bar(index, line === 0 ? 0 : 1)}</View>
                )
              ))}
            </View>
          ) : (
            <View style={{ flex: 1, minWidth: 0, gap: 8 }}>
              {bar(index, 0)}
              {lines === 2 ? bar(index, 1) : null}
            </View>
          )}
        </View>
        );
      })}
    </View>
  );
}
