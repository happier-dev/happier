import { describe, expect, it, vi } from 'vitest';
import { buildDiscussionRequesterApprovalArtifact } from '@/dev/testkit/fixtures/discussionRequesterApprovalArtifact';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { t } from '@/text';
import { DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ApprovalRequestV1Schema, ApprovalRequestV2Schema, StoredApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { projectApprovalExecutionFailureV2, readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { DaemonLocalServiceLauncherStartResponseV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { ActionExecuteFailureSchema, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentExecutionFailureDetailsV1Schema, DeploymentReviewConflictFailureDetailsV1Schema, DeploymentSourceAdmissionFailureV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { DeploymentDomainFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainFailureV1';
import { projectDeploymentFailureRecoveryV1, readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { refuseExecutionRunSendV1 } from '@happier-dev/protocol/actions/actionRefusalDiagnostic';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { describeProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';
import { DeploymentTemplateInstantiationPartialV1Schema } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { presentActionFailureOutcome, presentActionFailureTechnicalDetails, presentApprovalFailureOutcome, readApprovalOfflineMachineId } from './approvalFailureOutcome';
import { presentApprovalFailure, presentRecordedApprovalFailure } from './useApprovalDecisionHandler';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { formatApprovalStatusLabel, resolveApprovalDisplayStatus } from '@/components/approvals/approvalStatusLabel';
import { readDeploymentActionError } from '@/components/projects/deployments/deploymentActionOutcome';
import { HappyError } from '@/utils/errors/errors';

it('explains why an approved telemetry change could not use the selected Machine', () => {
    const code = 'telemetry_role_inactive';
    const request = ApprovalRequestV1Schema.parse({
        v: 1, status: 'failed', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
        actionId: DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
        actionArgs: { environmentId: 'production' }, summary: 'Set up telemetry',
        decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { executedAtMs: 3, ok: false, errorCode: code, error: code },
    });
    const failure = readApprovalExecutionFailure(request);
    if (!failure) throw new Error('Missing telemetry refusal');
    expect(presentApprovalFailureOutcome(request, failure)).toMatchObject({
        reason: t('deploymentTelemetry.sheet.refused.telemetry_role_inactive'), code, message: null,
    });
});

it('explains why an approved Save could not run, keeping its failure code', () => {
    const code = 'client_surface_unavailable';
    const request = ApprovalRequestV1Schema.parse({
        v: 1, status: 'failed', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
        actionId: 'file.editor.save', actionArgs: {}, summary: 'Save the file',
        decision: { kind: 'approve', decidedAtMs: 2 },
        execution: { executedAtMs: 3, ok: false, errorCode: code, error: code },
    });
    const failure = readApprovalExecutionFailure(request);
    if (!failure) throw new Error('Missing Save refusal');
    const outcome = presentApprovalFailureOutcome(request, failure);
    expect(outcome).toMatchObject({ code, message: null });
    expect(outcome.reason).toContain('Happier window');
    expect(presentRecordedApprovalFailure(failure)).toEqual({ code, reason: outcome.reason });
});

it('says a Home server failure as one, keeping home_unknown as its code', () => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'home_unknown', error: 'home_unknown', effectAttempted: false });
    const outcome = presentActionFailureOutcome(failure, undefined, t('approvals.failureNoReason'));
    expect(outcome.reason).toBe(t('errors.serverError'));
    expect(outcome.code).toBe('home_unknown');
});

it('says what an Agent can save when the approved file lies outside the folder', () => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'artifact_source_forbidden',
        error: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.' });
    const reason = t('toolView.actionOutcome.cause.fileOutsideSessionFolder');
    expect(presentRecordedApprovalFailure(failure)).toEqual({ reason, code: 'artifact_source_forbidden' });
    expect(presentActionFailureOutcome(failure, undefined, failure.error).reason).toBe(reason);
    expect(presentActionFailureOutcome(failure).reason).toBe(reason);
});

it('doesn’t blame the folder when a document is refused for another reason', () => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'artifact_source_forbidden', error: 'artifact_source_forbidden' });
    expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.failureNoReason'), code: 'artifact_source_forbidden' });
});

it('says a review comment changed after the request, keeping its code', () => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'review_comment_conflict', error: 'review_comment_conflict' });
    expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.conflictFailure'), code: 'review_comment_conflict' });
});

it.each(['plugin_settings_revision_conflict', 'plugin_secret_revision_conflict'])('says a setting changed after the request, keeping %s as its code', code => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: code, error: code });
    expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.conflictFailure'), code });
});

it.each(['switch', 'start', 'stored start'] as const)('says a refused Provider %s once, in the person’s language', kind => {
    const refusal = createProviderErrorV1('provider_not_enabled_on_machine', { connectionId: 'pc_work', machineId: 'studio' });
    const failure = ActionExecuteFailureSchema.parse({ ok: false, error: describeProviderRefusalV1(refusal), ...(kind === 'switch'
        ? { errorCode: refusal.code, details: refusal }
        : kind === 'stored start' ? { errorCode: 'spawn_failed',
            failureCause: { phase: 'session.launch', errorClass: 'Error', errorCode: refusal.code, httpStatus: null } }
        : { errorCode: 'spawn_failed', details: { type: 'error', code: 'spawn_failed', retryable: false, providerError: refusal } }) });
    const outcome = presentActionFailureOutcome(failure, undefined, failure.error);
    expect(outcome).toMatchObject({ reason: t('settingsProviders.errors.notEnabledOnMachineDescription'), message: null, code: failure.errorCode });
    expect(outcome.technicalDetails.map(line => line.value)).not.toContain(failure.error);
});

it('localizes a stored gateway offline refusal without repeating its English sentence', () => {
    const refusal = createProviderErrorV1('provider_gateway_machine_offline', { connectionId: 'pc_work', machineId: 'gateway-computer' });
    const failure = ActionExecuteFailureSchema.parse({
        ok: false, errorCode: 'spawn_failed', error: describeProviderRefusalV1(refusal),
        failureCause: { phase: 'session.launch', errorClass: 'Error', errorCode: refusal.code, httpStatus: null },
    });
    const outcome = presentActionFailureOutcome(failure, undefined, failure.error);
    expect(outcome).toMatchObject({ reason: t('settingsProviders.errors.gatewayMachineOfflineDescription'), message: null, code: failure.errorCode });
    expect(outcome.technicalDetails.map(line => line.value)).not.toContain(failure.error);
});

it('says why an approved second opinion asked nobody', () => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'preview_changed', effectAttempted: false,
        error: 'Who can read this, or the reviewer, changed after the preview. Nobody was asked. Preview it again, then ask.' });
    expect(presentRecordedApprovalFailure(failure)).toEqual({
        reason: t('session.collaboration.discussion.secondOpinion.previewChanged'), code: 'preview_changed' });
});

