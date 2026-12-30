import {
  TeamUsageResponseV1Schema,
  type TeamUsageResponseV1,
} from '@happier-dev/protocol/plans/accountPlanV1';
import {
  TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1,
  TEAM_SEATS_GET_ACTION_ID_V1,
  TEAM_USAGE_GET_ACTION_ID_V1,
  TeamSeatRequestDecisionResultV1Schema,
  TeamSeatsV1Schema,
  type TeamSeatRequestDecisionResultV1,
  type TeamSeatsV1,
} from '@happier-dev/protocol/teams';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { invalidateTeam } from '@/sync/engine/teams/teamsDirectoryEngine';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
  isTeamActionApprovalPendingError,
  runTeamAction,
  type TeamActionOutcome,
} from './teamActionClient';

/**
 * A hosted Team's seats and its plan use, addressed to one explicit Home.
 *
 * The Home decides who reads them (seats: the billing owner; use: Team admins)
 * and returns its typed refusal, carried through untouched.
 */

export function readTeamSeats(
  params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    signal?: AbortSignal;
  }>,
): Promise<TeamActionOutcome<TeamSeatsV1>> {
  return runTeamAction({
    scope: params.scope,
    actionId: TEAM_SEATS_GET_ACTION_ID_V1,
    input: { v: 1, teamId: params.address.teamId },
    ...(params.signal ? { signal: params.signal } : {}),
    parse: (value) => TeamSeatsV1Schema.parse(value),
  });
}

export const readTeamUsage = Object.assign(function readTeamUsage(
  params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    signal?: AbortSignal;
  }>,
): Promise<TeamActionOutcome<TeamUsageResponseV1>> {
  return runTeamAction({
    scope: params.scope,
    actionId: TEAM_USAGE_GET_ACTION_ID_V1,
    input: { v: 1, teamId: params.address.teamId },
    ...(params.signal ? { signal: params.signal } : {}),
    parse: (value) => TeamUsageResponseV1Schema.parse(value),
  });
}, {
  expiresAt: (value: TeamUsageResponseV1): number => Date.parse(value.quota.expiresAt),
});

/**
 * What deciding one queued seat did. `confirmed`: the seat is billed and the
 * person holds their role. `pending_confirmation`: approved, and the billing
 * provider is still adding the seat. `cancelled`: declined, nothing billed.
 */
export type TeamSeatDecisionOutcome =
  | TeamActionOutcome<TeamSeatRequestDecisionResultV1['status']>
  | Readonly<{ kind: 'approvalPending' }>;

/** Approves or declines one queued seat through `teams.seatRequests.decide`; the review sheet is the confirmation. */
export async function decideTeamSeatRequest(
  params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    requestId: string;
    decision: 'approve' | 'reject';
    /** Whether the price shown said the seat renews an ending plan. */
    renewalShown?: boolean;
    purchaseShown?: string;
  }>,
): Promise<TeamSeatDecisionOutcome> {
  try {
    const outcome = await runTeamAction({
      scope: params.scope,
      actionId: TEAM_SEAT_REQUEST_DECIDE_ACTION_ID_V1,
      approval: 'surface_confirmed',
      input: {
        v: 1,
        teamId: params.address.teamId,
        requestId: params.requestId,
        decision: params.decision,
        renewalShown: params.renewalShown, purchaseShown: params.purchaseShown,
      },
      parse: (value) => TeamSeatRequestDecisionResultV1Schema.parse(value),
    });
    if (outcome.kind === 'failed') return outcome;
    // A decided seat moves the roster and what the Team counts.
    fireAndForget(invalidateTeam(params.scope, params.address), {
      tag: 'teamSeatOperations.revalidate',
    });
    return Object.freeze({
      kind: 'succeeded' as const,
      value: outcome.value.status,
    });
  } catch (error) {
    if (isTeamActionApprovalPendingError(error))
      return Object.freeze({ kind: 'approvalPending' as const });
    throw error;
  }
}
