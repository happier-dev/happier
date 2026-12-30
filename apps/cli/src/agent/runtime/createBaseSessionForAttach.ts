import type { AgentState, Metadata, Session as ApiSession } from '@/api/types';
import { readSessionAttachFromEnv, readSessionAttachFromFile, type SessionAttachSecret } from '@/agent/runtime/sessionAttach';
import { bindRestrictedSessionRuntime } from '@/agent/runtime/sessionAttachPayload';
import { SESSION_METADATA_LAYOUT_VERSION_V1, SessionSharedMetadataV1Schema, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { projectCurrentAgentSessionView } from '@happier-dev/agents/session/state/metadataWriters';
import { resolveAgentIdFromSessionMetadata, resolveSessionMetadataAgentIdentity } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { SessionCreationCorrespondenceV1ReadSchema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

export async function createBaseSessionForAttach(opts: Readonly<{
  existingSessionId: string;
  metadata: Metadata;
  state: AgentState;
  pendingBirth?: true;
  sessionAttachFilePath?: string;
  /** Already-authenticated process-local custody; never persisted or read from Account state. */
  sessionAttachSecret?: SessionAttachSecret;
}>): Promise<ApiSession> {
  const existingSessionId = opts.existingSessionId.trim();
  if (!existingSessionId) {
    throw new Error('Missing existingSessionId');
  }

  const attach = opts.sessionAttachSecret
    ?? (opts.sessionAttachFilePath
      ? await readSessionAttachFromFile(opts.sessionAttachFilePath)
      : await readSessionAttachFromEnv());
  if (!attach) {
    throw new Error(`Cannot resume session ${existingSessionId}: missing session attach secret`);
  }
  const restrictedRuntime = attach.restrictedSessionRuntime;
  if (restrictedRuntime && (restrictedRuntime.sessionId !== existingSessionId
    || attach.snapshot?.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1)) {
    throw new Error('restricted_session_attach_scope_mismatch');
  }
  const lastObservedMessageSeq =
    typeof attach.lastObservedMessageSeq === 'number' && Number.isFinite(attach.lastObservedMessageSeq) && attach.lastObservedMessageSeq >= 0
      ? Math.trunc(attach.lastObservedMessageSeq)
      : undefined;
  const seq = lastObservedMessageSeq ?? 0;
  const initialTranscriptAfterSeq =
    typeof attach.initialTranscriptAfterSeq === 'number'
    && Number.isFinite(attach.initialTranscriptAfterSeq)
    && attach.initialTranscriptAfterSeq >= 0
      ? Math.trunc(attach.initialTranscriptAfterSeq)
      : lastObservedMessageSeq;
  const persistedMetadata = (() => {
    const snapshot = attach.snapshot;
    if (snapshot?.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1) {
      return snapshot?.metadata ?? opts.metadata;
    }
    // The shared settings its daemon opened, with the limits of its start.
    if (restrictedRuntime) return snapshot.metadata;
    const sharedMetadata = SessionSharedMetadataV1Schema.safeParse(snapshot.metadata);
    if (!sharedMetadata.success) {
      throw new Error(
        `Cannot resume session ${existingSessionId}: invalid shared metadata envelope`,
      );
    }
    if (!snapshot.ownerMetadata || !snapshot.ownerMetadataEnvelope) {
      throw new Error(
        `Cannot resume session ${existingSessionId}: missing owner metadata envelope`,
      );
    }
    return projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: sharedMetadata.data,
      ownerMetadata: snapshot.ownerMetadata,
    }) as Metadata;
  })();
  const identity = resolveSessionMetadataAgentIdentity(persistedMetadata);
  const correspondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(persistedMetadata.sessionCreationCorrespondenceV1);
  const runnerAgentId = resolveAgentIdFromSessionMetadata(opts.metadata);
  const birthTarget = correspondence.success && runnerAgentId === identity.agentId
    ? correspondence.data.recipe.agentTarget
    : null;
  const runtimeDescriptor = readRuntimeDescriptorV1FromMetadata(opts.metadata);
  // A restricted runner can't read the birth target; its signed start names the Agent the daemon launched.
  const admittedLaunchAgent = !correspondence.success
    && (opts.pendingBirth || attach.snapshot?.sessionCreationOutcome?.disposition === 'created' || restrictedRuntime !== undefined);
  // A committed birth can precede the first runtime publication. The Session
  // client needs the Agent from its immutable birth target or its
  // admitted launch before the ordinary startup merge runs.
  const metadata = ['none', 'birth', 'presentation'].includes(identity.basis) && !identity.ambiguousVendorResumeKeys
    && !readAcpConfiguredBackendV1FromMetadata(persistedMetadata)
    && runnerAgentId && (admittedLaunchAgent || (birthTarget
      && (!birthTarget.definitionId || runtimeDescriptor?.agent.definitionId === birthTarget.definitionId)))
    ? projectCurrentAgentSessionView(persistedMetadata, {
      agentId: runnerAgentId,
      runtimeDescriptor,
      configuredBackend: readAcpConfiguredBackendV1FromMetadata(opts.metadata),
    })
    : persistedMetadata;
  const metadataVersion = attach.snapshot?.metadataVersion ?? -1;
  const agentState = attach.snapshot?.agentState ?? opts.state;
  const agentStateVersion = attach.snapshot?.agentStateVersion ?? -1;
  const organization = {
    ...(attach.snapshot?.committedLaunchTuple?.rawSession.id === existingSessionId
      ? { committedLaunchTuple: attach.snapshot.committedLaunchTuple } : {}),
    ...(attach.snapshot?.sessionCreationOutcome ? { sessionCreationOutcome: attach.snapshot.sessionCreationOutcome } : {}),
    ...(attach.snapshot?.projectKey !== undefined ? { projectKey: attach.snapshot.projectKey } : {}),
    ...(attach.snapshot?.externalLinkedRuntimeBound ? { externalLinkedRuntimeBound: true as const } : {}),
    ...(attach.snapshot?.currentStorageState ? { currentStorageState: attach.snapshot.currentStorageState } : {}),
    ...(attach.snapshot?.acceptedTeamCredentialBinding !== undefined
      ? { acceptedTeamCredentialBinding: attach.snapshot.acceptedTeamCredentialBinding } : {}),
    ...(attach.snapshot?.manager ? { manager: attach.snapshot.manager } : {}),
    ...(attach.snapshot?.origin ? { origin: attach.snapshot.origin } : {}),
    ...(attach.snapshot?.workDepth !== undefined ? { workDepth: attach.snapshot.workDepth } : {}),
  };

  if (attach.encryptionMode === 'plain') {
    return bindRestrictedSessionRuntime<ApiSession>({
      id: existingSessionId,
      ...organization,
      seq,
      ...(initialTranscriptAfterSeq !== undefined ? { initialTranscriptAfterSeq } : {}),
      encryptionMode: 'plain',
      metadata,
      ...(attach.snapshot?.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
        ? {
          metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
          ownerMetadata: attach.snapshot.ownerMetadata,
          ownerMetadataEnvelope: attach.snapshot.ownerMetadataEnvelope ?? null,
        }
        : {}),
      metadataVersion,
      agentState,
      agentStateVersion,
      ...(attach.snapshot?.pendingExecutionRunIds
        ? { pendingExecutionRunIds: attach.snapshot.pendingExecutionRunIds }
        : {}),
    }, restrictedRuntime);
  }

  return bindRestrictedSessionRuntime<ApiSession>({
    id: existingSessionId,
    ...organization,
    seq,
    ...(initialTranscriptAfterSeq !== undefined ? { initialTranscriptAfterSeq } : {}),
    encryptionMode: 'e2ee',
    encryptionKey: attach.encryptionKey,
    encryptionVariant: attach.encryptionVariant,
    metadata,
    ...(attach.snapshot?.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
      ? {
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        ownerMetadata: attach.snapshot.ownerMetadata,
        ownerMetadataEnvelope: attach.snapshot.ownerMetadataEnvelope ?? null,
      }
      : {}),
    metadataVersion,
    agentState,
    agentStateVersion,
    ...(attach.snapshot?.pendingExecutionRunIds
      ? { pendingExecutionRunIds: attach.snapshot.pendingExecutionRunIds }
      : {}),
  }, restrictedRuntime);
}
