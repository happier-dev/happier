import * as React from 'react';
import { View } from 'react-native';
import {
  formatHappierDataValue,
  HappierDataMetric,
  UsageAgentRiver, UsageConstellation, UsageCrew, UsageDayInAgents, UsageDaylight, UsageOrbit, UsagePlanetPortrait, UsageRunLength,
  UsageChartGhost, UsagePersonalRecords, UsageScore, UsageShipped, UsageSkyOfDays, UsageSteeringTide, UsageWeekTide, type UsageChartGhostShape,
} from '@happier-dev/plugin-ui/presentation';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageCostTotalBound } from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageAgentAccountingCalendar } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { projectProviderAccountUsageBestUsedWeek } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { usageAgentTitle } from '@/sync/domains/usage/usageLabels';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import { getAppFormattingLocale, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity, useWidgetFrameBodySummary } from '@/components/widgets/frame/widgetFrameBodyCaption';
import {
  usageConstellationLabels, usageCrewLabels, usageDaylightLabels, usageOrbitLabels, usageParallelLabels,
  usageRecordsCaption, usageRiverLabels, usageRunLengthLabels, usageShippedLabels, usageSkyLabels, usageWeekTideLabels,
} from './usageChartLabels';
import { formatUsageDuration, formatUsageDurationExact, usagePlanetLabels } from './usageHowYouWorkPresentation';
import {
  UsageBodyInsufficient, UsageBodyNothingYet, UsageBodyPageLine, UsageBodyReadFailed, UsageBodyReading, UsageCoverageLine, isUsageReadFailed, isUsageReadOutstanding, usageAdmittedAccountingCoverage, type UsageBodyProps,
  joinUsageCaption, usagePeriodPhrase, useUsageCardCaptionFacts, useUsageAnalyticsView, readUsagePageWorkOffline,
} from './usageBodyKit';
import { useUsageWidgetPageHasCoverageDetail, useUsageWidgetPageNothingRecorded } from './usageWidgetBatch';
import {
  formatUsageChartMetric, usageActiveDayBasis, usageChartClock, usageChartDateLabels, usageChartMetricName, usageChartPercent, usageChartValuesLabels,
  usageChartWeekdays, useUsageChartHost, type UsageChartMetric,
} from './usageChartHost';
import {
  projectUsageAgentShares, projectUsageConstellationModel, projectUsageDayModel, projectUsageDaylight, projectUsageRiverModel, usageRiverHasShape,
  projectUsageRunLengthModel, projectUsageScoreModel, projectUsageShippedModel, projectUsageSkyModel, projectUsageSteeringModel, readUsageCalendarMetricCoverage,
  usageSteeringRecorded,
  projectUsageRecordFacts, projectUsagePortraitModel, projectUsageWeekHours, readCalendarUsageDayStreaks, readUsagePersonalCalendar, resolveUsageChartDay, resolveUsageChartMetric,
} from './usageChartModels';
import { readUsageChartSources } from './usageSourceSelection';
import { readUsageWorkOutcomesEvidence } from './usageWorkPresentation';
import { UsageWorkPendingNotice, UsageWorkReading, usageWorkLinksNotice, usageWorkPageEmptyLine } from './UsageWorkParts';
import { USAGE_RECORDS_STYLE_NAME, USAGE_RHYTHM_CHART_STYLE_NAME } from './usageRhythmStyle';

export type UsageChartStyleBodyProps = UsageBodyProps;

/**
 * Reading, then "needs data" with its reason; one cause, one line — over the chart's empty frame when it has one.
 * While activity is still being read the chart says it is reading, even when accounting has already answered.
 */
export function UsageChartPending(props: Readonly<{ slice: UsageBodyProps['slice']; testID: string; title: string; reason: string; ghost?: React.ReactNode; onRetry: () => void }>) {
  const sources = readUsageChartSources(props.slice);
  const pageNothingRecorded = useUsageWidgetPageNothingRecorded();
  const outstanding = isUsageReadOutstanding(props.slice, sources) || isUsageReadOutstanding(props.slice, [...sources, 'accounting']);
  const failed = !outstanding && isUsageReadFailed(props.slice, sources);
  if (outstanding) return <UsageBodyReading testID={`${props.testID}.loading`} waitingOn={{ slice: props.slice, sources }} />;
  // A failed read is unknown, never "needs data".
  if (failed) return <UsageBodyReadFailed slice={props.slice} sources={sources} testID={props.testID} onRetry={props.onRetry} />;
  // Nothing was recorded in the period: the page says so once; the chart keeps one quiet line.
  if (pageNothingRecorded) return <UsageBodyNothingYet testID={props.testID} />;
  const state = <UsageBodyInsufficient testID={`${props.testID}.needsData`} title={props.title} reason={props.reason} replacesContent={!props.ghost} />;
  return props.ghost ? <View style={{ gap: 12 }}>{state}{props.ghost}</View> : state;
}

