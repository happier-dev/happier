import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { ExecutionRunErrorSchema, type ExecutionRunError } from '@happier-dev/protocol/execution/runs/responseSchemas';
import {
    AGENT_STARTUP_FAILURE_PREVIEWS,
    REQUESTER_SESSION_RUNTIME_REFUSAL_PREVIEWS,
    SESSION_PREPARATION_FAILURE_PREVIEWS,
    type SessionRuntimeIssueV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { resolveSessionStartFailureNotice } from '@/components/sessions/startFailure/sessionStartFailureNotice';
import { resolveTranscriptMessageDisplayText } from '@/components/sessions/transcript/messageDisplayText';
import { resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnNewAction';
import { SUPPORTED_LANGUAGE_CODES, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';

import { presentSessionAuthSwitchFailure, describeSessionLastTurnFailure, isSessionNativeConversationUnreachable, presentExecutionRunFailure, presentExecutionRunFailureSummary, presentExecutionRunResultFailure, presentSessionActivationFailure, presentSessionRuntimeIssue, presentSessionStartupFailureCause } from './sessionRuntimeIssuePresentation';
import { SESSION_MODEL_TRANSITION_FAILURE_STATUSES, formatSessionModelTransitionFailureCode } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { getPendingDeliveryBlockedReasonPresentation, getPendingMessageVisualState, pendingMessageStatesBlockedReason, resolveSessionDeliveryFailure } from '@/components/sessions/pending/pendingMessageVisualState';
import { resolvePendingActivationBanner } from '@/components/sessions/pending/resolvePendingActivationBanner';
import { shouldShowAbortButtonForSessionState } from '@/utils/sessions/sessionUtils';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { describeKnownWorkflowRunFailure } from '@/components/workflows/presentation/workflowProblemPresentation';
import { resourceStateLabel } from '@/components/settings/teams/credentials/readinessPresentation';
import { projectMachineActionRpcFailure } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

const KNOWN_CODE = 'native_agent_privileged_effect_authority_unavailable';

it('names the refused shared Pool in both views of the failed Run', async () => {
    await useLanguage('en');
    const refused = ExecutionRunErrorSchema.parse({ code: 'connected_account_not_lendable', poolName: 'Main',
        inputDispatch: 'not_attempted' });
    const copy = t('session.startFailure.sharedPoolNotLendable', { pool: 'Main' });
    expect(presentExecutionRunFailure(refused)?.message).toBe(copy);
    expect(presentExecutionRunFailureSummary(refused)?.summary).toBe(copy);
});

it('says in both views that a Run never started because its sign-in was not available to it', async () => {
    await useLanguage('en');
    const failureCause = { phase: 'dispatch', errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null } as const;
    const refused = ExecutionRunErrorSchema.parse({ code: 'credential_scope_denied', failureCause,
        runtimeIssueV1: issue({ code: 'claude_sdk_stream_error', source: 'stream_error', agentId: 'claude',
            failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause: failureCause } }) });
    const copy = 'This run couldn’t start: the sign-in or key for its model wasn’t available to it on this computer. You can send the same request as a message in a session instead.';
    expect(presentExecutionRunFailure(refused)?.message).toBe(copy);
    expect(presentExecutionRunFailureSummary(refused)?.summary).toBe(copy);
    // The report in the Session carries the cause in its runtime issue only.
    expect(presentExecutionRunFailure({ code: 'claude_sdk_stream_error', runtimeIssueV1: refused.runtimeIssueV1 })?.message).toBe(copy);
    // The same code from a later step is still a refused permission.
    const later = ExecutionRunErrorSchema.parse({ ...refused, failureCause: { ...failureCause, phase: 'execution_run.start' } });
    expect(presentExecutionRunFailure(later)?.message).not.toBe(copy);
});

it('says that the process of a helper was stopped, never the internal line about its initialization', async () => {
    const stopped = (providerErrorMessage: string, providerErrorCode: string | number = 'SIGKILL') => issue({
        code: 'claude_sdk_stream_error', source: 'stream_error', agentId: 'claude', sanitizedPreview: providerErrorMessage,
        failureCause: { code: 'agent_startup_transport_failed', phase: 'client_start',
            failureReason: 'unclassified_provider_error', providerErrorCode, providerErrorMessage } });
    const internal = 'Claude Agent SDK process exited during initialization (signal=SIGKILL)';
    await useLanguage('en');
    expect(t('session.startFailure.agentProcessStopped')).toBe('The agent’s process was stopped on the computer before it finished. Try again.');
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const copy = t('session.startFailure.agentProcessStopped');
        const failed = stopped(internal);
        expect(presentSessionRuntimeIssue(failed).summary, language).toBe(copy);
        expect(presentSessionRuntimeIssue(failed).details, language).toContain(internal);
        const run = ExecutionRunErrorSchema.parse({ code: 'claude_sdk_stream_error', message: internal, runtimeIssueV1: failed });
        expect(presentExecutionRunFailure(run)?.message, language).toBe(copy);
        expect(presentExecutionRunFailureSummary(run)?.summary, language).toBe(copy);
        // An Agent that ended by itself keeps its exit code, also without the internal line.
        expect(presentSessionRuntimeIssue(stopped('Claude Agent SDK process exited during initialization (exitCode=47)', 47)).summary, language)
            .toBe(t('session.startFailure.agentClosedWhileStarting', { exitCode: 47 }));
    }
    await useLanguage('en');
    // What the program itself printed still speaks.
    expect(presentSessionRuntimeIssue(stopped('Your plan does not include this model.', 1)).summary).toBe('Your plan does not include this model.');
});

it('names the empty Pool the computer refused in both views of the failed Run', async () => {
    await useLanguage('en');
    const error = ExecutionRunErrorSchema.parse({ code: 'no_eligible_member', poolName: 'A name from an older computer',
        inputDispatch: 'not_attempted' });
    const copy = t('session.startFailure.poolWithoutAccount', { pool: 'Review pool' });
    expect(copy).toContain('Review pool');
    expect(presentExecutionRunFailure(error, undefined, 'Review pool')?.message).toBe(copy);
    expect(presentExecutionRunFailureSummary(error, undefined, 'Review pool')?.summary).toBe(copy);
    const fallback = t('connectedServices.diagnostics.body.no_eligible_group_member');
    expect(fallback).toBe('This pool has no account that can be used. Add or reconnect an account in it, then try again.');
    expect(presentExecutionRunFailure(error)?.message).toBe(fallback);
    expect(presentExecutionRunFailureSummary(error)?.summary).toBe(fallback);
});

it('names candidate tool servers when the Agent times out opening its conversation', async () => {
    await useLanguage('en');
    const cause = { phase: 'thread_open', failureReason: 'unclassified_provider_error', providerErrorCode: 'acp_mcp_startup_timeout',
        providerErrorMessage: 'reports, search' } as const;
    const failure = issue({ code: 'agent_session_error', source: 'agent_session_error', agentId: 'gemini',
        failureCause: cause });
    const copy = 'Gemini didn’t start in time while connecting to its tool servers: reports, search. Turn off the one that doesn’t answer, or try again.';
    expect(presentSessionStartupFailureCause(failure.code, failure)).toBe(copy);
    expect(presentSessionRuntimeIssue(failure).transcriptSummary).toBe(copy);
    expect(t('status.waitingForMcpServers', { names: 'reports, search' })).toBe('Waiting for tool servers: reports, search');
    expect(presentSessionStartupFailureCause(failure.code, failure, cause)).toBe(copy);
    const publicIssue = { ...failure, failureCause: { ...cause, providerErrorMessage: undefined } };
    expect(presentSessionStartupFailureCause(publicIssue.code, publicIssue)).toBeNull();
});

it('explains an unconfirmed Codex Cloud Stop in Session history', async () => {
    await useLanguage('en');
    const presented = presentSessionRuntimeIssue({ v: 1, scope: 'primary_session', status: 'failed',
        code: 'outcome_unknown', agentId: 'codex', source: 'agent_session_error', occurredAt: 1 });
    expect(presented.transcriptSummary).toMatch(/unknown.*Codex/i);
});

it.each([
    { exitCode: 23, signal: null, observed: '23' },
    { exitCode: null, signal: 15, observed: '15' },
])('shows the observed process outcome in a reloaded Plan result ($observed)', ({ observed, ...outcome }) => {
    const error = {
        code: 'project_setup_step_failed',
        finiteCommandFailure: { kind: 'finiteCommand', phase: 'setup', step: 0, ...outcome },
    } as const;
    expect(presentExecutionRunResultFailure({ status: 'failed', error })).toContain(observed);
});

it.each([
    { exitCode: 23, signal: null, observed: '23' },
    { exitCode: null, signal: 15, observed: '15' },
])('shows the Project Setup process outcome in Session launch and history ($observed)', ({ observed, ...outcome }) => {
    const code = 'project_setup_step_failed';
    const failureCause = { code, phase: 'client_start', failureReason: 'unknown', finiteCommandFailure: outcome } as const;
    const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error',
        source: 'agent_session_error', occurredAt: 1, failureCause } as const;
    expect(presentSessionRuntimeIssue(issue).transcriptSummary).toContain(observed);
    expect(presentSessionStartupFailureCause(code, undefined, failureCause)).toContain(observed);
});

it.each([
    ['invalid_prompt_text', 'invalidPromptText'],
    ['host_retired_before_dispatch', 'hostRetiredBeforeDispatch'],
    ['execution_run_permission_intent_unsupported', 'runKeepsPermissionMode'],
] as const)('shows the specific reason and recovery for input the Agent never got (%s)', async (code, key) => {
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const shown = presentSessionRuntimeIssue(issue({ code, source: 'agent_session_error', inputRejected: true }));
        const copy = t(`session.pendingMessages.deliveryBlockedReasons.${key}`);
        expect(shown.transcriptSummary, language).toBe(copy);
        expect(shown.summary, language).toBe(copy);
    }
});

it('shows how to repair a missing terminal Agent in every supported language', async () => {
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const shown = presentSessionRuntimeIssue(issue({ code: 'agent_cli_missing', agentId: 'claude',
            source: 'agent_session_error', inputRejected: true }));
        const repair = t('settingsAgents.detailPage.installTitle', { agent: 'Claude' });
        expect(shown.transcriptSummary, language).toContain(repair);
        expect(shown.cause, language).toContain(repair);
    }
});

it('uses the chosen-program recovery in a Run and keeps the ordinary missing Agent localized', async () => {
    const code = 'agent_cli_missing';
    const chosenProgram = 'The program chosen for Codex is missing or cannot be run on this computer. '
        + 'Correct the path in the settings of this Agent, or clear it to use the installed program. '
        + 'Chosen path: [REDACTED_PATH]';
    const ordinaryInstall = 'Agent CLI is unavailable. Install the CLI or fix its configured path, then restart the daemon.';
    const makeRunError = (message: string, nativeErrorReason?: string) => ({
        code,
        message,
        runtimeIssueV1: issue({
            code,
            agentId: 'codex',
            source: 'dependency_failure',
            failureCause: {
                code,
                phase: 'client_start',
                failureReason: 'unknown',
                actionCause: { phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorReason },
                providerErrorCode: code,
                providerErrorMessage: message,
            },
        }),
    });
    const chosenRun = makeRunError(chosenProgram, 'profile_program_path_missing');
    const ordinaryRuns = [makeRunError('agent_cli_missing: Agent startup failed.'), makeRunError(ordinaryInstall)];

    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const localized = t('session.collaboration.readiness.cause.agentNotInstalled', { agent: 'Codex' });
        expect(presentExecutionRunFailure(chosenRun, 'Codex')?.message, language).toBe(chosenProgram);
        expect(presentExecutionRunFailureSummary(chosenRun, 'Codex').summary, language).toBe(chosenProgram);
        for (const ordinaryRun of ordinaryRuns) {
            const message = presentExecutionRunFailure(ordinaryRun, 'Codex')?.message;
            const summary = presentExecutionRunFailureSummary(ordinaryRun, 'Codex').summary;
            expect(message, language).toContain(localized);
            expect(summary, language).toContain(localized);
            expect(message, language).not.toContain(ordinaryRun.message);
            expect(summary, language).not.toContain(ordinaryRun.message);
        }
    }
    await useLanguage('en');
    expect(presentExecutionRunFailure({ code, message: chosenProgram })?.message).toBe(chosenProgram);
    expect(presentExecutionRunFailureSummary({ code }).summary).toBe(
        t('session.collaboration.readiness.cause.agentNotInstalled', { agent: undefined }),
    );
});

