import { describe, expect, it } from 'vitest';

import {
    CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS,
    CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES,
    SPAWN_SESSION_ERROR_CODES,
    SPAWN_SESSION_ERROR_DETAIL_KINDS,
    type SpawnSessionResult,
} from '@happier-dev/protocol';

import { canContinueFailedResumeWithHistory } from './resumeFailureRecovery';

function resumeUnreachable(reason: string): Extract<SpawnSessionResult, { type: 'error' }> {
    return {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
        errorMessage: 'provider_session_state_unavailable_for_resume (failurePhase=continuity)',
        errorDetail: {
            kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.CONNECTED_SERVICE_RESUME_UNREACHABLE,
            continuityErrorCode: 'provider_session_state_unavailable_for_resume',
            failurePhase: 'continuity',
            agentId: 'agy',
            reason,
            uxDiagnostic: {
                code: reason === CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.resumeReachabilityInputsMissing
                    ? CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.resumeReachabilityInputsMissing
                    : CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.providerSessionStateUnavailableForResume,
                failurePhase: 'continuity',
                source: 'spawn_resume',
                agentId: 'agy',
                retryable: false,
                suggestedActions: [
                    CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.startFreshUnderSelectedAccount,
                    CONNECTED_SERVICE_UX_DIAGNOSTIC_ACTIONS.resumeCurrentAccount,
                ],
                diagnostics: { reason },
            },
        },
    };
}

describe('canContinueFailedResumeWithHistory', () => {
    it('offers Continue with history when the daemon proved the native conversation cannot be resumed', () => {
        // The daemon's connected-account resume gate (agy, observed live 2026-12-07) fails before the agent starts.
        expect(canContinueFailedResumeWithHistory(resumeUnreachable('agy_session_state_not_found'))).toBe(true);
    });

    it('does not offer it when the gate could not prove the conversation is gone', () => {
        // A provider without a reachability probe, a transient store read failure and an unsanitizable
        // reason all fail the gate without proving anything about the conversation.
        for (const reason of [
            'reachability_check_not_implemented',
            'claude_native_store_unreachable',
            'resume_reachability_unavailable',
            'codex_session_index_reconciliation_failed',
        ]) {
            expect(canContinueFailedResumeWithHistory(resumeUnreachable(reason))).toBe(false);
        }
    });

    it('does not offer it for a resume plumbing fault or an unrelated spawn failure', () => {
        expect(canContinueFailedResumeWithHistory(
            resumeUnreachable(CONNECTED_SERVICE_UX_DIAGNOSTIC_CODES.resumeReachabilityInputsMissing),
        )).toBe(false);
        const unrelated: Extract<SpawnSessionResult, { type: 'error' }> = {
            type: 'error',
            errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED,
            errorMessage: 'Connected service credential needs reconnect',
        };
        expect(canContinueFailedResumeWithHistory(unrelated)).toBe(false);
    });
});
