import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    createPrivateGscOAuthSigningInput,
    HOSTED_GSC_BROKER_CONSENT_PATH,
    PrivateGscConsentResultSchema,
    SignedPrivateGscOAuthIntentSchema,
    type PrivateGscOAuthEnrollment,
    type PrivateGscScheduleIntent,
} from '@happier-dev/protocol/growth/privateGscOAuth';

import { randomUUID } from '@/platform/randomUUID';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { signBrokerConsentWithInstalledAccount } from './hostedDataViewBroker';
import { WorkflowActionError } from './workflowActionError';

export async function writeHostedSearchConsoleConsent(account: LazyActionAccountContext,
    enrollment: PrivateGscOAuthEnrollment, intent: PrivateGscScheduleIntent, signal?: AbortSignal) {
    if (intent.operation === 'gsc.arm' && (enrollment.property !== intent.property
        || enrollment.connectedAccountId !== intent.connectedAccountId)) {
        throw new WorkflowActionError({ rawCode: 'broker_scope_mismatch', message: 'broker_scope_mismatch' });
    }
    const issuedAt = Date.now();
    const request = SignedPrivateGscOAuthIntentSchema.shape.request.parse({ ...enrollment.binding, ...intent,
        issuedAt, expiresAt: issuedAt + enrollment.proofLifetimeMs, operationId: randomUUID() });
    const signature = await signBrokerConsentWithInstalledAccount(account, enrollment.binding,
        enrollment.accountSigningPublicKey, createPrivateGscOAuthSigningInput(request), signal);
    if (!signature) throw new WorkflowActionError({ rawCode: 'broker_signer_unavailable', message: 'broker_signer_unavailable' });
    const result = await requestHomeDomain({ scope: account.accountLifetime.scope, requestAuthority: {
        ...account, requestWithResponse: account.requestHomeAction, isAccountCurrent: account.accountOnlyLifetime.isCurrent,
    }, path: HOSTED_GSC_BROKER_CONSENT_PATH, method: 'POST', effect: 'write', signal,
    schema: PrivateGscConsentResultSchema, errorSchema: ActionExecuteFailureSchema.shape.errorCode, input: { request, signature } });
    if (!result.ok) {
        const actionFailure = homeDomainActionFailureFromDomainFailure(HOSTED_GSC_BROKER_CONSENT_PATH, result.failure);
        throw new WorkflowActionError({ rawCode: actionFailure.errorCode, message: actionFailure.error,
            rawDetails: actionFailure.details, actionFailure });
    }
    return result.value;
}
