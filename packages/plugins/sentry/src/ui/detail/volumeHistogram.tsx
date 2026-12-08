import * as React from 'react';
import {
  Chart,
  Row,
  Select,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  formatTriageCountV1 as formatNumber,
  formatTriageTimestampV1 as formatTimestamp,
} from '@happier-dev/triage-protocol/v1';

import type { SentryEventTrendPointV1 } from '../../detail/detailProjection.js';

export type SentryVolumeWindowV1 = '24h' | '14d';

const HEADER_ROW_STYLE = Object.freeze({
  justifyContent: 'space-between' as const,
  flexWrap: 'wrap' as const,
});

export function OccurrenceVolumeHistogram({
  eventTrend,
  eventTrend14d,
  locale,
  nowMs,
}: Readonly<{
  eventTrend?: readonly SentryEventTrendPointV1[];
  eventTrend14d?: readonly SentryEventTrendPointV1[];
  locale: string;
  nowMs: number;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const has24h = eventTrend !== undefined && eventTrend.length > 0;
  const has14d = eventTrend14d !== undefined && eventTrend14d.length > 0;

  const [selectedWindow, setSelectedWindow] = React.useState<SentryVolumeWindowV1>('24h');

  if (!has24h && !has14d) return null;

  const activeWindow: SentryVolumeWindowV1 = selectedWindow === '14d' && has14d
    ? '14d'
    : has24h
      ? '24h'
      : '14d';
  const points = activeWindow === '14d' ? (eventTrend14d ?? []) : (eventTrend ?? []);
  if (points.length === 0) return null;

  let total = 0;
  let peak = 0;
  for (const point of points) {
    total += point.count;
    if (point.count > peak) peak = point.count;
  }

  const windowLabel = activeWindow === '14d'
    ? text('plugins.sentry.ui.spread.window14d', 'Last 14 days')
    : text('plugins.sentry.ui.spread.window', 'Last 24 hours');
  const seriesLabel = activeWindow === '14d'
    ? text('plugins.sentry.ui.spread.trend14d', 'Events per day')
    : text('plugins.sentry.ui.spread.trend', 'Events per hour');
  const formattedTotal = formatNumber(locale, total, 'compact');
  const formattedPeak = formatNumber(locale, peak, 'compact');
  const summaryText = text(
    'plugins.sentry.ui.spread.volumeSummary',
    '{total} total · peak {peak}',
    { total: formattedTotal, peak: formattedPeak },
  );
  const accessibleLabel = `${seriesLabel} · ${windowLabel}: ${summaryText}`;

  return (
    <Stack gap="xsmall" testID="sentry-volume-histogram">
      <Row gap="small" align="center" style={HEADER_ROW_STYLE}>
        <Row gap="small" align="center">
          <Text variant="micro" tone="secondary" value={windowLabel} />
          <Text variant="micro" tone="neutral" value={summaryText} />
        </Row>
        {has24h && has14d
          ? (
            <Select
              presentation="segmented"
              compact
              label={text('plugins.sentry.ui.spread.windowSelector', 'Volume window')}
              value={activeWindow}
              onChange={(next) => {
                if (next === '24h' || next === '14d') setSelectedWindow(next);
              }}
              options={[
                { value: '24h', label: text('plugins.sentry.ui.spread.toggle24h', '24h') },
                { value: '14d', label: text('plugins.sentry.ui.spread.toggle14d', '14d') },
              ]}
              testID="sentry-volume-window"
            />
          )
          : null}
      </Row>
      <Chart
        style="bar"
        label={accessibleLabel}
        testID="sentry-volume-chart"
        points={points.map((point) => ({
          x: formatTimestamp(locale, point.atMs, 'relative', nowMs),
          y: point.count,
        }))}
      />
    </Stack>
  );
}
