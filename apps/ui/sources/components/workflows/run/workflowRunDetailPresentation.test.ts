import { DEPLOYMENT_VERSION_ALLOCATION_CHANGED_REASON_V1, DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1, DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { WORK_SPENDING_LIMIT_REACHED_V1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { describe, expect, it } from 'vitest';
import { WORKFLOW_STEP_STOPPED_BY_PERSON, WorkflowProgressEnvelopeV1Schema, WorkflowRunOriginV1Schema, WORKFLOW_CODE_TIMEOUT_PHASE_V1, WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1, WORKFLOW_RUN_STATES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowCopyV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectWorkflowInvocationStructure } from './workflowInvocationStructure';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { createWorkflowRunReleaseScene } from '@/dev/testkit/render/workflowRunDesignScene';
import { createWorkflowDiscussionRoundFixture } from '../../../../../../packages/protocol/testkit/workflowDiscussionRound';

import {
    createWorkflowInvocationIndexFixture,
    createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';

import {
    describeWorkflowInvocationLifecycle,
    describeWorkflowRunState,
    isTerminalWorkflowRunState,
    summarizeWorkflowInvocationCoverage,
} from '@/components/workflows/presentation/workflowLifecyclePresentation';

import { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings, SUPPORTED_LANGUAGE_CODES, t } from '@/text';
import { describeWorkflowStepProviderRefusalV1, describeWorkflowStepSignInRefusalV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { describeKnownWorkflowRunFailure, describeWorkflowStepStop, presentWorkflowStepFailure, resolveWorkflowProblemPresentation, resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { presentExecutionRunFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { resolveManagedMachineWorkStatus } from '@/components/work/status/resolveWorkStatusTone';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ActionApprovalRequestCreatedResultSchema, SAVED_CONTENT_AUTHORSHIP_REQUIRED } from '@happier-dev/protocol/actions/actionExecutionResult';
import { OTHER_PERSON_MACHINE_REACH_ERROR_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ACTION_INVOKE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';

import {
    canOfferWorkflowInvocationReattach,
    describeWorkflowInvocationCause,
    describeWorkflowRunFailedStep,
    describeWorkflowSetupOutcome,
    formatWorkflowRunOriginLabel,
    formatWorkflowRunOutcomeLabel,
    formatWorkflowRunOutcomeSentence,
    formatWorkflowRunOutcomeLine,
    formatWorkflowRunConsequenceSentence,
    isObservedCompletionTransition,
    projectWorkflowInvocationRecovery,
    resolveWorkflowRecoveryChoices,
    projectWorkflowRunFailure,
    selectWorkflowRunFailureInvocation,
    formatWorkflowRunFailureCauseLine,
    selectWorkflowRunApprovalPresentation,
    readQuietWorkflowRunRowSubtitle,
} from './workflowRunDetailPresentation';

it.each([
    { sessionPlacement: undefined, suffix: '' },
    { sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'check-machine' } }, suffix: ' · Runs on Check laptop' },
    { sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'sandbox' }, suffix: ' · Uses sandbox compute' },
    { sessionPlacement: { kind: 'machine', target: { serverId: 'home', machineId: 'check-machine' }, configuredSandbox: {
        kind: 'sandbox', configuredSandboxId: 'configured', presetId: 'sandbox', lifecycle: 'fresh',
        provisioner: { pluginId: 'example.sandboxes', localId: 'sandbox' },
    } }, suffix: ' · Uses sandbox compute' },
    { sessionPlacement: { kind: 'managed' }, suffix: '' },
] as const)('keeps quiet History placement honest from the opened Run target ($sessionPlacement.kind)', ({ sessionPlacement, suffix }) => {
    const summary = createWorkflowRunSummaryFixture({ state: 'skipped', skippedReason: 'no_work', machineId: 'check-machine',
        where: { machineId: 'check-machine', directory: '/repo', sessionPlacement } });
    expect(readQuietWorkflowRunRowSubtitle(summary, 'Check laptop')).toBe(`Nothing to do${suffix}`);
    if (sessionPlacement?.kind === 'machine' && !('configuredSandbox' in sessionPlacement)) {
        expect(readQuietWorkflowRunRowSubtitle(summary)).toBe('Nothing to do');
    }
    expect(readQuietWorkflowRunRowSubtitle({ ...summary, where: null })).toBe('Nothing to do');
    expect(readQuietWorkflowRunRowSubtitle({ ...summary, state: 'running' })).toBeNull();
});

it.each(['skipped', 'succeeded'] as const)('leaves a Run row to its status when a Run that ended %s had a failed step', state => {
    expect(readQuietWorkflowRunRowSubtitle(createWorkflowRunSummaryFixture({
        state, skippedReason: state === 'skipped' ? 'no_work' : undefined, hasFailedSteps: true }))).toBeNull();
});

it('says in a Run row that its Bot was paused', () => {
    const summary = createWorkflowRunSummaryFixture({ state: 'skipped', errorCode: 'bot_paused' });
    expect(readQuietWorkflowRunRowSubtitle(summary)).toBe(t('workflows.problem.botPaused'));
});

it('says in a Run row that only a person may answer the question, not the refusal code', () => {
    const summary = { ...createWorkflowRunSummaryFixture({ state: 'skipped', skippedReason: 'no_work' }), skippedSummary: 'question_kind_unknown' };
    expect(readQuietWorkflowRunRowSubtitle(summary)).toBe(t('askSomebody.needsPerson.question'));
});

it('says in a Run row that a schedule did not run because its monthly limit was reached', () => {
    const summary = createWorkflowRunSummaryFixture({ state: 'skipped', errorCode: WORK_SPENDING_LIMIT_REACHED_V1 });
    expect(readQuietWorkflowRunRowSubtitle(summary)).toBe(t('stayInCharge.limitMonthlySkipped'));
});

it('says in a Run row that the work is done but its answer never reached the chat', () => {
    const summary = createWorkflowRunSummaryFixture({ state: 'succeeded', answerUndelivered: true });
    expect(readQuietWorkflowRunRowSubtitle(summary)).toBe('Done. The answer wasn’t delivered');
    expect(readQuietWorkflowRunRowSubtitle(createWorkflowRunSummaryFixture({ state: 'succeeded' }))).toBeNull();
});

it.each([0, 1, 2])('presents the observed agent turn count in quiet History (%s)', count => {
    const summary = {
        ...createWorkflowRunSummaryFixture({ state: 'skipped', skippedReason: 'no_work' }),
        observedAgentTurns: count,
    };
    expect(readQuietWorkflowRunRowSubtitle(summary)).toBe(`Nothing to do · ${count} agent ${count === 1 ? 'turn' : 'turns'}`);
});

it.each(['discussion.invite', formatQualifiedPluginActionId({ pluginId: 'external.check', localId: 'check' })])('FIX250 presents each retained %s approval once, leaving publication custody in F2', actionId => {
    const waiting = ['first', 'second'].map(id => createWorkflowInvocationIndexFixture({ id, lifecycle: 'waiting_for_approval' }));
    const requests = ['approval-a', 'approval-b', 'publication'].map(artifactId => ({ artifactId, serverId: 'server-a' }));
    const progressByInvocationId = new Map(waiting.map((invocation, index) => [invocation.id,
        WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0',
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'analyze', scope: [] },
            execution: { kind: 'action', actionId, actionRequestId: `request-${index}`, localInputId: `input-${index}`, input: {},
                output: ActionApprovalRequestCreatedResultSchema.parse({ kind: 'approval_request_created',
                    artifactId: requests[index]!.artifactId, actionId: actionId === 'discussion.invite' ? actionId : ACTION_INVOKE_ACTION_ID_V1 }) },
        })]));
    const selected = selectWorkflowRunApprovalPresentation({ requests, waitingInvocations: waiting, progressByInvocationId });
    expect([...selected.byInvocationId]).toEqual([[waiting[0]!.id, requests[0]], [waiting[1]!.id, requests[1]]]);
    expect(selected.unassigned).toEqual([requests[2]]);
    expect(selected.byInvocationId.size + selected.unassigned.length).toBe(requests.length);
    expect(selectWorkflowRunApprovalPresentation({ requests, waitingInvocations: waiting }).unassigned).toEqual(requests);
    expect(selectWorkflowRunApprovalPresentation({ requests,
        waitingInvocations: waiting.map(row => ({ ...row, lifecycle: 'completed' })), progressByInvocationId }).unassigned).toEqual(requests);
});

