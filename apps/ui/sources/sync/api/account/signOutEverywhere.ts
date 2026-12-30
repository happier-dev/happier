import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1,
    AccountSessionsSignOutEverywhereActionInputV1Schema,
    AccountSessionsSignOutEverywhereServerOutputV1Schema,
    type AccountSessionsSignOutEverywhereActionInputV1,
    type AccountSessionsSignOutEverywhereActionOutputV1,
} from '@happier-dev/protocol/auth/accountSessions';

import { withActionAccountRequestSignal, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

type SignOutEverywhereOptions = Readonly<{
    accountContext?: LazyActionAccountContext;
    signal?: AbortSignal;
}>;

function signOutFailure(code: 'account_sessions_sign_out_unavailable' | 'outcome_unknown'): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}

export async function signOutEverywhere(
    input: AccountSessionsSignOutEverywhereActionInputV1,
    { accountContext, signal }: SignOutEverywhereOptions,
): Promise<AccountSessionsSignOutEverywhereActionOutputV1> {
    const request = AccountSessionsSignOutEverywhereActionInputV1Schema.parse(input);
    if (!accountContext) return signOutFailure('account_sessions_sign_out_unavailable');

    return await withActionAccountRequestSignal(accountContext, signal, async requestSignal => {
        let issued = false;
        let response: Response;
        try {
            response = await accountContext.request(ACCOUNT_SESSIONS_SIGN_OUT_EVERYWHERE_HTTP_PATH_V1, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(request),
                signal: requestSignal,
            }, { onIssued: () => { issued = true; } });
        } catch {
            return signOutFailure(issued ? 'outcome_unknown' : 'account_sessions_sign_out_unavailable');
        }

        if (!response.ok) return signOutFailure(response.status >= 500 ? 'outcome_unknown' : 'account_sessions_sign_out_unavailable');
        if (requestSignal?.aborted) return signOutFailure('outcome_unknown');

        const output = AccountSessionsSignOutEverywhereServerOutputV1Schema.safeParse(await response.json().catch(() => null));
        if (requestSignal?.aborted || !output.success) return signOutFailure('outcome_unknown');
        return output.data;
    });
}
