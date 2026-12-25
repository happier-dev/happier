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
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { HomeEconomicsReadNotice } from './HomeEconomicsReadNotice';
import type { HomeEconomicsMonth } from './homeEconomicsStatement';
import {
  type HomeEconomicsAnalysisOf,
  type HomeEconomicsAnalysisRead,
} from './useHomeEconomicsAnalysis';

type PlanGroup = Extract<HomeEconomicsAnalysisV1, { view: 'byPlan' }>['groups'][number];
type CohortGroup = Extract<HomeEconomicsAnalysisV1, { view: 'cohorts' }>['groups'][number];
type Group = PlanGroup & CohortGroup;
const DASH = '—';
const NO_GROUPS: readonly Group[] = Object.freeze([]);

function formatEconomicsMonth(key: string, locale: string): string {
  return formatWithCachedDateTimeFormatter(
    Date.parse(`${key}-01T00:00:00Z`),
    locale,
    { month: 'long', year: 'numeric', timeZone: 'UTC' },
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

function addOnTitle(key: string | null) {
  switch (key) {
    case 'backup_vault': return t('planSurface.addOnVaultTitle');
    case 'supporter': return t('planSurface.addOnSupporterTitle');
    case 'voice_pack': return t('planSurface.addOnVoiceTitle');
    case 'managedServers': return t('planSurface.addOnServerTitle');
    case 'serverMonitors': return t('homeGovernance.economics.addOnMonitorsTitle');
    default: return key ?? DASH;
  }
}

function cohortCells({ signupAccounts, convertedAccounts, churnedAccounts }: CohortGroup, locale: string) {
  const conversion = signupAccounts && convertedAccounts !== undefined
    ? formatWithCachedNumberFormatter(convertedAccounts / signupAccounts, locale, { style: 'percent', maximumFractionDigits: 1 })
    : DASH;
  return [signupAccounts ?? DASH, conversion, churnedAccounts ?? t('homeGovernance.economics.churnUnavailable')];
}

/** Reuse the comparison table for observed plan revenue and signup cohorts. */
export function HomeEconomicsGroups(
  props: Readonly<{
    month: HomeEconomicsMonth;
    view: 'byPlan' | 'cohorts';
    analysis: HomeEconomicsAnalysisRead<'byPlan' | 'cohorts'>;
  }>,
) {
  const { analysis, month, view } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getPreferredLanguage();
  const groups =
    analysis.read?.kind === 'ready'
      ? (analysis.read.period as HomeEconomicsAnalysisOf<'byPlan' | 'cohorts'>)
          .groups
      : NO_GROUPS;
  const byPlan = view === 'byPlan';
  const testID = byPlan ? 'home-economics-by-plan' : 'home-economics-cohorts';
  const label = ({ key, attribution }: Group) => {
    if (byPlan) {
      if (attribution === 'addOn') return `${addOnTitle(key)} · ${t('homeGovernance.economics.addOnBasis')}`;
      const title = key === null && attribution === undefined ? DASH : homeBillingPlanTitle(key, null);
      return attribution === 'currentPlan' ? `${title} · ${t('planSurface.currentPlan')}` : title;
    }
    return key === null
      ? t('homeGovernance.economics.cohortUnknown')
      : formatEconomicsMonth(key, locale);
  };
  const columns = React.useMemo<HappierDataColumn[]>(
    () => [
      {
        label: byPlan
          ? t('homeGovernance.economics.colPlan')
          : t('homeGovernance.economics.colCohort'),
      },
      ...(byPlan ? [
        { label: t('homeGovernance.economics.colAccounts'), priority: 'secondary' as const },
        { label: t('homeGovernance.economics.colPaying'), priority: 'secondary' as const },
      ] : [
        { label: t('homeGovernance.economics.colSignups'), priority: 'secondary' as const },
        { label: t('homeGovernance.economics.colConversion'), priority: 'primary' as const },
        { label: t('homeGovernance.economics.colChurn'), priority: 'primary' as const },
      ]),
      { label: t('homeGovernance.economics.colRevenue'), priority: 'primary' },
      { label: t('homeGovernance.economics.colCost'), priority: 'primary' },
    ],
    [byPlan],
  );
  const notice = (
    <HomeEconomicsReadNotice
      {...analysis}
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
        {notice}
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
      {notice}
      <View testID={`${testID}-table`}>
        <HappierDataTable
          theme={pluginTheme}
          label={header.title}
          columns={columns}
          rowIds={groups.map((group) => JSON.stringify([group.key, 'attribution' in group ? group.attribution : null]))}
          rows={groups.map((group) => [
            label(group),
            ...(byPlan ? [group.observedAccounts, group.accountsWithPositiveRevenue] : cohortCells(group, locale)),
            groupRevenue(group, locale),
            groupCost(group, locale),
          ])}
        />
      </View>
    </ItemGroup>
  );
}

/** Who started, ended and still pays in the month, in the By plan tab's own read. */
export function HomeEconomicsSubscriptions(
  props: Readonly<{ month: HomeEconomicsMonth; analysis: HomeEconomicsAnalysisRead<'byPlan'> }>,
) {
  const { analysis, month } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  // A Home from before the records leaves them out.
  const subscriptions = analysis.read?.kind === 'ready' ? analysis.read.period.subscriptions : undefined;
  if (!subscriptions) return null;
  const { recordedSince } = subscriptions;
  const plans = subscriptions.months.find((entry) => entry.month === month.key)?.plans;
  const since = recordedSince && formatEconomicsMonth(recordedSince, getPreferredLanguage());
  const title = t('homeGovernance.economics.subscriptionsTitle', { month: month.label });
  if (!since || !plans?.length) {
    return (
      <ItemGroup testID="home-economics-subscriptions">
        <SurfaceStateCard kind="empty" iconName="arrows-clockwise" testID="home-economics-subscriptions-empty"
          title={plans ? t('homeGovernance.economics.subscriptionsEmptyTitle', { month: month.label })
            : t('homeGovernance.economics.subscriptionsNotRecordedTitle', { month: month.label })}
          reason={since ? t('homeGovernance.economics.subscriptionsNotRecordedBody', { month: since })
            : t('homeGovernance.economics.subscriptionsNoneYet')} />
      </ItemGroup>
    );
  }
  return (
    <ItemGroup testID="home-economics-subscriptions" title={title}
      description={t('homeGovernance.economics.subscriptionsBody', { month: since })}>
      <View testID="home-economics-subscriptions-table">
        <HappierDataTable
          theme={pluginTheme}
          label={title}
          columns={[
            { label: t('homeGovernance.economics.colPlan') },
            { label: t('homeGovernance.economics.colStarted'), priority: 'primary' },
            { label: t('homeGovernance.economics.colEnded'), priority: 'primary' },
            { label: t(month.current ? 'homeGovernance.economics.colPayingNow' : 'homeGovernance.economics.colPayingAtEnd'),
              priority: 'primary' },
          ]}
          rowIds={plans.map(({ subject, planId }) => `${subject}:${planId}`)}
          rows={plans.map(({ subject, planId, started, ended, paying }) => [
            subject === 'team' ? t('homeGovernance.teams') : homeBillingPlanTitle(planId, null), started, ended, paying,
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
    month: HomeEconomicsMonth;
    analysis: HomeEconomicsAnalysisRead<'alerts'>;
    costCoverageNotice: React.ReactNode;
    onOpenAccounts: () => void;
  }>,
) {
  const { analysis, costCoverageNotice, month, onOpenAccounts } = props;
  const { theme } = useUnistyles();
  const header = {
    title: t('homeGovernance.economics.alertsTitle', { month: month.label }),
    description: t('homeGovernance.economics.alertsBody'),
  };
  const notice = <HomeEconomicsReadNotice {...analysis} month={month} testID="home-economics-alerts" />;
  if (analysis.read?.kind !== 'ready') {
    return <ItemGroup testID="home-economics-alerts" {...header}>{notice}</ItemGroup>;
  }
  const rows = alertRows(analysis.read.period, onOpenAccounts);
  if (rows.length === 0) {
    if (costCoverageNotice && !analysis.refreshFailed) return <>{costCoverageNotice}</>;
    return (
      <>
        {costCoverageNotice}
        <ItemGroup testID="home-economics-alerts">
          {notice}
          {costCoverageNotice ? null : (
            <SurfaceStateCard kind="empty"
              iconName="check-circle"
              testID="home-economics-alerts-clear"
              title={t('homeGovernance.economics.alertsClearTitle', {
                month: month.label,
              })}
            />
          )}
        </ItemGroup>
      </>
    );
  }
  // The notice stands above the section on the page's column, as it does over the month's statement.
  return (
    <>
      {costCoverageNotice}
      <ItemGroup testID="home-economics-alerts" {...header}>
        {notice}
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
    </>
  );
}