it.each([
    ['session.target_preparation', 'machine_target_not_current', 'session.startFailure.cause.admission_unavailable'],
    ['session.launch', 'filesystem_identity_custody_unavailable', 'errors.agentIsolationUnavailable'],
] as const)('reuses the Session start reason when an approved opinion could not start its reviewer (%s)', (phase, causeCode, reason) => {
    const errorCode = 'spawn_failed';
    const failureCause = { phase, errorClass: 'Error', errorCode: causeCode, httpStatus: null };
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'agent', sessionId: 'source' },
        requestedSurface: 'agent', actionId: 'discussion.second_opinion.start', actionArgs: { question: 'What would you change?' },
        summary: 'Get a second opinion', decision: { kind: 'approve', decidedAtMs: 2 },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
            serverId: 'home', sessionId: 'source', actionId: 'discussion.second_opinion.start', requestId: 'review' },
        execution: { executedAtMs: 3, ok: false, errorCode, error: errorCode, failureCause,
            details: { status: 'pending', stage: 'invite', errorCode, grantedAccountIds: [],
                discussion: { serverId: 'home', discussionId: 'private-discussion' },
                failure: { ok: false, errorCode, error: errorCode, failureCause,
                    details: { type: 'error', code: errorCode, retryable: false, launchError: {
                        kind: 'launch_error', code: failureCause.errorCode, message: 'child_not_derived', policyPath: '/private/repo',
                    } } } } },
    });
    const failure = readApprovalExecutionFailure(request);
    if (!failure) throw new Error('Missing reviewer invite refusal');
    const expected = { reason: t(reason), code: errorCode, message: null };
    expect.soft(presentActionFailureOutcome(failure, undefined, t('approvals.failureNoReason'))).toMatchObject(expected);
    expect(presentApprovalFailureOutcome(request, failure)).toMatchObject(expected);
});

it.each([
    ['machine_offline', { failure: { ok: false, errorCode: 'machine_offline', error: 'machine_offline', details: { machineId: 'studio' } } },
        'errors.machineNotAnsweringNamed'],
    ['target_unavailable', { failure: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false,
        details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine', machineId: 'studio' } } },
        'errors.machineNotAnsweringNamed'],
    ['session_not_running', {}, 'errors.sessionNotRunning'],
] as const)('says why an approved second opinion stopped (%s) and that the Agent has to ask again', (errorCode, details, reason) => {
    const request = ApprovalRequestV2Schema.parse({
        v: 2, status: 'failed', createdAtMs: 1, updatedAtMs: 3, createdBy: { surface: 'agent', sessionId: 'source' },
        requestedSurface: 'agent', actionId: 'discussion.second_opinion.start', actionArgs: null,
        summary: 'Get a second opinion', decision: { kind: 'approve', decidedAtMs: 2 },
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
            serverId: 'home', sessionId: 'source', actionId: 'discussion.second_opinion.start', requestId: 'review' },
        execution: { executedAtMs: 3, ok: false, errorCode, error: errorCode,
            details: { status: 'pending', stage: 'invite', errorCode, grantedAccountIds: [], ...details } },
    });
    const failure = readApprovalExecutionFailure(request);
    if (!failure) throw new Error('Missing second opinion refusal');
    expect(readApprovalOfflineMachineId(failure)).toBe(errorCode === 'session_not_running' ? null : 'studio');
    expect(presentApprovalFailureOutcome(request, failure, 'Studio').reason)
        .toBe(`${reason === 'errors.sessionNotRunning' ? t(reason) : t(reason, { machine: 'Studio' })} ${t('approvals.askAgentToRequestAgain')}`);
});

it('names the computer that is off when Post is pressed, without saying the outcome is unknown', () => {
    const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine', machineId: 'studio' };
    const refusal = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false } as const;
    const pressed = (details: object) => {
        try {
            requireActionSuccess({ ...refusal, details: { status: 'pending', stage: 'invite', errorCode: refusal.errorCode,
                grantedAccountIds: [], failure: { ...refusal, details } } });
        } catch (error) { return presentApprovalFailure(error); }
        throw new Error('Expected a refusal');
    };
    expect(pressed({ ...diagnostic, diagnostic, machineDisplayName: 'Studio' }))
        .toEqual({ reason: t('errors.machineNotAnsweringNamed', { machine: 'Studio' }), code: 'target_unavailable' });
    expect(pressed(diagnostic).reason).toBe(t('errors.machineNotAnswering'));
});

it('says cancelled approved work stopped before it finished, wherever its record is read', () => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    const outcome = presentActionFailureOutcome(failure, undefined, t('approvals.failureNoReason'));
    expect(outcome).toMatchObject({ reason: t('approvals.failureUnworded'), code: 'cancelled' });
    expect(presentRecordedApprovalFailure(failure)).toEqual({ reason: t('approvals.failureUnworded'), code: 'cancelled' });
});

describe('approved message to a Run', () => {
    const settled = (answer: Parameters<typeof projectApprovalExecutionFailureV2>[0]['failure']) => {
        const open = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId: 'source' },
            requestedSurface: 'agent', actionId: 'execution.run.send',
            actionArgs: { sessionId: 'source', runId: 'run-1', message: 'Go on', resume: true }, summary: 'Message a Run',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
                serverId: 'home', sessionId: 'source', actionId: 'execution.run.send', requestId: 'send' },
        });
        const request = ApprovalRequestV2Schema.parse({ ...open, status: 'failed', updatedAtMs: 3, decision: { kind: 'approve', decidedAtMs: 2 },
            execution: projectApprovalExecutionFailureV2({ request: open, failure: answer, executedAtMs: 3 }) });
        const failure = readApprovalExecutionFailure(request);
        if (!failure) throw new Error('Missing refused send');
        return { status: resolveApprovalDisplayStatus(request), outcome: presentApprovalFailureOutcome(request, failure) };
    };

    it.each(['finished', 'working', 'waiting', 'closed', 'not_continuing'] as const)('says it did not run and that nothing was sent when the Run takes none (%s)', (reason) => {
        const refusal = refuseExecutionRunSendV1(reason);
        const { status, outcome } = settled(refusal);
        expect(status).toBe('not_run');
        expect(outcome.headline).toMatch(/^Not run: /);
        expect(outcome.reason).toBe(t('toolView.actionOutcome.cause.agentToldWhatInstead'));
        // What the Agent was told stays in Technical details.
        expect(outcome.technicalDetails.map(line => line.value)).toContain(refusal.error);
    });

    it('keeps another refused input and a real abort as they are', () => {
        for (const code of ['execution_run_invalid_action_input', 'cancelled']) {
            const { status, outcome } = settled({ ok: false, errorCode: code, error: code });
            expect(status).toBe('failed');
            expect(outcome.headline).not.toMatch(/^Not run: /);
            expect(outcome.reason).not.toBe(t('toolView.actionOutcome.cause.agentToldWhatInstead'));
        }
        expect(settled({ ok: false, errorCode: 'cancelled', error: 'cancelled' }).outcome.reason).toBe(t('approvals.failureUnworded'));
    });
});

