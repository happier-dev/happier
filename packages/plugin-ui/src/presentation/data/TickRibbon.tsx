import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Line, Path } from 'react-native-svg';

import type { HappierUiTheme } from '../../environment/types.js';
import { HappierDecorativeSvg as Svg } from '../content/DecorativeSvg.js';
import type { HappierLayoutChangeEvent } from '../portableTypes.js';
import { HappierText } from '../text/Text.js';
import { HAPPIER_DATA_METRICS, useHappierDataTextStyles } from './dataText.js';

/** One record on the ribbon: when it happened, how much it held, and how it is marked. */
export type TickRibbonTick = Readonly<{
  /** A coordinate in the ribbon's domain (epoch ms for a time ribbon). */
  at: number;
  /** Drawn as height on a log scale, so one heavy record does not flatten the rest. */
  magnitude: number;
  /** A dot above the tick in `markColor` (a pinned session). */
  marked?: boolean;
  /** Drawn as an outline instead of a fill (a record about to leave). */
  outlined?: boolean;
}>;

/** A labelled position on the axis. */
export type TickRibbonGuide = Readonly<{ at: number; label: string }>;

export type TickRibbonProps = Readonly<{
  theme: HappierUiTheme;
  /** What assistive technology reads instead of the marks: the counts, in the caller's words. */
  label: string;
  ticks: readonly TickRibbonTick[];
  domain: Readonly<{ start: number; end: number }>;
  startLabel: string;
  endLabel: string;
  /**
   * A boundary inside the domain (a retention period's edge): a dashed rule, and ticks before it drawn muted.
   * Not drawn when it falls outside the domain.
   */
  edge?: TickRibbonGuide | null;
  /** Further labelled axis positions; a label that would collide with another is left out. */
  guides?: readonly TickRibbonGuide[];
  /** Shown over the empty plot when no tick falls inside the domain. */
  emptyLabel?: string;
  /** The dot colour of a marked tick; the accent when absent. */
  markColor?: string;
  /** A fixed plot width; measured from the layout when absent. */
  width?: number;
  /** The plot's height (a card's small body); the standard height when absent. Ticks and dots stay inside it. */
  plotHeight?: number;
  /** The whole picture's height, axis labels included; it sets the plot's in place of `plotHeight`. */
  height?: number;
  testID?: string;
}>;

const TICK_WIDTH = 2;
const MIN_TICK = 8;
const DOT_RADIUS = 2.6;
const DOT_GAP = 6;
const PLOT_HEIGHT = 92;
const AXIS_GAP_PX = HAPPIER_DATA_METRICS.blockGapPx - HAPPIER_DATA_METRICS.axisGapPx;
/** A shorter plot still leaves room for the shortest tick, its dot and the gap above it. */
const MIN_PLOT_HEIGHT = MIN_TICK + DOT_GAP + DOT_RADIUS * 2 + 4;

type RibbonPaths = Readonly<{
  current: string;
  older: string;
  outlined: string;
  dots: string;
  visible: number;
}>;

/**
 * Every mark is part of one path per tone, so a thousand records are four SVG nodes and nothing animates
 * per tick.
 */
function buildRibbonPaths(
  ticks: readonly TickRibbonTick[],
  domain: TickRibbonProps['domain'],
  edgeAt: number | null,
  width: number,
  plotHeight: number,
): RibbonPaths {
  const span = domain.end - domain.start;
  let maxMagnitude = 1;
  for (const tick of ticks)
    maxMagnitude = Math.max(maxMagnitude, tick.magnitude);
  const scale = Math.log1p(maxMagnitude);
  const usable = plotHeight - DOT_GAP - DOT_RADIUS * 2;
  const markedInset = Math.min(DOT_RADIUS - TICK_WIDTH / 2, Math.max(0, (width - TICK_WIDTH) / 2));
  let current = '';
  let older = '';
  let outlined = '';
  let dots = '';
  let visible = 0;
  for (const tick of ticks) {
    if (tick.at < domain.start || tick.at > domain.end) continue;
    visible += 1;
    const inset = tick.marked === true ? markedInset : 0;
    const x = Math.min(
      width - TICK_WIDTH - inset,
      Math.max(inset, ((tick.at - domain.start) / span) * (width - TICK_WIDTH)),
    );
    const height =
      MIN_TICK +
      (usable - MIN_TICK) * (Math.log1p(Math.max(0, tick.magnitude)) / scale);
    const top = plotHeight - height;
    if (tick.outlined === true) {
      outlined += `M${(x + 0.5).toFixed(1)} ${plotHeight}V${top.toFixed(1)}H${(x + TICK_WIDTH - 0.5).toFixed(1)}V${plotHeight}`;
    } else {
      const mark = `M${x.toFixed(1)} ${plotHeight}V${top.toFixed(1)}h${TICK_WIDTH}V${plotHeight}Z`;
      if (edgeAt !== null && tick.at < edgeAt) older += mark;
      else current += mark;
    }
    if (tick.marked === true) {
      const cx = x + TICK_WIDTH / 2;
      const cy = top - DOT_GAP;
      dots += `M${(cx - DOT_RADIUS).toFixed(1)} ${cy.toFixed(1)}a${DOT_RADIUS} ${DOT_RADIUS} 0 1 0 ${DOT_RADIUS * 2} 0a${DOT_RADIUS} ${DOT_RADIUS} 0 1 0 ${-DOT_RADIUS * 2} 0`;
    }
  }
  return { current, older, outlined, dots, visible };
}

