import {
    ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1,
    AccountSignInForOtherComputerOutputSchema,
    AccountSignInNotFoundSchema,
    AccountSignInsListOutputAnswerSchema,
    type AccountSignInsListInputSchema,
    AccountSignInsRevokeOutputSchema,
} from '@happier-dev/protocol/auth/accountSignIns';
import { ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionHttpError';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { z } from 'zod/mini';

import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type RequestOptions = Readonly<{ accountContext?: LazyActionAccountContext; signal?: AbortSignal }>;

function refusal(code: string): ActionExecuteFailure {
    return { ok: false, errorCode: code, error: code };
}

async function requestAccountSignIns<T>(
    path: string,
    input: Record<string, string>,
    output: z.ZodMiniType<T>,
    { accountContext, signal }: RequestOptions,
): Promise<T | ActionExecuteFailure> {
    if (!accountContext) return refusal('action_account_scope_changed');
    accountContext.assertCurrent();
    signal?.throwIfAborted();
    // Asking again for the sign-in of the same computer returns the same one, so it is repeated like a read.
    const repeatable: readonly string[] = [ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1];
    const revoke = !repeatable.includes(path.split('?')[0] ?? path);
    let issued = false;
    let response: Response;
    try {
        response = await accountContext.request(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input),
            signal,
        }, revoke ? { onIssued: () => { issued = true; } } : { recoveryRead: 'unbounded' });
    } catch (error) {
        if (revoke && issued) return refusal('outcome_unknown');
        signal?.throwIfAborted();
        accountContext.assertCurrent();
        throw error;
    }

    const payload: unknown = await response.json().catch(() => null);
    if (response.status === 404 && AccountSignInNotFoundSchema.safeParse(payload).success) {
        return refusal('sign_in_not_found');
    }
    if (response.status === 404 || response.status === 405 || response.status === 501) {
        return refusal('unsupported');
    }
    if (response.status === 401) return refusal('action_home_signed_out');
    if (response.status === 403) {
        const denied = ExternalActionHttpErrorSchema.safeParse(payload);
        if (denied.success && 'error' in denied.data && ['present_user_required', 'recorded_sign_in_required'].includes(denied.data.error)) {
            return refusal(denied.data.error);
        }
    }
    if (!response.ok) return refusal(revoke && response.status >= 500 ? 'outcome_unknown' : 'server_error');
    const parsed = output.safeParse(payload);
    if (!parsed.success) return refusal(revoke ? 'outcome_unknown' : 'invalid_response');
    return parsed.data;
}

export function listAccountSignIns(input: z.infer<typeof AccountSignInsListInputSchema>, options: RequestOptions) {
    const query = input.includeUpgradeBlockers ? '?includeUpgradeBlockers=1' : '';
    return requestAccountSignIns(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 + query, {}, AccountSignInsListOutputAnswerSchema, options);
}

export function revokeLegacyAccountSignIns(options: RequestOptions) {
    return requestAccountSignIns(ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1, {}, AccountSignInsRevokeOutputSchema, options);
}

export function revokeAccountSignIn(input: { signInId: string }, options: RequestOptions) {
    return requestAccountSignIns(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, input, AccountSignInsRevokeOutputSchema, options);
}

/**
 * The sign-in this Account's work takes to another person's computer, made by the Home for that computer.
 * The Home's own reason reaches the caller; nothing has started when it refuses.
 */
export async function requestOtherComputerSignIn(machineId: string, options: RequestOptions): Promise<string> {
    const result = await requestAccountSignIns(ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, { machineId },
        AccountSignInForOtherComputerOutputSchema, options);
    if ('token' in result) return result.token;
    throw createActionExecuteFailureError({ ...result, effectAttempted: false });
}