it.each([
    { name: 'received', details: { inputMessageRef: { kind: 'session',
        session: { serverId: 'home', sessionId: 'session-1' }, messageId: 'input-message',
    } }, expected: t('session.askRecord.sent') + '.' },
    { name: 'queued', details: {}, expected: t('voiceSurface.sessionSendQueued', {}) },
    { name: 'blocked', details: { waitingBehindBlockedMessage: true }, expected: t('voiceSurface.sessionSendBehindBlockedMessage') },
])('describes a $name approved message after a reply timeout', ({ name, details, expected }) => {
    const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'session_reply_timeout', error: 'session_reply_timeout',
        details: { admission: { status: 'accepted', localId: 'input-1' }, ...details } });
    const outcome = presentRecordedApprovalFailure(failure);
    expect(outcome).toMatchObject({ code: 'session_reply_timeout', reason: expect.stringContaining(expected) });
    if (name !== 'received') expect(outcome.reason).not.toContain(t('session.askRecord.sent') + '.');
});

it('shows the registry cause on a failed deployment review without a Receipt', () => {
    const details = { kind: 'deploymentImageResolutionFailure', service: 'web',
        reference: 'registry.example.test/web:missing', reason: 'deployment_image_not_found' };
    const failureCause = { phase: 'deployment.native.image.registry.deployment_image_not_found',
        errorClass: 'Error', errorCode: 'deployment_image_not_found', httpStatus: null } as const;
    const outcome = readDeploymentActionError(new HappyError('native_failed', false, { code: 'native_failed', details, failureCause }));
    expect(outcome).toMatchObject({ kind: 'refused', code: 'native_failed', failure: { details, failureCause } });
    if (outcome.kind !== 'refused' || !outcome.failure) throw new Error('Expected a failed review');
    const reason = presentActionFailureOutcome(outcome.failure, 'deployment').reason;
    expect(reason).toContain('registry.example.test/web:missing');
    expect(reason).toContain('could not find');
});

it('shows the missing Compose file in both the immediate refusal and its technical remedy', () => {
    const code = 'deployment_source_unavailable';
    const failure = ActionExecuteFailureSchema.parse({
        ok: false, errorCode: code, error: code,
        details: projectDeploymentFailureRecoveryV1({}, code),
        failureCause: projectActionFailureCauseV1({ code: 'ENOENT' }, 'deployment.source.compose_file.absent'),
    });
    const outcome = presentActionFailureOutcome(failure, 'deployment');
    expect(outcome.reason).toContain('Compose file');
    expect(outcome.recoveryAction?.destination).toBe('source');
    expect(outcome.technicalDetails).toContainEqual(expect.objectContaining({ key: 'failure-remedy', value: outcome.reason }));
});

it('says a missing connection permission once: Technical details keep the facts, not two more remedies (R7 #11)', () => {
    const failure = ActionExecuteFailureSchema.parse({
        ok: false, errorCode: 'credential_unavailable', error: 'Sign in again, then retry.',
        details: { requiredPermission: 'Pages Write' }, effectAttempted: false,
    });
    const outcome = presentActionFailureOutcome(failure, 'deployment');
    expect(outcome.reason).toBe(t('projects.deployments.platformLink.connectionRequiresPermission', { permission: 'Pages Write' }));
    const keys = outcome.technicalDetails.map(line => line.key);
    expect(keys).toContain('failure-code');
    expect(keys).not.toContain('failure-remedy');
    expect(keys).not.toContain('failure-message');
});

const response = DaemonLocalServiceLauncherStartResponseV1Schema.parse({
    protocolVersion: 1, machineId: 'machine', targetId: 'declared:lumen', status: 'failed',
    reasonCode: 'plugin_managed_service_establishment_failed',
    establishmentFailure: { cause: 'process_exited', exitCode: 1, lastStderrLine: 'Unable to bind listener' },
    snapshot: { v: 1, machineId: 'machine', updatedAt: 10, targets: [{
        id: 'declared:lumen', source: 'managed_service', machineId: 'machine', title: 'Lumen web',
        confidence: 'high', state: 'available', serviceState: 'failed', actions: ['manage'],
        sourceClass: { kind: 'managed_service', managedServiceId: 'lumen' },
        diagnostics: [{ code: 'native_service_output', severity: 'info', message: 'Unable to bind listener' }],
    }] },
});

function approval(result: unknown = response) {
    // A stored receipt has passed the settlement owner, which drops the approved input.
    return ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
            serverId: 'home', serverIdentityId: 'srv_home', sessionId: 'session',
            actionId: 'localServices.launcher.start', requestId: 'request' },
        actionId: 'localServices.launcher.start', actionArgs: { machineId: 'machine', targetId: 'declared:lumen',
            declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'Lumen web' } } },
        summary: 'Start Lumen web', decision: { kind: 'approve', decidedAtMs: 2 } })),
        status: 'executed', execution: { executedAtMs: 3, ok: true, result } });
}

