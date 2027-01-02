import { describe, expect, it, vi } from 'vitest';

import { createSharedPoolRunSignInRefusalV1, nameSharedPoolStartFailureV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { WORKFLOW_OPERATION_ERROR_CODES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { normalizeWorkflowActionThrownError } from '@happier-dev/protocol/actions/executor/workflowAccountActions';
import { WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { actionStartTargetUnavailableV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { readMissingProfileUpgradeRefusalV1 } from '@happier-dev/protocol/profiles/read';
import { createPqAccountForeignMachineFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { deriveAcpRegistryDefinitionId } from '@happier-dev/protocol/registries/registrySourcesV1';
import { AutomationApiError } from '@/sync/api/automations/apiAutomationHttp';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { createActionExecuteFailureError, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

// This presentation suite does not start a native worklet runtime.
vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (callback: (...args: unknown[]) => unknown, ...args: unknown[]) => callback(...args),
}));

import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { EMPTY_WORKFLOW_TRIGGER_DRAFT, editWorkflowTriggerDraft, saveWorkflowTriggerDraft } from '../triggers/workflowTriggerDraft';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from './workflowRunDisplayName';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string, params?: Record<string, unknown>) => (
        key === 'machineAgents.blockNotInstalled' ? `${params?.agent} is not installed on ${params?.machine}`
            : key === 'workflows.problem.preExecution.settingUnreadable' ? `${key}: ${params?.place}`
            : key === 'workflows.recovery.ownAgentUnavailable' ? `${key}: ${params?.agent}`
            : key === 'workflows.issue.conversationAgentDiffers' ? `${key}: ${params?.step}`
            : key === 'workflows.start.accountOnlyStep' ? `Localized remedy for ${params?.step}` : key) });
});

import {
    describeKnownWorkflowRunFailure,
    formatWorkflowDefinitionContentUnavailableReason,
    formatWorkflowReasonDetails,
    describeWorkflowStepSignInRefusal,
    describeWorkflowStepEnding,
    describeWorkflowReplyHandoffProblem,
    formatWorkflowRunMissedCause,
    describeWorkflowTargetUnavailableProblem,
    nameMissingAgentProblem,
    resolveWorkflowProblemPresentation,
    resolveWorkflowRunProblemPresentation,
    resolveWorkflowsUnavailablePresentation,
} from './workflowProblemPresentation';

it('explains a retained Session start refusal in the Workflow step', () => {
    const message = describeWorkflowStepEnding({
        reason: { code: 'spawn-rejected' },
        execution: { kind: 'action', actionId: 'session.message.send', actionRequestId: 'request',
            localInputId: 'input', input: { sessionId: 'session', reply: 'none' } },
        result: { status: 'failed', code: 'resume_failed', localId: 'input',
            admissionResult: { status: 'accepted', localId: 'input' },
            errorDetail: { kind: 'launch_error', code: 'spawn-rejected', message: 'raw startup error' } },
    });
    expect(message).toBe('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted');
    const failure = WorkflowActionFailureV1Schema.parse({
        ok: false, errorCode: 'resume_failed', error: 'resume_failed', details: { reason: 'spawn-rejected' },
    });
    expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
        message: failure.error, rawCode: failure.errorCode, failure,
    }), 'run')).toMatchObject({ message, repair: 'none' });
});

function actionError(rawCode: string | null, message = 'server-internal reason'): WorkflowActionError {
    return new WorkflowActionError({ message, rawCode });
}

/**
 * One mapping, every workflow surface. The library, the editor, Run detail and
 * the availability gate all read this module, so a closed Protocol code can
 * never reach a person as prose the server chose or as the identifier itself.
 */
