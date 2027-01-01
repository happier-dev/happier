import { describe, expect, it } from 'vitest';
import { getPreferredLanguage, getTranslationValue, preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { MachineAgentIsolationPreviewResultV1Schema } from '@happier-dev/protocol';
import isolationPreviews from '../../../../../../packages/tests/fixtures/machines/agentIsolationRecoveryPreviews.json';

import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { projectOpenProjectRefusalV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { presentRecordedApprovalFailure } from '@/components/tools/shell/approvals/approvalFailurePresentation';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { storage } from '@/sync/domains/state/storage';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';

import { presentExecutionRunFailure } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { presentFailure, projectActionOperationDetail, projectAgentIsolationRecovery, projectMachineSetupStepChecklist, readMachineSetupRunFailure } from './actionOperationDetailPresentation';

type ActionOperationSnapshot = ActionOperationProjection['snapshot'];

function operation(overrides: Partial<ActionOperationSnapshot> = {}): ActionOperationSnapshot {
    return {
        version: 1,
        operationId: 'operation-1',
        revision: 1,
        actionId: 'acme.preview/deploy',
        state: 'running',
        scope: { accountId: 'account-1', machineId: 'machine-1' },
        title: 'Deploy preview',
        createdAt: 1_000,
        startedAt: 1_010,
        cancellation: 'unsupported',
        ...overrides,
    };
}

describe('action operation detail presentation', () => {
    it('says in words that GitHub is limiting requests when a start could not clone', () => {
        const failure = presentFailure(ActionOperationSnapshotV1Schema.parse(operation({
            actionId: 'session.spawn_new', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'REMOTE_RATE_LIMITED', error: 'REMOTE_RATE_LIMITED' },
        })));
        expect(failure?.reason).toBe(t('projects.open.githubRateLimited'));
    });

    it('says that another change holds the Machine when a setup was not started because of it', () => {
        const failure = presentFailure(ActionOperationSnapshotV1Schema.parse(operation({
            actionId: 'machines.setup.apply', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'effect_in_progress', error: 'effect_in_progress' },
        })));
        expect(failure?.reason).not.toBe(t('inbox.actionOperations.failureGeneric'));
        expect(failure?.reason).toBe(t('errors.machineChangeInProgress'));
    });

    it.each([
        ['unsupported_sshd_configuration', 'alwaysOnLookAfter.repair.refusals.sshSettings'],
        ['mode_none', 'projects.deployments.review.domainSetup.administratorOff'],
    ] as const)('says why the server refused repair over SSH (%s), in the words of its own sheet', (code, key) => {
        const failure = presentFailure(ActionOperationSnapshotV1Schema.parse(operation({
            actionId: 'machines.setup.apply', state: 'failed', settledAt: 2_000, error: { errorCode: code, error: code },
        })));
        expect(failure?.reason).toBe(t(key, { machine: t('machine.thisMachineInSentence') }));
        expect(failure?.technicalLines).toContainEqual(expect.objectContaining({ key: 'failure-code', value: code }));
    });

    it('says why a Project could not be opened, in the words of the Open dialog', () => {
        const failure = presentFailure(ActionOperationSnapshotV1Schema.parse(operation({
            actionId: 'projects.open', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'destination_exists', error: 'destination_exists' },
            result: { kind: 'refused', code: 'destination_exists' },
        })));
        expect(failure?.reason).toBe(`${t('projects.open.destinationExists')}\n${t('projects.open.destinationExistsHint')}`);
    });

    it.each(['approval_absent', 'root_fingerprint.component_unavailable'])(
        'says what happened to the files of a copy refused for %s', nativeErrorReason => {
            const refusal = { kind: 'refused' as const, code: 'approval_stale', effectAttempted: false,
                failureCause: { phase: 'workspace_sync.target_bootstrap.approval', errorClass: 'Error',
                    errorCode: 'approval_stale', httpStatus: null, nativeErrorReason } };
            const { ok: _ok, ...error } = projectOpenProjectRefusalV1(refusal);
            const occupied = nativeErrorReason === 'approval_absent';
            const sentence = t('projects.open.copyDestinationOccupied');
            for (const result of [refusal, undefined]) {
                const shown = presentFailure(ActionOperationSnapshotV1Schema.parse(operation({
                    actionId: 'projects.open', state: 'failed', settledAt: 2_000, error, ...(result ? { result } : {}),
                })));
                if (occupied) expect(shown?.reason).toBe(sentence);
                else expect(shown?.reason).not.toBe(sentence);
            }
            expect(presentRecordedApprovalFailure({ ok: false, ...error }).reason)
                .toBe(occupied ? sentence : t('approvals.staleFailure'));
            expect(resolveActionExecutionFailureMessage({ ok: false, ...error }, ''))
                .toBe(occupied ? sentence : t('approvals.staleFailure'));
        });

    it('shows the typed recovery for a settled deployment activation failure', () => {
        // Round 17's failed staging activation, with fixture identities and no raw Compose output.
        const failureCause = {
            phase: 'deployment.native.compose.native_compose_command_failed',
            errorClass: 'Error', errorCode: null, httpStatus: null,
        } as const;
        const reason = 'Service web stopped with code 78 right after it started. Its log shows why.';
        const snapshot = ActionOperationSnapshotV1Schema.parse(operation({
            actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, state: 'failed', settledAt: 2_000,
            domainRef: { kind: 'deployment', serverId: 'home', environmentId: 'staging', deploymentId: 'deployment-1' },
            error: {
                errorCode: 'native_failed', error: 'native_failed (activate)', effectAttempted: true, failureCause,
                details: {
                    serverId: 'home', environmentId: 'staging', deploymentId: 'deployment-1', targetLinkId: 'target-1',
                    logsAvailable: true,
                    failure: {
                        code: 'native_failed', phase: 'activate', effectAttempted: true, failureCause,
                        requiredFact: 'deploymentActionResult', remedy: reason,
                        nativeCompose: { subcommand: 'up', exitStatus: 1 },
                        nativeActivation: { service: 'web', exitStatus: 78 },
                    },
                },
            },
        }));

        const failure = presentFailure(snapshot);
        expect(failure?.reason).toBe(reason);
        expect(failure?.technicalLines).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-code', value: 'native_failed' }),
            expect.objectContaining({ key: 'failure-message', value: 'native_failed (activate)' }),
            expect.objectContaining({ key: 'failure-cause-phase', value: failureCause.phase }),
        ]));
    });

    it('shows an opaque child policy refusal with the required and requested surfaces', () => {
        const reason = 'Approval required by happier.machine.lima/actions/acquire; required surface: ui; requested surface: ui.';
        const detail = projectActionOperationDetail(operation({ actionId: 'machines.managed.bootstrap.retry',
            state: 'failed', settledAt: 2_000, error: { errorCode: 'credential_scope_denied', error: reason,
                failureCause: { phase: 'deployment.reviewed_child', errorClass: 'Error', errorCode: 'approval_required', httpStatus: null } },
        }), 'available');
        expect(detail.failure?.reason).toBe(reason);
        expect(detail.failure?.technicalLines).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-code', value: 'credential_scope_denied' }),
            expect.objectContaining({ key: 'failure-cause-code', value: 'approval_required' }),
        ]));
    });
    it('says why a setup stopped after its API token was withdrawn, once, and keeps the access sentence for a bare refusal', () => {
        const reason = 'Interrupted: the API token that started this setup was withdrawn or no longer allows it. Finished steps stay in place.';
        const failed = (error: string) => projectActionOperationDetail(operation({ actionId: 'machines.setup.apply', state: 'failed',
            settledAt: 2_000, error: { errorCode: 'credential_scope_denied', error } }), 'available').failure;
        expect(failed(reason)?.reason).toBe(reason);
        expect(failed(reason)?.technicalLines).toContainEqual(expect.objectContaining({ key: 'failure-code', value: 'credential_scope_denied' }));
        expect(failed(reason)?.technicalLines).not.toContainEqual(expect.objectContaining({ value: reason }));
        expect(failed('credential_scope_denied')?.reason).toBe(t('approvals.accessChanged'));
    });
    it('uses a retained Action failure instead of its coarse settlement summary', () => {
        const detail = projectActionOperationDetail(operation({ state: 'failed', settledAt: 2_000,
            error: { errorCode: 'credential_unavailable', error: 'credential_unavailable' },
            result: { ok: false, code: 'credential_unavailable', message: 'Sign in to Docker: run sbx login', retryable: true },
        }), 'available');
        expect(detail.failure?.reason).toBe('Sign in to Docker: run sbx login');
    });
    it('shows the retained exhausted-pool cause using the shared Action result presenter', () => {
        const detail = projectActionOperationDetail(operation({ actionId: 'session.spawn_new', state: 'failed', settledAt: 2_000,
            requestId: 'pool-request', error: { errorCode: 'spawn_failed', error: 'spawn_failed' },
            result: { type: 'error', code: 'spawn_failed', retryable: false,
                launchError: { kind: 'launch_error', code: 'connected_service_auth_group_exhausted', message: 'Pool has no eligible account',
                    connectedAccountPool: { serviceId: 'openai-codex', excluded: [
                        { profileId: 'spent-account', reason: 'quota_exhausted' },
                    ] } } },
        }), 'available');
        expect(detail.failure?.reason).toBe('No fallback account is available: 1 is used up');
        expect(detail.failure?.technicalLines).toContainEqual(expect.objectContaining({ value: 'pool-request' }));
    });

    it('says a start failed because the Home did not answer, with the machine code under Technical details', () => {
        const detail = projectActionOperationDetail(operation({ actionId: 'session.spawn_new', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'spawn_failed', error: 'spawn_failed' },
            result: { type: 'error', code: 'spawn_failed', retryable: true,
                launchError: { kind: 'launch_error', code: 'ECONNREFUSED', message: 'Home identity probe returned 503' } },
        }), 'available');
        expect(detail.failure?.reason).toBe(t('workflows.readState.storageBody'));
        expect(detail.failure?.technicalLines).toContainEqual(expect.objectContaining({ value: 'ECONNREFUSED' }));
    });

    it('says a failed Run in the words its own row uses, with the producer text under Technical details and the way to the Run', () => {
        const run = (errorCode: string, sessionId?: string) => projectActionOperationDetail(operation({ actionId: 'execution.run.start',
            state: 'failed', settledAt: 2_000, scope: { accountId: 'account-1', machineId: 'machine-1', ...(sessionId ? { sessionId } : {}) },
            error: { errorCode, error: 'Provider session failed' } }), 'available');
        const unknown = run('agent_session_error', 'session-1');
        expect(unknown.failure?.reason).toBe(presentExecutionRunFailure({ code: 'agent_session_error' })?.message);
        expect(unknown.failure?.reason).not.toContain('Provider session failed');
        expect(unknown.failure?.technicalLines).toContainEqual(expect.objectContaining({ value: 'Provider session failed' }));
        expect(unknown.nextAction).toEqual({ kind: 'open_run', runId: 'operation-1', sessionId: 'session-1' });
        expect(run('SOURCE_RUNTIME_RELOAD_REQUIRED').failure?.reason).toContain(t('session.startFailure.cause.SOURCE_RUNTIME_RELOAD_REQUIRED'));
        expect(run('agent_session_error').nextAction).toEqual({ kind: 'open_run', runId: 'operation-1', sessionId: null });
    });

    it('shows retained Setup command failure evidence through the shared failure presenter', () => {
        const detail = projectActionOperationDetail(operation({ actionId: 'machines.setup.apply', state: 'failed',
            requestId: 'setup-request', settledAt: 2_000,
            domainRef: { kind: 'machineSetup', serverId: 'home', machineId: 'machine-1' },
            error: { errorCode: 'machine_setup_setup_failed', error: 'machine_setup_setup_failed',
                details: { kind: 'finiteCommand', phase: 'setup', step: 1, exitCode: 23, signal: 0 } },
        }), 'available');
        expect(detail.failure?.reason).toBe(t('machinePresets.setup.commandStoppedWithExit', {
            step: t('projects.scripts.setup.step', { n: 2 }), code: 23,
        }));
        expect(detail.failure?.technicalLines).toEqual(expect.arrayContaining([
            expect.objectContaining({ key: 'failure-phase', value: 'setup' }),
            expect.objectContaining({ key: 'failure-step', value: '2' }),
            expect.objectContaining({ key: 'failure-native-exit-code', value: '23' }),
            expect.objectContaining({ key: 'failure-request-id', value: 'setup-request' }),
        ]));
    });
    it.each([undefined, 'Refresh apt package indexes, then review and retry.'])('shows the native owner recovery when supplied (%s)', remedy => {
        const detail = projectActionOperationDetail(operation({ actionId: 'machines.setup.apply', state: 'failed',
            settledAt: 2_000, error: { errorCode: 'native_check_unsupported', error: 'native_check_unsupported',
                details: { kind: 'machineSetup', failure: { kind: 'native_check_unsupported',
                    reason: 'required_fact_unavailable', requiredFact: 'packageAvailability', ...(remedy ? { remedy } : {}) } } },
        }), 'available');
        expect(detail.failure?.reason).toBe(remedy ?? t('errors.machineNativeCheckUnsupported'));
        expect(detail.failure?.technicalLines).toContainEqual({ key: 'failure-code', label: t('common.error'), value: 'native_check_unsupported' });
    });

    it.each([
        ['machine_admin_access_required', 'This address change needs administrator permission on the machine. Review its administrator access before adding the address.'],
        ['machine_network_review_required', 'The machine network needs review before this address can be added. Review its network access and how the address reaches the app.'],
        ['managed_cli_unavailable', t('errors.machineManagedCliUnavailable')],
    ] as const)('explains refused Domain setup %s while keeping its typed code in Technical details', (errorCode, reason) => {
        const detail = projectActionOperationDetail(operation({ actionId: DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, state: 'failed',
            settledAt: 2_000, error: { errorCode, error: errorCode },
        }), 'available');
        expect(detail.failure?.reason).toBe(reason);
        expect(detail.failure?.technicalLines).toContainEqual({ key: 'failure-code', label: t('common.error'), value: errorCode });
    });

    it.each([
        ['qualificationPending', 'needs'],
        ['effective', 'satisfied'],
    ] as const)('projects the registered %s CHECK as %s despite retained root and ancestor inventories', (name, kind) => {
        const preview = MachineAgentIsolationPreviewResultV1Schema.parse(isolationPreviews[name]);
        expect(projectAgentIsolationRecovery({ enabled: true, preview }, 'machine')).toMatchObject({ kind });
    });

    it('keeps native changes, runtime replacement, and failed CHECKs distinct from settled isolation', () => {
        const effective = MachineAgentIsolationPreviewResultV1Schema.parse(isolationPreviews.effective);
        if (effective.kind !== 'ready') throw new Error('Expected a registered ready CHECK');
        for (const plan of [
            { ...effective.plan, requiresAdmin: true },
            { ...effective.plan, sessionsToReplace: 1 },
        ]) {
            expect(projectAgentIsolationRecovery({ enabled: true, preview: { ...effective, plan } }, 'machine').kind).toBe('needs');
        }
        expect(projectAgentIsolationRecovery({ enabled: true, preview: { ...effective,
            status: { kind: 'applying', phase: 'runtime_replacement' } } }, 'machine')).toEqual({ kind: 'applying' });
        expect(projectAgentIsolationRecovery({ enabled: true, preview: { kind: 'unavailable',
            status: { kind: 'unavailable', code: 'provisioning_unavailable' } } }, 'machine')).toEqual({ kind: 'unavailable' });
        expect(projectAgentIsolationRecovery({ enabled: false, preview: { ...effective,
            policy: { enabled: false }, status: { kind: 'disabled' },
            plan: { ...effective.plan, roots: [], ancestorAcls: [] } } }, 'machine')).toEqual({ kind: 'satisfied', enabled: false });
    });

    it('retains exact reboot attendance on its Machine without inventing terminal output or restored success', () => {
        const attachment = { kind: 'machineReboot' as const, serverId: 'target-home', machineId: 'joined-guest',
            installationId: 'installation', task: { id: 'reboot-task', taskKind: 'machine.reboot.v1' as const,
                prompt: { kind: 'sudo.password' as const, adminUsername: 'operator' } } };
        const detail = projectActionOperationDetail(operation({ actionId: 'machines.reboot', state: 'running',
            scope: { accountId: 'account-1', machineId: 'joined-guest' }, domainRef: attachment,
        }), 'available');
        expect(detail).toMatchObject({ kind: 'machineReboot', machineReboot: attachment,
            projectCommand: null, machineSetup: null, nextAction: null, resultSummary: [] });
        const dispatched = projectActionOperationDetail(operation({ actionId: 'machines.reboot', state: 'running',
            scope: { accountId: 'account-1', machineId: 'joined-guest' },
            domainRef: { ...attachment, task: { id: 'reboot-task', taskKind: 'machine.reboot.v1' } },
            result: { kind: 'accepted', operation: { operationId: 'operation-1' }, bootedAt: 1_000 },
        }), 'available');
        expect(dispatched).toMatchObject({ kind: 'machineReboot',
            machineReboot: { task: { id: 'reboot-task' } }, nextAction: null, resultSummary: [] });
        expect(dispatched).not.toMatchObject({ machineReboot: { task: { prompt: expect.anything() } } });
    });
    it('names in Activity the packages and the folder that stopped separate users', () => {
        const setup = { outcome: 'not_applied', reasonCode: 'native_effect_failed', failure: { kind: 'native_effect_failed',
            reason: 'required_fact_unavailable', requiredFact: 'commandExecutable', missingPrograms: ['setfacl', 'git'],
            remedy: 'Install the acl package on this Machine, then try again.' } };
        const failed = ActionOperationSnapshotV1Schema.parse({ ...operation(), actionId: 'machines.agentIsolation.set', state: 'failed', settledAt: 2_000,
            result: { kind: 'failed', operationId: 'operation-1', code: 'unavailable', setup },
            error: { errorCode: 'native_effect_failed', error: 'native_effect_failed', details: { kind: 'machineSetup', failure: setup.failure } } });
        expect(presentFailure(failed)?.reason).toBe(t('errors.machineProgramsMissing', { count: 2, packages: 'acl, git' }));
        const accepted = ActionOperationSnapshotV1Schema.parse(operation({ actionId: 'machines.agentIsolation.set', state: 'succeeded', settledAt: 2_000,
            result: { kind: 'accepted', operationId: 'operation-1', metadataVersion: 2,
                status: { kind: 'unavailable', code: 'workspace_not_ready' }, workspacePath: '/home/ana/shop' } }));
        expect(projectActionOperationDetail(accepted, 'available').warning?.description)
            .toBe(t('errors.machineIsolationWorkspaceUnavailable', { path: '/home/ana/shop' }));
    });
    it('says in Activity what held a restart back', () => {
        const snapshot = ActionOperationSnapshotV1Schema.parse(operation({ actionId: 'machines.reboot', state: 'failed', settledAt: 2_000,
            result: { kind: 'blocked', reasons: ['terminal'] },
            error: { errorCode: 'machine_restart_blocked', error: 'machine_restart_blocked: terminal' } }));
        expect(presentFailure(snapshot)?.reason).toBe(
            t('machineDetailPage.security.restartBlockedReason', { reasons: t('machineDetailPage.security.blocked.terminal') }));
    });
    it('says in Activity when the Home could not confirm an automatic restart', () => {
        const reason = 'required_fact_unavailable';
        const failure = { errorCode: reason, error: reason };
        const snapshot = ActionOperationSnapshotV1Schema.parse(operation({ actionId: 'machines.reboot', state: 'failed', settledAt: 2_000,
            result: { kind: 'unavailable', reason }, error: { ...failure,
                failureCause: { phase: 'reboot.confirm_dispatch', errorClass: 'Error', errorCode: reason, httpStatus: null } } }));
        expect(presentFailure(snapshot)?.reason).toBe('This Home could not confirm the automatic restart.');
        expect(presentFailure({ ...snapshot, error: failure })?.reason).toBe('The action did not finish.');
    });
    it.each([
        ['projects.script.run', 'script', 'project_command_step_failed'],
        ['projects.setup.apply', 'setup', 'project_setup_step_failed'],
    ] as const)('presents the observed process exit for %s', (actionId, purpose, errorCode) => {
        const detail = projectActionOperationDetail(operation({ actionId, state: 'failed', settledAt: 2_000,
            domainRef: { kind: 'projectCommand', purpose, serverId: 'target-home', machineId: 'worker',
                workspaceRefId: 'workspace', cwd: '/project', terminalId: 'terminal', exitCode: 17 },
            error: { errorCode, error: errorCode },
        }), 'available');
        expect(detail.failure).toEqual({
            reason: t('localServices.actions.failure.exitCode', { code: '17' }),
            technicalLines: [{ key: 'failure-code', label: t('common.error'), value: errorCode }],
        });
    });

    it('does not infer a process exit without the typed failure and observed exit code together', () => {
        const attachment = { kind: 'projectCommand' as const, purpose: 'script' as const,
            serverId: 'target-home', machineId: 'worker', workspaceRefId: 'workspace', cwd: '/project', terminalId: 'terminal' };
        for (const snapshot of [
            { domainRef: attachment, error: { errorCode: 'project_command_step_failed', error: 'project_command_step_failed' } },
            { domainRef: { ...attachment, exitCode: 17 }, error: { errorCode: 'output_unavailable', error: 'Output could not be retained' } },
        ]) {
            const detail = projectActionOperationDetail(operation({ ...snapshot, state: 'failed', settledAt: 2_000 }), 'available');
            expect(detail.failure?.reason).toBe(snapshot.error.errorCode === 'project_command_step_failed'
                ? t('inbox.actionOperations.failureGeneric') : 'Output could not be retained');
        }
    });

    it('uses the shared typed setup failure copy for managed installation operations', () => {
        const detail = projectActionOperationDetail(operation({
            actionId: 'machines.managed.acquire', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'remote_cli_update_required', error: 'legacy daemon diagnostic' },
        }), 'available');
        expect(detail.failure?.reason).toBe(t('setupOnboarding.remoteSshChecklist.remoteCliUpdateRequired'));
    });

    it('keeps machine setup output on its exact joined target without inventing a Project', () => {
        const attachment = { kind: 'machineSetup' as const, serverId: 'target-home', machineId: 'joined-guest',
            preset: { id: 'preset', revision: 4 }, managedId: 'paid', terminalId: 'setup-output',
            terminals: { install: 'install-output', setup: 'setup-output' }, exitCode: 1 };
        const detail = projectActionOperationDetail(operation({ actionId: 'machines.setup.apply', state: 'failed',
            scope: { accountId: 'account-1', machineId: 'joined-guest' }, domainRef: attachment,
            settledAt: 2_000, error: { errorCode: 'setup_failed', error: 'Exit 1' } }), 'available');
        expect(detail).toMatchObject({ kind: 'machineSetup', machineSetup: attachment });
        expect(detail.nextAction).toEqual({ kind: 'open_output', serverId: 'target-home', machineId: 'joined-guest', terminalId: 'setup-output' });
    });
    it('retains exact command output targets before exit and after failure or cancellation', () => {
        const attachment = {
            kind: 'projectCommand' as const, purpose: 'script' as const,
            serverId: 'target-home', machineId: 'worker', workspaceRefId: 'workspace',
            cwd: '/project', terminalId: 'terminal',
            originRun: { kind: 'workflow_run' as const, serverId: 'workflow-home', runId: 'run' },
        };
        for (const state of ['accepted', 'failed', 'cancelled'] as const) {
            const detail = projectActionOperationDetail(operation({
                actionId: 'projects.script.run', state, domainRef: attachment,
                ...(state === 'accepted' ? { startedAt: undefined } : { settledAt: 2_000 }),
                ...(state === 'failed' ? { error: { errorCode: 'process_exited', error: 'Exit 1' } } : {}),
            }), 'available');
            expect(detail).toMatchObject({ kind: 'projectCommand', projectCommand: attachment });
            expect(detail.nextAction).toEqual({ kind: 'open_output', serverId: 'target-home', machineId: 'worker',
                workspaceRefId: 'workspace', cwd: '/project', terminalId: 'terminal' });
            expect(detail.canCancel).toBe(false);
        }
    });

    it('says where a stopped run failed with the run\'s own failure, not a coarser step reason', () => {
        const attachment = { kind: 'machineSetup' as const, serverId: 'home', machineId: 'web-2', steps: [
            { planIndex: 0, stepId: 'package-apt', label: 'Install ripgrep', state: 'failed' as const, failureCause: 'required_fact_unavailable' },
            { planIndex: 0, stepId: 'caddy', label: 'Caddy', state: 'cancelled' as const },
        ] };
        const runFailure = 'Check the selected packages and enabled apt repositories, then review and retry.';
        const checklist = projectMachineSetupStepChecklist(attachment, String, null, 'available', runFailure);
        expect(checklist?.items.map((item) => item.subtitle ?? null)).toEqual([runFailure, t('inbox.actionOperations.status.cancelled')]);
        expect(projectMachineSetupStepChecklist(attachment, String)?.items[0]?.subtitle)
            .toBe(t('machineDetailPage.security.reasons.requiredFactUnavailable'));
        // The run's failure is read from the setup owner's typed remedy; a failure without one leaves the step reason.
        const failed = (details: unknown) => operation({ actionId: 'machines.setup.apply', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'required_fact_unavailable', error: 'required_fact_unavailable', details } as ActionOperationSnapshot['error'] });
        expect(readMachineSetupRunFailure(failed({ kind: 'machineSetup', failure: { kind: 'native_check_unsupported',
            reason: 'required_fact_unavailable', requiredFact: 'packageAvailability', remedy: runFailure } }))).toBe(runFailure);
        expect(readMachineSetupRunFailure(failed({ kind: 'machineSetup', failure: { kind: 'native_effect_failed' } }))).toBeNull();
    });

    it('names the failed setup script and its exit code in the checklist reason', () => {
        // The #190 setup run settled with the fourth script's finite-command failure.
        const failure = readMachineSetupRunFailure(operation({ state: 'failed', settledAt: 2_000,
            error: { errorCode: 'machine_setup_setup_failed', error: 'machine_setup_setup_failed',
                details: { kind: 'finiteCommand', phase: 'setup', step: 3, exitCode: 23, signal: 0 } },
        }));
        const checklist = projectMachineSetupStepChecklist({ kind: 'machineSetup', serverId: 'home', machineId: 'web-2', steps: [
            { planIndex: 0, stepId: 'script-4', label: { key: 'machinePresets.setup.scriptNumbered', params: { index: 4 }, fallback: 'Script 4' },
                state: 'failed', failureCause: 'machine_setup_setup_failed' },
        ] }, String, null, 'available', failure);
        expect(checklist?.items[0]?.subtitle).toContain(checklist?.items[0]?.title);
        expect(checklist?.items[0]?.subtitle).toContain('23');
    });

    it('maps reviewed setup steps onto checklist rows keyed by plan and step, with failures in words', () => {
        const attachment = { kind: 'machineSetup' as const, serverId: 'home', machineId: 'web-2', steps: [
            { planIndex: 0, stepId: 'docker', label: { key: 'recipe.docker', fallback: 'Docker' }, state: 'succeeded' as const },
            { planIndex: 1, stepId: 'docker', label: 'Docker for apps', state: 'running' as const },
            { planIndex: 1, stepId: 'caddy', label: 'Caddy', state: 'failed' as const, failureCause: 'package_manager_busy' },
            { planIndex: 1, stepId: 'audit', label: 'Audit logging', state: 'failed' as const, failureCause: 'exit_status_7' },
            { planIndex: 1, stepId: 'logs', label: 'Keep logs', state: 'cancelled' as const },
            { planIndex: 2, stepId: 'firewall', label: 'Firewall', state: 'pending' as const },
        ] };
        const checklist = projectMachineSetupStepChecklist(attachment, (label) => typeof label === 'string' ? label : (label as { fallback: string }).fallback);
        expect(checklist?.items.map((item) => [item.id, item.title, item.subtitle ?? null])).toEqual([
            ['0:docker', 'Docker', null],
            ['1:docker', 'Docker for apps', null],
            ['1:caddy', 'Caddy', t('machineDetailPage.security.reasons.packageManagerBusy')],
            ['1:audit', 'Audit logging', t('machineDetailPage.security.reasons.checkFailed')],
            ['1:logs', 'Keep logs', t('inbox.actionOperations.status.cancelled')],
            ['2:firewall', 'Firewall', null],
        ]);
        expect(checklist?.selectedIds).toEqual(checklist?.items.map((item) => item.id));
        expect(Object.fromEntries(Object.entries(checklist?.executionById ?? {}).map(([id, state]) => [id, state.status]))).toEqual({
            '0:docker': 'done', '1:docker': 'running', '1:caddy': 'error', '1:audit': 'error', '1:logs': 'idle', '2:firewall': 'queued' });
        expect(projectMachineSetupStepChecklist({ kind: 'machineSetup', serverId: 'home', machineId: 'web-2' }, String)).toBeNull();
    });

    it('associates a current typed question and private output with their running setup row only', () => {
        const attachment = { kind: 'machineSetup' as const, serverId: 'home', machineId: 'web-2', steps: [
            { planIndex: 0, stepId: 'first', label: 'First', state: 'succeeded' as const, terminalId: 'first-output' },
            { planIndex: 0, stepId: 'second', label: 'Second', state: 'running' as const, terminalId: 'second-output' },
            { planIndex: 0, stepId: 'third', label: 'Third', state: 'pending' as const },
        ] };
        const question = { id: 'current-task', taskKind: 'machine.setup.apply.v1' as const,
            prompt: { kind: 'sudo.password' as const, adminUsername: 'admin' } };
        const waiting = projectMachineSetupStepChecklist(attachment, String, question);
        expect(waiting?.items).toMatchObject([
            { id: '0:first', needsAttention: false, output: { terminalId: 'first-output' } },
            { id: '0:second', needsAttention: true, output: { kind: 'open_output', serverId: 'home', machineId: 'web-2', terminalId: 'second-output' } },
            { id: '0:third', needsAttention: false, output: null },
        ]);
        expect(projectMachineSetupStepChecklist(attachment, String)?.items.every(item => !item.needsAttention)).toBe(true);
        expect(projectMachineSetupStepChecklist({ ...attachment, steps: attachment.steps.map(step => ({ ...step, state: 'pending' as const })) },
            String, question)?.items.every(item => !item.needsAttention)).toBe(true);
    });

    it('projects fork strategy, created child, and unavailable-status recovery from canonical references', () => {
        const completed = projectActionOperationDetail(operation({
            actionId: 'session.fork',
            state: 'succeeded',
            settledAt: 2_000,
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'parent-session' },
            domainRef: { kind: 'forkRequest', id: 'fork-request-1' },
            result: { childSessionId: 'child-session', strategy: 'replay' },
        }), 'available');

        expect(completed.kind).toBe('fork');
        expect(completed.fields).toEqual(expect.arrayContaining([
            { id: 'strategy', value: 'replay' },
            { id: 'result', value: 'child-session' },
        ]));
        expect(completed.nextAction).toEqual({ kind: 'open_session', sessionId: 'child-session' });

        const unavailable = projectActionOperationDetail(operation({
            actionId: 'session.fork',
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'parent-session' },
            domainRef: { kind: 'forkRequest', id: 'fork-request-1' },
        }), 'unavailable');
        expect(unavailable.recovery).toEqual({
            kind: 'fork_lineage',
            referenceId: 'fork-request-1',
            sessionId: 'parent-session',
        });
        expect(unavailable.nextAction).toEqual({ kind: 'open_session', sessionId: 'parent-session' });
    });

    it('projects spawn settlement and offers an explicit Open session destination', () => {
        const detail = projectActionOperationDetail(operation({
            actionId: 'session.spawn_new',
            state: 'succeeded',
            settledAt: 2_000,
            domainRef: { kind: 'spawnAttempt', id: 'spawn-attempt-1' },
            result: {
                type: 'success',
                disposition: 'rejoined',
                sessionId: 'spawned-session',
            },
        }), 'available');

        expect(detail.kind).toBe('spawn');
        expect(detail.fields).toEqual(expect.arrayContaining([
            { id: 'result', value: 'rejoined' },
            { id: 'session', value: 'spawned-session' },
        ]));
        expect(detail.nextAction).toEqual({ kind: 'open_session', sessionId: 'spawned-session' });
    });

    it('projects handoff phase, recovery state, and source-cleanup success warning', () => {
        const detail = projectActionOperationDetail(operation({
            actionId: 'session.handoff',
            state: 'succeeded',
            settledAt: 2_000,
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'session-1' },
            progress: { kind: 'phase', phase: 'cleaning_source', label: 'Cleaning up source' },
            domainRef: { kind: 'handoff', id: 'handoff-1', targetMachineId: 'machine-target' },
            result: {
                handoffId: 'handoff-1',
                status: 'completed',
                recoveryActions: ['restart_on_source'],
                warning: { code: 'source_cleanup_failed', message: 'cleanup_failed' },
            },
        }), 'available');

        expect(detail.kind).toBe('handoff');
        expect(detail.fields).toEqual(expect.arrayContaining([
            { id: 'phase', value: 'Cleaning up source' },
            { id: 'result', value: 'completed' },
        ]));
        expect(detail.recovery).toEqual({ kind: 'handoff', actions: ['restart_on_source'] });
        expect(detail.warning).toEqual({
            code: 'source_cleanup_failed',
            message: 'cleanup_failed',
        });
    });

    it('exposes the existing handoff resume flow only from the canonical resumable phase and domain id', () => {
        const detail = projectActionOperationDetail(operation({
            actionId: 'session.handoff',
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'session-1' },
            progress: { kind: 'phase', phase: 'awaiting_user_resume', label: 'Ready to resume' },
            domainRef: { kind: 'handoff', id: 'handoff-1', targetMachineId: 'machine-target' },
        }), 'available');

        expect(detail.nextAction).toEqual({
            kind: 'resume_handoff',
            handoffId: 'handoff-1',
            sessionId: 'session-1',
            targetMachineId: 'machine-target',
        });
        expect(projectActionOperationDetail(operation({
            actionId: 'session.handoff',
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'session-1' },
            progress: { kind: 'phase', phase: 'awaiting_user_resume', label: 'Ready to resume' },
        }), 'available').nextAction).toBeNull();
        expect(projectActionOperationDetail(operation({
            actionId: 'session.handoff',
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'session-1' },
            progress: { kind: 'phase', phase: 'awaiting_user_resume', label: 'Ready to resume' },
            domainRef: { kind: 'handoff', id: 'handoff-1' },
        }), 'available').nextAction).toBeNull();
    });

    it('says a failed plugin Action in the language the person reads', async () => {
        await preloadTranslations('de');
        const previous = getPreferredLanguage();
        const snapshot = operation({
            actionId: 'happier.seo/actions/crawls/run', state: 'failed', settledAt: 2_000,
            error: { errorCode: 'site_address_disallowed', error: 'SEO can only crawl public site addresses (10.0.0.4).' },
        });
        expect(presentFailure(snapshot)?.reason).toBe('SEO can only crawl public site addresses (10.0.0.4).');
        try {
            setPreferredLanguageFromSettings('de');
            const failure = presentFailure(snapshot);
            expect(failure?.reason).toBe(getTranslationValue('plugins.seo.failure.site_address_disallowed', 'de'));
            expect(failure?.reason).not.toBe(getTranslationValue('plugins.seo.failure.site_address_disallowed', 'en'));
            // The author's sentence can hold more than its translation, so it stays readable in the details.
            expect(failure?.technicalLines).toContainEqual(expect.objectContaining({ value: 'SEO can only crawl public site addresses (10.0.0.4).' }));
        } finally {
            setPreferredLanguageFromSettings(previous);
        }
    });

    it('locates the saved database after reloading a refused Session Action', async () => {
        await preloadTranslations('fr');
        const language = getPreferredLanguage();
        const machineDisplayById = storage.getState().machineDisplayById;
        const code = 'database_connection_wrong_machine';
        const message = 'This database is saved on another computer. The Session must run there.';
        const persisted = JSON.stringify(operation({
            actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, state: 'failed', settledAt: 2_000,
            error: { errorCode: code, error: message },
            result: { ok: false, code, message, details: { machineId: 'database-computer' } },
        }));
        const afterReload = () => presentFailure(ActionOperationSnapshotV1Schema.parse(JSON.parse(persisted)))?.reason;
        try {
            setPreferredLanguageFromSettings('fr');
            storage.setState({ machineDisplayById: {} });
            expect.soft(afterReload()).toBe('Cette base de données est enregistrée sur un autre ordinateur. La session doit s’y exécuter.');
            storage.setState({ machineDisplayById: { 'database-computer': {
                id: 'database-computer', updatedAt: 1, active: false, activeAt: 1, metadataVersion: 1,
                metadata: { displayName: 'Studio Laptop', host: 'database.local' },
            } } });
            expect(afterReload()).toBe('Cette base de données est enregistrée sur Studio Laptop. La session doit s’y exécuter.');
        } finally {
            storage.setState({ machineDisplayById });
            setPreferredLanguageFromSettings(language);
        }
    });

    it('uses the standard host summary for validated plugin results and errors', () => {
        const succeeded = projectActionOperationDetail(operation({
            state: 'succeeded',
            settledAt: 2_000,
            result: {
                url: 'https://preview.example',
                deployment: { region: 'zrh', revision: 7 },
                published: true,
            },
        }), 'available');
        expect(succeeded.kind).toBe('plugin');
        // Readable values are facts; structured values are kept whole behind Technical details, never a JSON row.
        expect(succeeded.resultSummary).toEqual([
            { label: 'published', value: 'true' },
            { label: 'url', value: 'https://preview.example' },
        ]);
        expect(succeeded.resultTechnicalLines).toEqual([
            { key: 'result.deployment', label: 'deployment', value: '{"region":"zrh","revision":7}' },
        ]);

        const failed = projectActionOperationDetail(operation({
            state: 'failed',
            settledAt: 2_000,
            error: {
                errorCode: 'plugin_publish_failed',
                error: 'Preview publishing failed',
            },
        }), 'available');
        // The sentence leads and appears once; the typed code waits for Technical details.
        expect(failed.failure).toEqual({
            reason: 'Preview publishing failed',
            technicalLines: [{ key: 'failure-code', label: t('common.error'), value: 'plugin_publish_failed' }],
        });

        // A bare machine code is never the words: a failure with no sentence reads neutrally, a busy Home reads as busy.
        expect(projectActionOperationDetail(operation({
            state: 'failed', settledAt: 2_000,
            error: { errorCode: 'plugin_publish_failed', error: 'plugin_publish_failed' },
        }), 'available').failure?.reason).toBe(t('inbox.actionOperations.failureGeneric'));
        expect(projectActionOperationDetail(operation({
            state: 'failed', settledAt: 2_000,
            error: { errorCode: 'database_transaction_conflict_exhausted', error: 'database_transaction_conflict_exhausted' },
        }), 'available').failure).toEqual({
            reason: t('approvals.transientFailure'),
            technicalLines: [{ key: 'failure-code', label: t('common.error'), value: 'database_transaction_conflict_exhausted' }],
        });
    });

    it('never offers cancellation when the canonical snapshot says it is unsupported', () => {
        expect(projectActionOperationDetail(operation({ cancellation: 'unsupported' }), 'available').canCancel)
            .toBe(false);
        expect(projectActionOperationDetail(operation({ cancellation: 'supported' }), 'available').canCancel)
            .toBe(true);
        expect(projectActionOperationDetail(operation({
            state: 'succeeded',
            settledAt: 2_000,
            cancellation: 'supported',
        }), 'available').canCancel).toBe(false);
    });
    it('opens the canonical external session for recovery and derives Stop from owner availability', () => {
        const external = operation({ actionId: 'sessions.external.takeover.start', cancellation: 'supported',
            scope: { accountId: 'account-1', machineId: 'machine-1', sessionId: 'external-session' },
            progress: { kind: 'phase', phase: 'awaiting_user_resume', label: 'Needs resume' } });
        expect(projectActionOperationDetail(external, 'available')).toMatchObject({ nextAction: { kind: 'open_session', sessionId: 'external-session' }, canCancel: true });
        expect(projectActionOperationDetail(external, 'unavailable').canCancel).toBe(false);
    });

    describe('a completed backup run', () => {
        const digest = (seed: string) => seed.repeat(64).slice(0, 64);
        const manifest = (sourceId: string, kind: 'dump' | 'volume', bytes: number) => ({
            schemaVersion: 1, environmentId: 'env-1', sourceId, kind, configRevision: 1, repositoryId: digest('a'),
            snapshot: { snapshotId: digest('b'), treeId: digest('c'), hostname: 'host', time: '2026-11-13T10:00:00Z', paths: ['/data'], tags: [] },
            totalBytesProcessed: bytes, totalFilesProcessed: 3, ...(kind === 'dump' ? { producerChecksumSha256: digest('d') } : {}),
        });
        const backup = (result: unknown) => operation({
            actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, title: 'Back up deployment', state: 'succeeded', settledAt: 2_000,
            domainRef: { kind: 'deployment', serverId: 'server-1', environmentId: 'env-1', deploymentId: 'receipt-1' },
            result,
        });

        it('says what was saved, with each source and its size, and opens the Environment backups', () => {
            const detail = projectActionOperationDetail(backup({ kind: 'verified', operationId: 'operation-1',
                manifests: [manifest('db', 'dump', 2_500_000)] }), 'available');
            expect(detail.resultSummary).toEqual([{ label: 'db', value: formatMachineBytes(2_500_000, 'storage') }]);
            expect(detail.resultTechnicalLines).toEqual([]);
            expect(detail.nextAction).toEqual({ kind: 'open_deployment_backups', serverId: 'server-1', environmentId: 'env-1' });
        });

        it('warns that a service was left out, so what was saved never reads as the whole backup', () => {
            const detail = projectActionOperationDetail(backup({ kind: 'verified', operationId: 'operation-1',
                manifests: [manifest('db', 'dump', 2_500_000)], missingServices: ['database-2'] }), 'available');
            expect(detail.resultSummary).toHaveLength(1);
            expect(detail.warning?.description).toContain('database-2');
        });

        it('says why a backup failed and leads to its settings, not to the log of the last deployment', () => {
            const failed = (errorCode: string, result: object, failureCause?: object) => presentFailure(ActionOperationSnapshotV1Schema.parse({
                ...backup(result), state: 'failed', error: { errorCode, error: errorCode, ...(failureCause ? { failureCause } : {}) } }));
            const missing = failed('backup_source_not_running', { step: 'source', code: 'backup_source_not_running', missingServices: ['database-2'] });
            expect(missing?.reason).toContain('database-2');
            const native = failed('backup_failed', { step: 'backupStdin', code: 'backup_failed' },
                { phase: 'deployment.backup.native', errorClass: 'Error', errorCode: 'native_failed', httpStatus: null });
            expect(native?.reason).toBe(t('deploymentRecovery.remedy.backup_failed'));
            for (const failure of [missing, native]) expect(failure?.recoveryAction).toMatchObject({
                kind: 'deployment_navigation', action: { destination: 'settings' } });
        });

        it('names sources the way Backup settings does when the run kept its capture', () => {
            const configuration = {
                configRevision: 1, destinationRef: { pluginId: 'happier.backup-destinations', localId: 'local' }, occurrenceId: 'occurrence-1',
                config: { path: '/backups' }, credentialBindings: [],
                sources: [
                    { kind: 'dump', sourceId: 'db', service: 'postgres', consistency: 'logical' },
                    { kind: 'volume', sourceId: 'files', service: 'app', volume: 'uploads', consistency: 'stopDuringCopy' },
                ],
                ownership: { environmentId: 'env-1', prefix: 'env-1' }, retention: { kind: 'keepEverything' },
            };
            const detail = projectActionOperationDetail(backup({ kind: 'verified', operationId: 'operation-1',
                manifests: [manifest('db', 'dump', 2_500_000), manifest('files', 'volume', 40_000_000)],
                restoreCaptures: [{ source: manifest('files', 'volume', 40_000_000), sourceFormat: 'volume',
                    target: { service: 'app', adapter: 'volume-v1', volume: 'uploads' }, configuration,
                    repository: { repository: '/backups/env-1' } }],
            }), 'available');
            expect(detail.resultSummary).toEqual([
                { label: t('projects.deployments.backupSourceDump', { service: 'postgres' }), value: formatMachineBytes(2_500_000, 'storage') },
                { label: t('projects.deployments.backupSourceVolume', { service: 'app', volume: 'uploads' }), value: formatMachineBytes(40_000_000, 'storage') },
            ]);
        });
    });

});
