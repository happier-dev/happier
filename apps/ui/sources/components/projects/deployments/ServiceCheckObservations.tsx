import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { TelemetryKeyFlowConfigV1 } from '@happier-dev/database-protocol';
import { StackedSeriesChart } from '@happier-dev/plugin-ui/presentation';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatExactChartTime } from '@/utils/datetime/formatMoment';

import { formatServiceCheckMoment } from './formatServiceCheckMoment';
import { ServiceCheckBars, type ServiceCheckBarCell } from './ServiceCheckBars';
import {
  formatServiceCheckKeyFlowLimit,
  formatServiceCheckKeyFlowValue,
  formatServiceCheckLatency,
  formatServiceCheckMeasurement,
  formatServiceCheckShare,
  formatServiceCheckUnit,
  readServiceCheckRecent,
  serviceCheckAverageLatency,
  serviceCheckHistoryStrip,
  serviceCheckKeyFlowMeasureWord,
  serviceCheckMeasurementWord,
  serviceCheckRecentBars,
  serviceCheckStatusTone,
  serviceCheckDisclosure,
  serviceCheckStatusWord,
  serviceCheckTodayUptime,
  serviceCheckUptimeText,
  type ServiceCheckFacts,
} from './serviceCheckPresentation';

const k = 'projects.deployments.services' as const;
const m = 'projects.deployments.monitoring' as const;