describe('managed workflow Run presentation', () => {
    it('names a Session start from its typed trigger cause in the Run header', () => {
        const origin = WorkflowRunOriginV1Schema.parse({
            kind: 'automation', automationId: 'automation-1',
            cause: {
                kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId: 'trigger-1', triggerRevision: 0,
                occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', occurredAt: 1_700_000_000_000,
                evidence: { event: 'sessionStarted', sourceSessionId: 'session-1', policy: { kind: 'everyMatch' } },
            },
        });

        expect(formatWorkflowRunOriginLabel(origin)).toContain(t('automations.pluralEditor.lifecycleEvent.sessionStarted'));
    });

    it.each(['direct', 'automation'] as const)('presents the unavailable Skill in a %s Run', kind => {
        const code = 'content_unreadable';
        const message = 'Detached Run skill preparation failed: content_unreadable.';
        const origin = WorkflowRunOriginV1Schema.parse(kind === 'direct' ? { kind } : { kind, automationId: 'schedule' });
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code, origin });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'work', scope: [] }, reason: { code, message } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code,
            headline: kind === 'direct' ? `${t('artifacts.teamReferences.kinds.skill')} · ${t('artifacts.notFoundReason')}` : message,
        });
    });

    it('shows why preparation failed on the invocation and on the Run before invocation data arrives', () => {
        const code = 'workflow_step_preparation_failed';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'work', scope: [] }, reason: { code } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        const runProblem = resolveWorkflowRunProblemPresentation(run);
        expect(runProblem).toMatchObject({ code, message: 'Happier couldn’t prepare this step. No input was sent to the agent.' });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, headline: runProblem?.message });
    });

    it.each([undefined, 'machine_access_withdrawn'])('says on the step, as on its Run, that the computer was taken away (recorded text: %s)', message => {
        const code = 'machine_access_withdrawn';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'second', scope: [] }, reason: { code, ...(message ? { message } : {}) } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, headline: t('session.machineNoLongerAvailable') });
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(t('session.machineNoLongerAvailable'));
    });

    it.each([{}, { nativeErrorReason: 'before_possible_reply' }])('never says a Code step that ran out of time cannot have done anything (%o)', (recorded) => {
        const code = 'code_step_timeout';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'code', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'check', scope: [] }, reason: { code, message: 'Code step timed out after 60000ms.',
                failureCause: { phase: WORKFLOW_CODE_TIMEOUT_PHASE_V1, errorClass: 'Error', errorCode: code, httpStatus: null,
                    ...recorded } } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, headline: t('workflows.invocationState.outcome_uncertain') });
        // The Run's own line has only the code.
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(t('workflows.recovery.stepTimedOut'));
    });

    it.each([
        ['net::ERR_CONNECTION_REFUSED', 'refused'], ['net::ERR_NAME_NOT_RESOLVED', 'unknownAddress'],
        ['net::ERR_CONNECTION_RESET', 'cut'], ['net::ERR_EMPTY_RESPONSE', 'cut'],
        ['net::ERR_CERT_AUTHORITY_INVALID', 'notSecure'], ['net::ERR_SSL_PROTOCOL_ERROR', 'notSecure'],
        ['net::ERR_CONNECTION_TIMED_OUT', 'timedOut'], ['net::ERR_ADDRESS_UNREACHABLE', 'notOpened'],
        ['navigation_timeout', 'timedOut'], ['navigation_download', 'download'],
        ['10000', null],
    ] as const)('says why the browser couldn’t open a step’s page (%s)', (recorded, sentence) => {
        const code = 'adapter_unavailable';
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'open', scope: [] },
            execution: { kind: 'action', localInputId: 'input', actionId: 'browser.navigate', actionRequestId: 'request',
                input: { kind: 'navigate', url: 'https://www.shop.example/cart?key=secret#top' } },
            reason: { code, message: 'Chromium could not load the requested website.', failureCause: { phase: 'browser.navigate',
                errorClass: 'Error', errorCode: code, httpStatus: null,
                ...(recorded.startsWith('navigation_') ? { nativeErrorReason: recorded } : { nativeErrorCode: recorded }) } } });
        const { failureCause } = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
            invocation, progress, machineHomeDirectory: null });
        const headline = failureCause?.kind === 'reported_failure' ? failureCause.headline : null;
        const known = (['refused', 'unknownAddress', 'cut', 'notSecure', 'download', 'timedOut', 'notOpened'] as const)
            .find((key) => headline === t(`workflows.recovery.pageNotOpened.${key}`, { address: 'shop.example/cart' })) ?? null;
        expect(known).toBe(sentence);
        // A surface with room for one sentence has the reason without the step's address.
        if (sentence !== null) expect(describeWorkflowStepStop(progress.reason!, null))
            .toBe(t(`workflows.recovery.pageNotOpened.${sentence}`, { address: null }));
    });

    it.each([
        { actionId: 'session.user_action.answer', cause: 'workflows.recovery.answerCameTooLate' },
        { actionId: 'session.permission.respond', cause: 'workflows.recovery.answerCameTooLate' },
        { actionId: 'session.status.get', cause: null },
    ] as const)('says that a late answer was skipped, only on the step that answers ($actionId)', ({ actionId, cause }) => {
        expect(describeWorkflowInvocationCause({ lifecycle: 'skipped', reasonCode: 'stale', blockLabel: 'Answer', blockKind: 'action',
            execution: { kind: 'action', actionId } as WorkflowProgressEnvelopeV1['execution'] })).toBe(cause === null ? null : t(cause));
    });

    it.each([
        ['question_kind_unknown', 'question'], ['question_lasting', 'question'], ['permission_requires_person', 'question'],
        ['question_secret', 'secret'], ['question_money', 'money'], ['question_customer_message', 'customers'],
        // Refused because of who asked, not because of the question.
        ['present_user_required', null],
    ] as const)('says that a person has to answer a question a step may not (%s)', (errorCode, words) => {
        const code = 'present_user_required';
        const sentence = words === null ? t('askSomebody.needsPerson.action') : t(`askSomebody.needsPerson.${words}`);
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'answer', scope: [] },
            execution: { kind: 'action', localInputId: 'input', actionId: 'session.user_action.answer', actionRequestId: 'request', input: {} },
            reason: { code, message: code, failureCause: { phase: 'rpc.handler.manager_question.policy', errorClass: 'RpcError', errorCode, httpStatus: null } } });
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ kind: 'reported_failure', code, headline: sentence });
        expect(describeWorkflowStepStop(progress.reason!, null)).toBe(sentence);
        expect(resolveWorkflowRunProblemPresentation(run, progress.reason!.failureCause)?.message).toBe(sentence);
        // A list has the Run's code alone.
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(t('askSomebody.needsPerson.action'));
    });

    it('says that a step was cut off when its computer stopped working, on the step and on its waiting Run', () => {
        const code = 'workflow_step_stopped_with_daemon';
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'needs_attention' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'draft', scope: [] }, reason: { code } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        const sentence = t('session.transcriptTurnEnd.cutOff');
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, headline: sentence });
        expect(describeWorkflowStepStop(progress.reason!, null)).toBe(sentence);
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(sentence);
    });

    it('says that a person stopped the step, on the step and on its waiting Run', () => {
        const code = WORKFLOW_STEP_STOPPED_BY_PERSON;
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'needs_attention' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'draft', scope: [] }, reason: { code } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, headline: t('workflows.recovery.stoppedByPerson') });
        expect(describeWorkflowStepStop(progress.reason!, null)).toBe(t('workflows.recovery.stoppedByPerson'));
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(t('workflows.recovery.stoppedByPerson'));
    });

    it.each(['malformed_report', 'missing_report'])('says why a measuring step stopped with %s', (code) => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'measure', scope: [] }, reason: { code } });
        const words = code === 'missing_report' ? t('experiments.readingProblems.missing') : t('experiments.readingProblems.malformed', { wrote: null });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause).toMatchObject({ headline: words });
        expect(describeWorkflowStepStop(progress.reason!, null)).toBe(words);
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(words);
    });

    it.each([
        [readWorkflowOperationProblemCopyV1('run_access_denied', { reason: 'credential_not_current' }).text, 'workflows.problem.credentialNotCurrent'],
        ['Nora no longer shares this computer with you.', null],
    ] as const)('says the recorded reason of a Run that could not go on: %s', (message, key) => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: 'run_access_denied' });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'needs_attention' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'draft', scope: [] }, reason: { code: 'run_access_denied', message } });
        const words = key === null ? message : t(key);
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause).toMatchObject({ headline: words });
        expect(describeWorkflowStepStop(progress.reason!, null)).toBe(words);
    });

    it('explains the recorded step deadline without requiring an invented failure message', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: 'workflow_step_timeout' });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'needs_attention' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'analyze', scope: [] }, reason: { code: 'workflow_step_timeout' } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code: 'workflow_step_timeout',
            message: null, headline: t('workflows.recovery.stepTimedOut') });
    });

    it('says that the agent may still be working when a step past its deadline could not be stopped', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: 'workflow_step_timeout' });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'needs_attention' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'analyze', scope: [] }, reason: { code: 'workflow_step_timeout', failureCause: {
                phase: 'workflow.session_input_stop', errorClass: 'Error', errorCode: 'turn_cancel_unavailable',
                httpStatus: null } } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ code: 'workflow_step_timeout',
            headline: t('workflows.recovery.stepTimedOutMayStillRun') });
    });

    it.each([
        { blockKind: 'step', code: 'action_disabled', failureCause: { phase: 'action.policy', errorClass: 'Error',
            errorCode: 'action_disabled', httpStatus: null, nativeErrorReason: 'disabled_by_settings' } },
        { blockKind: 'step', code: 'workflow_step_timeout' },
        { blockKind: 'step', code: 'invalid_result_contract', message: 'not_json',
            expectedHeadline: 'The Agent’s answer wasn’t in the format this step asks for.' },
        { blockKind: 'code', code: 'schema_mismatch' },
    ])('explains an unanswered Session request after a classifier reports $code', ({ blockKind, expectedHeadline, ...reason }) => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: reason.code,
            origin: WorkflowRunOriginV1Schema.parse({
                kind: 'automation', automationId: 'automation-1',
                cause: { kind: 'trigger', triggerKind: 'sessionLifecycle', triggerId: 'trigger-1', triggerRevision: 0,
                    occurrenceKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', occurredAt: 1_700_000_000_000,
                    evidence: { event: 'userActionRequired', sourceSessionId: 'source-session', sourceTurnId: 'turn-1',
                        requestId: 'request-1', requestKind: 'user_action', policy: { kind: 'everyMatch' } } },
            }),
        });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'needs_attention' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind, attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'classify', scope: [] }, reason });
        const input = { run, invocation, progress, machineHomeDirectory: null, structure: new Map(), projection: null };
        const failure = projectWorkflowRunFailure(input)!;
        const ordinary = projectWorkflowRunFailure({ ...input, run: { ...run, origin: { kind: 'direct' } } })!;
        const causeLine = formatWorkflowRunFailureCauseLine(failure);
        const ordinaryCauseLine = formatWorkflowRunFailureCauseLine(ordinary);
        const consequence = 'This step didn’t return an answer to the Session request.';
        if (expectedHeadline) {
            expect(ordinaryCauseLine).toBe(expectedHeadline);
            expect(failure.recovery.failureCause).toMatchObject({ message: reason.message });
            expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(expectedHeadline);
        }
        expect(causeLine).toBe([ordinaryCauseLine, consequence].filter(Boolean).join(' '));
        expect(failure.recovery.failureCause).toMatchObject({ diagnostics: reason.failureCause ?? null });
        const laterAction = projectWorkflowRunFailure({ ...input, progress: { ...progress, blockKind: 'action' } })!;
        expect(formatWorkflowRunFailureCauseLine(laterAction) ?? '').not.toContain(consequence);
        const uncertain = projectWorkflowRunFailure({ ...input, invocation: { ...invocation, lifecycle: 'outcome_uncertain' } })!;
        expect(formatWorkflowRunFailureCauseLine(uncertain) ?? '').not.toContain(consequence);
    });

    it.each([
        ['managed_start_failed', t('managedWake.startFailed', { machine: t('localServices.scope.machine'), messageQueued: false })],
        ['controller_unavailable', t('managedMachines.controller.requiredUnnamed')],
    ])('shows the recorded managed wake refusal %s in the Workflow Run', (nativeErrorReason, message) => {
        const code = 'target_unavailable';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: invocation.attempt,
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'start-agent', scope: [] },
            reason: { code, failureCause: {
                phase: 'machines.managed.wake', errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorReason,
            } },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null })!;
        expect(formatWorkflowRunFailureCauseLine(failure)).toBe(message);
    });

    it.each(['resource_changed', 'access_removed'] as const)('says what happened to the shared model a detached step ran with (%s)', reason => {
        const code = 'session_team_credential_binding_rejected';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: invocation.attempt,
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'analyze', scope: [] },
            execution: { kind: 'detached_run', runId: 'run-child', localInputId: 'input-child', runtimeSelection: {} },
            // What the computer stores with the failed step.
            reason: { code, message: 'Team credential binding refused during Session creation', failureCause: {
                phase: 'execution.run.start', errorClass: 'Error', errorCode: code, httpStatus: null, nativeErrorReason: reason } },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null })!;
        expect(formatWorkflowRunFailureCauseLine(failure)).toBe(t(`session.startFailure.teamCredentialBinding.${reason}`));
    });

    it.each([
        ['resource_changed', 'session_team_credential_binding_rejected', 'resource_changed', 'execution.run.start'],
        ['access_removed', 'session_team_credential_binding_rejected', 'access_removed', 'execution.run.start'],
        // An open Run names whose share ended beside the reason.
        ['access_removed', 'access_removed', 'team', 'providers.team_credential.direct'],
    ] as const)('says what happened to the shared model when a step continues its Run (%s, %s)', (reason, errorCode, nativeErrorReason, phase) => {
        const code = 'session_team_credential_binding_rejected';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: invocation.attempt,
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'analyze', scope: [] },
            reason: { code, failureCause: { phase, errorClass: 'Error', errorCode, httpStatus: null, nativeErrorReason,
                requestId: 'input-child:execution-run-send' } },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null })!;
        const sentence = t(`session.startFailure.teamCredentialBinding.${reason}`);
        expect(formatWorkflowRunFailureCauseLine(failure)).toBe(sentence);
        // A person's own follow-up to that Run gets the same answer.
        expect(resolveActionExecutionErrorMessage({ ok: false, errorCode: code, error: code, failureCause: progress.reason!.failureCause },
            t('errors.failedToSendMessage'))).toBe(sentence);
    });

    it('says the Preset is unavailable when a Workflow Action cannot start its Run', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: 'target_unavailable' });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: invocation.attempt,
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'start-agent', scope: [] },
            reason: { code: 'target_unavailable', failureCause: {
                phase: 'agent_start.preset', errorClass: 'Error', errorCode: 'target_unavailable',
                httpStatus: null, diagnostic: { reason: 'profile_unavailable' },
            } },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null })!;
        expect(formatWorkflowRunFailureCauseLine(failure)).toBe(t('workflows.problem.preExecution.profileUnavailable'));
    });

    it.each([
        ['a named Machine', { name: 'Build box', reachable: true }, t('machineAgents.blockNotInstalled', { agent: 'Claude', machine: 'Build box' })],
        ['an unknown Machine', undefined, `Claude · ${t('machineAgents.notInstalled')}`],
    ])('names the Agent a Review could not start because it is not installed on %s', (_case, machine, sentence) => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: 'target_unavailable' });
        const invocation = createWorkflowInvocationIndexFixture({ runId: run.id, lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: invocation.attempt,
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'review-habit', scope: [] },
            result: { code: 'target_unavailable', reason: 'agent_not_installed', blockId: 'step-1-reviewer-1', agentId: 'claude' },
            reason: { code: 'target_unavailable', message: 'The machine or agent needed here isn’t available right now.', failureCause: {
                phase: 'workflow.run.start', errorClass: 'Error', errorCode: 'target_unavailable',
                httpStatus: null, nativeErrorReason: 'agent_not_installed',
            } },
        });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null, machine }).failureCause)
            .toMatchObject({ kind: 'reported_failure', headline: sentence });
    });

    it('names the work that held a restart back in the failed Restart step', () => {
        const code = 'machine_restart_blocked';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'restart', scope: [] }, reason: { code },
            result: { kind: 'blocked', reasons: ['terminal'] },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        expect(failure && formatWorkflowRunFailureCauseLine(failure)).toContain(
            t('machineDetailPage.security.restartBlockedReason', { reasons: t('machineDetailPage.security.blocked.terminal') }));
    });

    it('names the refused Compose mount and the recovery in the failed Move step', () => {
        const code = 'deployment_move_has_local_data';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'link', scope: [] }, reason: { code },
            result: { service: 'reports-db', mount: '/data', reason: 'writable_host_bind' },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        expect(failure?.recovery.failureCause).toMatchObject({ kind: 'reported_failure', code });
        expect(failure && formatWorkflowRunFailureCauseLine(failure)).toMatch(/reports-db.*\/data.*:ro/i);
    });

    it('explains a database Action permission refusal before and after its failed step loads', () => {
        const code = 'deployment_access_denied';
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'read-selected-database', scope: [] }, reason: {
                code, failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: code, httpStatus: 403 },
            } });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        expect({
            runReason: resolveWorkflowRunProblemPresentation(run)?.message,
            stepReason: failure && formatWorkflowRunFailureCauseLine(failure),
        }).toEqual({ runReason: t('errors.permissionDenied'), stepReason: t('errors.permissionDenied') });
        expect(failure?.recovery.failureCause).toMatchObject({ code, diagnostics: { errorCode: code } });
    });

    it.each([
        { actionId: 'scm.pullRequest.openOrReuse', code: 'COMMAND_FAILED', message: 'GitHub answered: Validation Failed. base: invalid',
            says: 'GitHub answered: Validation Failed. base: invalid' },
        { actionId: 'tasks.internal.transition', code: 'task_in_backlog', message: undefined,
            says: 'A person needs to start this Backlog Task.' },
        { actionId: 'tasks.internal.transition', code: 'blocker_not_terminal', message: undefined,
            says: 'This Task is waiting for another Task to finish.' },
        { actionId: 'tasks.internal.transition', code: 'blocker_not_terminal', message: undefined,
            result: { status: 'refused', reason: 'blocker_not_terminal', blockerTitles: ['Prepare the deployment', 'Update the changelog'] },
            says: 'This Task is waiting for Prepare the deployment and 1 more to finish.' },
        { actionId: 'review.apply', code: 'session_input_permission_ceiling_rejected', message: undefined,
            says: t('session.pendingMessages.admissionRejected.permissionCeilingRejected') },
    ])('says why $actionId was refused instead of only that the step did not finish', ({ actionId, code, message, result, says }) => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'refused', scope: [] }, reason: { code, ...(message ? { message } : {}) },
            result, execution: { kind: 'action', actionId, actionRequestId: 'request', localInputId: 'input', input: {} } });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        expect(failure && formatWorkflowRunFailureCauseLine(failure)).toBe(says);
    });

    it('explains how to set up a Gemini key on a refused Agent step', () => {
        const code = 'gemini_acp_credentials_unavailable';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1',
            blockKind: 'step',
            attempt: '0',
            logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'gemini', scope: [] },
            reason: { code, message: 'Gemini ACP auth requires GEMINI_API_KEY' },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        const sentence = failure && formatWorkflowRunFailureCauseLine(failure);
        expect(sentence).toBe(t('session.startFailure.cause.gemini_acp_credentials_unavailable'));
        expect(sentence).not.toContain('GEMINI_API_KEY');
    });

    it.each([
        { code: 'runtime_action_disabled', message: 'runtime_action_disabled:browser:browser_ui_automation_unavailable' },
        { code: 'runtime_action_disabled:browser:browser_automation_route_unavailable' },
    ])('explains the unavailable browser on the Run and step for $code', (reason) => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0',
            logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'open', scope: [] },
            reason,
        });
        const params = { run, invocation, progress, machineHomeDirectory: null };
        const sentence = "The browser wasn’t available for this step. Run it again when the computer is connected.";
        const failure = projectWorkflowRunFailure({ ...params, structure: new Map(), projection: null });
        expect(failure && formatWorkflowRunFailureCauseLine(failure)).toBe(sentence);
        expect(projectWorkflowInvocationRecovery(params).failureCause).toMatchObject({ headline: sentence });
    });

    it('shows the attached Run’s Resume instruction when a person stopped its Session', () => {
        const code = 'held_by_person';
        const message = 'A person stopped this Session. Open the Session and choose Resume.';
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1',
            blockKind: 'action',
            attempt: '0',
            logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'start', scope: [] },
            reason: { code, message },
            execution: { kind: 'action', actionId: EXECUTION_RUN_START_ACTION_ID_V1, actionRequestId: 'request', localInputId: 'input', input: {} },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        expect(failure && formatWorkflowRunFailureCauseLine(failure)).toBe(message);
    });

    it('names the sign-in or token behind the Run when it no longer allows the step, on the Run and on the step', () => {
        const code = 'credential_scope_denied';
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const stepReason = (message?: string) => {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
                invocationPath: { blockId: 'setup-0', scope: [] }, reason: { code, ...(message ? { message } : {}) } });
            const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
                structure: new Map(), projection: null });
            return failure && formatWorkflowRunFailureCauseLine(failure);
        };
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(t('workflows.recovery.starterAccessEnded'));
        expect(stepReason()).toBe(t('workflows.recovery.starterAccessEnded'));
        expect(stepReason(code)).toBe(t('workflows.recovery.starterAccessEnded'));
        // The refusing owner's own sentence says more.
        expect(stepReason('This token can’t start an Agent here.')).toBe('This token can’t start an Agent here.');
    });

    it.each(['agent_signed_out', 'agent_cli_missing'])('shows the typed %s start refusal and offers another agent', code => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'work', scope: [] }, reason: { code: 'spawn_failed',
                failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: code, httpStatus: null } } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', headline: t(
            code === 'agent_signed_out' ? 'session.collaboration.readiness.cause.agentSignIn' : 'session.collaboration.readiness.cause.agentNotInstalled',
            { agent: undefined }) });
        expect(recovery.canRunWithAnotherAgent).toBe(true);
    });
    it('offers another agent when a missing Agent could not be installed again', () => {
        // What a step records when its Agent's program is gone and Happier's own install of it fails.
        const code = 'agent_cli_not_ready';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'work', scope: [] }, reason: { code, message: code,
                failureCause: { phase: 'session.creation.agent_readiness', errorClass: 'Error', errorCode: 'verification_failed', httpStatus: null },
                runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', code, source: 'unknown', occurredAt: 1,
                    failureCause: { phase: 'client_start', failureReason: 'unknown', code, retryable: false } } } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', headline: t('machineAgents.agentNotReady') });
        expect(recovery.canRunWithAnotherAgent).toBe(true);
    });
    it.each([
        ['preset', 'errors.presetAuthorshipRequired'],
        ['workflow', 'errors.workflowAuthorshipRequired'],
        ['environment', 'errors.environmentAuthorshipRequired'],
        ['domain', 'errors.domainAuthorshipRequired'],
        ['pluginArchive', 'errors.pluginArchiveAuthorshipRequired'],
    ] as const)('names the saved %s on a failed Run and its step', (savedContentKind, messageKey) => {
        const code = SAVED_CONTENT_AUTHORSHIP_REQUIRED;
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const cause = { phase: 'workflow.trigger_admission', errorClass: 'Error' as const, errorCode: code,
            httpStatus: null, details: { savedContentKind } };
        expect(resolveWorkflowRunProblemPresentation(run, cause)?.message).toBe(t(messageKey));
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'prepare', scope: [] }, reason: { code, failureCause: cause } });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ headline: t(messageKey) });
    });

    it('uses the Workflow sentence for the source refusal and a general sentence for an unclassified step', () => {
        const code = SAVED_CONTENT_AUTHORSHIP_REQUIRED;
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'prepare', scope: [] }, reason: { code } });
        expect(resolveWorkflowRunProblemPresentation(run)?.message).toBe(t('errors.workflowAuthorshipRequired'));
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ headline: t('common.requestFailed') });
    });

    it.each([
        ['deployment.version.start', undefined, true],
        ['deployment.version.stop', DEPLOYMENT_VERSION_ALLOCATION_CHANGED_REASON_V1, true],
        // The same code, though nothing changed meanwhile.
        ['deployment.version.start', DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1, false],
        ['session.message.send', undefined, false],
    ] as const)('says that the versions changed meanwhile when %s is refused for it (%s)', (actionId, detail, changed) => {
        const code = 'deployment_conflict';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'open', scope: [] },
            execution: { kind: 'action', actionId, actionRequestId: 'request-1', localInputId: 'input-1', input: {} },
            result: { ok: false, error: code, ...(detail ? { details: { reason: detail } } : {}) }, reason: { code } });
        const cause = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause;
        const headline = cause?.kind === 'reported_failure' ? cause.headline : undefined;
        if (changed) expect(headline).toBe(t('workflows.recovery.deploymentVersionsChanged'));
        else expect(headline).not.toBe(t('workflows.recovery.deploymentVersionsChanged'));
    });

    it('says why a step of a flag was refused where nothing can look after it', () => {
        const code = 'deployment_conflict';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'open', scope: [] },
            execution: { kind: 'action', actionId: 'deployment.version.setAudience', actionRequestId: 'request-1', localInputId: 'input-1', input: {} },
            result: { ok: false, error: code, details: { reason: DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1 } }, reason: { code } });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ headline: t('visitorVersions.stepCheckNeedsHome') });
    });

    it('explains a refused Deploy using only the visible Run Machine name', () => {
        const code = 'deployment_unavailable';
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', errorCode: code, machineId: 'opaque-runner' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0',
            logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'deploy', scope: [] },
            reason: { code, message: 'Private Environment on private-controller' },
        });
        const params = { run, invocation, progress, machineHomeDirectory: null };
        const machineName = 'Build computer';
        const step = projectWorkflowInvocationRecovery({ ...params, machineName });
        const message = resolveWorkflowRunProblemPresentation(run, undefined, machineName)?.message;
        expect(message).toContain(machineName);
        expect(message).toMatch(/app.*deployed.*choose another app/i);
        expect(step).toMatchObject({ failureCause: { kind: 'reported_failure', code, headline: message, message: null }, repairGuidance: null });
        expect(message).not.toMatch(/private|uncertain|check/i);

        const unnamed = projectWorkflowInvocationRecovery({ ...params, machine: { name: run.machineId!, reachable: true } });
        const generic = resolveWorkflowRunProblemPresentation(run)?.message;
        expect(generic).toMatch(/app.*deployed.*choose another app/i);
        expect(generic).not.toMatch(/opaque-runner|private|check/i);
        expect(unnamed.failureCause).toMatchObject({ headline: generic });
    });

    it('shows a guest the sender’s own sentence when their Workflow can’t save a file on this computer', () => {
        const message = "A guest's Workflow can't save files from this workspace in an Action step. Ask the computer's owner to save the file.";
        const reason = { code: 'filesystem_identity_custody_unavailable', message };
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'save', scope: [] }, reason });
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ kind: 'reported_failure', headline: message });
        expect(describeKnownWorkflowRunFailure(reason.code, reason.message)?.message).toBe(message);
    });

    it.each([
        { refusal: 'a Session the sender can’t reach', phase: 'session.message.target_lookup', text: 'session.pendingMessages.admissionRejected.targetNotReachable' },
        { refusal: 'a conversation that isn’t ready', phase: 'session.message.admission', text: 'session.pendingMessages.admissionRejected.targetUnavailable' },
    ] as const)('says what happened and keeps Retry after $refusal', ({ phase, text }) => {
        const notRecoverable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };
        const code = 'session_input_target_unavailable';
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const presentation = projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' }), invocation,
            progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
                invocationPath: { blockId: 'send', scope: [] },
                reason: { code, failureCause: { phase, errorClass: 'Error', errorCode: code, httpStatus: null } } }),
            recoveryAvailability: {
                reattach: notRecoverable, retry: { kind: 'available', causalInvocationIds: [] },
                continueSameConversation: notRecoverable, continueFreshAgent: notRecoverable, restoreWorkspace: notRecoverable,
            },
            machineHomeDirectory: null,
        });
        expect(presentation.canRetry).toBe(true);
        const headline = presentation.failureCause?.kind === 'reported_failure' ? presentation.failureCause.headline : null;
        expect(headline).toBe(t(text));
    });

    it('keeps the returned-result sentence for a Workflow step whose file lies outside the folder', () => {
        const reason = { code: 'artifact_source_forbidden', message: 'Only files inside the working folder can be saved, and not through a link. Copy the file into that folder and save it from there.' };
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'save', scope: [] }, reason });
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ kind: 'reported_failure', headline: t('sessionWork.cameBack.notKept.outside') });
    });

    it('shows the person why a computer was refused, without the words meant for the Agent', () => {
        const reason = { code: 'machine_reach_denied', message: OTHER_PERSON_MACHINE_REACH_ERROR_V1 };
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'refresh', scope: [] }, reason });
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const step = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause;
        const shown = step?.kind === 'reported_failure' ? step.headline : undefined;
        expect(shown).toContain('belongs to the Session owner');
        expect(shown).not.toMatch(/make the call|Ask them/);
        expect(describeKnownWorkflowRunFailure(reason.code, reason.message)?.message).toBe(shown);
    });

    it.each([
        ['review.settle_round', true],
        ['review.start', true],
        ['session.message.send', false],
    ] as const)("words a withheld-Settings refusal on a %s block with the approved Review sentence and its owner's Retry", (actionId, review) => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', workflowCustodyState: 'settled' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        // The reason the coordinator records when the Run executor withholds an E2EE member's Settings on another person's Machine.
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'settle', scope: [] },
            execution: { kind: 'action', actionId, actionRequestId: 'request-1', localInputId: 'input-1', input: {} },
            reason: { code: 'requester_account_material_unavailable', failureCause: { phase: 'requester.settings',
                errorClass: 'Error', errorCode: 'requester_account_material_unavailable', httpStatus: null,
                nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } } });
        const unavailable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null,
            recoveryAvailability: { reattach: unavailable, restoreWorkspace: unavailable,
                retry: { kind: 'available', causalInvocationIds: [invocation.id] },
                continueSameConversation: { kind: 'available' }, continueFreshAgent: { kind: 'available' } } });
        const sentence = t('workflows.problem.encryptedSharedMachineReviewUnavailable');
        if (review) {
            expect(recovery).toMatchObject({ failureCause: { kind: 'reported_failure', headline: sentence },
                canRetry: false, canRetrySameConversation: false, canRetryFreshAgent: false });
        } else {
            expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure' });
            expect(recovery.failureCause?.kind === 'reported_failure' && recovery.failureCause.headline).not.toBe(sentence);
            expect(recovery).toMatchObject({ canRetry: true, canRetrySameConversation: true });
        }
    });
    it('names the Machine a recorded unreachable-Machine failure could not reach, never "the daemon on this machine"', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        // machine_offline is a closed Provider code; its Provider presenter words it before this generic reading.
        for (const code of ['machine_unavailable', 'machine_socket_unavailable']) {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                blockKind: 'action', attempt: '0', logicalInvocationRecordId: invocation.id,
                invocationPath: { blockId: 'close-preview', scope: [] },
                reason: { code, message: "The target Machine was offline; Retry when it's back." } });
            // The recorded code decides the cause; current contact only supplies the name, offline or back.
            for (const reachable of [false, true]) {
                expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null,
                    machine: { name: 'MacBook Pro', reachable } }).failureCause, `${code}:${reachable}`).toMatchObject({
                    kind: 'reported_failure', headline: t('workflows.recovery.machineUnreachable', { machine: 'MacBook Pro' }) });
            }
            expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
                .toMatchObject({ kind: 'reported_failure', headline: t('errors.daemonUnavailableBody') });
        }
    });
    it('says that the sandbox a step names is no longer set up on its Machine', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'step', attempt: '0', logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'write', scope: [] },
            reason: { code: 'target_unavailable', failureCause: { phase: 'session.isolation', errorClass: 'Error',
                errorCode: 'machine_isolation_sandbox_unavailable', httpStatus: null } } });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null,
            machine: { name: 'MacBook Pro', reachable: true } }).failureCause).toMatchObject({ kind: 'reported_failure',
            headline: t('machineDetailPage.isolation.outcome.unavailable', { machine: 'MacBook Pro' }) });
    });
    it.each([
        ['machine_isolation_sandbox_unavailable', t('machineDetailPage.isolation.outcome.unavailable', { machine: 'Build box' })],
        ['session_holder_unavailable', t('session.startFailure.cause.session_holder_unavailable')],
        ['machine_setup_operation_unavailable', t('workflows.problem.machineSetupFailed')],
        ['private-unknown-server-error', t('errors.operationFailed')],
    ])('uses the recorded Run cause %s only on its failed root', (errorCode, sentence) => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode });
        const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'failed', parentRecordId: null });
        const child = createWorkflowInvocationIndexFixture({ id: 'child', lifecycle: 'failed', parentRecordId: root.id });
        const params = { run, invocation: root, progress: null, machineHomeDirectory: null,
            machine: { name: 'Build box', reachable: true }, structure: new Map(), projection: null };
        const failure = projectWorkflowRunFailure(params);
        expect(failure?.step).toBeNull();
        expect(failure?.recovery.failureCause).toMatchObject({ kind: 'reported_failure', code: errorCode });
        expect(formatWorkflowRunFailureCauseLine(failure!)).toBe(sentence);
        expect(projectWorkflowInvocationRecovery({ ...params, invocation: child }).failureCause)
            .toEqual({ kind: 'cause_not_recorded' });

        const childProgress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'code', attempt: child.attempt, logicalInvocationRecordId: child.id,
            invocationPath: { blockId: 'write', scope: [] },
            reason: { code: 'code_step_failed', message: 'A required result was missing' } });
        expect(projectWorkflowInvocationRecovery({ ...params, invocation: child, progress: childProgress }).failureCause)
            .toMatchObject({ code: 'code_step_failed', headline: 'A required result was missing' });
        const rootProgress = WorkflowProgressEnvelopeV1Schema.parse({ ...childProgress, blockKind: 'root',
            logicalInvocationRecordId: root.id, invocationPath: { blockId: '$root', scope: [] } });
        expect(projectWorkflowInvocationRecovery({ ...params, progress: rootProgress }).failureCause)
            .toMatchObject({ code: 'code_step_failed', headline: 'A required result was missing' });
    });
    it('says on the step and on its Run that the Agent doesn’t have the chosen mode', () => {
        const code = 'native_agent_session_mode_unavailable';
        const message = 'The selected native Agent mode is not available in this Session.';
        const expected = 'This Agent doesn’t offer the chosen mode. Choose another mode or another Agent.';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0',
            logicalInvocationRecordId: invocation.id, invocationPath: { blockId: 'draft', scope: [] },
            reason: { code, message },
        });
        const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
            structure: new Map(), projection: null });
        expect(failure && formatWorkflowRunFailureCauseLine(failure)).toBe(expected);
        expect(describeKnownWorkflowRunFailure(code)?.message).toBe(expected);
        expect(presentExecutionRunFailure({ code, message })?.message).toBe(expected);
    });
    it('shows how to repair an automatic Deploy with a changed Environment owner in the selected language', async () => {
        const code = 'source_unavailable';
        const recordedMessage = 'This Environment has a new owner. Open the trigger and save it again.';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', runId: run.id });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0',
            logicalInvocationRecordId: invocation.id,
            invocationPath: { blockId: 'deploy', scope: [] },
            reason: { code, message: recordedMessage },
        });
        const previousLanguage = getPreferredLanguage();
        await preloadTranslations('fr');
        setPreferredLanguageFromSettings('fr');
        try {
            const failure = projectWorkflowRunFailure({ run, invocation, progress, machineHomeDirectory: null,
                structure: new Map(), projection: null });
            const localized = 'Cet environnement a un nouveau propriétaire. Ouvrez le déclencheur et enregistrez-le de nouveau.';
            expect(failure && formatWorkflowRunFailureCauseLine(failure)).toBe(localized);
            expect(failure?.recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message: null });
            expect(describeKnownWorkflowRunFailure(code, recordedMessage)?.message).toBe(localized);
            const actionFailure = { ok: false as const, errorCode: code, error: recordedMessage };
            expect(presentWorkflowStepFailure(actionFailure).reason).toBe(localized);
            expect(resolveWorkflowProblemPresentation(new WorkflowActionError({ message: recordedMessage, rawCode: code, actionFailure })).message)
                .toBe(localized);
            expect(describeKnownWorkflowRunFailure(code, 'The Repository is unavailable.')?.message)
                .toBe(resolveWorkflowRunProblemPresentation(run)?.message);
            expect(describeKnownWorkflowRunFailure('invalid_input', recordedMessage)?.message)
                .toBe(describeKnownWorkflowRunFailure('invalid_input')?.message);
            for (const language of SUPPORTED_LANGUAGE_CODES.filter(language => language !== 'en' && language !== 'fr')) {
                await preloadTranslations(language);
                setPreferredLanguageFromSettings(language);
                const message = describeKnownWorkflowRunFailure(code, recordedMessage)?.message;
                expect(message, language).toBe(t('workflows.problem.deploymentEnvironmentOwnerChanged'));
                expect(message, language).not.toBe(recordedMessage);
            }
        } finally {
            setPreferredLanguageFromSettings(previousLanguage);
        }
    });
    it('never assigns a failure cause from later Machine reachability (R5 03:42–04:58 / 10:28)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', finishedAt: '2026-10-19T04:58:00.000Z' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed', createdAt: '2026-10-19T03:42:00.000Z',
            updatedAt: '2026-10-19T04:58:00.000Z' });
        const lastSeenAt = Date.parse('2026-10-19T10:28:00.000Z');
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress: null, machineHomeDirectory: null,
            machine: { name: 'Review box', reachable: false, lastSeenAt } });
        expect(recovery.failureCause).toEqual({ kind: 'cause_not_recorded' });
        expect(recovery.unavailableMachine).toEqual({ name: 'Review box', lastSeenAt });
        expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle, step: null, recovery }))
            .toBe(t('workflows.recovery.causeNotRecorded'));
        const online = projectWorkflowInvocationRecovery({ run, invocation, progress: null, machineHomeDirectory: null,
            machine: { name: 'Review box', reachable: true, lastSeenAt } });
        expect(online.failureCause).toEqual(recovery.failureCause);
        for (const lifecycle of ['completed', 'running', 'needs_attention', 'outcome_uncertain'] as const) {
            expect(projectWorkflowInvocationRecovery({ run, invocation: { ...invocation, lifecycle }, progress: null,
                machineHomeDirectory: null, machine: { name: 'Review box', reachable: false, lastSeenAt } }).failureCause).toBeNull();
        }
        // Even contact lost before the Run ended proves only current availability, never its cause.
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress: null, machineHomeDirectory: null,
            machine: { name: 'Review box', reachable: false, lastSeenAt: Date.parse(invocation.createdAt) - 1 } }).failureCause)
            .toEqual(recovery.failureCause);
    });
    it('does not replace authoritative empty or unresolved failure discovery with a different loaded failure', () => {
        const loaded = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const structure = new Map([[loaded.id, { invocationId: loaded.id, nodeId: 'work', blockId: 'work',
            isFrame: false, occurrence: [], coverageKind: 'executable' as const }]]);
        expect(selectWorkflowRunFailureInvocation({ invocations: [loaded], structure, firstFailedInvocationId: null })).toBeNull();
        expect(selectWorkflowRunFailureInvocation({ invocations: [loaded], structure, firstFailedInvocationId: 'off-page' })).toBeNull();
    });
    it('keeps interrupted structural attention discoverable without counting it as a failed step', () => {
        const root = createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, lifecycle: 'needs_attention' });
        const completed = createWorkflowInvocationIndexFixture({ id: 'done', parentRecordId: root.id, lifecycle: 'completed' });
        const structure = new Map([[root.id, { invocationId: root.id, nodeId: null, blockId: '$root',
            isFrame: true, occurrence: [], coverageKind: 'structural' as const }]]);
        expect(selectWorkflowRunFailureInvocation({ invocations: [root, completed], structure,
            firstFailedInvocationId: null, runState: 'interrupted' })).toBe(root);
        expect(selectWorkflowRunFailureInvocation({ invocations: [root, completed], structure,
            firstFailedInvocationId: null, runState: 'cancelled' })).toBeNull();
    });
    it.each([1_900_000_000_000, null])('projects the reachable Z16 design fixture with its reported reset (%s)', resetAtMs => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const scene = createWorkflowRunReleaseScene({ runId: run.id, rootId: 'root', holdId: 'hold', failed: true, usageLimitResetAtMs: resetAtMs });
        const failed = scene.rows.find(row => row.progress?.reason?.runtimeIssueV1?.code === 'usage_limit')!;
        const invocations = scene.rows.map(row => row.index);
        const structure = projectWorkflowInvocationStructure({ definition: scene.definition, invocations,
            progressByInvocationId: new Map(scene.rows.flatMap(row => row.progress ? [[row.index.id, row.progress] as const] : [])) });
        const presentation = projectWorkflowRunFailure({ run, invocation: failed.index, progress: failed.progress,
            structure, projection: projectWorkflowFlow(scene.definition), machineHomeDirectory: null });
        expect(presentation).toMatchObject({ invocationId: failed.index.id, invocationLifecycle: 'failed', step: { name: 'Publish summary', ordinal: '7' },
            recovery: { canReattach: false, canRetrySameConversation: false, canRetryFreshAgent: false,
                failureCause: { kind: 'reported_failure', message: 'Usage limit reached', runtimeIssue: { usageLimit: { resetAtMs } } } } });
        if (resetAtMs === null) expect(presentation?.recovery.failureCause).toMatchObject({ reset: null });
        // The page's one cause line: the provider's words and only a reported reset. The outcome above it
        // already names the step by its number (WAVE-ACCEPT-1118D c1), so the line does not repeat it.
        const line = formatWorkflowRunFailureCauseLine(presentation!);
        const reset = presentation?.recovery.failureCause?.kind === 'reported_failure' ? presentation.recovery.failureCause.reset : null;
        expect(line).toBe(resetAtMs === null ? 'Usage limit reached' : `Usage limit reached · ${reset}`);
        expect(describeWorkflowRunFailedStep(presentation!.step))
            .toEqual({ reference: t('workflows.run.stepNumber', { ordinal: '7' }), title: 'Publish summary' });
        if (resetAtMs !== null) expect(reset).toBeTruthy();
        expect(projectWorkflowRunFailure({ run: { ...run, id: 'another-run' }, invocation: failed.index, progress: failed.progress,
            structure, projection: projectWorkflowFlow(scene.definition), machineHomeDirectory: null })).toBeNull();
    });
    it('retains the work and cause from Code steps in a failed Run', () => {
        const reason = { code: 'code_step_failed', message: 'A required result was missing' };
        const stepProgress = { completed: 2, total: 3 };
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled', errorCode: reason.code, stepProgress });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'code', id: 'prepare', name: 'Prepare', code: 'return {};' },
            { kind: 'code', id: 'inspect', name: 'Inspect', code: 'return {};' },
            { kind: 'code', id: 'stop', name: 'Stop', code: 'return {};' },
        ] });
        const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'failed' });
        const steps = definition.blocks.map((block, ordinal) => createWorkflowInvocationIndexFixture({
            id: block.id, parentRecordId: root.id, memberOrdinal: String(ordinal), sequence: String(ordinal + 1),
            lifecycle: block.id === 'stop' ? 'failed' : 'completed',
        }));
        const invocations = [root, ...steps];
        // Signed Design D returned the terminal root's counts and the failed Code row's typed reason separately.
        const progressByInvocationId = new Map(invocations.map(invocation => [invocation.id, WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', attempt: invocation.attempt, logicalInvocationRecordId: invocation.id,
            blockKind: invocation === root ? 'root' : 'code',
            invocationPath: { blockId: invocation === root ? '$root' : invocation.id, scope: [] },
            ...(invocation === root ? { stepProgress } : invocation.id === 'stop' ? { reason } : {}),
        })]));
        const structure = projectWorkflowInvocationStructure({ definition, invocations, progressByInvocationId });
        const coverage = summarizeWorkflowInvocationCoverage(invocations, {
            kindsByInvocationId: new Map([...structure].map(([id, entry]) => [id, entry.coverageKind])),
            historyComplete: true, runState: run.state,
        });
        const invocation = selectWorkflowRunFailureInvocation({ invocations, structure, firstFailedInvocationId: root.id, runState: run.state });
        const failure = projectWorkflowRunFailure({ run, invocation, structure, projection: projectWorkflowFlow(definition),
            progress: invocation === null ? null : progressByInvocationId.get(invocation.id) ?? null, machineHomeDirectory: null });

        expect.soft(coverage.observedLeafCounts).toMatchObject({ completed: stepProgress.completed, failed: 1 });
        expect.soft(failure).toMatchObject({ invocationId: 'stop', step: { name: 'Stop' },
            recovery: { failureCause: { kind: 'reported_failure', ...reason } } });
        const failedStep = describeWorkflowRunFailedStep(failure?.step ?? null);
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: true,
            failure: failedStep === null ? null : { step: failedStep.reference } }))
            .toBe(t('workflows.run.failedStepSentence', { step: failedStep?.reference ?? 'Stop' }));
    });
    it('keeps a structural failure unrecorded without blaming its completed child or current Machine (R4)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const root = createWorkflowInvocationIndexFixture({ id: 'root', lifecycle: 'failed' });
        const child = createWorkflowInvocationIndexFixture({ id: 'child', lifecycle: 'completed', parentRecordId: root.id, sequence: '1' });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'check', name: 'Review release readiness', document: { text: 'Ready?', references: [], attachments: [] } },
        ] });
        const params = { run, invocation: root, progress: null, machineHomeDirectory: null,
            machine: { name: 'Build box', reachable: false, lastSeenAt: 1791633660000 },
            structure: projectWorkflowInvocationStructure({ definition, invocations: [root, child] }), projection: projectWorkflowFlow(definition) };
        expect(projectWorkflowRunFailure(params)).toMatchObject({ invocationId: root.id, step: null,
            recovery: { failureCause: { kind: 'cause_not_recorded' } } });
        expect(projectWorkflowRunFailure({ ...params, invocation: child })).toBeNull();
        expect(formatWorkflowRunFailureCauseLine(projectWorkflowRunFailure(params)!))
            .toBe(t('workflows.recovery.causeNotRecorded'));
    });
    it.each(['Unconfigured Preset', undefined])('names the missing Saved Secret on a failed Agent step (Preset name: %s)', presetName => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const code = 'provider_secret_missing';
        const requirementName = 'TOKEN';
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code, details: { code, missingPresetSecret: {
                requirementName, ...(presetName === undefined ? {} : { presetName }),
            } } },
        });
        const message = presetName === undefined
            ? t('newSession.startSecretUnavailable', { name: requirementName })
            : t('newSession.startPresetSecretMissing', { presetName, requirementName });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ kind: 'reported_failure', headline: message });
        expect(describeWorkflowInvocationCause({
            lifecycle: 'failed', blockLabel: 'Work', reasonCode: code, reasonDetails: progress.reason?.details,
        })).toBe(message);
    });
    it.each([1_900_000_000_000, null])('presents the source runtime issue and only a reported reset (%s)', resetAtMs => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'session_input_failed', message: 'Current turn failed', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 100,
                sanitizedPreview: 'Usage limit reached',
                usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
            } } });
        const presentation = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(presentation.failureCause).toMatchObject({ kind: 'reported_failure', message: 'Usage limit reached',
            runtimeIssue: progress.reason?.runtimeIssueV1,
            ...(resetAtMs === null ? { reset: null } : { reset: expect.stringContaining('2030') }) });
    });
    it.each([1_900_000_000_001, null, 1_900_000_000_000])('withholds quota-bound continuations only until a reported reset (%s)', resetAtMs => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const unavailable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            recovery: { conversation: 'fresh_agent', input: { kind: 'original' } },
            reason: { code: 'session_input_target_update_required', message: 'Agent step was interrupted', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 100,
                sanitizedPreview: 'Usage limit reached',
                usageLimit: { v: 1, resetAtMs, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' },
            } } });
        const params = { run: createWorkflowRunSummaryFixture({ state: 'interrupted' }), invocation, progress,
            machineHomeDirectory: null, nowMs: 1_900_000_000_000,
            recoveryAvailability: { reattach: unavailable, restoreWorkspace: unavailable,
                retry: { kind: 'available' as const, causalInvocationIds: [invocation.id] },
                continueSameConversation: { kind: 'available' as const }, continueFreshAgent: { kind: 'available' as const } } };
        const presentation = projectWorkflowInvocationRecovery(params);
        // Without a reported time nothing would ever offer them, so the person may try.
        const resetElapsed = resetAtMs === null || resetAtMs === params.nowMs;
        expect(presentation).toMatchObject({ canRetrySameConversation: resetElapsed,
            canRetryFreshAgent: resetElapsed, canContinuePrepared: resetElapsed,
            usageLimitWait: resetElapsed ? null : t('workflows.recovery.usageLimitWait'),
            failureCause: { kind: 'reported_failure', headline: 'Usage limit reached' } });
        // Elapsed reset only removes UI suppression; the Action owner still decides admission.
        expect(projectWorkflowInvocationRecovery({ ...params, recoveryAvailability: {
            ...params.recoveryAvailability, retry: unavailable, continueFreshAgent: unavailable,
        } }).canRetryFreshAgent).toBe(false);
    });
    it('keeps every persisted outcome stable across competing Machine observations', () => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        for (const state of WORKFLOW_RUN_STATES_V1) {
            const run = createWorkflowRunSummaryFixture({ state, workflowCustodyState: 'settled' });
            const sentence = formatWorkflowRunOutcomeSentence({ run, coverage });
            for (const reachable of [false, true, false, true]) {
                expect(formatWorkflowRunOutcomeSentence({ run, coverage, machine: { name: 'Build box', reachable } })).toBe(sentence);
            }
        }
    });
    it('offers no retry on a computer that is gone, and says whether a new Run makes a new one', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'agent_failed', message: 'Agent exited before producing a result' } });
        const available = { kind: 'available' } as const;
        const recoveryAvailability = { reattach: available, retry: { ...available, causalInvocationIds: [invocation.id] }, continueSameConversation: available,
            continueFreshAgent: available, restoreWorkspace: available } as never;
        const read = (gone?: Readonly<{ runAgainMakesNew: boolean }>) => projectWorkflowInvocationRecovery({ run, invocation, progress, recoveryAvailability,
            machineHomeDirectory: null, machine: { name: 'Review computer', reachable: false, ...(gone ? { gone } : {}) } });
        const handlers = { onReattach: true, onRetrySameConversation: true, onRetryFreshAgent: true, onRetry: true, onContinuePrepared: true };
        expect(resolveWorkflowRecoveryChoices(read(), handlers)).toMatchObject({ choiceOffered: true });
        expect(resolveWorkflowRecoveryChoices(read({ runAgainMakesNew: true }), handlers)).toMatchObject({ offered: [], choiceOffered: false, noChoices: true,
            waitLine: t('cloudComputers.runComputerGone') });
        expect(resolveWorkflowRecoveryChoices(read({ runAgainMakesNew: false }), handlers)).toMatchObject({ choiceOffered: false, waitLine: t('cloudComputers.runComputerGoneOnly') });
    });
    it('exposes reported failure and lost-contact time without inventing recovery choices', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            timing: { startedAt: '2026-10-10T12:00:00.000Z', finishedAt: '2026-10-10T12:01:00.000Z' },
            reason: { code: 'agent_failed', message: 'Agent exited before producing a result' } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null,
            machine: { name: 'Build box', reachable: false, lastSeenAt: 1791633660000 } });
        expect(recovery).toMatchObject({
            failureCause: { kind: 'reported_failure', blockKind: 'step', code: 'agent_failed', message: 'Agent exited before producing a result', at: '2026-10-10T12:01:00.000Z' },
            unavailableMachine: { name: 'Build box', lastSeenAt: 1791633660000 },
            canReattach: false, canRetrySameConversation: false, canRetryFreshAgent: false, canContinuePrepared: false,
        });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress: { ...progress, reason: undefined }, machineHomeDirectory: null,
            machine: { name: 'Build box', reachable: false, lastSeenAt: 1791633660000 } }).failureCause)
            .toMatchObject({ kind: 'cause_not_recorded' });
        expect(projectWorkflowInvocationRecovery({ run, invocation: { ...invocation, lifecycle: 'completed' }, progress,
            machineHomeDirectory: null, machine: { name: 'Build box', reachable: false } }).failureCause).toBeNull();
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null,
            machine: { name: 'Build box', reachable: false, lastSeenAt: 0 } }).unavailableMachine)
            .toEqual({ name: 'Build box', lastSeenAt: null });
    });
    it.each([
        ['ECONNABORTED', 'timeout of 30000ms exceeded', 'workflows.recovery.agentTimedOut'],
        ['ETIMEDOUT', 'connect ETIMEDOUT 10.0.0.4:443', 'workflows.recovery.agentTimedOut'],
        ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:3013', 'workflows.recovery.agentUnreachable'],
        ['ECONNRESET', 'socket hang up', 'workflows.recovery.agentConnectionLost'],
        [WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE, 'schema_mismatch', 'workflows.recovery.replySecretMasked'],
    ] as const)('says a recorded %s in words on the cause line and keeps the raw message for step detail', (code, message, key) => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code, message } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message, headline: t(key) });
        expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle, step: { name: 'Draft', ordinal: '1' }, recovery }))
            .toBe(t(key));
        // An unrecognized code keeps the message its producer recorded.
        const other = projectWorkflowInvocationRecovery({ run, invocation, machineHomeDirectory: null,
            progress: { ...progress, reason: { code: 'agent_failed', message: 'Agent exited before producing a result' } } });
        expect(other.failureCause).toMatchObject({ headline: 'Agent exited before producing a result' });
    });
    it('preserves the missing Event value cause in the Test result and Run failure', () => {
        const code = 'workflow_test_event_value_missing';
        const run = createWorkflowRunSummaryFixture({ state: 'failed', errorCode: code });
        const message = t('workflows.problem.testEventValueMissing');
        expect(describeKnownWorkflowRunFailure(code)).toMatchObject({ code, repair: 'none', message });
        expect(resolveWorkflowRunProblemPresentation(run)).toMatchObject({ code, repair: 'none', message });
    });

    it.each([
        ['account', 'My subscription', describeWorkflowStepSignInRefusalV1],
        ['Provider key', 'My key', describeWorkflowStepProviderRefusalV1],
    ] as const)('names the %s this Home may not read and where to allow it', (_kind, name, describeRefusal) => {
        const code = 'hosted_worker_use_not_allowed';
        const message = describeRefusal({ code, label: name });
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id, reason: { code, message } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        const sentence = t('workflows.problem.scheduledSignInNotAllowed', { name });
        expect(sentence).toContain(name);
        expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle, step: { name: 'Draft', ordinal: '1' }, recovery }))
            .toBe(sentence);
        // The step's output says the same.
        expect(describeKnownWorkflowRunFailure(code, message)?.message).toBe(sentence);
    });
    it('says that the Pool of a stopped step has no account to use, and keeps the words of an account that can\'t be lent', () => {
        const read = (code: string, label?: string) => {
            const message = describeWorkflowStepSignInRefusalV1({ code, label });
            const run = createWorkflowRunSummaryFixture({ state: 'failed' });
            const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
                invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id, reason: { code, message } });
            const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
            return formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle,
                step: { name: 'Draft', ordinal: '1' }, recovery });
        };
        const words = t('session.startFailure.poolWithoutAccount', { pool: 'Night shift' });
        expect(words).toContain('Night shift');
        expect(read('no_eligible_member', 'Night shift')).toBe(words);
        expect(read('connected_account_not_lendable')).toBe(t('session.startFailure.cause.connected_account_not_lendable'));
    });
    it('names the Pool of a refused background step only for the person whose accounts it holds', () => {
        const message = 'This pool has no account that can be used. Add or reconnect an account in it, then try again.';
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'no_eligible_member', message, runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'no_eligible_member', source: 'unknown', occurredAt: 1, sanitizedPreview: message } },
            execution: { kind: 'detached_run', runId: 'refused', localInputId: 'refused-input', runtimeSelection: {} } });
        const read = (ownPoolName?: string) => formatWorkflowRunFailureCauseLine({ invocationId: invocation.id,
            invocationLifecycle: invocation.lifecycle, step: { name: 'Draft', ordinal: '1' },
            recovery: projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null, ownPoolName }) });
        expect(read()).toBe(message);
        expect(read('Night shift')).toBe(t('session.startFailure.poolWithoutAccount', { pool: 'Night shift' }));
    });
    it.each(['provider_connection_not_found', 'provider_connection_disabled', 'provider_not_enabled_on_machine', 'provider_secret_unavailable', 'placement_cannot_use_provider',
    ])('names the Provider connection that stopped a step and says why (%s)', (code) => {
        const message = describeWorkflowStepProviderRefusalV1({ code, label: 'My connection' });
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id, reason: { code, message } });
        const { failureCause } = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        const headline = failureCause?.kind === 'reported_failure' ? failureCause.headline : null;
        // Its name and the reason, not only the recorded name.
        expect(headline).toMatch(/^My connection: ./u);
        expect(describeKnownWorkflowRunFailure(code, message)?.message).toBe(headline);
    });
    it.each([
        ['approval_rejected', 'workflows.recovery.publicationDeclined'],
        ['approval_canceled', 'workflows.recovery.publicationWithdrawn'],
        ['discussion_post_denied', 'workflows.recovery.publicationRefused'],
        ['discussion_not_found', 'workflows.recovery.publicationRefused'],
        ['workflow_discussion_publication_unavailable', 'workflows.recovery.publicationUnavailable'],
    ] as const)('says a Run-level %s publication failure in words, never the producer\'s prose', (code, key) => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const producer = 'Producer prose about a Discussion return.';
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'root',
            invocationPath: { blockId: '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code, message: producer } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message: producer, headline: t(key) });
        // A step whose post was refused says the same; raw prose remains technical detail.
        const step = projectWorkflowInvocationRecovery({ run, invocation, machineHomeDirectory: null,
            progress: { ...progress, blockKind: 'step', invocationPath: { blockId: 'a', scope: [] },
                ...(code === 'discussion_not_found' ? { execution: { kind: 'action' as const, actionId: 'discussion.post',
                    actionRequestId: 'request', localInputId: 'input', input: {} } } : {}) } });
        expect(step.failureCause).toMatchObject({ code, message: producer,
            headline: code.startsWith('discussion_') ? t(key)
                : code === 'approval_canceled' ? t('voiceSurface.actionCanceled')
                    : code === 'approval_rejected' ? t('approvals.status.rejected') : producer });
    });
    it.each([
        { code: 'spawn_failed', message: 'spawn own-agent ENOENT', providerErrorCode: 'ENOENT', source: 'unknown' },
        ...['Agent startup failed: process exit: Exit code: 23', 'agent_startup_transport_failed'].map(message => ({
            code: 'agent_startup_transport_failed', message, providerErrorCode: 23, source: 'agent_session_error' })),
    ])('shows the recorded $code reason in the Run failure line', ({ code, message, providerErrorCode, source }) => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code, message, runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', source, code, occurredAt: 1,
                failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', providerErrorCode },
            } } });
        const recovery = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
            invocation, progress, machineHomeDirectory: null });
        expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle,
            step: null, recovery })).toContain(code === 'spawn_failed' ? message
                : t('session.startFailure.agentClosedWhileStarting', { exitCode: 23 }));
    });
    it('presents a retained native startup failure through the Session cause owner', () => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const message = 'Agent runner exited before native Session startup completed';
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'agent_startup_failed', message } });
        const recovery = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code: 'agent_startup_failed', message,
            headline: t('session.startFailure.cause.agent_startup_failed') });
    });
    it.each(['direct', 'wrapped', 'typed'] as const)('localizes a machine reload startup refusal while retaining its technical cause (%s)', shape => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const code = 'SOURCE_RUNTIME_RELOAD_REQUIRED';
        const message = shape === 'typed' ? 'Agent could not start' : code;
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: shape === 'direct' ? code : 'launch_failed', message,
                ...(shape === 'typed' ? { failureCause: { phase: 'workflow.agent.start', errorClass: 'Error', errorCode: code, httpStatus: null } } : {}) } });
        const recovery = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
            invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code: shape === 'direct' ? code : 'launch_failed', message,
            headline: t('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED') });
        expect(recovery.repairGuidance).toBe(t('workflows.recovery.reloadSourceRuntime'));
        expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle,
            step: null, recovery })).not.toContain(code);
    });
    it.each(['client_required', 'secret_save_client_required', 'secret_use_client_required'] as const)(
        'explains the finite signed-in-device failure %s without a retained message', code => {
            const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
            const run = createWorkflowRunSummaryFixture({ state: 'failed' });
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
                invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
                reason: { code } });
            const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
            expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message: null,
                headline: expect.any(String) });
            expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle,
                step: null, recovery })).not.toBeNull();
        });

    it.each([undefined, 'FUTURE_STARTUP_REFUSAL'])('leaves an unmapped startup code in technical facts, not the outcome (%s)', message => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const code = 'FUTURE_STARTUP_REFUSAL';
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code, ...(message ? { message } : {}) } });
        const recovery = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message: message ?? null, headline: null });
        expect(formatWorkflowRunFailureCauseLine({ invocationId: invocation.id, invocationLifecycle: invocation.lifecycle,
            step: null, recovery })).toBeNull();
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: summarizeWorkflowInvocationCoverage([invocation], {
            kindsByInvocationId: new Map([[invocation.id, 'executable']]), historyComplete: true,
        }) }))
            .toBe(t('workflows.run.nothingFinishedSentence'));
    });
    it.each([
        ['session_input_target_update_required', 'session.pendingMessages.admissionRejected.targetUpdateRequired'],
        ['committed_revision_unavailable', 'workflows.problem.committedRevisionUnavailable'],
        ['workspace_conflict', 'workflows.problem.workspaceConflict'],
        ['unmapped_recorded_failure', null],
    ] as const)('retains the recorded %s cause without leaking an unmapped code', (code, key) => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code } });
        const recovery = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message: null,
            headline: key === null ? null : t(key) });
    });
    it('heads a step refused its selected model with what happened, never with Session restart advice', () => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        // classifyWorkflowSessionInputResult's failed step for Run 2cfcfdee (v1-a-leaf-failure.jsonl).
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'session_input_failed', message: 'The requested session failed.', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                code: 'session_model_transition_apply_failed', occurredAt: 100, sanitizedPreview: 'Provider session failed',
                failureCause: { phase: 'turn_start', failureReason: 'unknown' },
            } } });
        const cause = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
            invocation, progress, machineHomeDirectory: null }).failureCause;
        const sentence = t('session.modelTransitionFailure.withoutRestart.notStarted');
        expect(cause).toMatchObject({ kind: 'reported_failure', code: 'session_input_failed', headline: sentence, message: sentence,
            runtimeIssue: { code: 'session_model_transition_apply_failed' } });
    });
    it('explains unavailable provider access on a shared Workflow started by a Team member', () => {
        // The Run belongs to the starter. Its saved Workflow and private connection belong to another Account.
        const run = createWorkflowRunSummaryFixture({ state: 'failed', origin: { kind: 'direct' },
            ownerAccountId: 'team-member', sourceArtifactId: 'workflow-owned-by-another-account' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const code = 'provider_connection_not_found';
        const message = 'The provider connection was not found.';
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code, message, runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure', code,
                occurredAt: 100, sanitizedPreview: message,
                failureCause: { phase: 'client_start', failureReason: 'unknown' },
            } } });
        const { failureCause } = projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null });
        expect(failureCause).toMatchObject({
            kind: 'reported_failure', code, headline: t('session.startFailure.modelUnavailable'),
            message: expect.stringContaining("This provider connection isn't available to your Account."),
        });
    });
    it('keeps an unknown startup issue and its request identity in technical facts without heading the pane with its code', () => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const code = 'FUTURE_STARTUP_REFUSAL';
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'work', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'session_start_refused', runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure', code,
                occurredAt: 100, sanitizedPreview: code,
                failureCause: { phase: 'client_start', failureReason: 'unknown', requestId: 'startup-request-1' },
            } } });
        const recovery = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
            invocation, progress, machineHomeDirectory: null });
        expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code: 'session_start_refused',
            headline: t('errors.agentStoppedWithError'), runtimeIssue: progress.reason!.runtimeIssueV1 });
        expect(recovery.failureCause?.kind === 'reported_failure' && recovery.failureCause.message)
            .toContain('startup-request-1');
    });
    it.each([
        ['native_check_unsupported', 'errors.machineNativeCheckUnsupported'],
        ['native_check_unavailable', 'errors.machineNativeCheckUnavailable'],
        ['native_effect_failed', 'errors.machineNativeEffectFailed'],
        ['native_protocol_invalid', 'errors.machineNativeProtocolInvalid'],
    ] as const)('heads a %s Setup failure in words and keeps the code for Technical details', (code, key) => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        for (const message of [undefined, code]) {
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'action',
                invocationPath: { blockId: 'setup-0', scope: [] }, attempt: '0', logicalInvocationRecordId: invocation.id,
                reason: { code, ...(message ? { message } : {}) } });
            const recovery = projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'failed' }),
                invocation, progress, machineHomeDirectory: null });
            expect(recovery.failureCause).toMatchObject({ kind: 'reported_failure', code, message: message ?? null, headline: t(key) });
        }
    });
    it('keeps the canonical cancelled outcome separate from pending physical custody', () => {
        const coverage = { observedLeafCounts: { completed: 1, failed: 0, attention: 5 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'cancelled', workflowCustodyState: 'pending', stepProgress: { completed: 1, total: 5 } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe(t('workflows.runState.cancelled'));
        expect(formatWorkflowRunOutcomeLabel({ state: run.state, workflowCustodyState: run.workflowCustodyState, coverage })).toBe(t('workflows.runState.cancelled'));
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, workflowCustodyState: 'settled' }, coverage })).toBe(t('workflows.run.stoppedCount', { completed: 1, total: 5 }));
    });
    it('describes the persisted conversation refusal through the one problem owner', () => {
        const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
            invocationPath: { blockId: 'a', scope: [] }, attempt: '0', logicalInvocationRecordId: 'inv-1',
            reason: { code: 'workflow_conversation_unavailable', details: { code: 'workflow_conversation_unavailable',
                reason: 'connectedServices', expected: { kind: 'object', ids: ['profile-1'] }, observed: { kind: 'unset' } } } });
        expect(describeWorkflowInvocationCause({ lifecycle: 'failed', reasonCode: progress.reason!.code,
            reasonDetails: progress.reason!.details, blockLabel: 'Review' }))
            .toBe(t('workflows.problem.conversationChecks.connectedServices'));
        // The step's failure card says the same reason, not only that the conversation cannot go on.
        expect(projectWorkflowInvocationRecovery({ run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }), progress, machineHomeDirectory: null }).failureCause)
            .toMatchObject({ kind: 'reported_failure', headline: t('workflows.problem.conversationChecks.connectedServices') });
    });
    it('counts completed runtime occurrences in the Run outcome', () => {
        const coverage = { observedLeafCounts: { completed: 7, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 3, skipped: 0, total: 3 } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe(t('workflows.run.completedCount', { count: 7 }));
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, stepProgress: null }, coverage })).toBe(t('workflows.runState.succeeded'));
    });
    it('keeps retained terminal progress neutral when skipped steps were not recorded', () => {
        const coverage = { observedLeafCounts: { completed: 1, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 2, total: 2 } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: true }))
            .toBe(t('workflows.runState.succeeded'));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: { ...coverage, knownFailure: true } }))
            .toBe(t('workflows.runState.completed_with_failures'));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: { ...coverage, coverage: 'partial' } }))
            .toBe(t('workflows.runState.succeeded'));
    });
    it('distinguishes intentionally skipped authored steps from unfinished work only after successful settlement', () => {
        const coverage = { observedLeafCounts: { completed: 7, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 2, skipped: 1, total: 4 } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage }))
            .toBe(t('workflows.run.completedRestNotNeeded', { completed: 7 }));
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, stepProgress: { completed: 2, total: 4 } }, coverage }))
            .toBe(t('workflows.runState.succeeded'));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: false }))
            .toBe(t('workflows.runState.succeeded'));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: { ...coverage, knownFailure: true } }))
            .toBe(t('workflows.runState.completed_with_failures'));
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, state: 'running' }, coverage }))
            .toBe(t('workflows.runState.running'));
    });
    it('says how far a stopped Run got rather than the bare state word (DESIGN-15 R9)', () => {
        const coverage = { observedLeafCounts: { completed: 1, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'cancelled', workflowCustodyState: 'settled', stepProgress: { completed: 1, total: 5 } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe(t('workflows.run.stoppedCount', { completed: 1, total: 5 }));
        // The count is the server's projection, so a partly loaded history still states it.
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: false })).toBe(t('workflows.run.stoppedCount', { completed: 1, total: 5 }));
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, stepProgress: null }, coverage })).toBe(t('workflows.runState.cancelled'));
        // A step that finished inside a round the Run stopped in counts, as its row on the page says it finished.
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, stepProgress: { completed: 0, total: 5 } }, coverage, finishedSteps: 2 }))
            .toBe(t('workflows.run.stoppedCount', { completed: 2, total: 5 }));
    });
    it('says a stopped Run’s failed steps rather than how few finished (FIN-DESIGN-ACCEPT-9 X4)', () => {
        const failedOne = { observedLeafCounts: { completed: 0, failed: 1, attention: 0 }, coverage: 'complete' as const, knownFailure: true };
        const run = createWorkflowRunSummaryFixture({ state: 'cancelled', workflowCustodyState: 'settled', stepProgress: { completed: 0, total: 1 } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: failedOne })).toBe(t('workflows.run.stoppedFailedCount', { count: 1 }));
        expect(t('workflows.run.stoppedFailedCount', { count: 1 })).toBe('1 step failed.');
        expect(t('workflows.run.stoppedFailedCount', { count: 2 })).toBe('2 steps failed.');
        // A partly loaded history cannot count every failure: the server's progress stays the statement.
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: { ...failedOne, coverage: 'partial' } }))
            .toBe(t('workflows.run.stoppedCount', { completed: 0, total: 1 }));
    });
    it('says which items of a loop finished when a Run stopped inside it', () => {
        const coverage = { observedLeafCounts: { completed: 1, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'cancelled', workflowCustodyState: 'settled',
            stepProgress: { completed: 0, skipped: 0, total: 4, currentLoop: { completed: 1, total: 2 } } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe(t('workflows.run.stoppedCountWithItems',
            { completed: 0, total: 4, itemsCompleted: 1, itemsTotal: 2 }));
        // No item finished: the step count alone is the whole truth.
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, stepProgress: { completed: 0, total: 4, currentLoop: { completed: 0, total: 2 } } }, coverage }))
            .toBe(t('workflows.run.stoppedCount', { completed: 0, total: 4 }));
    });
    it.each(['running', 'cancelled'] as const)('shows finished Improve rounds on a %s no-limit Run', (state) => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 0 }, coverage: 'partial' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state, workflowCustodyState: 'settled',
            stepProgress: { completed: 0, skipped: 0, total: 4, currentLoop: { completed: 2, total: Number.MAX_SAFE_INTEGER } } });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe('2');
    });
    it('describes a claimed continuation and an accepted Stop from their current facts', () => {
        const coverage = { observedLeafCounts: { completed: 1, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'claimed' });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe(t('workflows.runState.running'));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, cancelRequested: true })).toBe(t('workflows.run.stopping'));
        expect(formatWorkflowRunOutcomeLabel({ state: 'claimed', coverage, cancelRequested: true })).toBe(t('workflows.run.stopping'));
    });
    it('uses the classified managed state in the Run headline without hiding terminal or attention outcomes', () => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const machineStatus = resolveManagedMachineWorkStatus({ online: false, nativeState: 'asleep' });
        const context = { coverage, machineReachable: false, machineStatus };
        expect(formatWorkflowRunOutcomeLabel({ ...context, state: 'running' })).toBe(t('managedPower.asleep'));
        expect(formatWorkflowRunOutcomeLabel({ ...context, state: 'running', cancelRequested: true })).toBe(t('managedPower.asleep'));
        expect(formatWorkflowRunOutcomeLabel({ ...context, state: 'succeeded' })).toBe(t('workflows.runState.succeeded'));
        expect(formatWorkflowRunOutcomeLabel({ ...context, state: 'claimed', inAttentionWindow: true, waitingOnlyForYou: false }))
            .toBe(t('workflows.runState.waiting_for_review'));
    });
    it('says a Run whose computer sleeps or wakes is waiting for it, never that its step is running', () => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const run = createWorkflowRunSummaryFixture({ state: 'running' });
        const sentence = (nativeState: 'asleep' | 'starting') => {
            const status = resolveManagedMachineWorkStatus({ online: false, nativeState, machineName: 'B cloud' })!;
            return { word: status.word, line: formatWorkflowRunOutcomeSentence({ run, coverage, runningStep: 'Check the fix',
                machine: { name: 'B cloud', reachable: false, status } }) };
        };
        expect(sentence('asleep').line).toBe(t('workflows.run.machineAsleepSentence', { machine: 'B cloud' }));
        const starting = sentence('starting');
        expect(starting.line).toBe(starting.word);
    });
    // R12 M3 (FIN ruling): the headline says a queued Run waits for its Machine only when presence says it is offline.
    it.each(['queued', 'claimed'] as const)('says a %s Run waits for its offline Machine, and nothing about it when online, unknown or running', (state) => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const machineName = 'nl-build-3';
        expect(formatWorkflowRunOutcomeLabel({ state, coverage, machineReachable: false, machineName }))
            .toBe(t('workflows.run.waitsForMachineOnline', { machine: machineName }));
        expect(formatWorkflowRunOutcomeLabel({ state, coverage, machineReachable: true, machineName }))
            .toBe(t(`workflows.runState.${state}`));
        expect(formatWorkflowRunOutcomeLabel({ state, coverage, machineName }))
            .toBe(t(`workflows.runState.${state}`));
        expect(formatWorkflowRunOutcomeLabel({ state: 'running', coverage, machineReachable: false, machineName }))
            .toBe(t('workflows.runState.running'));
    });
    it('names only live independent lanes and their frozen join, without promising advancement while paused or failed', () => {
        const step = (id: string, name: string) => ({ kind: 'step', id, name,
            document: { text: name, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
        const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'parallel', id: 'lanes', failurePolicy: 'collect_outcomes', branches: [
                { id: 'changelog', name: 'Changelog', blocks: [step('write', 'Write changelog')] },
                { id: 'issues', name: 'Issues', blocks: [step('check', 'Check issues')] },
                { id: 'tests', name: 'Tests', blocks: [step('test', 'Run tests')] },
            ] }, step('review', 'Review the release'),
        ] });
        const row = (id: string, parentRecordId: string | null, memberOrdinal: string,
            lifecycle: WorkflowRunInvocationIndexV1['lifecycle']) =>
            createWorkflowInvocationIndexFixture({ id, parentRecordId, memberOrdinal, lifecycle });
        const invocations = [row('root', null, '0', 'running'), row('parallel', 'root', '0', 'running'),
            row('changelog', 'parallel', '0', 'running'), row('issues', 'parallel', '1', 'running'), row('tests', 'parallel', '2', 'running'),
            row('write', 'changelog', '0', 'waiting_for_review'), row('check', 'issues', '0', 'running'), row('test', 'tests', '0', 'running')];
        const run = createWorkflowRunSummaryFixture({ state: 'running' });
        const params = { run, definition, invocations, historyComplete: true,
            structure: projectWorkflowInvocationStructure({ definition, invocations }) };
        expect(formatWorkflowRunConsequenceSentence(params)).toBe('Issues and Tests keep going. Review the release starts when all 3 lanes finish.');
        expect(formatWorkflowRunConsequenceSentence({ ...params, historyComplete: false })).toBe('Issues and Tests keep going.');
        expect(formatWorkflowRunConsequenceSentence({ ...params, run: { ...run, state: 'paused' } })).toBeNull();
        expect(formatWorkflowRunConsequenceSentence({ ...params, machineReachable: false })).toBeNull();
        expect(formatWorkflowRunConsequenceSentence({ ...params, definition: null })).toBeNull();
        const stopped = invocations.map(row => row.id === 'test' ? { ...row, lifecycle: 'completed' as const } : row);
        expect(formatWorkflowRunConsequenceSentence({ ...params, invocations: stopped })).toBe('Issues keeps going. Review the release starts when all 3 lanes finish.');
        const failed = stopped.map(row => row.id === 'write' ? { ...row, lifecycle: 'failed' as const } : row);
        const failStop = { ...definition, blocks: definition.blocks.map(block => block.kind === 'parallel'
            ? { ...block, failurePolicy: 'fail_stop' as const } : block) };
        expect(formatWorkflowRunConsequenceSentence({ ...params, invocations: failed, definition: failStop })).toBeNull();
        const noLiveWork = stopped.map(row => row.id === 'check' ? { ...row, lifecycle: 'waiting_for_approval' as const } : row);
        expect(formatWorkflowRunConsequenceSentence({ ...params, invocations: noLiveWork })).toBeNull();
    });
    it('names a numbered failed step by its number and keeps its title for its own line (WAVE-ACCEPT-1118D c1)', () => {
        // A long or truncated title never runs into "didn't finish": the sentence carries the number only.
        const title = 'Reply with QA_INBOX_B_PRIVATE_CHILD_1116 only. Do not call tools, read files or delegate.';
        expect(describeWorkflowRunFailedStep({ name: title, ordinal: '1' }))
            .toEqual({ reference: t('workflows.run.stepNumber', { ordinal: '1' }), title });
        // A step the Map does not number is named by its title alone, with no second line repeating it.
        expect(describeWorkflowRunFailedStep({ name: 'For each issue', ordinal: null })).toEqual({ reference: 'For each issue', title: null });
        expect(describeWorkflowRunFailedStep(null)).toBeNull();
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const nothingDone = { observedLeafCounts: { completed: 0, failed: 1, attention: 0 }, coverage: 'complete', knownFailure: true } as const;
        expect(formatWorkflowRunOutcomeSentence({ run, coverage: nothingDone, historyComplete: true,
            failure: { step: describeWorkflowRunFailedStep({ name: title, ordinal: '1' })!.reference, lifecycle: 'failed' } }))
            .toBe('Step 1 didn’t finish.');
    });
    it.each([
        ['failed', 'workflows.run.failedStepOnlySentence'],
        ['interrupted', 'workflows.run.interruptedStepOnlySentence'],
    ] as const)('does not claim finished work for a %s Run before any is known', (state, stepOnly) => {
        const run = createWorkflowRunSummaryFixture({ state });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: false })).toBe(t(`workflows.runState.${state}`));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: false, failure: { step: 'Publish summary' } }))
            .toBe(t(stepOnly, { step: 'Publish summary' }));
    });
    it('names the failed step and retained work without an attention row or complete history', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', stepProgress: { completed: 1, total: 3 } });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, historyComplete: false,
            failure: { step: 'Publish summary' },
        })).toBe('Publish summary didn’t finish. Completed work is kept.');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe('Completed work is kept.');
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, state: 'cancelled', workflowCustodyState: 'settled', stepProgress: undefined }, coverage,
            failure: { step: 'Publish summary' },
        })).toBe(t('workflows.runState.cancelled'));
    });
    it('says completed work is kept only when a step finished (offline Run whose only step failed)', () => {
        const nothingDone = { observedLeafCounts: { completed: 0, failed: 1, attention: 0 }, coverage: 'complete', knownFailure: true } as const;
        const someDone = { ...nothingDone, observedLeafCounts: { completed: 2, failed: 1, attention: 0 } } as const;
        for (const state of ['failed', 'interrupted'] as const) {
            const run = createWorkflowRunSummaryFixture({ state });
            const failure = { step: 'Close preview', lifecycle: 'failed' as const };
            expect(formatWorkflowRunOutcomeSentence({ run, coverage: nothingDone, historyComplete: true, failure }), state)
                .toBe(t('workflows.run.failedStepOnlySentence', { step: 'Close preview' }));
            expect(formatWorkflowRunOutcomeSentence({ run, coverage: nothingDone, historyComplete: true }), state)
                .toBe(t('workflows.run.nothingFinishedSentence'));
            expect(formatWorkflowRunOutcomeSentence({ run, coverage: someDone, historyComplete: true, failure }), state)
                .toBe('Close preview didn’t finish. Completed work is kept.');
        }
        const interrupted = createWorkflowRunSummaryFixture({ state: 'interrupted' });
        expect(formatWorkflowRunOutcomeSentence({ run: interrupted, coverage: nothingDone, historyComplete: true,
            failure: { step: 'For each issue' } })).toBe(t('workflows.run.interruptedStepOnlySentence', { step: 'For each issue' }));
    });
    it('says what an interrupted Run stopped on and that finished work is retained, never the bare word (H3)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', stepProgress: { completed: 1, total: 3 } });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, failure: { step: 'For each issue' } }))
            .toBe(t('workflows.run.interruptedStepSentence', { step: 'For each issue' }));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe(t('workflows.run.interruptedSentence'));
    });
    it('retains an interrupted aggregate while naming the known failed child as failed', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'interrupted', workflowCustodyState: 'pending', stepProgress: { completed: 1, total: 3 } });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        const word = formatWorkflowRunOutcomeLabel({ state: run.state, workflowCustodyState: run.workflowCustodyState, coverage });
        expect(word).toBe(t('workflows.runState.interrupted'));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage,
            failure: { step: 'Check the release summary', lifecycle: 'failed' },
        })).toBe('Check the release summary didn’t finish. Completed work is kept.');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage,
            failure: { step: 'Check the release summary', lifecycle: 'outcome_uncertain' },
        })).toBe(t('workflows.run.interruptedStepSentence', { step: 'Check the release summary' }));
    });
    it('offers an explicit engine replacement only for a stopped unavailable step with settled custody', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed', workflowCustodyState: 'settled' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = WorkflowProgressEnvelopeV1Schema.parse({
            kind: 'happier.workflow-progress.v1' as const,
            invocationPath: { blockId: 'analyze', scope: [] },
            blockKind: 'step' as const,
            attempt: '0', logicalInvocationRecordId: invocation.id,
            reason: { code: 'target_unavailable' as const },
        });
        const project = (overrides: Partial<Parameters<typeof projectWorkflowInvocationRecovery>[0]> = {}) =>
            projectWorkflowInvocationRecovery({ run, invocation, progress, machineHomeDirectory: null, ...overrides });
        expect(project().canRunWithAnotherAgent).toBe(true);
        expect(project({ run: { ...run, workflowCustodyState: 'pending' } }).canRunWithAnotherAgent).toBe(false);
        expect(project({ progress: { ...progress, blockKind: 'action' } }).canRunWithAnotherAgent).toBe(false);
        expect(project({ invocation: { ...invocation, lifecycle: 'running' } }).canRunWithAnotherAgent).toBe(false);
        expect(project({ progress: { ...progress, reason: { code: 'workspace_missing' } } }).canRunWithAnotherAgent).toBe(false);
        expect(project({ progress: null }).canRunWithAnotherAgent).toBe(false);
    });

    it('keeps parent state and invocation lifecycle as separate vocabularies', () => {
        // `interrupted` exists only on the parent; `waiting_for_approval` only
        // on an invocation. Neither mapper may accept the other's value.
        expect(describeWorkflowRunState('interrupted').variant).toBe('attention');
        expect(describeWorkflowInvocationLifecycle('waiting_for_approval').variant).toBe('attention');
        expect(describeWorkflowRunState('paused').variant).toBe('neutral');
        // `queued` and `claimed` are the incumbent Automation parent states the
        // workflow enum extends; they are not an invocation lifecycle.
        expect(describeWorkflowRunState('queued').variant).toBe('neutral');
        expect(describeWorkflowInvocationLifecycle('superseded').variant).toBe('neutral');
    });

    it('reads a structurally successful Run with failed children as done with failures', () => {
        const label = formatWorkflowRunOutcomeLabel({
            state: 'succeeded',
            coverage: { observedLeafCounts: { completed: 3, failed: 1, attention: 0 }, coverage: 'complete', knownFailure: true },
        });

        // Never "all passed" because the container structurally completed.
        expect(label).not.toBe(formatWorkflowRunOutcomeLabel({
            state: 'succeeded',
            coverage: { observedLeafCounts: { completed: 4, failed: 0, attention: 0 }, coverage: 'complete', knownFailure: false },
        }));
    });

    it('does not hide known failures merely because other history pages are missing', () => {
        expect(formatWorkflowRunOutcomeLabel({
            state: 'succeeded',
            coverage: { observedLeafCounts: { completed: 1, failed: 1, attention: 0 }, coverage: 'partial', knownFailure: true },
            historyComplete: false,
        })).toBe(t('workflows.runState.completed_with_failures'));
    });

    it('classifies terminal states exactly', () => {
        expect(isTerminalWorkflowRunState('succeeded')).toBe(true);
        expect(isTerminalWorkflowRunState('outcome_uncertain')).toBe(true);
        // Boundary paused and interrupted remain recoverable, not terminal.
        expect(isTerminalWorkflowRunState('paused')).toBe(false);
        expect(isTerminalWorkflowRunState('interrupted')).toBe(false);
    });

    it('fires the completion moment only on an observed nonterminal to success transition', () => {
        expect(isObservedCompletionTransition({ previousState: 'running', nextState: 'succeeded' })).toBe(true);
        // First render of an already finished Run, and re-entry, must not replay it.
        expect(isObservedCompletionTransition({ previousState: null, nextState: 'succeeded' })).toBe(false);
        expect(isObservedCompletionTransition({ previousState: 'succeeded', nextState: 'succeeded' })).toBe(false);
        // A terminal failure is not the success moment.
        expect(isObservedCompletionTransition({ previousState: 'running', nextState: 'failed' })).toBe(false);
    });

    it('describes a direct Run without inventing a Session it does not have', () => {
        const withoutSession = createWorkflowRunSummaryFixture({ origin: { kind: 'direct' } });
        const withSession = createWorkflowRunSummaryFixture({
            origin: { kind: 'direct', originSessionId: 'session-1' },
        });

        expect(withoutSession.origin.kind).toBe('direct');
        expect(withSession.origin).toMatchObject({ originSessionId: 'session-1' });
    });

    it('offers reattach only for a canonically surviving selected input', () => {
        const run = createWorkflowRunSummaryFixture({
            state: 'interrupted',
            availability: {   },
        });
        const execution = {
            kind: 'session' as const,
            sessionId: 'session-1',
            localInputId: 'input-1',
        };
        const unavailable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };

        expect(canOfferWorkflowInvocationReattach({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'running' }),
            progress: {
                kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step',
                attempt: '0',
                logicalInvocationRecordId: 'invocation-1',
                execution,
            },
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: { kind: 'available' }, retry: unavailable,
                continueSameConversation: unavailable, continueFreshAgent: unavailable,
            },
        })).toBe(true);

        // Recovery availability also covers continuation with a stopped input;
        // it must not be treated as evidence that the old input can reattach.
        expect(canOfferWorkflowInvocationReattach({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
            progress: {
                kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step',
                attempt: '0',
                logicalInvocationRecordId: 'invocation-1',
                execution,
            },
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable, retry: { kind: 'available', causalInvocationIds: ['invocation-1'] },
                continueSameConversation: unavailable, continueFreshAgent: unavailable,
            },
        })).toBe(false);

        // Fresh-agent continuation starts a different execution. It never
        // proves the old input survived and therefore cannot expose Reattach.
        expect(canOfferWorkflowInvocationReattach({
            run: createWorkflowRunSummaryFixture({
                state: 'interrupted',
                availability: {   },
            }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'running' }),
            progress: {
                kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step',
                attempt: '0',
                logicalInvocationRecordId: 'invocation-1',
                execution,
            },
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable, retry: unavailable,
                continueSameConversation: unavailable, continueFreshAgent: { kind: 'available' },
            },
        })).toBe(false);
    });

    it('projects recovery actions from the exact selected row instead of broad Run availability', () => {
        const run = createWorkflowRunSummaryFixture({
            state: 'interrupted',
            availability: {



                inspectExecution: true,
            },
        });
        const progress = {
            kind: 'happier.workflow-progress.v1' as const,
            invocationPath: { blockId: 'analyze', scope: [] },
            blockKind: 'step' as const,
            attempt: '0',
            logicalInvocationRecordId: 'invocation-1',
            execution: { kind: 'session' as const, sessionId: 'session-1', localInputId: 'input-1' },
            workspace: {
                descriptor: {
                    machineId: 'machine-1',
                    directory: '/Users/alice/project',
                    checkoutRootPath: '/Users/alice/project',
                    workspaceRefId: 'workspace-1',
                    checkout: { kind: 'git_worktree' as const, branchName: 'workflow/analyze' },
                },
            },
        };
        const unavailable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };

        const active = projectWorkflowInvocationRecovery({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'running' }),
            progress,
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: { kind: 'available' }, retry: unavailable,
                continueSameConversation: unavailable, continueFreshAgent: unavailable,
            },
            machineHomeDirectory: '/Users/alice',
        });
        expect(active).toMatchObject({
            canInspectExecution: true,
            canReattach: true,
            canRetrySameConversation: false,
            canRetryFreshAgent: false,
            waitingForStop: false,
            workspaceUnavailable: false,
            workspace: {
                directory: '/Users/alice/project',
                displayDirectory: '~/project',
                workspaceRefId: 'workspace-1',
                branchName: 'workflow/analyze',
            },
            unavailableReasons: {
                retry: 'invocation_not_recoverable',
                continueSameConversation: 'invocation_not_recoverable',
            },
        });

        const stopped = projectWorkflowInvocationRecovery({
            run,
            invocation: createWorkflowInvocationIndexFixture({ id: 'selected', parentRecordId: 'parent', lifecycle: 'failed' }),
            progress: { ...progress, execution: undefined },
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable, retry: { kind: 'available', causalInvocationIds: ['selected'] },
                continueSameConversation: unavailable, continueFreshAgent: { kind: 'available' },
            },
            machineHomeDirectory: '/Users/alice',
            invocationHistoryComplete: true,
            invocations: [
                createWorkflowInvocationIndexFixture({ id: 'selected', parentRecordId: 'parent', lifecycle: 'failed' }),
                createWorkflowInvocationIndexFixture({ id: 'waiting', parentRecordId: 'parent', lifecycle: 'pending' }),
                createWorkflowInvocationIndexFixture({ id: 'other-parent', parentRecordId: null, lifecycle: 'pending' }),
            ],
        });
        expect(stopped).toMatchObject({
            canInspectExecution: false,
            canReattach: false,
            canRetrySameConversation: false,
            canRetryFreshAgent: true,
            retryCausalInvocationIds: ['selected'],
            remainingNotStartedSiblingCount: 1,
        });

        // Run-level retry availability never makes an unrelated completed row retryable.
        expect(projectWorkflowInvocationRecovery({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'completed' }),
            progress,
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable, retry: unavailable,
                continueSameConversation: unavailable, continueFreshAgent: unavailable,
            },
            machineHomeDirectory: '/Users/alice',
        })).toMatchObject({ canRetrySameConversation: false, canRetryFreshAgent: false });
    });

    it('offers each retry conversation only when its exact owner decision permits it', () => {
        const unavailable = { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const };
        const params = {
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
            progress: null,
            machineHomeDirectory: null,
        };

        expect(projectWorkflowInvocationRecovery({
            ...params,
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable,
                retry: { kind: 'available', causalInvocationIds: ['invocation-1'] },
                continueSameConversation: { kind: 'available' },
                continueFreshAgent: unavailable,
            },
        })).toMatchObject({ canRetrySameConversation: true, canRetryFreshAgent: false });
        expect(projectWorkflowInvocationRecovery({
            ...params,
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable,
                retry: unavailable,
                continueSameConversation: { kind: 'available' },
                continueFreshAgent: { kind: 'available' },
            },
        })).toMatchObject({ canRetrySameConversation: false, canRetryFreshAgent: false });
    });

    // RV-FIX208 / FIX212: persistence is the only substituted boundary. Get and Retry use the
    // same Protocol owner as production, so an offered recovery must be accepted by that owner.
    it.each(['original-action', 'inherited-after-root', 'inherited-after-IF', 'root', 'IF', 'loop'] as const)
    ('offers an accepted producer Retry for %s without preparing an Agent conversation', async scenario => {
        const f = await createWorkflowDiscussionRoundFixture('projector-in-if');
        let selectedId = f.rounds[2]!.complete;
        f.row(selectedId).index.lifecycle = 'pending';
        if (scenario === 'inherited-after-root') await f.retry(f.currentRoot());
        else if (scenario === 'inherited-after-IF') await f.retry(f.row(selectedId).index.parentRecordId!);
        else if (scenario === 'root') selectedId = await f.retry(f.currentRoot());
        else if (scenario === 'IF') selectedId = await f.retry(f.row(selectedId).index.parentRecordId!);
        else if (scenario === 'loop') selectedId = await f.retry(f.rounds[2]!.frame);
        else selectedId = await f.retry(selectedId);
        f.row(selectedId).index.lifecycle = scenario === 'root' ? 'needs_attention' : 'failed';
        f.seal(f.row(selectedId));
        f.interrupt();

        const { invocation } = await f.inspect(selectedId);
        const availability = invocation.recoveryAvailability;
        expect(availability?.retry.kind).toBe('available');
        if (availability?.retry.kind !== 'available') throw new Error('Expected the producer to offer Retry');
        expect(availability.continueSameConversation).toMatchObject({ kind: 'unavailable', reason: 'recovery_not_prepared' });
        expect(availability.continueFreshAgent).toMatchObject({ kind: 'unavailable', reason: 'recovery_not_prepared' });
        const presentation = projectWorkflowInvocationRecovery({
            run: f.run, invocation: invocation.index, progress: invocation.progress,
            recoveryAvailability: availability, machineHomeDirectory: null,
        });
        expect(presentation).toMatchObject({
            canRetry: true, canRetrySameConversation: false, canRetryFreshAgent: false,
            retryCausalInvocationIds: availability.retry.causalInvocationIds,
        });
        // The conversation spelling matters even for a non-step: same-conversation is refused.
        await expect(f.requestRetry(selectedId, presentation.retryCausalInvocationIds, 'same_conversation'))
            .rejects.toMatchObject({ code: 'ineligible_state' });
        const accepted = await f.requestRetry(selectedId, presentation.retryCausalInvocationIds, 'fresh_agent');
        expect(accepted.disposition).toBe('accepted');
        const replacement = (await f.inspect(accepted.invocation.id)).invocation;
        expect(replacement.progress?.blockKind).toBe(invocation.progress?.blockKind);
        expect(replacement.progress?.blockKind).not.toBe('step');
        expect(replacement.progress?.recovery).toBeUndefined();
        expect(projectWorkflowInvocationRecovery({ run: f.run, invocation: replacement.index,
            progress: replacement.progress, recoveryAvailability: replacement.recoveryAvailability,
            machineHomeDirectory: null })).toMatchObject({ canRetrySameConversation: false, canRetryFreshAgent: false });
        f.interrupt();
        expect((await f.inspect(selectedId)).invocation.recoveryAvailability?.retry)
            .toMatchObject({ kind: 'unavailable', reason: 'invocation_not_recoverable' });
        await expect(f.requestRetry(selectedId, [accepted.invocation.id], 'fresh_agent'))
            .rejects.toMatchObject({ code: 'ineligible_state' });
    });

    it.each([
        ['a failed workflow call', 'workflow', 'failed'],
    ] as const)('offers a plain Retry for %s with the returned causal set and no conversation choice', (_label, blockKind, lifecycle) => {
        const notPrepared = { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const };
        const causalInvocationIds = ['parent-frame', 'selected'];
        const presentation = projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ id: 'selected', lifecycle }),
            progress: WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind, attempt: '0', logicalInvocationRecordId: 'selected',
                invocationPath: { blockId: 'projector', scope: [] },
            }),
            recoveryAvailability: {
                reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
                retry: { kind: 'available', causalInvocationIds },
                continueSameConversation: notPrepared, continueFreshAgent: notPrepared, restoreWorkspace: notPrepared,
            },
            machineHomeDirectory: null,
        });
        expect(presentation).toMatchObject({
            canRetry: true,
            canRetrySameConversation: false,
            canRetryFreshAgent: false,
            retryCausalInvocationIds: causalInvocationIds,
        });
    });

    it('keeps an Agent step on its conversation choices and withholds a plain Retry from it', () => {
        const available = { kind: 'available' as const };
        const notPrepared = { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const };
        const presentation = projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ id: 'selected', lifecycle: 'failed' }),
            progress: WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'selected',
                invocationPath: { blockId: 'analyze', scope: [] },
            }),
            recoveryAvailability: {
                reattach: { kind: 'unavailable', reason: 'invocation_not_recoverable' },
                retry: { kind: 'available', causalInvocationIds: ['selected'] },
                continueSameConversation: notPrepared, continueFreshAgent: available, restoreWorkspace: notPrepared,
            },
            machineHomeDirectory: null,
        });
        expect(presentation).toMatchObject({ canRetry: false, canRetryFreshAgent: true, canRetrySameConversation: false });
    });

    it.each(['action', 'if', 'loop'] as const)('offers no Retry for a %s whose owner answer is unavailable', blockKind => {
        const notRecoverable = { kind: 'unavailable' as const, reason: 'invocation_not_recoverable' as const };
        const presentation = projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ id: 'selected', lifecycle: 'completed' }),
            progress: WorkflowProgressEnvelopeV1Schema.parse({
                kind: 'happier.workflow-progress.v1', blockKind, attempt: '0', logicalInvocationRecordId: 'selected',
                invocationPath: { blockId: 'projector', scope: [] },
            }),
            recoveryAvailability: {
                reattach: notRecoverable, retry: notRecoverable, continueSameConversation: notRecoverable,
                continueFreshAgent: notRecoverable, restoreWorkspace: notRecoverable,
            },
            machineHomeDirectory: null,
        });
        expect(presentation).toMatchObject({ canRetry: false, retryCausalInvocationIds: [] });
    });

    it('offers a prepared continuation only for its exact eligible conversation', () => {
        const unavailable = { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const };
        const params = {
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
            progress: {
                kind: 'happier.workflow-progress.v1' as const,
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step' as const,
                attempt: '0',
                logicalInvocationRecordId: 'invocation-1',
                recovery: { conversation: 'same_conversation' as const, input: { kind: 'original' as const } },
            },
            machineHomeDirectory: null,
            recoveryAvailability: { restoreWorkspace: { kind: 'unavailable' as const, reason: 'recovery_not_prepared' as const },
                reattach: unavailable, retry: unavailable,
                continueSameConversation: unavailable, continueFreshAgent: { kind: 'available' as const },
            },
        };

        expect(projectWorkflowInvocationRecovery(params).canContinuePrepared).toBe(false);
        expect(projectWorkflowInvocationRecovery({
            ...params,
            progress: { ...params.progress, recovery: { ...params.progress.recovery, conversation: 'fresh_agent' } },
        }).canContinuePrepared).toBe(true);
        expect(projectWorkflowInvocationRecovery({ ...params, progress: null }).canContinuePrepared).toBe(false);
    });

    it('keeps possibly active work blocked and treats a missing workspace as a distinct recovery fact', () => {
        const run = createWorkflowRunSummaryFixture({
            state: 'interrupted',
            workflowCustodyState: 'pending',
            availability: {    },
        });
        const projection = projectWorkflowInvocationRecovery({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'outcome_uncertain' }),
            progress: {
                kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'invocation-1',
                reason: { code: 'workspace_unavailable' },
            },
            machineHomeDirectory: null,
        });

        expect(projection).toMatchObject({
            waitingForStop: true,
            workspaceUnavailable: true,
            workspace: null,
            canReattach: false,
            canRetrySameConversation: false,
            canRetryFreshAgent: false,
        });

        expect(projectWorkflowInvocationRecovery({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
            progress: {
                kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'invocation-1',
                reason: { code: 'conversation_workspace_mismatch' },
            },
            machineHomeDirectory: null,
        })).toMatchObject({ workspaceUnavailable: true, canRetrySameConversation: false });
    });

    it('offers workspace restoration only from the exact owner decision', () => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const restorableProgress = {
            kind: 'happier.workflow-progress.v1' as const,
            invocationPath: { blockId: 'analyze', scope: [] },
            blockKind: 'step' as const,
            attempt: '0',
            logicalInvocationRecordId: invocation.id,
            reason: { code: 'workspace_unavailable' },
            workspace: {
                creationIntent: {
                    kind: 'git_worktree' as const,
                    sourceDirectory: '/Users/alice/project',
                    baseRef: 'a'.repeat(40),
                    displayName: 'workflow-analyze',
                    branchMode: 'new' as const,
                },
                descriptor: {
                    machineId: 'machine-1',
                    directory: '/Users/alice/project/.worktrees/workflow-analyze',
                    checkoutRootPath: '/Users/alice/project/.worktrees/workflow-analyze',
                    checkout: { kind: 'git_worktree' as const, branchName: 'workflow-analyze' },
                },
            },
        };
        const run = createWorkflowRunSummaryFixture({
            state: 'interrupted',
            availability: { restoreWorkspace: true },
        });
        const unavailable = { kind: 'unavailable' as const, reason: 'stop_pending' as const };
        const recoveryAvailability = {
            reattach: unavailable, retry: unavailable,
            continueSameConversation: unavailable, continueFreshAgent: unavailable,
            restoreWorkspace: { kind: 'available' as const },
        };

        expect(projectWorkflowInvocationRecovery({
            run, invocation, progress: restorableProgress, recoveryAvailability,
            machineHomeDirectory: '/Users/alice',
        }).canRestoreWorkspace).toBe(true);
        expect(projectWorkflowInvocationRecovery({
            run, invocation, progress: restorableProgress,
            recoveryAvailability: { ...recoveryAvailability, restoreWorkspace: unavailable },
            machineHomeDirectory: '/Users/alice',
        }).canRestoreWorkspace).toBe(false);
        expect(projectWorkflowInvocationRecovery({
            run, invocation, progress: restorableProgress,
            recoveryAvailability: undefined,
            machineHomeDirectory: '/Users/alice',
        }).canRestoreWorkspace).toBe(false);
    });

    /**
     * D4 offers exactly one of two things. Restoring resumes the same Run and
     * keeps its completed work; a reviewed new whole Run repeats it. Offering
     * both at once asked the person to choose between recovering and repeating
     * without saying that one of them was strictly better.
     */
    it('offers a reviewed new Run only when same-Run restoration is impossible', () => {
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const restorableProgress = {
            kind: 'happier.workflow-progress.v1' as const,
            invocationPath: { blockId: 'analyze', scope: [] },
            blockKind: 'step' as const,
            attempt: '0',
            logicalInvocationRecordId: invocation.id,
            reason: { code: 'workspace_unavailable' },
            workspace: {
                creationIntent: {
                    kind: 'git_worktree' as const,
                    sourceDirectory: '/Users/alice/project',
                    baseRef: 'a'.repeat(40),
                    displayName: 'workflow-analyze',
                    branchMode: 'new' as const,
                },
                descriptor: {
                    machineId: 'machine-1',
                    directory: '/Users/alice/project/.worktrees/workflow-analyze',
                    checkoutRootPath: '/Users/alice/project/.worktrees/workflow-analyze',
                    checkout: { kind: 'git_worktree' as const, branchName: 'workflow-analyze' },
                },
            },
        };
        const run = createWorkflowRunSummaryFixture({
            state: 'interrupted',
            // Settled custody is exactly the state in which both offers were
            // live together: nothing is waiting for a stop to be confirmed.
            workflowCustodyState: 'settled',
            availability: { restoreWorkspace: true },
        });
        const unavailable = { kind: 'unavailable' as const, reason: 'workspace_unavailable' as const };
        const recoveryAvailability = {
            reattach: unavailable, retry: unavailable,
            continueSameConversation: unavailable, continueFreshAgent: unavailable,
            restoreWorkspace: { kind: 'available' as const },
        };

        const restorable = projectWorkflowInvocationRecovery({
            run, invocation, progress: restorableProgress, recoveryAvailability,
            machineHomeDirectory: '/Users/alice',
        });
        expect(restorable).toMatchObject({ canRestoreWorkspace: true, canStartReviewedNewRun: false });

        // No restoration producer: the only truthful offer left is a reviewed
        // new whole Run.
        const unrestorable = projectWorkflowInvocationRecovery({
            run,
            invocation,
            progress: { ...restorableProgress, workspace: { descriptor: restorableProgress.workspace.descriptor } },
            recoveryAvailability: { ...recoveryAvailability, restoreWorkspace: unavailable },
            machineHomeDirectory: '/Users/alice',
        });
        expect(unrestorable).toMatchObject({ canRestoreWorkspace: false, canStartReviewedNewRun: true });

        // Every workspace-unavailable reason reaches the same pair of offers.
        expect(projectWorkflowInvocationRecovery({
            run,
            invocation,
            progress: {
                ...restorableProgress,
                reason: { code: 'source_workspace_unavailable' },
                workspace: { descriptor: restorableProgress.workspace.descriptor },
            },
            recoveryAvailability: { ...recoveryAvailability, restoreWorkspace: unavailable },
            machineHomeDirectory: '/Users/alice',
        })).toMatchObject({ canRestoreWorkspace: false, canStartReviewedNewRun: true });
    });

    it('withholds the reviewed new Run while the previous input may still be running', () => {
        const run = createWorkflowRunSummaryFixture({
            state: 'interrupted',
            workflowCustodyState: 'pending',
            availability: { restoreWorkspace: true },
        });

        const projection = projectWorkflowInvocationRecovery({
            run,
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'outcome_uncertain' }),
            progress: {
                kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: 'analyze', scope: [] },
                blockKind: 'step', attempt: '0', logicalInvocationRecordId: 'invocation-1',
                reason: { code: 'workspace_unavailable' },
            },
            machineHomeDirectory: null,
        });

        expect(projection).toMatchObject({
            waitingForStop: true,
            canRestoreWorkspace: false,
            canStartReviewedNewRun: false,
        });
    });

    it('offers no reviewed new Run when the workspace is fine', () => {
        expect(projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture({ state: 'interrupted' }),
            invocation: createWorkflowInvocationIndexFixture({ lifecycle: 'failed' }),
            progress: null,
            machineHomeDirectory: null,
        })).toMatchObject({ workspaceUnavailable: false, canStartReviewedNewRun: false });
    });

    it('projects the exact source invocation identity for iteration-safe workspace display', () => {
        const progress = {
            kind: 'happier.workflow-progress.v1' as const,
            invocationPath: { blockId: 'implement', scope: [] },
            blockKind: 'step' as const,
            attempt: '0',
            logicalInvocationRecordId: 'invocation-2',
            workspace: { descriptor: {
                machineId: 'machine-1',
                directory: '/worktrees/implement',
                checkoutRootPath: '/worktrees/implement',
                sourceInvocation: {
                    producer: { blockId: 'analyze', scope: { kind: 'current' as const } },
                    invocationRecordId: 'inv-analyze-iteration-7',
                },
            } },
        };

        expect(projectWorkflowInvocationRecovery({
            run: createWorkflowRunSummaryFixture(),
            invocation: createWorkflowInvocationIndexFixture(),
            progress,
            machineHomeDirectory: null,
        }).workspace).toMatchObject({
            sourceBlockId: 'analyze',
        });
    });

    /**
     * A waiting or skipped row states its cause from the canonical facts only:
     * the lifecycle and the coordinator's closed reason code. Anything else
     * states nothing rather than a guess.
     */
    it('states a waiting or skipped cause only from its canonical facts', () => {
        expect(describeWorkflowInvocationCause({
            lifecycle: 'skipped', reasonCode: 'condition_false', blockLabel: 'Analyze',
        })).toBe(t('workflows.condition.skippedReason', { block: 'Analyze' }));
        expect(describeWorkflowInvocationCause({
            lifecycle: 'waiting_for_capacity', reasonCode: null, blockLabel: 'Analyze',
        })).toBe(t('workflows.run.capacityOccupied'));
        // A pool whose computers have no room isn't the Workflow's own limit.
        const blockers = ['a', 'b', 'c', 'd'].map(machineId => ({ machineId, reason: 'machine_busy' as const }));
        const poolWait = (count: number) => describeWorkflowInvocationCause({
            lifecycle: 'waiting_for_capacity', reasonCode: null, blockLabel: 'Analyze', roomWaitMachines: { names: { a: 'Studio', b: 'Laptop', c: 'Attic' }, offlineIds: [] },
            poolCapacityWait: WorkflowProgressEnvelopeV1Schema.shape.poolCapacityWait.parse({ kind: 'waiting_for_capacity',
                poolId: '11111111-1111-4111-8111-111111111111', blockers: blockers.slice(0, count) }),
        });
        expect(poolWait(1)).toBe('Studio is busy');
        expect(poolWait(2)).toBe('Studio and Laptop are busy');
        expect(poolWait(4)).toBe('Studio, Laptop, and 2 more are busy');
        // A skip for another reason, or one whose block cannot be named, says nothing invented.
        expect(describeWorkflowInvocationCause({
            lifecycle: 'skipped', reasonCode: 'something_else', blockLabel: 'Analyze',
        })).toBeNull();
        expect(describeWorkflowInvocationCause({
            lifecycle: 'skipped', reasonCode: 'condition_false', blockLabel: null,
        })).toBeNull();
        expect(describeWorkflowInvocationCause({
            lifecycle: 'running', reasonCode: null, blockLabel: 'Analyze',
        })).toBeNull();
    });

    /**
     * An uncertain step says what that means for its kind (07 §6.2): an Agent step may already have
     * changed the workspace, an Action may have run without Happier getting its answer. A plain failed
     * step keeps stating nothing invented.
     */
    it('says what a dated Wait waits for and why it ended, and nothing for a Wait its condition skipped', () => {
        const at = Date.now() - 20 * 86_400_000;
        const waitEndsAt = new Date(at).toISOString();
        const time = formatMoment(at, Date.now());
        const cause = (lifecycle: 'skipped' | 'waiting_for_review', wait: WorkflowProgressEnvelopeV1['wait'], reachable = true) =>
            describeWorkflowInvocationCause({ lifecycle, reasonCode: null, blockKind: 'wait', blockLabel: 'Reply', wait,
                machine: { name: 'Build box', reachable } });
        expect(cause('skipped', { waitEndsAt })).toBe(t('workflows.review.noAnswerBy', { time }));
        expect(cause('waiting_for_review', { waitEndsAt, dateOnly: true })).toBe(t('workflows.review.waitGoesOnThen'));
        expect(cause('waiting_for_review', { waitEndsAt, dateOnly: true }, false))
            .toBe(t('workflows.review.waitGoesOnThenOffline', { machine: 'Build box' }));
        expect(cause('skipped', undefined)).not.toBe(t('workflows.review.noAnswerBy', { time }));
    });

    it('never calls a Wait its date ended a step that was not needed', () => {
        const coverage = { observedLeafCounts: { completed: 2, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        const at = Date.now() - 20 * 86_400_000;
        const run = createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 2, skipped: 1, total: 3 } });
        const unansweredAt = [new Date(at).toISOString()];
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, datedWaits: { settled: 1, unansweredAt } }))
            .toBe(t('workflows.review.completedWithoutAnswer', { time: formatMoment(at, Date.now()) }));
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, datedWaits: { settled: 1, unansweredAt: [] } }))
            .toBe(t('workflows.run.completedCount', { count: 3 }));
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, stepProgress: { completed: 1, skipped: 2, total: 3 } }, coverage, datedWaits: { settled: 1, unansweredAt } }))
            .toBe(t('workflows.run.completedRestNotNeeded', { completed: 2 }));
    });

    it('states an uncertain step by its kind and never for a plain failed step', () => {
        expect(describeWorkflowInvocationCause({
            lifecycle: 'outcome_uncertain', reasonCode: 'workflow_startup_owner_absent', blockKind: 'step', blockLabel: 'ONE',
        })).toBe(t('workflows.recovery.uncertainEffects', { block: 'ONE' }));
        expect(describeWorkflowInvocationCause({
            lifecycle: 'outcome_uncertain', reasonCode: null, blockKind: 'action', blockLabel: 'Open pull request',
        })).toBe(t('workflows.recovery.uncertainAction', { action: 'Open pull request' }));
        expect(describeWorkflowInvocationCause({
            lifecycle: 'failed', reasonCode: 'workflow_startup_owner_absent', blockKind: 'step', blockLabel: 'ONE',
        })).toBeNull();
        // A block that cannot be named is not guessed at.
        expect(describeWorkflowInvocationCause({
            lifecycle: 'outcome_uncertain', reasonCode: null, blockKind: 'step', blockLabel: null,
        })).toBeNull();
    });

    it('keeps Machine availability separate from the canonical Run outcome', () => {
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        const running = createWorkflowRunSummaryFixture({ state: 'running' });
        expect(formatWorkflowRunOutcomeSentence({
            run: running, coverage, machine: { name: 'Mac Studio', reachable: false },
        })).toBe(formatWorkflowRunOutcomeSentence({ run: running, coverage }));
        expect(formatWorkflowRunOutcomeSentence({
            run: running, coverage, machine: { name: 'Mac Studio', reachable: true },
        })).toBe(formatWorkflowRunOutcomeSentence({ run: running, coverage }));
        // A settled Run's outcome is not about the Machine any more.
        const done = createWorkflowRunSummaryFixture({ state: 'succeeded' });
        expect(formatWorkflowRunOutcomeSentence({
            run: done, coverage, machine: { name: 'Mac Studio', reachable: false },
        })).toBe(formatWorkflowRunOutcomeSentence({ run: done, coverage }));
    });

    it('explains why any cleanup would have been skipped even after the assigned Machine reconnects', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'cancelled', errorCode: WORKFLOW_RUN_CLEANUP_MACHINE_OFFLINE_V1 });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        const machine = { name: 'Mac Studio', reachable: true };
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, machine }))
            .toBe('Cancelled · Mac Studio was offline, so any cleanup steps didn’t run');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage }))
            .toBe('Cancelled · the Machine was offline, so any cleanup steps didn’t run');
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, errorCode: null }, coverage, machine })).not.toMatch(/cleanup/i);
    });

    it.each(['cancelled', 'outcome_uncertain'] as const)('says that a %s Run lost its Machine for good', state => {
        const run = createWorkflowRunSummaryFixture({ state, errorCode: 'workflow_machine_ended' });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, machine: { name: 'Cloud box' } }))
            .toBe('Cloud box was stopped or removed before this finished');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe('The Machine was stopped or removed before this finished');
    });

    it.each([
        ['workflow_machine_hours_used', 'The hours for Cloud box were used up before this finished'],
        ['spend_limit_reached', 'This Home or your Team has reached its limit for cloud computers. Try again later or ask an admin.'],
        ['workflow_machine_time_limit', 'Cloud box reached its 24-hour limit before this finished'],
    ])('names %s as the reason a Run ended', (errorCode, sentence) => {
        const run = createWorkflowRunSummaryFixture({ state: 'outcome_uncertain', errorCode });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, machine: { name: 'Cloud box' } })).toBe(sentence);
    });

    it('keeps an unloaded parked hold a full neutral sentence until its kind is known (07 §6.1)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'waiting_for_review' });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run, coverage })).toBe('This run is waiting for you.');
    });

    it('names exact running work and distinguishes parked result review from a Wait-for-you hold (07 §6.1)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'waiting_for_review' });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, state: 'running' }, coverage,
            runningStep: 'Write changelog · Item 2',
        })).toBe('Write changelog · Item 2 is running.');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, attention: {
            step: 'Check the release', waitForYou: false,
        } })).toBe('Nothing else can run until you review.');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, attention: {
            step: 'Check the release', waitForYou: false, reviewCount: 2,
        } })).toBe('Nothing else can run until you review. 2 results need review.');
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, attention: {
            step: t('workflows.page.blocks.waitTitle'), waitForYou: true,
        } })).toBe(t('workflows.review.waitBody'));
        // The held occurrence keeps a full sentence when all other work is parked.
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, attention: {
            step: 'Check the release', waitForYou: true,
        } })).toBe(t('workflows.run.attentionWaitSentence', { step: 'Check the release' }));
        // A Run still working elsewhere leads with "Running", so the sentence says what waits (lab run-A).
        expect(formatWorkflowRunOutcomeSentence({ run: { ...run, state: 'running' }, coverage, attention: {
            step: 'Write changelog', waitForYou: false,
        } })).toBe(t('workflows.run.attentionReviewSentence', { step: 'Write changelog' }));
    });

    it('names an approval hold as waiting for approval, not for review', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'running' });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        // A participant invitation or Action approval is decided in its request, not reviewed as a result.
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, attention: {
            step: 'Fresh opinions', waitForYou: false, waitsForApproval: true,
        } })).toBe(t('workflows.run.attentionApprovalSentence', { step: 'Fresh opinions' }));
    });

    it('says only that a parked Run waits until its held step is known (DESIGN-16 D10)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'waiting_for_review' });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false });
        const word = formatWorkflowRunOutcomeLabel({ state: run.state, coverage, inAttentionWindow: false });
        const line = formatWorkflowRunOutcomeLine({ word, sentence: formatWorkflowRunOutcomeSentence({ run, coverage, attention: null }) });
        // The kind of hold stays unknown, while the Run still has a full sentence.
        expect(line).toBe(t('workflows.run.outcomeLine', {
            word: t('workflows.review.waitTitle'), sentence: t('workflows.run.waitingSentence'),
        }));
    });

    it('reads a running Run whose step is unknown as the word alone (owner R2, 2026-11-15)', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'running' });
        const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: true });
        const word = formatWorkflowRunOutcomeLabel({ state: run.state, coverage });
        expect(formatWorkflowRunOutcomeLine({ word, sentence: formatWorkflowRunOutcomeSentence({ run, coverage, attention: null }) }))
            .toBe(word);
        // A known step keeps its sentence.
        expect(formatWorkflowRunOutcomeLine({ word, sentence: formatWorkflowRunOutcomeSentence({ run, coverage, runningStep: 'Check the fix' }) }))
            .toBe(t('workflows.run.outcomeLine', { word, sentence: t('workflows.run.runningStepSentence', { step: 'Check the fix' }) }));
    });

    it('presents a claimed Run with a known hold through attention while preserving terminal parent authority', () => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 1 }, coverage: 'complete' as const, knownFailure: false };
        expect(describeWorkflowRunState('claimed', { inAttentionWindow: true }))
            .toMatchObject({ state: 'claimed', variant: 'attention', marker: { kind: 'icon', icon: 'hand' }, terminal: false });
        expect(describeWorkflowRunState('running', { inAttentionWindow: true }).marker.kind).toBe('activity');
        expect(formatWorkflowRunOutcomeLabel({ state: 'claimed', coverage, inAttentionWindow: true, waitingOnlyForYou: true }))
            .toBe(t('workflows.review.waitTitle'));
        expect(formatWorkflowRunOutcomeSentence({ run: createWorkflowRunSummaryFixture({ state: 'claimed' }),
            coverage, attention: { step: 'Check the release', waitForYou: true } }))
            .toBe(t('workflows.run.attentionWaitSentence', { step: 'Check the release' }));
        expect(formatWorkflowRunOutcomeLabel({ state: 'claimed', coverage: {
            ...coverage, observedLeafCounts: { completed: 1, failed: 0, attention: 0 },
        } })).toBe(t('workflows.runState.running'));
    });

    it('describes known Agent review attention without parking concurrent work or guessing a terminal parent', () => {
        const coverage = { observedLeafCounts: { completed: 0, failed: 0, attention: 1 }, coverage: 'partial' as const, knownFailure: false };
        // The public attention window is membership evidence; a review hold is
        // not a Wait-for-you block and does not make a running parent parked.
        for (const state of ['queued', 'claimed'] as const) {
            expect(formatWorkflowRunOutcomeLabel({ state, coverage, inAttentionWindow: true, waitingOnlyForYou: false }))
                .toBe(t('workflows.runState.waiting_for_review'));
        }
        expect(formatWorkflowRunOutcomeLabel({ state: 'running', coverage, inAttentionWindow: true }))
            .toBe(t('workflows.runState.running'));
        expect(formatWorkflowRunOutcomeLabel({ state: 'succeeded', coverage, inAttentionWindow: true }))
            .toBe(t('workflows.runState.succeeded'));
    });
});