it('says that the Agent is missing without a word in the place of an unknown name', async () => {
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const sentence = t('session.collaboration.readiness.cause.agentNotInstalled', { agent: undefined });
        const shown = presentSessionRuntimeIssue(issue({ code: 'agent_cli_missing', source: 'agent_session_error' }));
        const generic = t('settingsAgents.detailPage.installTitle', { agent: t('newSession.wizardSection.agent') });
        for (const line of [shown.summary, shown.transcriptSummary]) {
            expect(line, language).toContain(sentence);
            expect(line, language).not.toContain(generic);
        }
        expect(presentSessionStartupFailureCause('agent_cli_missing'), language).toBe(sentence);
        expect(presentSessionStartupFailureCause('agent_signed_out'), language)
            .toBe(t('session.collaboration.readiness.cause.agentSignIn', { agent: undefined }));
        expect(sentence + presentSessionStartupFailureCause('agent_signed_out'), language).not.toContain('undefined');
    }
    await useLanguage('en');
    expect(presentSessionStartupFailureCause('agent_cli_missing')).toMatch(/^The Agent isn/);
    expect(presentSessionStartupFailureCause('agent_signed_out')).toMatch(/^The Agent needs/);
});

it.each(['claude_billing_error', 'pi_provider_session_error'])('says that the provider wants credit for an HTTP 402 of %s', async (code) => {
    await useLanguage('en');
    const presented = presentSessionRuntimeIssue({ v: 1, scope: 'primary_session', status: 'failed', code, source: 'agent_session_error', occurredAt: 1,
        sanitizedPreview: 'Provider session failed', failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 402 } });
    expect(presented.summary).toBe(t('session.runtimeFailure.providerCreditRequired'));
});

it.each([402, 422, 429])('presents the recorded Cloud submission refusal (HTTP %i)', async (status) => {
    const rateLimit = status === 429;
    const runtimeIssue = issue({
        code: rateLimit ? 'provider_endpoint_rate_limited' : 'cloud_message_refused',
        source: rateLimit ? 'agent_status_error' : 'agent_session_error',
        failureCause: { phase: 'turn_start', failureReason: rateLimit ? 'rate_limit' : 'unknown', httpStatus: status },
    });
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const shown = presentSessionRuntimeIssue(runtimeIssue);
        if (rateLimit) {
            expect(shown.transcriptSummary).toBe(t('session.providerEndpointFailure.rateLimited'));
        } else {
            expect(shown.transcriptSummary).toContain(t('runs.runDetails.httpStatus', { status }));
            expect(shown.transcriptSummary).not.toContain(t('session.runtimeFailure.providerCreditRequired'));
        }
    }
});

it('names exhausted Claude credit on a Session usage limit', async () => {
    await useLanguage('en');
    const presented = presentSessionRuntimeIssue(issue({
        code: 'usage_limit', source: 'usage_limit',
        failureCause: { phase: 'turn', failureReason: 'usage_limit', providerErrorCode: 'billing_error' },
    }));
    expect(presented.summary).toBe(t('session.runtimeFailure.providerCreditExhausted'));
});

it.each([
    ['too many requests', { failureReason: 'rate_limit', httpStatus: 429 }, 'session.providerEndpointFailure.rateLimited'],
    ['a flagged message', { failureReason: 'unclassified_provider_error', providerErrorCode: 'CyberPolicy' }, 'session.runtimeFailure.contentFlagged'],
    ['a request the plan or region does not allow', { failureReason: 'unclassified_provider_error', httpStatus: 403 }, 'session.runtimeFailure.providerRefused'],
    ['an ended plan', { failureReason: 'plan', httpStatus: 403 }, 'session.runtimeFailure.providerPlanEnded'],
] as const)('says in every language that the provider refused %s', async (_, cause, key) => {
    const refused = issue({ code: 'test_agent_turn_failed', source: 'agent_session_error', sanitizedPreview: 'Provider session failed',
        failureCause: { phase: 'turn', ...cause } });
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        expect(presentSessionRuntimeIssue(refused)).toMatchObject({ summary: t(key), unexplained: false });
        // The same status from elsewhere says nothing about the provider's plan.
        expect(presentSessionRuntimeIssue({ ...refused, source: 'unknown' }).summary).not.toBe(t(key));
    }
});

it('localizes a definite input refusal in the Session transcript and detached Run send', async () => {
    const runtimeIssue = issue({ code: 'test_agent_refused_request', source: 'agent_session_error', inputRejected: true,
        sanitizedPreview: 'This message was not accepted. Change it, then send again.' });
    const runFailure = projectMachineActionRpcFailure({
        ok: false, errorCode: runtimeIssue.code, error: 'The attached file is not supported.',
        failureCause: { phase: 'execution.run.send', errorClass: 'Error', errorCode: null, httpStatus: 400,
            nativeErrorReason: 'provider_rejected_before_acceptance' },
    });
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const copy = t('session.runtimeFailure.inputRejected');
        expect(presentSessionRuntimeIssue(runtimeIssue).transcriptSummary).toBe(copy);
        expect(resolveActionExecutionErrorMessage(runFailure, 'Unknown failure')).toBe(copy);
    }
});

it('localizes a message stopped before the Agent read it in the Session transcript and detached Run send', async () => {
    const runtimeIssue = issue({ code: 'input_stopped_before_read', source: 'agent_session_error', sanitizedPreview: 'Not sent: the turn was stopped' });
    const runFailure = projectMachineActionRpcFailure({ ok: false, errorCode: runtimeIssue.code, error: 'Not sent: the turn was stopped' });
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const copy = t('session.runtimeFailure.inputStopped');
        expect(copy).not.toBe(t('session.runtimeFailure.inputRejected'));
        expect(presentSessionRuntimeIssue(runtimeIssue).transcriptSummary).toBe(copy);
        expect(resolveActionExecutionErrorMessage(runFailure, 'Unknown failure')).toBe(copy);
    }
});

it('gives a Droid Session and Run the same sign-in recovery when opening the conversation was refused', async () => {
    await useLanguage('en');
    const failureCause = { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: -32000 } as const;
    const runtimeIssueV1 = issue({ code: 'provider_endpoint_auth_required', agentId: 'droid', source: 'auth_error',
        sanitizedPreview: 'Sign in to Factory Droid or choose a Factory Droid account.',
        failureCause: { ...failureCause, providerErrorMessage: 'Authentication required:' } });
    const spawn = { type: 'error', code: 'spawn_failed', retryable: false, launchError: {
        kind: 'launch_error', code: 'provider_endpoint_auth_required',
        message: 'Agent native Session construction failed: -32000', failureCause,
    } } as const;
    const run = { code: 'execution_run_failed', runtimeIssueV1 };
    const recovery = t('session.agentAuthRequired.message', { agent: 'Factory Droid' });
    expect([
        resolveSessionSpawnNewResultFailureMessage(spawn, undefined, 'details', undefined, 'droid'),
        presentExecutionRunFailure(run)?.message,
        presentExecutionRunFailureSummary(run).summary,
    ]).toEqual([recovery, recovery, recovery]);
});

it.each(['details', 'unknown-only'] as const)('shows which Agent CLI version a Session needs (%s)', async (placement) => {
    await useLanguage('en');
    const code = 'agent_cli_update_required';
    const reason = 'Happier needs FX 0.0.17 or newer. Run fx upgrade on this computer, then try again.';
    const result = resolveSessionSpawnNewResultFailureMessage({
        type: 'error', code: 'spawn_failed', retryable: false, launchError: {
            kind: 'launch_error', code, message: 'Session launch failed',
            failureCause: { code, phase: 'client_start', failureReason: 'unknown', providerErrorMessage: reason },
        },
    }, undefined, placement);
    expect(result).toBe(reason);
});

it.each(['details', 'unknown-only'] as const)('shows the actionable missing program refusal on Session start (%s)', async (placement) => {
    await useLanguage('en');
    const code = 'agent_startup_transport_failed';
    const unavailable = 'plugin_exec_system_tool_unavailable';
    const reason = 'The program this Agent needs was not found on this computer. Install it, then try again.';
    const result = resolveSessionSpawnNewResultFailureMessage({
        type: 'error', code: 'spawn_failed', retryable: false, launchError: {
            kind: 'launch_error', code, message: 'Session launch failed',
            failureCause: {
                code, phase: 'client_start', failureReason: 'unknown',
                providerErrorCode: unavailable, providerErrorMessage: reason,
                actionCause: { phase: 'dispatch', errorClass: 'Error', errorCode: unavailable, httpStatus: null },
            },
        },
    }, undefined, placement);
    expect(result).toBe(reason);
});

it('continues after a whole sentence with what the Agent printed, without a colon after its full stop', async () => {
    await useLanguage('en');
    const code = 'agent_startup_failed';
    const result = resolveSessionSpawnNewResultFailureMessage({
        type: 'error', code: 'spawn_failed', retryable: false, launchError: {
            kind: 'launch_error', code, message: 'Session launch failed',
            failureCause: { code, phase: 'client_start', failureReason: 'unknown', providerErrorMessage: 'x Error\n  No transport' },
        },
    }, undefined, 'details');
    expect(result).toBe(`${t('session.startFailure.cause.agent_startup_failed')} x Error\n  No transport`);
});

it('says in a Session, a Run and a start that the Agent closed while starting, with its exit code when known', async () => {
    const code = 'agent_startup_transport_failed';
    const closed = (facts: object) => issue({ code, source: 'agent_session_error', failureCause: {
        phase: 'client_start', code, failureReason: 'unclassified_provider_error', ...facts } });
    const note = 'ACP connection closed (process exit: Exit code: 23)';
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const copy = t('session.startFailure.agentClosedWhileStarting', { exitCode: 23 });
        expect(copy, language).toContain('23');
        for (const facts of [{ providerErrorCode: 23 }, { providerErrorCode: 23, providerErrorMessage: note }]) {
            const failed = closed(facts);
            expect(presentSessionStartupFailureCause(code, failed), language).toBe(copy);
            expect(presentSessionRuntimeIssue(failed).summary, language).toBe(copy);
            expect(presentExecutionRunFailureSummary({ code, runtimeIssueV1: failed }).summary, language).toBe(copy);
            expect(resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: false, launchError: {
                kind: 'launch_error', code, message: 'Agent startup transport failed', failureCause: failed.failureCause,
            } }, undefined, 'details'), language).toBe(copy);
        }
        const printed = closed({ providerErrorCode: 23,
            providerErrorMessage: 'ACP connection closed (process exit: Exit code: 23; recent stderr: unknown flag --acp (see help); stderr artifact: /tmp/a.log)' });
        expect(presentSessionStartupFailureCause(code, printed), language).toBe(`${copy}\n\nunknown flag --acp (see help)`);
        const unknown = t('session.startFailure.agentClosedWhileStarting', {});
        expect(unknown, language).not.toMatch(/undefined|\d/u);
        expect(presentSessionStartupFailureCause(code, closed({})), language).toBe(unknown);
        expect(presentSessionStartupFailureCause(code, closed({ providerErrorCode: 'SIGKILL' })), language)
            .toBe(t('session.startFailure.agentProcessStopped'));
        expect(presentSessionStartupFailureCause(code), language).toBe(unknown);
    }
});

it('does not blame the Agent when the computer could not read its Home during the start', async () => {
    await useLanguage('en');
    const code = 'agent_startup_transport_failed';
    expect(presentSessionStartupFailureCause(code, issue({ code, source: 'agent_session_error', failureCause: {
        phase: 'client_start', code, failureReason: 'unknown', retryable: true,
        actionCause: { phase: 'session.home.read', errorClass: 'Error', errorCode: 'ECONNRESET', httpStatus: null },
    } }))).toBe(t('workflows.readState.storageBody'));
});

it('shows the native process reason when an Agent exits during startup', async () => {
    await useLanguage('en');
    const code = 'agent_startup_transport_failed';
    const reason = 'Could not load [REDACTED_PATH]: unclosed array';
    const failed = issue({ code, source: 'agent_session_error', failureCause: {
        phase: 'client_start', code, failureReason: 'unknown', providerErrorMessage: reason,
    } });
    expect(presentSessionStartupFailureCause(code, failed)).toBe(reason);
    expect(presentExecutionRunFailureSummary({ code, runtimeIssueV1: failed }).summary).toBe(reason);
});

