import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { TeamComputeReadV1 } from '@happier-dev/protocol/home/governance';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';

import { ComputeLimitRow } from '@/components/settings/compute/ComputeLimitRow';
import { alertComputeFailure, computeRefusal } from '@/components/settings/compute/computeOwner';
import { TeamCredentialAudiencePicker } from '@/components/settings/teams/credentials/TeamCredentialAudiencePicker';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { t } from '@/text';

import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamPeople } from '../usage/teamUsagePeople';
import type { TeamComputeOwner } from './useTeamComputeOwner';

type Props = Readonly<{ context: TeamSectionContext; owner: TeamComputeOwner; read: TeamComputeReadV1 }>;

const MEMBER_ONLY = ['member'] as const;

/** The hours every member has on the Team's providers, and the members who have others. */
export function TeamComputeMemberHours(props: Props) {
  const { context, read } = props;
  const missing = Object.keys(read.memberOverrides ?? {});
  const roster = useTeamMembersRoster({ scope: context.scope, address: context.address, filter: 'all', enabled: missing.length > 0 });
  // The named members are read until each has a name; the roster comes in pages.
  const isUnnamed = missing.some((accountId) => !roster.rows.some((membership) => membership.accountId === accountId));
  const { hasMore, status, loadMore } = roster;
  React.useEffect(() => { if (isUnnamed && hasMore && status === 'ready') void loadMore(); }, [hasMore, isUnnamed, loadMore, status]);
  return <TeamComputeMemberHoursSection {...props} roster={roster.rows} />;
}

export function TeamComputeMemberHoursSection({ context, owner, read, roster }: Props & Readonly<{ roster: readonly TeamMembershipV1[] }>) {
  const { theme } = useUnistyles();
  const disabled = !owner.canChange;
  const { setMemberOverride } = owner;
  const standard = read.memberLimit.standardHoursPerMemberPerMonth;
  const named = Object.entries(read.memberOverrides ?? {});
  const people = useTeamPeople({ roster, viewerAccountId: context.scope.accountId });
  const excluded = roster.filter(({ accountId }) => read.memberOverrides?.[accountId] !== undefined).map(({ id }) => id);
  return (
    <>
      <ItemGroup title={t('teams.compute.eachMember')} description={t('teams.compute.eachMemberBody')}>
        <ComputeLimitRow
          testID="team-compute-member-hours"
          kind="hours"
          title={t('homeGovernance.compute.hoursPerMonth')}
          hint={t('teams.compute.memberHoursBody', { size: cloudComputerSizeText('standard') })}
          value={standard ?? undefined}
          disabled={disabled}
          onCommit={async (hours) => computeRefusal(await owner.setMemberLimit(hours))}
        />
      </ItemGroup>
      {setMemberOverride ? (
        <ItemGroup title={t('teams.compute.memberOwn')} description={t('teams.compute.memberOwnBody')}>
          {named.map(([accountId, hours]) => (
            <ComputeLimitRow
              key={accountId}
              testID={`team-compute-member:${accountId}`}
              kind="hours"
              title={people.name(accountId)}
              leading={people.avatar(accountId, PAGE_LIST_METRICS.rowIdentityMarkPx)}
              value={hours ?? undefined}
              disabled={disabled}
              onCommit={async (standardHoursPerMonth) => computeRefusal(await setMemberOverride({ accountId, standardHoursPerMonth }))}
              action={<RoundButton testID={`team-compute-member-default:${accountId}`} size="small" display="inverted" title={t('teams.compute.memberDefault')}
                accessibilityLabel={`${t('teams.compute.memberDefault')}: ${people.name(accountId)}`} disabled={disabled}
                onPress={() => { void setMemberOverride({ accountId }).then(alertComputeFailure); }} />}
            />
          ))}
          {/* Starts with the hours the member has now, so nothing changes before somebody types others. */}
          <TeamCredentialAudiencePicker testID="team-compute-member-add" scope={context.scope} address={context.address} label={t('teams.compute.memberAdd')}
            icon={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
            allowedKinds={MEMBER_ONLY} excludedGroupIds={[]} excludedMemberIds={excluded} disabled={disabled}
            onChoose={(principal) => {
              if (principal.kind !== 'member' || read.memberOverrides?.[principal.accountId] !== undefined) return;
              void setMemberOverride({ accountId: principal.accountId, standardHoursPerMonth: standard }).then(alertComputeFailure);
            }} />
        </ItemGroup>
      ) : null}
    </>
  );
}
