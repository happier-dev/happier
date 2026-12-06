import * as React from 'react';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import {
  UsageBodyReadingRoom,
  USAGE_CHART_FRAME_PX,
  useUsageChartPlotPx,
  type UsageBodyReadingShape,
} from './usageBodyReadingRoom';
import { UsageCostFactsReading } from './UsageCostFactsReading';
import { isUsageRhythmOriginalStyle } from './usageRhythmStyle';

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
 * chart at its plot height, the summary's figures, the Limits headline and cells, the Coach strip, the Efficiency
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
  if (props.id === 'usage_cost_facts')
    return <UsageCostFactsReading testID={props.testID} />;
  const style =
    typeof props.input.style === 'string' ? props.input.style : undefined;
  const shape: UsageBodyReadingShape | undefined =
    props.id === 'usage_daily'
      ? daily
      : props.id === 'usage_flow' && style !== 'agentRiver'
        ? { kind: 'chart', plotPx: flowPx }
        : props.id === 'usage_period_summary'
          ? { kind: 'summary', query: props.query ?? null }
          : props.id === 'usage_recap' && style !== 'personalRecords'
            ? { kind: 'recap', flowPlotPx: flowPx }
          : props.id === 'usage_rhythm' && isUsageRhythmOriginalStyle(style)
            ? { kind: 'rhythm', query: props.query ?? null }
          : props.id === 'usage_capacity'
            ? { kind: 'capacity' }
            : props.id === 'usage_efficiency'
              ? { kind: 'mix' }
              : props.id === 'usage_coach'
                ? { kind: 'coach' }
                : undefined;
  if (shape)
    return <UsageBodyReadingRoom testID={props.testID} shape={shape} />;
  return (
    <ItemLoadStateRows
      testID={props.testID}
      state={LOADING}
      rows={3}
      lines={2}
      shape="list"
      accessibilityLabel={t('usage.board.page.loading')}
    />
  );
}

const LOADING = Object.freeze({ kind: 'loading' as const });
