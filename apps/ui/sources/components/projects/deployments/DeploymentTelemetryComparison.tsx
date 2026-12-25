import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { DatabaseCaptureEndpointCursorV1 } from '@happier-dev/database-protocol';
import {
  formatTelemetryMetric,
  formatTelemetryRoute,
  telemetryComparisonReasons,
  telemetryWidgetComparedMeasure,
} from '@happier-dev/plugins-telemetry/capture-views';

import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';

import { readDeploymentActionError } from './deploymentActionOutcome';
import { TelemetryChartHead } from './TelemetryChartHead';
import { telemetryCaptureFailure, telemetryCompareRecoveryReason, type TelemetryCaptureReads } from './telemetryCaptureReads';

type RouteMetric = 'p95' | 'errorRate';
type Metric = RouteMetric | 'heap';
type Result = Awaited<ReturnType<TelemetryCaptureReads['compareService']>>;
type Outcome = Readonly<{ kind: 'result'; result: Result }>
  | Readonly<{ kind: 'failed'; error: unknown }>;
type ComparisonProps = Readonly<{
  reads: TelemetryCaptureReads;
  lifetime: ServerAccountScopeLifetime;
  serviceName: string;
  route?: Pick<DatabaseCaptureEndpointCursorV1, 'method' | 'route'>;
  windowMs: number;
  locale: string;
}>;

const DATE_OPTIONS: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
const CHANGE_OPTIONS: Intl.NumberFormatOptions = { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' };

/** Both Environment placements render this comparison for the selected route or service metric. */
export function DeploymentTelemetryComparison(props: ComparisonProps) {
  const { route, serviceName, windowMs } = props;
  const [routeMetric, setRouteMetric] = React.useState<RouteMetric>('p95');
  const metric = route ? routeMetric : 'heap';
  return (
    <View style={styles.section}>
      {route ? (
        <>
          <Text variant="label">{formatTelemetryRoute(route)}</Text>
          <SegmentedTabBar<RouteMetric>
            role="radiogroup"
            accessibilityLabel={t('deploymentTelemetry.comparison.measure')}
            activeTabId={routeMetric}
            onSelectTab={setRouteMetric}
            segmentSizing="content"
            tabs={[
              { id: 'p95', label: t('deploymentTelemetry.metrics.duration') },
              { id: 'errorRate', label: t('deploymentTelemetry.metrics.errorRate') },
            ]}
          />
        </>
      ) : null}
      <ComparisonRead {...props} metric={metric} key={JSON.stringify([serviceName, route?.method, route?.route, metric, windowMs])} />
    </View>
  );
}

function ComparisonRead({ reads, lifetime, serviceName, route, metric, windowMs, locale }: ComparisonProps & Readonly<{ metric: Metric }>) {
  const [attempt, setAttempt] = React.useState<Readonly<{ reads: TelemetryCaptureReads; pending: boolean; outcome?: Outcome }>>();
  const current = attempt?.reads === reads ? attempt : undefined;
  const flight = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    const retirement = lifetime.onRetire(() => {
      flight.current?.abort();
      setAttempt(undefined);
    });
    return () => {
      flight.current?.abort();
      flight.current = null;
      retirement.dispose();
    };
  }, [lifetime, reads]);

  const compare = async () => {
    if (flight.current || !lifetime.isCurrent()) return;
    const measure = telemetryWidgetComparedMeasure(metric, route ?? null);
    if (!measure) return;
    const controller = new AbortController();
    flight.current = controller;
    setAttempt({ reads, pending: true, outcome: current?.outcome });
    let outcome: Outcome;
    try {
      outcome = { kind: 'result', result: await reads.compareService(serviceName, measure, windowMs, controller.signal) };
    } catch (error) {
      outcome = { kind: 'failed', error };
    }
    if (controller.signal.aborted) return;
    flight.current = null;
    setAttempt({ reads, pending: false, outcome });
  };

  const outcome = current?.outcome;
  return (
    <View style={styles.detail}>
      {outcome?.kind === 'result' ? <ComparisonDetail result={outcome.result} metric={metric} locale={locale} /> : null}
      {outcome?.kind === 'failed' ? <ComparisonFailure error={outcome.error} /> : null}
      <TextLinkButton testID="project-deployments.telemetry.compare"
        label={current?.pending ? t('deploymentTelemetry.comparison.comparing') : outcome
          ? t('deploymentTelemetry.comparison.rerun')
          : t('deploymentTelemetry.comparison.start')}
        disabled={current?.pending} onPress={compare} size="meta" />
    </View>
  );
}

