import { describe, expect, it } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { readSessionRuntimeIssueNativeAuthAgentId, resolveSessionRuntimeIssueSignInRecovery } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { projectRuntimeIssueForServer } from './projectRuntimeIssueForServer';

describe('server runtime issue credential recovery', () => {
    it('keeps Droid native ACP authentication tied to Agent sign-in after public projection', () => {
        const native = classifyPrimarySessionRuntimeIssue({ provider: 'droid', cause: 'session_error',
            startupPhase: 'client_start', occurredAt: 100,
            error: { code: 'acp_session_start_failed', severity: 'error', message: 'Authentication required:',
                details: { requestErrorCode: -32000 } } });
        const published = projectRuntimeIssueForServer(native);

        expect(published).toMatchObject({ code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: 'droid',
            failureCause: { phase: 'client_start', failureReason: 'authentication_required', providerErrorCode: -32000 } });
        expect(published.sanitizedPreview).toBe('Sign in to Factory Droid or choose an account for Factory Droid.');
        expect(readSessionRuntimeIssueNativeAuthAgentId(published)).toBe('droid');
        expect(resolveSessionRuntimeIssueSignInRecovery(published, 'qa-machine')).toEqual({
            kind: 'agent_sign_in', machineId: 'qa-machine', agentId: 'droid',
        });
    });

    it('retains Provider credential guidance when the Gateway credential owner refuses authentication', () => {
        const provider = classifyPrimarySessionRuntimeIssue({ provider: 'droid', cause: 'session_error', occurredAt: 100,
            error: createProviderErrorV1('provider_endpoint_auth_required') });
        const published = projectRuntimeIssueForServer(provider);

        expect(published).toMatchObject({ code: 'provider_endpoint_auth_required', source: 'agent_session_error',
            sanitizedPreview: provider.sanitizedPreview });
        expect(readSessionRuntimeIssueNativeAuthAgentId(published)).toBeNull();
        expect(resolveSessionRuntimeIssueSignInRecovery(published, 'qa-machine')).toBeNull();
    });

    it.each([
        ['attachment_unavailable', { code: 'composer_attachment_resolution_failed',
            preparationCause: { code: 'plugin_account_execution_artifact_unavailable', stage: 'dispatch' } }, /read the attachment.*try again/i],
        ['preparation_pending', { preparationCause: { code: 'triage_account_storage_unavailable', stage: 'dispatch' } }, /get the Agent ready.*Try again/],
        ['dependency_failure', {}, /^The agent stopped with an error\.$/],
    ] as const)('tells command-line readers what failed and what to do (%s)', (code, cause, words) => {
        const { sanitizedPreview } = projectRuntimeIssueForServer({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code, source: 'dependency_failure', sanitizedPreview: 'Private words', failureCause: { phase: 'turn_start', failureReason: 'unknown', ...cause } });
        expect(sanitizedPreview).toMatch(words);
        expect(sanitizedPreview).not.toMatch(/_unavailable|dependency/i);
    });

    it('says that a message stopped before the Agent read it was not sent', () => {
        expect(projectRuntimeIssueForServer({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'input_stopped_before_read', source: 'agent_session_error', inputRejected: true }))
            .toEqual({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1, code: 'input_stopped_before_read',
                source: 'agent_session_error', sanitizedPreview: 'Not sent: the turn was stopped' });
    });

    it.each([
        ['usage_limit', 'Usage limit reached', undefined],
        ['auth_error', 'Authentication failed', undefined],
        ['agent_session_error', 'This message was not accepted. Change it, then send again.', true],
    ] as const)('says the known cause of a refused message, and the closed line only without one (%s)', (source, preview, inputRejected) => {
        const published = projectRuntimeIssueForServer({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'test_agent_refused_request', source, inputRejected: true });
        expect(published.sanitizedPreview).toBe(preview);
        expect(published.inputRejected).toBe(inputRejected);
    });
});