/** The chart's frame while its measure has nothing to draw; the clock axis is the host's. */
function useChartGhost(serverId: string | null) {
  const host = useUsageChartHost(serverId);
  return React.useCallback((shape: UsageChartGhostShape, testID: string, extra?: Readonly<{ count?: number; rows?: readonly string[]; ticks?: readonly string[] }>) =>
    <UsageChartGhost theme={host.theme} paint={host.paint} shape={shape} testID={`${testID}.ghost`}
      ticks={extra?.ticks ?? [0, 6, 12, 18, 24].map(usageChartClock)} {...(extra?.rows ? { rows: extra.rows } : {})} {...(extra?.count ? { count: extra.count } : {})} />,
  [host.theme, host.paint]);
}

function UsageChartFooter(props: Readonly<{ slice: UsageBodyProps['slice']; testID: string; onRetry: () => void }>) {
  return <UsageCoverageLine testID={`${props.testID}.coverage`} slice={props.slice} sources={readUsageChartSources(props.slice)} onRetry={props.onRetry} />;
}

function useCalendar(props: UsageBodyProps) {
  return props.slice.howYouWork?.agentCalendar ?? null;
}

type UsageAgentCalendarCoverage = NonNullable<ReturnType<typeof useCalendar>>['coverage'];
/** The selected measure has no admitted population this period (not the same as a quiet period). */
function isMeasureUnrecorded(coverage: UsageAgentCalendarCoverage, metric: UsageChartMetric): boolean {
  return readUsageCalendarMetricCoverage(coverage, metric) === 'unavailable';
}

/** What an unrecorded measure waits for: busy time comes only from read Happier sessions. */
function metricNotRecordedReason(metric: UsageChartMetric): string {
  return t(metric === 'busy' || metric === 'peakParallel' ? 'usage.board.charts.busyFromHappierSessionsHint' : 'usage.board.charts.metricNotRecordedHint');
}

/** The frame names the Style and its measure; the definition title alone ("Rhythm") does not say which chart this is. */
export function useStyleCaption(style: string, detail?: string | null) {
  useWidgetFrameBodyCaption(detail ? `${style} · ${detail}` : style);
}

/**
 * A chart Style is the card's name ("Sky of days", "Crew", "Agent river"): sibling cards must not all read "Rhythm" or
 * "Agents" (USAGE-ACCEPT #11). The caption keeps only the measure. A name the person gave the widget still wins at the frame.
 */
export function useRhythmStyleName(style: string, detail: string | null | false) {
  const identity = React.useMemo(() => ({ title: style }), [style]);
  useWidgetFrameBodyIdentity(identity);
  useWidgetFrameBodyCaption(detail);
}

/* ═════ Rhythm · Sky of days | Week tide | Daylight ═════ */

export function UsageSkyStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const calendar = useCalendar(props);
  const metric = resolveUsageChartMetric(props.query.metric, 'busy');
  const colourBy = props.presentation?.colourBy === 'leadingAgent' ? 'leadingAgent' : 'intensity';
  const period = props.query.period;
  const readsCostLeaders = metric === 'cost' && colourBy === 'leadingAgent';
  const pageCost = useUsageAnalyticsView(props.slice, props.query, readsCostLeaders)?.pageCost;
  const model = React.useMemo(() => calendar ? projectUsageSkyModel(calendar, metric, colourBy, Date.now(), period,
    readsCostLeaders ? { timeline: pageCost?.accounting.engineTimeline, selection: pageCost?.selection ?? null } : undefined, props.slice.accounting) : null,
    [calendar, metric, colourBy, period, pageCost, readsCostLeaders, props.slice.accounting]);
  const agents = React.useMemo(() => {
    const ids = new Set<string>();
    for (const day of model?.days ?? []) {
      if (day.leader?.kind === 'agent') ids.add(day.leader.agentId);
      if (day.leader?.kind === 'tie') day.leader.agentIds.forEach((id) => ids.add(id));
    }
    return [...ids].map(host.agent);
  }, [model, host.agent]);
  const metricName = usageChartMetricName(metric);
  const ghost = useChartGhost(props.serverId);
  // The caption names the plotted measure (W2). The streak describes recorded usage.
  useRhythmStyleName(t(USAGE_RHYTHM_CHART_STYLE_NAME.sky), usageActiveDayBasis(metric));
  if (!model) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCalendarReason')} />;
  if (calendar && (isMeasureUnrecorded(calendar.coverage, metric) || !model.days.some((day) => day.state !== 'unknown')))
    return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.metricNotRecordedTitle', { metric: metricName })} reason={metricNotRecordedReason(metric)}
      ghost={ghost('sky', props.testID, { count: model.days.length, ticks: [] })} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.sky`}>
    <UsageSkyOfDays theme={host.theme} paint={host.paint} agents={agents} model={model} testID={`${props.testID}.skyChart`}
      label={t('usage.board.charts.skyA11y', { metric: metricName, count: model.days.length })}
      labels={usageSkyLabels({ query: props.query, metricName, streakLowerBound: model.streakLowerBound, formatValue: (value) => formatUsageChartMetric(metric, value, model.currency), colourBy: model.colourBy })} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

export function UsageWeekTideStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const calendar = useCalendar(props);
  const metric = resolveUsageChartMetric(props.query.metric, 'busy');
  const model = React.useMemo(() => calendar ? projectUsageWeekHours(calendar, metric) : null, [calendar, metric]);
  const ghost = useChartGhost(props.serverId);
  useRhythmStyleName(t(USAGE_RHYTHM_CHART_STYLE_NAME.weekTide), usageChartMetricName(metric));
  if (!model || (calendar && isMeasureUnrecorded(calendar.coverage, metric))) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID}
    ghost={calendar ? ghost('tide', props.testID, { rows: usageChartWeekdays() }) : undefined} title={calendar && isMeasureUnrecorded(calendar.coverage, metric) ? t('usage.board.charts.metricNotRecordedTitle', { metric: usageChartMetricName(metric) }) : t('usage.board.charts.needsDataTitle')}
    reason={!calendar ? t('usage.board.charts.needsCalendarReason') : isMeasureUnrecorded(calendar.coverage, metric)
      ? metricNotRecordedReason(metric) : t('usage.board.charts.metricNotByHourReason', { metric: usageChartMetricName(metric) })} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.tide`}>
    <UsageWeekTide theme={host.theme} paint={host.paint} model={model} label={t('usage.board.charts.tideA11y', { metric: usageChartMetricName(metric) })} testID={`${props.testID}.tideChart`}
      labels={usageWeekTideLabels(value => formatUsageChartMetric(metric, value, model.currency))} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

