import type { TeamRefInputV1 } from '@happier-dev/protocol/teams';

import { formatPlanDate } from '@/components/plans/planSurfaceCopy';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import { getTeamMembersSnapshot, teamMembersQueryKey } from '@/sync/store/teams/teamsSnapshots';
import { getPreferredLanguage, t } from '@/text';

import { teamNextBill, teamSeatedCount } from './teamPlanOverviewSummary';
import { peekTeamPlanRead } from './useTeamPlanRead';

/**
 * What a removal does to the bill: the paid seat stays until the period ends, and the next bill is lower. Only the
 * billing owner's device knows it, from the seats a Team page already read; anyone else, and a guest, gets no line.
 */
export function readTeamSeatRemovalNotice(
  scope: ServerAccountScope,
  input: Pick<TeamRefInputV1, 'teamId'> & Readonly<{ membershipIds: readonly string[] }>,
): string | null {
  const address = { serverId: scope.serverId, teamId: input.teamId };
  const seats = peekTeamPlanRead(readTeamSeats, scope, address);
  const endsAt = seats?.billingActions?.periodEndsAt;
  if (!seats || seats.paidSeats === 0 || !endsAt || seats.billingActions?.paymentOverdue) return null;
  const count = getTeamMembersSnapshot(scope, address, teamMembersQueryKey('all'))?.data?.filter((member) =>
    input.membershipIds.includes(member.id) && member.role !== 'guest' && member.status === 'active').length ?? 0;
  if (count === 0) return null;
  const nextBill = teamNextBill(seats, teamSeatedCount(seats) - count, getPreferredLanguage());
  return [
    t('teams.members.removal.seatPaidUntil', { count, date: formatPlanDate(Date.parse(endsAt)) }),
    nextBill ? t('teams.members.removal.nextBill', { amount: nextBill }) : null,
  ].filter(Boolean).join(' ');
}
