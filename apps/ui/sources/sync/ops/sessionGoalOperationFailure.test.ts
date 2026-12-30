import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({
    t: (key: string) => `t:${key}`,
}));

import { buildSessionRunnerUnavailableRefusal } from '@happier-dev/protocol/rpcErrors';

import { resolveSessionGoalFailurePresentation } from './sessionGoalOperationFailure';
import { readGoalOperationResult } from './sessionGoalOperationResult';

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

    it('tells the person to update the Machine when its Goal conditions method is unavailable', () => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE',
        }, { conditionEdit: true })).toEqual({
            title: 't:session.workState.unsupportedTitle',
            message: 't:session.staleRunner.banner.updateDaemonBody',
        });
    });

    it('shows a retiring runner is temporarily unavailable when saving conditions', () => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, ...buildSessionRunnerUnavailableRefusal(),
        }, { conditionEdit: true })).toEqual({
            title: 't:session.workState.notReadyTitle',
            message: 't:errors.sessionRunnerUnavailable',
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

    it('says how to go on when the Agent takes a Goal only in an open Session', () => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: 'inactive_agent_control_unsupported', errorCode: 'inactive_agent_control_unsupported',
        })).toEqual({ title: 't:session.workState.notChangedTitle', message: 't:goalControl.standing.resumeFirst' });
    });

    it('puts a typed Action refusal in words instead of showing its code', () => {
        expect(resolveSessionGoalFailurePresentation({ ok: false, error: 'target_unavailable', errorCode: 'target_unavailable' }))
            .toEqual({ title: 't:common.error', message: 't:errors.actionTargetUnavailable' });
    });

    it('says who can add a new measurement when a condition edit is refused', () => {
        const refusal = { ok: false as const, error: 'permission_denied', errorCode: 'permission_denied' };
        expect(resolveSessionGoalFailurePresentation(refusal, { conditionEdit: true })).toEqual({
            title: 't:session.workState.notChangedTitle', message: 't:goalControl.conditions.measureByOwner' });
        // Any other goal change keeps the general sentence.
        expect(resolveSessionGoalFailurePresentation(refusal).message).toBe('t:errors.permissionDenied');
    });

    it('says that the computer does not answer when the Action was refused for it', () => {
        const result = readGoalOperationResult({ ok: false, error: 'target_unavailable', errorCode: 'target_unavailable',
            details: { diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' }, machineDisplayName: 'Studio' } });
        if (result.ok) throw new Error('Expected a refusal');
        expect(resolveSessionGoalFailurePresentation(result).message).toBe('t:errors.machineNotAnsweringNamed');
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

    it.each([
        // Claude accepted the command, then its turn failed.
        { code: 'session_goal_control_work_state_unavailable', phase: 'provider_completion' },
        // Claude's turn ended without a matching Goal.
        { code: 'session_goal_control_work_state_unavailable', phase: 'missing_matching_publication' },
        // Codex refused, never got the request, or its reply was lost.
        { code: 'codex_goal_write_failed', phase: 'native_effect' },
    ] as const)('says the change is unconfirmed instead of showing $code ($phase)', ({ code, phase }) => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: code, errorCode: code, goalControlFailure: { phase },
        })).toEqual({ title: 't:session.workState.notConfirmedTitle', message: 't:session.workState.notConfirmedMessage' });
    });

    it('says Goals are unavailable when Codex has them turned off', () => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: 'codex_goals_disabled', errorCode: 'codex_goals_disabled', goalControlFailure: { phase: 'native_effect' },
        })).toEqual({ title: 't:session.workState.unsupportedTitle', message: 't:session.workState.unsupportedMessage' });
    });

    it.each([
        // Pausing a Goal in Claude: refused before anything is sent.
        { errorCode: 'claude_goal_mutation_unsupported', message: 'session.workState.notChangedMessage' },
        // The app found no Machine for the Session.
        { errorCode: 'session_goal_control_machine_unavailable', message: 'session.workState.notChangedUnavailableMessage' },
        // The Session ended first. It carries a settlement phase, and the outcome is still known.
        { errorCode: 'native_goal_control_unavailable', message: 'session.workState.notChangedUnavailableMessage', goalControlFailure: { phase: 'native_effect' } },
    ] as const)('says the Goal was not changed for a definite refusal ($errorCode)', ({ message, ...failure }) => {
        expect(resolveSessionGoalFailurePresentation({ ok: false, error: failure.errorCode, ...failure }))
            .toEqual({ title: 't:session.workState.notChangedTitle', message: `t:${message}` });
    });

    it('says it could not confirm a Goal change the computer could not confirm', () => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: 'session_goal_completion_unconfirmed', errorCode: 'session_goal_completion_unconfirmed',
        }, { conditionEdit: true })).toEqual({ title: 't:session.workState.notConfirmedTitle', message: 't:session.workState.notConfirmedMessage' });
    });

    it('claims no outcome for an unrecognised code', () => {
        expect(resolveSessionGoalFailurePresentation({ ok: false, error: 'future_goal_code', errorCode: 'future_goal_code' }))
            .toEqual({ title: 't:common.error', message: 't:errors.unknownError' });
    });

    it('keeps an Agent’s own sentence', () => {
        expect(resolveSessionGoalFailurePresentation({
            ok: false, error: 'The goal is too long.', errorCode: 'agent_goal_refused', goalControlFailure: { phase: 'native_effect' },
        })).toEqual({ title: 't:common.error', message: 'The goal is too long.' });
    });
});
