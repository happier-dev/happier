import type { ConnectedServiceBindingsV2, SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol';
import type { MultiProviderPoolPinV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';

import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import {
  admitConnectedServiceAuthForSpawn,
  ConnectedServiceSpawnModelUnavailableError,
  ConnectedServiceSpawnNoEligibleMemberError,
  type ConnectedServiceSpawnAdmission,
} from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { AdmittedRequesterSessionBootstrap, prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';

export type MultiProviderPoolLaunchAccountAdmission = Readonly<{
  agentId: string;
  requesterAccountId: string;
  bindings: ConnectedServiceBindingsV2;
  auth: ConnectedServiceSpawnAdmission;
}>;

/** The complete host-local birth decision. Only the pin is persisted. */
export type MultiProviderPoolLaunchAdmission = Readonly<{
  pin: MultiProviderPoolPinV1;
  account: MultiProviderPoolLaunchAccountAdmission;
}>;

export type MultiProviderPoolLaunchCandidate = Readonly<{
  requesterAccountId: string;
  agentId: string;
  modelId: string;
  bindings: ConnectedServiceBindingsV2;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  creationTag: string;
  signal?: AbortSignal;
}>;

type LaunchAdmissionPorts = Omit<Parameters<typeof admitConnectedServiceAuthForSpawn>[0],
  'agentId' | 'modelId' | 'connectedServicesBindingsRaw' | 'materializationKey' | 'resolveQualifiedPurposeBindingSnapshot'>;

export type AdmitMultiProviderPoolLaunchRoute = (
  candidate: MultiProviderPoolLaunchCandidate,
  requester?: AdmittedRequesterSessionBootstrap,
) => Promise<
  | Readonly<{ kind: 'admitted'; launchAccountAdmission: MultiProviderPoolLaunchAccountAdmission }>
  | Readonly<{ kind: 'exhausted' }>
>;

export type MultiProviderPoolLaunchPort = Readonly<{
  admitRoute: AdmitMultiProviderPoolLaunchRoute;
  prepareRequester: (accountId: string, signal?: AbortSignal) => ReturnType<typeof prepareRequesterSessionBootstrap>;
}>;

/** Reuse the same credential, purpose and quota admission used for ordinary Agent launch. */
export async function admitMultiProviderPoolLaunchRoute(
  candidate: MultiProviderPoolLaunchCandidate,
  ports: LaunchAdmissionPorts,
): ReturnType<AdmitMultiProviderPoolLaunchRoute> {
  const { agentId, bindings, modelId, creationTag, teamCredentialBindings, signal } = candidate;
  const purposeSnapshot = await readCurrentCatalogHook(agentId, catalogEntry =>
    resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId, bindings, teamCredentialBindings,
      contributions: readCurrentContributionRegistry(), catalogEntry,
    }));
  try {
    const auth = await admitConnectedServiceAuthForSpawn({
      ...ports, agentId, modelId, connectedServicesBindingsRaw: bindings, signal,
      materializationKey: creationTag, resolveQualifiedPurposeBindingSnapshot: () => purposeSnapshot,
    });
    if (!auth) throw new Error('multi_provider_pool_launch_admission_unavailable');
    return { kind: 'admitted', launchAccountAdmission: { agentId, requesterAccountId: candidate.requesterAccountId, bindings, auth } };
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof ConnectedServiceSpawnNoEligibleMemberError || error instanceof ConnectedServiceSpawnModelUnavailableError) {
      return { kind: 'exhausted' };
    }
    throw error;
  }
}