describe('approval failure outcome', () => {
    it.each([ 'Review the check Run before retrying.', undefined ])('presents only the safe workflow refusal reason (%s)', (message) => {
        const failure = { errorCode: 'action_interception_rejected', error: 'PRIVATE_CHECK_DIAGNOSTIC',
            effectAttempted: false, details: { ...(message ? { message } : {}), stderr: 'PRIVATE_CHECK_DIAGNOSTIC' } };
        const outcome = presentActionFailureOutcome(failure);
        expect(outcome.reason).toBe(message ?? t('common.requestFailed'));
        expect(outcome.message).toBeNull();
        expect(outcome.code).toBe('action_interception_rejected');
        expect(JSON.stringify(outcome)).not.toContain('PRIVATE_CHECK_DIAGNOSTIC');
        expect(presentRecordedApprovalFailure(failure)).toEqual({
            reason: message ?? t('common.requestFailed'), code: 'action_interception_rejected',
        });
        const technical = presentActionFailureTechnicalDetails(failure);
        expect(technical).toEqual(expect.arrayContaining([
            { key: 'failure-code', label: t('common.error'), value: 'action_interception_rejected' },
        ]));
        expect(JSON.stringify(technical)).not.toContain('PRIVATE_CHECK_DIAGNOSTIC');
    });

    it.each([
        { wrapperCode: 'RPC_FORBIDDEN', error: 'Forbidden', errorCode: 'machine_unavailable', phase: 'rpc.admission.machine', httpStatus: 403,
            expected: 'errors.daemonUnavailableBody' as const },
        { wrapperCode: 'target_unavailable', error: 'target_unavailable', errorCode: 'upstream_error', phase: 'machine.socket.connect', httpStatus: 503,
            expected: 'errors.serverError' as const },
    ])('presents the retained $errorCode cause of a failed approved Delete through $wrapperCode', ({ wrapperCode, error, errorCode, phase, httpStatus, expected }) => {
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'machines.managed.delete',
            summary: 'Delete managed machine', actionArgs: { homeId: 'home', managedId: 'managed', intent: 'delete',
                when: 'now', expectedRevision: 4, reviewedDependencies: true },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
                serverId: 'home', accountId: 'account', machineId: 'machine', actionId: 'machines.managed.delete', requestId: 'delete-request' } });
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: wrapperCode, error,
            effectAttempted: false, failureCause: { phase, errorClass: 'Error', errorCode, httpStatus } });
        const stored = StoredApprovalRequestSchema.parse({ ...request, status: 'failed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: projectApprovalExecutionFailureV2({ request, failure, executedAtMs: 3 }) });
        const recorded = readApprovalExecutionFailure(stored);
        expect(recorded).not.toBeNull();
        const outcome = presentApprovalFailureOutcome(stored, recorded!);
        expect(outcome.reason).toBe(t(expected));
        expect(outcome.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-cause-code', value: errorCode }),
            expect.objectContaining({ key: 'failure-cause-phase', value: phase }),
            expect.objectContaining({ key: 'failure-http-status', value: String(httpStatus) }),
        ]));
        expect(presentActionFailureOutcome({ ...recorded!, errorCode: 'outcome_unknown', error: 'outcome_unknown' }).reason)
            .toBe(t('errors.scmOutcomeUnknown'));
    });

    it('directs an unconfirmed Doc suggestion back to its thread while retaining diagnostic evidence', () => {
        const artifact = buildDiscussionRequesterApprovalArtifact({ requesterAccountId: 'alice', actionId: 'doc.edit.propose',
            settle: request => ({ ...request, status: 'outcome_unknown', updatedAtMs: 30,
                decision: { kind: 'approve', decidedAtMs: 20 },
                execution: { executedAtMs: 30, ok: false, effectAttempted: true,
                    errorCode: 'approval_execution_outcome_unknown', error: 'Publication acknowledgement was lost' } }) });
        if (typeof artifact.body !== 'string') throw new Error('Expected an inline approval body');
        const parsed = approvalArtifactBodyMatchesHeaderV1(artifact.header!, artifact.body);
        if (parsed?.family !== 'built_in') throw new Error('Expected built-in approval');
        const failure = readApprovalExecutionFailure(parsed.request);
        if (!failure) throw new Error('Expected recorded failure');
        const outcome = presentApprovalFailureOutcome(parsed.request, failure);
        expect(outcome.reason).toBe(t('artifacts.browser.proposal.publicationUnknown'));
        expect(outcome.code).toBe('approval_execution_outcome_unknown');
        expect(outcome.message).toBe('Publication acknowledgement was lost');
    });
    it('presents typed command evidence without disclosing opaque command or environment data', () => {
        const failure = { errorCode: 'machine_setup_setup_failed', error: 'machine_setup_setup_failed',
            details: { kind: 'finiteCommand', phase: 'setup', step: 1, exitCode: 23, signal: 0 } };
        const outcome = presentActionFailureOutcome(failure);
        expect(outcome.reason).toBe(t('machinePresets.setup.commandStoppedWithExit', {
            step: t('projects.scripts.setup.step', { n: 2 }), code: 23,
        }));
        expect(outcome.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-phase', value: 'setup' }),
            expect.objectContaining({ key: 'failure-step', value: '2' }),
            expect.objectContaining({ key: 'failure-native-exit-code', value: '23' }),
        ]));
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'machines.setup.apply', summary: 'Apply setup',
            actionArgs: { homeId: 'home', machineId: 'machine', targets: [{ homeId: 'home', machineId: 'machine',
                desiredRevision: 0, recipePlans: [], sources: [{ kind: 'direct', setup: {} }] }] },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
                serverId: 'home', accountId: 'account', machineId: 'machine', actionId: 'machines.setup.apply', requestId: 'setup-request' } });
        const stored = StoredApprovalRequestSchema.parse({ ...request, status: 'failed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: projectApprovalExecutionFailureV2({ request, failure: { ok: false, ...failure }, executedAtMs: 3 }) });
        expect(presentApprovalFailureOutcome(stored, readApprovalExecutionFailure(stored)!).technicalDetails)
            .toContainEqual(expect.objectContaining({ key: 'failure-request-id', value: 'setup-request' }));
        const opaque = presentActionFailureOutcome({ ...failure, details: { ...failure.details,
            body: 'PRIVATE_COMMAND', env: { SECRET: 'PRIVATE_ENV' }, stdout: 'PRIVATE_OUTPUT' } });
        expect(JSON.stringify(opaque)).not.toMatch(/PRIVATE_/);
        expect(opaque.technicalDetails).not.toContainEqual(expect.objectContaining({ key: 'failure-step' }));
    });
    it.each([undefined, { exitCode: 1, stderr: 'Fatal: could not find snapshot [REDACTED]', stderrTruncated: true }])('retains the backup stream step and native evidence in direct and recorded failure Details: %j', nativeFailure => {
        const code = nativeFailure ? 'backup_failed' : 'outcome_unknown';
        const phase = nativeFailure ? 'deployment.backup.native' : 'dispatch';
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: code, error: code,
            details: { requiredFact: 'deploymentActionResult', step: nativeFailure ? 'tree' : 'backupStdin', code,
                ...(nativeFailure ? { nativeFailure } : {}) },
            failureCause: projectActionFailureCauseV1({ code }, phase) });
        const authored = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId: 'deployments.backups.run', summary: 'Back up now',
            actionArgs: { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId: 'installation',
                targetLinkId: 'target', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 },
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                serverId: 'home', accountId: 'account', machineId: 'machine', actionId: 'deployments.backups.run', requestId: 'request' } });
        const settle = (refusal: typeof failure) => StoredApprovalRequestSchema.parse({ ...authored, status: 'failed', updatedAtMs: 3,
            decision: { kind: 'approve', decidedAtMs: 2 },
            execution: projectApprovalExecutionFailureV2({ request: authored, failure: refusal, executedAtMs: 3 }) });
        const request = settle(failure);
        const recorded = readApprovalExecutionFailure(request);
        expect(recorded).not.toBeNull();
        for (const outcome of [presentActionFailureOutcome(failure, 'deployment'), presentApprovalFailureOutcome(request, recorded!)]) {
            expect(outcome.technicalDetails).toContainEqual(expect.objectContaining({ key: 'failure-phase', value: nativeFailure ? 'tree' : 'backupStdin' }));
            expect(outcome.technicalDetails).toContainEqual(expect.objectContaining({ key: 'failure-cause-phase', value: phase }));
            if (nativeFailure) expect(outcome.technicalDetails).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'failure-native-exit-code', value: '1' }),
                expect.objectContaining({ key: 'failure-native-stderr', value: nativeFailure.stderr }),
                expect.objectContaining({ key: 'failure-native-stderr-truncated', value: 'true' }),
            ]));
        }
        const untyped = presentActionFailureOutcome({ ...failure, details: { step: 'private-untyped-data' } }, 'deployment');
        expect(JSON.stringify(untyped.technicalDetails)).not.toContain('private-untyped-data');
        expect(settle({ ...failure, details: { ...failure.details as object, code: 'unrelated_failure' } }).execution).not.toHaveProperty('details');
        expect(settle({ ...failure, details: { ...failure.details as object, token: 'private-token' } }).execution).not.toHaveProperty('details');
        if (nativeFailure) expect(settle({ ...failure, details: { ...failure.details as object,
            nativeFailure: { ...nativeFailure, argv: 'private-native-argv' } } }).execution).not.toHaveProperty('details');
    });

    it('says a member Project Open refused at Machine admission needs the owner, with the codes kept in details', () => {
        const outcome = presentActionFailureOutcome({ errorCode: 'RPC_FORBIDDEN', error: 'Forbidden', effectAttempted: false,
            failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'custodian_only', httpStatus: 403 } });
        expect(outcome.reason).toBe(t('errors.custodianOnly'));
        expect(outcome.reason).not.toContain('custodian_only');
        expect(JSON.stringify(outcome.technicalDetails)).toContain('custodian_only');
        expect(JSON.stringify(outcome.technicalDetails)).toContain('rpc.admission.machine');
    });

    it('names the field a refused deployment input was rejected for, never its value', () => {
        const outcome = presentActionFailureOutcome({ errorCode: 'invalid_parameters', error: 'invalid_parameters', effectAttempted: false,
            details: { issues: [{ path: ['patch', 'definition'], code: 'invalid_union', message: 'private-value' }] } }, 'deployment');
        expect(outcome.technicalDetails).toContainEqual({ key: 'failure-field-0', label: t('approvals.failureTechnicalLabels.field'),
            value: 'patch.definition (invalid_union)' });
        expect(JSON.stringify(outcome.technicalDetails)).not.toContain('private-value');
    });

    it('presents a retained Store Domain cause like the direct Add Domain failure', () => {
        const domain = DeploymentDomainFailureDetailsV1Schema.parse({ environmentId: 'environment-private', domainId: 'domain-private',
            step: 'native_execution', requiredFact: 'caddyAdminConfig',
            remedy: 'Caddy cannot bind a public port. Use Tunnel ingress or stop the other proxy, then retry.',
            failure: { kind: 'native_effect_failed', reason: 'native_effect_failed', requiredFact: 'caddyAdminConfig',
                stepId: 'caddy-container-start', nativeCommand: { command: 'docker', phase: 'start', exitCode: 1 },
                containerExitCode: 128, containerError: 'port_in_use' } });
        const partial = DeploymentTemplateInstantiationPartialV1Schema.parse({ kind: 'partial', phase: 'domains',
            errorCode: 'native_effect_failed', environmentId: 'environment-private', savedSecrets: [], failure: domain,
            requiredFact: 'deploymentActionResult', remedy: 'The machine could not apply the address change.' });
        const failure = { errorCode: 'native_effect_failed', error: 'native_effect_failed' };
        const direct = presentActionFailureOutcome({ ...failure, details: domain }, 'deployment');
        const store = presentActionFailureOutcome({ ...failure, details: partial }, 'deployment');
        expect(store.reason).toBe(direct.reason);
        expect(store.technicalDetails).toContainEqual(expect.objectContaining({ key: 'failure-required-fact', value: 'caddyAdminConfig' }));
        expect(JSON.stringify(store.technicalDetails)).not.toMatch(/environment-private|domain-private/);
    });

    it('retains a document proposal posting refusal as readable cause and typed technical detail', () => {
        const errorCode = 'discussion_post_denied';
        const { executionOriginV1: _origin, settledReceiptV1: _facts, ...started } = approval();
        const request = ApprovalRequestV1Schema.parse({ ...started, v: 1, status: 'failed', actionId: 'doc.edit.propose',
            execution: { executedAtMs: 3, ok: false, errorCode, error: errorCode } });
        const failure = readApprovalExecutionFailure(request);
        expect(failure).not.toBeNull();
        const outcome = presentApprovalFailureOutcome(request, failure!);
        expect(outcome.reason).toBe(t('errors.permissionDenied'));
        expect(outcome.code).toBe(errorCode);
        expect(outcome.technicalDetails).toContainEqual(expect.objectContaining({ key: 'failure-code', value: errorCode }));
    });

    it('renders terminal receipt recovery without exposing its receipt coordinates', () => {
        const details = { ok: true, environmentId: 'environment-private', revision: 4,
            deploymentId: 'receipt-private', deploymentRevision: 2, state: 'outcome_unknown',
            requiredFact: 'deploymentActionResult', remedy: 'Confirm the previous deployment result before retrying.' };
        const lines = presentActionFailureTechnicalDetails({ errorCode: 'outcome_unknown', error: 'outcome_unknown', details });
        expect(lines).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-required-fact', value: details.requiredFact }),
            expect.objectContaining({ key: 'failure-remedy', value: details.remedy }),
        ]));
        expect(JSON.stringify(lines)).not.toMatch(/environment-private|receipt-private/);
        expect(presentActionFailureTechnicalDetails({ errorCode: 'outcome_unknown', error: 'outcome_unknown',
            details: { ...details, credential: 'secret-must-not-render' } })).not.toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'failure-remedy', value: details.remedy }),
            ]));
    });

    it.each(['domainIngress', 'managedServiceDocker'])('names the Domain that stopped retirement and keeps source fact %s and its remedy', requiredFact => {
        const details = { environmentId: 'environment-private', domainId: 'domain-private', domainHostname: 'tools.example.test',
            step: 'removeDomain', partial: true, requiredFact, remedy: 'Restore ingress and retry Stop and remove.' };
        expect(DeploymentDomainFailureDetailsV1Schema.parse(details)).toEqual(details);
        expect(DeploymentDomainFailureDetailsV1Schema.safeParse({ ...details, requiredFact: undefined }).success).toBe(false);
        const outcome = presentApprovalFailureOutcome(approval(), { ok: false,
            errorCode: 'deployment_domain_native_unavailable', error: 'deployment_domain_native_unavailable', details });
        expect(outcome.reason).toContain('tools.example.test');
        expect(outcome.reason).toContain(details.remedy);
        expect(outcome.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-required-fact', value: requiredFact }),
            expect.objectContaining({ key: 'failure-phase', value: 'removeDomain' }),
        ]));
        expect(JSON.stringify(outcome.technicalDetails)).not.toContain('-private');
        const { domainHostname: _hostname, ...unreadableDomain } = details;
        expect(DeploymentDomainFailureDetailsV1Schema.parse(unreadableDomain)).toEqual(unreadableDomain);
        expect(presentApprovalFailureOutcome(approval(), { ok: false,
            errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable', details: unreadableDomain }).reason)
            .toBe(`${details.domainId} · ${details.remedy}`);
    });

    it('shows what remains when final Environment removal fails after native teardown', () => {
        const details = { environmentId: 'environment-private', step: 'removeEnvironment', partial: true,
            requiredFact: 'environmentRemoval', remedy: 'The Environment remains. Restore its Home connection and retry removal.' };
        const outcome = presentApprovalFailureOutcome(approval(), { ok: false,
            errorCode: 'deployment_conflict', error: 'deployment_conflict', details });
        expect(outcome.reason).toBe(details.remedy);
        expect(outcome.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-required-fact', value: details.requiredFact }),
            expect.objectContaining({ key: 'failure-phase', value: details.step }),
            expect.objectContaining({ key: 'failure-remedy', value: details.remedy }),
        ]));
    });

    it('uses the projected recovery as the summary when a Domain refusal has only a machine code', () => {
        const details = DeploymentDomainFailureDetailsV1Schema.parse({ environmentId: 'environment', domainId: 'domain',
            step: 'native_execution', requiredFact: 'cloudflarePreparation',
            remedy: 'Inspect the selected Cloudflare tunnel and its owned hostname routes, then review the Domain operation again.' });
        const outcome = presentApprovalFailureOutcome(approval(), { ok: false,
            errorCode: 'invalid_provider_output', error: 'invalid_provider_output', details });
        expect(outcome.reason).toBe(outcome.technicalDetails.find(line => line.key === 'failure-remedy')?.value);
        expect(outcome.reason).toBe(details.remedy);
    });

    it('prefers the typed private-placement refusal to generic stored recovery', () => {
        const errorCode = 'private_scope_unenforceable';
        const remedy = projectDeploymentFailureRecoveryV1({}, 'invalid_provider_output').remedy;
        const details = DeploymentDomainFailureDetailsV1Schema.parse({
            environmentId: 'environment', domainId: 'domain', step: 'native_execution',
            requiredFact: 'reachabilityPosture', remedy,
        });
        const refusal = readDeploymentRefusalRecoveryV1(errorCode, details);
        expect(refusal?.remedy).toBeDefined();
        expect(refusal?.remedy).not.toBe(remedy);
        expect(presentActionFailureOutcome({ errorCode, error: errorCode, details }, 'deployment').reason).toBe(refusal?.remedy);
    });

    it.each(['deployment_content_unavailable', 'deployment_unavailable', 'unsupported', 'deployment_in_progress'])(
        'renders shared recovery for the bare %s refusal', errorCode => {
            const remedy = readDeploymentRefusalRecoveryV1(errorCode)!.remedy;
            expect(presentActionFailureOutcome({ errorCode, error: errorCode }, 'deployment').reason).toBe(remedy);
            const lines = presentActionFailureTechnicalDetails({ errorCode, error: errorCode }, 'deployment');
            expect(lines).toEqual(expect.arrayContaining([
                expect.objectContaining({ key: 'failure-required-fact', value: 'deploymentActionResult' }),
                expect.objectContaining({ key: 'failure-remedy', value: remedy }),
            ]));
        });

    it('retains typed native cause, effect and recovery facts without exposing receipt identities', () => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'native_failed', error: 'native_failed',
            details: DeploymentExecutionFailureDetailsV1Schema.parse({ serverId: 'home-private', environmentId: 'environment-private',
                targetLinkId: 'target-private', deploymentId: 'receipt-private', failure: {
                    code: 'native_failed', phase: 'activate', effectAttempted: true,
                    failureCause: { phase: 'deployment.activate', errorClass: 'Error', errorCode: 'EACCES', httpStatus: 403 },
                    remedy: 'Review the deployment target and try again.',
                } }) });
        const outcome = presentApprovalFailureOutcome(approval(), failure);
        expect(outcome.technicalDetails?.map(line => line.value)).toEqual(expect.arrayContaining([
            'activate', 'deployment.activate', 'Error', 'EACCES', '403', 'true',
            'Review the deployment target and try again.',
        ]));
        expect(JSON.stringify(outcome.technicalDetails)).not.toContain('-private');
    });

    it('keeps the strongest source-admission fact and recovery rather than the generic receipt advice', () => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'deployment_source_unavailable', error: 'deployment_source_unavailable',
            details: DeploymentExecutionFailureDetailsV1Schema.parse({ serverId: 'home', environmentId: 'environment',
                targetLinkId: 'target', deploymentId: 'receipt', failure: { code: 'deployment_source_unavailable', phase: 'source',
                    effectAttempted: false, remedy: 'Generic recovery advice',
                    sourceAdmission: { phase: 'deployment_source_admission', reason: 'requester_workspace_requires_owner',
                        requiredFact: 'unrestricted_workspace_requester', remedy: 'run_from_authorized_host' } } }) });
        const values = presentApprovalFailureOutcome(approval(), failure).technicalDetails?.map(line => line.value);
        expect(values).toEqual(expect.arrayContaining(['deployment_source_admission', 'requester_workspace_requires_owner', 'false', 'unrestricted_workspace_requester', 'run_from_authorized_host']));
        expect(values).not.toContain('Generic recovery advice');
    });

    it('shows direct source-admission recovery before a deployment receipt exists', () => {
        const details = DeploymentSourceAdmissionFailureV1Schema.parse({ phase: 'deployment_source_admission',
            reason: 'requester_authority_unavailable', requiredFact: 'verified_root_requester', remedy: 'retry_original_request' });
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'agent_isolation_unavailable',
            error: 'agent_isolation_unavailable', effectAttempted: false, details });
        const values = presentApprovalFailureOutcome(approval(), failure).technicalDetails.map(line => line.value);
        expect(values).toEqual(expect.arrayContaining(['deployment_source_admission', 'requester_authority_unavailable',
            'false', 'verified_root_requester', 'retry_original_request']));
        expect(JSON.stringify(presentApprovalFailureOutcome(approval(), { ...failure,
            details: { ...details, credential: 'secret-must-not-render' } }).technicalDetails))
            .not.toContain('secret-must-not-render');
    });

    it('shows the conflict fact and current revision while dropping arbitrary untyped details', () => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict',
            effectAttempted: false, details: DeploymentReviewConflictFailureDetailsV1Schema.parse({ serverId: 'home',
                environmentId: 'environment', targetLinkId: 'target', requiredFact: 'currentEnvironmentRevision',
                currentEnvironmentRevision: 9, remedy: 'Review the latest environment and try again.' }) });
        expect(presentApprovalFailureOutcome(approval(), failure).technicalDetails?.map(line => line.value))
            .toEqual(expect.arrayContaining(['false', 'currentEnvironmentRevision', '9', 'Review the latest environment and try again.']));
        expect(JSON.stringify(presentApprovalFailureOutcome(approval(), { ...failure,
            details: { requiredFact: 'currentEnvironmentRevision', credential: 'secret-must-not-render' } }).technicalDetails)).not.toContain('secret-must-not-render');
    });

    it('uses the native domain fact and remedy without rendering operation routing metadata', () => {
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'native_effect_failed', error: 'native_effect_failed',
            effectAttempted: true, details: DeploymentDomainFailureDetailsV1Schema.parse({ environmentId: 'environment-private',
                domainId: 'domain-private', step: 'native_execution', requiredFact: 'caddyListeners',
                failure: { kind: 'native_effect_failed', reason: 'port_in_use', requiredFact: 'caddyListeners', errorCode: 'EADDRINUSE', port: 443 },
                remedy: 'Free the listener port and try again.' }) });
        const lines = presentApprovalFailureOutcome(approval(), failure).technicalDetails;
        expect(lines?.map(line => line.value)).toEqual(expect.arrayContaining(['native_execution', 'true', 'caddyListeners',
            'port_in_use', 'EADDRINUSE', 'Free the listener port and try again.']));
        expect(JSON.stringify(lines)).not.toContain('-private');
    });

    it('carries the stored native start reason and output to the settled approval outcome', () => {
        const request = approval();
        const failure = readApprovalExecutionFailure(request);
        expect(failure?.errorCode).toBe(response.reasonCode);
        if (!failure) throw new Error('Missing native failure');
        const outcome = presentApprovalFailureOutcome(request, failure);
        expect(outcome.reason).toBe('Lumen web stopped before it was ready.');
        expect(outcome).toMatchObject({ code: response.reasonCode, serviceStartFailure: {
            reasonCode: response.reasonCode, serviceName: 'Lumen web', establishmentFailure: response.establishmentFailure,
            recovery: { kind: 'reviewOutput', lines: ['Unable to bind listener'] },
        } });
        expect(outcome.reason).not.toContain(response.reasonCode!);
    });

    it('retains the typed reason and last output when the post-start feed could not be read', () => {
        const request = approval({ ...response, snapshot: { ...response.snapshot, targets: [] } });
        const failure = readApprovalExecutionFailure(request);
        if (!failure) throw new Error('Missing native failure');
        expect(presentApprovalFailureOutcome(request, failure)).toMatchObject({
            reason: 'Lumen web stopped before it was ready.',
            serviceStartFailure: { serviceName: 'Lumen web', establishmentFailure: response.establishmentFailure,
                recovery: { kind: 'reviewOutput', lines: ['Unable to bind listener'] } },
        });
    });

    it('does not borrow a start failure from another Machine or a successful start', () => {
        const request = approval();
        const failure = readApprovalExecutionFailure(request);
        if (!failure) throw new Error('Missing native failure');
        for (const result of [
            { ...response, machineId: 'other', snapshot: { ...response.snapshot, machineId: 'other', targets: [] } },
            { ...response, targetId: 'other' },
            { ...response, status: 'succeeded', reasonCode: undefined, establishmentFailure: undefined },
        ]) {
            const outcome = presentApprovalFailureOutcome(approval(result), failure);
            expect(outcome).not.toHaveProperty('serviceStartFailure');
            expect(outcome.reason).toBeNull();
        }
    });
});

