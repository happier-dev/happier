import { SetSessionAttentionStandingResponseSchema, type SetSessionAttentionStandingRequest } from '@happier-dev/protocol/sessions/organization/standings';
import { SessionOrganizationBatchResponseV1Schema, type SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';

import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { sessionOrganizationStoreFor } from './sessionOrganizationAccountStore';
import { requireSingleSessionOrganizationResult, writeSessionOrganizationBatch, type SessionOrganizationBatchTransport } from './sessionOrganizationBatch';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';

import { resolveSessionOrganizationMutationScope } from './sessionOrganizationMutationOwner';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { HappyError } from '@/utils/errors/errors';
import { markSessionAttentionSettled } from '@/activity/source/pendingNavigationRuntime';

const executeAttentionAction = createFrontDoorActionExecute();

/** One attention batch for the named Sessions of one Home, each with its own optimistic row. */
export async function setSessionAttentionStandings(params: SessionOrganizationBatchTransport & Readonly<{
    sessionIds: readonly string[];
}> & SetSessionAttentionStandingRequest): Promise<SessionOrganizationBatchResponseV1> {
    const request: SetSessionAttentionStandingRequest = params.standing !== undefined ? { standing: params.standing } : {
        remindAt: params.remindAt ?? null,
        ...(params.expectedAgentStateVersion !== undefined ? { expectedAgentStateVersion: params.expectedAgentStateVersion } : {}),
    };
    return await writeSessionOrganizationBatch({
        ...params,
        op: { kind: 'attentionStanding', request },
        writeOptimistic: (sessionId) => {
            const store = sessionOrganizationStoreFor(params);
            const previousStanding = store.sessionOrganizationAttentionStandingsBySessionKey[
                buildSessionOrganizationSessionKey(params.serverId, sessionId)
            ];
            const optimisticStanding = params.standing === null
                ? null
                : params.standing !== undefined
                    ? { sessionId, standing: params.standing, updatedAt: Date.now() }
                    : typeof params.remindAt === 'number'
                        ? { sessionId, standing: previousStanding?.standing ?? false, remindAt: params.remindAt, updatedAt: Date.now() }
                        : previousStanding == null
                            ? null
                            : { sessionId, standing: previousStanding.standing, updatedAt: Date.now() };
            return store.setSessionAttentionStandingOptimistic(params.serverId, sessionId, optimisticStanding);
        },
        // Confirm this write's own key through the optimistic-record owner: a second blind
        // optimistic write would republish this response over a newer reminder change that is
        // still in flight for the same Session.
        confirm: (recordId, entry) => {
            sessionOrganizationStoreFor(params).confirmSessionOrganizationOptimistic(
                recordId,
                'sessionOrganizationAttentionStandingsBySessionKey',
                buildSessionOrganizationSessionKey(params.serverId, entry.sessionId),
                SetSessionAttentionStandingResponseSchema.parse(entry.result).standing,
            );
            if (params.standing === false) markSessionAttentionSettled({ serverId: params.serverId, sessionId: entry.sessionId });
        },
    });
}

async function sessionSetAttentionIntentWithServerScope(
    sessionId: string,
    intent: SetSessionAttentionStandingRequest,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionSetAttentionStandingResult> {
    const requestedServerId = typeof opts?.serverId === 'string' ? opts.serverId.trim() : '';
    const serverId = requestedServerId || resolvePreferredServerIdForSessionId(sessionId) || '';
    try {
        const result = await executeAttentionAction('session.attention.set', { sessionIds: [sessionId], ...intent }, {
            surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId,
        });
        requireActionSuccess(result);
        requireSingleSessionOrganizationResult(SessionOrganizationBatchResponseV1Schema.parse(result.result));
        return { success: true };
    } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : 'Unknown error',
            ...(error instanceof HappyError ? { code: error.code, details: error.details } : {}) };
    }
}

export type SessionSetAttentionStandingResult = Readonly<{
    success: boolean;
    message?: string;
    code?: string;
    details?: unknown;
}>;

/**
 * The single-session entrypoint used by the shared session actions.
 *
 * A menu item only knows the session and maybe its server, so this sends a one-Session batch through
 * the Action and maps its single result back to the session menu's own refusal.
 */
export async function sessionSetAttentionStandingWithServerScope(
    sessionId: string,
    standing: boolean,
    opts?: Readonly<{ serverId?: string | null }>,
): Promise<SessionSetAttentionStandingResult> {
    return sessionSetAttentionIntentWithServerScope(sessionId, { standing }, opts);
}

/**
 * The UI host port for `session.attention.set` (ORC R-10): the same optimistic writer the session
 * menus use, resolved to the exact Home, returning the batch's per-Session results so the Action
 * executor projects them. A missing scope is the Action's `unavailable`, never a local write.
 */
export async function executeSessionAttentionSetAction(params: Readonly<{
    sessionIds: readonly string[];
    serverId?: string | null;
    request: SetSessionAttentionStandingRequest;
}>): Promise<SessionOrganizationBatchResponseV1 | Readonly<{ ok: false; errorCode: string; error: string }>> {
    const requestedServerId = typeof params.serverId === 'string' ? params.serverId.trim() : '';
    const serverId = requestedServerId || resolvePreferredServerIdForSessionId(params.sessionIds[0]!) || '';
    const resolved = await resolveSessionOrganizationMutationScope(serverId);
    if (!resolved.ok) return { ok: false, errorCode: 'unavailable', error: 'unavailable' };
    return await setSessionAttentionStandings({ ...resolved.scope, sessionIds: params.sessionIds, ...params.request });
}
