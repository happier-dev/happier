import * as React from 'react';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useWidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import {
  UsageBodyReadingRoom,
  USAGE_CHART_FRAME_PX,
  useUsageChartPlotPx,
  type UsageBodyReadingShape,
} from './usageBodyReadingRoom';
import { UsageCostFactsReading } from './UsageCostFactsReading';
import { isUsageRhythmOriginalStyle, usageStyleCardName } from './usageRhythmStyle';
import { usageSeriesTitle } from './usageChartLabels';

export function useUsageReadingIdentity(title: string | null) {
  const identity = React.useMemo(() => title === null ? null : { title }, [title]);
  useWidgetFrameBodyIdentity(identity);
}

function UsageReadingIdentity({ title }: Readonly<{ title: string }>) {
  useUsageReadingIdentity(title);
  return null;
}

/** A sized Coach outside its full view presents findings from the compact facts. */
export function isUsageCoachGlance(
  presentation: ReturnType<typeof useWidgetPresentation>,
): boolean {
  return presentation?.size !== undefined && presentation.size !== 'large';
}

/** Below this body width the Overview strip's three columns would crush their titles; it lists instead. */
const COACH_STRIP_MIN_WIDTH_PX = 760;
/** On Overview, at the strip's width, the Coach is three findings in a row; its loading state holds that room. */
export function isUsageCoachStrip(
  presentation: ReturnType<typeof useWidgetPresentation>,
): boolean {
  return (
    isUsageCoachGlance(presentation) &&
    (presentation?.geometry?.width ?? 0) >= COACH_STRIP_MIN_WIDTH_PX
  );
}

export function dailyShowsPeak(phone: boolean, compact: boolean): boolean {
  return !phone && !compact;
}

/**
 * Daily's plot height and the room its settled chart holds, decided before its first paint from the room its frame
 * declares (`useUsageChartPlotPx`). A compact card (Small, Wide) fits its one row; every other size draws the
 * peak above its plot.
 */
export function useUsageDailyChartShape(): Readonly<{
  kind: 'chart';
  plotPx: number;
  peak: boolean;
}> {
  const presentation = useWidgetPresentation();
  const phone = useDeviceType() === 'phone';
  const peak = dailyShowsPeak(phone, false);
  const plotPx = useUsageChartPlotPx(
    phone ? 140 : 120 - USAGE_CHART_FRAME_PX.peak,
    { peak },
  );
  // A compact card is a fixed viewport: its measured room is its container's, never its content's.
  if (presentation?.size === 'small' || presentation?.size === 'wide')
    return {
      kind: 'chart',
      plotPx: Math.max(
        1,
        (presentation.geometry?.height ?? 96) - USAGE_CHART_FRAME_PX.chrome / 2,
      ),
      peak: false,
    };
  return { kind: 'chart', peak, plotPx };
}

/** Usage flow's plot: what its frame declares after the chrome, decided before the first paint (sweep 1110 #9). */
export function useUsageFlowPlotPx(): number {
  return useUsageChartPlotPx(120);
}

/**
 * The room each Usage body holds before its facts arrive, said once for both waits: the page's code-loading room
 * (UsageWidgetBodyHost) and the body's own first read (UsageWidgetBody). Each known body holds its own structure (a
 * chart at its plot height, the summary's figures, the Limits and Projections state lines, the Coach line, the Efficiency
 * mix); a generic list room was ~220 px for every card on a fresh profile and each card then jumped to its own height
 * (82F loading reflow).
 */