it('shows a background Run its known start refusal, and the closed line only without one', async () => {
    await useLanguage('en');
    const reason = 'Your plan does not include this model.';
    const refused = issue({ code: 'provider_request_rejected', source: 'agent_session_error', inputRejected: true,
        sanitizedPreview: 'This message was not accepted. Change it, then send again.' });
    const { inputRejected: _refused, ...known } = refused;
    const started = { ...known, sanitizedPreview: 'Provider session failed', failureCause: { phase: 'thread_open' as const,
        code: 'agent_startup_rpc_rejected' as const, failureReason: 'unclassified_provider_error' as const, providerErrorCode: -32000,
        providerErrorMessage: `${reason} Bearer fake-vendor-secret-token` } };
    const run = { code: 'provider_request_rejected', runtimeIssueV1: started };
    for (const shown of [presentExecutionRunFailure(run)?.message, presentExecutionRunFailureSummary(run).summary]) {
        expect(shown).toContain(reason);
        expect(shown).not.toContain('fake-vendor-secret-token');
    }
    expect(presentExecutionRunFailureSummary({ code: refused.code, runtimeIssueV1: refused }).summary)
        .toBe(t('session.runtimeFailure.inputRejected'));
    const explained = { ...refused, failureCause: { phase: 'turn_start' as const, code: 'provider_request_rejected' as const,
        failureReason: 'unclassified_provider_error' as const, providerErrorMessage: reason } };
    expect(presentExecutionRunFailureSummary({ code: refused.code, runtimeIssueV1: explained }).summary)
        .toBe(`${t('session.runtimeFailure.inputRejected')} ${reason}`);
});

it('shows the Agent’s own reason for a failed Run turn instead of a line that only says it failed', async () => {
    await useLanguage('en');
    const reason = 'test/model does not support tools';
    const failed = issue({ code: 'acp_turn_failed', source: 'agent_session_error', sanitizedPreview: 'Provider session failed' });
    const failureCause = { phase: 'turn' as const, failureReason: 'unclassified_provider_error' as const, providerErrorMessage: reason };
    const run = { code: 'acp_turn_failed', runtimeIssueV1: { ...failed, failureCause } };
    for (const runtimeIssueV1 of [run.runtimeIssueV1, { ...failed, failureCause: { ...failureCause, httpStatus: 403 } }]) {
        expect(presentExecutionRunFailure({ ...run, runtimeIssueV1 })?.message).toBe(reason);
        expect(presentExecutionRunFailureSummary({ ...run, runtimeIssueV1 }).summary).toBe(reason);
    }
    const { providerErrorMessage: _reason, ...unexplained } = failureCause;
    expect(presentExecutionRunFailureSummary({ ...run, runtimeIssueV1: { ...failed, failureCause: unexplained } }).summary)
        .toBe(t('errors.agentStoppedWithError'));
});

it.each([
    { source: 'agent_process_exit', code: 'agent_process_exit', agentId: 'opencode', sanitizedPreview: 'Provider process exited' },
    { source: 'agent_process_exit', code: 'pi_rpc_unexpected_exit', agentId: 'pi', sanitizedPreview: 'The agent stopped with an error.' },
    { source: 'agent_process_exit_after_switch', code: 'agent_process_exit_after_switch', sanitizedPreview: 'Provider process exited' },
] as const)('says in the Run and the Session that the program of the Agent ended: $code', async (failure) => {
    await useLanguage('en');
    const runtimeIssueV1 = issue(failure);
    const agent = 'agentId' in failure && failure.agentId ? { opencode: 'OpenCode', pi: 'Pi' }[failure.agentId] : 'The agent';
    const sentence = `${agent}’s program ended unexpectedly, so its answer may be incomplete. Try again.`;
    const historyRow = (text: string, native = false) => resolveTranscriptMessageDisplayText({
        kind: 'agent-text', id: 'm1', localId: null, createdAt: 1, text,
        meta: { source: 'runtime', runtimeIssueV1, ...(native ? { runtimeIssueHasNativeReason: true } : {}) },
    }, { ownerAccountId: undefined }).text;
    expect(historyRow(failure.sanitizedPreview)).toBe(sentence);
    const runError = { code: failure.code, runtimeIssueV1 };
    expect(presentExecutionRunFailure(runError)?.message).toBe(sentence);
    expect(presentExecutionRunFailureSummary(runError).summary).toBe(sentence);
    // The reason that the Agent gave itself says more.
    const reason = 'Out of memory while reading the repository.';
    expect(historyRow(reason, true)).toBe(reason);
    expect(presentExecutionRunFailure({ ...runError, runtimeIssueV1: { ...runtimeIssueV1,
        failureCause: { phase: 'turn', failureReason: 'unknown', providerErrorMessage: reason } } })?.message).toBe(reason);
    // Before the Agent has started there is no answer that could be incomplete.
    expect(presentSessionRuntimeIssue({ ...runtimeIssueV1,
        failureCause: { phase: 'client_start', failureReason: 'unknown' } }).summary).not.toBe(sentence);
});

it.each([
    { source: 'agent_session_error', code: 'codex_app_server_unexpected_exit', sanitizedPreview: 'Provider session failed',
        failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', retryable: false } },
] as const)('shows the same Agent stop sentence in the Run and Session for $code', async (failure) => {
    await useLanguage('en');
    const runtimeIssueV1 = issue(failure);
    const runError = { code: failure.code, runtimeIssueV1 };
    const sessionText = resolveTranscriptMessageDisplayText({
        kind: 'agent-text', id: 'm1', localId: null, createdAt: 1, text: failure.sanitizedPreview,
        meta: { source: 'runtime', runtimeIssueV1 },
    }, { ownerAccountId: undefined }).text;

    expect(sessionText).toBe(t('errors.agentStoppedWithError'));
    expect(presentExecutionRunFailure(runError)?.message).toBe(sessionText);
    expect(presentExecutionRunFailureSummary(runError).summary).toBe(sessionText);
});

it('keeps the Codex startup diagnostic behind Details in saved Session history', async () => {
    await useLanguage('en');
    const diagnostic = 'Failed to initialize session: [REDACTED] MCP servers failed to initialize: reports: Internal server error';
    const runtimeIssue = issue({
        agentId: 'codex', code: 'agent_startup_rpc_rejected', source: 'agent_session_error',
        failureCause: {
            phase: 'thread_open', failureReason: 'unknown', providerErrorCode: -32603,
            actionCause: {
                phase: 'codex.required_mcp_server_startup', errorClass: 'JsonRpcApplicationError',
                errorCode: null, httpStatus: null, nativeErrorReason: 'reports',
            },
        },
    });
    const presented = resolveTranscriptMessageDisplayText({
        kind: 'agent-text', id: 'm1', localId: null, createdAt: 1, text: diagnostic,
        meta: { source: 'runtime', runtimeIssueV1: runtimeIssue, runtimeIssueHasNativeReason: true },
    }, { ownerAccountId: undefined });
    expect(presented.text).toBe("Codex couldn't connect to the reports tool server, so it didn't start. Try again.");
    expect(presentSessionRuntimeIssue(runtimeIssue, { failureText: diagnostic }).technicalLines)
        .toEqual(expect.arrayContaining([expect.objectContaining({ key: 'output', value: diagnostic })]));
});

it('distinguishes one unreadable plugin from a failed Home list in a Session start', async () => {
    await useLanguage('en');
    const code = 'plugin_account_census_failed';
    const actionCause = { phase: 'plugins.account_census', errorClass: 'Error', errorCode: null, httpStatus: 200 } as const;
    const spawn = { type: 'error', code: 'spawn_failed', retryable: false, launchError: {
        kind: 'launch_error', code, message: 'A downstream launch explanation',
        failureCause: { phase: 'client_start', failureReason: 'unknown', actionCause },
    } } as const;
    expect(resolveSessionSpawnNewResultFailureMessage(spawn, undefined, 'unknown-only'))
        .toBe("Your Home answered, but this computer couldn't read what it says about this plugin. Update Happier on this computer, then try again.");
    expect(presentSessionStartupFailureCause(code, undefined, {
        ...spawn.launchError.failureCause, actionCause: { ...actionCause, httpStatus: 503 },
    })).toBe(`${t('settingsProviders.status.sourceUnavailable')}. ${t('errors.tryAgain')}.`);
});

it('says that the organization blocks the Agent of a refused start', () => {
    expect(presentSessionStartupFailureCause('organization_policy_plugin_blocked')).toBe(t('organizationPolicy.pluginBlocked'));
});

it('explains the settled Run’s typed Team credential policy refusal', async () => {
    await useLanguage('en');
    const error: ExecutionRunError = {
        code: 'session_team_credential_binding_rejected',
        details: { reason: 'team_context_required' },
    };

    expect(presentExecutionRunFailureSummary(error).summary).toMatch(/Team work only.*choose another model/i);
    expect(presentExecutionRunFailureSummary({ ...error, runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1, source: 'dependency_failure', code: 'unknown',
    } }).summary).toBe(presentExecutionRunFailureSummary(error).summary);
    expect(presentExecutionRunFailureSummary({ code: 'resource_forbidden', details: error.details }).summary)
        .toBe(presentExecutionRunFailureSummary({ code: 'resource_forbidden' }).summary);
});

it.each([
    ['agent_isolation_unavailable', /isolation/i],
    ['ACP_CATALOG_UNAVAILABLE', /couldn’t load.*agent catalog/i],
] as const)('explains reviewer startup refusal %s in the Run and reviewer presenters', async (code, explanation) => {
    await useLanguage('en');
    expect(presentSessionStartupFailureCause(code)).toMatch(explanation);
    expect(presentExecutionRunFailureSummary({ code }).summary).toMatch(explanation);
});

it('uses the localized Team limit when a shared pool refuses a Session start', async () => {
    await useLanguage('en');
    const code = 'team_credential_usage_limit';
    expect(presentSessionStartupFailureCause(code)).toBe(t('teams.credentials.limits.reached'));
    expect(presentSessionStartupFailureCause('spawn_failed', undefined, {
        code, phase: 'authentication', failureReason: 'unknown',
    })).toBe(t('teams.credentials.limits.reached'));
});

it('names the Agent somebody set up themselves that the Run’s computer doesn’t have', async () => {
    const error = { code: 'own_agent_unavailable_on_machine' };
    const summaries = new Set<string>();
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const { summary } = presentExecutionRunFailureSummary(error, 'My Agent');
        expect(summary).toContain('My Agent');
        expect(presentExecutionRunFailure(error, 'My Agent')?.message).toBe(summary);
        // The Run's card in the conversation knows only the id the Agent was saved under.
        expect(presentExecutionRunResultFailure({ status: 'failed', backendId: 'my-agent', error })).toContain('my-agent');
        summaries.add(summary);
        // A Workflow step keeps the code and the raw message only.
        const step = describeKnownWorkflowRunFailure(error.code)?.message;
        expect(step).toBeTruthy();
        expect(step).not.toContain(error.code);
    }
    expect(summaries.size).toBe(SUPPORTED_LANGUAGE_CODES.length);
});

it('shows why a Run workspace write was refused', () => {
    const error = {
        code: 'execution_run_tool_refused',
        refusedTool: { name: 'writeTextFile', readOnly: false, reasonCode: 'workspace_write_denied' },
    };
    expect(presentExecutionRunFailureSummary(error).summary).toContain('workspace_write_denied');
    expect(presentExecutionRunFailure(error)?.message).toContain('writeTextFile');
});

it('explains unavailable tool approval in Run details and summaries in every language', async () => {
    const reasonCode = 'execution_run_interaction_unavailable';
    try {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            for (const code of [reasonCode, 'execution_run_tool_refused']) {
                const error = { code, refusedTool: { name: 'Bash', readOnly: false, reasonCode } };
                for (const message of [presentExecutionRunFailure(error)?.message, presentExecutionRunFailureSummary(error).summary]) {
                    expect(message).toContain('Bash');
                    expect(message).not.toContain(reasonCode);
                    if (language === 'en') expect(message).toContain('Nobody could be asked to approve it.');
                }
            }
        }
    } finally {
        await useLanguage('en');
    }
});

it('names the refused tool of a Run that ended there, and says so without the name where only the code is known', async () => {
    const error = { code: 'execution_run_tool_refused', refusedTool: { name: 'Write', readOnly: true } };
    const summaries = new Set<string>();
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const { summary } = presentExecutionRunFailureSummary(error);
        expect(summary).toContain('Write');
        expect(presentExecutionRunFailure({ ...error, refusedTool: { name: 'Write', readOnly: false } })?.message).not.toBe(summary);
        summaries.add(summary);
        // A Workflow step keeps the code and the raw message only.
        const step = describeKnownWorkflowRunFailure(error.code)?.message;
        expect(step).toBeTruthy();
        expect(step).not.toContain(error.code);
    }
    expect(summaries.size).toBe(SUPPORTED_LANGUAGE_CODES.length);
    await useLanguage('en');
    expect(presentExecutionRunFailureSummary(error).summary).toMatch(/read-only.*Write.*refused/i);
});

