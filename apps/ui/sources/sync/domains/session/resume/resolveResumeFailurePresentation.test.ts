import { describe, expect, it } from 'vitest';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { resolveResumeFailurePresentation, resumeFailureNeedsOwner } from './resolveResumeFailurePresentation';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { t } from '@/text';

describe('session resume failure presentation', () => {
    it.each([
        ['team sign-in', { errorCode: 'team_authentication_required' }, true],
        ['plugin off', { errorCode: 'plugin_disabled' }, true],
        ['conversation gone', { errorCode: 'resume_failed', errorDetail: { kind: 'launch_error', code: 'codex_continuation_unreachable', message: 'Private' } }, true],
        ['plain alert', { errorCode: 'machine_offline', errorMessage: 'Offline' }, false],
    ] as const)('knows when only the owner can go on (%s)', (_name, result, needsOwner) => {
        expect(resumeFailureNeedsOwner(resolveResumeFailurePresentation(result, 'Resume failed'))).toBe(needsOwner);
    });

    it('says that the computer of the person who shares the model could not open it, without a code', () => {
        const code = 'provider_endpoint_unavailable';
        const session = { acceptedTeamCredentialBinding: { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource-1',
            teamId: 'team-1', expectedResourceRevision: 1, deliveryMode: 'brokered' as const } };
        const errorDetail = { kind: 'launch_error', code, message: 'Private diagnostic' };
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorDetail }, 'Resume failed', null, session)).toEqual({
            kind: 'alert', errorCode: code,
            message: 'The computer of the person who shares this model couldn\u2019t open it right now. Try again, or ask them.' });
    });

    it.each(['brokered', 'direct'] as const)('says that a shared connection is turned off (%s)', deliveryMode => {
        const code = 'shared_connection_off';
        const session = { acceptedTeamCredentialBinding: { v: 1 as const, slot: { kind: 'provider_model' as const }, resourceId: 'resource-1',
            teamId: 'team-1', expectedResourceRevision: 1, deliveryMode } };
        const errorDetail = { kind: 'launch_error', code, message: 'Private diagnostic' };
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorDetail }, 'Resume failed', null, session)).toEqual({
            kind: 'alert', errorCode: code,
            message: 'This shared connection is turned off. Ask the person who shared this to turn it on.' });
    });

    it.each(['action', 'wake'] as const)('keeps the native writer recovery available on %s', source => {
        const code = 'agent_resume_session_in_use';
        const errorDetail = { kind: 'launch_error', code, message: 'Private diagnostic /private/session' };
        const presentation = resolveResumeFailurePresentation({
            errorCode: 'resume_failed',
            ...(source === 'action' ? { details: { errorDetail } } : { errorDetail }),
        }, 'Resume failed');

        expect(presentation).toMatchObject({ kind: 'alert', errorCode: code });
        if (presentation.kind !== 'alert') throw new Error('Expected a recovery alert');
        expect(presentation.message).toContain(t('session.startFailure.cause.agent_resume_session_in_use'));
        expect(presentation.message).not.toContain('/private/session');
    });

    it.each(['action', 'wake', 'direct'] as const)('explains manual Machine runtime repair for a %s start refusal', source => {
        const code = 'SOURCE_RUNTIME_RELOAD_REQUIRED';
        const errorDetail = { kind: 'launch_error', code, message: 'Private launch diagnostic' };
        const presentation = resolveResumeFailurePresentation({
            errorCode: source === 'direct' ? code : 'SPAWN_VALIDATION_FAILED',
            ...(source === 'action' ? { details: { errorDetail } } : source === 'wake' ? { errorDetail } : {}),
        }, 'Resume failed');
        expect(presentation).toMatchObject({ kind: 'alert', errorCode: code, recovery: 'machine_runtime_reload' });
        if (presentation.kind !== 'alert') throw new Error('Expected a repair alert');
        expect(presentation.message).toContain(t('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED'));
        expect(presentation.message).toContain(t('workflows.recovery.reloadSourceRuntime'));
        expect(presentation.message).not.toContain(code);
        expect(presentation.message).not.toContain('Private launch diagnostic');
    });
    it.each(['action', 'wake'] as const)('preserves native continuity cause through the %s Resume result', source => {
        const code = 'provider_session_state_unavailable_for_resume';
        const uxDiagnostic = { code, failurePhase: 'continuity', source: 'spawn_resume', retryable: false,
            suggestedActions: ['start_fresh_under_selected_account'], diagnostics: { reason: 'claude_session_file_not_found' } };
        const errorDetail = { kind: 'connected_service_resume_unreachable', continuityErrorCode: code,
            failurePhase: 'continuity', agentId: 'claude', reason: 'claude_session_file_not_found', uxDiagnostic };
        const presentation = resolveResumeFailurePresentation({ errorCode: 'SPAWN_VALIDATION_FAILED',
            errorMessage: 'Private native path /private/account',
            ...(source === 'action' ? { details: { errorDetail } } : { errorDetail }),
        }, 'Resume failed');
        expect(presentation).toMatchObject({ kind: 'alert', errorCode: code });
        if (presentation.kind !== 'alert') throw new Error('Expected a continuity alert');
        expect(presentation.message).toContain(t('connectedServices.diagnostics.body.provider_session_state_unavailable_for_resume'));
        expect(presentation.message).toContain(code);
        expect(presentation.message).not.toContain('/private/account');
        expect(resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'Private native path /private/account',
                uxDiagnostic: { ...uxDiagnostic, code, failurePhase: 'continuity', source: 'spawn_resume',
                    suggestedActions: ['start_fresh_under_selected_account'] } } })).toBe(presentation.message);
    });
    it.each(['action', 'wake'] as const)('offers existing Machine sign-in recovery for a signed-out %s resume', source => {
        const errorDetail = { kind: 'launch_error', code: 'agent_signed_out', message: 'Sign in before starting a session.',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required', requestId: 'resume-auth-request' } };
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed',
            ...(source === 'action' ? { details: { errorDetail } } : { errorDetail }),
        }, 'Resume failed')).toMatchObject({ kind: 'agent_setup', errorCode: 'agent_signed_out' });
    });
    it('keeps the scoped requester credential refusal through Resume recovery', () => {
        const failureCause = { code: 'requester_agent_credential_required',
            phase: 'authentication', failureReason: 'authentication_required' };
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', details: { errorDetail: {
            kind: 'launch_error', code: 'agent_signed_out', message: 'Select your own credential.', failureCause,
        } } }, 'Resume failed')).toMatchObject({ kind: 'agent_setup', errorCode: 'agent_signed_out', failureCause });
    });
    it('keeps the recipient-key refusal in diagnostics and shows only the shared sign-in recovery on Send again', () => {
        const code = DIRECT_SHARED_SIGN_IN_WAIT_CODES_V1.recipient_binding_changed;
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', details: { errorDetail: {
            kind: 'launch_error', code, message: 'Recipient binding changed',
        } } }, 'Resume failed')).toEqual({ kind: 'alert', errorCode: code,
            message: t('session.startFailure.teamCredentialBinding.sharedSignInWaiting'),
        });
    });

    it('reuses the existing Team credential copy for a stale selection', () => {
        const code = 'team_credential_provider_selection_not_current';
        const presentation = resolveResumeFailurePresentation({ errorCode: code,
            details: { errorDetail: { kind: 'launch_error', code, message: 'Stale selection' } },
        }, 'Resume failed');
        expect(presentation).toMatchObject({ kind: 'alert', errorCode: code,
            message: t('errors.errorWithCode', { message: t('session.startFailure.cause.team_credential_provider_selection_not_current'), code }),
        });
    });

    it('explains a removed login in Resume and in the compact start failure', () => {
        const code = 'connected_service_profile_missing';
        const errorDetail = { kind: 'launch_error' as const, code, message: 'Private diagnostic' };
        const sentence = 'The selected login is no longer available.';
        expect(resolveResumeFailurePresentation({
            errorCode: 'SPAWN_VALIDATION_FAILED', details: { errorDetail },
        }, 'Resume failed')).toMatchObject({ kind: 'alert', errorCode: code, message: expect.stringContaining(sentence) });
        expect(resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: false, launchError: errorDetail,
        }, undefined, 'unknown-only')).toContain(sentence);
    });

    it('uses the owner message for a typed retained refusal with no dedicated copy', () => {
        const code = 'retained_reauthorization';
        const message = 'Retained managed Provider authority could not be reauthorized';
        expect(resolveResumeFailurePresentation({ errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Private native diagnostic',
            errorDetail: { kind: 'launch_error', code, message },
        }, 'Resume failed')).toEqual({ kind: 'alert', errorCode: code, message });
    });

    it.each(['action', 'wake'] as const)('preserves the pool refusal and recovery through the %s result', source => {
        const errorDetail = { kind: 'launch_error', code: 'no_eligible_member', message: 'Private launch diagnostic',
            connectedAccountPool: { serviceId: 'happier.agent.codex/openai-codex', excluded: [
                { profileId: 'private-quota', reason: 'quota_exhausted' },
                { profileId: 'private-auth', reason: 'auth_invalid' },
            ] } };
        const presentation = resolveResumeFailurePresentation({ errorCode: 'SPAWN_VALIDATION_FAILED',
            errorMessage: 'Private launch diagnostic', ...(source === 'action' ? { details: { errorDetail } } : { errorDetail }),
        }, 'Resume failed');
        expect(presentation).toMatchObject({ kind: 'alert', errorCode: 'SPAWN_VALIDATION_FAILED',
            reasonCode: 'no_eligible_member', recovery: 'connected_accounts' });
        if (presentation.kind !== 'alert') throw new Error('Expected an alert');
        expect(presentation.message).toContain(t('connectedServicesPool.startUnavailableUsedUp', { count: 1 }));
        expect(presentation.message).toContain(t('connectedServicesPool.startUnavailableSignIn', { count: 1 }));
        expect(presentation.message).not.toMatch(/private-|Private launch/);
    });

    it.each(['provider_binding_changed', 'provider_model_not_found', 'provider_authorization_changed'] as const)(
        'shows the canonical Provider reason for %s instead of the generic Resume refusal', code => {
            const providerError = createProviderErrorV1(code, { connectionId: 'pc_gateway' });
            const message = resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed',
                retryable: providerError.retryable, providerError });
            expect(resolveResumeFailurePresentation({ errorCode: 'SPAWN_VALIDATION_FAILED',
                errorMessage: 'Private validation details', details: { errorDetail: { kind: 'provider_error', providerError } },
            }, 'Resume failed')).toEqual({ kind: 'alert', message, errorCode: code });
            expect(message).not.toContain('Private validation details');
        },
    );
    it('offers the same retry guidance when Session open or resume cannot read the Account plugin census', () => {
        const code = 'plugin_account_census_failed';
        const errorDetail = { kind: 'launch_error' as const, code, message: 'Private launch diagnostic' };
        const opened = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: true, launchError: errorDetail,
        });
        expect(resolveResumeFailurePresentation({
            errorCode: 'resume_failed', details: { errorDetail },
        }, 'Resume failed')).toMatchObject({ kind: 'alert', errorCode: code, message: opened });
        expect(opened).toContain(t('errors.tryAgain'));
        expect(opened).not.toContain('Private launch diagnostic');
    });

    it('offers the exact disabled plugin instead of repeating Resume, including configured Agents', () => {
        expect(resolveResumeFailurePresentation({ errorCode: 'plugin_disabled', errorMessage: 'Private diagnostic' }, 'Resume failed', {
            kind: 'agent', identity: { pluginId: 'happier.agent.pi', localId: 'pi' },
        })).toMatchObject({ kind: 'plugin_disabled', pluginId: 'happier.agent.pi' });
        expect(resolveResumeFailurePresentation({ errorCode: 'plugin_disabled' }, 'Resume failed', {
            kind: 'backend', backendId: 'my-acp', configuredBackendId: 'my-acp', sourceKind: 'configured',
        })).toMatchObject({ kind: 'plugin_disabled', pluginId: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.pluginId });
    });

    it('offers explicit private-folder recovery instead of a modal failure', () => {
        expect(resolveResumeFailurePresentation({
            errorCode: 'SESSION_DIRECTORY_MISSING', errorMessage: 'Machine-private diagnostic path',
        }, 'Resume failed')).toEqual({ kind: 'directory_missing', errorCode: 'SESSION_DIRECTORY_MISSING' });
    });

    it('keeps validation diagnostics out of generic resume alerts', () => {
        expect(resolveResumeFailurePresentation({
            errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Private validation details',
        }, 'Resume failed')).toEqual({ kind: 'alert', message: 'Resume failed', errorCode: 'SPAWN_VALIDATION_FAILED' });
    });

    it('uses fresh-start recovery guidance for a typed reconnect refusal without disclosing private diagnostics', () => {
        const code = 'connected_service_credential_reconnect_required';
        const freshMessage = resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'Private validation detail' } });
        expect(resolveResumeFailurePresentation({ errorCode: 'SPAWN_VALIDATION_FAILED', errorMessage: 'Private validation detail',
            details: { errorDetail: { kind: 'connected_service_ux_diagnostic', uxDiagnostic: {
                code, failurePhase: 'materialization', source: 'spawn_resume', retryable: false, suggestedActions: ['reconnect_profile'],
            } } },
        }, 'Resume failed')).toEqual({ kind: 'alert', message: freshMessage, errorCode: code });
        expect(freshMessage).not.toContain('Private validation detail');
    });

    it('offers the model picker for the typed start refusal carried by stopped Send and Resume', () => {
        const errorDetail = {
            kind: 'session_creation_team_credential_refused',
            code: 'session_team_credential_binding_rejected',
            reason: 'access_removed',
        };
        for (const result of [{ errorDetail }, { details: { errorDetail } }]) {
            expect(resolveResumeFailurePresentation({ ...result, errorCode: 'resume_failed' }, 'Resume failed'))
                .toMatchObject({
                    kind: 'alert',
                    message: t('session.startFailure.teamCredentialBinding.access_removed'),
                    recovery: 'choose_model',
                });
        }
        expect(resolveResumeFailurePresentation({ errorCode: 'resource_unavailable' }, 'Resume failed'))
            .not.toHaveProperty('recovery');
    });

    it('keeps the selected shared credential when Resume needs the sharer to sign in', () => {
        const code = 'connected_service_credential_reconnect_required';
        const teamCredential = { v: 1, resourceId: 'selected-share', reasonCode: code };
        const presentation = resolveResumeFailurePresentation({
            errorCode: 'resume_failed',
            errorDetail: { kind: 'launch_error', code, message: 'Private validation detail', teamCredential },
        }, 'Resume failed');
        expect(presentation).toMatchObject({ kind: 'alert', errorCode: code, teamCredential, recovery: 'choose_model' });
        expect(presentation.kind === 'alert' && presentation.message).toContain(t('teams.credentials.recovery.ownerHandoff'));
        expect(resumeFailureNeedsOwner(presentation)).toBe(true);
    });

    it('retains the original Action refusal code for deliberate Technical details', () => {
        // This is the existing Action normalizer's result for the typed Home carrier refusal;
        // the recovery surface must not throw away the code while retaining only its prose.
        expect(resolveResumeFailurePresentation({
            errorCode: 'action_failed', errorMessage: 'No verified transport is available for the target Home',
        }, 'Resume failed')).toEqual({
            kind: 'alert', message: 'No verified transport is available for the target Home', errorCode: 'action_failed',
        });
    });

    it.each(['action', 'wake'] as const)('offers Continue only for a completed Claude lookup miss on %s, retaining Technical details codes', source => {
        const present = (reason: string) => {
            const errorDetail = { kind: 'connected_service_resume_unreachable',
                continuityErrorCode: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity',
                agentId: 'claude', reason, uxDiagnostic: {
                    code: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity',
                    source: 'spawn_resume', retryable: false, suggestedActions: ['start_fresh_under_selected_account'],
                    diagnostics: { reason },
                } };
            return resolveResumeFailurePresentation({ errorCode: 'SPAWN_VALIDATION_FAILED',
                errorMessage: 'Private native path /private/account',
                ...(source === 'action' ? { details: { errorDetail } } : { errorDetail }),
            }, 'Resume failed');
        };
        const failedLookup = present('resume_reachability_check_failed');
        expect(failedLookup).toMatchObject({ kind: 'alert', errorCode: 'provider_session_state_unavailable_for_resume' });
        expect(failedLookup).not.toHaveProperty('recovery');
        expect(present('claude_session_file_not_found')).not.toHaveProperty('recovery');
        expect(present('codex_continuation_unreachable')).toEqual({
            kind: 'alert', message: t('session.resumeConversationUnavailable'), errorCode: 'SPAWN_VALIDATION_FAILED',
            reasonCode: 'codex_continuation_unreachable', recovery: 'continue_from_transcript',
        });
    });

    it('says a refusal that carries only its code in words', () => {
        const code = 'requester_account_material_unavailable';
        const say = (errorCode: string, errorMessage: string, failureCause?: ActionExecuteFailure['failureCause']) =>
            resolveResumeFailurePresentation({ errorCode, errorMessage, failureCause }, 'Resume failed');
        // The code stays with the alert's technical details.
        expect(say(code, code, refuseActionOnSessionWithoutRequesterSignInV1().failureCause)).toEqual({
            kind: 'alert', errorCode: code, message: t('errors.sessionOnOthersMachineUnavailable') });
        expect(say('some_new_refusal', 'some_new_refusal')).toMatchObject({ message: 'Resume failed' });
        expect(say('target_unavailable', 'target_unavailable:session.open')).not.toMatchObject({ message: expect.stringContaining('_') });
        expect(say('some_new_refusal', 'The computer said why.')).toMatchObject({ message: 'The computer said why.' });
    });

    it('leaves Resume available after a retryable native inspection failure', () => {
        const reason = 'resume_reachability_check_failed';
        const errorDetail = { kind: 'connected_service_resume_unreachable',
            continuityErrorCode: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity',
            agentId: 'muse', reason, uxDiagnostic: {
                code: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity',
                source: 'spawn_resume', retryable: true, suggestedActions: ['retry'],
                diagnostics: { reason },
            } };
        expect(resolveResumeFailurePresentation({ details: { errorDetail } }, 'Resume failed')).toEqual({
            kind: 'alert', message: 'Resume failed', errorCode: 'provider_session_state_unavailable_for_resume',
            reasonCode: reason,
        });
    });

    it.each(['action', 'wake'] as const)('offers Continue from the transcript when the %s Resume finds the native conversation gone', source => {
        const errorDetail = { kind: 'launch_error', code: 'codex_continuation_unreachable', message: 'Agent native Session construction failed',
            failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', providerErrorCode: 'codex_continuation_unreachable' } };
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorMessage: 'Agent native Session construction failed',
            ...(source === 'action' ? { details: { errorDetail } } : { errorDetail }) }, 'Resume failed')).toEqual({
            kind: 'alert', message: t('session.resumeConversationUnavailable'), errorCode: 'resume_failed',
            reasonCode: 'codex_continuation_unreachable', recovery: 'continue_from_transcript',
        });
        // A startup timeout is transient: Resume stays its recovery, never Continue.
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', details: { errorDetail: {
            kind: 'launch_error', code: 'SESSION_WEBHOOK_TIMEOUT', message: 'Agent native Session startup did not complete' } } },
            'Resume failed')).not.toMatchObject({ recovery: 'continue_from_transcript' });
        const runnerError = { kind: 'launch_error', code: 'AGENT_RESUME_PROVIDER_STATE_MISSING', message: 'Agent native Session construction failed' };
        expect(resolveResumeFailurePresentation({ errorCode: 'resume_failed', errorMessage: runnerError.message,
            ...(source === 'action' ? { details: { errorDetail: runnerError } } : { errorDetail: runnerError }) },
            'Resume failed')).toEqual({
            kind: 'alert', message: t('session.resumeConversationUnavailable'), errorCode: 'resume_failed',
            reasonCode: 'AGENT_RESUME_PROVIDER_STATE_MISSING', recovery: 'continue_from_transcript',
        });
    });
});
