export type SessionAttentionSettlementV1 =
    | Readonly<{ state: 'succeeded'; leaveRequestOpen: false }>
    | Readonly<{
        state: 'skipped';
        reason: 'stale';
        leaveRequestOpen: boolean;
    }>
    | Readonly<{
        state: 'failed';
        errorCode: string;
        error: string;
        leaveRequestOpen: true;
        fallbackToHuman: true;
    }>;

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
