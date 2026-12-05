import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FRESHNESS_LINE_METRICS, HappierSkeletonBlock, USAGE_METER_METRICS, USAGE_SUMMARY_STAT_BASIS_PX } from '@happier-dev/plugin-ui/presentation';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useDeviceType } from '@/utils/platform/responsive';
import { WidgetFrameBodyRowsContext, useWidgetBodyRowHeight } from '@/components/widgets/frame/widgetFrameBody';
import { t } from '@/text';
import { useRegisterUsageBodyReadingPlaceholder } from './usageBodyHeightMemory';
import { useUsageWidgetPageHasCoverageDetail } from './usageWidgetPageContext';

/** A skeleton bar centred in the line it stands for, so a body's skeleton holds its settled rows' heights. */
function SkeletonLine(props: Readonly<React.ComponentProps<typeof HappierSkeletonBlock> & { slotHeight: number }>) {
  const { slotHeight, ...block } = props;
  return <View style={{ height: slotHeight, justifyContent: 'center' }}><HappierSkeletonBlock {...block} /></View>;
}

/**
 * The room a first read holds, drawn from the body's known structure (its rows, its chart's plot height) before any
 * fact or even its code has arrived: the body's first read and the page's code-loading room draw this one shape, so
 * neither moves anything when the next arrives (82F fresh-profile reflow).
 *
 * A first read that has not answered yet holds the body's room with the shared skeleton, in the shape of
 * what lands (a figure, its meter, a caption line); it never reads as "none" (lab kitstates "Loading ·
 * first time"). The page header already says what is still being read.
 */