/** A settled confidential fill as the executor records it (QA-D26B row 4). */
function settledConfidentialFill(result: unknown) {
    return ApprovalRequestV2Schema.parse({ v: 2, status: 'executed', createdAtMs: 1, updatedAtMs: 3,
        createdBy: { surface: 'system', sessionId: 'session-1' }, requestedSurface: 'ui',
        actionId: 'browser.automation.secret.fill', summary: 'Sign in',
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
            serverId: 'server-1', serverIdentityId: 'srv_home', sessionId: 'session-1', machineId: 'machine-1',
            target: { kind: 'session', sessionId: 'session-1' }, actionId: 'browser.automation.secret.fill', requestId: 'operation-1' },
        actionArgs: { serverId: 'server-1', sessionId: 'session-1', machineId: 'machine-1', purpose: 'Sign in',
            browserSessionId: 'browser-1', viewId: 'view-1', tabId: 'tab-1', frameId: 'frame-1',
            documentId: 'document-1', navigationGeneration: 1, origin: 'https://example.com',
            field: { fieldId: 'password', focusId: 'focus-1', locator: '#password' } },
        decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
        execution: { executedAtMs: 3, effectAttempted: true, ok: true, result } });
}

describe('approved Session start', () => {
    const settled = (execution: Record<string, unknown>) => ApprovalRequestV1Schema.parse({ v: 1,
        status: execution.ok ? 'executed' : 'failed', createdAtMs: 1, updatedAtMs: 2,
        createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
        actionId: 'session.spawn_new', actionArgs: {}, summary: 'Create a Session',
        decision: { kind: 'approve', decidedAtMs: 2 }, execution: { executedAtMs: 3, ...execution } });

    it('does not read as run while nobody confirmed the new Session', () => {
        const status = (outcome: string) => resolveApprovalDisplayStatus(settled({ ok: true,
            result: { type: 'pending', retryWithSameCreationKey: true, outcome } }));
        expect(status('unknown')).toBe('outcome_unknown');
        expect(status('accepted')).toBe('executed');
    });

    it.each(['as its code', 'as its cause'])('says why the project files could not be copied, recorded %s', (recorded) => {
        const code = 'workspace_sync_requester_link_unavailable';
        const errorCode = recorded === 'as its code' ? code : 'target_unavailable';
        const outcome = presentApprovalFailureOutcome(settled({ ok: false, errorCode, error: errorCode }), { ok: false,
            errorCode, error: errorCode, effectAttempted: false, failureCause: { phase: 'workspace_sync.relationship_owner.select',
                errorClass: 'Error', errorCode: code, httpStatus: null } });
        expect(outcome.reason).toBe(t('workspaceSync.error.requesterLinkUnavailable'));
        expect(outcome.technicalDetails.map(line => line.value)).toContain(code);
    });
});

