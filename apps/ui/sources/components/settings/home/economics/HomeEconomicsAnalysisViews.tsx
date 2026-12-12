import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {
  HappierDataTable,
  type HappierDataColumn,
} from '@happier-dev/plugin-ui/presentation';
import type { HomeEconomicsAnalysisV1 } from '@happier-dev/protocol/home/economics';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { homeBillingPlanTitle } from '@/components/settings/home/billing/homeBillingPresentation';
import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { HomeEconomicsReadResult } from '@/sync/api/home/apiHomeEconomics';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { HomeEconomicsMonth } from './homeEconomicsStatement';
import {
  useHomeEconomicsAnalysis,
  type HomeEconomicsAnalysisOf,
} from './useHomeEconomicsAnalysis';

type Group = Extract<
  HomeEconomicsAnalysisV1,
  { view: 'byPlan' }
>['groups'][number];
const DASH = '—';
const NO_GROUPS: readonly Group[] = Object.freeze([]);

/**
 * What a section shows while its analysis view is not ready: held rows while it is first read, the Home's refusal,
 * or a failed read with Retry. `null` once the view is ready.
 */
export function HomeEconomicsAnalysisNotice(
  props: Readonly<{
    read: HomeEconomicsReadResult<unknown> | null;
    loading: boolean;
    retry: () => void;
    month: HomeEconomicsMonth;
    testID: string;
  }>,
): React.ReactElement | null {
  const { read } = props;
  if (read?.kind === 'ready') return null;
  if (read === null) {
    return (
      <SurfaceStateCard
        testID={`${props.testID}-loading`}
        kind="loading"
        size="line"
        title={t('homeGovernance.economics.analysisLoading', {
          month: props.month.label,
        })}
      />
    );
  }
  if (read.kind === 'forbidden') {
    return (
      <SurfaceStateCard
        testID={`${props.testID}-forbidden`}
        kind="denied"
        size="line"
        title={t('homeGovernance.forbiddenTitle')}
        reason={t('homeGovernance.economics.ownersOnly')}
      />
    );
  }
  return (
    <SurfaceStateCard
      testID={`${props.testID}-failed`}
      kind="error"
      size="line"
      title={t('homeGovernance.economics.loadFailed', {
        month: props.month.label,
      })}
      action={{
        testID: `${props.testID}-retry`,
        label: t('homeGovernance.retry'),
        onPress: props.retry,
        busy: props.loading,
      }}
    />
  );
}

/** One group's net revenue: one currency in its own money, several said as such, none an em dash. */
function groupRevenue(group: Group, locale: string): string {
  if (group.revenue.length === 0) return DASH;
  if (group.revenue.length > 1)
    return t('homeGovernance.economics.mixedCurrencies');
  const [only] = group.revenue;
  return formatMinorAmount(only!.netCents, only!.currency, locale);
}

function groupCost(group: Group, locale: string): string {
  if (group.recordedCostCents === null) return DASH;
  const cost = formatMinorAmount(group.recordedCostCents, 'usd', locale);
  return group.costsPartial ? `≈${cost}` : cost;
}

/**
 * By plan and Cohorts (lab `aeEcon-P`/`-C`): the month's Accounts grouped by their recorded plan or by the month they
 * signed up, with how many paid, what they brought in and what they cost. Observed facts only.
 */
export function HomeEconomicsGroups(
  props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    view: 'byPlan' | 'cohorts';
  }>,
) {
  const { context, month, view } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getPreferredLanguage();
  const analysis = useHomeEconomicsAnalysis(context.scope, month, view);
  const groups =
    analysis.read?.kind === 'ready'
      ? (analysis.read.period as HomeEconomicsAnalysisOf<'byPlan' | 'cohorts'>)
          .groups
      : NO_GROUPS;
  const byPlan = view === 'byPlan';
  const testID = byPlan ? 'home-economics-by-plan' : 'home-economics-cohorts';
  const label = (key: string | null) =>
    byPlan
      ? homeBillingPlanTitle(key, null)
      : key === null
        ? t('homeGovernance.economics.cohortUnknown')
        : formatWithCachedDateTimeFormatter(
            Date.parse(`${key}-01T00:00:00Z`),
            locale,
            { month: 'long', year: 'numeric', timeZone: 'UTC' },
          );
  const columns = React.useMemo<HappierDataColumn[]>(
    () => [
      {
        label: byPlan
          ? t('homeGovernance.economics.colPlan')
          : t('homeGovernance.economics.colCohort'),
      },
      {
        label: t('homeGovernance.economics.colAccounts'),
        priority: 'secondary',
      },
      { label: t('homeGovernance.economics.colPaying'), priority: 'secondary' },
      { label: t('homeGovernance.economics.colRevenue'), priority: 'primary' },
      { label: t('homeGovernance.economics.colCost'), priority: 'primary' },
    ],
    [byPlan],
  );
  const notice = (
    <HomeEconomicsAnalysisNotice
      read={analysis.read}
      loading={analysis.loading}
      retry={analysis.retry}
      month={month}
      testID={testID}
    />
  );
  const header = {
    title: byPlan
      ? t('homeGovernance.economics.byPlanTitle', { month: month.label })
      : t('homeGovernance.economics.cohortsTitle', { month: month.label }),
    description: byPlan
      ? t('homeGovernance.economics.byPlanBody')
      : t('homeGovernance.economics.cohortsBody'),
  };
  if (analysis.read?.kind !== 'ready')
    return (
      <ItemGroup testID={testID} {...header}>
        {notice}
      </ItemGroup>
    );
  if (groups.length === 0) {
    return (
      <ItemGroup testID={testID}>
        <SurfaceStateCard kind="empty"
          iconName={byPlan ? 'stack' : 'users'}
          testID={`${testID}-empty`}
          title={t('homeGovernance.economics.groupsEmptyTitle', {
            month: month.label,
          })}
          reason={t('homeGovernance.economics.groupsEmptyBody')}
        />
      </ItemGroup>
    );
  }
  return (
    <ItemGroup testID={testID} {...header}>
      <View testID={`${testID}-table`}>
        <HappierDataTable
          theme={pluginTheme}
          label={header.title}
          columns={columns}
          rowIds={groups.map((group) => group.key ?? 'none')}
          rows={groups.map((group) => [
            label(group.key),
            group.observedAccounts,
            group.accountsWithPositiveRevenue,
            groupRevenue(group, locale),
            groupCost(group, locale),
          ])}
        />
      </View>
    </ItemGroup>
  );
}