it.each([
    ['execution_run_target_unavailable', /Machine/], ['execution_run_protocol_unsupported', /Machine/], ['invalid_output', /answer/],
    ['execution_run_contribution_snapshot_unavailable', /stop the session.*send a message/],
    ['execution_run_connected_service_generation_refresh_required', /connected account changed.*nothing was started.*start it again/i],
    ['execution_run_host_lost', /service stopped or was updated.*output may be partial\.$/i],
    ['provider_inactivity_timeout', /agent stopped responding.*try again/i],
    ['claude_sdk_stream_error', /agent stopped with an error/i],
    ['execution_run_budget_exceeded', /used.*budget.*start a new run/i],
    ['execution_run_output_limit_exceeded', /output limit.*shorter answer/i],
    ['execution_run_provider_state_missing', /saved conversation.*start a new run/i],
] as const)(
    'says why a Run failed (%s) in words, keeping the code out of the line', async (code, words) => {
    for (const language of SUPPORTED_LANGUAGE_CODES) {
        await useLanguage(language);
        const { summary } = presentExecutionRunFailureSummary({ code });
        expect(summary).not.toContain(code);
        expect(summary).not.toBe(t('runs.runDetails.failedWithoutCause'));
    }
    await useLanguage('en');
    expect(presentExecutionRunFailureSummary({ code }).summary).toMatch(words);
});

const ENGLISH_PREVIEW = SESSION_PREPARATION_FAILURE_PREVIEWS[KNOWN_CODE];
const CLOSED_CODES = [
    'SOURCE_RUNTIME_RELOAD_REQUIRED',
    ...Object.keys(SESSION_PREPARATION_FAILURE_PREVIEWS),
    ...ProviderBrokerAdmissionFailureCodeV1Schema.options,
    ...Object.keys(AGENT_STARTUP_FAILURE_PREVIEWS),
    ...Object.keys(REQUESTER_SESSION_RUNTIME_REFUSAL_PREVIEWS),
];

function issue(overrides: Partial<SessionRuntimeIssueV1>): SessionRuntimeIssueV1 {
    return {
        v: 1,
        scope: 'primary_session',
        status: 'failed',
        code: KNOWN_CODE,
        source: 'dependency_failure',
        occurredAt: 1_700_000_000_000,
        sanitizedPreview: ENGLISH_PREVIEW,
        ...overrides,
    };
}

async function useLanguage(language: string): Promise<void> {
    await preloadTranslations(language as never);
    setPreferredLanguageFromSettings(language);
}

describe('describeSessionLastTurnFailure', () => {
    it('names the cause in words when it is known, and never the raw output', () => {
        const issue = { v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1 } as const;
        expect(describeSessionLastTurnFailure({ ...issue, code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: 'claude' }))
            .toBe('Last turn failed: Claude isn’t signed in');
        expect(describeSessionLastTurnFailure({ ...issue, code: 'agent_session_error', sanitizedPreview: 'Error: ENOENT /tmp/x' }))
            .toBe('Last turn failed');
        expect(describeSessionLastTurnFailure(null)).toBe('Last turn failed');
    });
});

