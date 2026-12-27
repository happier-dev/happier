import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import {
  formatProductCount,
  formatProductShare,
} from './productAnalyticsFormat';
import type {
  ProductRetention,
  ProductRetentionCohort,
  ProductRetentionState,
} from './productAnalyticsModel';

/** Today and the seven days before it: the eighth row is the first whose D7 has come. Older days open on demand. */
const RETENTION_ROWS = 8;
/** Stepped accent behind an observed rate, scaled to the table's highest return so the steps read apart. */
const HEAT_OPACITY = [0.06, 0.11, 0.17, 0.25, 0.34] as const;
const COHORT_DATE: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
};

/**
 * Who comes back (`telemetry.events.retention`): DAU, WAU, MAU and DAU/MAU stickiness over the last 30 days, then
 * daily cohorts by the day each visitor was first seen with the share back on D1, D7 and D30. A day that has not
 * come yet is a quiet dash, never 0%.
 */
export function ProductRetentionCard(
  props: Readonly<{
    retention: ProductRetentionState;
    actorsAvailable: boolean;
    locale: string;
    phone: boolean;
    onRetry?: () => void;
    testID: string;
  }>,
) {
  const { locale, testID } = props;
  const ready =
    props.actorsAvailable && props.retention.kind === 'ready'
      ? props.retention.retention
      : null;
  const body = (() => {
    if (!props.actorsAvailable) {
      return (
        <SurfaceStateCard
          kind="empty"
          size="line"
          title={t('deploymentTelemetry.product.retention.noActors')}
          testID={`${testID}.no-actors`}
        />
      );
    }
    if (props.retention.kind === 'reading') {
      return (
        <SurfaceStateCard
          kind="loading"
          size="line"
          title={t('common.loading')}
          testID={`${testID}.reading`}
        />
      );
    }
    if (props.retention.kind === 'failed') {
      return (
        <SurfaceStateCard
          kind="unavailable"
          size="line"
          title={t('deploymentTelemetry.product.unavailable')}
          diagnosticCode={props.retention.code}
          testID={`${testID}.unavailable`}
          {...(props.onRetry
            ? { action: { label: t('common.retry'), onPress: props.onRetry } }
            : {})}
        />
      );
    }
    if (props.retention.retention.cohorts.length === 0) {
      return (
        <SurfaceStateCard
          kind="empty"
          size="line"
          title={t('deploymentTelemetry.product.retention.empty')}
          testID={`${testID}.empty`}
        />
      );
    }
    return (
      <RetentionTable
        retention={props.retention.retention}
        locale={locale}
        phone={props.phone}
        testID={testID}
      />
    );
  })();
  return (
    <View style={styles.card} testID={testID}>
      <View style={styles.header}>
        <View style={styles.title}>
          <Text variant="heading" style={styles.ink}>
            {t('deploymentTelemetry.product.retention.title')}
          </Text>
          <Text variant="meta" style={styles.quiet}>
            {t('deploymentTelemetry.product.retention.scope')}
          </Text>
        </View>
        {ready ? (
          <View style={[styles.strip, props.phone ? styles.stripPhone : null]}>
            <Stat
              label={t('deploymentTelemetry.product.retention.dau')}
              value={formatProductCount(ready.dau, locale)}
              testID={`${testID}.dau`}
            />
            <Stat
              label={t('deploymentTelemetry.product.retention.wau')}
              value={formatProductCount(ready.wau, locale)}
              testID={`${testID}.wau`}
            />
            <Stat
              label={t('deploymentTelemetry.product.retention.mau')}
              value={formatProductCount(ready.mau, locale)}
              testID={`${testID}.mau`}
            />
            <View style={styles.pill} testID={`${testID}.stickiness`}>
              <Text variant="label" emphasis="semiBold" style={styles.tabular}>
                {formatProductShare(ready.stickiness, locale, true)}
              </Text>
              <Text variant="micro" style={styles.quiet}>
                {t('deploymentTelemetry.product.retention.stickiness')}
              </Text>
            </View>
          </View>
        ) : null}
      </View>
      {ready && ready.mau > 0 ? (
        <Text variant="meta" style={styles.quiet}>
          {t('deploymentTelemetry.product.retention.identityCoverage')}
        </Text>
      ) : null}
      {body}
    </View>
  );
}

function Stat(
  props: Readonly<{ label: string; value: string; testID: string }>,
) {
  return (
    <View style={styles.stat} testID={props.testID}>
      <Text variant="micro" style={styles.quiet}>
        {props.label}
      </Text>
      <Text variant="label" emphasis="semiBold" style={styles.tabular}>
        {props.value}
      </Text>
    </View>
  );
}

