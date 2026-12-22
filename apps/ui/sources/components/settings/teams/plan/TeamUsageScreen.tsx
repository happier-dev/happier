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
  metricCopy,
  type PlanQuotaMetric,
} from '@/components/plans/planQuotaRows';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { readTeamUsage } from '@/sync/ops/teams/teamSeatOperations';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { TeamSection } from '../TeamSection';
import { teamReadFailureLabel } from '../teamMutationPresentation';
import { useTeamOverviewDestinations } from '../teamOverviewDestinations';
import type { TeamSectionContext } from '../teamSectionContext';
import { teamMemberMeterUse, teamUsageMemberMetrics } from './teamPlanOverviewSummary';
import { useTeamPlanRead } from './useTeamPlanRead';

const AVATAR = 22;
const NO_ROWS: readonly TeamMembershipV1[] = Object.freeze([]);

/**
 * Team › Usage (lab `ts2Usage-A/L/U`): how much of the Team's pooled plan is used this month, and by whom. Admins only:
 * the Home refuses anyone else, and members read one line about it on the Team page. No Happier costs, no content.
 */
function TeamUsageBody(props: Readonly<{ context: TeamSectionContext }>) {
  const { context } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const locale = getPreferredLanguage();
  const { destinations, plansState } = useTeamOverviewDestinations(context.address.serverId, context.team);
  const usageAvailable = destinations.includes('usage');
  const usage = useTeamPlanRead(context, readTeamUsage, usageAvailable);
  const roster = useTeamMembersRoster({
    scope: context.scope,
    address: context.address,
    filter: 'all',
    enabled: usageAvailable && context.team.capabilities.viewRoster,
  });
  const quota = usage.value?.quota ?? null;
  // Labels and subs come from the catalog, so only the figures wait (lab `ts2Usage-L`).
  const pooled = React.useMemo(
    () => buildQuotaMonthRows(quota, locale),
    [quota, locale],
  );

  if (!usageAvailable && plansState && plansState !== 'unknown') {
    return (
      <SurfaceStateCard replacesContent
        testID="team-usage-unavailable"
        kind="unavailable"
        title={plansState === 'enabled'
          ? t('errors.permissionDenied')
          : t('homeGovernance.billing.sheets.refused.plansUnavailable')}
      />
    );
  }
  if (!usage.value && usage.failure) {
    return (
      <SurfaceStateCard replacesContent
        testID="team-usage-unavailable"
        kind="unavailable"
        title={teamReadFailureLabel(usage.failure)}
        action={
          usage.failure.retryable
            ? { label: t('common.retry'), onPress: usage.reload }
            : undefined
        }
      />
    );
  }
  return (
    <>
      {usage.value && usage.failure ? (
        <AttentionBanner
          testID="team-usage-stale"
          tone="neutral"
          iconName="clock"
          title={t('teams.usage.staleTitle', {
            time: formatWithCachedDateTimeFormatter(
              usage.readAt ?? Date.now(),
              locale,
              { hour: 'numeric', minute: '2-digit' },
            ),
          })}
          description={t('teams.usage.staleBody', { home: context.homeName })}
          action={{
            label: t('common.retry'),
            onPress: usage.reload,
            testID: 'team-usage-retry',
          }}
        />
      ) : null}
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
      {usage.value ? (
        <ItemGroup surface="none">
          <Text variant="meta" style={styles.foot} testID="team-usage-privacy">
            {t('teams.usage.privacy', { team: context.team.name })}
          </Text>
        </ItemGroup>
      ) : null}
    </>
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
  const locale = getPreferredLanguage();
  const { usage, roster, viewerAccountId } = props;
  // One column per pooled meter someone used this month, in the pool's order; the name keeps the rest of the width.
  const metrics = React.useMemo<readonly PlanQuotaMetric[]>(
    () => (usage ? teamUsageMemberMetrics(usage, locale) : []),
    [usage, locale],
  );
  const model = React.useMemo(() => {
    const byAccount = new Map(
      roster.map((membership) => [membership.accountId, membership]),
    );
    const person = (accountId: string) => {
      const membership = byAccount.get(accountId);
      const name = resolveAccountDisplayName({
        profile: membership?.account ?? null,
        accountId,
        viewerAccountId,
      });
      return {
        name: name.name,
        monogram: name.named ? name.name : null,
        avatarUrl: membership?.account.avatarUrl ?? null,
      };
    };
    const columns: HappierDataColumn[] = [
      { label: t('teams.usage.member') },
      { label: t('teams.usage.kind'), priority: 'secondary' },
      ...metrics.map((metric, index): HappierDataColumn => ({
        label: metricCopy(metric).label,
        priority: index === 0 ? 'primary' : 'secondary',
      })),
    ];
    const ids: string[] = [];
    const rows: (readonly (string | number)[])[] = [];
    const leads: React.ReactNode[] = [];
    for (const member of usage?.members ?? []) {
      const who = person(member.accountId);
      ids.push(member.accountId);
      leads.push(
        <Avatar
          id={member.accountId}
          size={AVATAR}
          imageUrl={who.avatarUrl}
          monogram={who.monogram}
        />,
      );
      rows.push([
        who.name,
        t('teams.usage.seat'),
        ...metrics.map((metric) => teamMemberMeterUse(member, metric)),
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
          monogram={who.monogram}
        />,
      );
      rows.push([
        who.name,
        t('teams.usage.guestNotCounted'),
        ...metrics.map(() => '—'),
      ]);
    }
    return { columns, ids, rows, leads };
  }, [locale, metrics, roster, usage, viewerAccountId]);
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
      {(context) => <TeamUsageBody context={context} />}
    </TeamSection>
  );
});

const styles = StyleSheet.create((theme) => ({
  foot: {
    color: theme.colors.text.secondary,
    paddingHorizontal: theme.space.s16,
  },
}));
