import { readPendingNativeGoalHandoff } from '@/session/goalControls/deferredNativeGoal';
import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE, type AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { projectCapabilitySelectionOwnerMetadata } from '@/agent/runtime/capabilitySelectionApply';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

/**
 * The tracked Session's capability-selection keys, read with its requester's credentials. A requester
 * who can't open the owner layer (a shared person) gets the typed unavailable refusal.
 */
export async function readAdmittedCapabilitySelection(input: Readonly<{
  sessionId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal?: AbortSignal;
  includePendingGoal?: true;
  isCurrent(): Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { sessionId, bootstrap, signal } = input;
  const unavailable: AgentRuntimeDaemonServiceResponseV1 = { ok: false, error: {
    code: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, message: 'Requester Session facts are unavailable' } };
  let rawSession: Awaited<ReturnType<typeof fetchSessionById>>;
  try {
    rawSession = await fetchSessionById({
      reason: 'session-control', token: bootstrap.credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
    });
  } catch (error) {
    if (!readAuthenticationStatus(error)) throw error;
    const failureCause = projectActionFailureCauseV1(error, 'requester.capability_selection', { allowUnknownErrorCode: true });
    const code = failureCause.errorCode ?? 'not_authenticated';
    return { ok: false, error: { code, message: 'Home refused the capability-selection read.', failureCause } };
  }
  if (!rawSession || rawSession.id !== sessionId || readSessionAccessProjectionRoleV1(rawSession) !== 'owner') return unavailable;
  const metadata = tryDecryptSessionOwnerMetadataView({
    rawSession, credentials: bootstrap.credentials, accountEncryptionMode: bootstrap.accountEncryptionMode,
  });
  if (!metadata || !await bootstrap.isCurrent(signal) || !await input.isCurrent()) return unavailable;
  const pendingGoal = input.includePendingGoal ? readPendingNativeGoalHandoff(metadata) : undefined;
  return { ok: true, result: { kind: 'admitted_facts', facts: {
    kind: 'capability_selection', metadata: projectCapabilitySelectionOwnerMetadata(metadata),
    ...(pendingGoal ? { pendingGoal } : {}),
  } } };
}