describe('describeWorkflowSetupOutcome', () => {
    const homeId = 'srv_home';
    const machineId = 'machine-1';
    // The frozen Setup action's literal input, in the shape a Bot template software install freezes.
    function setupBlock(packages: readonly Readonly<{ name: string; version?: string }>[]) {
        const steps = [{ id: 'package-apt', kind: 'package', manager: 'apt', state: 'present', packages }];
        const selection = { ref: { pluginId: 'happier.machine.recipes', recipeId: 'install-package', revision: '1' },
            inputs: { package: { manager: 'apt', apt: { name: packages[0]!.name } } } };
        const target = { homeId, machineId,
            sources: [{ kind: 'direct', setup: { items: [{ kind: 'softwareRecipe', selection }] } }],
            desiredRevision: 1,
            recipePlans: [{ sourceIndex: 0, itemIndex: 0, plan: { v: 1,
                basis: { kind: 'setup', machineId, desiredRevision: 1, selection },
                steps,
                nativeFacts: [{ stepId: 'package-apt', status: 'drifted', facts: { manager: 'apt', architecture: 'amd64',
                    packages: packages.map((item) => ({ manager: 'apt', name: item.name, present: false })), unresolvedPackages: [] } }],
                planDigest: '5313b242a64b9a2e163657fb87a31a2a0165aa384fa9f45068b541871078f4a7' } }],
            exclusions: [] };
        return { id: 'setup-0', kind: 'action' as const, actionId: MACHINE_SETUP_APPLY_ACTION_ID_V1, input: {
            homeId: { kind: 'literal' as const, value: homeId },
            machineId: { kind: 'literal' as const, value: machineId },
            targets: { kind: 'literal' as const, value: [target] },
        } };
    }

    it('names the one package a finished Setup installed, and where', () => {
        const outcome = describeWorkflowSetupOutcome({ blocks: [setupBlock([{ name: 'sl', version: '5.02' }])],
            machine: { id: machineId, name: 'NODE3' } });
        expect(outcome?.label).toBe(t('workflows.run.setupInstalledOne', { name: 'sl 5.02', machine: 'NODE3' }));
        expect(outcome?.packages).toEqual(['sl 5.02']);
        const run = createWorkflowRunSummaryFixture({ state: 'succeeded', stepProgress: { completed: 1, skipped: 0, total: 1 } });
        const coverage = { observedLeafCounts: { completed: 1, failed: 0, attention: 0 }, coverage: 'complete' as const, knownFailure: false };
        expect(formatWorkflowRunOutcomeSentence({ run, coverage, setup: outcome }))
            .toBe(t('workflows.run.setupInstalledSentence', { summary: outcome!.label }));
    });

    it('counts several packages and lists them', () => {
        const outcome = describeWorkflowSetupOutcome({ blocks: [setupBlock([{ name: 'ripgrep' }, { name: 'fd-find' }, { name: 'jq' }])],
            machine: { id: machineId, name: 'NODE3' } });
        expect(outcome?.label).toBe(t('workflows.run.setupInstalledMany', { count: 3, machine: 'NODE3' }));
        expect(outcome?.packages).toEqual(['ripgrep', 'fd-find', 'jq']);
    });

    it('says nothing it cannot read from the frozen input', () => {
        const bound = setupBlock([{ name: 'sl' }]);
        expect(describeWorkflowSetupOutcome({ blocks: [{ ...bound, input: { ...bound.input,
            targets: { kind: 'input', name: 'targets' } } }], machine: null })).toBeNull();
        expect(describeWorkflowSetupOutcome({ blocks: [], machine: null })).toBeNull();
    });
});

