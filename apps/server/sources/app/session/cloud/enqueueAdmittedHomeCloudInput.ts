import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import {
    buildProtectedSessionInputTextRecordV1,
    buildTrustedHostSessionInputAdmissionV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, type PendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { bindHomeSessionInputPicturesInTx, type HomeSessionInputPictureScope } from '@/app/session/inputPictures/homeSessionInputPictures';
import type { HomeSessionRuntimePlacement } from '@/app/session/messages/sessionInputAdmission';
import { enqueuePendingMessage } from '@/app/session/pending/pendingMessageService';
import { publishEnqueuedPendingMessage } from '@/app/session/pending/publishPendingSettlement';

import { HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY, HOME_PICTURE_UPLOAD_IDS_META_KEY } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import type { HomeCloudRequester } from './homeCloudRequester';

/** Send through Pending after the existing Action and caller admission has run. */
export async function enqueueAdmittedHomeCloudInput(params: Readonly<{
    requester: HomeCloudRequester;
    placement: HomeSessionRuntimePlacement;
    localId: string;
    text: string;
    requestedAction?: PendingRequestedActionV1;
    messageMeta?: Readonly<Record<string, unknown>>;
    pictures?: Readonly<{ scope: HomeSessionInputPictureScope; uploadIds: readonly string[]; maxFileBytes: number }>;
    requestedPermissionCeiling?: AgentPermissionIntentV1;
    reportPublicationFailure(error: unknown): void;
}>) {
    const { requester, placement, localId, text, requestedPermissionCeiling } = params;
    const { sessionId } = placement;
    // Who sends decides whose words these are: an Agent, a signed-in person or a program with their token.
    const surface = requester.sessionActionOrigin ? 'agent' : requester.authentication.verifiedPresentAccountCredential ? 'ui' : 'api';
    const admission = buildTrustedHostSessionInputAdmissionV1(
        surface, requester.sessionActionOrigin?.actionRequestAttributionV1, requestedPermissionCeiling,
    );
    const actorUserId = requester.accountId;
    const { pictures } = params;
    const meta = { ...params.messageMeta, sentFrom: 'unknown' } as Record<string, unknown>;
    delete meta[HOME_PICTURE_UPLOAD_IDS_META_KEY];
    delete meta[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY];
    if (pictures) {
        meta[HOME_PICTURE_UPLOAD_IDS_META_KEY] = pictures.uploadIds;
        meta[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY] = localId;
    }
    const result = await enqueuePendingMessage({
        actorUserId,
        sessionId,
        localId,
        authentication: requester.authentication,
        sessionActionOrigin: requester.sessionActionOrigin,
        homeCloudAction: { placement, requestId: requester.requestId, workflowInvocation: requester.workflowInvocation,
            brokerJob: requester.brokerJob, brokerSendAdmission: requester.brokerSendAdmission,
            bindPicturesInTx: pictures && (tx => bindHomeSessionInputPicturesInTx(tx, {
                ...pictures, actorAccountId: actorUserId, authentication: requester.authentication, sessionId, localId,
            })),
        },
        requestedAction: params.requestedAction ?? DEFAULT_PENDING_REQUESTED_ACTION_V1,
        ...(requester.workflowInvocation ? { reply: { mode: 'wait' } } : {}),
        content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
            text,
            admission: {
                ...admission,
                provenance: requester.workflowInvocation ?? admission.provenance,
            },
            meta,
        }) },
    });
    if (result.ok) {
        await publishEnqueuedPendingMessage({ actorUserId, sessionId, result }).catch(params.reportPublicationFailure);
    }
    return result;
}