export function UsageDaylightStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const calendar = useCalendar(props);
  const metric = resolveUsageChartMetric(props.query.metric, 'busy');
  const model = React.useMemo(() => calendar ? projectUsageDaylight(calendar, metric, props.slice) : null, [calendar, metric, props.slice]);
  const ghost = useChartGhost(props.serverId);
  useRhythmStyleName(t(USAGE_RHYTHM_CHART_STYLE_NAME.daylight), usageChartMetricName(metric));
  if (!model || (calendar && isMeasureUnrecorded(calendar.coverage, metric))) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID}
    ghost={calendar ? ghost('daylight', props.testID) : undefined} title={calendar && isMeasureUnrecorded(calendar.coverage, metric) ? t('usage.board.charts.metricNotRecordedTitle', { metric: usageChartMetricName(metric) }) : t('usage.board.charts.needsDataTitle')}
    reason={!calendar ? t('usage.board.charts.needsCalendarReason') : isMeasureUnrecorded(calendar.coverage, metric)
      ? metricNotRecordedReason(metric) : t('usage.board.charts.metricNotByHourReason', { metric: usageChartMetricName(metric) })} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.daylight`}>
    <UsageDaylight theme={host.theme} paint={host.paint} model={model} label={t('usage.board.charts.daylightA11y', { metric: usageChartMetricName(metric) })} testID={`${props.testID}.daylightChart`}
      labels={usageDaylightLabels(usageChartMetricName(metric),
        value => formatUsageChartMetric(metric, value, model.currency))} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

/* ═════ Parallel · Lanes | Dial ═════ */

export function UsageDayStyleBody(props: UsageChartStyleBodyProps & Readonly<{ style: 'lanes' | 'dial' }>) {
  const host = useUsageChartHost(props.serverId);
  const calendar = useCalendar(props);
  const intervals = props.slice.howYouWork?.intervals;
  const bucket = React.useMemo(() => calendar ? resolveUsageChartDay(calendar, props.presentation?.day, intervals) : null,
    [calendar, props.presentation?.day, intervals]);
  const model = React.useMemo(() => bucket ? projectUsageDayModel(props.slice, bucket) : null, [bucket, props.slice]);
  const agents = React.useMemo(() => (model?.lanes ?? []).flatMap(lane => lane.agentId === null ? [] : [host.agent(lane.agentId)]), [model, host.agent]);
  const ghost = useChartGhost(props.serverId);
  // The card is called Today; showing an older day it takes the day view's own name instead, and the caption keeps the date.
  const olderDay = model !== null && model.date !== props.slice.howYouWork?.todayInParallel?.date;
  const dayTitle = t('usage.board.charts.dayTitle'), dayLabel = model ? usageChartDateLabels(props.query).day(model.date) : null;
  useWidgetFrameBodyIdentity(React.useMemo(() => olderDay ? { title: dayTitle } : null, [dayTitle, olderDay]));
  useWidgetFrameBodyCaption(olderDay ? dayLabel : joinUsageCaption(dayTitle, dayLabel));
  if (!model || model.lanes.length === 0) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.dayEmptyTitle')} reason={t('usage.board.charts.dayEmptyReason')}
    ghost={calendar ? ghost('lanes', props.testID) : undefined} />;
  const dates = usageChartDateLabels(props.query);
  return <View style={{ gap: 12 }} testID={`${props.testID}.day`}>
    <UsageDayInAgents theme={host.theme} paint={host.paint} agents={agents} model={model} style={props.style} testID={`${props.testID}.dayChart`}
      label={t('usage.board.charts.dayA11y', { day: dates.day(model.date), count: model.peak.count })}
      labels={usageParallelLabels()} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

/* ═════ Agents: Score, Orbit, Crew, Agent river, Shipped, Constellation ═════ */

export function UsageScoreBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const calendar = useCalendar(props);
  const intervals = props.slice.howYouWork?.intervals;
  const model = React.useMemo(() => calendar ? projectUsageScoreModel(calendar, props.presentation?.day, intervals) : null,
    [calendar, intervals, props.presentation?.day]);
  const agents = React.useMemo(() => (model?.rows ?? []).flatMap((row) => row.agentId === null ? [] : [host.agent(row.agentId)]), [model, host.agent]);
  const dates = usageChartDateLabels(props.query);
  const shown = useUsageCardCaptionFacts(props.query);
  const phone = useDeviceType() === 'phone';
  const period = model && (props.presentation?.day || model.busiestWeek)
    ? model.busiestWeek && !phone ? `${dates.weekday(model.weekStart)} – ${dates.day(model.endDate)}` : (model.weekStart === model.endDate ? dates.short(model.weekStart) : `${dates.short(model.weekStart)} – ${dates.short(model.endDate)}`)
    : shown.period;
  // A longer period shows its busiest week: the caption names that week and its agent time, never the period over it.
  const busiestHours = model?.busiestWeek ? Math.round(model.agentMinutes / 60) : 0;
  const caption = joinUsageCaption(model?.busiestWeek ? t('usage.board.charts.scoreBusiestWeek') : null, period,
    busiestHours > 0 ? t('usage.board.charts.scoreAgentHours', { count: busiestHours, shown: formatHappierDataValue(busiestHours, getAppFormattingLocale()) }) : null);
  useWidgetFrameBodyCaption(caption);
  if (!model || (calendar && isMeasureUnrecorded(calendar.coverage, 'busy'))) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID}
    title={calendar && isMeasureUnrecorded(calendar.coverage, 'busy') ? t('usage.board.charts.metricNotRecordedTitle', { metric: usageChartMetricName('busy') }) : t('usage.board.charts.needsDataTitle')}
    reason={calendar && isMeasureUnrecorded(calendar.coverage, 'busy') ? metricNotRecordedReason('busy') : t('usage.board.charts.needsCalendarReason')} />;
  const start = Date.parse(`${model.weekStart}T12:00:00Z`);
  const dayDate = (index: number) => new Date(start + index * 86_400_000).toISOString().slice(0, 10);
  return <View style={{ gap: 12 }} testID={`${props.testID}.score`}>
    <UsageScore theme={host.theme} paint={host.paint} agents={agents} model={model} testID={`${props.testID}.scoreChart`}
      label={`${t('usage.widgets.usage_score')} · ${caption}`}
      labels={{ day: (index) => dates.weekday(dayDate(index)), clock: usageChartClock,
        key: { light: t('usage.board.charts.scoreLight'), medium: t('usage.board.charts.scoreMedium'), strong: t(model.busyInHour ? 'usage.board.charts.scoreStrongInHour' : 'usage.board.charts.scoreStrong'),
          presence: t('usage.board.charts.scorePresence'), presenceNote: t('usage.board.charts.scorePresenceNote') },
        unknownAgent: usageAgentTitle(''), other: t('usage.modelMix.other'),
        values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'), dayColumn: t('usage.board.charts.dateColumn'), hoursColumn: t('usage.board.charts.busyHoursColumn'),
          formatHours: (minutes, focusedHour) => {
            const formatHour = (value: number | null, hour: number) => `${usageChartClock(hour)} ${value === null
              ? t('usage.board.charts.notRecorded') : formatUsageDurationExact(value * 60_000)}`;
            if (focusedHour !== undefined) return formatHour(minutes[focusedHour] ?? null, focusedHour);
            return minutes.some(value => value !== null) ? minutes.map(formatHour).join(', ') : '';
          } } }} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

function useAgentShares(props: UsageChartStyleBodyProps, metric: UsageChartMetric, formatCoverage?: Parameters<typeof projectUsageAgentShares>[2]) {
  const calendar = React.useMemo(() => readUsageAgentAccountingCalendar(props.slice), [props.slice]);
  const shares = React.useMemo(() => calendar ? projectUsageAgentShares(calendar, metric, formatCoverage) : null, [calendar, metric, formatCoverage]);
  return { calendar, shares };
}

export function UsageOrbitBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const metric = resolveUsageChartMetric(props.query.metric, 'tokens');
  const { calendar, shares } = useAgentShares(props, metric);
  const metricName = usageChartMetricName(metric);
  // On the Usage page the lens already names the metric the shares are of (design clarity 1203 #7); the card still says
  // what it measures, as every Agents card does (VISUAL-344 D13).
  const shownOrbit = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(shownOrbit.metric ? t('usage.board.charts.shareOf', { metric: metricName }) : t('usage.board.charts.shareByAgent'));
  const agents = React.useMemo(() => (shares ?? []).flatMap((share) => share.agentId === null ? [] : [host.agent(share.agentId)]), [shares, host.agent]);
  if (!shares || shares.length === 0) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCalendarReason')} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.orbit`}>
    <UsageOrbit theme={host.theme} paint={host.paint} agents={agents} model={shares} renderPlanet={host.renderPlanet} testID={`${props.testID}.orbitChart`}
      label={t('usage.board.charts.orbitA11y', { metric: metricName })}
      labels={usageOrbitLabels()} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

