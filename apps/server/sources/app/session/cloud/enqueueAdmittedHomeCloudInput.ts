import type { ActionSurfaces } from '@happier-dev/protocol/actions';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import {
    buildProtectedSessionInputTextRecordV1,
    buildTrustedHostSessionInputAdmissionV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { enqueuePendingMessage } from '@/app/session/pending/pendingMessageService';
import { publishEnqueuedPendingMessage } from '@/app/session/pending/publishPendingSettlement';

import type { HomeCloudRequester } from './homeCloudRequester';

/** Send through Pending after the existing Action and caller admission has run. */
export async function enqueueAdmittedHomeCloudInput(params: Readonly<{
    requester: HomeCloudRequester;
    placement: HomeSessionRuntimePlacement;
    localId: string;
    surface: keyof ActionSurfaces;
    text: string;
    requestedAction?: PendingRequestedActionV1;
    messageMeta?: Readonly<Record<string, unknown>>;
    requestedPermissionCeiling?: AgentPermissionIntentV1;
    reportPublicationFailure(error: unknown): void;
}>) {
    const { requester, placement, localId, surface, text, requestedPermissionCeiling } = params;
    const { sessionId } = placement;
    const admission = buildTrustedHostSessionInputAdmissionV1(surface, requester.sessionActionOrigin?.actionRequestAttributionV1);
    const actorUserId = requester.accountId;
    const result = await enqueuePendingMessage({
        actorUserId,
        sessionId,
        localId,
        authentication: requester.authentication,
        sessionActionOrigin: requester.sessionActionOrigin,
        homeCloudAction: { placement, requestId: requester.requestId },
        requestedAction: params.requestedAction ?? DEFAULT_PENDING_REQUESTED_ACTION_V1,
        content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
            text,
            admission: {
                ...admission,
                request: { ...admission.request, permission: { requestedPermissionCeiling } },
            },
            meta: { ...params.messageMeta, sentFrom: 'unknown' },
        }) },
    });
    if (result.ok) {
        await publishEnqueuedPendingMessage({ actorUserId, sessionId, result }).catch(params.reportPublicationFailure);
    }
    return result;
}