describe('model recovery', () => {
    it('localizes a rejected turn model in Sessions and Runs and keeps the Provider output in details', async () => {
        const providerErrorMessage = 'Selected model is missing from this provider. See its catalog.';
        const refused = issue({ code: 'opencode_provider_session_error', source: 'agent_session_error',
            failureCause: { phase: 'turn', failureReason: 'model_selection_invalid', httpStatus: 400, providerErrorMessage } });
        try {
            for (const language of SUPPORTED_LANGUAGE_CODES) {
                await useLanguage(language);
                const sentence = t('session.startFailure.modelUnavailable');
                const presented = presentSessionRuntimeIssue(refused);
                expect(presented).toMatchObject({
                    message: sentence, summary: sentence, transcriptSummary: sentence,
                    recoveryAction: 'choose_model', unexplained: false,
                });
                expect(presented.technicalLines).toContainEqual(expect.objectContaining({ key: 'output', value: providerErrorMessage }));
                expect(presentExecutionRunFailure({ code: 'execution_run_failed', runtimeIssueV1: refused })?.message).toBe(sentence);
            }
        } finally {
            await useLanguage('en');
        }
    });

    it.each([
        { code: 'provider_model_not_found' },
        { code: 'codex_app_server_turn_failed', usageLimit: { v: 1 as const, quotaScope: 'model' as const, limitCategory: 'plan_invalid' as const, recoverability: 'manual' as const, resetAtMs: null, retryAfterMs: null } },
        { code: 'team_credential', source: 'team_credential' as const, teamCredential: { v: 1 as const, resourceId: 'removed', reasonCode: 'access_removed' as const } },
    ])('offers the model picker for $code', shape => {
        expect(presentSessionRuntimeIssue({ v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 1000, ...shape }).recoveryAction).toBe('choose_model');
    });
    it.each([
        { code: 'provider_model_not_found' },
        { code: 'opencode_provider_session_error', failureCause: { phase: 'turn' as const, failureReason: 'unknown' as const, providerErrorCode: 'model_not_found' } },
        { code: 'codex_app_server_turn_failed', usageLimit: { v: 1 as const, quotaScope: 'model' as const, limitCategory: 'plan_invalid' as const, recoverability: 'manual' as const, resetAtMs: null, retryAfterMs: null } },
    ])('gives $code a cause-only model sentence in every locale', async shape => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const presented = presentSessionRuntimeIssue(issue(shape));
            expect(presented.summary).toBe(t('session.startFailure.modelUnavailable'));
            expect(presented.unexplained).toBe(false);
        }
        await useLanguage('en');
    });
    it('says in every locale that the Provider lacks the model when a refused start proves it', async () => {
        const code = 'provider_compatibility_unverified';
        const failureCause = { phase: 'client_start', failureReason: 'unknown', actionCause: {
            phase: 'providers.model_list', errorCode: 'provider_model_not_found', errorClass: 'Error', httpStatus: null } } as const;
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            expect(presentSessionStartupFailureCause(code, undefined, failureCause))
                .toBe(`${t('settingsProviders.errors.modelNotFoundTitle')}\n${t('settingsProviders.errors.modelNotFoundDescription')}`);
            expect(t('settingsProviders.errors.modelNotFoundTitle')).not.toBe(t('settingsProviders.errors.notFoundTitle'));
            expect(presentSessionStartupFailureCause(code)).toContain(t('settingsProvidersCollection.machineOutdatedTitle'));
        }
        await useLanguage('en');
    });
    it('retains a distinct cause code but omits one already shown as Error', () => {
        const same = presentSessionRuntimeIssue(issue({ failureCause: { code: KNOWN_CODE, phase: 'turn', failureReason: 'unknown' } }));
        expect(same.technicalLines.filter(line => line.value === KNOWN_CODE)).toHaveLength(1);
        const distinct = presentSessionRuntimeIssue(issue({ failureCause: { code: 'native_cause', phase: 'turn', failureReason: 'unknown' } }));
        expect(distinct.technicalLines).toContainEqual(expect.objectContaining({ value: 'native_cause' }));
    });
    it('presents a numeric provider error code as technical text', () => {
        const presented = presentSessionRuntimeIssue(issue({ failureCause: { phase: 'turn', failureReason: 'rate_limit', providerErrorCode: 429 } }));
        expect(presented.technicalLines).toContainEqual(expect.objectContaining({ key: 'provider-code', value: '429' }));
        expect(presented.technicalLines).not.toContainEqual(expect.objectContaining({ label: t('approvals.failureTechnicalLabels.httpStatus') }));
    });
    it('shows the carried HTTP status separately from the Provider code in model transition details', () => {
        const presented = presentSessionRuntimeIssue(issue({
            code: formatSessionModelTransitionFailureCode('apply_failed'),
            source: 'agent_session_error',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: 'invalid_api_key', httpStatus: 401 },
        }));
        expect(presented.technicalLines).toEqual(expect.arrayContaining([
            expect.objectContaining({ label: t('approvals.failureTechnicalLabels.providerCode'), value: 'invalid_api_key' }),
            expect.objectContaining({ label: t('approvals.failureTechnicalLabels.httpStatus'), value: '401' }),
        ]));
        expect(presented.details?.split('\n')).toContain('401');
    });
    it('offers the same model recovery for startup reconciliation', () => {
        expect(presentSessionRuntimeIssue(issue({ code: 'agent_startup_model_reconciliation_failed',
            failureCause: { phase: 'client_start', failureReason: 'model_selection_required' } })).recoveryAction).toBe('choose_model');
    });
    it('does not turn an account plan refusal into a model repair', () => {
        expect(presentSessionRuntimeIssue({ v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', code: 'codex_app_server_turn_failed', occurredAt: 1000, usageLimit: { v: 1, quotaScope: 'account', limitCategory: 'plan_invalid', recoverability: 'manual', resetAtMs: null, retryAfterMs: null } }).recoveryAction).toBeNull();
    });
});

describe('closed startup-failure recovery copy', () => {
    it('only gives a retry time after the present minute for a startup quota reset', async () => {
        await useLanguage('en');
        const now = Math.floor(Date.now() / 60_000) * 60_000 + 100;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
        try {
            const failure = { code: 'usage_limit', phase: 'client_start', failureReason: 'usage_limit' } as const;
            const title = t('session.usageLimitRecovery.banner.title');
            for (const resetAtMs of [now - 60_000, now + 1_000]) {
                expect(presentSessionStartupFailureCause(failure.code, undefined, { ...failure, resetAtMs })).toBe(title);
            }
            expect(presentSessionStartupFailureCause(failure.code, undefined, { ...failure, resetAtMs: now + 60 * 60_000 }))
                .toContain('Try again after');
        } finally {
            clock.mockRestore();
        }
    });
    it('retains the captured OpenCode turn cause and redacts its diagnostic text in both details projections', () => {
        // QUEUE-REPLAY-14-1203/row19-signed-history-28d.jsonl: accepted input, provider 404.
        const presented = presentSessionRuntimeIssue(issue({ code: 'opencode_provider_session_error',
            source: 'agent_session_error', sanitizedPreview: 'Authorization: Bearer private-provider-token',
            failureCause: { phase: 'turn', failureReason: 'unknown', providerErrorCode: 'model_not_found' } }));
        expect(presented.details).toContain('opencode_provider_session_error');
        expect(presented.details).toContain('model_not_found');
        expect(presented.details).toContain('turn');
        expect(presented.technicalLines).toContainEqual(expect.objectContaining({ key: 'phase', value: 'turn' }));
        expect(presented.details).not.toContain('private-provider-token');
        expect(JSON.stringify(presented.technicalLines)).not.toContain('private-provider-token');
    });
    it('explains withdrawn Team model access on a retained runtime issue', async () => {
        await useLanguage('en');
        const code = 'session_team_credential_binding_rejected';
        const presented = presentSessionRuntimeIssue(issue({
            code,
            sanitizedPreview: undefined,
            source: 'team_credential',
            failureCause: { code, phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: 'access_removed' },
        }));
        expect(presented.summary).toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
    });
    it('explains an archived Team credential from the signed history reasonCode without a binding projection', () => {
        // TURN-CAUSE-LIVE-1204/pi-archive-source-ready-28d-cont3.log:39.
        const archived = issue({ code: 'team_credential', source: 'team_credential',
            teamCredential: { v: 1, resourceId: 'archived-resource', reasonCode: 'access_removed' },
            failureCause: { phase: 'turn', failureReason: 'unknown', providerErrorCode: 'access_removed' } });
        expect(presentSessionRuntimeIssue(archived).summary).toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
    });

    it('shows the requester the conflicting effort sets on a refused Team Session start', () => {
        const code = 'reasoning_effort_not_allowed';
        const failureCause = { phase: 'authentication' as const, failureReason: 'unknown' as const, code,
            actionCause: { phase: 'providers.team_credential.binding', errorClass: 'Error' as const,
                errorCode: code, httpStatus: 403,
                reasoningEffort: { allowedValues: ['minimal'], runnableValues: ['low', 'medium', 'high'] } },
        };
        const message = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: '', failureCause },
        });
        expect(message).toContain('this Agent can run Low, Medium, High');
        expect(message).toContain('allows only Minimal effort');
    });

    it.each(Object.keys(AGENT_STARTUP_FAILURE_PREVIEWS).filter(code =>
        code.startsWith('plugin_exec_') || code.startsWith('native_adapter_') || code === 'cloud_target_not_found',
    ))('localizes %s without exposing its diagnostic code', async code => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const message = presentSessionStartupFailureCause(code);
            expect(message, `${language}:${code}`).toBeTruthy();
            expect(message).not.toContain('session.startFailure.cause.');
            expect(message).not.toContain(code);
        }
    });
    it.each(Object.keys(REQUESTER_SESSION_RUNTIME_REFUSAL_PREVIEWS))('explains %s through Resume and retained Session status', async code => {
        await useLanguage('en');
        const message = presentSessionStartupFailureCause(code);
        expect(message).toBeTruthy();
        expect(message).not.toContain(code);
        expect(resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code, message: 'PRIVATE_CUSTODY_BODY' } })).toContain(message);
        expect(presentSessionRuntimeIssue(issue({ code, sanitizedPreview: undefined })).message).toBe(message);
    });
    it('says a refused model change as "Couldn\'t switch models" with its cause and next step, never as a start failure', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const messages = SESSION_MODEL_TRANSITION_FAILURE_STATUSES.map((status) => {
                const code = formatSessionModelTransitionFailureCode(status);
                // The Session started and replied before the switch was refused (QA-MATRIX CONT4 CP1).
                const refused = issue({ code, sanitizedPreview: 'Native refusal: native_code; service=peer' });
                const presented = presentSessionRuntimeIssue(refused);
                expect(presented.summary, `${language}:${status}`).toBe(t('session.modelTransitionFailure.title'));
                expect(presented.message, `${language}:${status}`).toContain(t(`session.modelTransitionFailure.cause.${status}`));
                expect(presented.message).not.toContain(status);
                expect(presented.details).toContain('Native refusal');
                expect(presentSessionStartupFailureCause(code)).toBeNull();
                expect(resolveSessionStartFailureNotice({ issue: refused, sessionActive: false })).toBeNull();
                return presented.message;
            });
            expect(new Set(messages).size, language).toBe(messages.length);
        }
        expect(presentSessionRuntimeIssue(issue({ code: 'session_model_transition_owner_unproven' })).summary)
            .not.toBe(t('session.modelTransitionFailure.title'));
    });
    it.each([
        ['agent_own_model_unavailable', 'apply_failed'],
        ['agent_conversation_stays_with_provider', 'unsupported'],
    ] as const)('says %s in its own words, for a refused switch, a Run and a start', async (causeCode, status) => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const cause = t(`session.startFailure.cause.${causeCode}`);
            const refused = issue({ code: formatSessionModelTransitionFailureCode(status), source: 'agent_session_error',
                failureCause: { phase: 'turn_start', failureReason: 'unknown', code: causeCode } });
            expect(presentSessionRuntimeIssue(refused).message, language).toContain(cause);
            expect(presentSessionRuntimeIssue(refused).message, language).not.toContain(t(`session.modelTransitionFailure.cause.${status}`));
            expect(presentSessionRuntimeIssue(refused, { sessionRestart: 'unavailable' }).message, language).toBe(cause);
            expect(presentSessionStartupFailureCause(causeCode), language).toBe(cause);
        }
    });
    it('shows the Home binding refusal on a blocked model switch', () => {
        const reason = 'resource_changed';
        const refused = issue({ code: formatSessionModelTransitionFailureCode('apply_failed'), source: 'agent_session_error',
            failureCause: { phase: 'turn_start', failureReason: 'permission_denied',
                code: 'session_team_credential_binding_rejected', providerErrorCode: reason } });
        const presented = presentSessionRuntimeIssue(refused);
        expect(presented.message).toContain(t('session.startFailure.teamCredentialBinding.resource_changed'));
    });

    it('says that a switch to a shared model waits for the computer of the person who shared it', () => {
        const code = 'plugin_connected_account_direct_material_preparing';
        const refused = issue({ code: formatSessionModelTransitionFailureCode('apply_failed'), source: 'agent_session_error',
            failureCause: { phase: 'turn_start', failureReason: 'unknown', code, actionCause: {
                phase: 'providers.team_credential.readiness', errorClass: 'Error', errorCode: code, httpStatus: null } } });
        const waiting = t('session.startFailure.teamCredentialBinding.sharedSignInWaiting');
        expect(presentSessionRuntimeIssue(refused).message).toContain(waiting);
        expect(presentSessionActivationFailure(undefined, refused)).toEqual({ message: waiting, recovery: 'choose_model' });
    });

    it('names an unavailable model on the failed turn and offers model selection for queued input', () => {
        const refused = issue({
            code: formatSessionModelTransitionFailureCode('apply_failed'),
            source: 'agent_session_error',
            failureCause: { phase: 'turn_start', failureReason: 'model_selection_invalid', code: 'provider_model_not_found' },
        });
        expect(presentSessionRuntimeIssue(refused).message).toContain(t('session.startFailure.modelUnavailable'));
        expect(presentSessionActivationFailure(undefined, refused)).toEqual({
            message: t('session.startFailure.modelUnavailable'), recovery: 'choose_model',
        });
    });

    it('explains a deleted pool and offers model selection when a model change is blocked', () => {
        const status = 'unsupported';
        const code = 'connected_service_auth_group_authority_group_missing';
        const failureCause = { code, phase: 'turn_start', failureReason: 'unknown' } as const;
        const refused = issue({ code: formatSessionModelTransitionFailureCode(status), source: 'agent_session_error', failureCause });
        const message = t('session.startFailure.cause.connected_service_auth_group_authority_group_missing');

        expect(presentSessionActivationFailure(undefined, refused)).toEqual({ message, recovery: 'choose_model' });
        const activeSelection = { agentTargetKey: 'agent:happier.agent.fixture/fixture', providerConnectionId: null, modelId: 'own-model' };
        expect(resolveActionExecutionErrorMessage({
            code: status,
            details: { ok: false, status, activeSelection, requestedSelection: { ...activeSelection, modelId: 'requested-model' }, failureCause },
        }, 'Unknown failure')).toBe(message);
    });

    it('says to retry when the Session machine returns after a model-change failure', async () => {
        await useLanguage('en');
        const status = 'apply_failed';
        const code = formatSessionModelTransitionFailureCode(status);
        const failureCause = { code: KNOWN_CODE, phase: 'turn_start', failureReason: 'unknown',
            actionCause: { phase: 'agent_runtime.daemon_connect', errorCode: 'ECONNREFUSED',
                errorClass: 'Error', httpStatus: null } } as const;
        const refused = issue({ code, source: 'agent_session_error', failureCause });
        const message = t('session.modelTransitionFailure.cause.owner_unavailable');

        expect(presentSessionRuntimeIssue(refused).message).toContain(message);
        expect(presentSessionRuntimeIssue(refused, { sessionRestart: 'unavailable' }).message)
            .toBe(t('session.modelTransitionFailure.withoutRestart.machineUnreachable'));
        expect(presentSessionActivationFailure(undefined, refused)).toEqual({ message, recovery: null });
        const activeSelection = { agentTargetKey: 'agent:happier.agent.fixture/fixture', providerConnectionId: null, modelId: 'own-model' };
        expect(resolveActionExecutionErrorMessage({
            code: status,
            details: { ok: false, status, activeSelection, requestedSelection: { ...activeSelection, modelId: 'requested-model' }, failureCause },
        }, 'Unknown failure')).toBe(message);

        const unproven = issue({ code, source: 'agent_session_error', failureCause: {
            ...failureCause, actionCause: { ...failureCause.actionCause, phase: 'agent_runtime.daemon_response' },
        } });
        expect(presentSessionActivationFailure(undefined, unproven)).toEqual({
            message: t('session.modelTransitionFailure.cause.apply_failed'), recovery: null,
        });
    });

    it('does not offer a restart for an unexplained model change failure', () => {
        const refused = issue({ code: formatSessionModelTransitionFailureCode('apply_failed') });
        const activation = presentSessionActivationFailure(undefined, refused);
        expect(activation.recovery).toBeNull();
        expect(presentSessionRuntimeIssue(refused).message).not.toMatch(/restart/i);
    });

    it('keeps the reason of a refused switch beside the way on when the Team model cannot come back', async () => {
        const code = formatSessionModelTransitionFailureCode('team_account_not_restored');
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const wayOn = t('session.modelTransitionFailure.cause.team_account_not_restored');
            const reasons = [
                [{ phase: 'turn_start', failureReason: 'unknown', code: 'provider_endpoint_unauthorized' }, t(presentProviderError('provider_endpoint_unauthorized').titleKey)],
                [{ phase: 'turn_start', failureReason: 'unknown', httpStatus: 402 }, t('session.runtimeFailure.providerCreditRequired')],
            ] as const;
            for (const [failureCause, reason] of reasons) {
                const refused = issue({ code, source: 'agent_session_error', sanitizedPreview: undefined, failureCause });
                const presented = presentSessionRuntimeIssue(refused);
                expect(presented.message, language).toContain(reason);
                expect(presented.message, language).toContain(wayOn);
                // The row draws the whole message, never the reason alone.
                expect(presented.transcriptSummary, language).toBeNull();
            }
        }
    });
    it('says what happened, with no Session advice, where no Session can be restarted', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            for (const status of SESSION_MODEL_TRANSITION_FAILURE_STATUSES) {
                // The failed reviewer of Review 9aed5b68: refused before its first turn (v1-a-leaf-failure.jsonl).
                const refused = issue({ code: formatSessionModelTransitionFailureCode(status), sanitizedPreview: 'Provider session failed',
                    failureCause: { phase: 'turn_start', failureReason: 'unknown' } });
                const presented = presentSessionRuntimeIssue(refused, { sessionRestart: 'unavailable' });
                expect(presented.summary, `${language}:${status}`).toBeTruthy();
                expect(presented.message, `${language}:${status}`).toBe(presented.summary);
                expect(presented.summary).not.toBe(t('session.modelTransitionFailure.title'));
                // "A newer model choice replaced this one." carries no advice, so it stays the same sentence everywhere.
                if (status !== 'superseded') expect(presented.message, `${language}:${status}`)
                    .not.toContain(t(`session.modelTransitionFailure.cause.${status}`));
                // One finished sentence, like the superseded status it sits beside.
                expect(presented.message, `${language}:${status}`).toMatch(/[.。]$/);
                expect(presented.details).toContain(refused.code);
                // A Run has no Session of its own to restart either.
                expect(presentExecutionRunFailure({ code: 'session_input_failed', runtimeIssueV1: refused })?.message).toBe(presented.message);
            }
        }
        await useLanguage('en');
        for (const status of SESSION_MODEL_TRANSITION_FAILURE_STATUSES) {
            const message = presentSessionRuntimeIssue(issue({ code: formatSessionModelTransitionFailureCode(status) }),
                { sessionRestart: 'unavailable' }).message ?? '';
            expect(message, status).not.toMatch(/restart|session/i);
            // Running it again with a model the Agent can't take fails the same way, so only those ask for another model.
            expect(/choose another model/i.test(message), status).toBe(status === 'unsupported' || status === 'restart_required');
        }
    });
    it('explains a server transaction timeout without startup phase facts in every locale', async () => {
        const code = 'database_transaction_timeout';
        for (const unrelatedCode of ['provider_response_invalid', 'runtime_refusal']) {
            expect(presentSessionStartupFailureCause(unrelatedCode)).toBeNull();
        }
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const message = t('session.startFailure.cause.database_transaction_timeout');
            expect(message, language).not.toContain('session.startFailure.');
            const failure = issue({ code, sanitizedPreview: undefined });
            expect(presentSessionRuntimeIssue(failure).message, language).toBe(message);
            expect(resolveSessionStartFailureNotice({ issue: failure, sessionActive: false })?.message, language).toBe(message);
            const outcome = resolveSessionSpawnNewResultFailureMessage({ type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code, message: 'PRIVATE_LAUNCH_BODY' } });
            expect(outcome, language).toContain(message);
            expect(outcome, language).not.toContain('PRIVATE_LAUNCH_BODY');
        }
    });
    it('asks for a model through both durable status and the launch Action, preserving ordinary reconciliation failures', async () => {
        await useLanguage('en');
        const code = 'agent_startup_model_reconciliation_failed';
        const failure = issue({ code, source: 'agent_session_error',
            failureCause: { code, phase: 'client_start', failureReason: 'model_selection_required', retryable: false } });
        // The cause says why it stopped; "Choose a model" stays the action's label, never repeated as the message.
        expect(t('session.startFailure.modelSelectionRequired')).not.toBe(t('newSession.selectModelTitle'));
        expect(presentSessionRuntimeIssue(failure).message).toBe(t('session.startFailure.modelSelectionRequired'));
        expect(resolveSessionStartFailureNotice({ issue: failure, sessionActive: false }))
            .toMatchObject({ message: t('session.startFailure.modelSelectionRequired'), retryable: false });
        const launch = { type: 'error' as const, code: 'spawn_failed' as const, retryable: false,
            launchError: { kind: 'launch_error' as const, code, message: 'Session launch failed', failureCause: failure.failureCause } };
        expect(resolveSessionSpawnNewResultFailureMessage(launch)).toContain(t('session.startFailure.modelSelectionRequired'));
        const invalid = { ...failure, failureCause: { ...failure.failureCause!, failureReason: 'model_selection_invalid' as const } };
        const invalidMessage = t('session.startFailure.cause.agent_startup_model_reconciliation_failed');
        expect(presentSessionRuntimeIssue(invalid)).toMatchObject({ message: invalidMessage, recoveryAction: 'choose_model' });
        expect(resolveSessionStartFailureNotice({ issue: invalid, sessionActive: false }))
            .toMatchObject({ message: invalidMessage, retryable: false });
        expect(resolveSessionSpawnNewResultFailureMessage({
            ...launch, launchError: { ...launch.launchError, failureCause: invalid.failureCause },
        })).toContain(invalidMessage);
        expect(presentSessionRuntimeIssue({ ...failure, failureCause: { phase: 'client_start', failureReason: 'unknown' } }).message)
            .toBe(invalidMessage);
    });
    it.each([
        ['preparation_pending', undefined, 'triage_account_storage_unavailable', 'settingsProviders.errors.preparationFaultDescription'],
        ['attachment_unavailable', 'composer_attachment_resolution_failed', 'plugin_account_execution_artifact_unavailable',
            'session.runtimeFailure.composerAttachmentPluginUnavailable'],
        ['attachment_unavailable', 'composer_attachment_resolution_failed', 'triage_account_storage_unavailable',
            'session.runtimeFailure.composerAttachmentUnreadable'],
        ['project_source_unavailable', undefined, 'triage_account_storage_unavailable', 'session.startFailure.cause.project_source_unavailable'],
    ] as const)('says what failed and what to do, with its code only in Technical details (%s, %s, %s)', async (code, causeCode, preparationCode, key) => {
        for (const language of ['en', 'de'] as const) {
            await useLanguage(language);
            const failure = issue({ code, sanitizedPreview: 'Provider dependency failed', agentId: 'opencode',
                failureCause: { phase: 'turn_start', failureReason: 'unknown', ...(causeCode ? { code: causeCode } : {}),
                    preparationCause: { code: preparationCode, stage: 'dispatch' } } });
            const presented = presentSessionRuntimeIssue(failure);
            expect(presented).toMatchObject({ message: t(key), summary: t(key) });
            expect(resolveSessionStartFailureNotice({ issue: failure, sessionActive: false })?.message).toBe(t(key));
            expect(resolveTranscriptMessageDisplayText({ kind: 'agent-text', id: 'failure', localId: null, createdAt: 1,
                text: 'OpenCode turn failed: Provider dependency failed',
                meta: { source: 'runtime', runtimeIssueCode: code, runtimeIssueSource: 'dependency_failure', runtimeIssueV1: failure } }, { ownerAccountId: undefined }).text).toBe(t(key));
            expect(presented.technicalLines.map(line => line.value)).toContain(preparationCode);
        }
    });
    it('keeps the preparation request identity in the settled failure\'s Technical details', async () => {
        await useLanguage('en');
        const failure = issue({ code: 'preparation_pending', sanitizedPreview: 'Prompt context could not be prepared.',
            failureCause: { phase: 'turn_start', failureReason: 'unknown', preparationCause: {
                code: 'plugin_action_handler_missing', stage: 'dispatch', requestId: 'preparation-request-132',
            } } });
        expect(presentSessionRuntimeIssue(failure).technicalLines).toContainEqual(
            expect.objectContaining({ key: 'request-id', value: 'preparation-request-132' }));
        expect(resolveSessionStartFailureNotice({ issue: failure, sessionActive: false })?.message).not.toContain('preparation-request-132');
    });
    it('distinguishes missing machine support from an unsupported Agent API without prescribing account sign-in', async () => {
        await useLanguage('en');
        const missingBridge = issue({ code: 'codex_refresh_free_auth_unsupported', agentId: 'codex',
            failureCause: { phase: 'authentication', failureReason: 'unclassified_provider_error', reason: 'refresh_bridge_unavailable' } });
        const unsupportedApi = issue({ ...missingBridge,
            failureCause: { phase: 'authentication', failureReason: 'unclassified_provider_error', reason: 'experimental_api_unavailable' } });
        const bridgeMessage = presentSessionRuntimeIssue(missingBridge).message;
        const apiMessage = presentSessionRuntimeIssue(unsupportedApi).message;
        expect(bridgeMessage).toMatch(/reconnect.*update.*machine/i);
        expect(apiMessage).toMatch(/update.*agent/i);
        expect(apiMessage).not.toBe(bridgeMessage);
        expect(bridgeMessage).not.toMatch(/sign in/i);
        expect(apiMessage).not.toMatch(/sign in/i);
        expect(resolveSessionStartFailureNotice({ issue: missingBridge, sessionActive: false })?.message).toBe(bridgeMessage);
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const localizedBridge = presentSessionRuntimeIssue(missingBridge).message;
            const localizedApi = presentSessionRuntimeIssue(unsupportedApi).message;
            expect(localizedBridge, language).toBeTruthy();
            expect(localizedApi, language).toBeTruthy();
            expect(localizedBridge, language).not.toContain('session.startFailure.');
            expect(localizedApi, language).not.toContain('session.startFailure.');
            expect(localizedBridge, language).not.toBe(localizedApi);
            if (language !== 'en') {
                expect(localizedBridge, language).not.toBe(bridgeMessage);
                expect(localizedApi, language).not.toBe(apiMessage);
            }
        }
    });
    it('uses the existing broker update-required presentation for Action outcomes and retained issues in every locale', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const code = 'update_required';
            const guidance = resourceStateLabel('update_required');
            const outcome = resolveSessionSpawnNewResultFailureMessage({
                type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code, message: 'private broker diagnostic' },
            });
            expect(outcome).toContain(guidance);
            expect(outcome).toContain(code);
            expect(outcome).not.toContain('private broker diagnostic');
            expect(presentSessionRuntimeIssue(issue({ code })).message).toBe(guidance);
        }
    });
    it('presents the isolation owner refusal with localized setup recovery', async () => {
        await useLanguage('de');
        expect(presentSessionRuntimeIssue(issue({ code: 'agent_isolation_unavailable', sanitizedPreview: undefined })).message)
            .toBe(t('errors.agentIsolationUnavailable'));
    });
    it('keeps source-owner reconnect recovery in the Action outcome as well as the retained issue', async () => {
        await useLanguage('en');
        const code = 'connected_service_credential_reconnect_required';
        const outcome = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'private source diagnostic',
                failureCause: { code, phase: 'authentication', failureReason: 'unknown',
                    actionCause: { phase: 'providers.team_credential.binding', errorClass: 'Error', errorCode: code, httpStatus: null } } },
        });
        expect(outcome).toContain(t('teams.credentials.recovery.ownerHandoff'));
        expect(outcome).toContain(code);
        expect(outcome).not.toContain('private source diagnostic');
        expect(presentSessionRuntimeIssue(issue({ code, source: 'team_credential' })).message).toContain(t('teams.credentials.recovery.ownerHandoff'));
        expect(presentSessionRuntimeIssue(issue({ code, teamCredential: { v: 1, resourceId: 'resource-1', reasonCode: code } })).message)
            .toContain(t('teams.credentials.recovery.ownerHandoff'));
    });
    it('asks the person to reconnect their own signed-out account, not somebody who shared one', async () => {
        await useLanguage('en');
        const code = 'connected_service_credential_reconnect_required';
        const { message } = presentSessionRuntimeIssue(issue({ code }));
        expect(message).toContain(t(`connectedServices.diagnostics.body.${code}`));
        expect(message).not.toContain(t('teams.credentials.recovery.ownerHandoff'));
        // A waiting message carries only the code; a shared account's code names the Team.
        expect(presentSessionStartupFailureCause(code)).toBe(t(`connectedServices.diagnostics.body.${code}`));
        expect(presentSessionStartupFailureCause(`team_credential_${code}`)).toContain(t('teams.credentials.recovery.ownerHandoff'));
    });
    it.each(['provider_catalog_unavailable', 'provider_secret_unavailable', 'provider_rpc_response_invalid', 'provider_model_not_found'])(
        'keeps the canonical %s reason and guidance in the Action outcome', async code => {
            await useLanguage('en');
            const message = resolveSessionSpawnNewResultFailureMessage({
                type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code, message: 'private upstream detail' },
            });
            expect(message).toContain(t(presentProviderError(code).descriptionKey));
            expect(message).toContain(code);
            expect(message).not.toContain('spawn_failed');
            expect(message).not.toContain('private upstream detail');
        },
    );
    it('uses the same choose-model guidance for the Action outcome and retained Team issue', async () => {
        await useLanguage('en');
        const code = 'team_credential_model_selection_required';
        const body = presentSessionRuntimeIssue(issue({ code, sanitizedPreview: undefined })).message;
        expect(body).toBeTruthy();
        // An older Machine still refuses with the second code; both are settled by another model.
        for (const refusal of [code, 'provider_compatibility_unverified']) {
            expect(presentSessionRuntimeIssue(issue({ code: refusal })).recoveryAction).toBe('choose_model');
        }
        const composer = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'private upstream detail' },
        });
        expect(composer).toContain(body!);
        expect(composer).toContain(code);
        expect(composer).not.toContain('private upstream detail');
        expect(composer).not.toContain('spawn_failed');
    });
    beforeAll(async () => {
        await Promise.all(SUPPORTED_LANGUAGE_CODES.map(language => preloadTranslations(language)));
    });
    afterEach(() => setPreferredLanguageFromSettings('en'));

    it('uses the credential owner’s broker recovery guidance in every locale at the composer and retained issue', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const guidance = t('teams.credentials.errors.brokerUnavailable');
            const handoff = t('teams.credentials.recovery.ownerHandoff');
            const composer = resolveSessionSpawnNewResultFailureMessage({
                type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code: 'broker_unavailable', message: 'private broker diagnostic' },
            });
            expect(composer).toContain(guidance);
            expect(composer).toContain(handoff);
            expect(composer).toContain('broker_unavailable');
            expect(composer).not.toContain('spawn_failed');
            expect(composer).not.toContain('private broker diagnostic');
            expect(presentSessionRuntimeIssue(issue({ code: 'broker_unavailable' })).message).toContain(guidance);
        }
    });

    // Without its part for direct connections the Session Machine reaches the Home fine; only restarting Happier there helps.
    it.each([
        ['initiator_endpoint_missing', 'teams.credentials.errors.brokerInitiatorUnavailable'],
        ['native_runtime_absent', 'teams.credentials.errors.brokerInitiatorNeedsRestart'],
    ] as const)('directs the person to the Session Machine for %s', async (errorCode, key) => {
        const code = 'broker_unavailable';
        const failureCause = { phase: 'authentication' as const, failureReason: 'unknown' as const, actionCause: {
            phase: 'providers.team_credential.broker_admission',
            errorClass: 'Error' as const,
            errorCode,
            httpStatus: null,
        } };
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const composer = resolveSessionSpawnNewResultFailureMessage({
                type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code, message: 'private broker diagnostic', failureCause },
            });
            const retained = presentSessionRuntimeIssue(issue({ code, failureCause })).message;
            expect(retained).toBe(t(key));
            expect(retained).not.toContain(t('teams.credentials.recovery.ownerHandoff'));
            expect(composer).toContain(retained!);
            expect(composer).not.toContain('private broker diagnostic');
        }
    });

    it.each([
        ['machines_unreachable', 'workspaceSync.error.machinesUnreachable'],
        ['machines_unreachable_no_relay', 'workspaceSync.error.machinesUnreachableNoRelay'],
    ] as const)('says that the two computers cannot connect, not that the broker is away: %s', async (errorCode, key) => {
        await useLanguage('en');
        const failureCause = { phase: 'authentication' as const, failureReason: 'unknown' as const, actionCause: {
            phase: 'providers.team_credential.tunnel_start', errorClass: 'Error' as const, errorCode, httpStatus: null,
            nativeErrorCode: 'transport_timeout',
        } };
        expect(presentSessionRuntimeIssue(issue({ code: 'broker_unavailable', failureCause })).message).toBe(t(key));
    });

    it('presents the signed Team credential incompatibility on Session start and in the retained issue', async () => {
        await useLanguage('en');
        const code = 'broker_unavailable';
        const failureCause = { code, phase: 'authentication' as const, failureReason: 'unknown' as const, actionCause: {
            phase: 'providers.team_credential.readiness', errorClass: 'Error' as const,
            errorCode: code, httpStatus: null, nativeErrorReason: 'incompatible',
        } };
        const composer = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: false,
            launchError: { kind: 'launch_error', code, message: 'private broker diagnostic', failureCause },
        });
        const cause = t('settingsProviders.errors.incompatibleTitle');
        expect(composer).toContain(cause);
        expect(presentSessionRuntimeIssue(issue({ code, failureCause })).message).toContain(cause);
        expect(composer).not.toContain(t('teams.credentials.recovery.ownerHandoff'));
    });

    it.each(['daemon_draining', 'daemon_shutting_down'])('presents the %s launch refusal without private upstream prose', async code => {
        await useLanguage('en');
        const message = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code, message: 'private upstream diagnostic' },
        });
        expect(message).toContain(code);
        expect(message).not.toContain('private upstream diagnostic');
        const body = presentSessionRuntimeIssue(issue({ code, sanitizedPreview: undefined })).message;
        expect(body).toBeTruthy();
        expect(message).toContain(body!);
    });

    it('presents a stored English cause in the active locale through the Session banner and the composer failure', async () => {
        await useLanguage('fr');
        const stored = issue({});

        const body = presentSessionRuntimeIssue(stored).message;
        expect(body).toBeTruthy();
        expect(body).not.toBe(ENGLISH_PREVIEW);
        expect(resolveSessionStartFailureNotice({ issue: stored, sessionActive: false })?.message).toBe(body);

        const composer = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code: KNOWN_CODE, message: 'Runner exited before startup completed' },
        });
        expect(composer).toContain(body!);
        expect(composer).toContain(KNOWN_CODE);
        expect(composer).not.toContain(ENGLISH_PREVIEW);
    });

    it('localizes a known cause even when the stored issue kept no preview', async () => {
        await useLanguage('de');
        const { sanitizedPreview: _stored, ...withoutPreview } = issue({});
        const body = presentSessionRuntimeIssue(withoutPreview as SessionRuntimeIssueV1).message;
        expect(body).toBeTruthy();
        expect(body).not.toBe(ENGLISH_PREVIEW);
    });

    it.each(CLOSED_CODES)('preserves %s at the composer and retained issue in every locale', async code => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const body = presentSessionRuntimeIssue(issue({ code, sanitizedPreview: undefined })).message;
            expect(body, `${language}:${code}`).toBeTruthy();
            expect(body).not.toContain('session.startFailure.cause.');
            expect(presentSessionRuntimeIssue(issue({ code })).message).toBe(body);
            if (language !== 'en') {
                expect(body, `${language}:${code}`).not.toBe(
                    (SESSION_PREPARATION_FAILURE_PREVIEWS as Record<string, string>)[code]
                    ?? (AGENT_STARTUP_FAILURE_PREVIEWS as Record<string, string>)[code],
                );
            }
            const message = resolveSessionSpawnNewResultFailureMessage({
                type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code, message: 'private native response' },
            });
            if (code === 'SOURCE_RUNTIME_RELOAD_REQUIRED') {
                expect(message).not.toContain(code);
                expect(message).toContain(t('workflows.recovery.reloadSourceRuntime'));
                expect(body).toContain(t('workflows.recovery.reloadSourceRuntime'));
                expect(presentSessionRuntimeIssue(issue({ code })).details).toContain(code);
                expect(resolveSessionStartFailureNotice({ issue: issue({ code }), sessionActive: false })?.message).toContain(
                    t('workflows.recovery.reloadSourceRuntime'),
                );
            } else if (code === 'connected_service_auth_group_authority_group_missing') {
                expect(message).not.toContain(code);
                expect(presentSessionRuntimeIssue(issue({ code })).details).toContain(code);
            } else expect(message).toContain(code);
            expect(message).toContain(body!);
            expect(message).not.toContain('private native response');
            expect(message).not.toContain('spawn_failed');
        }
    });

    it('uses the same credential recovery in Session history and a Run for a provider authentication refusal', async () => {
        const refused = issue({ code: 'opencode_provider_session_error', source: 'auth_error', agentId: 'opencode',
            sanitizedPreview: 'Authentication failed',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
                providerErrorMessage: 'Authentication failed' } });
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await useLanguage(language);
            const nextStep = t('session.providerEndpointFailure.unauthorized');
            const session = presentSessionRuntimeIssue(refused);
            expect(session.technicalLines).toContainEqual(expect.objectContaining({ key: 'http-status', value: '401' }));
            expect({
                session: session.transcriptSummary,
                run: presentExecutionRunFailure({ code: refused.code, runtimeIssueV1: refused })?.message,
            }).toEqual({ session: nextStep, run: nextStep });
        }
    });
    it('uses the typed authentication cause for native Provider failures without inferring Agent sign-in', async () => {
        const refused = issue({ code: 'invalid_api_key', source: 'auth_error', agentId: 'pi',
            sanitizedPreview: 'Authentication failed: PRIVATE_PROVIDER_DETAIL',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: 'invalid_api_key' } });
        for (const language of ['en', 'fr']) {
            await useLanguage(language);
            // The same vendor code and prose cannot establish a cause without the producer's typed reason.
            const unknown = presentSessionRuntimeIssue({ ...refused,
                failureCause: { phase: 'authentication', failureReason: 'unknown' } });
            expect(unknown.message).toBe(refused.sanitizedPreview);
            expect(unknown.summary).not.toBe(t('errors.authenticationFailed'));
            const provider = presentProviderError('provider_endpoint_unauthorized');
            expect(presentSessionRuntimeIssue({ ...refused, code: 'provider_endpoint_unauthorized' }).summary)
                .toBe(`${t(provider.titleKey)}\n${t(provider.descriptionKey)}`);
            const presented = presentSessionRuntimeIssue(refused);
            expect(presented).toMatchObject({ summary: t('errors.authenticationFailed'),
                message: t('errors.authenticationFailed') });
            expect(presented.details).toContain('invalid_api_key');
            expect(presented.details).toContain('PRIVATE_PROVIDER_DETAIL');
            expect(presentSessionStartupFailureCause(refused.code, undefined, refused.failureCause))
                .toBe(t('errors.authenticationFailed'));
        }
    });
    it('keeps the stored cause for an unknown code and shows the launch owner’s redacted explanation with its typed code', async () => {
        await useLanguage('fr');
        expect(presentSessionRuntimeIssue(issue({ code: 'agent_session_error', sanitizedPreview: 'Agent session failed' })).message)
            .toBe('Agent session failed');
        expect(presentSessionRuntimeIssue(issue({ code: 'agent_session_error', sanitizedPreview: undefined })).message).toBeNull();
        const unknown = resolveSessionSpawnNewResultFailureMessage({
            type: 'error', code: 'spawn_failed', retryable: true,
            launchError: { kind: 'launch_error', code: 'daemon_private_cause',
                message: 'Runner could not reach the registry. Bearer fakeBearerValue01' },
        });
        expect(unknown).toContain('Runner could not reach the registry.');
        expect(unknown).toContain('daemon_private_cause');
        expect(unknown).not.toContain('spawn_failed');
        expect(unknown).not.toContain('fakeBearerValue01');
    });
});