function usageCrewCoverageLabel(status: UsageAgentCalendarCoverage['accounting']) {
  // Unknown coverage makes no claim on the row; the page's own coverage line says why once.
  return status === 'complete_for_supplied_facts' ? { long: t('usage.board.charts.coverageMeasured'), short: t('usage.board.charts.coverageMeasuredShort') }
    : status === 'partial' ? { long: t('usage.board.charts.coveragePartial'), short: t('usage.board.charts.coveragePartialShort') }
    : undefined;
}

/**
 * Where the Crew says its coverage. A caveat every row shares is one indicator in the card's header ("Partial"), never the
 * same sentence on each row; rows carry their own only when they differ (USAGE-DESIGN-PASS-57 #17).
 */
function resolveUsageCrewCoverage(statuses: readonly UsageAgentCalendarCoverage['accounting'][]): Readonly<{
  rows: typeof usageCrewCoverageLabel | undefined; header: string | null }> {
  const shared = statuses.length > 0 && statuses.every(status => status === statuses[0]);
  if (!shared) return { rows: usageCrewCoverageLabel, header: null };
  return { rows: undefined, header: statuses[0] === 'partial' ? t('usage.board.charts.coveragePartialShort') : null };
}

export function UsageCrewBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const metric = resolveUsageChartMetric(props.query.metric, 'tokens');
  const calendar = React.useMemo(() => readUsageAgentAccountingCalendar(props.slice), [props.slice]);
  const coverage = React.useMemo(() => resolveUsageCrewCoverage((calendar?.periodSummary.agents ?? []).map(entry => entry.coverage.accounting)),
    [calendar]);
  const shares = React.useMemo(() => calendar ? projectUsageAgentShares(calendar, metric, coverage.rows) : null, [calendar, metric, coverage.rows]);
  // The Style names the card; the caption keeps what the rows need: the metric when the lens does not say it, what an
  // active day is, and a coverage word every row shares.
  const shownCrew = useUsageCardCaptionFacts(props.query);
  useRhythmStyleName(t('usage.board.charts.inputCrew'), joinUsageCaption(shownCrew.period, shownCrew.metric ? usageChartMetricName(metric) : null,
    shares?.length ? usageActiveDayBasis('usage') : null, coverage.header));
  const agents = React.useMemo(() => (shares ?? []).flatMap((share) => share.agentId === null ? [] : [host.agent(share.agentId)]), [shares, host.agent]);
  if (!shares || shares.length === 0) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCalendarReason')} />;
  const activeDays = calendar ? readCalendarUsageDayStreaks(calendar, Date.now(), props.slice.accounting).activeDays : null;
  return <View style={{ gap: 12 }} testID={`${props.testID}.crew`}>
    <UsageCrew theme={host.theme} paint={host.paint} agents={agents} model={shares} testID={`${props.testID}.crewChart`} label={t('usage.board.charts.crewA11y')}
      labels={usageCrewLabels(activeDays)} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

