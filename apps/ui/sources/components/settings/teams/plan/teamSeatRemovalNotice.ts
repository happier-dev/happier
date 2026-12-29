import type { TeamRefInputV1 } from '@happier-dev/protocol/teams';

import { formatPlanDate } from '@/components/plans/planSurfaceCopy';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getTeamMember } from '@/sync/ops/teams/teamMemberOperations';
import { readTeamSeats } from '@/sync/ops/teams/teamSeatOperations';
import { getTeamMembersSnapshot, getTeamSnapshot, teamMembersQueryKey } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

import { teamNextBill, teamSeatedCount } from './teamPlanOverviewSummary';
import { peekTeamPlanRead } from './useTeamPlanRead';

/**
 * What a removal does to the bill: the paid seat stays until the period ends, and the next bill is lower. The Home
 * tells only the billing owner, so the question asks it when no Team page has; without an answer, and for a guest,
 * there is no line.
 */
export async function readTeamSeatRemovalNotice(
  scope: ServerAccountScope,
  input: Pick<TeamRefInputV1, 'teamId'> & Readonly<{ membershipIds: readonly string[] }>,
): Promise<string | null> {
  const address = { serverId: scope.serverId, teamId: input.teamId };
  if (getTeamSnapshot(scope, address)?.data?.capabilities.manageOwners === false) return null;
  const answer = async <T,>(read: Promise<Readonly<{ kind: 'succeeded'; value: T }> | Readonly<{ kind: 'failed' }>>) => {
    const outcome = await read.catch(() => null);
    return outcome?.kind === 'succeeded' ? outcome.value : null;
  };
  const seats = peekTeamPlanRead(readTeamSeats, scope, address) ?? await answer(readTeamSeats({ scope, address }));
  const endsAt = seats?.billingActions?.periodEndsAt;
  if (!seats || seats.paidSeats === 0 || !endsAt || seats.billingActions?.paymentOverdue) return null;
  const known = getTeamMembersSnapshot(scope, address, teamMembersQueryKey('all'))?.data;
  const removed = await Promise.all(input.membershipIds.map((membershipId) =>
    known?.find((member) => member.id === membershipId) ?? answer(getTeamMember({ scope, address, membershipId }))));
  if (removed.includes(null)) return null;
  const count = removed.filter((member) => member?.role !== 'guest' && member?.status === 'active').length;
  if (count === 0) return null;
  const nextBill = seats.nextBillSeatCount === undefined
    ? null
    : teamNextBill(seats, getAppFormattingLocale(), teamSeatedCount(seats) - count);
  return [
    t('teams.members.removal.seatPaidUntil', { count, date: formatPlanDate(Date.parse(endsAt)) }),
    nextBill ? t('teams.members.removal.nextBill', { amount: nextBill }) : null,
  ].filter(Boolean).join(' ');
}