describe('a usage-limit failure, said once', () => {
    it('summarizes as the limit itself, keeping provider advice for Details', async () => {
        await useLanguage('en');
        const quota = issue({ code: 'usage_limit', source: 'usage_limit',
            sanitizedPreview: 'Codex usage limit reached. Try another connected account or try again after your limit resets.',
            usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } });
        const presented = presentSessionRuntimeIssue(quota);
        expect(presented.summary).toBe(t('session.usageLimitRecovery.banner.title'));
        expect(presented.details).toContain('Try another connected account');
    });

    it('says that the free models ran out and where to sign in or add a key', async () => {
        await useLanguage('en');
        // What OpenCode answered on a computer without any key.
        const free = issue({ code: 'usage_limit', source: 'usage_limit', agentId: 'opencode', sanitizedPreview: 'Usage limit reached',
            failureCause: { phase: 'turn', failureReason: 'rate_limit', httpStatus: 429, providerErrorCode: 'FreeUsageLimitError' },
            usageLimit: { v: 1, resetAtMs: null, retryAfterMs: 4_157_000, quotaScope: 'unknown', recoverability: 'wait' } });
        const expected = t('session.runtimeFailure.freeModelsLimit', { agent: 'OpenCode' });
        expect(expected).toContain('OpenCode');
        expect(presentSessionRuntimeIssue(free).summary).toBe(expected);
        const run = { code: 'usage_limit', runtimeIssueV1: free } as const;
        expect(presentExecutionRunFailure(run)?.message).toBe(expected);
        expect(presentExecutionRunFailureSummary(run)?.summary).toBe(expected);
    });

    it('says a reset later today as a time, the way the usage page does, never with its year', async () => {
        await useLanguage('en');
        const resetAtMs = Date.now() + 2 * 60 * 60 * 1000;
        const presented = presentSessionRuntimeIssue(issue({ code: 'usage_limit', source: 'usage_limit',
            usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } }));
        expect(presented.reset).not.toBeNull();
        expect(presented.reset).not.toContain(String(new Date(resetAtMs).getFullYear()));
    });
});

