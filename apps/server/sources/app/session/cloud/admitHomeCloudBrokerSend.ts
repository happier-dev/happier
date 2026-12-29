import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

import {
    BROKER_SESSIONS_PATH, privateBrokerSendAdmittedSchema,
} from '@/app/deployments/privateBroker/privateBrokerSessionContract';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';

import type { HomeCloudRequester } from './homeCloudRequester';

/** Send and edits of queued Send use the same Broker admission for the authored text. */
export async function admitHomeCloudBrokerSend(params: Readonly<{
    requester: HomeCloudRequester;
    placement: HomeSessionRuntimePlacement;
    startOperationId: string;
    signal?: AbortSignal;
}>) {
    const { requester, placement, startOperationId, signal } = params;
    const job = requester.brokerJob;
    const proof = job?.press.request;
    if (!requester.authentication.verifiedPresentAccountCredential || requester.sessionActionOrigin || requester.workflowInvocation
        || !job || proof?.actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 || proof.homeId !== placement.homeId
        || proof.requester.accountId !== requester.accountId || proof.requester.sessionId !== placement.sessionId) {
        return { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' } as const;
    }
    return await submitPrivateBrokerRequest(BROKER_SESSIONS_PATH, {
        kind: 'admit-send', job, startOperationId, sessionId: placement.sessionId,
    }, privateBrokerSendAdmittedSchema, signal ?? new AbortController().signal);
}