export function UsageRiverStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const shownRiver = useUsageCardCaptionFacts(props.query);
  useRhythmStyleName(t('usage.board.charts.inputRiver'), joinUsageCaption(shownRiver.period, shownRiver.metric ? usageChartMetricName(resolveUsageChartMetric(props.query.metric, 'tokens')) : null));
  const calendar = useCalendar(props);
  const metric = resolveUsageChartMetric(props.query.metric, 'tokens');
  const accounting = props.slice.accounting;
  const model = React.useMemo(() => calendar
    ? projectUsageRiverModel(calendar, metric, (metric === 'cost' ? readUsageCostTotalBound(accounting, props.query.costBasis)
      : readUsageCoverageTotalBound(accounting?.coverage, 'tokens')) === 'exact'
      ? undefined : usageAdmittedAccountingCoverage(props.slice))
    : null, [calendar, metric, accounting, props.slice, props.query.costBasis]);
  const agents = React.useMemo(() => [...new Set((model?.weeks ?? []).flatMap((week) => (week.shares ?? []).flatMap(row => row.agentId === null ? [] : [row.agentId])))].map(host.agent), [model, host.agent]);
  if (!model || !usageRiverHasShape(model)) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.riverEmptyTitle')} reason={t('usage.board.charts.riverEmptyReason')} />;
  // Weeks were read but no agent holds a share of any: the chart has nothing to draw, so it says so like its siblings.
  if (!model.weeks.some(week => (week.shares?.length ?? 0) > 0)) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCalendarReason')} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.river`}>
    <UsageAgentRiver theme={host.theme} paint={host.paint} agents={agents} model={model} testID={`${props.testID}.riverChart`}
      label={t('usage.board.charts.riverA11y', { metric: usageChartMetricName(metric) })}
      labels={usageRiverLabels(props.query, model, {
        totalColumn: usageChartMetricName(metric),
        formatTotal: value => formatUsageChartMetric(metric, value, model.currency),
      })} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

