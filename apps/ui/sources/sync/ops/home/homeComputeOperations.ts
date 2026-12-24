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

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { queryHomeGovernanceAction as query, type HomeGovernanceQueryOutcome } from './homeGovernanceActionExecution';
import { mutateHomeGovernanceForValue as mutate, type HomeGovernanceValueMutationOutcome } from './homeGovernanceOperations';

/**
 * The providers a Home makes cloud computers with, addressed to one explicit Home. The Home decides everything: only an
 * owner is answered, a change is checked against the revision it was read at, and every change answers with the new
 * state. A key only goes in.
 */
type Scoped = Readonly<{ scope: ServerAccountScope; signal?: AbortSignal }>;
type ComputeWrite = Promise<HomeGovernanceValueMutationOutcome<HomeComputeReadV1>>;

export function readHomeCompute(params: Scoped): Promise<HomeGovernanceQueryOutcome<HomeComputeReadV1>> {
  return query({ ...params, actionId: 'home.compute.get', input: {}, parse: (value) => HomeComputeReadV1Schema.safeParse(value) });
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

/** The computers that are on, one page at a time. */
export function listHomeComputeMachines(
  { scope, signal, ...input }: Scoped & HomeComputeMachinesListInputV1,
): Promise<HomeGovernanceQueryOutcome<HomeComputeMachinesListResultV1>> {
  return query({
    scope, ...(signal ? { signal } : {}), actionId: 'home.compute.machines.list', input,
    parse: (value) => HomeComputeMachinesListResultV1Schema.safeParse(value),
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