describe('runtime refusal outcome', () => {
    it('shows the withdrawn API token recovery for a stale Ask', () => {
        expect(presentRecordedApprovalFailure({ errorCode: 'approval_stale', error: 'approval_stale',
            details: { reason: 'credential_not_current' } }).reason).toBe(t('approvals.staleCredentialNotCurrent'));
    });

    it('says the asking Session was stopped or changed when a stale approval names that reason', () => {
        expect(presentRecordedApprovalFailure({ errorCode: 'approval_stale', error: 'approval_stale',
            details: { reason: 'session_changed' } }).reason).toBe(t('approvals.staleSessionChanged'));
        expect(presentRecordedApprovalFailure({ errorCode: 'approval_stale', error: 'approval_stale',
            details: { reason: 'home_changed' } }).reason).toBe(t('approvals.staleFailure'));
    });

    it('asks for a new request when the Profile an approval showed has changed or was never recorded', () => {
        const refused = { errorCode: 'spawn_failed', error: 'spawn_failed', details: { launchError: { kind: 'launch_error',
            code: 'profile_launch_unavailable', message: 'changed after selection',
            profileRefusal: { profileId: 'work', reason: 'profile_changed' } } } };
        expect(presentRecordedApprovalFailure(refused).reason).toBe(t('approvals.staleProfileChanged'));
        expect(presentRecordedApprovalFailure({ errorCode: 'approval_stale', error: 'approval_stale',
            details: { reason: 'launch_profile_unrecorded' } }).reason).toBe(t('approvals.staleProfileChanged'));
        // Any other Profile refusal keeps its own explanation.
        expect(presentRecordedApprovalFailure({ ...refused, details: { launchError: { ...refused.details.launchError,
            profileRefusal: { profileId: 'work', reason: 'profile_target_incompatible' } } } }).reason)
            .not.toBe(t('approvals.staleProfileChanged'));
    });

    it('asks for a new request when an update changed what the approved one needs', () => {
        expect(presentRecordedApprovalFailure({ errorCode: 'approval_stale', error: 'approval_stale',
            details: { reason: 'input_outdated' } }).reason).toBe(t('approvals.staleInputOutdated'));
    });

    it('says why an approved Browser open failed, from the refusal\'s own reason, with no raw code as the reason', () => {
        const request = ApprovalRequestV1Schema.parse({ v: 1, status: 'failed', createdAtMs: 1, updatedAtMs: 2,
            createdBy: { surface: 'agent', sessionId: 'session' }, requestedSurface: 'agent',
            actionId: 'browser.workspace.open', actionArgs: { scopeId: 'session',
                target: { kind: 'externalUrl', targetId: 'agent-target', url: 'https://en.wikipedia.org/wiki/Price_point' } },
            summary: 'Open en.wikipedia.org in the Browser', decision: { kind: 'approve', decidedAtMs: 2 },
            execution: { executedAtMs: 3, ok: false, errorCode: 'runtime_action_disabled',
                error: 'runtime_action_disabled:browser:browser_view_unavailable' } });
        const failure = readApprovalExecutionFailure(request);
        if (!failure) throw new Error('Missing failed open');
        const outcome = presentApprovalFailureOutcome(request, failure);
        expect(outcome.reason).toBe(t('localServices.actions.failure.browserViewUnavailable'));
        // The executor's own words stay in Technical details.
        expect(outcome.technicalDetails.map(line => line.value)).toContain('runtime_action_disabled:browser:browser_view_unavailable');
    });
});

