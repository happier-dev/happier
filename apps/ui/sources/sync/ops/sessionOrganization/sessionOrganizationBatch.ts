import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_ORGANIZATION_MAX_PINNED_SESSIONS } from '@happier-dev/protocol/sessions/organization/constants';
import type {
    SessionOrganizationBatchOpV1,
    SessionOrganizationBatchResponseV1,
    SessionOrganizationBatchResultV1,
} from '@happier-dev/protocol/sessions/organization/batch';
import { SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1 } from '@happier-dev/protocol/sessions/organization/batch';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { applySessionOrganizationBatch } from '@/sync/api/session/sessionOrganizationApi';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';

export type SessionOrganizationBatchTransport = Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    assertCurrent?: () => void;
}>;

/**
 * One organization batch for the named Sessions of one Home. Each Session keeps its own optimistic
 * record: an acknowledged Session confirms its own row, a refused Session rolls back only its own row,
 * and a route-level failure rolls back every row this call wrote.
 */
export async function writeSessionOrganizationBatch(params: SessionOrganizationBatchTransport & Readonly<{
    sessionIds: readonly string[];
    op: SessionOrganizationBatchOpV1;
    writeOptimistic: (sessionId: string) => string;
    confirm: (recordId: string, entry: Extract<SessionOrganizationBatchResultV1, { ok: true }>) => void;
}>): Promise<SessionOrganizationBatchResponseV1> {
    params.assertCurrent?.();
    const recordIds = new Map(params.sessionIds.map(sessionId => [sessionId, params.writeOptimistic(sessionId)]));
    let response: SessionOrganizationBatchResponseV1;
    try {
        response = await applySessionOrganizationBatch({
            credentials: params.credentials,
            serverUrl: params.serverUrl,
            requestAtEndpoint: params.requestAtEndpoint,
            request: { sessionIds: [...params.sessionIds], op: params.op },
        });
        params.assertCurrent?.();
    } catch (error) {
        try {
            params.assertCurrent?.();
        } catch {
            // The retired Account owns its optimistic records.
            throw error;
        }
        for (const recordId of recordIds.values()) getStorage().getState().rollbackSessionOrganizationOptimistic(recordId);
        throw error;
    }
    for (const entry of response.results) {
        const recordId = recordIds.get(entry.sessionId)!;
        if (entry.ok) params.confirm(recordId, entry);
        else getStorage().getState().rollbackSessionOrganizationOptimistic(recordId);
    }
    return response;
}

/** A refused entity's presented error, in the per-entity vocabulary single-Session callers show. */
export function sessionOrganizationBatchRefusalError(
    entry: Readonly<{ error: string; limit?: number }>,
): HappyError {
    if (entry.error === SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1) {
        return new HappyError(
            t('sessionInfo.pinLimitExceeded', { count: entry.limit ?? SESSION_ORGANIZATION_MAX_PINNED_SESSIONS }),
            false,
            { code: entry.error, ...(entry.limit === undefined ? {} : { details: { limit: entry.limit } }) },
        );
    }
    return new HappyError(entry.error, false, { code: entry.error });
}

/** The one Session's acknowledged result, or its refusal thrown as that entity's own error. */
export function requireSingleSessionOrganizationResult(response: SessionOrganizationBatchResponseV1): unknown {
    const entry = response.results[0];
    if (!entry || response.results.length !== 1) throw new HappyError('Failed to update session organization', false);
    if (!entry.ok) throw sessionOrganizationBatchRefusalError(entry);
    return entry.result;
}

type SingleSessionResultEntry =
    | Readonly<{ sessionId: string; ok: true; result?: unknown }>
    | Readonly<{ sessionId: string; ok: false; error: string; limit?: number }>;

/**
 * A one-Session Action call mapped back to that Session's own outcome: its acknowledged result, or
 * its refusal as the failed Action the single-Session callers already present.
 */
export function projectSingleSessionActionResult(result: ActionExecuteResult): ActionExecuteResult {
    if (!result.ok) return result;
    const results = result.result && typeof result.result === 'object' && 'results' in result.result
        && Array.isArray(result.result.results) ? result.result.results as readonly SingleSessionResultEntry[] : null;
    // An approval request or any other non-batch receipt passes through for its caller to handle.
    if (!results) return result;
    const entry = results.length === 1 ? results[0]! : null;
    if (!entry) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    if (entry.ok) {
        const { sessionId: _sessionId, ok: _ok, ...acknowledged } = entry;
        return { ok: true, result: 'result' in acknowledged ? acknowledged.result : { sessionId: entry.sessionId, ...acknowledged } };
    }
    return { ok: false, errorCode: entry.error, error: sessionOrganizationBatchRefusalError(entry).message };
}

/** The one Session's acknowledged value from a one-Session Action value, or its refusal thrown. */
export function requireSingleSessionActionValue(value: unknown): unknown {
    const projected = projectSingleSessionActionResult({ ok: true, result: value });
    if (!projected.ok) throw new HappyError(projected.error, false, { code: projected.errorCode });
    return projected.result;
}

export type SessionOrganizationEntryOutcome =
    | Readonly<{ sessionId: string; ok: true }>
    | Readonly<{ sessionId: string; ok: false; code: string; reason: string }>;

/** Each Session's own outcome from a batch's entries, refusals in the per-entity presented vocabulary. */
export function sessionOrganizationEntryOutcomes(
    results: readonly SingleSessionResultEntry[],
): SessionOrganizationEntryOutcome[] {
    return results.map((entry) => entry.ok
        ? { sessionId: entry.sessionId, ok: true }
        : { sessionId: entry.sessionId, ok: false, code: entry.error, reason: sessionOrganizationBatchRefusalError(entry).message });
}

/** Each Session's own outcome from a many-Session Action call; a refused call throws its own error. */
export function sessionOrganizationActionOutcomes(result: ActionExecuteResult): SessionOrganizationEntryOutcome[] {
    if (!result.ok) throw new HappyError(result.error, false, { code: result.errorCode });
    const value = result.result;
    if (!value || typeof value !== 'object' || !('results' in value) || !Array.isArray(value.results)) {
        throw new HappyError('invalid_action_output', false, { code: 'invalid_action_output' });
    }
    return sessionOrganizationEntryOutcomes(value.results as readonly SingleSessionResultEntry[]);
}
