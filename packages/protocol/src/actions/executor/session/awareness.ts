import { executeSessionAround } from './around.js';
import { SessionUpdatePostOutputV1Schema } from '../../../sessions/relations/workerUpdateV1.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { completeActionResult } from '../resultProjection.js';
import { SessionManagerSetResultV1Schema, type SessionManagerSetActionInputV1 } from '../../../sessions/follow/sessionManagerV1.js';
import { resolveServerIdForSession } from '../sessionScope.js';
import type { AdmittedActionInputById } from '../../actionSpecs.js';
import { SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1 } from '../../actionIds.js';
import { resolveActionAgentStartContextV1 } from '../agentStartAdmission.js';
import { isAgentCaller } from '../callerContext.js';
import { readActionCallerLedSubtreeSessionIds } from '../sessionLedSubtree.js';
import { usesRequesterSessionCorpus } from '../sessionListAccess.js';
import { isUnapprovedWorkForAnotherPersonV1 } from '../../actionRequestAttributionV1.js';
import { SessionListActionQueryV1Schema } from '../../specs/session/reads.js';
import { isCurrentProjectSessionListCursorV1 } from '../../../sessions/listing/cursor.js';
import { QualifiedProjectKeyV1Schema } from '../../../workspaces/workspaceRefV1.js';
import { hasOwn } from '../../../inputs/inputRecords.js';
import { SESSION_LIST_AWARENESS_UNSUPPORTED_ERROR_CODE, SESSION_LIST_AWARENESS_VIEW_V1, SESSION_LIST_QUERY_UPDATE_REQUIRED_ERROR_CODE, SessionListViewV1Schema, parseSessionAwarenessListResultV1, parseSessionListQueryActionResultV1 } from '../../../sessions/awareness/action.js';
import { normalizeId, readNullableString } from '../inputReading.js';
import { SessionAwarenessProjectionV1Schema } from '../../../sessions/awareness/projectionV1.js';
import { SessionActivityViewV1Schema } from '../../../sessions/awareness/action.js';
import { SessionRecapActionResultV1Schema } from '../../../sessions/awareness/recap.js';
import type { ActionHomeEquivalence, CoreInvocation, DispatchFacts, PreparedCoreAdmission } from '../coreInvocation.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';



