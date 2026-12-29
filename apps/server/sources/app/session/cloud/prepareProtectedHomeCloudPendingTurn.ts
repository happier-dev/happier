import { admitSessionPermissionMode, resolveSenderPermissionMode } from '@happier-dev/agent-session-host/sessionInputPermission';
import { isModelRefGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { coerceSessionUserPromptV1 } from '@happier-dev/protocol/sessions/messages/coerceSessionUserPromptV1';
import {
    materializeSessionInputCausalPermissionAuthorityV1,
    projectSettledSessionInputMeta,
    readProtectedPendingInputAdmission,
    readSessionInputCausalPermissionAuthorityV1,
    settleSessionInputRequest,
    type SessionInputAdmissionRejectionCodeV1,
    type SessionInputAuthority,
    type SessionInputCausalPermissionAuthorityV1,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY, HOME_PICTURE_UPLOAD_IDS_META_KEY, HomePictureUploadIdsV1Schema } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { hasSessionInputContentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAuthoringV1';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import type { SessionStoredMessageContent } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';

import { homeCloudPendingRequester, matchesHomeCloudPendingWorkflowInvocation } from '@/app/session/pending/homeCloudPendingRequester';
import type { MaterializeNextPendingMessageResult } from '@/app/session/pending/materializeNextPendingMessage';

import type { HomeCloudRequester } from './homeCloudRequester';

type ClaimedInput = Extract<MaterializeNextPendingMessageResult, { ok: true; didMaterialize: true }>;
type PreparedTurn = Readonly<{
    kind: 'admit';
    requester: HomeCloudRequester;
    text: string;
    pictureUploadIds?: readonly string[];
    pictureCustodyLocalId?: string;
    finalContent: SessionStoredMessageContent;
    causalPermissionAuthority: SessionInputCausalPermissionAuthorityV1;
}> | Readonly<{ kind: 'reject'; code: SessionInputAdmissionRejectionCodeV1 }>;

/** Project the authenticated Pending occurrence for the ordinary protected-input settlement owner. */
export function prepareProtectedHomeCloudPendingTurn(
    claim: ClaimedInput,
    currentSessionPermissionCeiling: AgentPermissionIntentV1,
    modelRef: SessionModelRef | 'automatic',
): PreparedTurn {
    const { message } = claim;
    const requester = claim[homeCloudPendingRequester];
    const receipt = message.inputAdmissionReceipt;
    if (!requester || receipt?.issuer !== 'authenticatedAccount' || receipt.actorAccountId !== requester.accountId) {
        return { kind: 'reject', code: 'session_input_unauthorized' };
    }
    const { content } = message;
    if (content.t !== 'plain') return { kind: 'reject', code: 'session_input_encryption_mode_mismatch' };
    const body = content.v;
    const prompt = coerceSessionUserPromptV1(body);
    if (!prompt || message.messageRole !== 'user' || !body || typeof body !== 'object' || Array.isArray(body)) {
        return { kind: 'reject', code: 'session_input_invalid' };
    }
    const fields = body as Record<string, unknown>;
    const meta = fields.meta && typeof fields.meta === 'object' && !Array.isArray(fields.meta)
        ? fields.meta as Record<string, unknown>
        : null;
    const protectedInput = readProtectedPendingInputAdmission(meta, receipt);
    if (!protectedInput) return { kind: 'reject', code: 'session_input_invalid' };
    const pictureReferences = meta?.[HOME_PICTURE_UPLOAD_IDS_META_KEY];
    const pictures = pictureReferences === undefined ? undefined : HomePictureUploadIdsV1Schema.safeParse(pictureReferences);
    if ((pictures && !pictures.success)
        || !hasSessionInputContentV1({ text: prompt.text, attachmentCount: pictures?.data?.length ?? 0 })) {
        return { kind: 'reject', code: 'session_input_invalid' };
    }

    const { request, settledAuthority } = protectedInput;
    if (request.v !== 1) return { kind: 'reject', code: 'session_input_unauthorized' };
    let authority: SessionInputAuthority;
    try {
        authority = settledAuthority ?? settleSessionInputRequest({ request, inputAdmissionReceipt: receipt,
            currentSessionPermissionCeiling: resolveSenderPermissionMode(currentSessionPermissionCeiling, receipt) });
    } catch {
        return { kind: 'reject', code: 'session_input_permission_ceiling_rejected' };
    }
    if (!settledAuthority) {
        // Home has no local Machine organization policy. The authenticated sender's
        // admitted input grant still constrains the exact Pending occurrence.
        const permission = admitSessionPermissionMode({
            mode: authority.permission.admittedPermissionCeiling,
            callerInputConstraints: receipt.callerInputConstraints,
            organizationPolicy: { status: 'absent' },
        });
        if (!permission.ok) return { kind: 'reject', code: 'permission_mode_not_granted' };
    }
    // A retry preserves input admission, but can now target a different selected model.
    if (receipt.callerInputConstraints && !isModelRefGrantedV1(receipt.callerInputConstraints, modelRef)) {
        return { kind: 'reject', code: 'model_not_granted' };
    }
    const { workflowInvocation, ...sender } = requester;
    const retainWorkflowProvenance = matchesHomeCloudPendingWorkflowInvocation(meta, workflowInvocation);
    const settledMeta = settledAuthority ? meta : projectSettledSessionInputMeta({
        meta, request, authority, inputAdmissionReceipt: receipt, retainWorkflowProvenance,
    });
    const admitted = readSessionInputCausalPermissionAuthorityV1(settledMeta, 'stored');
    const originalSourceAuthority = requester.sessionActionOrigin?.causalPermissionAuthority?.sourceAuthority;
    const causalPermissionAuthority = admitted && materializeSessionInputCausalPermissionAuthorityV1({
        ...admitted,
        ...(originalSourceAuthority ? { sourceAuthority: originalSourceAuthority } : {}),
    });
    if (!causalPermissionAuthority) return { kind: 'reject', code: 'session_input_untrusted_assertion' };
    return {
        kind: 'admit',
        requester: retainWorkflowProvenance ? requester : sender,
        text: prompt.text,
        pictureUploadIds: pictures?.data,
        pictureCustodyLocalId: pictures ? readPendingLocalId(meta?.[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY]) ?? undefined : undefined,
        finalContent: settledAuthority ? content : { t: 'plain', v: { ...fields, meta: settledMeta } },
        causalPermissionAuthority,
    };
}
