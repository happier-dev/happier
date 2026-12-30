import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierDataTable,
  UsageMeterGrid,
  type HappierDataColumn,
} from '@happier-dev/plugin-ui/presentation';
import type { TeamUsageResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';

import { PlanLimitCell } from '@/components/plans/PlanLimitCell';
import {
  buildQuotaMonthRows,
  formatQuotaResetDay,
} from '@/components/plans/planQuotaRows';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { formatComputeUsd } from '@/components/settings/compute/computePresentation';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { serverAccountScopedTeamKey } from '@/sync/domains/teams/teamAddress';
import { readTeamUsage } from '@/sync/ops/teams/teamSeatOperations';
import { TEAM_SHARED_USAGE_READERS, type TeamSharedUsagePeriod } from '@/sync/ops/teams/teamUsageSharingOperations';
import { t } from '@/text';
import { getAppFormattingLocale, formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { TeamSection } from '../TeamSection';
import { TeamReadFailureRows } from '../TeamReadFailureRows';
import { useTeamOverviewDestinations } from '../teamOverviewDestinations';
import type { TeamSectionContext } from '../teamSectionContext';
import { TeamSharedUsageOverview } from '../usage/TeamSharedUsageOverview';
import { teamMemberMeterUse, teamMemberMetricLabel, teamPlanMembers, teamProviderHoursByMember, teamProviderHoursText, teamUsageMemberMetrics, type TeamMemberMetric } from './teamPlanOverviewSummary';
import { useTeamPlanRead, type TeamPlanRead } from './useTeamPlanRead';

const AVATAR = 22;
const NO_ROWS: readonly TeamMembershipV1[] = Object.freeze([]);

/**
 * Team › Usage, for the Team's owners and admins: what members share of their own usage comes first, on every Home; where
 * the Home has plans, this month's use of the Team's pooled plan follows (lab `ts2Usage-A/L/U`).
 */
function TeamUsageBody(props: Readonly<{ context: TeamSectionContext }>) {
  const { context } = props;
  const locale = getAppFormattingLocale();
  const { destinations, plansState } = useTeamOverviewDestinations(context.address.serverId, context.team);
  const usageAvailable = destinations.includes('usage');
  const plansEnabled = usageAvailable && plansState === 'enabled';
  const [period, setPeriod] = React.useState<TeamSharedUsagePeriod>('30days');
  const shared = useTeamPlanRead(context, TEAM_SHARED_USAGE_READERS[period], usageAvailable, true);
  const plan = useTeamPlanRead(context, readTeamUsage, plansEnabled);

  if (!usageAvailable) {
    return (
      <SurfaceStateCard replacesContent
        testID="team-usage-unavailable"
        kind="unavailable"
        title={t('errors.permissionDenied')}
      />
    );
  }
  // Both parts come from one Home, so numbers a failed refresh left behind are said once, with the older reading's time.
  const stale = [shared, plan].filter((read) => read.value && read.failure);
  return (
    <>
      {stale.length > 0 ? (
        <AttentionBanner
          testID="team-usage-stale"
          tone="neutral"
          iconName="clock"
          title={t('teams.usage.staleTitle', {
            time: formatWithCachedDateTimeFormatter(
              Math.min(...stale.map((read) => read.readAt ?? Date.now())),
              locale,
              { hour: 'numeric', minute: '2-digit' },
            ),
          })}
          description={t('teams.usage.staleBody', { home: context.homeName })}
          action={{
            label: t('common.retry'),
            onPress: () => stale.forEach((read) => read.reload()),
            testID: 'team-usage-retry',
          }}
        />
      ) : null}
      <TeamSharedUsageOverview context={context} read={shared} period={period} onPeriodChange={setPeriod} />
      {plansEnabled ? <TeamPlanUsageSections context={context} usage={plan} /> : null}
    </>
  );
}

/** How much of the Team's pooled plan is used this month, and by whom, with each member's cloud computer hours and any provider estimate. */
function TeamPlanUsageSections(props: Readonly<{ context: TeamSectionContext; usage: TeamPlanRead<TeamUsageResponseV1> }>) {
  const { context, usage } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getAppFormattingLocale();
  const roster = useTeamMembersRoster({
    scope: context.scope,
    address: context.address,
    filter: 'all',
    enabled: context.team.capabilities.viewRoster,
  });
  const quota = usage.value?.quota ?? null;
  // Labels and subs come from the catalog, so only the figures wait (lab `ts2Usage-L`). A plan that pools nothing has no rows.
  const pooled = React.useMemo(
    () => buildQuotaMonthRows(quota, locale),
    [quota, locale],
  );

  const providerHours = React.useMemo(() => usage.value ? teamProviderHoursByMember(usage.value) : [], [usage.value]);

  if (!usage.value && usage.failure) {
    return (
      <ItemGroup testID="team-usage-pooled" title={t('teams.usage.pooledTitle')}>
        <TeamReadFailureRows testID="team-usage-pooled-load" failure={usage.failure} onRetry={usage.reload} address={context.address} serverId={context.address.serverId} />
      </ItemGroup>
    );
  }
  return (
    <>
      {pooled.length > 0 ? (
        <ItemGroup
          testID="team-usage-pooled"
          title={t('teams.usage.pooledTitle')}
          description={
            quota
              ? t('teams.usage.pooledDescription', {
                  date: formatQuotaResetDay(quota.expiresAt, locale),
                })
              : t('teams.usage.pooledDescriptionPending')
          }
        >
          <UsageMeterGrid theme={pluginTheme}>
            {pooled.map((row) => (
              <PlanLimitCell key={row.id} row={row} />
            ))}
          </UsageMeterGrid>
        </ItemGroup>
      ) : null}
      <ItemGroup
        testID="team-usage-members"
        title={t('teams.usage.byMemberTitle')}
        description={t('teams.usage.byMemberDescription')}
      >
        <MemberUsageTable
          usage={usage.value}
          roster={roster.rows ?? NO_ROWS}
          viewerAccountId={context.scope.accountId}
        />
      </ItemGroup>
      {providerHours.length > 0 ? (
        <ItemGroup testID="team-usage-provider-hours" title={t('teams.usage.providerTitle')} description={t('teams.usage.providerDescription')}>
          <ProviderHoursTable hours={providerHours} roster={roster.rows ?? NO_ROWS} viewerAccountId={context.scope.accountId} />
        </ItemGroup>
      ) : null}
      {usage.value ? (
        <ItemGroup surface="none">
          {providerHours.length > 0 || teamUsageMemberMetrics(usage.value, locale).includes('sandbox_credits') ? (
            <Text variant="meta" style={styles.foot} testID="team-usage-cloud-hours">{t('cloudComputers.countedAs', { size: cloudComputerSizeText('standard') })}</Text>
          ) : null}
          <Text variant="meta" style={styles.foot} testID="team-usage-privacy">
            {t('teams.usage.privacy', { team: context.team.name })}
          </Text>
        </ItemGroup>
      ) : null}
    </>
  );
}

/** The people of the usage tables, by the names and pictures the roster has for them. */
function useUsagePerson(roster: readonly TeamMembershipV1[], viewerAccountId: string) {
  return React.useMemo(() => {
    const byAccount = new Map(roster.map((membership) => [membership.accountId, membership]));
    return (accountId: string) => {
      const profile = byAccount.get(accountId)?.account ?? null;
      return {
        name: resolveAccountDisplayName({ profile, accountId, viewerAccountId }).name,
        avatarUrl: profile?.avatarUrl ?? null,
      };
    };
  }, [roster, viewerAccountId]);
}

/** Who used the Team's own providers, most hours first. */
function ProviderHoursTable(props: Readonly<{
  hours: ReturnType<typeof teamProviderHoursByMember>;
  roster: readonly TeamMembershipV1[];
  viewerAccountId: string;
}>) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getAppFormattingLocale();
  const person = useUsagePerson(props.roster, props.viewerAccountId);
  const people = props.hours.map((row) => ({ ...row, ...person(row.accountId) }));
  return (
    <HappierDataTable
      theme={pluginTheme}
      label={t('teams.usage.providerTitle')}
      columns={[{ label: t('teams.usage.member') }, { label: t('homeGovernance.compute.hoursThisMonth'), priority: 'primary' }]}
      rows={people.map(({ name, hours, estimatedCostUsd }) => [
        name,
        teamProviderHoursText(hours, locale) + (estimatedCostUsd === undefined ? ''
          : ` · ${formatComputeUsd(estimatedCostUsd)} ${t('homeGovernance.compute.estimated')}`),
      ])}
      rowIds={people.map(({ accountId }) => accountId)}
      rowLeads={people.map(({ accountId, avatarUrl }) => <Avatar id={accountId} size={AVATAR} imageUrl={avatarUrl} />)}
    />
  );
}

/** One row per member who used the pool, then the guests, who use their own plan and are not counted. */
function MemberUsageTable(
  props: Readonly<{
    usage: TeamUsageResponseV1 | null;
    roster: readonly TeamMembershipV1[];
    viewerAccountId: string;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getAppFormattingLocale();
  const { usage, roster, viewerAccountId } = props;
  // One column per meter someone used this month, the pool's first; the name keeps the rest of the width.
  const metrics = React.useMemo<readonly TeamMemberMetric[]>(
    () => (usage ? teamUsageMemberMetrics(usage, locale) : []),
    [usage, locale],
  );
  const person = useUsagePerson(roster, viewerAccountId);
  const model = React.useMemo(() => {
    const columns: HappierDataColumn[] = [
      { label: t('teams.usage.member') },
      { label: t('teams.usage.kind'), priority: 'secondary' },
      // On a phone one figure fits: the cloud computer hours where there are any, because the pool's own use stands above.
      ...metrics.map((metric, index): HappierDataColumn => ({
        label: teamMemberMetricLabel(metric),
        priority: metric === 'sandbox_credits' || (index === 0 && !metrics.includes('sandbox_credits')) ? 'primary' : 'secondary',
      })),
    ];
    const ids: string[] = [];
    const rows: (readonly (string | number)[])[] = [];
    const leads: React.ReactNode[] = [];
    for (const member of usage ? teamPlanMembers(usage) : []) {
      const who = person(member.accountId);
      ids.push(member.accountId);
      leads.push(
        <Avatar
          id={member.accountId}
          size={AVATAR}
          imageUrl={who.avatarUrl}
        />,
      );
      rows.push([
        who.name,
        t('teams.usage.seat'),
        ...metrics.map((metric) => {
          const use = teamMemberMeterUse(member, metric, locale);
          const included = metric === 'sandbox_credits' && member.meters.some((meter) => meter.metric === metric);
          return included ? `${use} · ${t('planSurface.included')}` : use;
        }),
      ]);
    }
    // Guests join once the figures have: until then the table keeps its placeholder rows.
    const counted = new Set(ids);
    for (const membership of usage ? roster : NO_ROWS) {
      if (membership.role !== 'guest' || counted.has(membership.accountId))
        continue;
      const who = person(membership.accountId);
      ids.push(membership.accountId);
      leads.push(
        <Avatar
          id={membership.accountId}
          size={AVATAR}
          imageUrl={who.avatarUrl}
        />,
      );
      rows.push([
        who.name,
        t('teams.usage.guestNotCounted'),
        ...metrics.map(() => '—'),
      ]);
    }
    return { columns, ids, rows, leads };
  }, [locale, metrics, person, roster, usage]);
  // Read, and nobody to show: a sentence rather than a table that is only its header.
  if (usage && model.rows.length === 0) {
    return (
      <SurfaceStateCard
        testID="team-usage-members-empty"
        kind="empty"
        size="line"
        title={t('teams.usage.byMemberEmpty')}
      />
    );
  }
  return (
    <View testID="team-usage-table">
      <HappierDataTable
        theme={pluginTheme}
        label={t('teams.usage.byMemberTitle')}
        columns={model.columns}
        rows={model.rows}
        rowIds={model.ids}
        rowLeads={model.leads}
        {...(usage ? {} : { pendingRows: 4 })}
      />
    </View>
  );
}

export const TeamUsageScreen = React.memo(function TeamUsageScreen(
  props: Readonly<{ serverId: string; teamId: string }>,
) {
  return (
    <TeamSection
      serverId={props.serverId}
      teamId={props.teamId}
      title={t('teams.usage.title')}
      description={t('teams.usage.description')}
      pageColumn="wide"
    >
      {(context) => <TeamUsageBody key={serverAccountScopedTeamKey(context.scope, context.address)} context={context} />}
    </TeamSection>
  );
});

const styles = StyleSheet.create((theme) => ({
  foot: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s16,
  },
}));
