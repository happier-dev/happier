import { isDeepStrictEqual } from 'node:util';

import { projectProviderObservedAccountMetadata } from './providerObservedAccountMetadata';
import { readConnectedServiceMaterializationIdentityV1FromMetadata, writeConnectedServiceMaterializationIdentityV1ToMetadata } from '@happier-dev/protocol/sessions/metadata/connectedServiceMaterializationIdentityV1';
import type { ConnectedServiceBindingsV2, ConnectedServiceMaterializationIdentityV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { isPendingUsageLimitRecoveryStatus, readSessionUsageLimitRecoveryFromMetadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { CatalogAgentId } from '@/agent/catalog/types';
import { hasSameUsageLimitRecoveryIdentity, keepsQueueAfterCancellation } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
import { matchesCurrentBinding, readUsageLimitWaitOfReplacedAccount } from '@/session/usageLimitRecoveryControls/usageLimitRecoverySelectedAuth';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { generateConnectedServiceMaterializationIdentityV1 } from "@/daemon/connectedServices/materialization/identity";

function endReplacedWait(recovery: SessionUsageLimitRecoveryV1): SessionUsageLimitRecoveryV1 {
  return { ...recovery, status: 'cancelled', nextCheckAtMs: null,
    lastProbeError: keepsQueueAfterCancellation(recovery) ? null : recovery.lastProbeError };
}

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
    /** A manual switch admits the interrupted turn before it releases the old wait. */
    retainReplacedUsageLimitWait?: true;
    savedChoiceUpdatedAt?: number;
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
      if (input.savedChoiceUpdatedAt !== undefined && metadata.connectedServicesUpdatedAt !== input.savedChoiceUpdatedAt) {
        throw new Error('connected_service_saved_choice_changed');
      }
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
        ...(endedWait && !input.retainReplacedUsageLimitWait ? { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: endReplacedWait(endedWait) } : {}),
        ...(restoredWait ? { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: restoredWait } : {}),
        connectedServicesUpdatedAt: input.savedChoiceUpdatedAt ?? Math.max(Date.now(), existingUpdatedAt + 1),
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

/** A continuation can refuse again on the old account while its replacement is being applied. */
export function readPendingWaitForReplacedAccount(
  metadata: Record<string, unknown>, wait: SessionUsageLimitRecoveryV1,
): SessionUsageLimitRecoveryV1 | null {
  const current = createStoredReadSchema(SessionUsageLimitRecoveryV1Schema)
    .safeParse(metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]).data;
  if (!current) return null;
  if (keepsQueueAfterCancellation(current)) return hasSameUsageLimitRecoveryIdentity(current, wait) ? current : null;
  return isPendingUsageLimitRecoveryStatus(current.status)
    && isDeepStrictEqual(current.selectedAuth, wait.selectedAuth) ? current : null;
}

/** Releases the replaced account's hold. A rollback or a refusal on the new account keeps its own wait. */
export async function releaseReplacedSessionUsageLimitWait(input: Readonly<{
  credentials: Parameters<typeof updateSessionMetadataWithRetry>[0]['credentials'];
  sessionId: string;
  wait: SessionUsageLimitRecoveryV1;
}>): Promise<SessionUsageLimitRecoveryV1 | null> {
  const { credentials, sessionId, wait } = input;
  const token = credentials.token;
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token, sessionId });
  if (!rawSession) throw new Error('session_not_found');
  let released: SessionUsageLimitRecoveryV1 | null = null;
  await updateSessionMetadataWithRetry({
    token, credentials, sessionId, rawSession,
    updater: (metadata) => {
      const current = readPendingWaitForReplacedAccount(metadata, wait);
      const replaced = current ?? wait;
      released = matchesCurrentBinding(metadata, replaced.selectedAuth, Boolean(replaced.runtimeAuthRecoveryAttemptId)) ? null : replaced;
      if (!released || !current) return metadata;
      return {
        ...metadata,
        [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: Object.assign({}, metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY], endReplacedWait(current)),
      };
    },
  });
  return released;
}

/**
 * A Session whose record names its accounts but not the folder they are opened in gets a new one here. Another person's
 * computer can't write that record for an encrypted Session, so one that comes from there arrives like this.
 */
export async function repairMissingConnectedServiceMaterializationIdentityForSpawn(
  input: Readonly<{
    token: string;
    credentials: Parameters<
      typeof updateSessionMetadataWithRetry
    >[0]['credentials'];
    sessionId: string;
    agentId: CatalogAgentId;
    connectedServices: ConnectedServiceBindingsV2;
  }>,
): Promise<Readonly<{
  identity: ConnectedServiceMaterializationIdentityV1;
  persistAfterMaterialization: () => Promise<void>;
}>> {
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