/**
 * A ribbon of records over a domain: one tick per record, height by magnitude, marked records with a dot,
 * outlined records hollow, and an optional edge that mutes what lies before it (Plans & Supporter's session
 * history; any plugin's record-over-time strip). Assistive technology reads `label`, never the marks.
 */
export function TickRibbon(props: TickRibbonProps) {
  const text = useHappierDataTextStyles(props.theme);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const width = props.width ?? measuredWidth ?? 0;
  const axisHeight = AXIS_GAP_PX + text.drawn.caption.lineHeight;
  const plotHeight = Math.max(MIN_PLOT_HEIGHT, props.height === undefined ? props.plotHeight ?? PLOT_HEIGHT : props.height - axisHeight);
  const span = props.domain.end - props.domain.start;
  const edge =
    props.edge &&
    props.edge.at > props.domain.start &&
    props.edge.at < props.domain.end
      ? props.edge
      : null;
  const edgeAt = edge?.at ?? null;
  const paths = useMemo(
    () =>
      width > 0 && span > 0
        ? buildRibbonPaths(props.ticks, props.domain, edgeAt, width, plotHeight)
        : null,
    [edgeAt, plotHeight, props.domain, props.ticks, span, width],
  );
  const visible =
    paths?.visible ??
    props.ticks.filter(
      (tick) => tick.at >= props.domain.start && tick.at <= props.domain.end,
    ).length;

  const visibleEdge = visible === 0 ? null : edge;

  // Axis labels between the two ends: the edge first, then guides, each kept only when it clears the ones placed.
  const charPx =
    text.drawn.caption.fontSize * HAPPIER_DATA_METRICS.averageCharacterEm;
  const floating: { key: string; label: string; left: number }[] = [];
  if (width > 0 && span > 0) {
    const occupied: [number, number][] = [
      [0, props.startLabel.length * charPx + HAPPIER_DATA_METRICS.columnGapPx],
      [
        width -
          props.endLabel.length * charPx -
          HAPPIER_DATA_METRICS.columnGapPx,
        width,
      ],
    ];
    const candidates = [
      ...(visibleEdge ? [{ key: 'edge', ...visibleEdge }] : []),
      ...(props.guides ?? []).map((guide, index) => ({
        key: `guide-${index}`,
        ...guide,
      })),
    ];
    for (const candidate of candidates) {
      if (
        candidate.at <= props.domain.start ||
        candidate.at >= props.domain.end
      )
        continue;
      const labelWidth = candidate.label.length * charPx;
      const center = ((candidate.at - props.domain.start) / span) * width;
      const left = Math.min(
        width - labelWidth,
        Math.max(0, center - labelWidth / 2),
      );
      const right = left + labelWidth;
      if (
        occupied.some(
          ([from, to]) =>
            left < to + HAPPIER_DATA_METRICS.columnGapPx &&
            right > from - HAPPIER_DATA_METRICS.columnGapPx,
        )
      )
        continue;
      occupied.push([left, right]);
      floating.push({ key: candidate.key, label: candidate.label, left });
    }
  }
  const edgeX =
    visibleEdge && width > 0 && span > 0
      ? ((visibleEdge.at - props.domain.start) / span) * width
      : null;
  const colors = props.theme.colors;

  return (
    <View
      testID={props.testID ?? 'tick-ribbon'}
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.label}
      onLayout={
        props.width === undefined
          ? (event: HappierLayoutChangeEvent) =>
              setMeasuredWidth(event.nativeEvent.layout.width)
          : undefined
      }
    >
      <View style={{ height: plotHeight }}>
        {paths ? (
          <Svg width={width} height={plotHeight}>
            <Line
              x1={0}
              y1={plotHeight - 0.5}
              x2={width}
              y2={plotHeight - 0.5}
              stroke={colors.border}
              strokeWidth={1}
            />
            {edgeX !== null ? (
              <Line
                testID="tick-ribbon-edge"
                x1={edgeX}
                y1={0}
                x2={edgeX}
                y2={plotHeight}
                stroke={colors.mutedText}
                strokeWidth={1}
                strokeDasharray="2 3"
              />
            ) : null}
            {paths.older ? (
              <Path d={paths.older} fill={colors.mutedText} opacity={0.6} />
            ) : null}
            {paths.current ? (
              <Path d={paths.current} fill={colors.text} />
            ) : null}
            {paths.outlined ? (
              <Path
                d={paths.outlined}
                fill="none"
                stroke={colors.secondaryText}
                strokeWidth={1}
              />
            ) : null}
            {paths.dots ? (
              <Path d={paths.dots} fill={props.markColor ?? colors.accent} />
            ) : null}
          </Svg>
        ) : null}
        {visible === 0 && props.emptyLabel ? (
          <View style={styles.empty} pointerEvents="none">
            <HappierText style={{ ...text.body, color: colors.secondaryText }}>
              {props.emptyLabel}
            </HappierText>
          </View>
        ) : null}
      </View>
      <View
        style={styles.axis}
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
      >
        <HappierText style={text.caption} tabularNumbers numberOfLines={1}>
          {props.startLabel}
        </HappierText>
        {floating.map((label) => (
          <HappierText
            key={label.key}
            style={{
              ...text.caption,
              position: 'absolute',
              top: 0,
              left: label.left,
            }}
            tabularNumbers
            numberOfLines={1}
          >
            {label.label}
          </HappierText>
        ))}
        <View style={styles.grow} />
        <HappierText style={text.caption} tabularNumbers numberOfLines={1}>
          {props.endLabel}
        </HappierText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  empty: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  axis: {
    flexDirection: 'row',
    marginTop: AXIS_GAP_PX,
  },
  grow: { flex: 1 },
});