type Checks = ServiceCheckFacts['checks'];
const formatLatency = formatServiceCheckLatency;
const formatSpan = (ms: number) => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${formatServiceCheckUnit(hours, 'hour')} ${formatServiceCheckUnit(minutes % 60, 'minute')}`
    : formatServiceCheckUnit(minutes, 'minute');
};
/** One page of retained results at a time; Older shows the next. */
const RESULTS_PAGE = 10;
/** The page's recent checks (MONITOR-LAB-1115 A3): its bars, the response chart and the average read the last 60. */
const PAGE_RESULTS = 60;
/** The narrowest column a fact reads in at title size on one line ("34 hr 22 min", "99.98%"). */
const FACT_MIN_WIDTH_PX = 128;
const percentText = (percent: number | null) => serviceCheckUptimeText(percent) ?? '—';
const formatDay = (ms: number) =>
  formatWithCachedDateTimeFormatter(ms, undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * What a Check has observed (pfc-redesign rdDet-chk, lab A3): whether it is failing first, its last checks as bars, the
 * latest figures, its response over time, each target's 30 days and its recent results. One body for the person's own
 * Check and for a colleague's on a shared Environment; every fact is the health owner's, and nothing here acts.
 */
export function ServiceCheckObservations(props: Readonly<{
  facts: ServiceCheckFacts;
  /** The target whose results lead the page; null before its first result. */
  shown: Checks[number] | null;
  /** The shown target's saved Key flow, where the reader has it. */
  keyFlow: TelemetryKeyFlowConfigV1 | null;
  enabled: boolean;
  stale: boolean;
  causeText: string | null;
  /** Said in place of a cause the reader does not receive. */
  note?: string;
  /** The Machine the results came from, by name. */
  observerName: string | null;
  nowMs: number;
  /** Only the last result is kept (a check the Home runs by itself): no bars, figures or history to show. */
  latestOnly?: boolean;
  /** Where the latest figure comes from (a spend estimate's basis). */
  factsNote?: string;
  /** A Key flow's own trend, after the figures. */
  trend?: React.ReactNode;
}>) {
  const { facts, shown, keyFlow: shownKeyFlow, enabled, stale, causeText, note, observerName, nowMs, factsNote, latestOnly = false } = props;
  const displayedCause = note ?? causeText;
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const failing = enabled && !stale && serviceCheckStatusTone(facts.status) !== null;
  const statusText = enabled ? serviceCheckStatusWord(facts.status) : t(`${k}.paused`);
  const measured = shownKeyFlow !== null || shown?.result.measurements !== undefined;
  const lastTone = shown ? serviceCheckStatusTone(shown.result.status) : null;
  const recent = shown ? readServiceCheckRecent(shown) : null;
  const latencies = recent
    ? recent.results.slice(0, PAGE_RESULTS).flatMap((result) => (result.latencyMs === undefined ? [] : [result])).reverse()
    : [];
  const average = recent ? serviceCheckAverageLatency(recent, PAGE_RESULTS) : null;
  const today = shown?.history ? serviceCheckTodayUptime(shown.history, nowMs) : null;
  const heroBars = serviceCheckRecentBars(recent, PAGE_RESULTS);
  const heroCells = heroBars.bars.map((bar): ServiceCheckBarCell => ({
    key: bar.key, tone: bar.tone,
    label: bar.observedAt === null ? t('projects.deployments.healthNotChecked') : formatServiceCheckMoment(bar.observedAt),
    ...(bar.status ? { valueLabel: serviceCheckStatusWord(bar.status) } : {}),
  }));
  const heroKept = heroBars.bars.filter((bar) => bar.observedAt !== null).length;
  const [resultsShown, setResultsShown] = React.useState(RESULTS_PAGE);
  // The facts go two to a row where their columns would squeeze a value onto two lines (a details pane, a phone).
  const [factsWidth, setFactsWidth] = React.useState<number | null>(null);
  // Response, its average, today's and the 30-day uptime (lab A3); the state and when it was checked stand under the bars.
  const stripFacts: FactStripFact[] = [
    ...(!stale && recent?.failingSince !== null && recent?.failingSince !== undefined
      ? [
          {
            key: 'failingFor',
            label: t(`${k}.failingFor`),
            value: formatSpan(nowMs - recent.failingSince),
            tone: lastTone === 'danger' ? 'danger' as const : 'attention' as const,
            ...(recent.failureStreak !== null ? { detail: t(`${k}.failureStreak`, { count: recent.failureStreak }) } : {}),
          },
        ]
      : []),
    ...(measured ? measuredFacts(shownKeyFlow, shown?.result.measurements,
      shown?.result.status === 'unknown' ? causeText : null) : [
      {
        key: 'response',
        label: t(`${k}.response`),
        value: shown?.result.latencyMs === undefined || !shown ? '—' : formatLatency(shown.result.latencyMs),
        ...(shown?.result.latencyMs === undefined ? {} : { detail: t(`${m}.latest`) }),
      },
      {
        key: 'average',
        label: t(`${m}.average`),
        value: average ? formatLatency(average.averageMs) : '—',
        ...(average ? { detail: t(`${m}.averageDetail`, { count: average.count }) } : {}),
      },
    ]),
    {
      key: 'today',
      label: t(`${m}.uptimeToday`),
      value: percentText(today),
      detail: t(`${m}.uptimeTodayDetail`),
    },
    {
      key: 'uptime',
      label: t(`${m}.uptime`),
      value: percentText(facts.uptimePercent),
      detail: t(`${m}.uptimeDays`),
    },
  ];

  return (
    <>
      {failing ? (
        <ItemGroup surface="none"><View style={styles.aligned}><AttentionBanner
          testID="services.check.failing" placement="inline"
          tone={serviceCheckStatusTone(facts.status) ?? 'warning'}
          // Down is a target that cannot answer; a check that answers and breaks its rule is failing (D33).
          title={t(facts.status === 'down' ? `${m}.checkDownTitle` : `${k}.checkFailingTitle`)}
          {...(displayedCause ? { description: displayedCause } : {})}
        /></View></ItemGroup>
      ) : null}
      {shown && !latestOnly ? (
        <ItemGroup surface="none" testID="services.check.recent">
          <View style={styles.hero}>
            <ServiceCheckBars cells={heroCells} slots={PAGE_RESULTS} size="full" label={t(`${m}.columnRecent`, { count: PAGE_RESULTS })}
              partialLead={heroBars.partialLead} decorative={false} testID="services.check.recent.bars" />
            <View style={styles.caption}>
              <Text variant="meta" style={styles.captionText}>{heroKept > 0 ? t(`${m}.heroOldest`, { count: heroKept }) : ''}</Text>
              <Text variant="meta" style={styles.captionText}>
                {stale
                  ? t(`${m}.staleState`, { time: formatServiceCheckMoment(shown.result.observedAt, nowMs) })
                  : serviceCheckDisclosure(shown.result) ?? [statusText, t(`${m}.checkedAt`, { time: formatServiceCheckMoment(shown.result.observedAt) })].join(' · ')}
              </Text>
            </View>
          </View>
        </ItemGroup>
      ) : null}
      {latestOnly ? null : <ItemGroup surface="none" testID="services.check.facts">
        <View style={styles.aligned}><View onLayout={(event) => setFactsWidth(Math.round(event.nativeEvent.layout.width))}>
          <FactStrip facts={stripFacts} layout="columns" scale="headline"
            narrow={factsWidth !== null && factsWidth < stripFacts.length * FACT_MIN_WIDTH_PX} />
        </View>
        {factsNote ? <Text variant="meta" style={styles.captionText}>{factsNote}</Text> : null}</View>
      </ItemGroup>}
      {props.trend}
      {latencies.length >= 2 && !measured ? (
        <ItemGroup title={t(`${m}.responseTime`)} action={<Text variant="meta" style={styles.captionText}>
          {t(`${m}.responseSpan`, { count: latencies.length })}</Text>} surface="none" testID="services.check.response">
          <View style={styles.aligned}><StackedSeriesChart
            theme={pluginTheme}
            label={t(`${m}.responseTime`)}
            series={[{
              id: 'latency',
              label: t(`${k}.response`),
              color: theme.colors.text.secondary,
              points: latencies.map((result) => ({ id: String(result.observedAt), x: result.observedAt, y: result.latencyMs ?? null,
                label: formatServiceCheckMoment(result.observedAt) })),
            }]}
            variant="line"
            size="full"
            coordinateFormatter={formatExactChartTime}
            showLegend={false}
            showReadout={false}
            {...(average ? { reference: { value: average.averageMs, label: t(`${m}.average`) } } : {})}
          /></View>
        </ItemGroup>
      ) : null}
      {facts.checks.map((check) => {
        const strip = check.history ? serviceCheckHistoryStrip(check.history, nowMs) : null;
        if (!strip) return null;
        // The strip's left edge is its oldest day; a check younger than the window says when its checks began (lab A3).
        const firstObserved = strip.findIndex((day) => day.tone !== 'unobserved');
        const began = firstObserved > 0 ? t(`${m}.noChecksBefore`, { day: formatDay(strip[firstObserved]!.dayStartAt) }) : null;
        return (
          <ItemGroup key={check.checkId} title={t(`${k}.lastDays`)} surface="none" testID={`services.check.history.${check.checkId}`}
            {...(began ? { action: <Text variant="meta" style={styles.captionText}>{began}</Text> } : {})}>
            <View style={styles.hero}>
              <ServiceCheckBars
                size="tile"
                slots={strip.length}
                label={t(`${k}.lastDays`)}
                decorative={false}
                cells={strip.map((day): ServiceCheckBarCell => ({
                  key: String(day.dayStartAt),
                  tone: day.tone,
                  label: formatDay(day.dayStartAt),
                  valueLabel: day.uptimePercent === null ? t('projects.deployments.healthNotChecked') : `${day.uptimePercent}%`,
                }))}
              />
              <View style={styles.caption}>
                <Text variant="meta" style={styles.captionText}>{formatDay(strip[0]!.dayStartAt)}</Text>
                <Text variant="meta" style={styles.captionText}>{t(`${m}.today`)}</Text>
              </View>
            </View>
          </ItemGroup>
        );
      })}
      {latestOnly && !shown ? (
        <ItemGroup surface="none" title={t(`${k}.lastResult`)} testID="services.check.results">
          <Item testID="services.check.result.none" title={statusText} mode="info" />
        </ItemGroup>
      ) : null}
      {recent ? (
        <ItemGroup
          // Results are records the person reads down: a flat list with its section title, no card (lab A3; owner 11-15).
          surface="none"
          title={t(latestOnly ? `${k}.lastResult` : `${k}.recentResults`)}
          {...(latestOnly ? {} : { description: t(recent.partial ? `${k}.recentResultsPartial` : `${k}.recentResultsBody`) })}
          testID="services.check.results"
        >
          {recent.results.slice(0, resultsShown).map((result) => (
            <Item
              key={result.observedAt}
              testID={`services.check.result.${result.observedAt}`}
              // The result's word in its tone through the shared Status (as Checks list rows draw it; FIDELITY G6b).
              title={<InlineStatus tone={serviceCheckStatusTone(result.status) ?? 'secondary'} label={serviceCheckStatusWord(result.status)} />}
              // When, what it answered and from where on line 2; the response alone on the right, the same short value
              // on every row so a phone never switches one row to stacked facts (lab A3 recent results).
              subtitle={[
                formatServiceCheckMoment(result.observedAt),
                result.cause?.httpStatus === undefined ? null : String(result.cause.httpStatus),
                // A measured check (a Key flow) says its error share beside its time (lab p7Flows detail).
                result.measurements?.errorRate === undefined ? null
                  : t(`${m}.keyFlowErrorShare`, { percent: formatServiceCheckShare(result.measurements.errorRate) }),
                observerName ? t(`${k}.resultFrom`, { machine: observerName }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              detail={result.latencyMs === undefined ? undefined : formatLatency(result.latencyMs)}
              mode="info"
            />
          ))}
        </ItemGroup>
      ) : null}
      {recent && recent.results.length > resultsShown ? (
        <ItemGroup surface="none" header="none">
          <SectionActionButton
            testID="services.check.results.older"
            title={t('projects.deployments.pageOlder')}
            icon="caret-right"
            onPress={() => setResultsShown((count) => count + RESULTS_PAGE)}
          />
        </ItemGroup>
      ) : null}
    </>
  );
}

/**
 * A measured check's latest value beside its limit, then its latest error share (lab p7Flows detail): both from the
 * persisted result's measurements. Without its saved flow (a colleague's Key flow) the result names its own measure and
 * no limit is known. Unknown keeps the slot with an em dash and says why, never a zero.
 */
function measuredFacts(
  config: TelemetryKeyFlowConfigV1 | null,
  measured: NonNullable<Checks[number]['result']['measurements']> | undefined,
  unknownCause: string | null,
): FactStripFact[] {
  const errorsMeasured = config ? config.measure.kind === 'route' && config.measure.statistic === 'errorRate' : measured?.measure === 'errorRate';
  const latest = !measured || measured.value === undefined ? null
    : config ? formatServiceCheckKeyFlowValue(config, measured.value) : formatServiceCheckMeasurement(measured);
  const facts: FactStripFact[] = [{
    key: 'response',
    label: config ? serviceCheckKeyFlowMeasureWord(config) : measured ? serviceCheckMeasurementWord(measured) : t(`${k}.response`),
    value: latest ?? '—',
    detail: unknownCause ?? (latest === null ? undefined
      : config ? t(`${m}.keyFlowLatestLimit`, { limit: formatServiceCheckKeyFlowLimit(config) }) : t(`${m}.latest`)),
  }];
  if (!errorsMeasured && (config ? config.measure.kind === 'route' : measured?.errorRate !== undefined)) {
    facts.push({ key: 'errors', label: t(`${m}.keyFlowErrors`),
      value: measured?.errorRate === undefined ? '—' : formatServiceCheckShare(measured.errorRate),
      detail: measured?.errorRate === undefined ? undefined : t(`${m}.latest`) });
  }
  return facts;
}

const styles = StyleSheet.create((theme) => ({
  // Bars, figures and charts start where the section titles do.
  aligned: { paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
  hero: { gap: theme.space.s8, paddingHorizontal: PAGE_LIST_METRICS.headingOpticalInsetPx },
  caption: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space.s12 },
  captionText: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