export function UsageBodyReadingRoom(props: Readonly<{
  testID: string;
  /**
   * The body's known shape, so the room it will fill is held from the first frame: `meters` rows of a
   * name, a bar and a caption (a list of allowance windows), or the `mix` of four figures over a strip.
   */
  shape?: Readonly<{ kind: 'meters'; rows: number }> | Readonly<{ kind: 'mix' }> | Readonly<{ kind: 'summary' }> | Readonly<{ kind: 'strip' }> | Readonly<{ kind: 'capacity' }>
    /** A sized chart: its plot at the settled height, then the axis, legend and note room around it. */
    /** `peak`: the settled chart draws its peak figure above the plot, so the held room includes it. */
    | Readonly<{ kind: 'chart'; plotPx: number; peak?: boolean }>;
  /** The body's own "still reading" line, held from the first frame when the body waits on named reads. */
  noteLine?: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  // While this placeholder is up the body has no facts; its dispatch holds the room it last drew them in.
  useRegisterUsageBodyReadingPlaceholder();
  const reducedMotion = useReducedMotionPreference();
  const color = theme.colors.surface.skeleton;
  const shape = props.shape;
  // A body narrower than this (a phone) wraps the cost figure's caption onto a second line.
  const bodyWidth = useWidgetPresentation()?.geometry?.width;
  const narrow = bodyWidth !== undefined && bodyWidth < NARROW_BODY_PX;
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  // Every shape is one indeterminate progress indicator: assistive tech and capture readiness checks hear it is
  // loading, not an empty card (82C B6). The skeleton inside is its picture.
  const busy = { role: 'progressbar', 'aria-busy': true, accessibilityState: { busy: true },
    accessibilityLabel: t('common.loading') } as const;
  const noteLine = props.noteLine ?? null;
  if (shape?.kind === 'chart') {
    // Bars standing on the plot's floor at the settled plot height, then the axis and legend lines; the room
    // under them is the chart's own chrome, so the settled chart lands without moving anything below.
    // On the Usage page the settled chart draws no coverage note (the header says it), so its room is not held.
    const chrome = resolveUsageChartChromePx(bodyWidth, { peak: shape.peak === true, note: !pageHasDetail });
    return (
      <View testID={props.testID} {...busy} style={{ minHeight: shape.plotPx + chrome }}>
        <View testID={`${props.testID}.plot`} style={{ height: shape.plotPx }}>
          <View style={readingStyles.chartBars}>
            {USAGE_READING_CHART_BARS.map((share, index) => (
              <View key={index} style={readingStyles.chartBar}>
                <HappierSkeletonBlock color={color} width="100%" height={Math.max(8, Math.round(shape.plotPx * share))} radius={3} reducedMotion={reducedMotion} />
              </View>
            ))}
          </View>
        </View>
        <View style={readingStyles.chartChrome}>
          <SkeletonLine color={color} width="100%" height={1} radius={0} reducedMotion={reducedMotion} slotHeight={14} />
          <SkeletonLine color={color} width="42%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={18} />
          {noteLine}
        </View>
      </View>
    );
  }
  if (shape?.kind === 'meters') {
    return (
      <View testID={props.testID} {...busy} style={readingStyles.meters}>
        {Array.from({ length: Math.max(1, shape.rows) }, (_, index) => (
          <View key={index} style={readingStyles.meter}>
            <HappierSkeletonBlock color={color} width="46%" height={12} radius={4} reducedMotion={reducedMotion} />
            <HappierSkeletonBlock color={color} width="100%" height={6} radius={3} reducedMotion={reducedMotion} />
            <HappierSkeletonBlock color={color} width="22%" height={10} radius={4} reducedMotion={reducedMotion} />
          </View>
        ))}
      </View>
    );
  }
  if (shape?.kind === 'mix') {
    // Each figure holds its settled rows (label, figure, captions; the cost figure also its comparison line).
    const lines = (count: number) => <View>{Array.from({ length: count }, (_, line) => <SkeletonLine key={line} color={color} width={line === 0 ? '70%' : '40%'} height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} />)}</View>;
    return (
      <View testID={props.testID} {...busy} style={readingStyles.mix}>
        <View style={readingStyles.mixFigures}>
          {[0, 1, 2, 3].map((index) => (
            <View key={index} style={readingStyles.mixFigure}>
              <SkeletonLine color={color} width="50%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} />
              <SkeletonLine color={color} width="38%" height={22} radius={6} reducedMotion={reducedMotion} slotHeight={28} />
              {index === 1 ? <SkeletonLine color={color} width="46%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} /> : null}
              {lines(index === 1 && narrow ? 2 : 1)}
            </View>
          ))}
        </View>
        <View style={readingStyles.mixStrip}>
          <HappierSkeletonBlock color={color} width="100%" height={14} radius={5} reducedMotion={reducedMotion} />
          <HappierSkeletonBlock color={color} width="60%" height={10} radius={4} reducedMotion={reducedMotion} />
        </View>
      </View>
    );
  }
  if (shape?.kind === 'capacity') {
    // Capacity's settled rows, so its first read does not grow into them: the headline's figure and line, a
    // row of account cells (name, meter, figure), one pool line and, on a host without the Sources detail,
    // the freshness line's room.
    return (
      <View testID={props.testID} {...busy} style={readingStyles.capacity}>
        <View style={readingStyles.capacityHero}>
          <SkeletonLine color={color} width={84} height={35} radius={8} reducedMotion={reducedMotion} slotHeight={50} />
          <SkeletonLine color={color} width="44%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={16} />
        </View>
        <View style={readingStyles.capacityCells}>
          {[0, 1, 2].map((index) => (
            <View key={index} style={readingStyles.capacityCell}>
              <HappierSkeletonBlock color={color} width="100%" height={6} radius={3} reducedMotion={reducedMotion} />
              <HappierSkeletonBlock color={color} width="62%" height={12} radius={4} reducedMotion={reducedMotion} />
              <HappierSkeletonBlock color={color} width="38%" height={10} radius={4} reducedMotion={reducedMotion} />
            </View>
          ))}
        </View>
        <SkeletonLine color={color} width="36%" height={12} radius={4} reducedMotion={reducedMotion} slotHeight={SETTLED_QUIET_LINE_PX} />
        {pageHasDetail ? null : <View style={{ minHeight: HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx }} />}
      </View>
    );
  }
  if (shape?.kind === 'strip') {
    return (
      <View testID={props.testID} {...busy} style={readingStyles.strip}>
        {[0, 1, 2].map((index) => (
          <View key={index} style={readingStyles.stripColumn}>
            <HappierSkeletonBlock color={color} width="34%" height={10} radius={4} reducedMotion={reducedMotion} />
            <HappierSkeletonBlock color={color} width="86%" height={14} radius={4} reducedMotion={reducedMotion} />
            <HappierSkeletonBlock color={color} width="100%" height={10} radius={4} reducedMotion={reducedMotion} />
            <HappierSkeletonBlock color={color} width="62%" height={10} radius={4} reducedMotion={reducedMotion} />
          </View>
        ))}
      </View>
    );
  }
  if (shape?.kind === 'summary') {
    // The same rows as the settled summary: the figure's line, its comparison line, and three figures of
    // label, figure and caption (the money figure's caption takes two lines in a narrow body).
    return (
      <View testID={props.testID} {...busy} style={readingStyles.summary}>
        <View style={readingStyles.summaryHero}>
          <SkeletonLine color={color} width="34%" height={34} radius={8} reducedMotion={reducedMotion} slotHeight={50} />
          <SkeletonLine color={color} width="52%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} />
        </View>
        <View style={readingStyles.summaryStats}>
          {[0, 1, 2].map((index) => (
            <View key={index} style={readingStyles.summaryStat}>
              <SkeletonLine color={color} width="40%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} />
              <SkeletonLine color={color} width="62%" height={22} radius={6} reducedMotion={reducedMotion} slotHeight={28} />
              <View>
                <SkeletonLine color={color} width="84%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} />
                {index === 0 && narrow ? <SkeletonLine color={color} width="50%" height={10} radius={4} reducedMotion={reducedMotion} slotHeight={14} /> : null}
              </View>
            </View>
          ))}
        </View>
      </View>
    );
  }
  return (
    <View testID={props.testID} {...busy} style={readingStyles.body}>
      <HappierSkeletonBlock color={color} width="28%" height={28} radius={6} reducedMotion={reducedMotion} />
      <HappierSkeletonBlock color={color} width="100%" height={8} radius={4} reducedMotion={reducedMotion} />
      <HappierSkeletonBlock color={color} width="56%" height={12} radius={4} reducedMotion={reducedMotion} />
      {noteLine}
    </View>
  );
}

export type UsageBodyReadingShape = NonNullable<React.ComponentProps<typeof UsageBodyReadingRoom>['shape']>;

/** Below this body width the cost figure's caption ("estimated where not reported") wraps to two lines. */
const NARROW_BODY_PX = 360;
/** The reading chart's bar profile (share of the plot), a calm uneven skyline rather than a flat block. */
const USAGE_READING_CHART_BARS = [0.34, 0.52, 0.41, 0.66, 0.48, 0.3, 0.58, 0.72, 0.44, 0.38, 0.6, 0.5, 0.28, 0.46] as const;

/** The Coach's Overview strip with its findings in (one row of three columns) measures this tall. */
export const SETTLED_COACH_STRIP_BODY_PX = 118;
/** One quiet line under a led list. */
export const SETTLED_QUIET_LINE_PX = 18;
const readingStyles = StyleSheet.create(() => ({
  body: { gap: 12, paddingVertical: 4 },
  meters: { gap: USAGE_METER_METRICS.rowGapPx, paddingVertical: 4 },
  meter: { gap: 8 },
  mix: { gap: 18 },
  // The token mix's strip and its legend line, as the settled body draws them.
  mixStrip: { height: 40, gap: 14 },
  // The Efficiency card's four figures wrap two-up exactly as the figures themselves do (UsageEfficiencyWidget).
  mixFigures: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 16 },
  mixFigure: { flexGrow: 1, flexBasis: '40%', minWidth: 120, gap: 2 },
  // The Period summary's settled rows: a hero line, its comparison line, and three captioned figures.
  summary: { gap: 20 },
  summaryHero: { gap: 2 },
  // The same wrap as the figures themselves (UsagePeriodSummaryWidget), so a narrow card holds two rows too.
  summaryStats: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 16 },
  summaryStat: { flexGrow: 1, flexBasis: USAGE_SUMMARY_STAT_BASIS_PX, minWidth: 0, gap: 2 },
  // The Capacity body's gap, and the cells row's settled height (measured on Home: figure 70, cells 104, pool line 18).
  capacity: { gap: 18 },
  capacityHero: { gap: 4 },
  capacityCells: { height: 104, flexDirection: 'row', columnGap: 12 },
  capacityCell: { flex: 1, minWidth: 0, gap: 12, justifyContent: 'center' },
  strip: { minHeight: SETTLED_COACH_STRIP_BODY_PX, flexDirection: 'row', columnGap: 36, paddingVertical: 4 },
  chartBars: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', columnGap: 6 },
  chartBar: { flex: 1, minWidth: 0 },
  chartChrome: { paddingTop: 4 },
  // The note's line is held from the first frame, so saying it moves nothing.
  noteSlot: { minHeight: HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx, justifyContent: 'center' },
  stripColumn: { flex: 1, gap: 10 },
}));

