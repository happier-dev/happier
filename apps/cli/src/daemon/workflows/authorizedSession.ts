import { SessionCreationCorrespondenceV1ReadSchema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { WorkflowConversationUnavailableDetailsV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import type { StoredCredentials } from '@/persistence';
import { resolveSessionTransportContext, type ResolvedSessionTransportTarget } from '@/session/services/resolveSessionTransportContext';
import { isEnrolledRunCredentials, openEnrolledStepSession } from './enrolledStepSession';
import { readSessionOwnerMetadata } from './heldWorkflowStepSession';

export type WorkflowSessionAuthorizationHeaders = NonNullable<Parameters<typeof resolveSessionTransportContext>[0]['resolveAuthorizationHeaders']>;

export type WorkflowAuthorizedSession = Readonly<{
  target: ResolvedSessionTransportTarget; metadata: Record<string, unknown>; machineId: string;
}>;

export async function resolveWorkflowAuthorizedSession(params: Readonly<{
  credentials: StoredCredentials; sessionId: string; machineId?: string; signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
  sessionCreationTag?: SessionCreationTagV1;
  /** What `sessionCreationTag` was derived from. */
  creationKey?: string;
  stoppedStepCreationKey?: string;
  /** A signed API-token requester reads through its signed Home requests, never a bearer. */
  resolveAuthorizationHeaders?: WorkflowSessionAuthorizationHeaders;
  onUnavailable?: (details: WorkflowConversationUnavailableDetailsV1) => void;
  observedSession?: ResolvedSessionTransportTarget['rawSession'];
}>): Promise<WorkflowAuthorizedSession | null> {
  const heldRun = params.credentials.heldWorkflowRun !== undefined;
  const enrolledStep = isEnrolledRunCredentials(params.credentials) ? await openEnrolledStepSession(params) : undefined;
  if (enrolledStep && !enrolledStep.ok) {
    // A plain pressed Workflow may name its requester's existing Session before
    // this computer has enrolled a child Session. Its signed Home headers are
    // the admitted read authority for that one origin Session.
    if (!params.resolveAuthorizationHeaders) {
      params.onUnavailable?.({ code: 'workflow_conversation_unavailable', reason: enrolledStep.reason,
        expected: { kind: 'session', ids: [params.sessionId] }, observed: { kind: 'unavailable' } });
      return null;
    }
  }
  const enrolled = enrolledStep?.ok ? enrolledStep : undefined;
  const target = enrolled ? enrolled.target : await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, () => resolveSessionTransportContext({ reason: 'session-control',
    usage: heldRun ? 'read' : 'owner-read',
    credentials: params.credentials, idOrPrefix: params.sessionId,
    ...(heldRun && params.creationKey !== undefined ? { exact: true } : {}),
    ...(!heldRun && params.observedSession ? { session: params.observedSession } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  }));
  if (!target.ok || target.sessionId !== params.sessionId || target.rawSession.id !== params.sessionId) {
    params.onUnavailable?.({ code: 'workflow_conversation_unavailable',
      reason: target.ok ? 'session_identity_mismatch' : target.code === 'encryption_material_unavailable' ? 'account_scope_unavailable' : 'session_unavailable',
      expected: { kind: 'session', ids: [params.sessionId] },
      observed: target.ok ? { kind: 'session', ids: [target.rawSession.id] } : { kind: 'unavailable', ids: [target.code] } });
    return null;
  }
  const metadata = heldRun || enrolled ? await readSessionOwnerMetadata({
    credentials: params.credentials,
    sessionId: params.sessionId,
    ...(params.creationKey === undefined ? {} : { creationKey: params.creationKey }),
    ...(params.stoppedStepCreationKey === undefined ? {} : { stoppedStepCreationKey: params.stoppedStepCreationKey }),
    accountEncryptionMode: target.accountEncryptionCurrentness?.mode ?? target.mode,
    rawSession: target.rawSession,
  }) : target.historyView?.ownerMetadata ?? null;
  if (!metadata || typeof metadata.machineId !== 'string' || !metadata.machineId.trim()
    || (params.machineId !== undefined && metadata.machineId !== params.machineId)) {
    params.onUnavailable?.({ code: 'workflow_conversation_unavailable', reason: metadata ? 'machine_mismatch' : 'owner_metadata_unavailable',
      expected: { kind: 'string', ...(params.machineId ? { ids: [params.machineId] } : {}) },
      observed: metadata && typeof metadata.machineId === 'string'
        ? { kind: 'string', ids: [metadata.machineId] } : { kind: 'unavailable' } });
    return null;
  }
  // A held Run's step Session already answered for its step: its id comes from that step.
  if (heldRun && params.sessionCreationTag && params.creationKey === undefined) return null;
  if (!heldRun && !enrolled && params.sessionCreationTag) {
    const correspondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(metadata.sessionCreationCorrespondenceV1);
    if (!correspondence.success || correspondence.data.sessionCreationTag !== params.sessionCreationTag
      || correspondence.data.recipe.execution.machineId !== metadata.machineId) return null;
  }
  return { target, metadata, machineId: metadata.machineId };
}