function ComparisonFailure({ error }: Readonly<{ error: unknown }>) {
  const failure = telemetryCaptureFailure(error);
  const refused = readDeploymentActionError(error);
  const reason = telemetryCompareRecoveryReason(failure.code) ?? (refused.kind === 'refused' && refused.code !== 'unknown_error'
    ? presentActionFailureOutcome(refused.failure ?? { errorCode: refused.code, error: refused.code }, 'deployment').reason
    : null);
  return <SurfaceStateCard kind="unavailable" size="line"
    title={t('deploymentTelemetry.comparison.unavailable')}
    reason={reason} diagnosticCode={failure.code} diagnosticDetail={formatActionFailureDetails(failure)} />;
}

function ComparisonDetail({ result, metric, locale }: Readonly<{ result: Result; metric: Metric; locale: string }>) {
  const delta = result.status === 'comparable' && result.changePercent !== null
    ? formatWithCachedNumberFormatter(result.changePercent / 100, locale, CHANGE_OPTIONS)
    : null;
  return (
    <View style={styles.detail} testID={`project-deployments.telemetry.comparison.${result.status}`} accessibilityLiveRegion="polite">
      {result.status === 'inconclusive' ? (
        <>
          <Text variant="label">{t('deploymentTelemetry.comparison.inconclusive')}</Text>
          {telemetryComparisonReasons(result.reasons, key => t(`deploymentTelemetry.comparison.${key}`))
            .map(reason => <Text key={reason} variant="meta" style={styles.meta}>{reason}</Text>)}
        </>
      ) : delta ? (
        <TelemetryChartHead title={t('deploymentTelemetry.comparison.change')} latest={delta} detail={null} />
      ) : result.fromZero === 'regression' ? (
        <Text testID="project-deployments.telemetry.comparison.fromZero" variant="label">
          {t('deploymentTelemetry.comparison.errorsStarted')}
        </Text>
      ) : result.changePercentUnavailableReason ? (
        <Text testID="project-deployments.telemetry.comparison.changePercentUnavailable" variant="meta" style={styles.meta}>
          {telemetryComparisonReasons([result.changePercentUnavailableReason], key => t(`deploymentTelemetry.comparison.${key}`))[0]}
        </Text>
      ) : null}
      <ComparisonEvidence title={t('deploymentTelemetry.product.impact.before')} evidence={result.before}
        metric={metric} locale={locale} />
      <ComparisonEvidence title={t('deploymentTelemetry.product.impact.after')} evidence={result.after}
        metric={metric} locale={locale} />
    </View>
  );
}

/** A release is named by the version it reported; without one, its time says which it is. */
function ComparisonEvidence({ title, evidence, metric, locale }: Readonly<{
  title: string; evidence: Result['before']; metric: Metric; locale: string;
}>) {
  const measurement = evidence?.measurements;
  if (!measurement) return null;
  const versions = [...new Set(measurement.producers.flatMap(producer => producer.serviceVersion ? [producer.serviceVersion] : []))];
  const window = measurement.observedWindow ?? measurement.window;
  const timestamp = (at: number) => formatWithCachedDateTimeFormatter(at, locale, DATE_OPTIONS);
  const detail = [...(versions.length ? [versions.join(', ')] : []), `${timestamp(window.since)} – ${timestamp(window.until)}`].join(' · ');
  return <TelemetryChartHead title={title} latest={formatTelemetryMetric(metric, measurement.value ?? null, locale)} detail={detail} />;
}

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.space.s8 },
  detail: { gap: theme.space.s6 },
  meta: { color: theme.colors.text.secondary },
}));
