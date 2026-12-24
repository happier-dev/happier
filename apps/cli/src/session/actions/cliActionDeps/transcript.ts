import type { CliActionDepsParams } from './types';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { readProvenLimitedApiToken, readRequesterApiTokenExactSessionMaterial } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { SHARED_SESSION_READ_REFUSED_ERROR_V1 } from '@happier-dev/protocol/actions/actionIds';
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
  return { ok: false, errorCode: code, errorMessage: code === SHARED_SESSION_READ_REFUSED_ERROR_V1 ? SHARED_SESSION_READ_REFUSED : code };
}

/** For the Agent, which can then tell the person what to do. */
const SHARED_SESSION_READ_REFUSED = 'People who share this Session can\u2019t read that text. '
  + 'It can be read when the owner of this Session asks for it in a typed message here, '
  + 'from the App or a command line signed in with this version.';

export function createCliTranscriptActionDeps(
  params: Pick<CliActionDepsParams, 'credentials' | 'resolveServerFeaturesSnapshot' | 'includeInheritedHistory'>,
  { resolveServerRequestHeaders, projectHomeAdmission, withProjectHome }: Readonly<{
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  }> & Pick<CliProjectAdmission, 'projectHomeAdmission' | 'withProjectHome'>,
): Pick<ActionExecutorDeps, 'sessionHistoryGet' | 'sessionInputResultGet' | 'sessionTranscriptGet' | 'sessionEventsGet' | 'sessionRecentMessagesGet'> {
  const readFromHome = async <T>(serverId: string | null | undefined, context: ActionExecutorContext | undefined,
    read: () => Promise<T>): Promise<T> => {
    const denied = await projectHomeAdmission(serverId ?? undefined, context);
    if (denied) throw createActionExecuteFailureError(denied);
    return withProjectHome(read);
  };
  return {

    sessionHistoryGet: async ({ sessionId, serverId, limit, format, includeMeta, includeStructuredPayload }) => readFromHome(serverId, undefined, async () => {
	      if (!params.credentials) {
	        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
	      }
	      const normalizedLimit =
	        typeof limit === 'number' && Number.isFinite(limit) && limit > 0
	          ? Math.min(1000, Math.floor(limit))
	          : 50;
	      const normalizedFormat = format === 'raw' || format === 'compact' ? format : 'compact';
	      const { getSessionEvents } = await import("@/session/services/getSessionEvents");
	      return await getSessionEvents({
	        credentials: params.credentials,
	        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
	        idOrPrefix: sessionId,
	        limit: normalizedLimit,
	        format: normalizedFormat,
	        includeMeta: includeMeta === true,
	        includeStructuredPayload: includeStructuredPayload === true,
	      }).catch(homeRefusalResult);
	    }),

    sessionInputResultGet: async ({ context, sessionId, localId, projection, callerPluginId, serverId, signal }) => readFromHome(serverId, context, async () => {
      if (!params.credentials) return { ok: false, code: 'result_read_failed' };
      const { readSessionInputResult } = await import('@/session/services/sendSessionMessage');
      const exactSessionMaterial = readRequesterApiTokenExactSessionMaterial(context?.externalActionExecutionAuthorization, sessionId);
      return readSessionInputResult({ credentials: params.credentials, idOrPrefix: sessionId, localId,
        ...(exactSessionMaterial ? { exactSessionMaterial } : {}),
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        ...(projection ? { projection } : {}),
        ...(callerPluginId ? { callerPluginId } : {}), ...(serverId ? { serverId } : {}), ...(signal ? { signal } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context,
          context?.externalActionExecutionAuthorization?.binding.actionId ?? 'session.input.result.get', request),
      });
    }),
    sessionTranscriptGet: async ({
      context,
      serverId,
      sessionId,
      messageId,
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
      includeMeta,
      includeRaw,
      includeStructuredPayload,
      maxCharsPerMessage,
      maxRawPayloadChars,
      signal,
    }) => readFromHome(serverId, context, async () => {
      if (!params.credentials) {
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
      const { getSessionTranscript } = await import("@/session/services/getSessionTranscript");
      const authorization = context?.externalActionExecutionAuthorization;
      const exactSessionMaterial = readProvenLimitedApiToken(authorization)
        ? readRequesterApiTokenExactSessionMaterial(authorization, sessionId) : undefined;
      return await getSessionTranscript({
        credentials: params.credentials,
        ...(exactSessionMaterial ? { exactSessionMaterial } : {}),
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        resolveAuthorizationHeaders,
        idOrPrefix: sessionId,
        ...(messageId !== undefined ? { messageId } : {}),
        ...(params.includeInheritedHistory && !context?.externalActionExecutionAuthorization
          ? { includeInheritedHistory: true as const } : {}),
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
        ...(typeof includeMeta === 'boolean' ? { includeMeta } : {}),
        ...(typeof includeRaw === 'boolean' ? { includeRaw } : {}),
        ...(typeof includeStructuredPayload === 'boolean' ? { includeStructuredPayload } : {}),
        ...(maxCharsPerMessage !== undefined ? { maxCharsPerMessage } : {}),
        ...(maxRawPayloadChars !== undefined ? { maxRawPayloadChars } : {}),
        ...(signal ? { signal } : {}),
      }).catch(homeRefusalResult);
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
      includeMeta,
      includeRaw,
      includeStructuredPayload,
      maxTextChars,
      maxPayloadChars,
    }, { context }) => readFromHome(serverId, context, async () => {
      if (!params.credentials) {
        return { ok: false, errorCode: 'not_authenticated', errorMessage: 'not_authenticated' };
      }
      const authorization = context?.externalActionExecutionAuthorization;
      const { getSessionEvents } = await import("@/session/services/getSessionEvents");
      return await getSessionEvents({
        credentials: params.credentials,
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
        ...(typeof includeMeta === 'boolean' ? { includeMeta } : {}),
        ...(typeof includeRaw === 'boolean' ? { includeRaw } : {}),
        ...(typeof includeStructuredPayload === 'boolean' ? { includeStructuredPayload } : {}),
        ...(typeof maxTextChars === 'number' ? { maxTextChars } : {}),
        ...(typeof maxPayloadChars === 'number' ? { maxPayloadChars } : {}),
      }).catch(homeRefusalResult);
    }),

    sessionRecentMessagesGet: async ({ sessionId, serverId, limit, cursor, includeUser, includeAssistant, maxCharsPerMessage }) => readFromHome(serverId, undefined, async () => {
      if (!params.credentials) {
        return { ok: false, errorCode: 'not_authenticated', errorMessage: 'not_authenticated' };
      }
      const { getSessionTranscript } = await import("@/session/services/getSessionTranscript");
      return await getSessionTranscript({
        credentials: params.credentials,
        serverFeaturesSnapshot: await params.resolveServerFeaturesSnapshot?.(),
        idOrPrefix: sessionId,
        ...(typeof limit === 'number' ? { limit } : {}),
        ...(Object.prototype.hasOwnProperty.call({ cursor }, 'cursor') ? { cursor: cursor ?? null } : {}),
        roles: [
          ...(includeUser === false ? [] : ['user' as const]),
          ...(includeAssistant === false ? [] : ['assistant' as const]),
        ],
        ...(Object.prototype.hasOwnProperty.call({ maxCharsPerMessage }, 'maxCharsPerMessage') ? { maxCharsPerMessage: maxCharsPerMessage ?? null } : {}),
      }).catch(homeRefusalResult);
    }),
  };
}
