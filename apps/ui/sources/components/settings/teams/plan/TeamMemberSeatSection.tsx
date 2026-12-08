import * as React from 'react';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { readTeamSeats, readTeamUsage } from '@/sync/ops/teams/teamSeatOperations';
import { getPreferredLanguage, t } from '@/text';

import { teamRoleLabel } from '../teamLabels';
import { teamUsagePath } from '../teamsRoutes';
import type { TeamSectionContext } from '../teamSectionContext';
import { showTeamSeatReview } from './TeamSeatReviewSheet';
import { shownTeamSeatPrice, teamMemberUsageLine } from './teamPlanOverviewSummary';
import { useTeamPlanRead } from './useTeamPlanRead';

/**
 * Whether a member's page speaks of seats: to Team admins, on a Home that sells plans. The Seat section, the Role
 * section's seat sentence and the closing footnote all follow this one answer.
 */
export function useTeamMemberSeatShown(context: TeamSectionContext): boolean {
  const plans = useFeatureEnabled('plans', { scopeKind: 'spawn', serverId: context.address.serverId });
  return plans && context.team.capabilities.manageMembers;
}

/**
 * Member detail › Seat (lab `ts2Member-A/B`): the seat follows the role. A guest holds none and the billing owner
 * can give one; a member or admin holds one, with their own use of the Team's plan this month, and an admin opens the
 * Team's use from here. Shown to Team admins on a Home that sells plans; a self-hosted Home has no seats (lab
 * `ts2SelfHosted-B`).
 */
export const TeamMemberSeatSection = React.memo(function TeamMemberSeatSection(props: Readonly<{
  context: TeamSectionContext;
  membership: TeamMembershipV1;
  busy: boolean;
}>) {
  const { context, membership } = props;
  const router = useRouter();
  const capabilities = context.team.capabilities;
  const shown = useTeamMemberSeatShown(context);
  const guest = membership.role === 'guest';
  // The seat's price is the billing owner's read; nobody else is answered it.
  const seats = useTeamPlanRead(context, readTeamSeats, shown && capabilities.manageOwners);
  // This member's slice of the pool, from the read the Team's Usage page shows by member; a guest uses their own plan.
  const usage = useTeamPlanRead(context, readTeamUsage, shown && !guest);
  if (!shown) return null;
  const price = shownTeamSeatPrice(seats.value);
  const seatPrice = price ? formatMinorAmount(price.amountMinor, price.currency, getPreferredLanguage()) : null;
  const name = resolveAccountDisplayName({
    profile: membership.account, accountId: membership.accountId, viewerAccountId: context.scope.accountId,
  }).name;

  if (guest) {
    const canGive = membership.status === 'active' && membership.capabilities.setRole && seats.value !== null;
    return (
      <ItemGroup title={t('teams.billing.seatSection')} testID="team-member-seat">
        <Item
          testID="team-member-seat-none"
          title={t('teams.billing.guestNoSeat')}
          subtitle={seatPrice ? t('teams.billing.guestNoSeatPrice', { name, price: seatPrice }) : t('teams.billing.guestNoSeatSub')}
          subtitleLines={0}
          mode="info"
          showChevron={false}
          accessoryLayout="adaptive"
          rightElement={canGive && seats.value ? (
            <RoundButton
              testID="team-member-seat-give"
              size="small"
              display="secondary"
              title={t('teams.billing.giveSeatShort')}
              disabled={props.busy || !context.canMutate}
              onPress={() => showTeamSeatReview({
                context,
                subject: { kind: 'guest', membershipId: membership.id, name, accountId: membership.accountId,
                  avatarUrl: membership.account.avatarUrl, joinedAt: membership.joinedAt },
                paidSeats: seats.value?.paidSeats ?? 0,
                price,
                onDecided: () => { seats.reload(); context.refresh(); },
              })}
            />
          ) : undefined}
        />
      </ItemGroup>
    );
  }
  const suspended = membership.status === 'suspended';
  return (
    <ItemGroup title={t('teams.billing.seatSection')} testID="team-member-seat">
      <Item
        testID="team-member-seat-held"
        title={suspended ? t('teams.billing.noSeatSuspended') : t('teams.billing.holdsSeat')}
        subtitle={suspended ? t('teams.billing.suspendedSeatSub') : t('teams.billing.holdsSeatSub', { role: teamRoleLabel(membership.role) })}
        subtitleLines={0}
        detail={!suspended && seatPrice ? t('teams.billing.perMonthShort', { price: seatPrice }) : undefined}
        mode="info"
        showChevron={false}
      />
      <Item
        testID="team-member-seat-usage"
        icon={<Icon name="speedometer" />}
        title={t('teams.billing.thisMonth')}
        subtitle={usage.value
          ? teamMemberUsageLine(usage.value, membership.accountId, getPreferredLanguage())
          : t('teams.billing.thisMonthSub')}
        subtitleLines={0}
        onPress={() => router.push(teamUsagePath(context.address))}
      />
    </ItemGroup>
  );
});