export function UsageWidgetFirstRead(
  props: Readonly<{
    id: string;
    input: Readonly<Record<string, JsonValue>>;
    /** The body's query once its demand is known: the shapes the query decides (the summary's columns) hold from it. */
    query?: UsageQuery | null;
    testID: string;
  }>,
) {
  const daily = useUsageDailyChartShape();
  const flowPx = useUsageFlowPlotPx();
  const phone = useDeviceType() === 'phone';
  const style =
    typeof props.input.style === 'string' ? props.input.style : undefined;
  if (props.id === 'usage_cost_facts' && style !== 'basis')
    return <UsageCostFactsReading testID={props.testID} />;
  const measured = HOW_YOU_WORK_ROOM_PX[`${props.id}:${style ?? ''}`];
  const shape: UsageBodyReadingShape | undefined =
    measured ? { kind: 'measured', px: phone ? measured.phone : measured.wide }
    : props.id === 'usage_human_loop' && phone ? { kind: 'measured', px: HUMAN_LOOP_PHONE_PX }
    : props.id === 'usage_daily'
      ? daily
      : props.id === 'usage_flow' && style !== 'agentRiver'
        ? { kind: 'chart', plotPx: flowPx }
        : props.id === 'usage_period_summary'
          ? { kind: 'summary', query: props.query ?? null }
          : props.id === 'usage_recap' && style !== 'personalRecords'
            ? { kind: 'recap', flowPlotPx: flowPx }
          : props.id === 'usage_rhythm' && isUsageRhythmOriginalStyle(style)
            ? { kind: 'rhythm', query: props.query ?? null }
          : props.id === 'usage_efficiency'
            ? { kind: 'mix' }
            : props.id === 'usage_capacity' || props.id === 'usage_projections' ||
                props.id === 'usage_coach' || props.id === 'usage_human_loop'
              ? STATE_LINE
              : props.id === 'usage_plan_fit'
                ? PLAN_FIT_LINE
                : props.id === 'usage_night_shift'
                  ? { kind: 'nightShift', query: props.query ?? null }
                  : props.id === 'usage_planet'
                    ? PLANET
                    : props.id === 'usage_breakdowns' && style !== 'crew'
                      ? RANKED_FULL
                      : props.id === 'usage_session_value' || props.id === 'usage_cost_facts'
                        ? RANKED_TILE
                        : undefined;
  const styleName = usageStyleCardName(props.id, style);
  const title = props.id === 'usage_daily' && props.query ? usageSeriesTitle(props.query.granularity, props.query.metric)
    : styleName === null ? null : t(styleName);
  const room = shape ? <UsageBodyReadingRoom testID={props.testID} shape={shape} /> : (
    <ItemLoadStateRows
      testID={props.testID}
      state={LOADING}
      rows={3}
      lines={2}
      shape="list"
      accessibilityLabel={t('usage.board.page.loading')}
    />
  );
  return title === null ? room : <><UsageReadingIdentity title={title} />{room}</>;
}

const LOADING = Object.freeze({ kind: 'loading' as const });
// How you work's cards draw their own bodies, with no smaller settled shape to hold. These are their settled body
// heights measured on the served page (cut 329, fixture of 62 days) at 390 and at 1440; on a first visit they held the
// generic list room and then moved by −42 to +126 px (USAGE-FIDELITY item 6). Later visits hold the remembered height.
const HOW_YOU_WORK_ROOM_PX: Readonly<Record<string, Readonly<{ phone: number; wide: number }>>> = {
  'usage_rhythm:sky': { phone: 218, wide: 256 },
  'usage_rhythm:weekTide': { phone: 198, wide: 198 },
  'usage_rhythm:daylight': { phone: 132, wide: 162 },
  'usage_parallel:lanes': { phone: 300, wide: 214 },
  'usage_run_length:': { phone: 172, wide: 172 },
  'usage_recap:personalRecords': { phone: 264, wide: 264 },
};
// Human loop's empty line wraps to two lines on a phone.
const HUMAN_LOOP_PHONE_PX = 48;
// Limits and Projections can settle with just a plan status. Coach and Human loop also start from one state line.
// Plan fit uses its one dependency line when no plan price is available.
const STATE_LINE = Object.freeze({ kind: 'stateLine' as const });
const PLAN_FIT_LINE = Object.freeze({ kind: 'disclosure' as const, dependency: true });
const PLANET = Object.freeze({ kind: 'planet' as const });
// A ranked list (Agents and the other breakdowns, Session value's Sessions) holds its first row with no annotation, the
// smallest of its settled shapes: its one-line empty state and every drawn row are taller.
const RANKED_FULL = Object.freeze({ kind: 'ranked' as const, size: 'full' as const });
const RANKED_TILE = Object.freeze({ kind: 'ranked' as const, size: 'tile' as const });