describe('a Session whose Agent account refused queued input: one message and one next action', () => {
    const failed = { requestId: 'first-input', requestedAt: 200, status: 'failed' as const, failureCode: 'runtime_start_failed' as const };
    const reconnect = { reason: 'spawn-rejected' as const, spawnErrorCode: 'SPAWN_VALIDATION_FAILED' as const,
        runtimeReason: 'connected_service_credential_reconnect_required' as const };
    const blockedFirstInput = { id: 'row-1', localId: 'first-input', createdAt: 10, updatedAt: 10, text: 'hello', rawRecord: {},
        messageRole: 'user' as const, source: 'server_pending' as const,
        pendingDeliveryStatus: 'blocked' as const, pendingDeliveryBlockedReason: 'runtime_config_blocked' as const };

    it('recognizes both native-loss arrivals without treating failed inspection as permanent loss', () => {
        const detail = { kind: 'connected_service_resume_unreachable' as const,
            continuityErrorCode: 'provider_session_state_unavailable_for_resume' as const,
            failurePhase: 'continuity' as const, agentId: 'claude' as const,
            uxDiagnostic: { code: 'provider_session_state_unavailable_for_resume' as const,
                failurePhase: 'continuity' as const, source: 'spawn_resume' as const, retryable: false,
                suggestedActions: ['start_fresh_under_selected_account' as const] } };
        expect(isSessionNativeConversationUnreachable({ ...detail, reason: 'resume_reachability_check_failed' })).toBe(false);
        expect(isSessionNativeConversationUnreachable({ ...detail, reason: 'claude_session_file_not_found' })).toBe(false);
        expect(isSessionNativeConversationUnreachable({ ...detail, reason: 'codex_continuation_unreachable' })).toBe(true);
        expect(isSessionNativeConversationUnreachable({ kind: 'launch_error', code: 'codex_continuation_unreachable', message: 'Native conversation gone' })).toBe(true);
        expect(isSessionNativeConversationUnreachable({ kind: 'launch_error', code: 'SESSION_WEBHOOK_TIMEOUT', message: 'Startup pending' })).toBe(false);
    });

    it('keeps a non-retryable native continuation refusal distinct from a failed wake or temporary provider outage', async () => {
        await useLanguage('en');
        const session = { activeAt: 300, active: false, pendingActivationAuthorization: null,
            lastRuntimeIssue: issue({ code: 'codex_continuation_unreachable', source: 'agent_session_error',
                failureCause: { phase: 'thread_open', failureReason: 'unclassified_provider_error', retryable: false } }) };
        const blocked = { ...blockedFirstInput, pendingDeliveryBlockedReason: 'provider_rejected_before_acceptance' as const };
        expect(resolveSessionDeliveryFailure([blocked], session, false)).toEqual({
            message: t('workflows.problem.conversationUnavailable'), recovery: 'new_session' });
        const visual = getPendingMessageVisualState(blocked, { session });
        expect(pendingMessageStatesBlockedReason(visual)).toBe(false);
        expect(resolveSessionDeliveryFailure([blocked], { ...session, active: true }, false)).toBeNull();
        expect(resolveSessionDeliveryFailure([blocked], { ...session, lastRuntimeIssue: issue({ code: 'provider_unavailable' }) }, false)).toBeNull();
        expect(resolveSessionDeliveryFailure([{ ...blocked, pendingDeliveryStatus: 'server_queued' }], session, false)).toBeNull();
    });

    it.each(['disabled', 'access_removed'] as const)('offers another model beside a blocked input when its Team share is %s', async reason => {
        await useLanguage('en');
        const blocked = { ...blockedFirstInput, pendingDeliveryRuntimeIssue: issue({
            code: `team_credential_${reason}`, source: 'agent_session_error',
        }) };
        expect(getPendingDeliveryBlockedReasonPresentation(blocked, false)).toMatchObject({
            message: t(`session.startFailure.teamCredentialBinding.${reason}`), chooseModel: true,
        });
    });

    it('asks the sharer to reconnect the selected Direct credential in Pending', async () => {
        await useLanguage('en');
        const reasonCode = reconnect.runtimeReason;
        const runtimeReason = `team_credential_${reasonCode}` as const;
        const queued = { ...reconnect, runtimeReason };
        const retained = issue({ code: reasonCode, source: 'team_credential',
            teamCredential: { v: 1, resourceId: 'selected-share', reasonCode } });
        for (const presentation of [presentSessionActivationFailure(queued), presentSessionActivationFailure(queued, retained)]) {
            expect(presentation.recovery).toBe('choose_model');
            expect(presentation.message).toContain(t('teams.credentials.recovery.ownerHandoff'));
        }
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: failed,
            pendingActivationFailureDetails: queued };
        expect(getPendingDeliveryBlockedReasonPresentation(blockedFirstInput, false, session)).toMatchObject({
            message: expect.stringContaining(t('teams.credentials.recovery.ownerHandoff')), chooseModel: true,
        });
        expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)).toBeNull();
    });

    it('offers account recovery only for credential or pool refusals', async () => {
        await useLanguage('en');
        expect(presentSessionActivationFailure(reconnect)).toEqual({
            message: t('connectedServices.diagnostics.title.connected_service_credential_reconnect_required'),
            detail: t('connectedServices.diagnostics.body.connected_service_credential_reconnect_required'),
            recovery: 'sign_in_again',
        });
        expect(presentSessionActivationFailure({ ...reconnect, runtimeReason: 'no_eligible_member' })).toMatchObject({
            message: t('connectedServices.diagnostics.title.no_eligible_group_member'), recovery: 'choose_account' });
        expect(presentSessionActivationFailure({ reason: 'takeover-required' })).toEqual({
            message: t('session.pendingMessages.admissionRejected.takeoverRequired'), recovery: null });
        expect(presentSessionActivationFailure(null)).toEqual({
            message: t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted'), recovery: null });
        expect(presentSessionActivationFailure({ reason: 'spawn-rejected', runtimeReason: 'transport_unavailable' }))
            .toMatchObject({ recovery: null });
    });

    it.each([
        ['provider_machine_grant_stale', 'review_connection'], ['provider_account_grant_stale', 'review_connection'],
        ['provider_not_enabled_on_machine', 'review_connection'], ['provider_connection_disabled', 'review_connection'],
        ['provider_model_not_found', 'choose_model'], ['provider_connection_not_found', 'choose_model'],
    ] as const)('says why %s holds a message and leads to the step that answers it', async (runtimeReason, recovery) => {
        await useLanguage('en');
        const presented = presentSessionActivationFailure({ reason: 'spawn-rejected', runtimeReason });
        expect(presented.recovery).toBe(recovery);
        expect(presented.message).not.toBe(t('session.pendingMessages.deliveryBlockedReasons.runtimeConfigBlocked'));
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: failed,
            pendingActivationFailureDetails: { ...reconnect, runtimeReason } };
        if (recovery === 'choose_model') {
            // The waiting message itself says the cause and offers another model, so the composer adds nothing.
            expect(getPendingDeliveryBlockedReasonPresentation(blockedFirstInput, false, session))
                .toMatchObject({ message: presented.message, chooseModel: true });
            expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)).toBeNull();
            return;
        }
        expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)).toEqual(presented);
    });

    it('says why a refused model change holds a message, never its raw code', async () => {
        await useLanguage('en');
        const code = formatSessionModelTransitionFailureCode('reconciliation_required');
        const presented = presentSessionActivationFailure(null, issue({ code }));
        expect(presented).toEqual({ message: t('session.modelTransitionFailure.cause.reconciliation_required'), recovery: 'restart' });
        expect(presented.message).not.toContain(code);
        // A restart can't answer these, so none is offered.
        for (const status of ['unsupported', 'owner_unavailable'] as const) {
            expect(presentSessionActivationFailure(null, issue({ code: formatSessionModelTransitionFailureCode(status) })).recovery).toBeNull();
        }
    });

    it.each(['mention_reference_unresolved', 'composer_reference_unavailable'])('says that a mention holds a message back, not the Session\'s settings (%s)', async (code) => {
        await useLanguage('en');
        expect(presentSessionActivationFailure(null, issue({ code }))).toEqual({
            message: t('session.startFailure.cause.mention_reference_unresolved'), recovery: null });
    });

    it('is said once: the Session-level answer carries the typed cause and the blocked row paints no notice', async () => {
        await useLanguage('en');
        const session = { activeAt: 100, pendingActivationAuthorization: failed, pendingActivationFailureDetails: reconnect };
        expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)).toEqual(presentSessionActivationFailure(reconnect));
        const row = getPendingMessageVisualState(blockedFirstInput, { session });
        expect(row.deliveryBlockedPresentation?.message).toBeUndefined();
        expect(pendingMessageStatesBlockedReason(row)).toBe(false);
        expect(resolvePendingActivationBanner({ authorization: failed, activeAt: 100, active: false, machineReachable: true,
            canWrite: true, pendingMessages: [blockedFirstInput] })).not.toHaveProperty('titleKey');
    });

    it('says that a stopped Session\'s Agent conversation is gone and continues it from its history', async () => {
        await useLanguage('en');
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: failed,
            pendingActivationFailureDetails: { ...reconnect, runtimeReason: 'codex_continuation_unreachable' as const } };
        expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)).toEqual({
            message: t('workflows.problem.conversationUnavailable'), recovery: 'continue_with_history' });
        expect(pendingMessageStatesBlockedReason(getPendingMessageVisualState(blockedFirstInput, { session }))).toBe(false);
    });

    it('says that a stopped Session\'s saved secret is gone and offers a new Session', async () => {
        await useLanguage('en');
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: failed,
            pendingActivationFailureDetails: { reason: 'spawn-rejected' as const, runtimeReason: 'saved_secret_unavailable' as const } };
        const failure = resolveSessionDeliveryFailure([blockedFirstInput], session, false);
        expect(failure?.message).toMatch(/saved secret.*start a new session/i);
        expect(failure?.recovery).toBe('new_session');
    });

    it.each([
        { details: { reason: 'spawn-rejected', spawnErrorCode: 'agent_signed_out' },
            message: () => t('session.collaboration.readiness.cause.agentSignIn', { agent: undefined }) },
        { details: { reason: 'spawn-rejected', spawnErrorCode: 'agent_cli_missing' },
            message: () => t('session.collaboration.readiness.cause.agentNotInstalled', { agent: undefined }), recovery: 'agent_setup' },
        { details: { ...reconnect, runtimeReason: 'agent_isolation_unavailable' }, message: () => t('errors.agentIsolationUnavailable') },
        { details: { ...reconnect, runtimeReason: 'plugin_disabled' }, message: () => t('session.startFailure.cause.plugin_disabled') },
        { details: { reason: 'spawn-rejected', spawnErrorCode: 'backend_disabled' },
            message: () => t('session.startFailure.cause.backend_disabled') },
        // Without words of its own a cause says that the Session couldn't start; only a refused setting blames the settings.
        { details: { reason: 'spawn-rejected', spawnErrorCode: 'SPAWN_VALIDATION_FAILED' },
            message: () => t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted') },
        { details: { reason: 'spawn-rejected', spawnErrorCode: 'CHILD_EXITED_BEFORE_WEBHOOK' },
            message: () => t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted') },
        { details: { reason: 'spawn-rejected', spawnErrorCode: 'INVALID_ENVIRONMENT_VARIABLES' },
            message: () => t('session.pendingMessages.deliveryBlockedReasons.runtimeConfigBlocked') },
    ] as const)('says why the stopped Session did not start ($details)', async ({ details, message, ...next }) => {
        await useLanguage('en');
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: failed, pendingActivationFailureDetails: details };
        expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)).toEqual({ message: message(),
            recovery: 'recovery' in next ? next.recovery : null });
    });

    it('never blames an untyped delivery refusal on the Session\'s earlier failure', async () => {
        await useLanguage('en');
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: null, pendingActivationFailureDetails: null,
            lastRuntimeIssue: issue({ code: 'claude_rate_limit', source: 'agent_session_error',
                sanitizedPreview: "You've hit your weekly limit · resets Nov 9, 4pm (Europe/Amsterdam)" }) };
        const blocked = { id: 'row-2', localId: 'other-input', createdAt: 10, updatedAt: 10, text: 'hi', rawRecord: {},
            messageRole: 'user' as const, source: 'server_pending' as const,
            pendingDeliveryStatus: 'blocked' as const, pendingDeliveryBlockedReason: 'runtime_config_blocked' as const };
        // The refusal is decided by the wake's own spawn result, which can refuse for many causes.
        expect(resolveSessionDeliveryFailure([blocked], session, false)?.message).toBe(t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted'));
        // A label drawn without the sentence says the same.
        expect(getPendingDeliveryBlockedReasonPresentation(blocked, false, session).labelKey)
            .toBe('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted');
        // An Agent that refused the message for its settings sent its issue along.
        expect(getPendingDeliveryBlockedReasonPresentation({ ...blocked, pendingDeliveryRuntimeIssue: issue({ code: 'runtime_config_blocked' }) },
            false, { ...session, active: true }).labelKey).toBe('session.pendingMessages.deliveryBlockedReasons.runtimeConfigBlocked');
    });

    it('says the cause the Session kept from the same start when its report names none', async () => {
        await useLanguage('en');
        const kept = issue({ code: 'agent_cli_missing', occurredAt: failed.requestedAt + 1 });
        const session = { activeAt: 100, active: false, pendingActivationAuthorization: failed,
            pendingActivationFailureDetails: { reason: 'spawn-rejected' as const, spawnErrorCode: 'SPAWN_VALIDATION_FAILED' as const },
            lastRuntimeIssue: kept };
        expect(resolveSessionDeliveryFailure([blockedFirstInput], session, false)?.message)
            .toBe(t('session.collaboration.readiness.cause.agentNotInstalled', { agent: undefined }));
        expect(resolveSessionDeliveryFailure([blockedFirstInput], { ...session,
            lastRuntimeIssue: { ...kept, occurredAt: failed.requestedAt - 1 } }, false)?.message).toBe(t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted'));
    });

    it('offers no Stop while nothing runs and the person must recover blocked input', () => {
        expect(shouldShowAbortButtonForSessionState('action_required', 'blocked_input')).toBe(false);
        expect(shouldShowAbortButtonForSessionState('action_required', 'request')).toBe(true);
        expect(shouldShowAbortButtonForSessionState('thinking')).toBe(true);
    });
});

