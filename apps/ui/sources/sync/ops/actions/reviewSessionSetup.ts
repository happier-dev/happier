import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { confirmSessionAgentStartSelectionV1, readSessionAgentStartSelectionResponseV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
import { randomUUID } from '@/platform/randomUUID';
import { resolveSessionActionDefaultBackend, resolveSessionActionDefaultTargetKey } from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { readMachineControlTargetForSessionAuthority } from '@/sync/ops/sessionMachineTarget';
import { SessionSnapshotReadError } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';

type SessionControlTarget = Awaited<ReturnType<typeof readMachineControlTargetForSessionAuthority>>;

/** What the reviewed Session runs on, for a Review start from the App on the person's own Session. */
export function createReviewSessionSetupReader(ports: Readonly<{
  readTarget: (sessionId: string, signal?: AbortSignal) => Promise<SessionControlTarget>;
  /** The Session's ordinary start for work that needs its computer; null when it runs. */
  startStoppedSession: (stopped: SessionControlTarget, context: ActionExecutorContext) => Promise<Readonly<{ errorCode: string }> | null>;
  callSession: (request: Readonly<{ sessionId: string; method: string; payload: unknown; signal?: AbortSignal; timeoutMs: null }>) => Promise<unknown>;
}>): NonNullable<ActionExecutorDeps['readReviewSessionSetup']> {
  return async ({ sessionId, agentTargetKeys }, context) => {
    const { signal } = context;
    const opened = await ports.readTarget(sessionId, signal).catch((error: unknown) => {
      if (error instanceof SessionSnapshotReadError && (error.httpStatus === 403 || error.httpStatus === 404)) return null;
      throw error;
    });
    const session = opened?.session;
    if (!session || !isSessionAccessOwner(session.access, session.accessLevel)) return null;
    const agentTargetKey = resolveSessionActionDefaultTargetKey(resolveSessionActionDefaultBackend({ session }));
    if (!agentTargetKey || !agentTargetKeys.includes(agentTargetKey)) return null;
    const refused = await ports.startStoppedSession(opened, context);
    if (refused) return { agentTargetKey, selection: { status: 'unavailable', failureCause: { errorCode: refused.errorCode } } };
    const turnId = randomUUID();
    const response = await ports.callSession({ sessionId, method: SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1,
      payload: { turnId }, signal, timeoutMs: null }).catch(() => { signal?.throwIfAborted(); return null; });
    return { agentTargetKey, selection: confirmSessionAgentStartSelectionV1(
      readSessionAgentStartSelectionResponseV1(response, { sessionId, turnId })?.selection, agentTargetKey) };
  };
}