describe('workflowProblemPresentation', () => {
    it('presents the same admission refusal after a Workflow start is rejected', () => {
        const errorCode = 'computer_owner_encryption_disabled';
        const refusal = projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse({
            error: 'invalid_request', code: errorCode,
        }));
        const normalized = normalizeWorkflowActionThrownError(createActionExecuteFailureError(refusal), undefined, true, 'workflow.run.start');
        const failure = WorkflowActionFailureV1Schema.parse(normalized);
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }))).toMatchObject({ code: errorCode, message: 'errors.computerOwnerEncryptionDisabled', repair: 'none' });
    });

    it('names the step whose called Workflow is missing at start', () => {
        const failure = WorkflowActionFailureV1Schema.parse({
            ok: false, effectAttempted: false, errorCode: 'source_unavailable', error: 'source_unavailable',
            details: { blockId: 'weigh-harvest', blockTitle: 'Weigh the harvest' },
        });
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }), 'start')).toMatchObject({
            message: 'Weigh the harvest · workflows.problem.sourceUnavailable', repair: 'none',
        });
    });

    it('keeps the existing Home read failure sentence at start', () => {
        const failure = WorkflowActionFailureV1Schema.parse(
            normalizeWorkflowActionThrownError(new Error('Home did not respond'), undefined, true, 'workflow.run.start'),
        );
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }), 'start')).toMatchObject({
            message: 'workflows.readState.storageBody', repair: 'retry',
        });
    });

    it('names the step whose Agent cannot join the conversation it shares', () => {
        const issue = { code: 'conversation_workspace_mismatch', path: '/blocks/1/execution/agentTarget', blockId: 'step-2',
            message: 'refused', severity: 'error' };
        const failure = WorkflowActionFailureV1Schema.parse(normalizeWorkflowActionThrownError(createActionExecuteFailureError({ ok: false,
            effectAttempted: false, errorCode: 'invalid_input', error: 'refused',
            details: { blockId: 'step-2', blockTitle: 'Review', issues: [issue] } }), undefined, true, 'workflow.run.start'));
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }), 'start')).toMatchObject({ message: 'workflows.issue.conversationAgentDiffers: Review', repair: 'none' });
    });

    it('names the shared pool that stopped a new step', () => {
        const poolName = 'Night shift';
        const startRefusal = createSharedPoolRunSignInRefusalV1(poolName);
        const withdrawn = nameSharedPoolStartFailureV1(poolName, {
            ok: false, errorCode: 'team_credential_access_removed', error: 'team_credential_access_removed',
        });
        expect(describeWorkflowStepSignInRefusal('connected_account_not_lendable', startRefusal.message)).toContain(poolName);
        expect(describeWorkflowStepSignInRefusal(withdrawn.errorCode, withdrawn.error)).toContain(poolName);
    });

    it('names the Agent when a trigger cannot start it in Ask', () => {
        expect(describeWorkflowStepSignInRefusal('acp_permission_intent_unsupported', '“Kiro” · Launch refused'))
            .toBe('Kiro: session.startFailure.cause.acp_permission_intent_unsupported');
    });

    it.each(['action_forbidden', 'credential_scope_denied'])('shows access denied for a Run now %s refusal', errorCode => {
        const failure = WorkflowActionFailureV1Schema.parse({ ok: false, errorCode, error: errorCode });
        const error = new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode, failure });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            message: 'workflows.problem.accessDenied', repair: 'none', accessibilitySemantics: 'alert',
        });
    });
    it.each([
        ['target_unavailable', 'engine_unavailable', 'workflows.problem.preExecution.engineUnavailable'],
        ['machine_access_withdrawn', undefined, 'session.machineNoLongerAvailable'],
        ['saved_secret_unavailable', undefined, 'workflows.problem.preExecution.savedSecretUnavailable'],
        ['role_target_unavailable', undefined, 'workflows.problem.roleTargetUnavailable'],
        ['database_finding_unreadable', undefined, 'workflows.problem.databaseFindingUnreadable'],
        ['project_script_not_found', undefined, 'workflows.problem.projectScriptNotFound'],
        ['database_finding_filtered', undefined, 'workflows.problem.databaseFindingFiltered'],
        ['database_finding_trigger_changed', undefined, 'workflows.problem.databaseFindingTriggerChanged'],
        ['profile_upgrade_required', undefined, 'workflows.problem.preExecution.profileUpgradeRequired'],
    ] as const)('uses the recorded %s / %s cause when it is available', (errorCode, reason, message) => {
        const cause: ActionFailureCauseV1 | undefined = reason === undefined ? undefined : {
            phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode,
            httpStatus: null, diagnostic: { reason },
        };
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode }, cause)?.message).toBe(message);
    });

    it('keeps the unfinished upgrade apart from a Preset that is gone when a start is refused', () => {
        const refusal = (retained: readonly unknown[]) => readMissingProfileUpgradeRefusalV1('mine', { status: 'ready', source: 'destination',
            records: [], diagnostics: [] } as unknown as Parameters<typeof readMissingProfileUpgradeRefusalV1>[1], { profiles: retained })
            ?? actionStartTargetUnavailableV1(undefined, 'agent_start_context', 'profile_unavailable');
        const said = (retained: readonly unknown[]) => {
            const failure = WorkflowActionFailureV1Schema.parse(refusal(retained));
            return resolveWorkflowProblemPresentation(new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode, failure })).message;
        };
        expect(said([{ id: 'mine' }])).toBe('workflows.problem.preExecution.profileUpgradeRequired');
        expect(said([])).toBe('workflows.problem.preExecution.profileUnavailable');
    });

    it('names the Role and both installed Agents when schedule admission cannot choose one', () => {
        const code = 'target_unavailable';
        const failure = normalizeWorkflowActionThrownError(Object.assign(new Error(code), { code,
            details: { code, reason: 'engine_unavailable', roleId: 'assistant', roleName: 'Digest assistant',
                blockId: 'digest', installedAgents: ['OpenCode', 'Codex'] },
        }), undefined, true, 'workflow.trigger.add');
        const presentation = resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }));
        expect(presentation.code).toBe(code);
        expect(presentation.message).toContain('Digest assistant');
        expect(presentation.message).toContain('OpenCode');
        expect(presentation.message).toContain('Codex');
    });

    it.each([
        ['team', 'leveledSettings.place.team'], ['group', 'leveledSettings.place.group'],
        ['project', 'leveledSettings.place.project'], ['home', 'leveledSettings.place.home'],
    ] as const)('says that nothing was started and names the %s whose setting could not be read', (settingSource, place) => {
        const cause: ActionFailureCauseV1 = { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable',
            httpStatus: null, diagnostic: { reason: 'selection_unavailable', settingSource, settingId: 'coordinationBigWork' } };
        const problem = resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'target_unavailable' }, cause);
        expect(problem?.message).toContain('workflows.problem.preExecution.settingUnreadable');
        expect(problem?.message).toContain(place);
        expect(problem?.message).toContain('leveledSettings.bigWork.title');
    });

    it.each(['member', 'personal-project'] as const)('says it is the person’s own setting when their %s choice could not be read', settingSource => {
        expect(describeWorkflowTargetUnavailableProblem({ reason: 'selection_unavailable', settingSource }).message)
            .toBe('workflows.problem.preExecution.ownSettingUnreadable');
    });

    it('asks for a project when a new trigger has none to run in', async () => {
        const neverWritten = async (): Promise<never> => { throw new Error('Nothing may be written without a project'); };
        const failed = await saveWorkflowTriggerDraft({ workflow: 'wf-1', project: null, set: null,
            writer: { add: neverWritten, update: neverWritten, remove: neverWritten },
            draft: editWorkflowTriggerDraft(EMPTY_WORKFLOW_TRIGGER_DRAFT, { kind: 'add', clientId: 'new-1', trigger: {
                kind: 'schedule', schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: 'UTC' }, enabled: true } }) });
        if (failed.kind !== 'failed') throw new Error('Expected the save to be refused');
        expect(resolveWorkflowProblemPresentation(failed.error)).toMatchObject({ message: 'projects.noneOpenDescription', repair: 'none' });
    });

    it('names a built-in Role as the App shows it, and keeps the name a person gave it', () => {
        const message = (roleName: string) => describeWorkflowTargetUnavailableProblem({
            reason: 'engine_unavailable', roleId: 'reviewer', roleName }).message;
        expect(message('Reviewer')).toContain('roles.builtInNames.reviewer');
        expect(message('Security desk')).toContain('Security desk');
    });

    it.each([['not_shareable', 'newSession.startSecretNotShareable'], ['linked_to_vault', 'newSession.startSecretLinkedToVault'],
        ['unavailable', 'newSession.startSecretUnavailable']])('names the saved secret when a schedule cannot take it along (%s)', (reason, message) => {
        const details = { name: 'API_KEY', reason };
        const failure = normalizeWorkflowActionThrownError(createActionExecuteFailureError({ ok: false, errorCode: 'saved_secret_unavailable',
            error: "The saved secret for 'API_KEY' can't go to that computer.", effectAttempted: false, details }), undefined, true, 'workflow.trigger.add');
        expect(failure).toMatchObject({ errorCode: 'saved_secret_unavailable', error: "The saved secret for 'API_KEY' can't go to that computer.", details });
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode,
            failure, actionFailure: failure, rawDetails: details })).message).toBe(message);
    });

    it('says the computer is unavailable when it is away at the moment of a Start', () => {
        const actionFailure = { ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available',
            effectAttempted: false } as const;
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: actionFailure.error, rawCode: actionFailure.errorCode, actionFailure,
        }), 'start')).toMatchObject({ message: 'workflows.problem.targetUnavailable', repair: 'retry' });
    });

    it('names the unreachable Home when a waiting Workflow step cannot read currentness', () => {
        const failure = normalizeWorkflowActionThrownError(
            Object.assign(new Error('server_unreachable'), { code: 'server_unreachable' }),
            undefined, true, 'workflow.run.invocations.complete_review');
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure, actionFailure: failure,
        }), 'run')).toMatchObject({ message: 'settingsPlugins.targetSelection.unreachableThisHome', repair: 'retry' });
    });

    it('explains why a Plain Account cannot open an encrypted Workflow', () => {
        const failure = normalizeWorkflowActionThrownError(new AccountRecipientKeyUnavailableError('plain_account'),
            undefined, true, 'workflow.run.start');
        const presentation = resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure,
        }));
        expect(presentation).toMatchObject({ code: 'recipient_key_unavailable',
            message: 'workflows.problem.encryptedWorkflowPlainAccount', repair: 'none' });
    });

    it('shows the MCP sign-in prerequisite when a webhook subscription is refused', () => {
        const presentation = resolveWorkflowProblemPresentation(actionError('mcp_sign_in_required'));
        expect(presentation.message).toBe('workflows.problem.mcpWebhookSignInRequired');
        expect(presentation.repair).toBe('none');
        expect(presentation.technicalDetails?.find(detail => detail.key === 'code')?.value).toBe('mcp_sign_in_required');
    });

    it('says that a schedule cannot start a repository file on a computer that keeps no usable sign-in', () => {
        expect(resolveWorkflowProblemPresentation(actionError('workflow_repository_sign_in_required'))).toMatchObject({
            message: 'workflows.destination.repository.scheduleRestricted', repair: 'none' });
    });

    it.each([
        actionError('automation_resource_consent_required'),
        new AutomationApiError({ code: 'automation_resource_consent_required', status: 400 }),
    ])('shows a resource consent refusal as a prerequisite the user must resolve before retrying', error => {
        const presentation = resolveWorkflowProblemPresentation(error);
        expect(presentation).toMatchObject({
            message: 'workflows.problem.automationResourceConsentRequired',
            repair: 'none', repairLabel: null, accessibilitySemantics: 'alert',
        });
    });

    // An unattended trigger save carries Home's arm refusal unchanged through the trigger Action's envelope
    // (HOME-CARRIER 12:05): each says its own next step, keeps the code in Technical details, and saving again
    // rebuilds the arm from current facts.
    it('says to connect the database login again only where one is involved', () => {
        const refused = (rawDetails?: unknown) => resolveWorkflowProblemPresentation(new WorkflowActionError({
            message: 'broker_signer_unavailable', rawCode: 'broker_signer_unavailable', rawDetails })).message;
        expect(refused()).toBe('workflows.bi.hostedBrokerSignerUnavailable');
        expect(refused({ databaseLogin: true })).toBe('workflows.bi.hostedBrokerSignerOrLoginUnavailable');
    });

    it.each([
        ['broker_signer_unavailable', 'workflows.bi.hostedBrokerSignerUnavailable'],
        ['broker_scope_mismatch', 'workflows.bi.hostedBrokerPackageInvalid'],
        ['broker_permission_unconfirmed', 'standingPermissions.pausedProblem'],
    ])('keeps the Broker refusal visible after a failed Stop Action (%s)', (rawCode, message) => {
        const failure = normalizeWorkflowActionThrownError(
            actionError(rawCode), undefined, true, WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
        );
        const error = new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure, actionFailure: failure,
        });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({ message, repair: 'none' });
    });

    it('explains why a saved GitLab push trigger cannot switch to Automatic', () => {
        const failure = normalizeWorkflowActionThrownError(
            createActionExecuteFailureError({
                ok: false, errorCode: 'gitlab_webhook_signing_unavailable', error: 'gitlab_webhook_signing_unavailable',
            }), undefined, true, WORKFLOW_TRIGGER_UPDATE_ACTION_ID,
        );
        const error = new WorkflowActionError({
            message: failure.error, rawCode: failure.errorCode, failure, actionFailure: failure,
        });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            message: 'projects.deployments.overviewStatus.pushAccount.askOnly', repair: 'none',
        });
    });

    it('says that the owner has to share the computer when it refused the Run for that', () => {
        const rawCode = 'machine_owner_share_required';
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({ message: rawCode, rawCode })))
            .toMatchObject({ message: 'errors.machineOwnerShareRequired', repair: 'none' });
    });

    it.each([
        ['automation_rearm_required', 'workflows.triggers.custody.refusals.rearmRequired', 'retry'],
        ['automation_controller_online_required', 'workflows.triggers.custody.refusals.controllerOnlineRequired', 'retry'],
        // Saving again cannot turn the Account's setting on.
        ['automation_hosted_escrow_not_enabled', 'workflows.triggers.custody.refusals.hostedEscrowNotEnabled', 'none'],
        ['automation_broker_unavailable', 'workflows.triggers.custody.refusals.brokerUnavailable', 'retry'],
        // Trying again gives a Home no Broker.
        ['automation_broker_not_set_up', 'workflows.triggers.custody.refusals.brokerNotSetUp', 'none'],
        ['automation_hosted_escrow_unavailable', 'workflows.triggers.custody.refusals.hostedEscrowUnavailable', 'retry'],
        ['automation_hosted_escrow_not_supported', 'workflows.triggers.custody.refusals.hostedEscrowNotSupported', 'none'],
        ['hosted_sql_concurrency_unavailable', 'workflows.bi.hostedSqlUnavailable', 'none'],
        ['broker_operation_unavailable', 'workflows.problem.generic', 'none'],
    ] as const)('presents the %s arm save refusal with its own next step', (errorCode, messageKey, repair) => {
        const error = new WorkflowActionError({ message: errorCode, rawCode: errorCode });
        const presentation = resolveWorkflowProblemPresentation(error);
        expect(presentation).toMatchObject({ code: errorCode, message: messageKey, repair });
        expect(presentation.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'code', value: errorCode }),
        ]));
    });

    it.each([
        ['workspace_unavailable', 'workflows.problem.workspaceUnavailable'],
        ['machine_isolation_sandbox_unavailable', 'machineDetailPage.isolation.outcome.unavailable'],
        ['session_holder_unavailable', 'session.startFailure.cause.session_holder_unavailable'],
        ['machine_setup_operation_unavailable', 'workflows.problem.machineSetupFailed'],
        ['machine_setup_app_preparation_unavailable', 'cloudComputers.appSetupUnavailable'],
        ['intent_changed', 'session.startFailure.cause.intent_changed'],
        ['committed_revision_unavailable', 'workflows.problem.committedRevisionUnavailable'],
        ['REMOTE_AUTH_REQUIRED', 'workflows.problem.repositoryAccountUnavailable'],
        ['workspace_conflict', 'workflows.problem.workspaceConflict'],
        ['project_files_copy_unavailable', 'workflows.problem.projectFilesCopyUnavailable'],
        ['project_files_copy_source_offline', 'workflows.problem.projectFilesCopySourceOffline'],
        ['project_files_copy_source_unreadable', 'workflows.problem.projectFilesCopySourceUnreadable'],
        ['machines_unreachable', 'workspaceSync.error.machinesUnreachable'],
        ['machines_unreachable_no_relay', 'workspaceSync.error.machinesUnreachableNoRelay'],
        ['ACP_CATALOG_UNAVAILABLE', 'settings.acpCatalogUnavailable'],
        ['agent_isolation_unavailable', 'errors.agentIsolationUnavailable'],
        ['ssh_host_key_changed', 'settings.accessEndpoints.limitation.host-key-mismatch'],
        ['dedicated_identity_unsupported', 'managedMachines.creation.serverImageUnsupported'],
        ['resource_absent_under_current_key', 'managedMachines.creation.absentUnderCurrentKey'],
        ['machine_registration_unconfirmed', 'managedMachines.creation.registrationUnconfirmed'],
        ['plan_changed', 'managedMachines.creation.setupChanged'],
        ['machine_setup_setup_failed', 'workflows.problem.machineSetupFailed'],
        ['cloud_runs_required', 'workflows.triggers.composerSentence.needsCloudRuns'],
        ['native_ssh_host_key_unavailable', 'pluginSurfaces.state.unreachable.title'],
        ['broker_operation_unavailable', 'workflows.triggers.custody.refusals.savedKeyUnusable'],
        ['broker_permission_unconfirmed', 'standingPermissions.pausedProblem'],
        ['home_not_guest_reachable', 'managedMachines.creation.homeNotGuestReachable'],
        ['terms_acceptance_required', 'session.startFailure.cause.terms_acceptance_required'],
        ['manager_forbidden', 'sessionWork.putUnder.errors.forbidden'],
        // The provider started the computer; its Happier is what stayed silent.
        ['daemon_not_running', 'machineDetailPage.recovery.daemonDown'],
        ['prompt_doc_not_found', 'artifacts.promptNotFound'],
        ['artifact_encryption_material_unavailable', 'workflows.problem.encryptedContentUnavailable'],
        ['encryption_material_unavailable', 'workflows.problem.encryptedContentUnavailable'],
        // A computer without the Account key reports only the code of a refused start.
        ['placement_requires_session_machine', 'workflows.problem.placementRequiresSessionMachine'],
        ['placement_cannot_read_private_session_preset', 'workflows.problem.placementCannotReadPrivateSessionPreset'],
        ['placement_cannot_use_provider', 'workflows.problem.placementCannotUseProvider'],
    ])('shows %s on a failed Run before its invocation details arrive', (errorCode, message) => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode })).toMatchObject({ message });
    });

    // Every reason for which a Home ends a Run that never got its cloud computer.
    it.each([
        'invalid_request', 'permission_denied', 'team_seat_required', 'account_mode_mismatch', 'acquisition_disabled',
        'preset_not_found', 'preset_archived', 'hosted_launch_requires_plain_preset', 'automation_rearm_required',
        'automation_resource_consent_required', 'credential_unavailable', 'terms_acceptance_required', 'no_trusted_machine_online',
        'insufficient_credits', 'spend_limit_reached', 'concurrent_computer_limit_reached', 'plan_lapsed', 'lease_unavailable', 'provider_unavailable',
        'broker_operation_unavailable', 'home_compute_policy_excluded', 'team_compute_policy_excluded',
        // Nothing the Run's Machine Pool could give it.
        'pool_no_available_machine', 'preset_limit_reached', 'controller_unavailable',
    ])('says why a Run waiting for a cloud computer failed with %s', (errorCode) => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode })?.message).not.toBe('errors.operationFailed');
    });

    it.each(['plugin_connected_account_binding_unavailable', 'credential_snapshot_unavailable'])(
        'uses the credential sentence on a Run whose Preset payer was withdrawn (%s)', errorCode => {
            expect(resolveWorkflowRunProblemPresentation({
                state: 'failed', errorCode,
            })?.message).toBe('session.startFailure.cause.credential_unavailable');
        },
    );

    it('preserves an invalid cloud computer request in Run now', () => {
        const errorCode = 'invalid_request';
        const problem = resolveWorkflowProblemPresentation(actionError(errorCode), 'start');
        expect(problem).toMatchObject({
            message: 'pluginRuntime.invalidParameters',
            technicalDetails: [{ key: 'code', label: expect.any(String), value: errorCode }],
        });
    });

    it('preserves the missing Home sign-in address on an immediate refusal and a failed Run', () => {
        const code = 'home_sign_in_address_missing';
        const failure = WorkflowActionFailureV1Schema.parse(normalizeWorkflowActionThrownError(
            createActionExecuteFailureError({ ok: false, errorCode: code, error: 'private diagnostics', effectAttempted: false }),
            undefined, true, 'workflow.run.start',
        ));
        const error = new WorkflowActionError({ message: failure.error, rawCode: failure.errorCode, failure });
        for (const problem of [resolveWorkflowProblemPresentation(error, 'start'),
            resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: code })]) {
            expect(problem).toMatchObject({ code, message: 'managedMachines.creation.homeSignInAddressAdministrator' });
        }
    });

    it('says that the setup failed when the new computer never got as far as the Run', () => {
        const failed = new WorkflowActionError({ message: 'machine_setup_setup_failed', rawCode: 'machine_setup_setup_failed' });
        expect(resolveWorkflowProblemPresentation(failed, 'start').message).toBe('workflows.problem.machineSetupFailed');
    });

    it.each([
        ['placement_cannot_create_deployment_environment', 'workflows.problem.placementCannotCreateDeploymentEnvironment'],
        ['placement_requires_own_computer', 'workflows.problem.placementRequiresOwnComputer'],
    ])('presents the %s refusal on Start', (code, message) => {
        const refused = new WorkflowActionError({ message: code, rawCode: code });
        expect(resolveWorkflowProblemPresentation(refused, 'start')).toMatchObject({ message, accessibilitySemantics: 'alert' });
    });

    it('names the Machine Pool that is full or gone, on a failed Run and on a refused start', () => {
        for (const [code, message] of [['maximum_reached', 'machinePools.resolveMaximumReached'], ['pool_not_found', 'machinePools.poolNotFound']] as const) {
            expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: code })?.message).toBe(message);
            expect(resolveWorkflowProblemPresentation(new WorkflowActionError({ message: code, rawCode: code })).message).toBe(message);
        }
    });

    it('links to the exact computer when a Workflow Start needs Full access', () => {
        const machine = { serverId: 'home', machineId: 'created-cloud-computer' };
        const refused = new WorkflowActionError({ rawCode: 'full_access_required', message: 'full_access_required',
            rawDetails: { startsWithoutAccountKey: true, machine } });
        expect(resolveWorkflowProblemPresentation(refused, 'start')).toMatchObject({
            message: 'managedMachines.creation.fullAccessAfterCreation',
            startRecovery: 'choose_own_machine',
            machineLink: { target: machine },
        });
    });

    it('sends a person whose own provider account is out of credit to that provider, not to their Happier plan', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'native_billing_required' })?.message)
            .toBe('session.startFailure.cause.provider_bill_unpaid');
    });

    it('explains retained occurrence failures without using their diagnostic codes as prose', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'self_target' })).toMatchObject({
            message: 'workflows.recovery.selfTarget', repair: 'none',
        });
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'invalid_template' })).toMatchObject({
            message: 'automations.detail.runDetail.invalidTemplate', repair: 'none',
        });
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'offline_delivery_requires_home_custody' })).toMatchObject({
            message: 'workflows.problem.scheduledDeliveryStopped', repair: 'none',
        });
        for (const errorCode of ['hosted_worker_use_not_allowed', 'secret_requires_home_managed_storage', 'binding_not_found']) {
            expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode })).toMatchObject({
                message: 'workflows.problem.scheduledKeyNotAllowed', repair: 'none',
            });
        }
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'private-unknown-server-error' })).toMatchObject({
            message: 'errors.operationFailed', repair: 'none',
        });
    });

    it('says that posting the reply failed when the plugin Action failed for good', () => {
        for (const code of ['actionExecutionFailed', 'retryExhausted']) {
            expect(describeWorkflowReplyHandoffProblem(code)).toBe('pluginRuntime.actionFailed');
        }
    });
    it('shows that the person declined the Action when opening an interrupted Run', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'interrupted', errorCode: 'approval_rejected' })).toMatchObject({
            message: 'approvals.status.rejected', repair: 'none',
        });
    });

    it('keeps the typed Agent reply timeout on an interrupted Run', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'crew_row_unavailable' }))
            .toMatchObject({ message: 'crews.memberNotFromWorkflow' });
        expect(resolveWorkflowRunProblemPresentation({ state: 'interrupted', errorCode: 'session_reply_timeout' })).toMatchObject({
            message: 'workflows.problem.sessionReplyTimedOut', repair: 'none', accessibilitySemantics: 'alert',
        });
    });

    it.each(['session_host_lost', 'workflow_step_stopped_with_daemon'])('says that a step was cut off when its computer or Session was lost (%s)', errorCode => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'interrupted', errorCode })).toMatchObject({
            message: 'session.transcriptTurnEnd.cutOff', repair: 'none', accessibilitySemantics: 'alert',
        });
    });

    it('says that the connection to the Home timed out when a Run ends before its Session starts', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'socket_connect_timeout' })).toMatchObject({
            message: 'workflows.problem.homeConnectionTimedOut', repair: 'none', accessibilitySemantics: 'alert',
        });
    });

    it('says that the computer was taken away from the person who started the Run', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'machine_access_withdrawn' })).toMatchObject({
            message: 'session.machineNoLongerAvailable', repair: 'none', accessibilitySemantics: 'alert',
        });
    });

    it('names the selected Machine only for a target refusal', () => {
        const context = { machineName: 'Build computer' };
        expect(resolveWorkflowProblemPresentation(actionError('target_unavailable'), undefined, context).message)
            .toContain('Build computer');
        expect(resolveWorkflowProblemPresentation(actionError('content_unavailable'), undefined, context).message)
            .not.toContain('Build computer');
    });
    it.each([
        ['machine_offline', 'workflows.triggers.once.missedOffline'],
        ['machine_presence_at_due_unavailable', 'workflows.triggers.once.missedUnavailable'],
        ['private-unknown-server-error', 'workflows.triggers.once.missed'],
    ])('explains a missed occurrence with safe recovery copy (%s)', (errorCode, message) => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'missed', errorCode })).toMatchObject({
            code: null, message, repair: 'none', repairLabel: null,
        });
    });
    it('explains a missed run without claiming the computer itself was offline', async () => {
        const { en } = await import('@/text/translations/workflowTriggersTranslations.shared');
        const run = { state: 'missed', errorCode: 'machine_offline' } as const;
        const full = resolveWorkflowRunProblemPresentation(run)?.message.split('.').at(-1);
        const short = formatWorkflowRunMissedCause(run)?.split('.').at(-1);
        expect(full).toBe('missedOffline');
        expect(short).toBe('missedCauseOffline');
        expect(en.once.missedOffline).toContain("because its computer wasn't connected at the scheduled time.");
        expect(en.once.missedCauseOffline).toBe("Its computer wasn't connected at the scheduled time.");
    });
    it('guides a failed Workflow to the computer that can read its Account settings', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'requester_account_material_unavailable' }))
            .toMatchObject({ code: 'requester_account_material_unavailable',
                message: 'errors.requesterAccountMaterialUnavailable', repair: 'none', repairLabel: null });
    });
    it.each([['List sections', 'List sections'], [undefined, 'list-sections']])('localizes the refused Workflow step (%s) and offers owned placement', (blockTitle, step) => {
        const actionFailure = {
            ok: false as const, effectAttempted: false,
            errorCode: 'requester_account_material_unavailable',
            error: 'Workflow step "list-sections" needs your Account. Choose your own computer with Full access.',
            details: { blockId: 'list-sections', ...(blockTitle ? { blockTitle } : {}), actionId: 'sections.list' },
        };
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            rawCode: actionFailure.errorCode, message: actionFailure.error, actionFailure,
        }), 'start')).toMatchObject({ code: actionFailure.errorCode, message: `Localized remedy for ${step}`,
            startRecovery: 'choose_own_machine', repair: 'none' });
    });
    it('explains missing requester custody without offering an automatic retry', () => {
        const failure = WorkflowActionFailureV1Schema.parse({ ok: false,
            errorCode: 'requester_custody_unavailable', error: 'requester_custody_unavailable' });
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({
            rawCode: failure.errorCode, message: failure.error, failure,
        }))).toMatchObject({ code: 'requester_custody_unavailable',
            message: 'workflows.problem.requesterCustodyUnavailable', repair: 'none', repairLabel: null });
    });
    it.each([
        ['admission_unavailable', 'session.startFailure.cause.admission_unavailable'],
        ['invalid_token', 'errors.authenticationFailed'],
        ['event_watcher_not_owned', 'workflows.problem.accessDenied'],
        ['event_watcher_not_current', 'workflows.problem.targetUnavailable'],
    ])('explains %s as authorization or authentication, not unreadable content', (code, message) => {
        const presentation = resolveWorkflowProblemPresentation(actionError(code));
        expect(presentation).toMatchObject({
            code, message,
            repair: 'none', repairLabel: null, accessibilitySemantics: 'alert',
        });
    });
    it('explains a refused Start on a foreign Machine and points to owned placement', () => {
        const projected = createPqAccountForeignMachineFailure();
        const failure = WorkflowActionFailureV1Schema.parse(projected);
        const error = new WorkflowActionError({
            rawCode: failure.errorCode, message: failure.error, failure, actionFailure: projected,
        });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            message: 'errors.pqAccountForeignMachine', repair: 'none', accessibilitySemantics: 'alert',
            startRecovery: 'choose_own_machine',
            technicalDetails: expect.arrayContaining([
                expect.objectContaining({ key: 'code', value: projected.errorCode }),
                expect.objectContaining({ key: 'causePhase', value: 'execution_authorization' }),
            ]),
        });
    });
    it('distinguishes a refused authorization from failed sign-in and retains its technical phase', () => {
        // The Move incident's closed HTTP refusal, projected by the real transport owner.
        const projected = projectExternalActionHttpFailureV1(ExternalActionHttpErrorSchema.parse({
            error: 'invalid_token', authorizationRefusal: 'effect_family',
        }));
        const failure = WorkflowActionFailureV1Schema.safeParse(projected);
        const error = new WorkflowActionError({ rawCode: projected.errorCode, message: projected.error,
            ...(failure.success ? { failure: failure.data } : {}), rawDetails: projected.details });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            code: 'invalid_token', message: 'session.startFailure.cause.permission_denied',
            repair: 'none', repairLabel: null,
            technicalDetails: [
                { key: 'code', label: expect.any(String), value: 'invalid_token' },
                { key: 'authorization-phase', label: expect.any(String), value: 'effect_family' },
            ],
        });
        expect(resolveWorkflowProblemPresentation(actionError('invalid_token'))).toMatchObject({
            code: 'invalid_token', message: 'errors.authenticationFailed',
        });
    });
    it.each([
        ['access_denied', 'workflows.problem.accessDenied'],
        ['visible_team_not_granted', 'workflows.problem.chooseVisibleTeam'],
        ['machine_reach_denied', 'workflows.problem.policyDeniedField'],
        ['approval_stale', 'workflows.run.approvalWantedBody'],
        ['workflow_requester_confirmation_required', 'workflows.run.approvalWantedBody'],
    ] as const)('presents %s as a refusal without a retry control', (code, message) => {
        expect(resolveWorkflowProblemPresentation(actionError(code))).toMatchObject({
            code, message, repair: 'none', repairLabel: null, accessibilitySemantics: 'alert',
        });
    });
    it('says that the chosen Machine is Restricted when that is why it was refused', () => {
        const refused = new WorkflowActionError({ rawCode: 'access_denied', message: 'access_denied', actionFailure: {
            ok: false, errorCode: 'access_denied', error: 'access_denied', failureCause: { phase: 'execution_authorization',
                errorClass: 'RpcError', errorCode: 'access_denied', nativeErrorReason: 'restricted_machine', httpStatus: null } } });
        expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code: 'access_denied',
            message: 'errors.restrictedMachineOperationUnsupported', repair: 'none', accessibilitySemantics: 'alert' });
    });
    it('presents renewed approval as review rather than a storage retry', () => {
        const failure = WorkflowActionFailureV1Schema.parse(normalizeWorkflowActionThrownError(
            Object.assign(new Error('private approval context'), { code: 'approval_required' }),
        ));
        const error = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            code: 'approval_required', title: 'notifications.activity.permissionFallbackBody',
            message: 'workflows.run.approvalWantedBody', repair: 'none', repairLabel: null,
            accessibilitySemantics: 'alert',
        });
    });
    it('keeps the existing target failure and retry for content-free host admission diagnostics', () => {
        const failure = WorkflowActionFailureV1Schema.parse(actionStartTargetUnavailableV1(undefined,
            'agent_start_context', 'caller_agent_unavailable'));
        const typed = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(typed)).toMatchObject({
            ...resolveWorkflowProblemPresentation(actionError('target_unavailable')),
            technicalDetails: [
                { key: 'code', label: expect.any(String), value: 'target_unavailable' },
                { key: 'reason', label: expect.any(String), value: 'caller_agent_unavailable' },
            ],
        });
    });
    it.each([
        ['workspace_unavailable', 'workflows.problem.workspaceUnavailable'],
        ['workspace_conflict', 'workflows.problem.workspaceConflict'],
        ['workspace_target_unavailable', 'workflows.problem.preExecution.sessionWorkspaceRequired'],
        ['committed_revision_unavailable', 'workflows.problem.committedRevisionUnavailable'],
        ['REMOTE_AUTH_REQUIRED', 'workflows.problem.repositoryAccountUnavailable'],
        ['project_files_copy_unavailable', 'workflows.problem.projectFilesCopyUnavailable'],
        ['project_files_copy_source_offline', 'workflows.problem.projectFilesCopySourceOffline'],
        ['project_files_copy_source_unreadable', 'workflows.problem.projectFilesCopySourceUnreadable'],
        ['machines_unreachable', 'workspaceSync.error.machinesUnreachable'],
        ['machines_unreachable_no_relay', 'workspaceSync.error.machinesUnreachableNoRelay'],
        ['agent_isolation_unavailable', 'errors.agentIsolationUnavailable'],
    ])('explains the precise workspace preparation refusal %s without retry', (errorCode, message) => {
        const failure = WorkflowActionFailureV1Schema.parse({ ok: false, errorCode: 'target_unavailable',
            error: 'target_unavailable', details: { code: 'target_unavailable', reason: 'workspace_unavailable', errorCode } });
        const error = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({ message, repair: 'none', repairLabel: null });
    });
    it('explains Account-wide role preparation and offers retry from the real strict failure projection', () => {
        const failure = WorkflowActionFailureV1Schema.parse(normalizeWorkflowActionThrownError(
            Object.assign(new Error('private catalog contents'), { code: 'account_role_overrides_unavailable' }),
        ));
        const error = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            code: 'content_unavailable', title: 'workflows.problem.accountRolesUnavailableTitle',
            message: 'workflows.problem.accountRolesUnavailable', repair: 'retry', repairLabel: 'workflows.retry',
            accessibilitySemantics: 'alert',
        });
        expect(resolveWorkflowProblemPresentation(actionError('role_target_unavailable'))).toMatchObject({
            message: 'workflows.problem.roleTargetUnavailable', repair: 'none',
        });
        // A Role that couldn't go to the other computer is named with its reason, through the same strict failure.
        const leftOut = WorkflowActionFailureV1Schema.parse({ ok: false, errorCode: 'role_target_unavailable', error: 'role_target_unavailable',
            details: { code: 'role_target_unavailable', roleId: 'my-planner', blockId: 'plan',
                roleLeftOut: { roleId: 'my-planner', name: 'My planner', reason: 'plugin' } } });
        expect(resolveWorkflowProblemPresentation(new WorkflowActionError({ rawCode: leftOut.errorCode, message: leftOut.error, failure: leftOut })).message)
            .toContain('workflows.problem.roleLeftOut.plugin');
    });

    it('titles a missing Run for what it is rather than with the generic failure heading', () => {
        expect(resolveWorkflowProblemPresentation(actionError('run_not_found'))).toMatchObject({
            title: 'workflows.problem.notFoundTitle', message: 'workflows.problem.notFound',
        });
    });

    it('presents the precise conversation check from the typed refusal', () => {
        const error = new WorkflowActionError({ rawCode: 'workflow_conversation_unavailable', message: 'private diagnostics',
            failure: { ok: false, errorCode: 'workflow_conversation_unavailable', error: 'workflow_conversation_unavailable',
                details: { code: 'workflow_conversation_unavailable', reason: 'agentTarget', expected: { kind: 'agent' }, observed: { kind: 'unset' } } } });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({ message: 'workflows.problem.conversationChecks.agentTarget', repair: 'none' });
    });
    it('names the own agent a start could not take along, and keeps the list sentence when none is named', () => {
        const refusal = (rawDetails?: unknown) => new WorkflowActionError({ rawCode: 'ACP_CATALOG_UNAVAILABLE', message: 'private diagnostics', rawDetails });
        expect(resolveWorkflowProblemPresentation(refusal({ definitionId: 'my-reviewer' })).message).toContain('workflows.recovery.ownAgentUnavailable');
        expect(resolveWorkflowProblemPresentation(refusal()).message).toBe('settings.acpCatalogUnavailable');
        expect(formatWorkflowReasonDetails({ code: 'ACP_CATALOG_UNAVAILABLE', definitionId: 'my-reviewer' })).toBe('workflows.recovery.ownAgentUnavailable: my-reviewer');
        const fromRegistry = deriveAcpRegistryDefinitionId('https://registry.example.test/agents.json', 'goose');
        expect(resolveWorkflowProblemPresentation(refusal({ definitionId: fromRegistry })).message).toBe('workflows.recovery.ownAgentUnavailable: goose');
        expect(formatWorkflowReasonDetails({ code: 'ACP_CATALOG_UNAVAILABLE', definitionId: fromRegistry })).toBe('workflows.recovery.ownAgentUnavailable: goose');
    });
    it('presents the exact-machine Agent probe repair rather than an opaque target refusal', () => {
        const error = new WorkflowActionError({ rawCode: 'target_unavailable', message: 'private diagnostics',
            failure: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
                details: { code: 'target_unavailable', reason: 'agent_probe_failed', agentId: 'claude', errorCode: 'cli-detection-failed' } } });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            code: 'target_unavailable', message: 'workflows.problem.preExecution.agentProbeFailed', repair: 'retry', accessibilitySemantics: 'alert',
        });
    });
    it('distinguishes unsupported architecture from a failed probe without sending install repairs to Account settings', () => {
        const unsupported = new WorkflowActionError({ rawCode: 'target_unavailable', message: 'private diagnostics',
            failure: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
                details: { code: 'target_unavailable', reason: 'platform_unsupported', platformReason: 'arch' } } });
        expect(resolveWorkflowProblemPresentation(unsupported)).toMatchObject({ message: 'machineAgents.unsupportedArch', repair: 'none' });
        const missing = new WorkflowActionError({ rawCode: 'target_unavailable', message: 'private diagnostics',
            failure: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
                details: { code: 'target_unavailable', reason: 'agent_not_installed' } } });
        expect(resolveWorkflowProblemPresentation(missing)).toMatchObject({ message: 'machineAgents.notInstalled', repair: 'none' });
    });
    it('names the missing Agent with its computer and offers setup only to a person who manages that computer', () => {
        const problem = describeWorkflowTargetUnavailableProblem({ reason: 'agent_not_installed', agentId: 'opencode' });
        expect(nameMissingAgentProblem(problem, { name: 'Build box', canManage: true })).toMatchObject({
            message: 'OpenCode is not installed on Build box', repair: 'agent_setup', repairLabel: 'machineAgents.setUp' });
        expect(nameMissingAgentProblem(problem, { name: 'Build box', canManage: false })).toMatchObject({
            message: 'OpenCode is not installed on Build box', repair: 'none', repairLabel: null });
        expect(nameMissingAgentProblem(problem, { name: null, canManage: false }).message).toBe('OpenCode · machineAgents.notInstalled');
        const unnamed = describeWorkflowTargetUnavailableProblem({ reason: 'agent_not_installed' });
        expect(nameMissingAgentProblem(unnamed, { name: 'Build box', canManage: true })).toEqual(unnamed);
    });
    it('keeps unreadable history, encryption setup, key waiting and storage recovery distinct', () => {
        const states = [
            ['history_not_readable', 'none', 'status'],
            ['encryption_setup_required', 'settings', 'alert'],
            ['waiting_for_keys', 'retry', 'status'],
            ['storage_unavailable', 'retry', 'alert'],
        ] as const;
        const messages = new Set<string>();
        for (const [code, repair, accessibilitySemantics] of states) {
            const problem = resolveWorkflowProblemPresentation(actionError(code));
            expect(problem).toMatchObject({ code, repair, accessibilitySemantics });
            messages.add(problem.message);
        }
        expect(messages.size).toBe(4);
    });
    it('names the Workflow, never a run, when a saved Workflow cannot be read any more', () => {
        const workflow = 'workflows.contentReasons.historyNotReadable';
        expect(formatWorkflowDefinitionContentUnavailableReason('history_not_readable')).toBe(workflow);
        expect(resolveWorkflowProblemPresentation(actionError('history_not_readable'), 'definition')).toMatchObject({
            code: 'history_not_readable', message: workflow, repair: 'none', accessibilitySemantics: 'status' });
        expect(resolveWorkflowProblemPresentation(actionError('history_not_readable')).message).toBe('workflows.readState.historyBody');
    });
    it('keeps the same typed unreadable state in list names and exact Run recovery', () => {
        for (const reason of ['history_not_readable', 'encryption_setup_required', 'waiting_for_keys', 'storage_unavailable'] as const) {
            const name = resolveWorkflowRunDisplayName({ kind: 'unavailable', reason });
            expect(name).toMatchObject({ kind: 'unavailable', reason });
            expect(formatWorkflowRunDisplayName(name)).toBe(resolveWorkflowProblemPresentation(actionError(reason)).title);
        }
        const unread = resolveWorkflowRunDisplayName({ kind: 'unavailable', reason: 'history_not_readable' });
        expect(formatWorkflowRunDisplayName(unread, 'failed')).toBe('workflows.run.untitled');
        expect(formatWorkflowRunDisplayName(unread, 'succeeded')).toBe(formatWorkflowRunDisplayName(unread));
        // A failed Run whose own history is unreadable still leads its list row with its source Workflow's name.
        const fromSource = resolveWorkflowRunDisplayName({ kind: 'unavailable', reason: 'history_not_readable' }, undefined, 'Memory upkeep');
        expect(fromSource).toMatchObject({ kind: 'unavailable', reason: 'history_not_readable' });
        expect(formatWorkflowRunDisplayName(fromSource, 'failed')).toBe('Memory upkeep');
        expect(formatWorkflowRunDisplayName(fromSource)).toBe(formatWorkflowRunDisplayName(unread));
        expect(formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName({ kind: 'available', value: { title: 'My known run' } }), 'failed'))
            .toBe('My known run');
    });
    it('names opened built-ins without overriding explicit names or unreadable state', () => {
        const accepted = { source: { kind: 'catalog', ref: 'builtin:fresh-opinions', version: 1 } } as const;
        expect(resolveWorkflowRunDisplayName(null, accepted)).toEqual({ kind: 'name', value: 'Fresh opinions' });
        expect(resolveWorkflowRunDisplayName(null, { ...accepted, metadata: { title: 'Named at acceptance' } }))
            .toEqual({ kind: 'name', value: 'Named at acceptance' });
        expect(resolveWorkflowRunDisplayName({ kind: 'unavailable', reason: 'waiting_for_keys' }, accepted))
            .toEqual({ kind: 'unavailable', reason: 'waiting_for_keys' });
        expect(resolveWorkflowRunDisplayName(null, { source: { kind: 'inline' } })).toEqual({ kind: 'unknown' });
        expect(resolveWorkflowRunDisplayName(null, { source: { kind: 'catalog', ref: 'builtin:unknown', version: 1 } }))
            .toEqual({ kind: 'unknown' });
    });
    it('explains unavailable header content from the typed owner reason', () => {
        const error = new WorkflowActionError({ rawCode: 'content_unavailable', message: 'private implementation text',
            failure: { ok: false, errorCode: 'content_unavailable', error: 'workflow_definition_content_unavailable',
                details: { reason: 'invalid_header' } } });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
            code: 'content_unavailable', title: 'common.unavailable', message: 'workflows.contentReasons.invalidHeader', repair: 'none',
        });
    });
    it('tells how a Run ended that stored nothing, with its own reason when it failed', () => {
        const refused = (details: { state: 'failed' | 'cancelled' | 'skipped'; errorCode?: string }) =>
            resolveWorkflowProblemPresentation(new WorkflowActionError({ rawCode: 'content_unavailable', message: 'private implementation text',
                failure: { ok: false, errorCode: 'content_unavailable', error: 'This Run ended.',
                    details: { reason: 'ended_before_start', ...details } } }));
        expect(refused({ state: 'failed', errorCode: 'source_unavailable' })).toMatchObject({
            code: 'content_unavailable', title: 'workflows.runState.failed',
            message: resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'source_unavailable' })!.message,
        });
        expect(refused({ state: 'failed' })).toMatchObject({ title: 'workflows.runState.failed', message: 'approvals.confidential.inputsNothingRan' });
        expect(refused({ state: 'cancelled' })).toMatchObject({ title: 'workflows.runState.cancelled', message: 'approvals.confidential.inputsNothingRan' });
        expect(refused({ state: 'skipped' })).toMatchObject({ title: 'workflows.runState.skipped', message: 'approvals.confidential.inputsNothingRan' });
    });
    it('maps every closed operation code to localized copy rather than the code or the server sentence', () => {
        for (const code of WORKFLOW_OPERATION_ERROR_CODES_V1) {
            const presentation = resolveWorkflowProblemPresentation(actionError(code));

            expect(presentation.code).toBe(code);
            // A closed code may present through another owner's localized copy (a plugin's own text namespace).
            expect(presentation.message).toMatch(/^(workflows|workflowSuites|automationPages|errors|session|settingsActions|plugins|managedMachines|deploymentRecovery|startFailure|askSomebody)\./);
            // The text boundary returns keys; reused localized keys may contain
            // their cause identifier, but a raw code is never the presentation.
            expect(presentation.message).not.toBe(code);
            expect(presentation.message).not.toContain('server-internal reason');
            expect(presentation.title).not.toContain(code);
        }
    });

    it('gives each materially different situation its own state rather than one blanket failure', () => {
        const distinct = new Set(
            WORKFLOW_OPERATION_ERROR_CODES_V1.map(
                (code) => resolveWorkflowProblemPresentation(actionError(code)).message,
            ),
        );

        // Codes are deliberately grouped when the person's situation and repair
        // are identical, but a single bucket would be the discarded-code defect
        // in a new costume.
        expect(distinct.size).toBeGreaterThanOrEqual(12);
    });

    /**
     * `workflow_outcome_unresolved` means Happier cannot yet prove the previous
     * input stopped. Showing the identifier told the person nothing and no
     * acknowledgement can bypass it, so the copy has to say what is actually
     * being waited on.
     */
    it('says a save or start without an answer may have gone through, never that earlier work has to stop', () => {
        expect(resolveWorkflowProblemPresentation(actionError('workflow_outcome_unresolved')))
            .toMatchObject({ message: 'workflows.problem.unanswered', repair: 'refresh', accessibilitySemantics: 'status' });
    });

    it('never exposes workflow_outcome_unresolved as a raw reason', () => {
        const presentation = resolveWorkflowProblemPresentation(actionError('workflow_outcome_unresolved'), 'run');

        expect(presentation.message).toBe('workflows.problem.unresolvedOutcome');
        expect(presentation.repair).toBe('refresh');
        // It is a wait, not a rejection of what the person just did.
        expect(presentation.accessibilitySemantics).toBe('status');
    });

    it.each([
        ['workflow_seed_cut_invalid', 'workflows.problem.replayEarlierStepChanged'],
        ['workflow_seed_input_changed', 'workflows.problem.replayValueChanged'],
        ['workflow_seed_custody_unavailable', 'workflows.problem.replayStepNotContinuable'],
    ])('says why a Run from a chosen step could not reuse the earlier ones (%s)', (errorCode, message) => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode })).toMatchObject({ message });
    });

    it('explains an Event declaration mismatch with its watcher recovery instead of a storage retry', () => {
        const failure = normalizeWorkflowActionThrownError(Object.assign(new Error('private diagnostics'), {
            code: 'event_contribution_not_current',
        }));
        const error = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({ code: 'currentness_conflict',
            message: 'workflows.problem.eventDeclarationNotCurrent', repair: 'none', repairLabel: null });
    });

    it('shows the withdrawn API token recovery for a refused Continue', () => {
        const failure = normalizeWorkflowActionThrownError(Object.assign(new Error('run_access_denied'), {
            code: 'run_access_denied', details: { reason: 'credential_not_current' },
        }));
        const error = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(error, 'run')).toMatchObject({
            code: 'run_access_denied', message: 'workflows.problem.credentialNotCurrent', repair: 'none',
        });
    });

    it('explains an incompatible trigger placement with the existing trigger repair', () => {
        const failure = normalizeWorkflowActionThrownError(Object.assign(new Error('private diagnostics'), {
            code: 'invalid_input', details: { code: 'workflow_trigger_placement_mismatch' },
        }));
        const error = new WorkflowActionError({ rawCode: failure.errorCode, message: failure.error, failure });
        expect(resolveWorkflowProblemPresentation(error)).toMatchObject({ code: 'invalid_input',
            message: 'workflows.problem.triggerPlacementMismatch', repair: 'none', repairLabel: null });
    });

    it('offers the repair that can actually make progress', () => {
        expect(resolveWorkflowProblemPresentation(actionError('not_authenticated')))
            .toMatchObject({ code: 'not_authenticated', repair: 'none', repairLabel: null });
        expect(resolveWorkflowProblemPresentation(actionError('currentness_conflict')))
            .toMatchObject({ repair: 'refresh', repairLabel: 'common.refresh' });
        expect(resolveWorkflowProblemPresentation(actionError('target_unavailable')))
            .toMatchObject({ repair: 'retry', repairLabel: 'workflows.retry' });
        // Nothing the person can press changes an access decision.
        expect(resolveWorkflowProblemPresentation(actionError('run_access_denied')))
            .toMatchObject({ repair: 'none', repairLabel: null });
    });

    it('says a Run moved on for a Run control conflict, never the editor\'s kept-local-work reassurance (DESIGN-14 D9)', () => {
        expect(resolveWorkflowProblemPresentation(actionError('currentness_conflict'), 'run'))
            .toMatchObject({ message: 'workflows.problem.runMovedOn', repair: 'refresh', repairLabel: 'common.refresh' });
        expect(resolveWorkflowProblemPresentation(actionError('currentness_conflict')).message).toBe('workflows.problem.conflict');
        expect(resolveWorkflowProblemPresentation(actionError('currentness_conflict'), 'start').message).toBe('workflows.problem.changedAfterStart');
    });

    it('names the changed suite where its failed tests are asked for, and offers no refresh that would change nothing', () => {
        expect(resolveWorkflowProblemPresentation(actionError('currentness_conflict'), 'failedTests'))
            .toMatchObject({ code: 'currentness_conflict', message: 'workflows.problem.suiteChangedSinceRun', repair: 'none', repairLabel: null });
        expect(resolveWorkflowProblemPresentation(actionError('target_unavailable'), 'failedTests'))
            .toEqual(resolveWorkflowProblemPresentation(actionError('target_unavailable')));
    });

    it('keeps the owner refusal code in Technical details for non-workflow machine refusal codes', () => {
        const presentation = resolveWorkflowProblemPresentation(new WorkflowActionError({
            rawCode: 'machine_unavailable',
            message: 'machine_unavailable',
            actionFailure: { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' },
        }));
        expect(presentation.code).toBeNull();
        expect(presentation.repair).toBe('none');
        expect(presentation.technicalDetails).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'code', value: 'machine_unavailable' }),
        ]));
    });

    it('keeps an unrecognized transport failure generic instead of inventing a workflow code', () => {
        const unknown = resolveWorkflowProblemPresentation(actionError('gateway_timeout'));

        expect(unknown.code).toBeNull();
        expect(unknown.message).toBe('workflows.problem.generic');
        expect(unknown.repair).toBe('retry');
        expect(unknown.accessibilitySemantics).toBe('alert');

        expect(resolveWorkflowProblemPresentation(new Error('boom')))
            .toMatchObject({ code: null, message: 'workflows.problem.generic' });
        expect(resolveWorkflowProblemPresentation(undefined))
            .toMatchObject({ code: null, message: 'workflows.problem.generic' });
    });

    it('tells a person to choose an Agent when a start by itself had none', () => {
        expect(describeKnownWorkflowRunFailure('selectionRequired')).toMatchObject({ message: 'workflows.problem.preExecution.engineUnavailable' });
    });

    it('says to turn off the PDF when a scheduled digest went to a destination that only takes text', () => {
        expect(resolveWorkflowRunProblemPresentation({ state: 'failed', errorCode: 'notification_attachments_unsupported' }))
            .toMatchObject({ message: 'boards.digest.pdfUnsupported' });
    });

    it('tells a person which working copy to choose when a start by itself was refused', () => {
        expect(describeKnownWorkflowRunFailure('session_checkout_choice_required')).toMatchObject({ message: 'profiles.launchCheckout.askRefused' });
        expect(describeKnownWorkflowRunFailure('session_checkout_choice_unavailable')).toMatchObject({ message: 'profiles.launchCheckout.unreadable' });
    });

    it('describes the unavailable feature as unavailable, not as a failed load', () => {
        const presentation = resolveWorkflowsUnavailablePresentation();

        expect(presentation).toMatchObject({
            code: null,
            title: 'workflows.unavailable.title',
            message: 'workflows.unavailable.body',
            repair: 'none',
            accessibilitySemantics: 'status',
        });
    });
});
