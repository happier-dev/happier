import * as React from 'react';
import {
  Card,
  RankedRows,
  Row,
  Stack,
  Text,
  usePluginTheme,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import { formatTriageCountV1 as formatNumber } from '@happier-dev/triage-protocol/v1';

import type { SentryProjectedTagV1 } from '../../detail/detailProjection.js';

/** Triage-relevant tags surfaced first in the compact distribution summary. */
const PRIORITY_TAG_KEYS: readonly string[] = Object.freeze([
  'environment',
  'release',
  'browser',
  'browser.name',
  'os',
  'os.name',
  'device',
  'runtime',
  'runtime.name',
  'level',
]);

const PRIORITY_RANK = new Map<string, number>(
  PRIORITY_TAG_KEYS.map((key, index) => [key, index] as const),
);

const MAX_DISTRIBUTION_TAGS = 4;
const MAX_VALUES_PER_TAG = 4;

const HEADER_ROW_STYLE = Object.freeze({
  justifyContent: 'space-between' as const,
});

type DistributionRow = Readonly<{
  id: string;
  label: string;
  count: number;
}>;

type DistributionCard = Readonly<{
  key: string;
  title: string;
  total: number;
  rows: readonly DistributionRow[];
}>;

function selectDistributionCards(tags: readonly SentryProjectedTagV1[]): readonly DistributionCard[] {
  const candidates: Array<{ rank: number; order: number; card: DistributionCard }> = [];

  for (let order = 0; order < tags.length; order += 1) {
    const tag = tags[order];
    if (tag === undefined) continue;
    const countedValues = tag.topValues.filter(
      (entry): entry is typeof entry & Readonly<{ count: number }> =>
        typeof entry.count === 'number' && Number.isFinite(entry.count) && entry.count > 0,
    );
    if (countedValues.length === 0) continue;

    const topSum = countedValues.reduce((sum, entry) => sum + entry.count, 0);
    const total = tag.totalValues !== undefined && tag.totalValues >= topSum
      ? tag.totalValues
      : topSum;
    if (total <= 0) continue;

    const rows: DistributionRow[] = countedValues
      .slice(0, MAX_VALUES_PER_TAG)
      .map((entry, index) => ({
        id: `${tag.key}:${String(index)}:${entry.value}`,
        label: entry.name ?? entry.value,
        count: entry.count,
      }));

    candidates.push({
      rank: PRIORITY_RANK.get(tag.key) ?? (PRIORITY_TAG_KEYS.length + order),
      order,
      card: {
        key: tag.key,
        title: tag.name ?? tag.key,
        total,
        rows,
      },
    });
  }

  candidates.sort((left, right) => left.rank - right.rank || left.order - right.order);
  return candidates.slice(0, MAX_DISTRIBUTION_TAGS).map((entry) => entry.card);
}

/**
 * Compact, quiet horizontal distribution bars for top issue tags.
 *
 * Consumes only the already-projected `SentryProjectedTagV1` array from the
 * single tags read (0 extra HTTP requests) and renders beneath the unclassified
 * tags disclosure banner (`SENTRY.md` §7.3a).
 */
export function TagDistributionBars({
  tags,
  locale,
}: Readonly<{
  tags: readonly SentryProjectedTagV1[];
  locale: string;
}>): React.ReactElement | null {
  const theme = usePluginTheme();
  const text = usePluginTranslation();
  const cards = React.useMemo(() => selectDistributionCards(tags), [tags]);

  if (cards.length === 0) return null;

  return (
    <Stack gap="small" testID="sentry-tag-distributions">
      {cards.map((card) => (
        <Card key={card.key} padding="small" testID={`sentry-tag-distribution-${card.key}`}>
          <Stack gap="xsmall">
            <Row gap="small" align="center" style={HEADER_ROW_STYLE}>
              <Text variant="label" value={card.title} />
              <Text
                variant="micro"
                tone="neutral"
                value={text(
                  'plugins.sentry.ui.tagDistributionTotal',
                  '{count} event(s)',
                  { count: formatNumber(locale, card.total, 'compact') },
                )}
              />
            </Row>
            <RankedRows
              theme={theme}
              size="inline"
              label={card.title}
              total={card.total}
              valueFormatter={(value) => formatNumber(locale, value, 'compact')}
              rows={card.rows.map((row) => ({
                id: row.id,
                label: row.label,
                value: row.count,
                color: theme.colors.accent,
              }))}
            />
          </Stack>
        </Card>
      ))}
    </Stack>
  );
}