describe('confidential fill outcome', () => {
    it('names a refused entry by what happened, not as an unexplained failed Action', () => {
        const request = settledConfidentialFill({ status: 'refused', code: 'target_changed' });
        const failure = readApprovalExecutionFailure(request);
        if (!failure) throw new Error('Missing refused fill');
        const outcome = presentApprovalFailureOutcome(request, failure);
        expect(outcome.headline).toBe('The target changed. Review it again before entering a credential.');
        expect(outcome.reason).toBe('Nothing was entered.');
    });

    it('keeps a refusal without its own detail to one sentence', () => {
        const request = settledConfidentialFill({ status: 'refused', code: 'target_unavailable' });
        const failure = readApprovalExecutionFailure(request);
        if (!failure) throw new Error('Missing refused fill');
        const outcome = presentApprovalFailureOutcome(request, failure);
        expect(outcome.headline).toBe('The credential was not entered. Review the target or Saved Secret and request entry again.');
        expect(outcome.reason).toBeNull();
    });

    it('gives the request a status that follows the recorded entry outcome', () => {
        const status = (result: unknown) => formatApprovalStatusLabel(resolveApprovalDisplayStatus(settledConfidentialFill(result)));
        expect(status({ status: 'refused', code: 'target_changed' })).toBe('Not entered');
        expect(status({ status: 'canceled', code: 'canceled' })).toBe('Canceled');
        expect(status({ status: 'unknown', code: 'delivery_unknown' })).toBe('Outcome unknown');
        expect(status({ status: 'filled', code: 'filled' })).toBe('Executed');
    });
});

