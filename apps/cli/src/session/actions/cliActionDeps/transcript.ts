import type { CliActionDepsParams } from './types';
import type { CliOriginalAccountMachineActionDispatch } from './machineTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { canUseLocalRuntimeAccount } from '@/daemon/lifecycle/requesterWorkAttribution';
import { actionTargetUnavailable } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { readProvenLimitedApiToken, readRequesterApiTokenExactSessionMaterial } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { readHomeRefusalCode } from '@/api/client/httpStatusError';
import type { getSessionEvents } from '@/session/services/getSessionEvents';
import type { getSessionTranscript } from '@/session/services/getSessionTranscript';
import type { CliProjectAdmission } from './projectAdmission';

/**
 * The Home's typed refusal of this read is the read's result; any other failure still throws. So does a signed
 * request's refusal, which is already a complete Action failure with its request id, phase and remedy.
 */
function homeRefusalResult(error: unknown): Readonly<{ ok: false; errorCode: string; errorMessage: string }> {
  const code = error instanceof SignedHomeAuthorizationHttpError ? null : readHomeRefusalCode(error);
  if (code === null) throw error;
  return { ok: false, errorCode: code, errorMessage: code };
}

export function createCliTranscriptActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'resolveServerFeaturesSnapshot' | 'includeInheritedHistory' | 'openRequesterSessionHere'>,
  { resolveServerRequestHeaders, dispatchOriginalAccountMachineAction, resolveCaptureMachineId,
    resolveProjectHomeIdentity, projectHomeAdmission, withProjectHome }: Readonly<{
    dispatchOriginalAccountMachineAction: CliOriginalAccountMachineActionDispatch;
    resolveCaptureMachineId: () => Promise<string | null>;
    resolveProjectHomeIdentity: () => Promise<string>;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  }> & Pick<CliProjectAdmission, 'projectHomeAdmission' | 'withProjectHome'>,
): Pick<ActionExecutorDeps, 'sessionHistoryGet' | 'sessionInputResultGet' | 'sessionTranscriptGet' | 'sessionEventsGet' | 'readSessionWorkflowCaptureSources'> {
  const { credentials } = params;
  const readFromHome = async <T>(serverId: string | null | undefined, context: ActionExecutorContext | undefined,
    read: () => Promise<T>): Promise<T> => {
    const denied = await projectHomeAdmission(serverId ?? undefined, context);
    if (denied) throw createActionExecuteFailureError(denied);
    return withProjectHome(read);
  };
  const withRequesterSessionMaterial = async <T>(sessionId: string,
    read: (material: Parameters<typeof getSessionTranscript>[0]['exactSessionMaterial']) => Promise<T>,
    context?: ActionExecutorContext, signal?: AbortSignal): Promise<T> => {
    const authorization = context?.externalActionExecutionAuthorization;
    const exactSessionMaterial = readRequesterApiTokenExactSessionMaterial(authorization, sessionId);
    if (exactSessionMaterial || readProvenLimitedApiToken(authorization)) {
      return read(exactSessionMaterial);
    }
    const here = !credentials?.encryption ? await params.openRequesterSessionHere?.(sessionId, signal) : undefined;
    try {
      return await read(here ? { sessionId, material: here.material } : undefined);
    } finally {
      if (here?.material.mode === 'e2ee') here.material.dataEncryptionKey.fill(0);
    }
  };
  return {
    readSessionWorkflowCaptureSources: ({ session, context }) => readFromHome(session.serverId, context, async () => {
      if (!credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const authorization = context.externalActionExecutionAuthorization;
      const localAccountId = readAccountIdFromToken(credentials.token);
      const requesterAccountId = authorization?.binding.accountId ?? localAccountId;
      if (!requesterAccountId || !authorization && (context.actionCaller?.kind === 'session'
        || !await canUseLocalRuntimeAccount(context, localAccountId, session.serverId))) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const { readSessionWorkflowCaptureSources } = await import('@/session/services/readSessionWorkflowCaptureSources');
      const resolveAuthorizationHeaders = (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) =>
        resolveServerRequestHeaders(context, WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1, request);
      const [homeId, localMachineId, serverFeaturesSnapshot] = await Promise.all([
        resolveProjectHomeIdentity(), resolveCaptureMachineId(), params.resolveServerFeaturesSnapshot?.(),
      ]);
      return await withRequesterSessionMaterial(session.sessionId, exactSessionMaterial => readSessionWorkflowCaptureSources({
        credentials, requesterAccountId, homeId, localMachineId, sessionId: session.sessionId, serverFeaturesSnapshot,
        resolveAuthorizationHeaders, exactSessionMaterial, signal: context.signal,
        readOnSessionMachine: async (machineId) => {
          const relayed = await dispatchOriginalAccountMachineAction({ actionId: WORKFLOW_DEFINITION_CAPTURE_ACTION_ID_V1,
            machineId, context, signal: context.signal, input: { kind: 'session', session } });
          return relayed === null ? actionTargetUnavailable('session_transport_absent') : relayed.ok ? relayed.result : relayed;
        },
      }), context, context.signal).catch(error => {
        const refusal = homeRefusalResult(error);
        return { ok: false, errorCode: refusal.errorCode, error: refusal.errorMessage };
      });
    }),

    sessionHistoryGet: async ({ sessionId, serverId, limit, format, includeStructuredPayload }) => readFromHome(serverId, undefined, async () => {
	      if (!credentials) {
	        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
	      }
	      const normalizedLimit =
	        typeof limit === 'number' && Number.isFinite(limit) && limit > 0
	          ? Math.min(1000, Math.floor(limit))
	          : 50;
	      const normalizedFormat = format === 'raw' || format === 'compact' ? format : 'compact';
	      const { getSessionEvents } = await import("@/session/services/getSessionEvents");
	      return await withRequesterSessionMaterial(sessionId, async exactSessionMaterial => getSessionEvents({
	        credentials,
	        ...(exactSessionMaterial ? { exactSessionMaterial } : {}),
	        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
	        idOrPrefix: sessionId,
	        limit: normalizedLimit,
	        format: normalizedFormat,
	        includeStructuredPayload: includeStructuredPayload === true,
	      })).catch(homeRefusalResult);
	    }),

    sessionInputResultGet: async ({ context, sessionId, localId, projection, timeoutSeconds, callerPluginId, serverId, signal }) =>
      readFromHome(serverId, context, async () => {
        if (!credentials) return { ok: false, code: 'result_read_failed' };
        const { readSessionInputResult, waitForSessionInputResult } = await import('@/session/services/sendSessionMessage');
        return withRequesterSessionMaterial(sessionId, async exactSessionMaterial => {
          const request = { credentials, idOrPrefix: sessionId, localId,
            ...(exactSessionMaterial ? { exactSessionMaterial } : {}),
            serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
            ...(serverId ? { serverId } : {}), ...(signal ? { signal } : {}),
            resolveAuthorizationHeaders: (request: Parameters<typeof resolveServerRequestHeaders>[2]) =>
              resolveServerRequestHeaders(context, context?.externalActionExecutionAuthorization?.binding.actionId ?? 'session.input.result.get', request),
          };
          if (timeoutSeconds === undefined || projection === 'reply') {
            return readSessionInputResult({ ...request, ...(projection ? { projection } : {}),
              ...(callerPluginId ? { callerPluginId } : {}) });
          }
          // Scoped authorization travels on every held Home request. The
          // ordinary Account event socket would require a person's bearer.
          const observed = await waitForSessionInputResult({ ...request, timeoutMs: timeoutSeconds * 1_000,
            observeThroughHomeReplyWait: context.externalActionExecutionAuthorization !== undefined });
          if (!observed.ok) throw createActionExecuteFailureError({ ok: false, errorCode: observed.code, error: observed.code,
            ...(observed.candidates ? { candidates: observed.candidates } : {}),
            ...(observed.failureCause ? { failureCause: observed.failureCause } : {}) });
          return { ok: true, sessionId: observed.sessionId, localId: observed.localId, result: observed.result };
        }, context, signal);
      }),
    sessionTranscriptGet: async ({
      context,
      serverId,
      sessionId,
      messageId,
      localId,
      projection,
      callerPluginId,
      limit,
      cursor,
      direction,
      scope,
      sidechainId,
      roles,
      includeTools,
      includeReasoning,
      includeEvents,
      includeRaw,
      includeStructuredPayload,
      maxCharsPerMessage,
      maxRawPayloadChars,
      signal,
    }) => readFromHome(serverId, context, async () => {
      if (!credentials) {
        return { ok: false, errorCode: 'not_authenticated', errorMessage: 'not_authenticated' };
      }
      const resolveAuthorizationHeaders = (request: Readonly<{
        method: 'GET' | 'POST'; path: string; body?: unknown;
      }>) => resolveServerRequestHeaders(context,
        context?.externalActionExecutionAuthorization?.binding.actionId ?? 'session.transcript.get', request);
      if (!resolveAuthorizationHeaders({
        method: 'GET', path: '/v1/account/encryption/currentness',
      })) {
        return { ok: false, errorCode: 'not_authenticated', errorMessage: 'not_authenticated' };
      }
      const includeInheritedHistory = params.includeInheritedHistory && !context?.externalActionExecutionAuthorization;
      const useLocalAccount = includeInheritedHistory && context?.authority !== 'account_automation';
      const { getSessionTranscript } = await import("@/session/services/getSessionTranscript");
      return await withRequesterSessionMaterial(sessionId, async exactSessionMaterial => getSessionTranscript({
        credentials,
        ...(exactSessionMaterial ? { exactSessionMaterial } : {}),
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        ...(useLocalAccount ? {} : { resolveAuthorizationHeaders }),
        idOrPrefix: sessionId,
        ...(messageId !== undefined ? { messageId } : {}),
        ...(localId !== undefined ? { localId } : {}),
        ...(includeInheritedHistory ? { includeInheritedHistory: true as const } : {}),
        ...(projection ? { projection } : {}),
        ...(callerPluginId ? { callerPluginId } : {}),
        ...(typeof limit === 'number' ? { limit } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
        ...(direction ? { direction } : {}),
        ...(scope ? { scope } : {}),
        ...(sidechainId !== undefined ? { sidechainId } : {}),
        ...(roles ? { roles } : {}),
        ...(typeof includeTools === 'boolean' ? { includeTools } : {}),
        ...(typeof includeReasoning === 'boolean' ? { includeReasoning } : {}),
        ...(typeof includeEvents === 'boolean' ? { includeEvents } : {}),
        ...(typeof includeRaw === 'boolean' ? { includeRaw } : {}),
        ...(typeof includeStructuredPayload === 'boolean' ? { includeStructuredPayload } : {}),
        ...(maxCharsPerMessage !== undefined ? { maxCharsPerMessage } : {}),
        ...(maxRawPayloadChars !== undefined ? { maxRawPayloadChars } : {}),
        ...(signal ? { signal } : {}),
      }), context, signal).catch(homeRefusalResult);
    }),

    sessionEventsGet: async ({
      sessionId,
      serverId,
      limit,
      cursor,
      direction,
      scope,
      sidechainId,
      roles,
      kinds,
      format,
      includeRaw,
      includeStructuredPayload,
      maxTextChars,
      maxPayloadChars,
    }, { context }) => readFromHome(serverId, context, async () => {
      if (!credentials) {
        return { ok: false, errorCode: 'not_authenticated', errorMessage: 'not_authenticated' };
      }
      const authorization = context?.externalActionExecutionAuthorization;
      const { getSessionEvents } = await import("@/session/services/getSessionEvents");
      return await withRequesterSessionMaterial(sessionId, async exactSessionMaterial => getSessionEvents({
        credentials,
        ...(exactSessionMaterial ? { exactSessionMaterial } : {}),
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        // Home decides an Agent's read by the signed request, as for `sessionTranscriptGet`.
        ...(authorization ? { resolveAuthorizationHeaders: (request: Readonly<{ method: 'GET' | 'POST'; path: string; body?: unknown }>) =>
          resolveServerRequestHeaders(context, authorization.binding.actionId, request) } : {}),
        idOrPrefix: sessionId,
        ...(typeof limit === 'number' ? { limit } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
        ...(direction ? { direction } : {}),
        ...(scope ? { scope } : {}),
        ...(sidechainId !== undefined ? { sidechainId } : {}),
        ...(roles ? { roles } : {}),
        ...(kinds ? { kinds } : {}),
        ...(format ? { format } : {}),
        ...(typeof includeRaw === 'boolean' ? { includeRaw } : {}),
        ...(typeof includeStructuredPayload === 'boolean' ? { includeStructuredPayload } : {}),
        ...(typeof maxTextChars === 'number' ? { maxTextChars } : {}),
        ...(typeof maxPayloadChars === 'number' ? { maxPayloadChars } : {}),
      }), context).catch(homeRefusalResult);
    }),
  };
}