type AlertsRead = HomeEconomicsAnalysisOf<'alerts'>;
type AlertRow = Readonly<{
  id: string;
  title: string;
  body: string;
  onPress?: () => void;
}>;

function alertRows(alerts: AlertsRead, openAccounts: () => void): AlertRow[] {
  const rows: AlertRow[] = [];
  if (alerts.payingAccountsAboveRevenue > 0) {
    rows.push({
      id: 'paying-above-revenue',
      onPress: openAccounts,
      title: t('homeGovernance.economics.alertPayingAboveRevenue', {
        count: alerts.payingAccountsAboveRevenue,
      }),
      body: t('homeGovernance.economics.alertPayingAboveRevenueBody'),
    });
  }
  const unpaid =
    alerts.accountsAboveRevenue - alerts.payingAccountsAboveRevenue;
  if (unpaid > 0) {
    rows.push({
      id: 'above-revenue',
      onPress: openAccounts,
      title: t('homeGovernance.economics.alertAboveRevenue', { count: unpaid }),
      body: t('homeGovernance.economics.alertAboveRevenueBody'),
    });
  }
  if (alerts.accountsWithPartialCosts > 0) {
    rows.push({
      id: 'partial-costs',
      title: t('homeGovernance.economics.alertPartialCosts', {
        count: alerts.accountsWithPartialCosts,
      }),
      body: t('homeGovernance.economics.alertPartialCostsBody'),
    });
  }
  if (alerts.incomparableAccounts > 0) {
    rows.push({
      id: 'incomparable',
      title: t('homeGovernance.economics.alertIncomparable', {
        count: alerts.incomparableAccounts,
      }),
      body: t('homeGovernance.economics.alertIncomparableBody'),
    });
  }
  if (alerts.feesEstimated) {
    rows.push({
      id: 'fees-estimated',
      title: t('homeGovernance.economics.alertFeesEstimated'),
      body: t('homeGovernance.economics.alertFeesEstimatedBody'),
    });
  }
  return rows;
}

/**
 * Alerts (lab `aeAlerts-A`): what in this month's figures needs the owner, each with where to look. These are the
 * month's observations; alert rules, delivery and history are not part of this Home yet.
 */
export function HomeEconomicsAlerts(
  props: Readonly<{
    context: HomeAdministrationContext;
    month: HomeEconomicsMonth;
    onOpenAccounts: () => void;
  }>,
) {
  const { context, month, onOpenAccounts } = props;
  const { theme } = useUnistyles();
  const analysis = useHomeEconomicsAnalysis(context.scope, month, 'alerts');
  const header = {
    title: t('homeGovernance.economics.alertsTitle', { month: month.label }),
    description: t('homeGovernance.economics.alertsBody'),
  };
  if (analysis.read?.kind !== 'ready') {
    return (
      <ItemGroup testID="home-economics-alerts" {...header}>
        <HomeEconomicsAnalysisNotice
          read={analysis.read}
          loading={analysis.loading}
          retry={analysis.retry}
          month={month}
          testID="home-economics-alerts"
        />
      </ItemGroup>
    );
  }
  const rows = alertRows(analysis.read.period, onOpenAccounts);
  if (rows.length === 0) {
    return (
      <ItemGroup testID="home-economics-alerts">
        <SurfaceStateCard kind="empty"
          iconName="check-circle"
          testID="home-economics-alerts-clear"
          title={t('homeGovernance.economics.alertsClearTitle', {
            month: month.label,
          })}
          reason={t('homeGovernance.economics.alertsClearBody')}
        />
      </ItemGroup>
    );
  }
  return (
    <ItemGroup testID="home-economics-alerts" {...header}>
      {rows.map((row) => (
        <Item
          key={row.id}
          testID={`home-economics-alert:${row.id}`}
          icon={
            <Icon
              name="warning"
              color={theme.colors.state.warning.foreground}
            />
          }
          title={row.title}
          subtitle={row.body}
          subtitleLines={0}
          {...(row.onPress
            ? { onPress: row.onPress }
            : { mode: 'info' as const, showChevron: false })}
        />
      ))}
    </ItemGroup>
  );
}