describe('deploy refused for missing required secrets', () => {
    it('names the secrets without values as the reason, and only for the typed deployment refusal', () => {
        const failure = { ok: false as const, errorCode: 'secret_missing', error: 'secret_missing',
            details: { deployable: false, missingRequiredSecretNames: ['DATABASE_URL', 'STRIPE_KEY'] } };
        const reason = presentActionFailureOutcome(failure, 'deployment').reason;
        expect(reason).toContain('DATABASE_URL');
        expect(reason).toContain('STRIPE_KEY');
        expect(presentActionFailureOutcome({ ...failure, details: { names: ['DATABASE_URL'] } }, 'deployment').reason ?? '')
            .not.toContain('DATABASE_URL');
    });
});

 it('shows the private checkout recovery retained by Project Open', () => {
    const failure = { errorCode: 'workspace_private_checkout_required', error: 'workspace_private_checkout_required',
      details: { kind: 'refused', code: 'workspace_private_checkout_required', effectAttempted: false,
        remediation: { kind: 'confirmation_required', action: 'projects.open',
          label: 'Open your own private checkout using projects.open with clone.' } } };
    expect(presentActionFailureOutcome(failure).reason).toBe(failure.details.remediation.label);
 });

describe('approval failure Technical details', () => {
    it('names a code once: a cause code equal to the Error code is not repeated (W33 G04)', () => {
        const lines = presentActionFailureTechnicalDetails({ errorCode: 'machine_target_not_current',
            error: 'Machine 3d46d1fe RPC target refused: requester_unavailable',
            failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'machine_target_not_current', httpStatus: null } });
        expect(lines.filter(line => line.value === 'machine_target_not_current')).toHaveLength(1);
        expect(lines.find(line => line.key === 'failure-cause-phase')?.value).toBe('dispatch');
    });

    it('keeps a cause code that differs from the Error code', () => {
        const lines = presentActionFailureTechnicalDetails({ errorCode: 'action_failed', error: 'action_failed',
            failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'machine_offline', httpStatus: null } });
        expect(lines.find(line => line.key === 'failure-cause-code')?.value).toBe('machine_offline');
    });
});
