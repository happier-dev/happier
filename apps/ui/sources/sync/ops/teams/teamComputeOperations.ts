import {
  HomeComputeMachineStopResultV1Schema,
  TeamComputeMachinesListResultV1Schema,
  TeamComputeReadV1Schema,
  type HomeComputeMachinesListInputV1,
  type HomeComputeProviderConnectInputV1,
  type HomeComputeProviderKeyReplaceInputV1,
  type TeamComputeProviderRemoveInputV1,
  type TeamComputeMachinesListResultV1,
  type TeamComputeProvidersSetInputV1,
  type TeamComputeReadV1,
} from '@happier-dev/protocol/home/governance';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { TEAM_COMPUTE_ACTION_IDS_V1 } from '@happier-dev/protocol/teams/actionIdsV1';

import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';

import { deleteUnrecordedComputer, listComputeWithInventory, readComputeWithPolicy } from '../home/homeComputeOperations';
import { isTeamActionApprovalPendingError, runTeamAction, type TeamActionOutcome } from './teamActionClient';

/**
 * The providers a Team starts cloud computers with on its own account, addressed to one exact Team of one Home. The Home
 * decides who may (whoever manages the Team's credentials), checks a change against the revision it was read at, and
 * answers it with the new state. A key only goes in.
 */
type Target = Readonly<{ scope: ServerAccountScope; address: TeamAddress; signal?: AbortSignal }>;
type Ids = typeof TEAM_COMPUTE_ACTION_IDS_V1;
export type TeamComputeChangeOutcome<Value> = TeamActionOutcome<Value> | Readonly<{ kind: 'approvalPending'; registration: ActionApprovalRegistration }>;

type TeamComputeReadFlags = Pick<TeamComputeProvidersSetInputV1, 'includeProviderPolicy' | 'includeMemberOverrides' | 'includeOperatorDetails' | 'includePayerSpendLimits'>;

export function readTeamCompute({ scope, address, signal }: Target): Promise<TeamActionOutcome<TeamComputeReadV1>> {
  const request = (fields: TeamComputeReadFlags) => runTeamAction({
    scope, actionId: TEAM_COMPUTE_ACTION_IDS_V1.get, input: { teamId: address.teamId, ...fields }, ...(signal ? { signal } : {}),
    parse: (value) => TeamComputeReadV1Schema.parse(value),
  });
  return readComputeWithPolicy(request, { includeMemberOverrides: true });
}

/** The page's own control or its confirmation names the effect, so nothing asks a second time. */
async function change<Value>({ scope, address }: Target, actionId: Ids[keyof Ids], input: object, parse: (value: unknown) => Value): Promise<TeamComputeChangeOutcome<Value>> {
  try {
    return await runTeamAction({ scope, actionId, approval: 'surface_confirmed', input: { teamId: address.teamId, ...input }, parse });
  } catch (error) {
    if (isTeamActionApprovalPendingError(error)) return { kind: 'approvalPending', registration: error.registration };
    throw error;
  }
}
const parseRead = (value: unknown): TeamComputeReadV1 => TeamComputeReadV1Schema.parse(value);
const parseDone = (value: unknown) => HomeComputeMachineStopResultV1Schema.parse(value);

/** The whole list as it should be, each member's monthly limit, or both. */
export const setTeamCompute = (target: Target, input: Omit<TeamComputeProvidersSetInputV1, 'teamId'>) =>
  change(target, TEAM_COMPUTE_ACTION_IDS_V1.set, input, parseRead);

export const connectTeamComputeProvider = (target: Target, input: HomeComputeProviderConnectInputV1 & TeamComputeReadFlags) =>
  change(target, TEAM_COMPUTE_ACTION_IDS_V1.connect, input, parseRead);

export const replaceTeamComputeProviderKey = (target: Target, input: HomeComputeProviderKeyReplaceInputV1 & TeamComputeReadFlags) =>
  change(target, TEAM_COMPUTE_ACTION_IDS_V1.replaceKey, input, parseRead);

export const removeTeamComputeProvider = (target: Target, input: Omit<TeamComputeProviderRemoveInputV1, 'teamId'>) =>
  change(target, TEAM_COMPUTE_ACTION_IDS_V1.remove, input, parseRead);

/** The computers on the Team's providers, running and stopped, one page at a time. */
export const listTeamComputeMachines = ({ scope, address, signal }: Target, input: HomeComputeMachinesListInputV1): Promise<TeamActionOutcome<TeamComputeMachinesListResultV1>> =>
  listComputeWithInventory(input, (asked) => runTeamAction({
    scope, actionId: TEAM_COMPUTE_ACTION_IDS_V1.listMachines, input: { teamId: address.teamId, ...asked }, ...(signal ? { signal } : {}),
    parse: (value) => TeamComputeMachinesListResultV1Schema.parse(value),
  }));

export const stopTeamComputeMachine = (target: Target, managedId: string) =>
  change(target, TEAM_COMPUTE_ACTION_IDS_V1.stopMachine, { managedId }, parseDone);

/** `reviewedDependencies`: the person was told that the files on the computer go with it. */
export const deleteTeamComputeMachine = (target: Target, managedId: string) =>
  change(target, TEAM_COMPUTE_ACTION_IDS_V1.deleteMachine, { managedId, reviewedDependencies: true }, parseDone);

/** A computer only the Team's provider still knows: the Home's own operation, addressed to this Team. */
export async function deleteTeamUnrecordedComputer(
  { scope, address }: Target, computer: Readonly<{ providerId: string; nativeId: string; managedId: string }>,
  broker?: HomeComputeProviderV1['broker'],
): Promise<TeamComputeChangeOutcome<unknown>> {
  const outcome = await deleteUnrecordedComputer({ scope, teamId: address.teamId, ...computer, broker });
  return outcome.kind === 'approval_pending' ? { kind: 'approvalPending', registration: outcome.artifactId } : outcome;
}
