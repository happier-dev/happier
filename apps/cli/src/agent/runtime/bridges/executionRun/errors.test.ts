import { describe, expect, it, vi } from 'vitest';

import { createExecutionRunCodedError, createExecutionRunDiagnosticError, markExecutionRunStartPreparationFailure, projectExecutionRunError, sanitizeExecutionRunError } from './errors';
import { logger } from '@/ui/logger';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOutputDiagnostic, withActionFailureCauseDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { createCodexAppServerTurnFailure } from '@happier-dev/plugins-codex/agent/runtime/appServer/turns/failure';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { createRunnerDaemonPluginServicesPreparationError } from '@/daemon/agentRuntime/runnerDaemonPluginServicesHost';
import { createRuntimeTurnFailureAlreadySurfacedError } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import { projectSessionRuntimeFailureCause, SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { ExecutionRunErrorSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ConnectedServicesDefaultUnavailableError } from '@/session/services/spawnConnectedServicesDefaults';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';

describe('Run startup failure redaction', () => {
    it('retains a native workspace refusal through a Claude stream failure', () => {
        const failureCause = { phase: 'project.launch', errorClass: 'Error' as const, errorCode: 'access_denied',
            nativeErrorReason: 'outside_root', httpStatus: null };
        const pluginError = new PluginError({ code: 'outside_root', failureCause });
        const failure = createRuntimeTurnFailureAlreadySurfacedError({
            message: 'Provider stream failed',
            event: { kind: 'turn-failed', sessionId: 'run', turnId: 'turn', sequence: 1, emittedAtMs: 1,
                diagnostic: { code: 'claude_sdk_stream_error', severity: 'error', message: 'Provider stream failed',
                    details: { failureCause: projectSessionRuntimeFailureCause(pluginError, 'turn', 'agent.turn')! } } },
        });
        expect(ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitizeExecutionRunError(failure, value => value))))
            .toMatchObject({ code: 'claude_sdk_stream_error', failureCause });
    });

    it('keeps a native dispatch refusal on the Run read', () => {
        const failureCause = { phase: 'dispatch', errorClass: 'Error' as const, errorCode: 'credential_scope_denied',
            httpStatus: null };
        const pluginError = new PluginError({ code: 'credential_scope_denied', failureCause });
        const failure = createRuntimeTurnFailureAlreadySurfacedError({
            message: 'Provider stream failed',
            event: { kind: 'turn-failed', sessionId: 'run', turnId: 'turn', sequence: 1, emittedAtMs: 1,
                diagnostic: { code: 'claude_sdk_stream_error', severity: 'error', message: 'Provider stream failed',
                    details: { failureCause: projectSessionRuntimeFailureCause(pluginError, 'turn', 'agent.turn')! } } },
        });
        expect(ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitizeExecutionRunError(failure, value => value))))
            .toMatchObject({ code: 'credential_scope_denied', failureCause, runtimeIssueV1: {
                failureCause: { actionCause: failureCause },
            } });
    });

    it('shows the HTTP 404 from a Codex turn on the public Run result', () => {
        const failure = createCodexAppServerTurnFailure({
            providerConnectionId: 'pc_fixture',
            value: { turn: { error: {
                message: 'unexpected status 404 Not Found: PRIVATE_PROVIDER_PROSE, url: http://127.0.0.1/PRIVATE_ENDPOINT',
                codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 404 } },
            } } },
        });
        const context = { runId: 'run-codex-404', openingAgentId: 'codex' };
        const projected = ExecutionRunErrorSchema.parse(projectExecutionRunError(
            sanitizeExecutionRunError(failure, value => value, context), context,
        ));

        expect(projected.runtimeIssueV1?.failureCause?.httpStatus).toBe(404);
        expect(projected.message).toContain('HTTP 404');
        expect(JSON.stringify(projected)).not.toMatch(/PRIVATE_PROVIDER_PROSE|PRIVATE_ENDPOINT/);
    });

    it.each([
        { httpStatus: 500, phase: 'turn', failureReason: 'unclassified_provider_error', message: 'The Provider endpoint is unavailable.' },
        { httpStatus: 401, phase: 'authentication', failureReason: 'authentication_required', message: 'The Provider rejected the credential.' },
    ] as const)('reports a Provider refusal with HTTP $httpStatus on the public Run result', ({ httpStatus, phase, failureReason, message }) => {
        const failure = createExecutionRunDiagnosticError({
            code: 'claude_provider_error',
            severity: 'error',
            message: 'PRIVATE_PROVIDER_PROSE',
            details: { failureCause: { httpStatus, phase, failureReason } },
        }, 12, 'claude');
        const result = ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitizeExecutionRunError(failure, value => value)));

        expect(result).toMatchObject({
            message: expect.stringContaining(message),
            runtimeIssueV1: { failureCause: { httpStatus, phase } },
        });
        expect(JSON.stringify(result)).not.toContain('PRIVATE_PROVIDER_PROSE');
    });

    it.each([
        { stderr: undefined, message: 'Managed server exited with code 23' },
        { stderr: 'Invalid configuration: PRIVATE_LAUNCH_OUTPUT', message: 'Invalid configuration: [redacted]' },
    ])('shows the managed server startup failure on the Run read ($message)', ({ stderr, message }) => {
        const failure = new PluginError({
            code: 'plugin_managed_service_establishment_failed',
            message: 'Managed service establishment failed',
            failureCause: { phase: 'managed_service.health', errorClass: 'Error',
                errorCode: 'plugin_managed_server_process_exited', httpStatus: null },
            details: { establishmentFailure: { cause: 'process_exited', exitCode: 23,
                ...(stderr ? { lastStderrLine: stderr } : {}) } },
        });
        const context = { runId: 'run-managed-startup', openingAgentId: 'opencode' };
        const projected = ExecutionRunErrorSchema.parse(projectExecutionRunError(
            sanitizeExecutionRunError(failure, value => value.replaceAll('PRIVATE_LAUNCH_OUTPUT', '[redacted]'), context), context));
        expect(projected).toMatchObject({
            code: 'plugin_managed_service_establishment_failed',
            message,
            runtimeIssueV1: { failureCause: {
                providerErrorCode: 23, actionCause: { errorCode: 'plugin_managed_server_process_exited' },
            } },
        });
        expect(JSON.stringify(projected)).not.toContain('PRIVATE_LAUNCH_OUTPUT');
    });

    it('logs why a start was refused, and of an unknown error only its kind', () => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        try {
            markExecutionRunStartPreparationFailure(createExecutionRunCodedError('SPAWN_VALIDATION_FAILED', 'This Agent has no home of its own here.'),
                'execution_run_profile_preparation_failed');
            markExecutionRunStartPreparationFailure(new TypeError('private words'), 'execution_run_profile_preparation_failed');
            expect(warn.mock.calls.map(([, facts]) => facts)).toEqual([
                { code: 'SPAWN_VALIDATION_FAILED', reason: 'This Agent has no home of its own here.' },
                { code: 'execution_run_profile_preparation_failed', reason: 'TypeError' }]);
        } finally { warn.mockRestore(); }
    });

    it.each(['seed_budget_too_small', 'summary_refused', 'unavailable'])('keeps the Replay refusal %s through public projection', reason => {
        const failure = Object.assign(new Error('Side question context unavailable'), {
            code: 'execution_run_context_unavailable', details: { reason, privateSourceText: 'hidden' },
        });
        const projected = ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitizeExecutionRunError(failure, value => value)));
        expect(projected).toMatchObject({ code: 'execution_run_context_unavailable', details: { reason } });
        expect(projected.details).toEqual({ reason });
    });

    it.each([
        { route: 'raw', catalogReason: 'forbidden' },
        { route: 'redacted', catalogReason: 'scope-retired' },
    ] as const)('publishes the Account default catalog refusal $catalogReason in the $route Run projection', ({ route, catalogReason }) => {
        const reason = 'connected_account_purpose_catalog_unavailable';
        const privateText = 'private account catalog evidence';
        const failure = new ConnectedServicesDefaultUnavailableError(reason, 'purpose_binding', catalogReason);
        Object.assign(failure, { message: privateText, headers: { authorization: privateText } });

        const error = route === 'raw' ? failure
            : sanitizeExecutionRunError(failure, value => value.replaceAll(privateText, '[redacted]'));
        const projected = ExecutionRunErrorSchema.parse(projectExecutionRunError(error));

        expect(projected).toMatchObject({
            code: 'connected_services_default_unavailable',
            runtimeIssueV1: {
                code: reason,
                failureCause: {
                    code: reason,
                    phase: 'authentication',
                    connectedServicesDefault: { v: 1, source: 'account_default', reason, phase: 'purpose_binding', catalogReason },
                },
            },
        });
        expect(JSON.stringify(projected)).not.toContain(privateText);
    });

    it('preserves a closed Team credential refusal in the terminal Run without copying private details', () => {
        const code = 'session_team_credential_binding_rejected';
        const privateText = 'private source evidence';
        const failure = (reason: string) => Object.assign(new Error(`Team credential binding refused ${privateText}`), {
            code, reason, details: { privateText },
        });
        const project = (reason: string) => ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitizeExecutionRunError(
            failure(reason), value => value.replaceAll(privateText, '').replaceAll('team_context_required', '[redacted]').trimEnd(),
        )));
        expect(project('team_context_required')).toEqual({
            code,
            message: 'This Team model works only in Sessions that belong to its Team. Start the Session in that Team.',
            details: { reason: 'team_context_required' },
        });
        expect(project(privateText)).toEqual({ code, message: 'Team credential binding refused' });
    });

    it('redacts private evidence from a thrown structured native cause before public Run projection', () => {
        const privateText = 'private source transcript echoed by a thrown native error';
        const failure = Object.assign(new Error(privateText), { code: 'provider_failed',
            details: { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorMessage: privateText } },
        });
        const projected = projectExecutionRunError(sanitizeExecutionRunError(failure, text => text.replaceAll(privateText, '[redacted]')));
        expect(projected.code).toBe('provider_failed');
        expect(projected.runtimeIssueV1?.failureCause).toMatchObject({ phase: 'turn',
            failureReason: 'unclassified_provider_error' });
        expect(projected.runtimeIssueV1?.failureCause?.providerErrorMessage).toBe('[redacted]');
        expect(JSON.stringify(projected)).not.toContain(privateText);
        const privateIdentity = Object.assign(new Error(privateText), { name: privateText, code: privateText });
        expect(sanitizeExecutionRunError(privateIdentity, text => text.replaceAll(privateText, '[redacted]')))
            .toMatchObject({ name: '[redacted]', code: '[redacted]' });
        expect(projectExecutionRunError(sanitizeExecutionRunError(failure, text => text === 'turn' ? '[redacted]' : text)))
            .not.toHaveProperty('runtimeIssueV1');
    });

    it('publishes the retained native Run cause without provider text or its preview', () => {
        const privateText = 'PRIVATE_RUN_PROVIDER_RESPONSE';
        const failureCause = { code: 'provider_endpoint_unavailable', phase: 'turn', failureReason: 'unknown',
            retryable: true, requestId: 'native-run-request', providerErrorMessage: privateText };
        const failure = Object.assign(new Error(privateText), { code: 'provider_endpoint_unavailable', runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
            code: 'provider_endpoint_unavailable', occurredAt: 1, sanitizedPreview: privateText, failureCause,
        } });
        const projected = ExecutionRunErrorSchema.parse(projectExecutionRunError(failure));
        expect(projected.runtimeIssueV1?.failureCause).toMatchObject({
            code: 'provider_endpoint_unavailable', phase: 'turn', retryable: true, requestId: 'native-run-request',
        });
        expect(JSON.stringify(projected)).not.toContain(privateText);
        expect(failure.runtimeIssueV1.failureCause.providerErrorMessage).toBe(privateText);
    });

    it('redacts private evidence from connected account diagnostic data before public Run projection', async () => {
        const privateText = 'private source transcript echoed by credential diagnostic';
        const { buildConnectedServiceCredentialSpawnErrorResult } = await import('@/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult');
        const failure = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'codex', error: {
            name: 'ConnectedServiceSpawnProfileActionRequiredError', kind: 'profile_action_required',
            action: 'reconnect_connected_service_profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'work',
        } });
        if (!failure || failure.errorDetail?.kind !== 'connected_service_ux_diagnostic') throw new Error('Expected diagnostic');
        const uxDiagnostic = { ...failure.errorDetail.uxDiagnostic, diagnostics: { providerMessage: privateText } };
        const error = Object.assign(new Error(privateText), { code: uxDiagnostic.code, uxDiagnostic });
        const projected = projectExecutionRunError(sanitizeExecutionRunError(error, text => text.replaceAll(privateText, '[redacted]')));
        expect(projected.uxDiagnostic).toMatchObject({ code: uxDiagnostic.code, diagnostics: { providerMessage: '[redacted]' } });
        expect(JSON.stringify(projected)).not.toContain(privateText);
        expect(projectExecutionRunError(sanitizeExecutionRunError(error, text => text === uxDiagnostic.code ? '[redacted]' : text)))
            .not.toHaveProperty('uxDiagnostic');
    });

    it('marks no Run creation with the preparation cause without private exception fields', () => {
        const error = Object.assign(new TypeError('PRIVATE_PREPARATION_REASON'), {
            cause: { headers: { authorization: 'PRIVATE_CREDENTIAL' }, body: 'PRIVATE_RESPONSE' },
        });
        const failure = markExecutionRunStartPreparationFailure(error, 'execution_run_profile_preparation_failed');
        expect(failure).toMatchObject({ rpcErrorCode: 'execution_run_profile_preparation_failed',
            details: { executionRunStart: { v: 1, runCreation: 'noRunCreated' } } });
        const diagnostic = readActionOutputDiagnostic(failure);
        expect(diagnostic?.failureCause).toEqual({ phase: 'execution.run.start', errorClass: 'TypeError',
            errorCode: 'execution_run_profile_preparation_failed', httpStatus: null });
        expect(JSON.stringify(diagnostic)).not.toContain('PRIVATE_');
    });

    it('preserves a more precise carried preparation cause', () => {
        const cause = Object.assign(new TypeError('PRIVATE_PROVIDER_RESPONSE'), { code: 'ENOENT' });
        const error = withActionFailureCauseDiagnostic(new Error('Preparation failed'), cause, 'runner.registry.acquire');
        const failure = markExecutionRunStartPreparationFailure(error, 'execution_run_contribution_snapshot_unavailable');
        expect(readActionOutputDiagnostic(failure)?.failureCause)
            .toEqual(projectActionFailureCauseV1(cause, 'runner.registry.acquire'));
        expect(JSON.stringify(readActionOutputDiagnostic(failure))).not.toContain('PRIVATE_');
    });

    it('retains the connected account diagnostic through repeated redaction and public Run projection', async () => {
        const { buildConnectedServiceCredentialSpawnErrorResult } = await import('@/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult');
        const failure = buildConnectedServiceCredentialSpawnErrorResult({ agentId: 'codex', error: {
            name: 'ConnectedServiceSpawnProfileActionRequiredError', kind: 'profile_action_required',
            action: 'reconnect_connected_service_profile', serviceId: 'happier.agent.codex/openai-codex', profileId: 'work',
        } });
        if (!failure || failure.errorDetail?.kind !== 'connected_service_ux_diagnostic') throw new Error('Expected diagnostic');
        const uxDiagnostic = failure.errorDetail.uxDiagnostic;
        const error = Object.assign(new Error('PRIVATE_PROVIDER_BODY'), { code: uxDiagnostic.code, uxDiagnostic });
        const projected = projectExecutionRunError(sanitizeExecutionRunError(
            sanitizeExecutionRunError(error, text => text.replaceAll('PRIVATE_PROVIDER_BODY', 'Startup refused')), value => value));
        expect(projected).toMatchObject({ code: uxDiagnostic.code, uxDiagnostic });
        const { ExecutionRunStartFailureDetailsV1Schema, withExecutionRunStartFailureDetails } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
        expect(ExecutionRunStartFailureDetailsV1Schema.parse(withExecutionRunStartFailureDetails(
            { uxDiagnostic }, 'noRunCreated'))).toMatchObject({ uxDiagnostic });
        expect(JSON.stringify(projected)).not.toContain('PRIVATE_PROVIDER_BODY');
    });
    it('keeps native authentication identity when a startup cause becomes a public issue', () => {
        const failure = createCodexAppServerTurnFailure({ phase: 'thread_open', value: { error: {
            message: 'PRIVATE_NATIVE_BODY', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
        } } });
        const projected = projectExecutionRunError(sanitizeExecutionRunError(failure, redactBugReportSensitiveText));
        // Named as for a Session, so nobody is sent to the Providers for the Agent's own sign-in.
        expect(projected).toMatchObject({ code: 'agent_signed_out', message: 'Sign in to Codex or choose an account for Codex.' });
        expect(projected.runtimeIssueV1).toMatchObject({ code: 'provider_endpoint_auth_required', agentId: 'codex',
            source: 'auth_error', sanitizedPreview: 'Sign in to Codex or choose an account for Codex.',
            failureCause: { phase: 'thread_open', httpStatus: 401 },
        });
        expect(JSON.stringify(projected)).not.toContain('PRIVATE_');
    });

    it('keeps a Provider’s own missing credential a Provider refusal', () => {
        expect(projectExecutionRunError(createProviderErrorV1('provider_endpoint_auth_required')).code).toBe('provider_endpoint_auth_required');
    });

    it('retains the real Codex preparation cause through repeated public Run projection', () => {
        const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value:
            Object.assign(new Error('PRIVATE_PROVIDER_RESPONSE'), { code: 'provider_endpoint_unavailable' }) });
        const projected = projectExecutionRunError(sanitizeExecutionRunError(
            sanitizeExecutionRunError(failure, text => text.replaceAll('PRIVATE_PROVIDER_RESPONSE', 'Startup refused')), value => value));
        expect(projected).toMatchObject({ code: 'provider_endpoint_unavailable', runtimeIssueV1: {
            code: 'provider_endpoint_unavailable', failureCause: { phase: 'client_start' },
        } });
        expect(JSON.stringify(projected)).not.toContain('PRIVATE_');
    });

    it.each(['direct', 'attached'] as const)('preserves a %s Broker transport refusal cause on the Run read through redaction', route => {
        const failureCause = { phase: 'provider.broker', errorClass: 'TypeError', errorCode: null, httpStatus: 503 } as const;
        const failure = Object.assign(new Error('broker_unavailable'), {
            code: 'broker_unavailable',
            ...(route === 'direct' ? { failureCause } : {}),
            details: {
                body: 'PRIVATE_PROVIDER_RESPONSE',
                ...(route === 'attached' ? { providerError: createProviderErrorV1('provider_endpoint_unavailable', { failureCause }) } : {}),
            },
        });
        const published = ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitizeExecutionRunError(failure, value => value)));
        expect(published).toMatchObject({ code: 'broker_unavailable', failureCause });
        expect(JSON.stringify(published)).not.toContain('PRIVATE_PROVIDER_RESPONSE');
    });

    it('publishes the Account snapshot refusal subphase through native Run redaction', () => {
        const failureCause = {
            phase: 'account_snapshot.requester_not_current', errorClass: 'Error',
            errorCode: 'provider_authorization_changed', httpStatus: null,
        } as const;
        const refusal = createProviderErrorV1(failureCause.errorCode, { failureCause });
        const sanitized = sanitizeExecutionRunError(refusal, value => value);
        const published = ExecutionRunErrorSchema.parse(projectExecutionRunError(sanitized));
        expect(published).toMatchObject({ code: failureCause.errorCode, runtimeIssueV1: {
            failureCause: { actionCause: failureCause },
        } });
    });

    it('retains the daemon preparation stage through Codex startup and public Run publication', () => {
        const preparationError = createRunnerDaemonPluginServicesPreparationError(
            Object.assign(new Error('PRIVATE_PROVIDER_RESPONSE'), {
                code: 'ENOENT', path: '/PRIVATE_SOCKET', details: { secret: 'PRIVATE_CREDENTIAL' },
            }),
            'registry_acquisition',
        );
        const failure = createCodexAppServerTurnFailure({ phase: 'client_start', value: preparationError });
        const projected = projectExecutionRunError(sanitizeExecutionRunError(
            sanitizeExecutionRunError(failure, text => text.replaceAll('PRIVATE_PROVIDER_RESPONSE', 'Startup refused')), value => value));
        expect(SessionRuntimeIssueV1Schema.parse(projected.runtimeIssueV1)).toMatchObject({
            code: 'runner_plugin_services_unavailable',
            failureCause: { phase: 'client_start', preparationCause: { code: 'ENOENT', stage: 'registry_acquisition' } },
        });
        expect(JSON.stringify(projected)).not.toContain('PRIVATE_');
    });

    it('retains only the startup code\'s closed reason across repeated redaction', () => {
        const failure = Object.assign(new Error('private credential sentinel'), {
            code: 'codex_refresh_free_auth_unsupported', reason: 'refresh_bridge_unavailable',
            details: { secret: 'private credential sentinel' },
        });
        const sanitized = sanitizeExecutionRunError(sanitizeExecutionRunError(failure,
            text => text.replaceAll('private credential sentinel', 'Startup refused')), value => value);
        expect(sanitized).toMatchObject({ code: failure.code, details: { reason: 'refresh_bridge_unavailable' } });
        expect(JSON.stringify(sanitized)).not.toContain('private credential sentinel');
        for (const unsafe of [
            { code: failure.code, reason: 'private credential sentinel' },
            { code: 'unrelated_error', reason: 'refresh_bridge_unavailable' },
        ]) {
            expect(sanitizeExecutionRunError(Object.assign(new Error('Startup refused'), unsafe), value => value))
                .not.toHaveProperty('details');
        }
    });
});
