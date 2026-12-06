import { readUsageStreak } from '@happier-dev/protocol/usage/usageActivitySummary';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import { UsageRhythmChart, USAGE_RHYTHM_MATRIX_MIN_WIDTH_PX } from '@happier-dev/plugin-ui/presentation';
import { Text } from '@/components/ui/text/Text';
import { useWidgetFrameBodyCaption, useWidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { getPreferredLanguage, t } from '@/text';
import { usageSignatureAccent } from '../usageAccent';
import { resolveUsageShownCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import {
  usageDotGridPresentation,
  usageGridFrame,
  usageGridTooltip,
  usageHeatmapPresentation,
} from '../usageGridPresentation';
import {
  createUsageHourRhythmSeries,
  usageSeriesTooltip,
} from '../usageSeriesPresentation';
import {
  UsageBodyInsufficient,
  UsageBodyReadFailed,
  UsageBodyReading,
  UsageCoverageLine,
  isUsageReadFailed,
  isUsageReadOutstanding,
  useUsageAnalyticsView,
  useUsagePluginTheme,
  type UsageBodyProps,
  UsageBodyNothingYet,
  joinUsageCaption, useUsageCardCaptionFacts,
} from './usageBodyKit';
import { useUsageAgentRecordingBuckets, useUsageWidgetPageNothingRecorded } from './usageWidgetBatch';
import { UsageSkyStyleBody, UsageWeekTideStyleBody, UsageDaylightStyleBody, USAGE_RHYTHM_CHART_STYLE_NAME } from './UsageChartStyleBodies';
import { CALENDAR_STYLE_NAME, UsageCalendarArtStyleBody } from './UsagePlanetFamilyBodies';
import { usageActiveDayBasis, usageChartValuesLabels } from './usageChartHost';
import { USAGE_RHYTHM_HOURS_CHART, usageRhythmSpacing, usageRhythmStyles } from './usageBodyReadingRoom';
import { isUsageCalendarArtStyle, isUsageRhythmOriginalStyle } from './usageRhythmStyle';

/**
 * The frame's name for a Rhythm Style while its first read is in flight: the same name its body lends once it mounts,
 * so the card never arrives as "Rhythm" and turns into "Sky of days" (review 77B V17).
 */
export function UsageRhythmStyleIdentity(props: Readonly<{ style: string | undefined }>) {
  const style = props.style;
  const key = style === undefined ? null : Object.hasOwn(USAGE_RHYTHM_CHART_STYLE_NAME, style)
    ? USAGE_RHYTHM_CHART_STYLE_NAME[style as keyof typeof USAGE_RHYTHM_CHART_STYLE_NAME]
    : isUsageCalendarArtStyle(style) ? CALENDAR_STYLE_NAME[style] : null;
  const title = key === null ? null : t(key);
  const identity = React.useMemo(() => title === null ? null : { title }, [title]);
  useWidgetFrameBodyIdentity(identity);
  return null;
}

/** One body per widget: its Style own-input picks the encoding of the same question. */
export function UsageRhythmWidget(props: UsageBodyProps) {
  const style = props.presentation?.style;
  if (isUsageRhythmOriginalStyle(style)) return <UsageRhythmWidgetOriginal {...props} />;
  if (style === 'sky') return <UsageSkyStyleBody {...props} />;
  if (style === 'weekTide') return <UsageWeekTideStyleBody {...props} />;
  if (style === 'daylight') return <UsageDaylightStyleBody {...props} />;
  if (isUsageCalendarArtStyle(style)) return <UsageCalendarArtStyleBody {...props} style={style} />;
  return <UsageRhythmWidgetOriginal {...props} />;
}

/**
 * "When you work": the active-days calendar beside the weekday × hour rhythm, both read from the same
 * admitted activity facts in the query's own calendar (fixed offset, Monday weeks).
 */
function UsageRhythmWidgetOriginal(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const chartTheme = useUsagePluginTheme();
  const view = useUsageAnalyticsView(props.slice, props.query);
  const width = useWidgetPresentation()?.geometry?.width;
  const accent = usageSignatureAccent(theme);
  const activity = view?.activity;
  const language = getPreferredLanguage();
  const recordedBucketStarts = useUsageAgentRecordingBuckets(props.query);
  const calendar = React.useMemo(() => {
    const range = resolveUsageShownCalendarRange(props.query, props.slice.accounting?.coverage, props.slice.accounting, props.slice.accountingObservationRange);
    return activity && range ? usageHeatmapPresentation({ calendarDays: activity.calendarDays, mode: 'daily', range,
      coverage: props.slice.accounting?.coverage, recordedBucketStarts, accentColor: accent, emptyColor: theme.colors.surface.inset }) : null;
  }, [activity, props.query, props.slice.accounting, props.slice.accountingObservationRange, recordedBucketStarts, accent, theme.colors.surface.inset, language]);
  const hasCalendar = (activity?.calendarDays.length ?? 0) > 0;
  const hasRhythm =
    (view?.punchCard.total ?? 0) > 0 || (view?.hourRhythm.total ?? 0) > 0;
  const streak = readUsageStreak(view?.hero.longestStreakDays, props.slice.accounting?.coverage);
  const pageNothingRecorded = useUsageWidgetPageNothingRecorded();
  // The caption line always says something: the streak once there is one, otherwise the period (never a blank line),
  // then what an active day is here: a day with recorded usage (W2).
  const { period } = useUsageCardCaptionFacts(props.query);
  useWidgetFrameBodyCaption(joinUsageCaption(streak && streak.days > 0
    ? streak.bound === 'at_least' ? [t('usage.board.charts.recordStreak'), t('usage.board.page.atLeast'),
      t('usage.board.recap.daysValue', { count: streak.days })].join(' ')
      : t('usage.board.howYouWork.longestStreak', { count: streak.days })
    : period,
    usageActiveDayBasis('usage')));
  if (!view || !activity || (!hasCalendar && !hasRhythm)) {
    if (isUsageReadOutstanding(props.slice, ['accounting']))
      return <UsageBodyReading testID={`${props.testID}.loading`} />;
    if (isUsageReadFailed(props.slice, ['accounting']))
      return <UsageBodyReadFailed slice={props.slice} sources={['accounting']} testID={props.testID} onRetry={props.model.refresh} />;
    // Nothing was recorded in the period: the page says so once; this card keeps one quiet line.
    if (pageNothingRecorded) return <UsageBodyNothingYet testID={props.testID} />;
    return (
      <UsageBodyInsufficient
        testID={`${props.testID}.empty`}
        title={t('usage.board.howYouWork.rhythmEmptyTitle')}
        reason={t('usage.board.howYouWork.rhythmEmptyReason')}
      />
    );
  }
  const matrix = width === undefined || width >= USAGE_RHYTHM_MATRIX_MIN_WIDTH_PX;
  return (
    <UsageRhythmChart theme={chartTheme} width={width} testID={props.testID}
      label={t('usage.workRhythm')} values={{ ...usageChartValuesLabels(), valueColumn: t('usage.events') }}
      spacing={usageRhythmSpacing(theme)}
      headings={{
        calendar: <Text style={usageRhythmStyles.heading}>{t('usage.board.howYouWork.activeDays')}</Text>,
        weekdayHour: <Text style={usageRhythmStyles.heading}>{t('usage.board.howYouWork.weekdayHour')}</Text>,
        byHour: <Text style={usageRhythmStyles.heading}>{t('usage.board.howYouWork.byHour')}</Text>,
      }}
      calendar={hasCalendar && calendar ? {
        ...calendar,
        renderCell: usageGridTooltip(accent, 'usage-heatmap-cell-trigger', t('usage.board.howYouWork.activeDays')),
        renderFrame: calendar.layout === 'strip' ? undefined : usageGridFrame,
      } : undefined}
      punch={hasRhythm && matrix ? {
        ...usageDotGridPresentation(view.punchCard, accent, theme.colors.border.default),
        renderCell: usageGridTooltip(accent, 'usage-punchcard-cell-trigger', t('usage.board.howYouWork.weekdayHour')),
      } : undefined}
      hours={hasRhythm && (width === undefined || !matrix) ? {
        label: t('usage.workRhythm'),
        series: createUsageHourRhythmSeries(view.hourRhythm, accent, theme.colors.border.default),
        ...USAGE_RHYTHM_HOURS_CHART,
        renderBucket: usageSeriesTooltip(accent, 'usage-rhythm-hour-trigger', { label: t('usage.board.howYouWork.byHour') }),
      } : undefined}
      footer={<UsageCoverageLine
        testID={`${props.testID}.coverage`}
        slice={props.slice}
        sources={['accounting']}
        onRetry={props.model.refresh}
      />} />
  );
}
