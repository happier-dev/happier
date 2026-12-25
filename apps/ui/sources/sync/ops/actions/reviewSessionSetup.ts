import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { roleNamesOwnEngineV1, type ResolveRoleSelectionV1Input } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { confirmSessionAgentStartSelectionV1, readRolesOnSessionSetupV1, readSessionAgentStartSelectionResponseV1 } from '@happier-dev/protocol/sessions/agentStartSelectionV1';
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
  startStoppedSession: (stopped: SessionControlTarget, context: ActionExecutorContext) => Promise<ActionExecuteFailure | null>;
  /** The Role layers a Review's Workflow resolves for this person. */
  readRoleSelection: (roleIds: readonly string[], signal?: AbortSignal) => Promise<Omit<ResolveRoleSelectionV1Input, 'roleId' | 'defaultEngine'>>;
  callSession: (request: Readonly<{ sessionId: string; method: string; payload: unknown; signal?: AbortSignal; timeoutMs: null }>) => Promise<unknown>;
}>): NonNullable<ActionExecutorDeps['readReviewSessionSetup']> {
  return async ({ sessionId, reviewers }, context) => {
    const { signal } = context;
    const opened = await ports.readTarget(sessionId, signal).catch((error: unknown) => {
      if (error instanceof SessionSnapshotReadError && (error.httpStatus === 403 || error.httpStatus === 404)) return null;
      throw error;
    });
    const session = opened?.session;
    if (!session || !isSessionAccessOwner(session.access, session.accessLevel)) return null;
    const agentTargetKey = resolveSessionActionDefaultTargetKey(resolveSessionActionDefaultBackend({ session }));
    const roleIds = agentTargetKey && await readRolesOnSessionSetupV1(reviewers, agentTargetKey,
      async roles => {
        const selection = { ...await ports.readRoleSelection(roles, signal), sessionRoles: readSessionRolesV1(session.metadata) ?? undefined };
        return roleId => roleNamesOwnEngineV1({ ...selection, roleId });
      });
    if (!agentTargetKey || !roleIds) return null;
    const refused = await ports.startStoppedSession(opened, context);
    if (refused) return { agentTargetKey, roleIds, selection: { status: 'unavailable', failureCause: projectActionFailureCauseV1(refused, 'session.resume') } };
    const turnId = randomUUID();
    const response = await ports.callSession({ sessionId, method: SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1,
      payload: { turnId }, signal, timeoutMs: null }).catch(() => { signal?.throwIfAborted(); return null; });
    return { agentTargetKey, roleIds, selection: confirmSessionAgentStartSelectionV1(
      readSessionAgentStartSelectionResponseV1(response, { sessionId, turnId })?.selection, agentTargetKey) };
  };
}