function RetentionTable(
  props: Readonly<{
    retention: ProductRetention;
    locale: string;
    phone: boolean;
    testID: string;
  }>,
) {
  const { retention, locale, phone, testID } = props;
  const [expanded, setExpanded] = React.useState(false);
  const cohorts = expanded
    ? retention.cohorts
    : retention.cohorts.slice(0, RETENTION_ROWS);
  const highest = React.useMemo(
    () =>
      Math.max(
        0,
        ...retention.cohorts.flatMap((cohort) =>
          cohort.rates.filter(
            (rate, index): rate is number =>
              rate !== null && retention.dayOffsets[index] !== 0,
          ),
        ),
      ),
    [retention],
  );
  const dayLabels = retention.dayOffsets.map((offset) =>
    t('deploymentTelemetry.product.retention.day', { offset }),
  );
  return (
    <View testID={`${testID}.table`}>
      <View style={[styles.row, styles.columns]}>
        <Text variant="micro" style={[styles.quiet, styles.cohort]}>
          {t('deploymentTelemetry.product.retention.cohort')}
        </Text>
        <Text
          variant="micro"
          numberOfLines={1}
          style={[styles.quiet, styles.users, phone ? styles.usersPhone : null]}
        >
          {t('deploymentTelemetry.product.retention.users')}
        </Text>
        {dayLabels.map((label) => (
          <Text
            key={label}
            variant="micro"
            style={[
              styles.quiet,
              styles.dayHead,
              phone ? styles.cellPhone : null,
            ]}
          >
            {label}
          </Text>
        ))}
      </View>
      {cohorts.map((cohort) => (
        <CohortRow
          key={cohort.at}
          cohort={cohort}
          dayOffsets={retention.dayOffsets}
          dayLabels={dayLabels}
          highest={highest}
          locale={locale}
          phone={phone}
          testID={`${testID}.cohort.${cohort.at}`}
        />
      ))}
      {retention.cohorts.length > RETENTION_ROWS ? (
        <View style={styles.footer}>
          <TextLinkButton
            testID={`${testID}.more`}
            tone="quiet"
            size="meta"
            onPress={() => setExpanded((open) => !open)}
            label={
              expanded
                ? t('deploymentTelemetry.product.retention.showFewer')
                : t('deploymentTelemetry.product.retention.showAll', {
                    count: retention.cohorts.length,
                  })
            }
          />
        </View>
      ) : null}
    </View>
  );
}

const CohortRow = React.memo(function CohortRow(
  props: Readonly<{
    cohort: ProductRetentionCohort;
    dayOffsets: readonly number[];
    dayLabels: readonly string[];
    highest: number;
    locale: string;
    phone: boolean;
    testID: string;
  }>,
) {
  const { cohort, locale, phone, testID } = props;
  const date = formatWithCachedDateTimeFormatter(
    cohort.at,
    locale,
    COHORT_DATE,
  );
  const users = formatProductCount(cohort.actors, locale);
  const shares = cohort.rates.map((rate) => formatProductShare(rate, locale));
  const days = props.dayLabels
    .map(
      (label, index) =>
        `${label} ${cohort.rates[index] === null ? t('deploymentTelemetry.product.retention.notYet') : shares[index]}`,
    )
    .join(', ');
  return (
    <View
      style={styles.row}
      testID={testID}
      accessible
      accessibilityLabel={t('deploymentTelemetry.product.retention.row', {
        date,
        users,
        days,
      })}
    >
      <Text
        variant="meta"
        numberOfLines={1}
        style={[styles.tabular, styles.cohort]}
      >
        {date}
      </Text>
      <Text
        variant="meta"
        numberOfLines={1}
        style={[styles.quiet, styles.users, phone ? styles.usersPhone : null]}
      >
        {users}
      </Text>
      {cohort.rates.map((rate, index) => {
        const offset = props.dayOffsets[index]!;
        const heat =
          rate !== null && rate > 0 && offset !== 0 && props.highest > 0
            ? HEAT_OPACITY[
                Math.min(
                  HEAT_OPACITY.length - 1,
                  Math.ceil((rate / props.highest) * HEAT_OPACITY.length) - 1,
                )
              ]
            : null;
        return (
          <View
            key={offset}
            style={[styles.cell, phone ? styles.cellPhone : null]}
          >
            {heat !== null ? (
              <View
                pointerEvents="none"
                style={[styles.heat, { opacity: heat }]}
              />
            ) : null}
            <Text
              variant="meta"
              numberOfLines={1}
              testID={`${testID}.d${offset}`}
              style={
                rate === null
                  ? styles.faint
                  : offset === 0
                    ? styles.quietTabular
                    : styles.tabular
              }
            >
              {shares[index]}
            </Text>
          </View>
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  card: { gap: theme.space.s12, paddingTop: theme.space.s8 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: theme.space.s12,
    flexWrap: 'wrap',
  },
  title: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s8 },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: theme.space.s16,
  },
  stripPhone: {
    width: '100%',
    justifyContent: 'space-between',
    gap: theme.space.s8,
  },
  stat: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s6 },
  pill: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: theme.space.s4,
    paddingHorizontal: theme.space.s8,
    paddingVertical: theme.space.s2,
    borderRadius: theme.borderRadius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.divider,
  },
  ink: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  faint: { color: theme.colors.text.tertiary },
  tabular: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  quietTabular: {
    color: theme.colors.text.secondary,
    fontVariant: ['tabular-nums'],
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
    minHeight: 32,
  },
  columns: {
    minHeight: 24,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.divider,
    marginBottom: theme.space.s4,
  },
  cohort: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    fontVariant: ['tabular-nums'],
  },
  users: {
    width: 80,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
    paddingRight: theme.space.s8,
  },
  usersPhone: { width: 56, paddingRight: theme.space.s4 },
  dayHead: { width: 64, textAlign: 'center' },
  cell: {
    width: 64,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: theme.borderRadius.sm,
    overflow: 'hidden',
  },
  cellPhone: { width: 46 },
  heat: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.text.link,
  },
  footer: {
    minHeight: 24,
    justifyContent: 'center',
    paddingTop: theme.space.s4,
  },
}));