/**
 * The room a sized usage chart's frame keeps around its plot: the axis, the legend and a one-line coverage
 * note (`chrome`), plus the peak figure's room when the chart draws one (`peak`, StackedSeriesChart's
 * `showPeakValue`). Below `narrowFramePx` (a Board's Medium card, a rail) the legend's "Show all" wraps onto a
 * second line (`narrowChrome`), which the plot leaves room for, so the coverage note is never cut by the frame.
 * Daily usage and Usage flow share the anatomy and this one rule; only Daily draws the peak.
 */
export const USAGE_CHART_FRAME_PX = Object.freeze({ chrome: 84, narrowFrame: 420, narrowChrome: 20, peak: 32, plot: 252,
  /**
   * The coverage note's share of `chrome`: one freshness line and its gap. On the Usage page the header says coverage
   * once and the body draws no note, so a first read there holds the chart without it (USAGE-DESIGN-PASS-57 #6).
   */
  note: HAPPIER_FRESHNESS_LINE_METRICS.minHeightPx + HAPPIER_FRESHNESS_LINE_METRICS.gapPx });

/**
 * A sized chart's plot height: what its frame leaves after the chrome, never more than its declared plot
 * (`plot`, lab wgusage-CD) and never less than `minPx`. A grown or content-height cell tells the body its own
 * box, so without the ceiling the plot would follow every pixel it was given; with it, a tall cell keeps the
 * chart's height and leaves the rest of its space empty. `minPx` must itself fit the cell, or the floor pushes
 * the footer past the frame's edge.
 */