describe('failure remedies', () => {
    it('reads the typed admin-access-disabled refusal as a Machine setting to change before running again', () => {
        const run = createWorkflowRunSummaryFixture({ state: 'failed' });
        const invocation = createWorkflowInvocationIndexFixture({ lifecycle: 'failed' });
        const progress = (code: string) => WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
            blockKind: 'action', invocationPath: { blockId: 'setup-0', scope: [] }, attempt: '0',
            logicalInvocationRecordId: invocation.id, reason: { code,
                message: 'Machine administrator access is disabled. Configure administrator access on this Machine, then review and retry.' } });
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress: progress('mode_none'), machineHomeDirectory: null })
            .remedy).toBe('configure_admin_access');
        // A prerequisite this Machine can't support fails the same way unchanged: its setup is the way forward.
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress: progress('native_check_unsupported'),
            machineHomeDirectory: null }).remedy).toBe('review_machine_setup');
        expect(projectWorkflowInvocationRecovery({ run, invocation, progress: progress('native_effect_failed'),
            machineHomeDirectory: null }).remedy).toBeNull();
    });
});

it('uses the fold wording for an exhausted Run and its Map', () => {
    const run = createWorkflowRunSummaryFixture({ state: 'succeeded' });
    const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: true, runState: run.state });
    const loopOutcome = { kind: 'exhausted', rounds: 2 } as const;
    const expected = t('workflows.triggerRunFold.reviewDidNotConverge', { count: 2 });
    const params = { coverage, loopOutcome, catalogRef: 'builtin:review-and-converge' };
    expect(formatWorkflowRunOutcomeSentence({ ...params, run })).toBe(expected);
    expect(formatWorkflowRunOutcomeLabel({ ...params, state: run.state })).toBe(expected);
});

it.each([
    { value: 'nothing_confirmed', says: 'reviewImprove.nothingConfirmed' },
    { value: 'confirmed_findings_fixed', says: 'reviewImprove.fixedConfirmed' },
    { value: 'unchanged_work', says: 'reviewImprove.changedNothing' },
    { value: 'no_confirmed_findings', says: 'workflows.runState.succeeded' },
] as const)('says why a Review that fixes and reviews again ended ($value) before its steps are read', ({ value, says }) => {
    const run = createWorkflowRunSummaryFixture({ state: 'succeeded' });
    const coverage = summarizeWorkflowInvocationCoverage([], { kindsByInvocationId: new Map(), historyComplete: false, runState: run.state });
    const params = { coverage, loopOutcome: { kind: 'decision', value } } as const;
    expect(formatWorkflowRunOutcomeSentence({ ...params, run, historyComplete: false })).toBe(t(says));
    expect(formatWorkflowRunOutcomeLabel({ ...params, state: run.state })).toBe(t(says));
});
