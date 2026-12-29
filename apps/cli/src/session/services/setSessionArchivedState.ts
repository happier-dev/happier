import type { StoredCredentials } from '@/persistence';
import { resolveSessionIdOrPrefix } from '@/session/query/resolveSessionId';
import { archiveSessionOnceInactive } from './archiveSessionOnceInactive';
import { requestSessionStop } from './requestSessionStop';
import { isSessionActiveArchiveError, setSessionArchivedStateById } from './sessionArchivedStateById';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { runTracedExternalActionStage } from '@/daemon/externalActions/externalActionPhase';
import { isAgentCaller } from '@happier-dev/protocol/actions/executor/callerContext';
import { readSessionStopConfirmationFailure } from '@happier-dev/protocol/actions/executor/session/stopConfirmation';
import type { SessionStopOutcome } from '@happier-dev/protocol/sessions/control/contract';

export { setSessionArchivedStateById } from './sessionArchivedStateById';

export async function setSessionArchivedState(params: Readonly<{
  credentials: StoredCredentials;
  archived: boolean;
  originRunId?: string;
  signal?: AbortSignal;
  externalAction?: Parameters<typeof requestSessionStop>[0]['externalAction'];
  resolveAuthorizationHeaders?: Parameters<typeof requestSessionStop>[0]['resolveAuthorizationHeaders'];
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  /** The admitted Action host already owns native control for this exact target. */
  stopActiveSession?: (sessionId: string, signal?: AbortSignal) => ReturnType<typeof requestSessionStop>;
} & (
  | { sessionId: string; idOrPrefix?: never }
  | { idOrPrefix: string; sessionId?: never }
)>): Promise<
  | Readonly<{ ok: true; sessionId: string; archivedAt: number | null; stopOutcome?: SessionStopOutcome }>
  | Extract<Awaited<ReturnType<typeof requestSessionStop>>, { ok: false }>
> {
  const actionId = params.archived ? 'session.archive' : 'session.unarchive';
  const signal = params.signal ?? params.externalAction?.context.signal;
  signal?.throwIfAborted();
  const rootRequestId = params.externalAction?.context.actionRequestId;
  // Action admission has already resolved exact members. Only selector callers
  // expand prefixes; archive authorization and active-session Stop remain below.
  const resolved = params.sessionId !== undefined ? { ok: true as const, sessionId: params.sessionId }
    : await runTracedExternalActionStage(actionId, rootRequestId, 'session_archive.resolve_session', () => resolveSessionIdOrPrefix({
    reason: 'session-control',
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
    ...(signal ? { signal } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
  }));
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
    };
  }

  let result;
  try {
    result = await runTracedExternalActionStage(actionId, rootRequestId, 'session_archive.http', () => setSessionArchivedStateById({
      token: params.credentials.token,
      sessionId: resolved.sessionId,
      archived: params.archived,
      ...(params.originRunId !== undefined ? { originRunId: params.originRunId } : {}),
      ...(signal ? { signal } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    }));
  } catch (error) {
    if (!params.archived || !isSessionActiveArchiveError(error)) {
      throw error;
    }

    const stopResult = await (params.stopActiveSession?.(resolved.sessionId, signal) ?? requestSessionStop({
      credentials: params.credentials,
      idOrPrefix: resolved.sessionId,
      stopIntent: 'lifecycle_control',
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
      ...(signal ? { signal } : {}),
      ...(params.externalAction ? { externalAction: { ...params.externalAction, effectActionId: 'session.stop',
        context: { ...params.externalAction.context,
          ...(params.externalAction.context.externalActionExecutionAuthorization?.binding.actionId === 'session.folders.archive'
            ? { externalActionTarget: { kind: 'session' as const, sessionId: resolved.sessionId } } : {}) } } } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    }));
    if (!stopResult.ok) {
      return stopResult;
    }
    const context = params.externalAction?.context;
    const agentStopUnconfirmed = context && isAgentCaller(context)
      && stopResult.stopped === false && stopResult.stopOutcome?.status === 'physical_stop_unconfirmed';
    if (agentStopUnconfirmed || stopResult.effectAttempted === false) {
      const refusal = readSessionStopConfirmationFailure(resolved.sessionId, stopResult);
      if (refusal) {
        const error = agentStopUnconfirmed && refusal.error === refusal.errorCode
          ? 'Stop could not be confirmed. If the Session is still active, check its owning computer, then try Archive again.'
          : refusal.error;
        return { ...refusal, code: refusal.errorCode, error };
      }
    }

    result = await archiveSessionOnceInactive({
      token: params.credentials.token,
      sessionId: resolved.sessionId,
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
      ...(params.originRunId !== undefined ? { originRunId: params.originRunId } : {}),
      ...(signal ? { signal } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    });
  }

  return {
    ok: true,
    sessionId: resolved.sessionId,
    ...result,
  };
}