export function UsageShippedStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const pageHasDetail = useUsageWidgetPageHasCoverageDetail();
  const title = t('usage.board.charts.inputShipped');
  useRhythmStyleName(title, useUsageCardCaptionFacts(props.query).period);
  const model = React.useMemo(() => projectUsageShippedModel(props.slice), [props.slice]);
  const colourBy = props.presentation?.colourBy === 'accent' ? 'accent' : 'agent';
  const agents = React.useMemo(() => [...new Set(colourBy === 'agent' && model?.mode === 'weeks' ? model.weeks.flatMap((week) => week.spines.filter((spine) => spine !== 'mixed')) : [])].map(host.agent),
    [model, host.agent, colourBy]);
  const notice = usageWorkLinksNotice(props.slice, pageHasDetail);
  const total = model?.total;
  const sessions = props.slice.workSummary?.mergedSessionCount;
  const headline = total != null && total > 0 ? {
    figure: formatWithCachedNumberFormatter(total),
    unit: t('usage.board.page.mergedPrsUnit', { count: total }),
    sentence: joinUsageCaption(sessions === undefined || props.slice.mergedOutcomes?.outsidePeriodMergedCount ? null
      : t('usage.board.page.sessionsCount', { count: formatWithCachedNumberFormatter(sessions) }),
    model?.mode === 'weeks' && model.undated ? t('usage.board.charts.noMergeDate') : null, usagePeriodPhrase(props.query)) || undefined,
  } : null;
  const headlineAbove = useWidgetFrameBodySummary(headline);
  if (!model || model.total === 0) {
    const evidence = readUsageWorkOutcomesEvidence(props.slice, 'mergedOutcomes');
    if (evidence === 'reading') return <UsageWorkReading slice={props.slice} testID={props.testID} />;
    const { cause } = notice;
    if (evidence === 'unavailable' || evidence === 'partial')
      return pageHasDetail ? <UsageBodyPageLine testID={`${props.testID}.unavailable`} title={usageWorkPageEmptyLine(readUsagePageWorkOffline([props.slice]))} />
        : <UsageBodyInsufficient testID={`${props.testID}.unavailable`} title={t('usage.board.charts.shippedUnavailableTitle')} reason={cause ?? undefined} />;
    return <UsageBodyInsufficient testID={`${props.testID}.empty`} title={t('usage.board.charts.shippedEmptyTitle')} reason={cause ?? t('usage.board.charts.shippedEmptyReason')} />;
  }
  return <View style={{ gap: 12 }} testID={`${props.testID}.shipped`}>
    {headline && !headlineAbove ? <HappierDataMetric testID={`${props.testID}.shipped.total`} theme={host.theme} size="stat"
      label={headline.unit} value={headline.figure} unit={headline.unit} caption={headline.sentence} /> : null}
    <UsageShipped theme={host.theme} paint={host.paint} agents={agents} model={model} testID={`${props.testID}.shippedChart`}
      label={model.total === null
        ? `${title} · ${t('usage.board.page.mergedPrs')} · ${t('usage.board.page.notMeasuredYet')}`
        : t('usage.board.charts.shippedA11y', { count: model.total })}
      labels={usageShippedLabels(props.query, colourBy)} />
    <UsageWorkPendingNotice notice={notice} testID={`${props.testID}.workProgress`} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

export function UsageConstellationBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  useWidgetFrameBodyCaption(t('usage.board.charts.constellationSubtitle'));
  const { shares } = useAgentShares(props, 'tokens');
  const model = React.useMemo(() => projectUsageConstellationModel(props.slice, shares ?? []), [props.slice, shares]);
  const agents = React.useMemo(() => model.nodes.flatMap((node) => node.agentId === null ? [] : [host.agent(node.agentId)]), [model, host.agent]);
  if (model.nodes.length === 0 || (!model.edges && isUsageReadFailed(props.slice, ['how_you_work'])))
    return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCollaborationReason')} />;
  // No link to draw is one quiet line, as Human loop says it, never the whole cast in a ring (USAGE-ACCEPT-1118 #8).
  // An unread summary says so; a read one with no links says none happened, or how many starts had no named source.
  if (!model.edges && isUsageReadOutstanding(props.slice, ['how_you_work']))
    return <UsageBodyReading testID={`${props.testID}.loading`} waitingOn={{ slice: props.slice, sources: ['how_you_work'] }} />;
  if (!model.edges?.length) return <UsageBodyInsufficient testID={`${props.testID}.empty`}
    title={model.edges ? t('usage.board.charts.nodesOnly') : t('usage.board.charts.collaborationNotRecorded')}
    {...(model.edges ? { reason: model.unknownStarts ? t('usage.board.charts.unknownStarts', { count: model.unknownStarts }) : t('usage.board.charts.needsCollaborationReason') } : {})} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.constellation`}>
    <UsageConstellation theme={host.theme} paint={host.paint} agents={agents} model={model} renderPlanet={host.renderPlanet} testID={`${props.testID}.constellationChart`}
      label={t('usage.board.charts.constellationA11y')}
      labels={usageConstellationLabels(props.slice.howYouWork?.collaboration
        ? t('usage.board.charts.nodesOnly') : t('usage.board.charts.collaborationNotRecorded'))} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

/* ═════ How you work: Your planet, Steering by Agent, Run length ═════ */

export function UsagePlanetBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const calendar = readUsagePersonalCalendar(props.slice);
  const model = React.useMemo(() => {
    return calendar ? projectUsagePortraitModel(calendar, Date.now(), props.slice.accounting) : null;
  }, [calendar, props.slice.accounting]);
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(period, usageActiveDayBasis('usage')));
  if (!model) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCalendarReason')} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.planet`}>
    <UsagePlanetPortrait theme={host.theme} paint={host.paint} model={model} renderPlanet={host.renderPlanet} testID={`${props.testID}.planetChart`} label={t('usage.board.charts.planetA11y')}
      labels={isUsageReadFailed(props.slice, ['accounting'])
        ? { ...usagePlanetLabels(model.streakLowerBound), notShared: t('usage.board.page.notReadTitle') } : usagePlanetLabels(model.streakLowerBound)} />
  </View>;
}

