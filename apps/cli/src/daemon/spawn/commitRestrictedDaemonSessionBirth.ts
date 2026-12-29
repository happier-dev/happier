import { z } from 'zod/mini';
import { SessionOrganizationPlacementV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectSessionSharedMetadataV1, SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { decodeBase64, encodeBase64, encrypt } from '@/api/encryption';
import type { SessionMetadata } from '@happier-dev/protocol';
import { readRestrictedSessionBirthCarrier, readRestrictedSessionWorkflowStep, retainRestrictedSessionBirthRequest } from '@/daemon/sessionEncryption/restrictedSessionBirthCarrier';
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
  metadata: SessionMetadata;
  managedCreation?: SessionManagedCreationV1;
  keptOutsideHome?: boolean;
  signal?: AbortSignal;
  onHttpRefusal?: (status: number) => void;
}>) {
  const { authorization, authority, token, metadata, signal } = input;
  const { binding } = authorization;
  const mode = binding.accountEncryptionMode;
  const agentState = { controlledByUser: false };
  let fields;
  if (mode === 'plain') {
    const plain = buildSessionMetadataEnvelopeCreateFields({
      credentials: { token, encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata, agentState, writePolicy: admitAccountWritePolicy({ mode }),
    });
    fields = { ...plain, dataEncryptionKey: null };
  } else if (mode === 'e2ee' && binding.restrictedSessionSpawnCodec) {
    const birth = readRestrictedSessionBirthCarrier(authorization)?.birth;
    if (!birth) return null;
    const sessionKey = decodeBase64(birth.sessionDataKey);
    try {
      const sharedMetadata = projectSessionSharedMetadataV1({ metadata, agentState });
      fields = { metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        sharedMetadata: { ciphertext: encodeBase64(encrypt(sessionKey, 'dataKey', sharedMetadata)) },
        agentState: encodeBase64(encrypt(sessionKey, 'dataKey', agentState)),
        preparedFinalSessionId: birth.sessionId, ownerMetadata: birth.ownerMetadata, dataEncryptionKey: birth.dataEncryptionKey };
    } finally { sessionKey.fill(0); }
  } else {
    return null;
  }
  // Keep the original randomized ciphertext together with the opened key wrap.
  // Retrying this admitted frame must not manufacture a new opaque birth body.
  const workflowStep = readRestrictedSessionWorkflowStep(authorization);
  const encryptedStep = readRestrictedSessionBirthCarrier(authorization)?.workflowStep;
  const preparedBody = { ...fields, encryptionMode: mode,
    ...(input.managedCreation ? { managedCreation: input.managedCreation } : {}),
    ...(input.keptOutsideHome ? { currentStorageState: 'machine_only' } : {}), ...(workflowStep
    ? { originKind: 'run_step', originRunId: workflowStep.runId, workDepth: workflowStep.workDepth,
      ...(encryptedStep ? { ownerRecipientContentPublicKeyFingerprint: encryptedStep.recipientFingerprint } : {}) }
    : { originKind: 'none', workDepth: 0 }) };
  const body = mode === 'e2ee'
    ? retainRestrictedSessionBirthRequest(authorization, () => preparedBody)
    : preparedBody;
  if (!body) return null;
  const agentStartWorkDepth = workflowStep ? undefined : readRestrictedSessionBirthCarrier(authorization)?.startValues?.agentStartWorkDepth;
  const response = await postSessionCreationRequest<unknown>({
    serverUrl: authority.projection.serverHttpBaseUrl, token, restrictedSpawn: binding,
    launchMachineId: binding.machineId, launchInstallationId: binding.installationId,
    body: agentStartWorkDepth === undefined ? body : { ...body, workDepth: agentStartWorkDepth },
    authorizeRequest: request => authority.authorizeRequest(request, signal), signal,
    validateStatus: () => true,
  });
  if (response.status !== 200) input.onHttpRefusal?.(response.status);
  const refusal = workflowStep && response.status !== 200 ? readSessionInitialAccessServerError(response.data, response.status) : null;
  if (refusal) throw refusal;
  const result = restrictedBirthResponse.safeParse(response.data);
  if (response.status !== 200 || !result.success || result.data.session.encryptionMode !== mode) return null;
  // No device of the guest waits for this Session, so this computer publishes the key it made.
  await encryptedStep?.publishKey(result.data.session.id);
  return {
    sessionId: result.data.session.id,
    currentStorageState: result.data.session.currentStorageState,
    created: result.data.created,
    organizationPlacement: result.data.organizationPlacement ?? { folderId: null, tagIds: [] },
  };
}