describe('unexplained runtime failure summary', () => {
    it('says a failure with no known cause plainly and keeps the raw Agent text in Details only', () => {
        const raw = 'Claude Agent SDK process exited before emitting a result (exitCode=1): Error: Invalid MCP configuration: MCP config file not found: /tmp/happier-1000/happier-claude-mcp-config-28V9LT/payload.json';
        const presented = presentSessionRuntimeIssue(issue({ code: 'agent_session_error', source: 'agent_session_error', sanitizedPreview: raw }));
        expect(presented.summary).toBe(t('errors.agentStoppedWithError'));
        expect(presented.summary).not.toContain('/tmp/');
        expect(presented.details).toContain(raw);
    });

    it('says that the Home refused to create the Session only for that refusal', () => {
        const refused = (code: string) => presentSessionRuntimeIssue(issue({ code, source: 'unknown', sanitizedPreview: code,
            failureCause: { phase: 'client_start', failureReason: 'unknown', code, httpStatus: 400 } }));
        const sentence = t('session.startFailure.cause.home_refused_session_request');
        expect(refused('home_refused_session_request')).toMatchObject({ summary: sentence, unexplained: false });
        for (const other of ['invalid-params', 'another-invalid-parameter', 'SPAWN_FAILED', 'database_transaction_timeout']) {
            expect(refused(other).summary).not.toBe(sentence);
        }
    });
});

it('tells a guest to start a new Session to change the connected account, without a code', () => {
    const shown = presentSessionAuthSwitchFailure('session_connected_account_new_session_required');
    expect(shown).toBe(t('connectedServices.authSwitch.errors.newSessionRequired'));
    expect(shown).not.toContain('session_connected_account');
});

it('presents the same recovery message when a Team share is withdrawn during an account switch', () => {
    expect(presentSessionAuthSwitchFailure('team_credential_access_removed'))
        .toBe(t('session.startFailure.teamCredentialBinding.access_removed'));
});