export function UsageSteeringStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const unknown = formatHappierDataValue(null);
  const { period } = useUsageCardCaptionFacts(props.query);
  useRhythmStyleName(t('usage.board.charts.inputSteering'), period);
  const model = React.useMemo(() => projectUsageSteeringModel(props.slice), [props.slice]);
  const agents = React.useMemo(() => (model?.rows ?? []).flatMap((row) => row.agentId ? [host.agent(row.agentId)] : []), [model, host.agent]);
  // Busy agents that nobody steered or answered from a phone are a measured zero, said once ("No steering recorded"),
  // never a lane each of flat zeros; once one agent was steered, the others' zero rates compare against it.
  if (!model || !usageSteeringRecorded(model)) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.steeringEmptyTitle')} reason={t('usage.board.charts.steeringEmptyReason')} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.steering`}>
    <UsageSteeringTide theme={host.theme} paint={host.paint} agents={agents} model={model} testID={`${props.testID}.steeringChart`} label={t('usage.board.charts.steeringA11y')}
      labels={{ clock: usageChartClock, unknownAgent: usageAgentTitle(''), perBusyHourHeader: t('usage.board.charts.steersPerBusyHour'),
        fromPhoneHeader: t('usage.board.charts.fromPhone'), perBusyHourUnit: t('usage.board.charts.steersPerBusyHourUnit'), answers: t('usage.board.charts.answers'),
        rate: (value) => value === null ? unknown : (Math.round(value * 10) / 10).toString(),
        detail: (steers, busyMs) => busyMs === null
          ? steers === null ? '' : t('usage.board.charts.steersCount', { count: steers })
          : t('usage.board.charts.steersDetail', { steers: steers ?? unknown, busy: formatUsageDuration(busyMs) }),
        count: (value) => value === null ? unknown : String(value), caption: t('usage.board.charts.steeringCaption'),
        unsteered: (names) => names.length <= 3 ? t('usage.board.charts.notSteered', { names: names.join(', ') })
          : t('usage.board.charts.notSteeredMore', { names: names.slice(0, 3).join(', '), count: names.length - 3 }),
        values: { ...usageChartValuesLabels(), agentColumn: t('usage.board.charts.agentColumn'), steersColumn: t('usage.board.charts.metric_steering') } }} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

export function UsageRunLengthBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const galaxy = props.presentation?.style === 'galaxy';
  useStyleCaption(galaxy ? t('usage.board.charts.inputGalaxy') : t('usage.board.charts.runSubtitle'));
  const model = React.useMemo(() => projectUsageRunLengthModel(props.slice), [props.slice]);
  const agents = React.useMemo(() => (model?.rows ?? []).flatMap((row) => row.agentId ? [host.agent(row.agentId)] : []), [model, host.agent]);
  const ghost = useChartGhost(props.serverId);
  if (!model || (model.rows.length === 0 && model.openCount === 0 && model.croppedCount === 0)) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.runEmptyTitle')} reason={t('usage.board.charts.runEmptyReason')}
    ghost={props.slice.howYouWork ? ghost('runs', props.testID, { ticks: [t('usage.board.charts.tickMinute'), t('usage.board.charts.tickTenMinutes'), t('usage.board.charts.tickHour'), t('usage.board.charts.tickFourHours')] }) : undefined} />;
  const geometryCaption = t(galaxy ? 'usage.board.charts.galaxyCaption' : 'usage.board.charts.runCaption');
  return <View style={{ gap: 12 }} testID={`${props.testID}.runLength`}>
    <UsageRunLength theme={host.theme} paint={host.paint} agents={agents} model={model} testID={`${props.testID}.runLengthChart`} label={t(galaxy ? 'usage.board.charts.inputGalaxy' : 'usage.board.charts.runA11y')}
      style={galaxy ? 'galaxy' : 'runLength'} renderPlanet={host.renderPlanet}
      labels={usageRunLengthLabels(geometryCaption)} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}

