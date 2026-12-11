import type { AutomationSessionLifecycleRequestKind } from '@happier-dev/protocol/automations/automationSessionLifecycle';

export type SessionAttentionPlacementValidationV1 =
    | Readonly<{ ok: true; machineId: string }>
    | Readonly<{
        ok: false;
        errorCode: 'placement_requires_session_machine';
        reason: string;
    }>;

/**
 * E2EE Machine-only placement guard for content-reading session attention steps.
 * Shared Happier Server / Account workers cannot and must not decrypt E2EE session
 * `agentState`; content classification must execute on the source Session's Machine.
 */
export function validateSessionAttentionContentPlacementV1(params: Readonly<{
    placement: 'session' | 'machine' | 'account' | 'shared_server' | 'hosted' | string;
    machineId?: string | null;
    sourceSessionMachineId?: string | null;
}>): SessionAttentionPlacementValidationV1 {
    if (params.placement !== 'session' && params.placement !== 'machine') {
        return {
            ok: false,
            errorCode: 'placement_requires_session_machine',
            reason: `Content-reading session attention steps require Machine placement (got "${params.placement}")`,
        };
    }
    const machineId = typeof params.machineId === 'string' ? params.machineId.trim() : '';
    if (machineId.length === 0) {
        return {
            ok: false,
            errorCode: 'placement_requires_session_machine',
            reason: 'Content-reading session attention steps require a target Machine ID',
        };
    }
    if (
        typeof params.sourceSessionMachineId === 'string'
        && params.sourceSessionMachineId.trim().length > 0
        && params.sourceSessionMachineId.trim() !== machineId
    ) {
        return {
            ok: false,
            errorCode: 'placement_requires_session_machine',
            reason: 'Content-reading session attention steps must run on the source Session Machine',
        };
    }
    return { ok: true, machineId };
}

export type SessionAttentionPendingRequestRefV1 = Readonly<{
    requestId: string;
    turnId?: string | null;
    requestKind?: AutomationSessionLifecycleRequestKind;
}>;

export type SessionAttentionSettlementV1 =
    | Readonly<{ state: 'succeeded'; leaveRequestOpen: false }>
    | Readonly<{
        state: 'skipped';
        reason: 'stale' | 'source_unavailable';
        leaveRequestOpen: boolean;
        detail?: string;
    }>
    | Readonly<{
        state: 'failed';
        errorCode: string;
        error: string;
        leaveRequestOpen: true;
        fallbackToHuman: true;
    }>;

export type SessionAttentionCurrentnessCheckV1<TRequest extends SessionAttentionPendingRequestRefV1> =
    | Readonly<{ current: true; request: TRequest }>
    | Readonly<{
        current: false;
        settlement: Extract<SessionAttentionSettlementV1, { state: 'skipped'; reason: 'stale' | 'source_unavailable' }>;
    }>;

/**
 * Pre-check currentness against `session.status.get` pendingRequests using exact
 * `(requestId, sourceTurnId)` identity before running or applying an auto-decision.
 * `null` / non-array `pendingRequests` means Session `agentState` could not be opened
 * and settles as `source_unavailable` (never coerced to empty -> false `stale`).
 */
export function checkSessionAttentionRequestCurrentnessV1<
    TRequest extends SessionAttentionPendingRequestRefV1,
>(params: Readonly<{
    requestId: string;
    sourceTurnId: string;
    pendingRequests: readonly TRequest[] | null | undefined;
}>): SessionAttentionCurrentnessCheckV1<TRequest> {
    if (!Array.isArray(params.pendingRequests)) {
        return {
            current: false,
            settlement: {
                state: 'skipped',
                reason: 'source_unavailable',
                leaveRequestOpen: true,
                detail: 'Session pending requests are unavailable',
            },
        };
    }
    const normalizedSourceTurnId = params.sourceTurnId.trim();
    const match = params.pendingRequests.find(
        (candidate) => candidate.requestId === params.requestId
            && (normalizedSourceTurnId.length === 0 || candidate.turnId === normalizedSourceTurnId),
    );
    if (!match) {
        return {
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        };
    }
    return { current: true, request: match };
}

/**
 * Maps the canonical `session.permission.respond` / `session.user_action.answer`
 * RPC response into the Workflow Run settlement:
 * - `permission_request_not_found` → `skipped/stale` (0 error alerts)
 * - `{ ok: true }` → `succeeded`
 * - any other failure → `failed` with typed cause preserved and human fallback
 */
export function settleSessionAttentionResponseV1(
    response: Readonly<{ ok: true }> | Readonly<{ ok: false; errorCode?: string; error?: string }>,
): SessionAttentionSettlementV1 {
    if (response.ok) {
        return { state: 'succeeded', leaveRequestOpen: false };
    }
    if (response.errorCode === 'permission_request_not_found') {
        return { state: 'skipped', reason: 'stale', leaveRequestOpen: false };
    }
    return {
        state: 'failed',
        errorCode: response.errorCode ?? 'attention_response_failed',
        error: response.error ?? response.errorCode ?? 'Session attention response failed',
        leaveRequestOpen: true,
        fallbackToHuman: true,
    };
}
