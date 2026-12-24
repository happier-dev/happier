import type {
  ConnectedServiceCredentialRevisionV1,
  ConnectedServiceId,
} from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';
import type { Credentials } from '@/persistence';

import { resolveConnectedServiceCredentialsWithRevisions, type ResolvedConnectedServiceCredential } from '@/cloud/connectedServices/resolveConnectedServiceCredentials';
import type { ConnectedServiceSharedGenerationMutationCurrentness } from './lifecycleTypes';

export type ConnectedServiceGroupMutationTarget = Readonly<{
  serviceId: ConnectedServiceId;
  groupId: string;
  profileId: string;
  generation: number;
  credentialRevision: ConnectedServiceCredentialRevisionV1 | null;
}>;

/**
 * One authoritative currentness reader for every revisioned group-home mutation. Providers invoke
 * it inside their existing destination lock immediately before writing bytes; callers do not
 * maintain a parallel projection or compare spawn-time identity.
 */
export function createConnectedServiceGroupMutationCurrentnessValidator(deps: Readonly<{
  api: ApiClient;
  credentials: Credentials;
}>): (input: ConnectedServiceGroupMutationTarget) => Promise<
  | { current: true }
  | (Extract<ConnectedServiceSharedGenerationMutationCurrentness, { current: false }> & (
      | { reason: 'group_read_unavailable' | 'group_unavailable' | 'credential_read_unavailable' }
      | { reason: 'group_generation_superseded' | 'credential_revision_superseded'; resolvedCredential: ResolvedConnectedServiceCredential }
    ))
> {
  return async (input) => {
    const currentGroup = await deps.api.getConnectedServiceAuthGroup({
      serviceId: input.serviceId,
      groupId: input.groupId,
    }).catch(() => undefined);
    if (currentGroup === undefined) return { current: false, reason: 'group_read_unavailable' };
    if (!currentGroup?.activeProfileId) return { current: false, reason: 'group_unavailable' };
    const currentResolved = await resolveConnectedServiceCredentialsWithRevisions({
      credentials: deps.credentials,
      api: deps.api,
      bindings: [{ serviceId: input.serviceId, profileId: currentGroup.activeProfileId }],
    }).then((byServiceId) => byServiceId.get(input.serviceId) ?? null).catch(() => null);
    if (!currentResolved) return { current: false, reason: 'credential_read_unavailable' };
    const groupChanged = currentGroup.activeProfileId !== input.profileId || currentGroup.generation !== input.generation;
    if (!groupChanged && currentResolved.credentialRevision === input.credentialRevision) return { current: true };
    return {
      current: false,
      reason: groupChanged ? 'group_generation_superseded' : 'credential_revision_superseded',
      authoritativeTarget: {
        profileId: currentGroup.activeProfileId,
        generation: currentGroup.generation,
        credentialRevision: currentResolved.credentialRevision,
      },
      resolvedCredential: currentResolved,
    };
  };
}