/* ═════ Recap · Personal records ═════ */

/** A streak that started and ended on one day names that day once (VISUAL-344 D10). */
function recordStreakRange(streak: Readonly<{ startDate: string; endDate: string; ongoing: boolean }>, short: (date: string) => string) {
  const from = short(streak.startDate);
  const to = short(streak.endDate);
  if (from === to) return streak.ongoing ? t('usage.board.charts.recordDayOngoing', { day: from }) : from;
  return t(streak.ongoing ? 'usage.board.charts.recordRangeOngoing' : 'usage.board.charts.recordRange', { from, to });
}

export function UsageRecordsStyleBody(props: UsageChartStyleBodyProps) {
  const host = useUsageChartHost(props.serverId);
  const metric = resolveUsageChartMetric(props.query.metric, 'tokens');
  // Only the streak counts days with usage, so only its row says so: a record turn or merged work aren't days.
  useRhythmStyleName(t(USAGE_RECORDS_STYLE_NAME), useUsageCardCaptionFacts(props.query).period);
  const facts = React.useMemo(() => projectUsageRecordFacts(props.slice, metric, Date.now()), [props.slice, metric]);
  const bestUsedWeek = React.useMemo(() => projectProviderAccountUsageBestUsedWeek(props.slice.quota), [props.slice.quota]);
  const shortDate = (ms: number) => formatUsageCalendarDate(ms, props.query.timeZoneOffsetMinutes,
    { month: 'short', day: 'numeric' }, getAppFormattingLocale());
  const dates = usageChartDateLabels(props.query);
  const agents = new Set((props.slice.howYouWork?.agentCalendar?.days ?? []).flatMap((day) => day.agents.flatMap((entry) => entry.agentId ? [entry.agentId] : [])));
  const records = [
    facts?.longestStreak ? { id: 'streak', title: t('usage.board.charts.recordStreak'), value: [facts.longestStreak.bound === 'at_least' ? t('usage.board.page.atLeast') : null,
      t('usage.board.charts.daysCount', { count: facts.longestStreak.days })].filter(Boolean).join(' '),
      detail: `${recordStreakRange(facts.longestStreak, dates.short)} · ${usageActiveDayBasis('usage')}` } : null,
    facts?.busiestDay ? { id: 'busiest', title: t('usage.board.charts.recordBusiestDay'), value: formatUsageChartMetric(metric, facts.busiestDay.value, facts.currency),
      detail: `${usageChartMetricName(metric)} · ${dates.day(facts.busiestDay.date)}` } : null,
    facts?.peakParallel ? { id: 'peak', title: t('usage.board.charts.recordPeak'), value: t('usage.board.charts.turnsCount', { count: facts.peakParallel.count }), detail: dates.day(facts.peakParallel.date) } : null,
    facts?.longestClosedTurn ? { id: 'turn', title: t('usage.board.charts.recordLongestTurn'), value: formatUsageDuration(facts.longestClosedTurn.ms),
      detail: facts.longestClosedTurn.agentId ? host.agent(facts.longestClosedTurn.agentId).name : usageAgentTitle('') } : null,
    facts?.mergedPrs == null ? null : { id: 'merged', title: t('usage.board.page.mergedPrs'), value: formatHappierDataValue(facts.mergedPrs, getAppFormattingLocale()),
      detail: usagePeriodPhrase(props.query) },
    facts?.mostAgents ? { id: 'agents', title: t('usage.board.charts.recordMostAgents'), value: t('usage.board.charts.countOf', { count: facts.mostAgents.count, total: agents.size }),
      detail: dates.day(facts.mostAgents.date) } : null,
    bestUsedWeek ? { id: 'best-used-week', title: t('usage.board.charts.recordBestUsedWeek'), value: usageChartPercent(bestUsedWeek.usedFraction),
      detail: [joinUsageCaption(bestUsedWeek.meterLabel, t('usage.board.charts.recordRange', {
        from: shortDate(bestUsedWeek.window.windowStartAtMs), to: shortDate(bestUsedWeek.window.resetAtMs),
      })), bestUsedWeek.planLabel].filter(Boolean).join('\n') } : null,
  ].filter((record): record is NonNullable<typeof record> => record !== null);
  if (records.length === 0) return <UsageChartPending slice={props.slice} onRetry={props.model.refresh} testID={props.testID} title={t('usage.board.charts.needsDataTitle')} reason={t('usage.board.charts.needsCalendarReason')} />;
  return <View style={{ gap: 12 }} testID={`${props.testID}.records`}>
    <UsagePersonalRecords theme={host.theme} paint={host.paint} model={records} label={t('usage.board.charts.recordsA11y')} caption={usageRecordsCaption()} testID={`${props.testID}.recordsList`} />
    <UsageChartFooter slice={props.slice} testID={props.testID} onRetry={props.model.refresh} />
  </View>;
}
