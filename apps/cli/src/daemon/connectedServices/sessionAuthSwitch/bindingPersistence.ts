import { projectProviderObservedAccountMetadata } from './providerObservedAccountMetadata';
import { readConnectedServiceMaterializationIdentityV1FromMetadata, writeConnectedServiceMaterializationIdentityV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import type { ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { readSessionUsageLimitRecoveryFromMetadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import type { CatalogAgentId } from '@/agent/catalog/types';
import { hasSameUsageLimitRecoveryIdentity } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { readUsageLimitWaitOfReplacedAccount } from '@/session/usageLimitRecoveryControls/usageLimitRecoverySelectedAuth';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { generateConnectedServiceMaterializationIdentityV1 } from "@/daemon/connectedServices/materialization/identity";

export async function persistSessionConnectedServiceBindings(
  input: Readonly<{
    token: string;
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    sessionId: string;
    connectedServiceMaterializationIdentityV1?: ConnectedServiceMaterializationIdentityV1 | null;
    teamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
    teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
    /** The wait a failed switch had ended, put back together with the account it waits for. */
    restoredUsageLimitWait?: SessionUsageLimitRecoveryV1;
  }> & (Readonly<{ normalizedBindings: ConnectedServiceBindingsV2; providerObservedAccount?: never; isCurrent?: never }>
    | Readonly<{ normalizedBindings?: never; providerObservedAccount: Readonly<{ serviceId: import('@happier-dev/protocol').ConnectedAccountServiceKey; groupId: string; profileId: string }>; isCurrent: () => boolean | Promise<boolean> }>),
): Promise<Readonly<{ endedUsageLimitWait: SessionUsageLimitRecoveryV1 | null }>> {
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control',
    token: input.token,
    sessionId: input.sessionId,
  });
  if (!rawSession) {
    throw new Error('session_not_found');
  }
  let endedUsageLimitWait: SessionUsageLimitRecoveryV1 | null = null;
  await updateSessionMetadataWithRetry({
    token: input.token,
    credentials: input.credentials,
    sessionId: input.sessionId,
    rawSession,
    ...(input.providerObservedAccount ? { currentness: { verifyCurrent: async () => input.isCurrent() } } : {}),
    ...(input.teamCredentialBindings
      ? {
          teamCredentialBindings: input.teamCredentialBindings,
          teamCredentialBindingOperation:
            'session.connected_service.switch' as const,
        }
      : {}),
    ...(input.teamVisibilityGrantConsent
      ? { teamVisibilityGrantConsent: input.teamVisibilityGrantConsent }
      : {}),
    updater: async (metadata) => {
      if (input.providerObservedAccount && !await input.isCurrent()) return metadata;
      const projected = input.providerObservedAccount
        ? projectProviderObservedAccountMetadata(metadata, input.providerObservedAccount)
        : { ...metadata, connectedServices: input.normalizedBindings };
      if (projected === metadata) return metadata;
      const existingUpdatedAt =
        typeof metadata.connectedServicesUpdatedAt === 'number' &&
        Number.isFinite(metadata.connectedServicesUpdatedAt)
          ? metadata.connectedServicesUpdatedAt
          : 0;
      const materializationIdentity =
        input.connectedServiceMaterializationIdentityV1 ??
        readConnectedServiceMaterializationIdentityV1FromMetadata(metadata);
      // The old account's reset no longer matters to a Session that moved to another account.
      const endedWait = readUsageLimitWaitOfReplacedAccount(metadata, projected.connectedServices);
      endedUsageLimitWait = endedWait;
      const saved = readSessionUsageLimitRecoveryFromMetadata(metadata);
      const restoredWait = input.restoredUsageLimitWait && saved?.status === 'cancelled'
        && hasSameUsageLimitRecoveryIdentity(saved, input.restoredUsageLimitWait) ? input.restoredUsageLimitWait : null;
      const nextMetadata = {
        ...projected,
        ...(endedWait ? { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: { ...endedWait, status: 'cancelled', nextCheckAtMs: null } } : {}),
        ...(restoredWait ? { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: restoredWait } : {}),
        connectedServicesUpdatedAt: Math.max(Date.now(), existingUpdatedAt + 1),
      };
      return materializationIdentity
        ? writeConnectedServiceMaterializationIdentityV1ToMetadata(
            nextMetadata,
            materializationIdentity,
          )
        : nextMetadata;
    },
  });
  return { endedUsageLimitWait };
}

export function selectConnectedServiceCredentialBindingIntentsForPersist(
  input: Readonly<{
    normalizedBindings: ConnectedServiceBindingsV2;
    next?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
    previous?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
  }>,
): Readonly<{
  intents?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
  isNext: boolean;
}> {
  const selectedResourceIds = new Set(
    Object.values(input.normalizedBindings.bindingsByServiceId).flatMap(
      (binding) =>
        binding.source === 'team_resource' ? [binding.resourceId] : [],
    ),
  );
  const containsSelectedResource = (
    intents:
      | import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1
      | undefined,
  ) =>
    intents?.some(
      (intent) =>
        intent.resourceId !== null &&
        selectedResourceIds.has(intent.resourceId),
    ) === true;
  if (containsSelectedResource(input.next))
    return { intents: input.next, isNext: true };
  if (containsSelectedResource(input.previous))
    return { intents: input.previous, isNext: false };
  if (
    selectedResourceIds.size === 0 &&
    input.next?.every((intent) => intent.resourceId === null)
  ) {
    return { intents: input.next, isNext: true };
  }
  return { isNext: false };
}

export async function repairMissingConnectedServiceMaterializationIdentityForSpawn(
  input: Readonly<{
    token: string;
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    sessionId: string;
    agentId: CatalogAgentId;
    connectedServices: ConnectedServiceBindingsV2;
    vendorResumeId: string | null;
  }>,
): Promise<Readonly<{
  identity: ConnectedServiceMaterializationIdentityV1;
  persistAfterMaterialization: () => Promise<void>;
}> | null> {
  const vendorResumeId = readNonBlankOpaqueIdentifier(input.vendorResumeId);
  if (!vendorResumeId) return null;

  const hasConnectedBinding = Object.values(
    input.connectedServices.bindingsByServiceId,
  ).some((binding) => binding.source === 'connected');
  if (!hasConnectedBinding) return null;

  const connectedServiceMaterializationIdentityV1 =
    generateConnectedServiceMaterializationIdentityV1();
  return {
    identity: connectedServiceMaterializationIdentityV1,
    persistAfterMaterialization: async () => {
      await persistSessionConnectedServiceBindings({
        token: input.token,
        credentials: input.credentials,
        sessionId: input.sessionId,
        normalizedBindings: input.connectedServices,
        connectedServiceMaterializationIdentityV1,
      });
    },
  };
}
