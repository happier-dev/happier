import { describe, expect, it } from 'vitest';
import { NON_BYPASSING_SESSION_PERMISSION_MODES } from '@happier-dev/protocol/runtime/permissionIntentV1';
import {
    buildProtectedSessionInputTextRecordV1,
    buildTrustedHostSessionInputAdmissionV1,
    SessionInputAdmissionReceiptV1Schema,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';

import { homeCloudPendingRequester } from '@/app/session/pending/homeCloudPendingRequester';

import { prepareProtectedHomeCloudPendingTurn } from './prepareProtectedHomeCloudPendingTurn';

type Claim = Parameters<typeof prepareProtectedHomeCloudPendingTurn>[0];

function claimFrom(sessionRelationship: 'owner' | 'sharedEditor', permissionModes: typeof NON_BYPASSING_SESSION_PERMISSION_MODES | null): Claim {
    return {
        ok: true, didMaterialize: true,
        [homeCloudPendingRequester]: { accountId: 'sender', requestId: 'request', authentication: { authority: 'present_user', env: {} } },
        message: {
            localId: 'input', messageRole: 'user',
            content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
                text: 'hello', meta: {}, admission: buildTrustedHostSessionInputAdmissionV1('cli') }) },
            inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({
                v: 1, issuer: 'authenticatedAccount', actorAccountId: 'sender', sessionRelationship,
                ...(permissionModes ? { callerInputConstraints: { models: null, permissionModes: [...permissionModes] } } : {}),
            }),
        },
    // Only the fields this projection reads; the claim itself comes from the Pending owner.
    } as unknown as Claim;
}

describe('a message in a cloud Session that runs in yolo', () => {
    it('runs a guest in the highest mode sharing allows, and the owner in yolo', () => {
        expect(prepareProtectedHomeCloudPendingTurn(claimFrom('sharedEditor', NON_BYPASSING_SESSION_PERMISSION_MODES), 'yolo', 'automatic'))
            .toMatchObject({ kind: 'admit', causalPermissionAuthority: { admittedPermissionCeiling: 'safe-yolo' } });
        expect(prepareProtectedHomeCloudPendingTurn(claimFrom('owner', null), 'yolo', 'automatic'))
            .toMatchObject({ kind: 'admit', causalPermissionAuthority: { admittedPermissionCeiling: 'yolo' } });
    });

    it('still refuses a limited token of the owner', () => {
        expect(prepareProtectedHomeCloudPendingTurn(claimFrom('owner', NON_BYPASSING_SESSION_PERMISSION_MODES), 'yolo', 'automatic'))
            .toEqual({ kind: 'reject', code: 'permission_mode_not_granted' });
    });

    it('keeps an edited Pending input attributed to its sender', () => {
        const claim = claimFrom('owner', null);
        const admission = buildTrustedHostSessionInputAdmissionV1('cli');
        // Pending edits retain the sender receipt and replace the private requester record.
        const prepared = prepareProtectedHomeCloudPendingTurn({
            ...claim,
            message: {
                ...claim.message,
                content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
                    text: 'edited message',
                    meta: {},
                    admission: { ...admission, provenance: {
                        v: 2, kind: 'workflow_invocation', runId: 'fixture-run', invocationRecordId: 'fixture-step',
                    } },
                }) },
            },
        }, 'yolo', 'automatic');
        expect(prepared).toMatchObject({ kind: 'admit', text: 'edited message', finalContent: {
            t: 'plain', v: { meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: { kind: 'host', producer: 'cli' } } },
        } });
        expect(prepared).not.toHaveProperty('requester.workflowInvocation');
    });

    it('replays an admitted input with its settled authority', () => {
        const claim = claimFrom('owner', null);
        const modelRef = {
            agentTargetKey: 'agent:happier.agent.cursor/cursor', providerConnectionId: null, modelId: 'chosen-model',
        };
        const scopedClaim = {
            ...claim,
            message: {
                ...claim.message,
                inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({
                    ...claim.message.inputAdmissionReceipt, callerInputConstraints: { models: [modelRef], permissionModes: null },
                }),
            },
        };
        const admitted = prepareProtectedHomeCloudPendingTurn(scopedClaim, 'yolo', modelRef);
        expect(admitted.kind).toBe('admit');
        if (admitted.kind !== 'admit') return;

        const replayClaim = {
            ...scopedClaim,
            message: { ...scopedClaim.message, content: admitted.finalContent },
        };
        expect(prepareProtectedHomeCloudPendingTurn(replayClaim, 'default', modelRef)).toEqual(admitted);
        expect(prepareProtectedHomeCloudPendingTurn(replayClaim, 'default', 'automatic'))
            .toEqual({ kind: 'reject', code: 'model_not_granted' });
    });
});
