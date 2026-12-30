import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { HappierSeries } from '@happier-dev/plugin-ui/presentation';

import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { ServiceCheckListFacts } from './serviceCheckPresentation';
import { serviceCheckCollectorLatency, useServiceCheckCollectorTrend } from './useServiceCheckCollectorTrend';
import { hasServiceTrend, ServiceTrendChart } from './ServiceTrendChart';

const responsePoints = (facts: ServiceCheckListFacts): HappierSeries['points'] =>
  facts.response24h.map((point) => ({ id: String(point.observedAt), x: point.observedAt, y: point.latencyMs }));

/** Whether a check's response has a trend to draw. A Key flow's history is read apart, so its place is kept. */
export const serviceCheckHasResponseTrend = (facts: ServiceCheckListFacts): boolean =>
  facts.collectorTrend !== null || hasServiceTrend(responsePoints(facts));

/**
 * A check's response over the last 24 h (D36 2A list line, 2B card area), on the shared series chart: its retained
 * results, or for a Key flow the collector's selected history (D33, R2-B), never its retained check timings. Always ink.
 */
export const ServiceCheckResponseTrend = React.memo(
  function ServiceCheckResponseTrend(
    props: Readonly<{
      facts: ServiceCheckListFacts;
      scope: Readonly<{ serverId: string; accountId: string }>;
      label: string;
      form: 'line' | 'area';
      width?: number;
      inlineReadout?: Readonly<{ label: string; value: React.ReactNode }>;
    }>,
  ) {
    const { theme } = useUnistyles();
    const collector = useServiceCheckCollectorTrend(props.scope, props.facts.collectorTrend);
    const history = collector.kind === 'ready' ? collector.read : null;
    const points = React.useMemo((): HappierSeries['points'] => {
      const trend = props.facts.collectorTrend;
      if (!trend) return responsePoints(props.facts);
      return history?.trend.map((interval) => ({ id: JSON.stringify([interval.since, interval.until]),
        x: interval.until, y: serviceCheckCollectorLatency(trend.config, interval) })) ?? [];
    }, [history, props.facts.collectorTrend, props.facts.response24h]);
    // The response stays ink: a Key flow's history has its own window and its saved result carries the tone; a status
    // failure (a 502) is said by the State column and the cause, not by a normal latency (D8).
    const color = theme.colors.text.secondary;
    const chart = (
      <ServiceTrendChart seriesId="response" label={props.label} color={color} points={points} form={props.form}
        {...(props.width === undefined ? {} : { width: props.width })} />
    );
    if (!props.inlineReadout) return chart;
    const failure = collector.kind === 'ready' || collector.kind === 'unavailable' ? collector.failure : undefined;
    const reason = failure ? resolveActionExecutionErrorMessage(failure.error, t('common.requestFailed'),
      { safeToRetry: true, closedCodesOnly: true }) : null;
    const action = failure ? { label: t('common.retry'), onPress: failure.retry,
      testID: 'services.check.response.freshness-action' } : undefined;
    return (
      <View style={{ minWidth: 0 }}>
        <View accessible accessibilityLabel={props.inlineReadout.label}
          style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 }}>
          {chart}
          {props.inlineReadout.value}
        </View>
        {reason === null ? null : history ? (
          <SurfaceFreshnessLine reason={reason} asOf={history.trend.at(-1)?.until} action={action}
            presentation="inline" testID="services.check.response.freshness" />
        ) : (
          <SurfaceStateCard kind="unavailable" size="line" title={reason} action={action}
            testID="services.check.response.freshness" />
        )}
      </View>
    );
  },
);
