import {
  HomeComputeMachinesListResultV1Schema,
  HomeComputeMachineStopResultV1Schema,
  HomeComputeReadV1Schema,
  type HomeComputeAccessSetInputV1,
  type HomeComputeMachinesListInputV1,
  type HomeComputeMachinesListResultV1,
  type HomeComputeProviderConnectInputV1,
  type HomeComputeProviderKeyReplaceInputV1,
  type HomeComputeProviderRemoveInputV1,
  type HomeComputeProvidersSetInputV1,
  type HomeComputeReadV1,
  type HomeGovernanceActionIdV1,
} from '@happier-dev/protocol/home/governance';

import { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedInventoryDeleteOutputV1Schema, type ManagedInventoryDeleteInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';

import { prepareComputeInventoryDelete } from './homeComputeBroker';
import type { HomeActionFailure } from './homeActionOutcome';
import { queryHomeGovernanceAction as query, type HomeGovernanceQueryOutcome } from './homeGovernanceActionExecution';
import { mutateHomeGovernanceForValue as mutate, type HomeGovernanceValueMutationOutcome } from './homeGovernanceOperations';

/**
 * The providers a Home makes cloud computers with, addressed to one explicit Home. The Home decides everything: only an
 * owner is answered, a change is checked against the revision it was read at, and every change answers with the new
 * state. A key only goes in.
 */
type Scoped = Readonly<{ scope: ServerAccountScope; signal?: AbortSignal }>;
type ComputeWrite = Promise<HomeGovernanceValueMutationOutcome<HomeComputeReadV1>>;

type ComputeOutcome = Readonly<{ kind: 'succeeded' }> | Readonly<{ kind: 'failed'; failure: HomeActionFailure }>;

/** Asks with the newer fields. A Home from before them refuses the whole request for the unknown fields, and is asked once more without. */
async function askNewerFirst<Fields extends object, Outcome extends ComputeOutcome>(
  fields: Fields,
  ask: (fields: Partial<Fields>) => Promise<Outcome>,
  fallback: () => Promise<Outcome> = () => ask({}),
): Promise<Outcome> {
  const outcome = await ask(fields);
  const isOlder = outcome.kind === 'failed' && (outcome.failure.code === 'invalid_home_input' || outcome.failure.code === 'invalid_team_input');
  return isOlder ? fallback() : outcome;
}

type ComputeReadFlags = Pick<HomeComputeProvidersSetInputV1,
  'includeProviderPolicy' | 'includeOperatorDetails' | 'includePayerSpendLimits'
> & { includeMemberOverrides?: true };

/** Read current details together, with the established provider-policy and legacy fallbacks. */
export function readComputeWithPolicy<Outcome extends ComputeOutcome>(
  read: (fields: ComputeReadFlags) => Promise<Outcome>,
  teamFields: Pick<ComputeReadFlags, 'includeMemberOverrides'> = {},
): Promise<Outcome> {
  const policy = { includeProviderPolicy: true } as const;
  return askNewerFirst({ ...policy, includeOperatorDetails: true, includePayerSpendLimits: true, ...teamFields } as const,
    read, () => askNewerFirst(policy, read));
}

export function readHomeCompute(params: Scoped): Promise<HomeGovernanceQueryOutcome<HomeComputeReadV1>> {
  return readComputeWithPolicy((input) =>
    query({ ...params, actionId: 'home.compute.get', input, parse: (value) => HomeComputeReadV1Schema.safeParse(value) }));
}

/** The page's own control or its confirmation names the effect, so nothing asks a second time. */
function write(scope: ServerAccountScope, actionId: HomeGovernanceActionIdV1, input: unknown): ComputeWrite {
  return mutate({ scope, actionId, input, approval: 'surface_confirmed', parse: (value) => HomeComputeReadV1Schema.safeParse(value) });
}

/** The whole list as it should be: its order, and each provider's state and limits. */
export const setHomeComputeProviders = ({ scope, ...input }: Scoped & HomeComputeProvidersSetInputV1) =>
  write(scope, 'home.compute.providers.set', input);

export const connectHomeComputeProvider = ({ scope, ...input }: Scoped & HomeComputeProviderConnectInputV1) =>
  write(scope, 'home.compute.providers.connect', input);

export const replaceHomeComputeProviderKey = ({ scope, ...input }: Scoped & HomeComputeProviderKeyReplaceInputV1) =>
  write(scope, 'home.compute.providers.key.replace', input);

export const removeHomeComputeProvider = ({ scope, ...input }: Scoped & HomeComputeProviderRemoveInputV1) =>
  write(scope, 'home.compute.providers.remove', input);

export const setHomeComputeAccess = ({ scope, ...input }: Scoped & HomeComputeAccessSetInputV1) =>
  write(scope, 'home.compute.access.set', input);

/** Asks for the list with the computers only the provider knows and what is unsure about the recorded ones. */
export const listComputeWithInventory = <Outcome extends ComputeOutcome>(
  input: HomeComputeMachinesListInputV1, list: (input: HomeComputeMachinesListInputV1) => Promise<Outcome>,
): Promise<Outcome> => askNewerFirst({ includeInventoryDeleteStatus: true as const }, (status) =>
  status.includeInventoryDeleteStatus
    ? list({ ...input, includeRecovery: true, includeInventory: true, ...status })
    : askNewerFirst({ includeRecovery: true as const, includeInventory: true as const }, (fields) => list({ ...input, ...fields })));

/** The computers that are on, one page at a time. */
export function listHomeComputeMachines(
  { scope, signal, ...input }: Scoped & HomeComputeMachinesListInputV1,
): Promise<HomeGovernanceQueryOutcome<HomeComputeMachinesListResultV1>> {
  return listComputeWithInventory(input, (asked) => query({
    scope, ...(signal ? { signal } : {}), actionId: 'home.compute.machines.list', input: asked,
    parse: (value) => HomeComputeMachinesListResultV1Schema.safeParse(value),
  }));
}

/**
 * Deletes a computer the provider still has under this Home's mark without a Happier record, on the Home's own provider
 * or, with `teamId`, on that Team's. `reviewedDependencies`: the person was told that the files on it go too.
 */
export async function deleteUnrecordedComputer(
  { scope, broker, signal, ...providerInventory }: Scoped & ManagedInventoryDeleteInputV1['providerInventory']
    & Pick<HomeComputeProviderV1, 'broker'>,
): Promise<HomeGovernanceValueMutationOutcome<Readonly<{ kind: 'provider-inventory-deleted' }>>> {
  const homeId = resolvePortableServerIdentityForRoutingId(scope.serverId);
  if (!homeId) {
    return { kind: 'failed', failure: homeDomainFailureFromActionFailure({ errorCode: 'server_unreachable' }) };
  }
  const input = { homeId, intent: 'delete', reviewedDependencies: true, providerInventory } as const;
  const brokerJob = broker ? await prepareComputeInventoryDelete(scope, broker, input) : undefined;
  if (brokerJob && 'kind' in brokerJob) return brokerJob;
  return mutate({
    scope, actionId: MANAGED_DELETE_ACTION_ID_V1, approval: 'surface_confirmed',
    input: { ...input, ...(brokerJob ? { brokerJob } : {}) },
    parse: (value) => ManagedInventoryDeleteOutputV1Schema.safeParse(value),
  });
}

export function stopHomeComputeMachine(
  { scope, managedId }: Scoped & Readonly<{ managedId: string }>,
): Promise<HomeGovernanceValueMutationOutcome<Readonly<{ ok: true }>>> {
  return mutate({
    scope, actionId: 'home.compute.machines.stop', input: { managedId }, approval: 'surface_confirmed',
    parse: (value) => HomeComputeMachineStopResultV1Schema.safeParse(value),
  });
}
