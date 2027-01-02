import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveSessionCreationTagV1, type SessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

import type { AgentRuntimeDaemonServiceRequestV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { canReadStartedSessions, readOwnRunSessionStarter } from '@/agent/runtime/bridges/executionRun/requesterScope';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

type SessionActionOperation = Extract<AgentRuntimeDaemonServiceRequestV1['operation'], { kind: 'action.execute' }>;

/** Consumes the verified local occurrence. No return information is read from the authored Action input. */
export async function readRunSessionStartContext(
  operation: SessionActionOperation,
  sessionId: string,
  /** The sign-in the Session's own host holds. Without one the host can't bring a result back, so the Session gets a manager. */
  hostSignIn: Pick<StoredCredentials, 'token' | 'encryption' | 'accountXWingPublicKey'> | undefined,
): Promise<Readonly<{ sessionStartRunNamespace: SessionCreationTagV1 }> | undefined> {
  const installedAccountId = hostSignIn && canReadStartedSessions(hostSignIn) ? readAccountIdFromToken(hostSignIn.token) : null;
  if (!installedAccountId || operation.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || !operation.executionRun) return undefined;
  const run = (await readRetainedExecutionRunRecord(operation.executionRun.runId))?.state;
  if (run?.sessionId !== sessionId || !readOwnRunSessionStarter(run, installedAccountId, operation.witness)) return undefined;
  return { sessionStartRunNamespace: deriveSessionCreationTagV1({
    callerCreationNamespace: 'execution-run', creationKey: run.runId,
  }) };
}
