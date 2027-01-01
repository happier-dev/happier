import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createTestSessionTranscriptSource, pressTestInstanceAsync, renderScreen, renderWithSessionTranscriptSource } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@hugeicons/react-native', () => ({
    HugeiconsIcon: (props: Record<string, unknown>) => React.createElement('HugeiconsIcon', props),
}));

import { t } from '@/text';
import { SessionStartFailureBanner } from './SessionStartFailureBanner';
import { WarningActionBanner } from '@/components/sessions/shell/view/WarningActionBanner';
import { resolveSessionStartFailureNotice } from './sessionStartFailureNotice';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveTranscriptMessageDisplayText } from '@/components/sessions/transcript/messageDisplayText';

const notice = {
    code: 'native_agent_privileged_effect_authority_unavailable',
    message: 'Runner daemon authority is unavailable. Check the target Machine, then retry the Session.',
    retryable: true,
    continuesWithHistory: false,
    issue: SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
        code: 'native_agent_privileged_effect_authority_unavailable', source: 'dependency_failure' }),
};

describe('SessionStartFailureBanner', () => {
    it.each(['AGENT_RESUME_PROVIDER_STATE_MISSING', 'codex_continuation_unreachable'])('explains why Resume failed and offers to continue with history (%s)', async (code) => {
        // The closed startup cause the host publishes when the Agent no longer has the conversation it resumes.
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code, source: 'agent_session_error',
            failureCause: { code, phase: 'thread_open', failureReason: 'unknown', retryable: false } });
        const gone = resolveSessionStartFailureNotice({ issue, sessionActive: false });
        expect(gone?.message).toContain(t('workflows.problem.conversationUnavailable'));
        const continueWithHistory = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner notice={gone!}
            retry={{ run: vi.fn(), busy: false }} continueWithHistory={continueWithHistory} />);
        const action = screen.findByTestId('session-start-failure-continue-with-history');
        expect(action?.props.accessibilityLabel).toBe(t('session.startFailure.continueWithHistory'));
        await pressTestInstanceAsync(action);
        expect(continueWithHistory).toHaveBeenCalledOnce();
        // Retrying would ask the Agent for the same missing conversation again.
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
    });

    it('names the failed connection and opens its review instead of retrying a rejected credential', async () => {
        const failed = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'invalid_api_key', source: 'auth_error', agentId: 'pi',
            failureCause: { phase: 'authentication', failureReason: 'authentication_required' } });
        const reviewConnection = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner
            notice={resolveSessionStartFailureNotice({ issue: failed, sessionActive: false, appliedProviderBinding: {
                connectionId: ProviderConnectionIdSchema.parse('pc_work'), displaySnapshot: { providerName: 'Gateway', connectionName: 'Work',
                    connectionRole: 'named', connectionDisplayNameMode: 'custom' },
            } })!} retry={{ run: vi.fn(), busy: false }} reviewConnection={reviewConnection} />);
        expect(screen.getTextContent()).toContain('Gateway · Work');
        await pressTestInstanceAsync(screen.findByTestId('session-start-failure-review-connection'));
        expect(reviewConnection).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
    });

    it('keeps the raw cause one press away under the notice, as the transcript row did', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'agent_startup_model_reconciliation_failed', source: 'agent_session_error',
            failureCause: { phase: 'client_start', failureReason: 'unknown', requestId: 'req-7' } });
        const screen = await renderScreen(<SessionStartFailureBanner
            notice={resolveSessionStartFailureNotice({ issue, sessionActive: false })!} retry={null} />);
        // Fix 16: codes and ids are "Technical details", in the one disclosure's labelled lines.
        const toggle = screen.findByTestId('transcript-event-runtime-issue-details-toggle');
        if (!toggle) throw new Error('Expected the technical details toggle');
        expect(toggle.props.accessibilityLabel).toBe(t('approvals.technicalDetails'));
        await pressTestInstanceAsync(toggle);
        expect(screen.getTextContent()).toContain('agent_startup_model_reconciliation_failed');
        expect(screen.getTextContent()).toContain(t('approvals.failureTechnicalLabels.requestId'));
        expect(screen.getTextContent()).toContain('req-7');
    });

    it('reveals only the native diagnostic for this failed start when its transcript row arrives', async () => {
        const sessionId = 'failed-start';
        const serverId = 'banner-home';
        const session = createSessionFixture({ id: sessionId, serverId });
        const source = createTestSessionTranscriptSource({ sessionId, serverId });
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed',
            occurredAt: 2, code: 'agent_startup_rpc_rejected', source: 'agent_session_error', agentId: 'codex',
            failureCause: { phase: 'thread_open', providerErrorCode: -32603, failureReason: 'unknown',
                actionCause: { phase: 'codex.required_mcp_server_startup', errorClass: 'JsonRpcApplicationError',
                    errorCode: null, httpStatus: null, nativeErrorReason: 'happier' } } });
        const output = 'Codex turn failed: error creating thread: Fatal error: Failed to initialize session: '
            + '[REDACTED] MCP servers failed to initialize: happier: Mcp error: -32603: Internal server error';
        const older = 'Earlier startup failure';
        const publish = (occurredAt: number, text: string) => storage.getState().applyMessages(sessionId, [{
            id: `refusal-${occurredAt}`, localId: `startup-${occurredAt}:runtime_issue`, createdAt: occurredAt,
            seq: occurredAt, role: 'agent', isSidechain: false,
            content: [{ type: 'text', text, uuid: `refusal-${occurredAt}`, parentUUID: null }],
            meta: { source: 'runtime', runtimeIssueHasNativeReason: true, runtimeIssueV1: { ...issue, occurredAt } },
        }]);
        const { sessionMessages, sessions } = storage.getState();
        try {
            storage.setState({ sessions: { ...sessions, [sessionId]: session } });
            publish(1, older);
            const screen = await renderWithSessionTranscriptSource(<SessionStartFailureBanner
                notice={resolveSessionStartFailureNotice({ issue, sessionActive: false })!} retry={null} />,
                { ...source, kind: 'app' });
            try {
                await pressTestInstanceAsync(screen.findByTestId('transcript-event-runtime-issue-details-toggle'));
                expect(screen.getTextContent()).not.toContain(older);
                await act(async () => { publish(2, output); });
                expect(screen.getTextContent()).toContain(output);
                expect(screen.getTextContent()).not.toContain(older);
                await act(async () => {
                    storage.setState({ sessions: { ...sessions, [sessionId]: { ...session, serverId: 'another-home' } } });
                });
                expect(screen.getTextContent()).not.toContain(output);
            } finally { await screen.unmount(); }
        } finally { storage.setState({ sessionMessages, sessions }); }
    });

    it('opens the managed Agent startup output only in Technical details', async () => {
        const sessionId = 'managed-exit';
        const serverId = 'banner-home';
        const session = createSessionFixture({ id: sessionId, serverId });
        const source = createTestSessionTranscriptSource({ sessionId, serverId });
        const issue = SessionRuntimeIssueV1Schema.parse({
            v: 1,
            scope: 'primary_session',
            status: 'failed',
            code: 'agent_session_error',
            source: 'agent_session_error',
            occurredAt: 1798558675609,
            agentId: 'opencode',
            sanitizedPreview: 'Provider session failed',
            failureCause: {
                actionCause: {
                    phase: 'managed_service.health',
                    errorClass: 'Error',
                    errorCode: 'plugin_managed_server_process_exited',
                    httpStatus: null
                },
                code: 'agent_startup_transport_failed',
                phase: 'client_start',
                failureReason: 'unknown',
                providerErrorCode: 1
            }
        });
        const output = "OpenCode couldn't start: Error: Unexpected error";
        const { sessionMessages, sessions } = storage.getState();
        try {
            storage.setState({ sessions: { ...sessions, [sessionId]: session } });
            storage.getState().applyMessages(sessionId, [{
                id: 'exit-output', localId: 'exit-output:runtime_issue', createdAt: issue.occurredAt + 1,
                seq: 1, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text: output, uuid: 'exit-output', parentUUID: null }],
                meta: { source: 'runtime', runtimeIssueHasNativeReason: true, runtimeIssueV1: issue },
            }]);
            const screen = await renderWithSessionTranscriptSource(<SessionStartFailureBanner
                notice={resolveSessionStartFailureNotice({ issue, sessionActive: false })!} retry={null} />,
                { ...source, kind: 'app' });
            try {
                const toggle = screen.findByTestId('transcript-event-runtime-issue-details-toggle');
                const summary = t('localServices.actions.failure.namedStartFailed', { service: 'OpenCode', exitCode: 1 });
                expect(screen.getTextContent()).toContain(summary);
                expect(screen.getTextContent()).not.toContain(output);
                await pressTestInstanceAsync(toggle);
                expect(screen.getTextContent()).toContain(output);
                await pressTestInstanceAsync(toggle);
                expect(screen.getTextContent()).not.toContain(output);
                const history = storage.getState().sessionMessages[sessionId];
                const row = Object.values(history?.messagesById ?? {}).find(message =>
                    message.kind === 'agent-text' && message.meta?.runtimeIssueHasNativeReason);
                if (row?.kind !== 'agent-text') throw new Error('Expected the stored startup failure row');
                const historyText = resolveTranscriptMessageDisplayText(row, { ownerAccountId: undefined }).text;
                expect(historyText).toContain(summary);
                expect(historyText).not.toContain(output);
            } finally { await screen.unmount(); }
        } finally { storage.setState({ sessionMessages, sessions }); }
    });

    it.each(['client_start', 'turn_start', 'turn'] as const)('offers Choose model after losing the shared model at %s', async (phase) => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'session_team_credential_binding_rejected', source: 'team_credential',
            failureCause: { phase, failureReason: 'permission_denied', providerErrorCode: 'access_removed' } });
        expect(resolveSessionStartFailureNotice({ issue, sessionActive: true })).toBeNull();
        expect(resolveSessionStartFailureNotice({ issue, sessionActive: false, modelModeUpdatedAt: 2 })).toBeNull();
        const notice = resolveSessionStartFailureNotice({ issue, sessionActive: false });
        expect(notice).not.toBeNull();
        const chooseModel = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner
            notice={notice!} retry={{ run: vi.fn(), busy: false }} chooseModel={chooseModel} />);
        expect(screen.getTextContent()).toContain(t('session.startFailure.teamCredentialBinding.access_removed'));
        const action = screen.findByTestId('session-start-failure-choose-model');
        expect(action?.props.accessibilityLabel).toBe(t('session.providerBinding.chooseModelAction'));
        await pressTestInstanceAsync(action);
        expect(chooseModel).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
        await screen.unmount();
    });

    it('opens the existing model picker for a model-required refusal, offering no action without a writable composer', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'agent_startup_model_reconciliation_failed', source: 'agent_session_error',
            failureCause: { phase: 'client_start', failureReason: 'model_selection_required', retryable: false } });
        const refused = resolveSessionStartFailureNotice({ issue, sessionActive: false });
        expect(refused).not.toBeNull();
        const chooseModel = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner notice={refused!}
            retry={{ run: vi.fn(), busy: false }} chooseModel={chooseModel} />);
        const action = screen.findByTestId('session-start-failure-choose-model');
        if (!action) throw new Error('Expected the model picker action');
        expect(action.props.accessibilityLabel).toBe(t('session.providerBinding.chooseModelAction'));
        await pressTestInstanceAsync(action);
        expect(chooseModel).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
        await screen.unmount();
        const readOnly = await renderScreen(<SessionStartFailureBanner notice={refused!} retry={null} />);
        expect(readOnly.findByTestId('session-start-failure-choose-model')).toBeNull();
        expect(readOnly.findByTestId('session-start-failure-retry')).toBeNull();
    });
    it('names the stored cause and retries through the supplied Resume owner', async () => {
        const run = vi.fn();
        const screen = await renderScreen(
            <SessionStartFailureBanner notice={notice} retry={{ run, busy: false }} />,
        );
        expect(screen.getTextContent()).toContain('Runner daemon authority is unavailable');
        await pressTestInstanceAsync(screen.findByTestId('session-start-failure-retry'));
        expect(run).toHaveBeenCalledTimes(1);
    });

    it('leaves a cause its message already says to that message, and keeps its own title, step and Technical details', async () => {
        const screen = await renderScreen(<SessionStartFailureBanner notice={{ ...notice, causeStatedByMessage: true }}
            retry={{ run: vi.fn(), busy: false }} />);
        expect(screen.getTextContent()).toContain(t('session.startFailure.title'));
        expect(screen.getTextContent()).not.toContain(notice.message);
        expect(screen.findByTestId('session-start-failure-retry')).not.toBeNull();
        await pressTestInstanceAsync(screen.findByTestId('transcript-event-runtime-issue-details-toggle'));
        expect(screen.getTextContent()).toContain(notice.code);
    });

    it('offers no action that cannot run', async () => {
        const screen = await renderScreen(<SessionStartFailureBanner notice={notice} retry={null} />);
        expect(screen.getTextContent()).toContain('Runner daemon authority is unavailable');
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
    });

    it('opens plugin recovery for a disabled Agent while its Machine is unavailable', async () => {
        const managePlugin = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner
            notice={{ code: 'plugin_disabled', message: 'This Agent plugin is disabled.', retryable: false, continuesWithHistory: false,
                issue: { ...notice.issue, code: 'plugin_disabled' } }}
            retry={null}
            managePlugin={managePlugin}
        />);
        await pressTestInstanceAsync(screen.findByTestId('session-start-failure-manage-plugin'));
        expect(managePlugin).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
    });

    it('does not render a Retry action for a permanent startup refusal even when Resume is available', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'codex_refresh_free_auth_unsupported', source: 'dependency_failure', agentId: 'codex',
            failureCause: { phase: 'authentication', failureReason: 'unclassified_provider_error', reason: 'refresh_bridge_unavailable' } });
        const refused = resolveSessionStartFailureNotice({ issue, sessionActive: false });
        expect(refused).not.toBeNull();
        const screen = await renderScreen(<SessionStartFailureBanner notice={refused!} retry={{ run: vi.fn(), busy: false }} />);
        expect(screen.findByTestId('session-start-failure-retry')).toBeNull();
    });
    it('says a start failure in one tone, whether or not it can be retried', async () => {
        const blocked = resolveSessionStartFailureNotice({ sessionActive: false, issue: SessionRuntimeIssueV1Schema.parse({ v: 1,
            scope: 'primary_session', status: 'failed', occurredAt: 1, code: 'codex_refresh_free_auth_unsupported', source: 'agent_session_error' }) });
        expect(blocked?.retryable).toBe(false);
        const tones: unknown[] = [];
        for (const props of [{ notice, retry: { run: vi.fn(), busy: false } }, { notice: blocked!, retry: null }]) {
            const screen = await renderScreen(<SessionStartFailureBanner {...props} />);
            tones.push(screen.findAllByType(WarningActionBanner)[0]?.props.tone);
            await screen.unmount();
        }
        expect(tones).toEqual(['warning', 'warning']);
    });
    it('opens the account chooser from a stored deleted pool refusal', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'connected_service_auth_group_authority_group_missing', source: 'dependency_failure', agentId: 'codex' });
        const notice = resolveSessionStartFailureNotice({ issue, sessionActive: false });
        expect(notice?.message).toContain(t('session.startFailure.cause.connected_service_auth_group_authority_group_missing'));
        const chooseAccount = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner notice={notice!} retry={null} chooseAccount={chooseAccount} />);
        await pressTestInstanceAsync(screen.findByTestId('session-start-failure-choose-account'));
        expect(chooseAccount).toHaveBeenCalledOnce();
        expect(screen.findByTestId('session-start-failure-sign-in')).toBeNull();
    });

    it('offers the Agent sign-in for a connected-account refusal, the step its cause names', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'codex_refresh_free_auth_unsupported', source: 'auth_error', agentId: 'codex' });
        const notice = resolveSessionStartFailureNotice({ issue, sessionActive: false })!;
        const signIn = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner notice={notice} retry={null} signIn={signIn} />);
        await pressTestInstanceAsync(screen.findByTestId('session-start-failure-sign-in'));
        expect(signIn).toHaveBeenCalledOnce();
        expect(screen.getTextContent()).toContain(t('session.agentAuthRequired.action'));
        await screen.unmount();
    });
    it('leads with the account choice for an Agent that supports connected accounts, and keeps its own sign-in beside it', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: 'codex' });
        const refused = resolveSessionStartFailureNotice({ issue, sessionActive: false })!;
        const signIn = vi.fn();
        const chooseAccount = vi.fn();
        const screen = await renderScreen(<SessionStartFailureBanner notice={refused} retry={null} signIn={signIn} chooseAccount={chooseAccount} />);
        const choose = screen.findByTestId('session-start-failure-choose-account');
        expect(choose?.props.accessibilityLabel).toBe(t('session.pendingActivation.actions.chooseAccount'));
        await pressTestInstanceAsync(choose);
        expect(chooseAccount).toHaveBeenCalledOnce();
        expect(signIn).not.toHaveBeenCalled();
        const ownSignIn = screen.findByTestId('session-start-failure-sign-in');
        expect(ownSignIn?.props.accessibilityLabel).toBe(t('machineAgents.actionSignIn'));
        await pressTestInstanceAsync(ownSignIn);
        expect(signIn).toHaveBeenCalledOnce();
    });
    it('stops asking for a sign-in once an account was chosen after the refusal', async () => {
        const issue = SessionRuntimeIssueV1Schema.parse({ v: 1, scope: 'primary_session', status: 'failed', occurredAt: 1,
            code: 'provider_endpoint_auth_required', source: 'auth_error', agentId: 'codex' });
        const refused = resolveSessionStartFailureNotice({ issue, sessionActive: false })!;
        const screen = await renderScreen(<SessionStartFailureBanner notice={refused} retry={null} signIn={vi.fn()} chooseAccount={vi.fn()} chosenAccount="Work" />);
        expect(screen.getTextContent()).toContain(t('connectedServices.authChip.armedNote', { source: 'Work' }));
        expect(screen.getTextContent()).not.toContain(refused.message);
        expect(screen.findByTestId('session-start-failure-choose-account')).toBeNull();
        expect(screen.findByTestId('session-start-failure-sign-in')).toBeNull();
    });
});
