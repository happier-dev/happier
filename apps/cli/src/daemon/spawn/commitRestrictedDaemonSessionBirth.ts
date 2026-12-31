import { z } from 'zod/mini';
import { SessionOrganizationPlacementV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionCreateOriginFieldsV1 } from '@happier-dev/protocol/sessions/creation/sessionCreateOriginV1';
import type { SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectSessionSharedMetadataV1, SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { decodeBase64, encodeBase64, encrypt } from '@/api/encryption';
import type { SessionManagerV1, SessionMetadata } from '@happier-dev/protocol';
import { readRestrictedSessionBirthCarrier, readRestrictedSessionWorkflowStep, retainRestrictedSessionBirthRequest, type SessionStartApprovalProfile } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
import { readSessionInitialAccessServerError } from '@/api/session/sessionCreationInitialAccess';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { postSessionCreationRequest } from '@/session/transport/http/sessionCreation';

const restrictedBirthResponse = z.object({
  created: z.boolean(),
  organizationPlacement: z.optional(SessionOrganizationPlacementV1Schema),
  session: z.object({ id: z.string().check(z.minLength(1)), encryptionMode: z.enum(['plain', 'e2ee']),
    currentStorageState: z.optional(z.string()) }),
});

export function readRestrictedSessionHttpAuthority(authorization: ExternalActionExecutionAuthorizationV1, token: string) {
  const { binding, requesterHttpProjection } = authorization;
  if (!requesterHttpProjection || requesterHttpProjection.accountId !== binding.accountId
      || requesterHttpProjection.serverIdentityId !== binding.serverIdentityId
      || requesterHttpProjection.accountEncryptionMode !== binding.accountEncryptionMode) return null;
  return {
    projection: requesterHttpProjection,
    async authorizeRequest(request: Readonly<{ method: string; path: string; body?: unknown }>, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const headers = await requesterHttpProjection.createRequestHeaders({
        effectActionId: binding.actionId, ...request, signal,
      });
      return headers ? { ...headers, Authorization: `Bearer ${token}` } : null;
    },
  };
}

/** Keep installed births on the shared, exact-body Session POST. */
export async function commitRestrictedDaemonSessionBirth(input: Readonly<{
  authorization: ExternalActionExecutionAuthorizationV1;
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>;
  token: string;
  metadata: SessionMetadata & SessionStartApprovalProfile;
  managedCreation?: SessionManagedCreationV1;
  /** The place this start has in a Discussion. An encrypted start brings its own with what the person's device sealed. */
  discussion?: Pick<SessionCreateOriginFieldsV1, 'discussionParticipant' | 'discussionParticipantLaunch'>;
  manager?: SessionManagerV1;
  keptOutsideHome?: boolean;
  signal?: AbortSignal;
  onHttpRefusal?: (status: number) => void;
}>) {
  const { authorization, authority, token, metadata, signal } = input;
  const { binding } = authorization;
  const mode = binding.accountEncryptionMode;
  const agentState = { controlledByUser: false };
  const workflowStep = readRestrictedSessionWorkflowStep(authorization);
  const admitted = readRestrictedSessionBirthCarrier(authorization);
  const encryptedStep = admitted?.workflowStep;
  const discussion = mode === 'plain' ? input.discussion : admitted?.discussion && {
    discussionParticipant: admitted.discussion.participant, discussionParticipantLaunch: admitted.discussion.launch };
  const placement = { encryptionMode: mode,
    ...(input.manager ? { manager: input.manager } : {}),
    ...(input.managedCreation ? { managedCreation: input.managedCreation } : {}),
    ...(input.keptOutsideHome ? { currentStorageState: 'machine_only' } : {}),
    ...(workflowStep
      ? { originKind: 'run_step', originRunId: workflowStep.runId, workDepth: workflowStep.workDepth,
        ...(encryptedStep ? { ownerRecipientContentPublicKeyFingerprint: encryptedStep.recipientFingerprint } : {}) }
      : discussion?.discussionParticipant
      ? { originKind: 'discussion', ...discussion, workDepth: 0 }
      : { originKind: 'none', workDepth: 0 }) };
  let body: Readonly<Record<string, unknown>> | undefined;
  if (mode === 'plain') {
    const plain = buildSessionMetadataEnvelopeCreateFields({
      credentials: { token, encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata, agentState, writePolicy: admitAccountWritePolicy({ mode }),
    });
    body = { ...plain, dataEncryptionKey: null, ...placement };
  } else if (mode === 'e2ee' && binding.restrictedSessionSpawnCodec && admitted) {
    // Retrying this admitted frame must reuse the original ciphertext and key wrap.
    body = retainRestrictedSessionBirthRequest(authorization, () => {
      const { birth } = admitted;
      const sessionKey = decodeBase64(birth.sessionDataKey);
      try {
        const sharedMetadata = projectSessionSharedMetadataV1({ metadata, agentState });
        return { metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
          sharedMetadata: { ciphertext: encodeBase64(encrypt(sessionKey, 'dataKey', sharedMetadata)) },
          agentState: encodeBase64(encrypt(sessionKey, 'dataKey', agentState)),
          preparedFinalSessionId: birth.sessionId,
          ownerMetadata: encryptedStep?.sealOwnerMetadata?.(sessionKey, metadata) ?? birth.ownerMetadata,
          dataEncryptionKey: birth.dataEncryptionKey, ...placement };
      } finally { sessionKey.fill(0); }
    });
  }
  if (!body) return null;
  const agentStartWorkDepth = workflowStep ? undefined : admitted?.startValues?.agentStartWorkDepth;
  const response = await postSessionCreationRequest<unknown>({
    serverUrl: authority.projection.serverHttpBaseUrl, token, restrictedSpawn: binding,
    launchMachineId: binding.machineId, launchInstallationId: binding.installationId, accountEncryptionMode: mode,
    body: agentStartWorkDepth === undefined ? body : { ...body, workDepth: agentStartWorkDepth },
    authorizeRequest: request => authority.authorizeRequest(request, signal), signal,
    validateStatus: () => true,
  });
  if (response.status !== 200) input.onHttpRefusal?.(response.status);
  const refusal = workflowStep && response.status !== 200 ? readSessionInitialAccessServerError(response.data, response.status) : null;
  if (refusal) throw refusal;
  const result = restrictedBirthResponse.safeParse(response.data);
  if (response.status !== 200 || !result.success || result.data.session.encryptionMode !== mode) return null;
  // This computer publishes the admitted material for the Session it started for the Run.
  await workflowStep?.publish?.(result.data.session.id);
  return {
    sessionId: result.data.session.id,
    currentStorageState: result.data.session.currentStorageState,
    created: result.data.created,
    organizationPlacement: result.data.organizationPlacement ?? { folderId: null, tagIds: [] },
  };
}
