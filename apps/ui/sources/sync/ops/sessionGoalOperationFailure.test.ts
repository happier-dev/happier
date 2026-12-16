import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({
    t: (key: string) => `t:${key}`,
}));

import { resolveSessionGoalFailurePresentation } from './sessionGoalOperationFailure';

describe('resolveSessionGoalFailurePresentation', () => {
    it.each([
        { error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' },
        { error: 'Method not found', errorCode: 'RPC_METHOD_NOT_FOUND' },
        { error: 'session_goal_control_unsupported', errorCode: 'session_goal_control_unsupported' },
    ])('maps permanent mixed-version failures to the unsupported presentation', (failure) => {
        expect(resolveSessionGoalFailurePresentation({ ok: false, ...failure })).toEqual({
            title: 't:session.workState.unsupportedTitle',
            message: 't:session.workState.unsupportedMessage',
        });
    });

    it.each([
        { error: 'session_goal_control_remote_unavailable', errorCode: 'session_goal_control_remote_unavailable' },
        { error: 'unsupported_session_runtime_method:session.goal.clear', errorCode: 'unsupported_session_runtime_method' },
    ])('keeps dynamic runtime unavailability in the retryable not-ready state', (failure) => {
        expect(resolveSessionGoalFailurePresentation({ ok: false, ...failure })).toEqual({
            title: 't:session.workState.notReadyTitle',
            message: 't:session.workState.notReadyMessage',
        });
    });

    it('puts a typed Action refusal in words instead of showing its code', () => {
        expect(resolveSessionGoalFailurePresentation({ ok: false, error: 'target_unavailable', errorCode: 'target_unavailable' }))
            .toEqual({ title: 't:common.error', message: 't:errors.actionTargetUnavailable' });
    });

    // Each Agent reports its own code; the closed settlement phase is the shared typed cause.
    it.each([
        'agent_work_state_host_unavailable',
        'session_goal_control_work_state_unavailable',
    ])('says the Agent has the change when only recording it failed (%s)', (code) => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: code, errorCode: code, goalControlFailure: { phase: 'host_publication_rejected' },
        })).toEqual({ title: 't:session.workState.notRecordedTitle', message: 't:session.workState.notRecordedMessage' });
    });
});
