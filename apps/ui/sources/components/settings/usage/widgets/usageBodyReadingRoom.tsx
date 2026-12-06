import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HAPPIER_FRESHNESS_LINE_METRICS, HappierProvenanceChip, HappierSkeletonBlock, UsagePeriodSummaryBody, UsageRecapBody,
  USAGE_METER_METRICS, type UsageSummaryMetric } from '@happier-dev/plugin-ui/presentation';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useDeviceType } from '@/utils/platform/responsive';
import { WidgetFrameBodyRowsContext, useWidgetBodyRowHeight } from '@/components/widgets/frame/widgetFrameBody';
import { usageCostBasisChipLabel } from '@/sync/domains/usage/resolveUsageCostModeLabel';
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
  shape?: Readonly<{ kind: 'meters'; rows: number }> | Readonly<{ kind: 'mix' }> | Readonly<{ kind: 'strip' }> | Readonly<{ kind: 'capacity' }>
    /** The Period summary's own body, its figures pending, with the stat columns its query decides. */
    | Readonly<{ kind: 'summary'; query: UsageQuery | null }>
    /** The Recap's sections at their floors; Usage flow inside it holds the flow chart's own plot. */
    | Readonly<{ kind: 'recap'; flowPlotPx: number }>
    /** A sized chart: its plot at the settled height, then the axis, legend and note room around it. */
    /** `peak`: the settled chart draws its peak figure above the plot, so the held room includes it. */
    | Readonly<{ kind: 'chart'; plotPx: number; peak?: boolean }>;
  /** The body's own "still reading" line, held from the first frame when the body waits on named reads. */
  noteLine?: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const phone = useDeviceType() === 'phone';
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
  if (shape?.kind === 'chart')
    return <UsageChartRoom plotPx={shape.plotPx} peak={shape.peak === true} note={!pageHasDetail} bodyWidth={bodyWidth}
      color={color} reducedMotion={reducedMotion} testID={props.testID} noteLine={noteLine} busy={busy} />;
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
  if (shape?.kind === 'summary')
    return <View testID={props.testID} {...busy}><UsagePeriodSummaryRoom query={shape.query} /></View>;
  if (shape?.kind === 'recap') {
    // The Recap's settled sections, each at its floor: the headline's first line, one row of facts, Usage flow under its
    // heading at the flow chart's own room, and Highlights under its heading with its first row. What the facts decide
    // (a headline that wraps, a second row of facts, a second highlight) adds its rows when it lands.
    return (
      <View testID={props.testID} {...busy} style={{ gap: theme.space.s20 }}>
        <HeldTextLine variant={phone ? 'title' : 'display'} width="72%" color={color} reducedMotion={reducedMotion} />
        <FactStrip facts={HELD_RECAP_FACTS} layout="columns" scale="headline" narrow={phone} />
        <View style={{ gap: theme.space.s8 }}>
          <HeldTextLine variant="heading" width="22%" color={color} reducedMotion={reducedMotion} />
          <UsageChartRoom plotPx={shape.flowPlotPx} peak={false} note={!pageHasDetail} bodyWidth={bodyWidth} color={color} reducedMotion={reducedMotion} testID={`${props.testID}.flow`} />
        </View>
        <View style={{ gap: theme.space.s4 }}>
          <HeldTextLine variant="heading" width="22%" color={color} reducedMotion={reducedMotion} />
          <UsageRecapBody theme={pluginTheme} model={HELD_RECAP_HIGHLIGHTS} highlightBorderColor="transparent" highlightSpacing={theme.space} />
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

/**
 * A sized chart's first-read room: bars standing on the plot's floor at the settled plot height, then the axis and
 * legend lines; the room under them is the chart's own chrome, so the settled chart lands without moving anything below.
 * On the Usage page the settled chart draws no coverage note (the header says it), so its room is not held.
 */
function UsageChartRoom(props: Readonly<{ plotPx: number; peak: boolean; note: boolean; bodyWidth: number | undefined; color: string;
  reducedMotion: boolean; testID: string; noteLine?: React.ReactNode; busy?: object }>) {
  const chrome = resolveUsageChartChromePx(props.bodyWidth, { peak: props.peak, note: props.note });
  return (
    <View testID={props.testID} {...props.busy} style={{ minHeight: props.plotPx + chrome }}>
      <View testID={`${props.testID}.plot`} style={{ height: props.plotPx }}>
        <View style={readingStyles.chartBars}>
          {USAGE_READING_CHART_BARS.map((share, index) => (
            <View key={index} style={readingStyles.chartBar}>
              <HappierSkeletonBlock color={props.color} width="100%" height={Math.max(8, Math.round(props.plotPx * share))} radius={3} reducedMotion={props.reducedMotion} />
            </View>
          ))}
        </View>
      </View>
      <View style={readingStyles.chartChrome}>
        <SkeletonLine color={props.color} width="100%" height={1} radius={0} reducedMotion={props.reducedMotion} slotHeight={14} />
        <SkeletonLine color={props.color} width="42%" height={10} radius={4} reducedMotion={props.reducedMotion} slotHeight={18} />
        {props.noteLine ?? null}
      </View>
    </View>
  );
}

/** One line of a type role, held at that role's own line box (undrawn text) with the skeleton bar centred in it. */
function HeldTextLine(props: Readonly<{ variant: 'display' | 'title' | 'heading'; width: `${number}%`; color: string; reducedMotion: boolean }>) {
  const lineHeight = Number(Typography.variant(props.variant, 'semiBold').lineHeight ?? 20);
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Text variant={props.variant} emphasis="semiBold" numberOfLines={1} style={readingStyles.undrawn}>{' '}</Text>
      <View style={readingStyles.heldBar}>
        <HappierSkeletonBlock color={props.color} width={props.width} height={Math.round(lineHeight * 0.6)} radius={6} reducedMotion={props.reducedMotion} />
      </View>
    </View>
  );
}

const HELD_RECAP_FACTS = Object.freeze([0, 1].map(index => Object.freeze({ key: `held-${index}`, label: ' ', value: ' ', detail: ' ' })));
const HELD_RECAP_HIGHLIGHTS = Object.freeze({ highlights: Object.freeze([Object.freeze({ id: 'held', label: ' ', value: ' ', detail: ' ' })]) });

/** The Period summary's stat columns. The query alone decides them, so its first read holds exactly these columns. */
export type UsagePeriodSummaryColumn = 'tokens' | 'money' | 'merged' | 'agent' | 'active';
export function usagePeriodSummaryColumns(query: UsageQuery | null): readonly UsagePeriodSummaryColumn[] {
  return [
    // In Cost mode the hero says the money, so the column carries the tokens; otherwise it carries the money.
    query?.metric === 'cost' ? 'tokens' : 'money',
    ...(query?.includeWorkEvidence ? ['merged' as const] : []),
    query?.includeSessionEvidence ? 'agent' : 'active',
  ];
}

/**
 * The line under the summary's hero, shared by its settled body and its first read. It sits where the comparison's
 * label sits once it lands (same role, colour and gap as HappierDataMetric's), so the comparison's arrival replaces
 * this line without moving what is below.
 */
export const usagePeriodSummaryStyles = StyleSheet.create((theme) => ({
  subline: { ...Typography.variant('micro'), color: theme.colors.text.tertiary },
}));

/**
 * The Period summary's own body with every figure pending: the hero and the query's stat columns, labels in ink and
 * each data line held by its bar, the money figure with its basis chip's room. A caption only some facts carry (agent
 * time's elapsed, a streak) is not held.
 */
function UsagePeriodSummaryRoom(props: Readonly<{ query: UsageQuery | null }>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const cost = props.query?.metric === 'cost';
  const chip = <UsageCostBasisChipRoom />;
  const pending = (id: string, label: string, extra?: Partial<UsageSummaryMetric>): UsageSummaryMetric =>
    ({ id, label, value: 0, pending: true, ...extra });
  // Merged work counts only once the work read links a pull request, so its column is not held: it can only add a row.
  const stats = usagePeriodSummaryColumns(props.query).flatMap(column =>
    column === 'tokens' ? [pending(column, t('usage.tokens'))]
      : column === 'money' ? [pending(column, t('usage.cost'), { basis: chip })]
      : column === 'merged' ? []
      : column === 'agent' ? [pending(column, t('usage.board.page.agentTime'))]
      : [pending(column, t('usage.board.page.activeDays'))]);
  return <UsagePeriodSummaryBody theme={pluginTheme} stats={stats}
    spacing={{ body: theme.space.s20, statColumns: theme.space.s24, statRows: theme.space.s16 }}
    subline={' '} sublineStyle={usagePeriodSummaryStyles.subline}
    hero={pending('total', cost ? t('usage.cost') : t('usage.tokens'), cost ? { basis: chip } : {})} />;
}

/** The basis chip's style, shared by the chip and the room its first read holds. */
export const usageCostBasisChipStyles = StyleSheet.create(() => ({
  chip: { alignSelf: 'flex-start', maxWidth: '100%' },
  text: { ...Typography.variant('micro') },
}));

/** The money basis chip's room while the money is read: the same capsule in the skeleton's ink, its word undrawn. */
export function UsageCostBasisChipRoom() {
  const { theme } = useUnistyles();
  const color = theme.colors.surface.skeleton;
  return (
    <View style={usageCostBasisChipStyles.chip} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <HappierProvenanceChip label={' '} colors={{ foreground: color, background: color, border: color, focus: color }}
        labelContent={<Text style={[usageCostBasisChipStyles.text, readingStyles.undrawn]}>{usageCostBasisChipLabel('reported', false)}</Text>} />
    </View>
  );
}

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
  undrawn: { opacity: 0 },
  heldBar: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'center' },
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