export function resolveUsageChartPlotPx(
  geometry: Readonly<{ width: number; height: number }> | undefined,
  minPx: number,
  options?: Readonly<{ peak?: boolean }>,
): number {
  const chrome = resolveUsageChartChromePx(geometry?.width, options);
  return Math.max(minPx, Math.min(USAGE_CHART_FRAME_PX.plot, (geometry?.height ?? USAGE_CHART_FRAME_PX.plot + chrome) - chrome));
}

/**
 * The room a Usage chart's frame declares for its body (its footprint's rows × the body row height), known in the
 * first frame. A phone stacks bodies at their content's height and declares no room; outside a frame there is none.
 */
export function useUsageChartRoomPx(): number | undefined {
  const rows = React.useContext(WidgetFrameBodyRowsContext);
  const rowHeight = useWidgetBodyRowHeight();
  const phone = useDeviceType() === 'phone';
  return phone || !rows ? undefined : rows * rowHeight;
}

/**
 * Every Usage chart's plot height, decided once before its first paint (sweep 1110 #8–#10): the declared room less
 * the chart's chrome, or `minPx` on a phone, where no room is declared. Never the body's own measured box: a box
 * that holds the chart feeds the chart's height back into itself, and the plot then relays out after it draws.
 * A body whose frame declares no rows (a fixed viewport, a host outside the grouped area) is told its container's
 * size, which its content cannot change, so that geometry stands.
 */
export function useUsageChartPlotPx(minPx: number, options?: Readonly<{ peak?: boolean }>): number {
  const geometry = useWidgetPresentation()?.geometry;
  const room = useUsageChartRoomPx();
  const phone = useDeviceType() === 'phone';
  if (phone) return minPx;
  return resolveUsageChartPlotPx(room === undefined ? geometry
    : { width: geometry?.width ?? USAGE_CHART_FRAME_PX.narrowFrame, height: room }, minPx, options);
}

export function resolveUsageChartChromePx(frameWidth: number | undefined, options?: Readonly<{ peak?: boolean; note?: boolean }>): number {
  const width = frameWidth ?? USAGE_CHART_FRAME_PX.narrowFrame;
  return USAGE_CHART_FRAME_PX.chrome
    + (width < USAGE_CHART_FRAME_PX.narrowFrame ? USAGE_CHART_FRAME_PX.narrowChrome : 0)
    + (options?.peak ? USAGE_CHART_FRAME_PX.peak : 0)
    - (options?.note === false ? USAGE_CHART_FRAME_PX.note : 0);
}