export async function dispatchSessionAwareness(inv: Pick<CoreInvocation, 'actionId' | 'admittedInput' | 'deps' | 'ctx' | 'data'> & Readonly<{ sameHome: ActionHomeEquivalence }>): Promise<ActionExecuteResult | null> {
  const { actionId, admittedInput, deps, ctx, data } = inv;

        if (actionId === 'session.update.post') {
          const request = admittedInput as AdmittedActionInputById['session.update.post'];
          if (!deps.sessionUpdatePost) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.update.post' };
          const response = await deps.sessionUpdatePost({ context: ctx, ...request });
          const failure = readActionFailureEnvelope(response);
          if (failure) return failure;
          const output = SessionUpdatePostOutputV1Schema.safeParse(response);
          if (!output.success) return { ok: false, errorCode: 'session_update_invalid_response', error: 'session_update_invalid_response' };
          return completeActionResult(output.data);
        }
        if (actionId === 'session.manager.set') {
          // Core has resolved the operational selector to the exact domain Session id.
          const request = admittedInput as SessionManagerSetActionInputV1;
          if (!deps.sessionManagerSet) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.manager.set' };
          const serverId = resolveServerIdForSession(deps, ctx, request.sessionId);
          const rawResponse = await deps.sessionManagerSet({
            ...request, context: ctx,
            ...(serverId ? { serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          const hostFailure = readActionFailureEnvelope(rawResponse);
          if (hostFailure) return hostFailure;
          const response = SessionManagerSetResultV1Schema.safeParse(rawResponse);
          if (!response.success) return { ok: false, errorCode: 'session_manager_invalid_response', error: 'session_manager_invalid_response' };
          const result = response.data;
          if (!result.ok) return {
            ok: false, errorCode: result.error, error: result.error,
            ...(result.error === 'manager_forbidden' ? { details: { reason: result.reason } } : {}),
          };
          if (result.sessionId !== request.sessionId || result.managerSessionId !== request.managerSessionId) {
            return { ok: false, errorCode: 'session_manager_invalid_response', error: 'session_manager_invalid_response' };
          }
          return completeActionResult(result);
        }

        if (actionId === 'session.list') {
          // Core admitted this exact Action schema; recover its erased id/input correlation.
          const listRequest = admittedInput as AdmittedActionInputById['session.list'];
          if (listRequest.around) return executeSessionAround(deps, ctx, listRequest.around, inv.sameHome);
          if (!deps.sessionList) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const namedProject = listRequest.project === 'current' ? undefined : listRequest.project;
          if (namedProject && ctx.serverId && !inv.sameHome(ctx.serverId, namedProject.serverId)) {
            return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
          }
          const suppliedCursor = listRequest.cursor ?? listRequest.query?.cursor ?? listRequest.query?.attentionCursor;
          if (suppliedCursor && isCurrentProjectSessionListCursorV1(suppliedCursor) !== (listRequest.project === 'current')) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const requestedRoot = listRequest.underSessionId ?? listRequest.query?.underSessionId;
          if (ctx.sessionListAccess === 'current_session' && requestedRoot !== undefined) {
            const caller = await resolveActionAgentStartContextV1(deps, ctx, undefined, { purpose: 'session_scope' });
            if (requestedRoot !== ctx.defaultSessionId?.trim()
              || !caller || 'ok' in caller || caller.caller.kind !== 'session' || caller.caller.sessionId !== requestedRoot) {
              return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list' };
            }
          }
          const forAnotherPerson = isUnapprovedWorkForAnotherPersonV1(ctx);
          const callerSubtree = forAnotherPerson || (!usesRequesterSessionCorpus(ctx, requestedRoot) && (ctx.sessionListAccess === 'led_subtree'
            || (isAgentCaller(ctx) && ctx.sessionListAccess !== 'current_session')));
          const root = requestedRoot ?? (callerSubtree ? ctx.defaultSessionId?.trim() : undefined);
          if (forAnotherPerson && !root) return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list' };
          if (callerSubtree && requestedRoot && requestedRoot !== ctx.defaultSessionId?.trim()
            && !(await readActionCallerLedSubtreeSessionIds(deps, ctx, undefined, [requestedRoot]))?.has(requestedRoot)) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.list' };
          }
          if (root && (listRequest.activeOnly || listRequest.resumableOnly)) {
            return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          }
          const query = root
            ? (listRequest.query
              ? { ...listRequest.query, underSessionId: root }
              : SessionListActionQueryV1Schema.parse(
                {
                  v: 1, storage: listRequest.archivedOnly ? 'archived' : 'active',
                  includeInactive: true, scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
                  underSessionId: root,
                  ...(listRequest.limit !== undefined ? { limit: listRequest.limit } : {}),
                  ...(listRequest.cursor ? { cursor: listRequest.cursor } : {}),
                }))
            : listRequest.query;
          // Choose the Voice view after admission so the published tool only
          // needs to accept its paging arguments.
          const defaultToAwareness = ctx.surface === 'voice' && ctx.voiceActionTransport === 'mounted_client'
            && listRequest.view === undefined && listRequest.includeLastMessagePreview !== true;
          const view = defaultToAwareness ? SESSION_LIST_AWARENESS_VIEW_V1 : listRequest.view;
          const res = await deps.sessionList({
            context: ctx,
            ...(listRequest.project ? { project: listRequest.project } : {}),
            ...(query !== undefined ? { query } : {}),
            ...(view !== undefined ? { view } : {}),
            ...(query === undefined && listRequest.limit !== undefined ? { limit: listRequest.limit } : {}),
            ...(query === undefined && hasOwn(data, 'cursor') ? { cursor: listRequest.cursor ?? null } : {}),
            ...(!defaultToAwareness && listRequest.includeLastMessagePreview !== undefined
              ? { includeLastMessagePreview: listRequest.includeLastMessagePreview } : {}),
            ...(query === undefined && listRequest.activeOnly !== undefined ? { activeOnly: listRequest.activeOnly } : {}),
            ...(query === undefined && listRequest.archivedOnly !== undefined ? { archivedOnly: listRequest.archivedOnly } : {}),
            ...(listRequest.includeSystem !== undefined ? { includeSystem: listRequest.includeSystem } : {}),
            ...(query === undefined && listRequest.resumableOnly !== undefined ? { resumableOnly: listRequest.resumableOnly } : {}),
            ...(listRequest.includeRows !== undefined ? { includeRows: listRequest.includeRows } : {}),
            ...(ctx.serverId !== undefined ? { serverId: ctx.serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          const failure = readActionFailureEnvelope(res);
          if (failure) return failure;
          if (listRequest.project) {
            const applied = QualifiedProjectKeyV1Schema.safeParse(res && typeof res === 'object' && 'project' in res ? res.project : undefined);
            if (!applied.success || namedProject && (applied.data.serverId !== namedProject.serverId
              || applied.data.projectKey !== namedProject.projectKey)) {
              return { ok: false, errorCode: 'session_list_project_filter_unsupported', error: 'session_list_project_filter_unsupported' };
            }
          }
          if (
            query !== undefined
            && !parseSessionListQueryActionResultV1(res)
          ) {
            return {
              ok: false,
              errorCode: SESSION_LIST_QUERY_UPDATE_REQUIRED_ERROR_CODE,
              error: SESSION_LIST_QUERY_UPDATE_REQUIRED_ERROR_CODE,
            };
          }
          if (view === SESSION_LIST_AWARENESS_VIEW_V1) {
            // A host that ignored `view` answers with an ordinary summary list. Refusing it here
            // is what stops an awareness caller from projecting a summary locally and reporting
            // success against an older host (AWI-09).
            if (!parseSessionAwarenessListResultV1(res)) {
              return {
                ok: false,
                errorCode: SESSION_LIST_AWARENESS_UNSUPPORTED_ERROR_CODE,
                error: SESSION_LIST_AWARENESS_UNSUPPORTED_ERROR_CODE,
              };
            }
          }
          return completeActionResult(res);
        }

        if (actionId === 'session.activity.get') {
          if (!deps.sessionActivityGet) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          // The admitted input already satisfied the Action's strict schema, so read the selector
          // through the same canonical owner rather than comparing local literals.
          const view = SessionActivityViewV1Schema.safeParse(data.view);
          const res = await deps.sessionActivityGet({
            context: ctx,
            sessionId,
            ...(view.success ? { view: view.data } : {}),
            ...(data.peerWakeVersion === 1 ? { peerWakeVersion: 1 as const } : {}),
            ...(typeof data.windowSeconds === 'number' ? { windowSeconds: data.windowSeconds } : {}),
            ...(typeof ctx.serverId === 'string' ? { serverId: ctx.serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          if (view.success && view.data === 'recap' && !readActionFailureEnvelope(res)) {
            const parsed = SessionRecapActionResultV1Schema.safeParse(res);
            if (!parsed.success || parsed.data.sessionId !== sessionId) return {
              ok: false, errorCode: 'recap_view_unsupported', error: 'recap_view_unsupported',
            };
            return completeActionResult(parsed.data);
          }
          if (view.success && view.data === SESSION_LIST_AWARENESS_VIEW_V1 && !readActionFailureEnvelope(res)) {
            // A host that ignored `view` answers with its activity digest. Refusing it keeps an
            // awareness caller from reading released booleans as the canonical projection (AWI-09).
            if (!SessionAwarenessProjectionV1Schema.safeParse(res).success) {
              return {
                ok: false,
                errorCode: SESSION_LIST_AWARENESS_UNSUPPORTED_ERROR_CODE,
                error: SESSION_LIST_AWARENESS_UNSUPPORTED_ERROR_CODE,
              };
            }
          }
          return completeActionResult(res);
        }

        if (actionId === SESSION_RECENT_MESSAGES_GET_ACTION_ID_V1) {
          const sessionId = normalizeId(data.sessionId);
          if (!sessionId) return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
          if (!deps.sessionTranscriptGet) {
            return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.transcript.get' };
          }
          const includeUser = data.includeUser !== false;
          const includeAssistant = data.includeAssistant !== false;
          const roles: ('user' | 'assistant')[] = [];
          if (includeUser) roles.push('user');
          if (includeAssistant) roles.push('assistant');
          const serverId = resolveServerIdForSession(deps, ctx, sessionId);
          const res = await deps.sessionTranscriptGet({
            context: ctx,
            sessionId,
            ...(typeof data.limit === 'number' ? { limit: data.limit } : {}),
            ...(hasOwn(data, 'cursor') ? { cursor: readNullableString(data.cursor) } : {}),
            roles,
            ...(hasOwn(data, 'maxCharsPerMessage') ? { maxCharsPerMessage: typeof data.maxCharsPerMessage === 'number' ? data.maxCharsPerMessage : null } : {}),
            ...(serverId ? { serverId } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
          return completeActionResult(res);
        }
  return null;
}
