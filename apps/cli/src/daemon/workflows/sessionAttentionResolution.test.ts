import { describe, expect, it } from 'vitest';
import { ApprovalProfileV1Schema } from '@happier-dev/protocol/actions/approvalProfiles';

import {
    checkSessionAttentionRequestCurrentnessV1,
    planSessionAttentionResolutionV1,
    SessionAttentionDecisionV1Schema,
    settleSessionAttentionResponseV1,
    validateSessionAttentionContentPlacementV1,
} from './sessionAttentionResolution';

describe('sessionAttentionResolution', () => {
    it('enforces Machine-only placement for E2EE session content classification', () => {
        expect(validateSessionAttentionContentPlacementV1({
            placement: 'shared_server',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'account',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'machine',
            machineId: '',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'machine',
            machineId: 'machine-b',
            sourceSessionMachineId: 'machine-a',
        })).toMatchObject({
            ok: false,
            errorCode: 'placement_requires_session_machine',
        });

        expect(validateSessionAttentionContentPlacementV1({
            placement: 'session',
            machineId: 'machine-a',
            sourceSessionMachineId: 'machine-a',
        })).toEqual({ ok: true, machineId: 'machine-a' });
    });

    it('settles as skipped/stale when pending request is no longer live for (requestId, sourceTurnId)', () => {
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [
                { requestId: 'req-1', turnId: 'turn-1', requestKind: 'user_action' },
            ],
        })).toEqual({
            current: true,
            request: { requestId: 'req-1', turnId: 'turn-1', requestKind: 'user_action' },
        });

        // Human answered first -> pendingRequests no longer lists req-1.
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [],
        })).toEqual({
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        });

        // Turn mismatch -> stale.
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [
                { requestId: 'req-1', turnId: 'turn-2', requestKind: 'user_action' },
            ],
        })).toEqual({
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        });

        // Missing turnId on candidate when sourceTurnId is specified -> stale (not a match).
        expect(checkSessionAttentionRequestCurrentnessV1({
            requestId: 'req-1',
            sourceTurnId: 'turn-1',
            pendingRequests: [
                { requestId: 'req-1', requestKind: 'user_action' },
            ],
        })).toEqual({
            current: false,
            settlement: { state: 'skipped', reason: 'stale', leaveRequestOpen: false },
        });
    });

    it('maps abstain, step error, and timeout to human fallback without auto-approving or auto-denying', () => {
        expect(planSessionAttentionResolutionV1({
            stepOutcome: { kind: 'decision', decision: { decision: 'abstain', reason: 'Ambiguous question' } },
            requestKind: 'user_action',
            attentionKind: 'decision',
            requesterAccountId: 'acct-owner',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: null,
        })).toEqual({
            kind: 'settle',
            settlement: {
                state: 'skipped',
                reason: 'abstain',
                leaveRequestOpen: true,
                detail: 'Ambiguous question',
            },
        });

        expect(planSessionAttentionResolutionV1({
            stepOutcome: { kind: 'timeout', error: 'Classifier timed out after 10s' },
            requestKind: 'permission',
            attentionKind: 'approval',
            requesterAccountId: 'acct-owner',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: null,
        })).toEqual({
            kind: 'settle',
            settlement: {
                state: 'failed',
                errorCode: 'classifier_timeout',
                error: 'Classifier timed out after 10s',
                leaveRequestOpen: true,
                fallbackToHuman: true,
            },
        });

        expect(planSessionAttentionResolutionV1({
            stepOutcome: { kind: 'error', errorCode: 'model_error', error: 'Provider 503' },
            requestKind: 'permission',
            attentionKind: 'approval',
            requesterAccountId: 'acct-owner',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: null,
        })).toEqual({
            kind: 'settle',
            settlement: {
                state: 'failed',
                errorCode: 'model_error',
                error: 'Provider 503',
                leaveRequestOpen: true,
                fallbackToHuman: true,
            },
        });
    });

    it('enforces ApprovalProfileV1 bounds and cross-person requester refusal before execution', () => {
        const safeQuestionsProfile = ApprovalProfileV1Schema.parse({
            id: 'safe-q',
            name: 'Safe questions',
            actions: {
                'session.user_action.answer': {
                    sessionAttention: { allowedAttentionKinds: ['decision'] },
                },
                'session.permission.respond': {
                    sessionAttention: { allowedAttentionKinds: ['approval'] },
                },
            },
        });

        // Safe question answer succeeds under profile.
        expect(planSessionAttentionResolutionV1({
            stepOutcome: {
                kind: 'decision',
                decision: SessionAttentionDecisionV1Schema.parse({
                    decision: 'answer',
                    answers: { choice: 'Proceed' },
                    reason: 'Matches rule',
                }),
            },
            requestKind: 'user_action',
            attentionKind: 'decision',
            requesterAccountId: 'acct-owner',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: safeQuestionsProfile,
        })).toEqual({
            kind: 'execute',
            actionId: 'session.user_action.answer',
            safety: 'safe',
            decision: { decision: 'answer', answers: { choice: 'Proceed' }, reason: 'Matches rule' },
        });

        // Danger permission allow is refused when allowDanger is not explicitly true.
        expect(planSessionAttentionResolutionV1({
            stepOutcome: { kind: 'decision', decision: { decision: 'allow', reason: 'Looks fine' } },
            requestKind: 'permission',
            attentionKind: 'approval',
            requesterAccountId: 'acct-owner',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: safeQuestionsProfile,
        })).toEqual({
            kind: 'settle',
            settlement: {
                state: 'failed',
                errorCode: 'approval_profile_refused',
                error: 'danger_requires_explicit_rule',
                leaveRequestOpen: true,
                fallbackToHuman: true,
            },
        });

        // Explicit allowDanger: true permits danger approval.
        const explicitDangerProfile = ApprovalProfileV1Schema.parse({
            id: 'explicit-danger',
            name: 'Explicit danger',
            actions: {
                'session.permission.respond': {
                    sessionAttention: { allowedAttentionKinds: ['approval'], allowDanger: true },
                },
            },
        });
        expect(planSessionAttentionResolutionV1({
            stepOutcome: { kind: 'decision', decision: { decision: 'allow' } },
            requestKind: 'permission',
            attentionKind: 'approval',
            requesterAccountId: 'acct-owner',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: explicitDangerProfile,
        })).toEqual({
            kind: 'execute',
            actionId: 'session.permission.respond',
            safety: 'danger',
            decision: { decision: 'allow' },
        });

        // Cross-person requester refusal (requester !== sessionOwner, even if installedAccount matches owner).
        expect(planSessionAttentionResolutionV1({
            stepOutcome: { kind: 'decision', decision: { decision: 'answer', answers: { choice: 'Yes' } } },
            requestKind: 'user_action',
            attentionKind: 'decision',
            requesterAccountId: 'acct-other-person',
            sessionOwnerAccountId: 'acct-owner',
            approvalProfile: safeQuestionsProfile,
        })).toEqual({
            kind: 'settle',
            settlement: {
                state: 'failed',
                errorCode: 'requester_not_authorized',
                error: 'Session attention requester does not match the Session owner',
                leaveRequestOpen: true,
                fallbackToHuman: true,
            },
        });
    });

    it('maps permission_request_not_found to skipped/stale and preserves other typed causes', () => {
        expect(settleSessionAttentionResponseV1({
            ok: false,
            errorCode: 'permission_request_not_found',
            error: 'Already answered',
        })).toEqual({
            state: 'skipped',
            reason: 'stale',
            leaveRequestOpen: false,
        });

        expect(settleSessionAttentionResponseV1({ ok: true })).toEqual({
            state: 'succeeded',
            leaveRequestOpen: false,
        });

        expect(settleSessionAttentionResponseV1({
            ok: false,
            errorCode: 'action_approval_required',
            error: 'Approval required',
        })).toEqual({
            state: 'failed',
            errorCode: 'action_approval_required',
            error: 'Approval required',
            leaveRequestOpen: true,
            fallbackToHuman: true,
        });
    });
});
