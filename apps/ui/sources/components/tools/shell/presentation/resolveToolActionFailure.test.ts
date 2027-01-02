import { describe, expect, it } from 'vitest';
import { refuseExecutionRunSendV1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { EXECUTION_RUN_SEND_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, SUBAGENTS_DELEGATE_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { OTHER_PERSON_MACHINE_REACH_ERROR_V1, readAccountChangeRefusalV1, readCommitNameRefusalV1, readHostingAccountRefusalV1,
    readOwnerAppRefusalV1, REQUESTER_COMMIT_NAME_MISSING_ERROR_V1, RUN_STEPS_CHANGE_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { t } from '@/text';
import type { ToolCall } from '@happier-dev/session-core/messages';

import { resolveToolActionFailure } from './resolveToolActionFailure';
import { resolveToolStatusIndicatorKind } from './resolveToolStatusIndicatorKind';
import { formatApprovalStatusLabel } from '@/components/approvals/approvalStatusLabel';
import { resolveToolErrorSummary } from './resolveToolErrorSummary';
import { presentRunFailure } from '@/components/tools/renderers/workflow/subAgentRunFailure';

/** A first-party Action call as the transcript stores it: the MCP text envelope around the typed outcome. */
function actionCall(actionId: string, outcome: unknown): ToolCall {
    const text = JSON.stringify(outcome);
    return {
        name: 'mcp__happier__action_execute',
        state: 'completed',
        input: { actionId, input: {} },
        createdAt: 1, startedAt: 1, completedAt: 2, description: null,
        result: { content: [{ type: 'text', text }], structuredContent: null, text, _mcp: { serverId: 'happier', toolId: 'action_execute' } },
    };
}

/** A guest's message in the owner's Session, as the host attributes the turn. */
const guestTurn = { runtimeAccountId: 'owner', actionRequestAttributionV1: { requestRef: 'message',
    requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId: 'shared' }, origin: null } };

describe('resolveToolActionFailure', () => {
    // Seen live 01-02: a guest read only "Refused · Permission denied", whatever the Agent had tried for them.
    it.each([
        ['account', 'action.invoke', readAccountChangeRefusalV1(guestTurn), /session owner’s account/],
        ['hosting account', 'scm.pull_request.create', readHostingAccountRefusalV1(guestTurn), /session owner’s account/],
        ['name on a commit', 'scm.commit', readCommitNameRefusalV1(guestTurn), /session owner’s name/],
        ['open app', 'ui.open', readOwnerAppRefusalV1(guestTurn), /session owner’s open app/],
        ['other computers', 'machines.terminal.write', { ok: false, errorCode: 'machine_reach_denied', error: OTHER_PERSON_MACHINE_REACH_ERROR_V1 }, /computer this session runs on/],
        ['run', 'workflow.run.update', { ...RUN_STEPS_CHANGE_REFUSAL_V1, effectAttempted: false }, /steps of a run/],
    ] as const)('says why an Action that needs the owner’s %s was refused to another person, and what to do', (_, actionId, refusal, reason) => {
        if (!refusal) throw new Error('The owner of the refusal let another person through');
        // The plugin host repeats the refusal inside its own error details.
        const tool = actionCall(actionId, { ...refusal, requestId: 'request',
            details: { name: 'PluginError', code: refusal.errorCode, message: refusal.error, actionHandlerInvocation: 'notStarted' } });
        const failure = resolveToolActionFailure(tool);
        expect(failure).toMatchObject({ outcome: 'refused', code: refusal.errorCode, message: null });
        expect(failure?.summary).toMatch(reason);
        expect(failure?.summary).toMatch(/owner can ask for it in this session\.$/);
        expect(JSON.stringify(failure)).not.toContain(refusal.error);
        expect(resolveToolErrorSummary(tool)).toBe(t('toolView.actionOutcome.refused'));
    });

    it('tells whoever asked for a commit without a Git name that they can set one', () => {
        const failure = resolveToolActionFailure(actionCall('scm.commit.create', { ok: false, errorCode: 'permission_denied', error: REQUESTER_COMMIT_NAME_MISSING_ERROR_V1 }));
        expect(failure).toMatchObject({ outcome: 'refused', message: null });
        expect(failure?.summary).toMatch(/needs the name of the person who asked.*Git identity/);
    });

    it('keeps the general words for a permission refusal with another cause', () => {
        const summary = resolveToolActionFailure(actionCall('action.invoke', { ok: false, errorCode: 'permission_denied', error: 'permission_denied' }))?.summary;
        expect(summary).toBe('Permission denied');
    });

    it('says the Home could not be reached when the host never learned whether the feature is on', () => {
        const startWith = (featureDecision: Record<string, unknown>) => resolveToolActionFailure(actionCall('workflow.run.start', {
            ok: false, errorCode: 'action_disabled', error: 'Action is disabled',
            details: { available: false, reason: 'disabled_by_policy', actionId: 'workflow.run.start', featureDecision: {
                featureId: 'workflows', diagnostics: [], evaluatedAt: 1, scope: { scopeKind: 'runtime' }, ...featureDecision } },
        }));
        expect(startWith({ state: 'unknown', blockedBy: 'server', blockerCode: 'probe_failed', diagnostics: ['server_probe:missing'] }))
            .toMatchObject({ outcome: 'failed', summary: t('settingsPlugins.targetSelection.unreachableThisHome') });
        expect(startWith({ state: 'disabled', blockedBy: 'server', blockerCode: 'feature_disabled' }))
            .toMatchObject({ outcome: 'refused', summary: t('actionConfirmations.turnedOffUnnamedMessage') });
    });

    it('says what an Agent can save when its file lies outside the folder', () => {
        const error = 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.';
        const tool = actionCall('artifact.publish_from_file', { ok: false, errorCode: 'artifact_source_forbidden', error });
        expect(resolveToolActionFailure(tool)).toMatchObject({ code: 'artifact_source_forbidden',
            summary: t('toolView.actionOutcome.cause.fileOutsideSessionFolder') });
    });

    it.each([
        ['question_money', 'askSomebody.needsPerson.money'],
        ['present_user_required', 'askSomebody.needsPerson.action'],
    ] as const)('tells an Agent’s refused answer apart from a refused caller (%s)', (errorCode, key) => {
        const tool = actionCall('session.user_action.answer', { ok: false, errorCode: 'present_user_required', error: 'present_user_required',
            failureCause: { phase: 'rpc.handler.manager_question.policy', errorClass: 'RpcError', errorCode, httpStatus: null } });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused', code: 'present_user_required', summary: t(key) });
    });

    it.each(['artifact.export', 'artifact.create'])('doesn’t blame the folder when %s is refused for another reason', actionId => {
        const tool = actionCall(actionId, { ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden' });
        expect(resolveToolActionFailure(tool)).toMatchObject({ code: 'artifact_source_forbidden', summary: null });
    });

    it.each([SESSION_MESSAGE_SEND_ACTION_ID_V1, EXECUTION_RUN_SEND_ACTION_ID_V1])('reads %s as stopped when the person stopped it while it ran', (actionId) => {
        const stopped = actionCall(actionId, { ok: false, errorCode: 'cancelled', error: 'cancelled' });
        expect(resolveToolStatusIndicatorKind(stopped)).toBe('stopped');
        expect(resolveToolStatusIndicatorKind({ ...stopped, state: 'error' })).toBe('stopped');
        expect(resolveToolStatusIndicatorKind({ ...stopped, state: 'error', result: JSON.stringify({ errorCode: 'cancelled', error: 'cancelled' }) })).toBe('stopped');
        expect(resolveToolStatusIndicatorKind(actionCall(actionId, { ok: false, errorCode: 'timeout', error: 'timeout' }))).toBe('error');
        // Another program's tool may use the same word for something else.
        expect(resolveToolStatusIndicatorKind({ ...stopped, name: 'mcp__other__run', result: { ok: false, errorCode: 'cancelled', error: 'cancelled' } })).not.toBe('stopped');
    });

    it('explains a Home Workflow switch refusal in the Agent’s tool row', () => {
        const tool = actionCall('workflow.run.start', { ok: false, errorCode: 'feature_disabled',
            error: 'Workflows are off on this Home', details: { featureId: 'workflows' } });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused', code: 'feature_disabled',
            summary: t('automationPages.gate.serverTitle') });
    });

    it.each([{ message: ' Check requires review. ', stderr: 'PRIVATE' }, { message: false, stderr: 'PRIVATE' }, null])('presents intercepted Actions as refused using only their safe reason (%j)', details => {
        const tool = actionCall('session.stop', { ok: false, errorCode: 'action_interception_rejected', error: 'PRIVATE', details });
        const failure = resolveToolActionFailure(tool);
        expect(failure).toMatchObject({ outcome: 'refused', code: 'action_interception_rejected',
            message: typeof details?.message === 'string' ? details.message.trim() : null,
            messageTrust: 'workflow_supplied_untrusted' });
        expect(JSON.stringify(failure)).not.toContain('PRIVATE');
        expect(resolveToolErrorSummary(tool)).toBe('Refused');
    });

    it('reads the typed failure OpenCode keeps inside its own tool error', () => {
        const message = 'This Session runs on someone else\'s computer without your Account sign-in.';
        const outcome = { errorCode: 'requester_account_material_unavailable', error: message, effectAttempted: false };
        const tool: ToolCall = { ...actionCall('widgets.catalog.list', {}), name: 'mcp__happier__action_spec_search', state: 'error',
            result: { error: { type: 'tool.execution', message: JSON.stringify(outcome) }, metadata: {} } };
        expect(resolveToolActionFailure(tool)).toMatchObject({ code: 'requester_account_material_unavailable', message });
        expect(resolveToolErrorSummary(tool)).not.toContain('{');
    });

    it('shows withdrawn Machine access for the issuer’s typed refusal', async () => {
        const { t } = await import('@/text');
        const tool = actionCall('computer.control.status', { ok: false, errorCode: 'credential_scope_denied',
            error: 'credential_scope_denied', details: { reason: 'access_removed' },
            failureCause: { phase: 'session.authorization.mint', errorClass: 'HttpStatusError',
                errorCode: 'access_removed', httpStatus: 403 } });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused',
            code: 'credential_scope_denied', cause: 'access_removed',
            summary: t('session.accessWithdrawnBody', { machine: t('machine.thisMachineInSentence') }) });
    });

    // Seen live 12-30: a start refused while the plan waited told the person to choose a lower permission mode.
    it('says quietly that an Agent went beyond what it may do now', () => {
        const failure = resolveToolActionFailure(actionCall('session.spawn_new', { errorCode: 'permission_exceeds_ceiling',
            error: 'permission_exceeds_ceiling: This Action is unavailable in plan mode.' }));
        expect(failure?.outcome).toBe('refused');
        expect(failure?.summary).toBeTruthy();
        expect(failure?.summary).not.toBe(t('organizationPolicy.permissionModeChangeRefused'));
    });

    it('says that the Agent was told another way when its send to an open helper is refused', () => {
        const refused = resolveToolActionFailure(actionCall(EXECUTION_RUN_SEND_ACTION_ID_V1, refuseExecutionRunSendV1('waiting')));
        expect(refused).toMatchObject({ outcome: 'failed', code: 'execution_run_invalid_action_input',
            summary: t('toolView.actionOutcome.cause.agentToldWhatInstead') });
        const legacy = { ...refuseExecutionRunSendV1('waiting'), errorCode: 'session_input_target_update_required' };
        expect(resolveToolActionFailure(actionCall(EXECUTION_RUN_SEND_ACTION_ID_V1, legacy))).toMatchObject({
            outcome: 'failed', summary: t('toolView.actionOutcome.cause.agentToldWhatInstead'),
        });
        expect(refused?.summary).toMatch(/nothing was sent/i);
        expect(refused?.summary).not.toMatch(/updated/i);
    });

    it.each([EXECUTION_RUN_SEND_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1])('still asks for an update when one is needed (%s)', actionId => {
        const code = 'session_input_target_update_required';
        expect(resolveToolActionFailure(actionCall(actionId, { ok: false, errorCode: code, error: code }))?.summary)
            .toBe(t('session.pendingMessages.admissionRejected.targetUpdateRequired'));
    });

    it('explains the Machine admission owner Manage refusal', () => {
        const tool = actionCall('action.invoke', { ok: false, errorCode: 'credential_scope_denied',
            error: 'credential_scope_denied', failureCause: { phase: 'execution_authorization',
                errorClass: 'Error', errorCode: 'machine_manage_required', httpStatus: null } });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused',
            code: 'credential_scope_denied', summary: 'This Action needs Manage on this Machine.' });
    });

    it('presents an installed Account Review custody denial as refused', () => {
        const code = 'review_comment_account_custody_denied';
        const tool = actionCall('reviews.comments.claimPublicationDispatch', { ok: false, errorCode: code,
            error: 'This action cannot use the installed Account’s Review access from this context.' });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused', code });
    });

    it('explains a host Run tool-policy refusal without exposing its diagnostic code', () => {
        const tool: ToolCall = { ...actionCall('execution.run.start', {}), name: 'SubAgentRun', state: 'error',
            input: { runId: 'run_1' }, result: { status: 'failed', runId: 'run_1',
                error: { code: 'codex_tool_restriction_unsupported_auth', message: 'private diagnostic' } } };
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused',
            code: 'codex_tool_restriction_unsupported_auth', summary: expect.any(String) });
        expect(resolveToolActionFailure(tool)?.summary).not.toContain('codex_tool_restriction_unsupported_auth');
    });

    // Seen live 01-02: this row read "Refused · Permission denied", though nobody had denied anything.
    it('reads a Run whose model had no sign-in or key as failed, and a real refusal as refused', () => {
        const run = (phase?: string): ToolCall => ({ ...actionCall('execution.run.start', {}), name: 'SubAgentRun', state: 'error',
            input: { runId: 'run_1', intent: 'delegate' }, result: { status: 'failed', runId: 'run_1', callId: 'call_1', sidechainId: 'call_1',
                summary: 'credential_scope_denied', error: { code: 'credential_scope_denied', message: 'credential_scope_denied',
                    ...(phase ? { failureCause: { phase, errorClass: 'Error', errorCode: 'credential_scope_denied', httpStatus: null } } : {}) } } });
        expect(resolveToolActionFailure(run('dispatch'))).toMatchObject({ outcome: 'failed', summary: null });
        expect(resolveToolErrorSummary(run('dispatch'))).toBe(t('toolView.actionOutcome.failed'));
        expect(presentRunFailure(run('dispatch'))).toBe(t('session.startFailure.runCredentialUnavailable'));
        for (const refusal of [run(), run('execution_authorization')]) {
            expect(resolveToolActionFailure(refusal)).toMatchObject({ outcome: 'refused', summary: 'Permission denied' });
            expect(resolveToolErrorSummary(refusal)).toBe(t('toolView.actionOutcome.refused'));
        }
    });

    it.each(['approval_rejected', 'approval_canceled'])('presents a declined approval (%s) as refused: the person said no, nothing failed', (code) => {
        const tool: ToolCall = { ...actionCall('mcp.servers.signIn.start', { errorCode: code, error: code }), state: 'error' };
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused', code });
        const label = formatApprovalStatusLabel(code === 'approval_rejected' ? 'rejected' : 'canceled');
        expect(resolveToolActionFailure(tool)?.summary).toBe(label);
        expect(resolveToolErrorSummary(tool)).toBe(label);
    });
    it('presents a policy refusal as refused, with the cause in words and the typed code kept', () => {
        const tool = actionCall('session.stop', {
            errorCode: 'unsupported_action', error: 'unsupported_action:session.stop', details: { cause: 'target_outside_led_subtree' },
        });
        const failure = resolveToolActionFailure(tool);
        expect(failure).toMatchObject({ outcome: 'refused', code: 'unsupported_action', cause: 'target_outside_led_subtree' });
        expect(failure?.summary).toBeTruthy();
        expect(failure?.summary).not.toContain('target_outside_led_subtree');
        expect(resolveToolStatusIndicatorKind(tool)).toBe('error');
    });

    it.each(['execution_run_target_unavailable', 'execution_run_connected_service_generation_refresh_required'] as const)(
        'shows the existing reason in the row when an OpenCode handoff cannot start (%s)', code => {
        const outcome = { ok: false, errorCode: code, error: 'Internal runtime detail' };
        const tool: ToolCall = {
            ...actionCall(SUBAGENTS_DELEGATE_START_ACTION_ID_V1, {}),
            state: 'error',
            result: { error: { type: 'tool.execution', message: JSON.stringify(outcome) }, metadata: {} },
        };
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'failed', code,
            summary: t(`session.startFailure.cause.${code}`) });
        expect(resolveToolErrorSummary(tool)).toBe(t('toolView.actionOutcome.failed'));
    });

    it('explains why a Session could not wait for a reply in the tool row', () => {
        const code = 'session_reply_source_unavailable';
        const tool = actionCall(SESSION_MESSAGE_SEND_ACTION_ID_V1, { ok: false, errorCode: code, error: 'PRIVATE' });
        const failure = resolveToolActionFailure(tool);
        expect(failure).toMatchObject({ outcome: 'failed', code, summary: expect.any(String) });
        expect(failure?.summary).toMatch(/session.+wait.+reply/i);
        expect(failure?.summary).not.toContain('PRIVATE');
    });

    it('leaves unknown failures without a cause line', () => {
        const code = 'unclassified_fixture_failure';
        const tool = actionCall(SUBAGENTS_DELEGATE_START_ACTION_ID_V1, { errorCode: code, error: 'Internal runtime detail' });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'failed', code, summary: null });
        expect(resolveToolStatusIndicatorKind(tool)).toBe('error');
    });

    it('presents a refused authorization named by its reason as refused', () => {
        const tool = actionCall('session.spawn_new', {
            errorCode: 'target_unavailable', error: 'target_unavailable', details: { reason: 'external_authorization_refused' },
        });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'refused', cause: 'external_authorization_refused' });
    });

    it('presents a typed spawn error as failed by its launch code', () => {
        const tool = actionCall('session.spawn_new', {
            type: 'error', code: 'spawn_failed', retryable: true, launchError: { kind: 'launch_error', code: 'project_requester_home_unavailable' },
        });
        expect(resolveToolActionFailure(tool)).toMatchObject({ outcome: 'failed', code: 'project_requester_home_unavailable' });
    });

    it('leaves an accepted-pending call and a successful read untouched', () => {
        for (const outcome of [{ type: 'pending', outcome: 'accepted' }, { workState: { v: 1, items: [] } }]) {
            const tool = actionCall('session.spawn_new', outcome);
            expect(resolveToolActionFailure(tool)).toBeNull();
            expect(resolveToolStatusIndicatorKind(tool)).toBe('completed');
        }
    });
});
