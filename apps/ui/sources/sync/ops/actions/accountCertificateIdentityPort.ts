import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';

import type { MtlsIdentityConnectionPreview } from '@/auth/flows/mtlsAccountIdentity';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

type Execute = NonNullable<ActionExecutorDeps['accountIdentityConnectAction']>;
type Confirm = NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>;
type Intent = Parameters<Execute>[0]['input']['intent'];

export type AccountCertificateIdentityReview = Readonly<{
    kind: 'account_certificate_identity';
    intent: Intent;
    displayName: string | null;
}>;

export function readAccountCertificateIdentityReview(value: unknown): AccountCertificateIdentityReview | null {
    if (typeof value !== 'object' || value === null
        || !('kind' in value) || value.kind !== 'account_certificate_identity'
        || !('intent' in value) || (value.intent !== 'connect' && value.intent !== 'replace')
        || !('displayName' in value) || (typeof value.displayName !== 'string' && value.displayName !== null)) return null;
    return { kind: value.kind, intent: value.intent, displayName: value.displayName };
}

const failure = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });

/** One captured Account invocation owns the preview through review and claim. */
export function createAccountCertificateIdentityPort(account: LazyActionAccountContext) {
    let reviewed: { requestId: string; evidence: MtlsIdentityConnectionPreview } | undefined;

    const begin = async (intent: Intent, signal?: AbortSignal) => {
        const { beginMtlsIdentityConnection } = await import('@/auth/flows/mtlsAccountIdentity');
        return await withActionAccountRequestSignal(account, signal, currentSignal => beginMtlsIdentityConnection({
            intent, signal: currentSignal, scope: account.accountLifetime.scope, credentials: account.credentials,
            assertCurrent: account.assertCurrent, request: account.request,
        }));
    };

    const confirm = (present: Confirm): Confirm => async (request) => {
        const { input, context } = request;
        if (!isPresentUserHostInvocation(context) || !context.actionRequestId) return false;
        const { AccountIdentityConnectActionInputV1Schema } = await import('@happier-dev/protocol/auth/accountSecurity');
        const parsed = AccountIdentityConnectActionInputV1Schema.safeParse(input);
        if (!parsed.success) return false;
        const evidence = await begin(parsed.data.intent, context.signal);
        if (evidence.kind === 'cancelled') return false;
        if (evidence.kind === 'failed') throw createActionExecuteFailureError(failure(evidence.reason));

        const preview: AccountCertificateIdentityReview = {
            kind: 'account_certificate_identity', intent: evidence.intent, displayName: evidence.displayName,
        };
        try {
            if (!(await present({ ...request, preview })) || context.signal?.aborted) return false;
            account.assertCurrent();
            reviewed = { requestId: context.actionRequestId, evidence };
            return true;
        } finally {
            if (reviewed?.evidence !== evidence) evidence.cancel();
        }
    };

    const execute: Execute = async ({ input, context, signal }) => {
        if (!isPresentUserHostInvocation(context)) return failure('present_user_required');
        const prepared = reviewed;
        reviewed = undefined;
        if (prepared && (prepared.requestId !== context.actionRequestId || prepared.evidence.intent !== input.intent)) {
            prepared.evidence.cancel();
            return failure('identity_changed');
        }
        const evidence = prepared?.evidence ?? await begin(input.intent, signal);
        if (evidence.kind !== 'confirm') return failure(evidence.kind === 'failed' ? evidence.reason : 'approval_canceled');
        try {
            const result = await evidence.confirm(signal);
            if (result.kind === 'connected') return { connected: true };
            return failure(result.kind === 'failed' ? result.reason : 'approval_canceled');
        } finally {
            evidence.cancel();
        }
    };

    return { confirm, execute };
}
