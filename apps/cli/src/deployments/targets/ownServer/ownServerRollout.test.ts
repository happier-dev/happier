import axios from 'axios';
import nacl from 'tweetnacl';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { DeploymentOwnServerContentV1Schema, OwnServerEnvironmentConfigurationV1Schema, OwnServerDeploymentInputBasisV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { deploymentRevisionLabelV1, deriveDeploymentMemberVersionsV1, projectDeploymentReceiptFactsV1, projectOpenedDeploymentHistoryEntryV1 } from '@happier-dev/deployments';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentSecretVariableBindingV1, createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { configuration } from '@/configuration';
import { projectDeploymentTransitionOutcomeUnknownForHost } from '@/deployments/deploymentTransitionResult';
import * as persistence from '@/persistence';
import type { ServerProfile } from '@/server/serverProfiles';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { resolveNativeComposeDeploymentImageReferences } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { readAccountNoticeArtifactV1, projectAccountNoticeInboxItemV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol';
import { DeploymentReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { createActionExecutor, createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { projectSettledApprovalExecution } from '@happier-dev/protocol/actions/executor/approvalResults';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as installationStore from '@/daemon/identity/store';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createOwnServerDockerBoundary } from './ownServerDeployment.testkit';
import { createOwnServerDeploymentRuntimeForHost } from './ownServerDeploymentHostRuntime';
import { buildOwnServerDeploymentReceipt } from './buildReceipt';
import { executeOwnServerRollout } from './ownServerRollout';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { MachineServicesListResultV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { readDeploymentChildResult } from '../../deploymentChild';
import { readDeploymentUniformTargetLinkRevisionV1 } from '../../deploymentUniformProof';
import { prepareRollbackForHost } from '../../prepareRollbackForHost';
import { readOwnServerDeploymentReceiptHistoryForHost } from '../../readReceiptForHost';
import { readOwnServerDeploymentStageLogs } from './stageLog';
import { createOwnServerDeploymentTargetForHost, type OwnServerDeploymentTargetForHost,
    type OwnServerDeploymentTargetHostInput, type OwnServerDeploymentRequest, type OwnServerDeploymentReceipt,
    type OwnServerDeploymentMemberRouteEnrollmentForHost } from './ownServerDeploymentTarget';
import { machineSecretGrantTestKeysForIdentity, machineSecretGrantTestIssuer, readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { sealMachineSecretGrant } from '@/deployments/secrets/machineSecretGrant';
import { database, sourceManifest } from './nativeRestore.testkit';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it.each([
    { localFolder: true, autoRestore: true, members: 1, baseline: true, failure: 'machine_unavailable', restores: 1, state: 'failed' },
    { localFolder: true, autoRestore: true, members: 2, baseline: true, failure: 'machine_unavailable', restores: 2, state: 'failed' },
    // A server that joined the serving release has no copy, and the app rewrote a shipped file: the next Deploy still goes on.
    { localFolder: true, missingCopy: true, autoRestore: true, members: 2, baseline: true, failure: 'machine_unavailable', restores: 2, state: 'failed' },
    { autoRestore: false, members: 2, baseline: true, expectedDown: true, failure: 'machine_unavailable', restores: 2, state: 'failed' },
    { autoRestore: false, members: 2, baseline: true, rollback: true, thrownFailure: 'rpc', failure: 'RPC_FORBIDDEN', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, rollback: true, thrownFailure: 'rpc', failure: 'RPC_FORBIDDEN', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, rollback: true, thrownFailure: 'rpc-carrier', failure: 'RPC_FORBIDDEN', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, rollback: true, thrownFailure: 'untyped', failure: 'deployment_failed', restores: 0, state: 'failed' },
    { autoRestore: false, members: 2, baseline: true, thrownFailure: 'invalid output kind', failure: 'deployment_failed', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, failure: 'machine_unavailable', restores: 0, state: 'failed' },
    { autoRestore: true, members: 1, baseline: true, failure: 'machine_unavailable', restores: 1, state: 'failed' },
    { autoRestore: false, members: 2, baseline: true, failure: 'machine_unavailable', restores: 2, state: 'failed' },
    { autoRestore: true, members: 1, baseline: true, failure: 'outcome_unknown', restores: 0, state: 'outcome_unknown' },
    { autoRestore: true, members: 1, baseline: true, failure: 'cancelled', restores: 0, state: 'cancelled' },
    { autoRestore: true, members: 1, baseline: true, serverCancellation: 'initial', failure: 'outcome_unknown', restores: 0, state: 'cancelled' },
    { autoRestore: true, members: 1, baseline: true, serverCancellation: 'between', failure: 'cancelled', restores: 0, state: 'cancelled' },
    { autoRestore: true, members: 1, baseline: true, serverCancellation: 'observe', failure: 'action_forbidden', restores: 0, state: 'cancelled' },
    { autoRestore: true, members: 1, baseline: true, serverCancellation: 'build', failure: 'action_forbidden', restores: 0, state: 'cancelled' },
    { autoRestore: true, members: 2, baseline: true, serverCancellation: 'activate', failure: 'action_forbidden', restores: 0, state: 'cancelled' },
    { autoRestore: true, members: 1, baseline: true, serverCancellation: 'activate', failure: 'outcome_unknown', restores: 0, state: 'outcome_unknown' },
    { autoRestore: true, members: 1, baseline: true, serverCancellation: 'activate', childUnknownAck: true, failure: 'outcome_unknown', restores: 0, state: 'outcome_unknown' },
    { autoRestore: false, members: 1, baseline: false, failure: 'machine_unavailable', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: false, failure: 'quota_exceeded', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: false, failure: 'deployment_image_unavailable', cleanupFailure: 'deployment_generation_required', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: false, failure: 'deployment_image_unavailable', cleanupFailure: 'native_service_control_unconfirmed', cleanupAuthored: true, restores: 0, state: 'failed' },
    { autoRestore: true, members: 1, baseline: true, advancePlacement: true, failure: 'machine_unavailable', restores: 1, state: 'failed' },
    { autoRestore: true, members: 2, baseline: true, editBindings: true, failure: 'machine_unavailable', restores: 2, state: 'failed' },
    { autoRestore: true, members: 1, baseline: true, retryAfterEnvironmentEdit: true, failure: 'machine_unavailable', restores: 1, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, migrationPolicy: 'rollbackCodeOnly', failure: 'machine_unavailable', restores: 0, state: 'failed' },
    { autoRestore: true, members: 1, baseline: true, migrationPolicy: 'rollbackCodeOnly', migrationFailed: true, failure: 'deployment_migration_failed', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, migrationPolicy: 'restoreBackupAndRollbackCode', migrationFailed: true, failure: 'deployment_migration_failed', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, migrationPolicy: 'restoreBackupAndRollbackCode', migrationFailed: true, rollbackFailure: 'action_forbidden', failure: 'deployment_migration_failed', restores: 0, state: 'failed' },
    { autoRestore: false, members: 1, baseline: true, migrationPolicy: 'restoreBackupAndRollbackCode', failure: 'machine_unavailable', restores: 0, state: 'failed' },
    { autoRestore: true, members: 2, baseline: true, migrationPolicy: 'ask', failure: 'machine_unavailable', restores: 0, state: 'failed' },
    { autoRestore: true, members: 2, baseline: true, restoreBackupId: 'recorded-backup', failure: 'backup_required', restores: 0, state: 'failed' },
] as const)('honors automatic restore=$autoRestore for $members member(s) after $failure (baseline=$baseline, localFolder=$localFolder, missingCopy=$missingCopy, server=$serverCancellation, unknownAck=$childUnknownAck, placement=$advancePlacement, bindings=$editBindings, retry=$retryAfterEnvironmentEdit, migration=$migrationPolicy, rollbackFailure=$rollbackFailure, expected=$expectedDown)', async scenario => {
    const { autoRestore, members, baseline, failure, restores, state } = scenario;
    const expectedDown = 'expectedDown' in scenario;
    const operationScope = { accountId: 'account-expected', machineId: 'controller' };
    const operationStore = createActionOperationStore();
    const blocked: Array<{ machineId: string; resume(): void }> = [];
    if (expectedDown) {
        const settings = await persistence.readSettings();
        const profile: ServerProfile = { id: 'home', name: 'Home', serverUrl: 'https://rollout-home.test',
            webappUrl: 'https://rollout-home.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1,
            homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1,
                homeServerIdentityId: 'srv_rollout_home', canonicalServerUrl: 'https://rollout-home.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://rollout-home.test' }] }) };
        vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ ...settings, servers: { home: profile } });
    }
    const advancePlacement = 'advancePlacement' in scenario && scenario.advancePlacement;
    const editBindings = 'editBindings' in scenario && scenario.editBindings;
    const retryAfterEnvironmentEdit = 'retryAfterEnvironmentEdit' in scenario && scenario.retryAfterEnvironmentEdit;
    const migrationPolicy = 'migrationPolicy' in scenario ? scenario.migrationPolicy : undefined;
    const recoverData = migrationPolicy === 'restoreBackupAndRollbackCode';
    const rollbackAfterFailedMigration = recoverData && 'migrationFailed' in scenario;
    const rollbackFailureCode = 'rollbackFailure' in scenario ? scenario.rollbackFailure : undefined;
    const environment = createDeploymentEnvironmentDetailV1();
    environment.content.ownServer = OwnServerEnvironmentConfigurationV1Schema.parse({ ...environment.content.ownServer,
        autoRestorePreviousRelease: autoRestore,
        ...(migrationPolicy ? { migrationFailurePolicy: migrationPolicy, backupBeforeMigration: recoverData,
            migration: { service: 'app', argv: ['migrate'] } } : {}) });
    const link = environment.targetLinks[0].targetLink;
    link.machines = ['machine-a', 'machine-b'].slice(0, members);
    link.members = link.machines.map(machineId => ({ machineId, installationId: `installation-${machineId}`, state: 'active' }));
    link.activeDeploymentId = 'uniform';
    if (!baseline) delete link.activeDeploymentId;
    const receipt = createDeploymentReceiptDetailV1();
    receipt.deployment = { ...receipt.deployment, id: 'candidate', state: 'queued', targetLinkId: link.id,
        startedAtMs: undefined, settledAtMs: undefined,
        ...('serverCancellation' in scenario ? { revision: 4 } : {}),
        acceptedExecution: { v: 1,
            controller: { machineId: environment.environment.controllerMachineId, installationId: link.members[0].installationId },
            builder: { machineId: link.machines[0], installationId: link.members[0].installationId } } };
    receipt.content = { ...receipt.content, machines: link.machines, buildMachineId: link.machines[0], onFailure: 'rollbackAll',
        machineResults: [], ownServer: { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project',
            toolVersion: '2.40.1', services: ['app'], profiles: [], bindings: [], images: receipt.content.images, ownServer: environment.content.ownServer,
            ...('serverCancellation' in scenario && scenario.serverCancellation === 'build' ? { buildServices: ['app'] } : {}),
            members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })) }) } };
    const uniform = structuredClone(receipt);
    uniform.deployment = { ...uniform.deployment, id: 'uniform', state: 'succeeded' };
    const localFolder = 'localFolder' in scenario;
    const missingCopy = 'missingCopy' in scenario;
    if (missingCopy) receipt.deployment.acceptedExecution!.controller.machineId = link.machines[0];
    if (localFolder) {
        const manifestFingerprint = 'sha256:' + 'a'.repeat(64);
        uniform.content.sourceIntent = { kind: 'folder', workspaceId: 'serving-workspace', manifestFingerprint,
            fileCount: 0, totalBytes: 0, excludedPaths: [],
            compose: { path: 'compose.yaml', profiles: [], services: ['app'] } };
        uniform.content.ownServer!.sources = (missingCopy ? link.members.slice(0, 1) : link.members).map(({ machineId, installationId }) => ({
            machineId, installationId, deploymentId: uniform.deployment.id, role: 'runtime',
            manifestFingerprint, rootFingerprint: 'b'.repeat(64), manifestEntries: [], sharedBinds: [],
        }));
    }
    const publishRetainedFolderSnapshot = vi.fn(async () => { throw Object.assign(new Error('The serving folder changed'), { code: 'deployment_source_unavailable' }); });
    const environmentId = environment.environment.id;
    const snapshotId = sourceManifest.snapshot.snapshotId;
    if (recoverData) receipt.content.ownServer!.preMigrationBackup = {
        source: { ...sourceManifest, environmentId, snapshot: { ...sourceManifest.snapshot,
            hostname: `happier-env-${environmentId}`, tags: ['happier', `env:${environmentId}`, 'kind:dump', 'src:database'] } },
        sourceFormat: 'postgresCustom', target: { service: 'app', adapter: 'postgres-v1', database },
        configuration: { configRevision: 1, destinationRef: { pluginId: 'happier.backup.destinations', localId: 'directory' },
            occurrenceId: 'local', config: {}, credentialBindings: [],
            sources: [{ kind: 'dump', sourceId: 'database', service: 'app', consistency: 'logical' }],
            ownership: { environmentId, prefix: environmentId }, retention: { kind: 'keepEverything' } },
        repository: { repository: '/fixture/recorded-repository' },
    };
    if ('serverCancellation' in scenario && scenario.serverCancellation === 'initial') {
        receipt.deployment = { ...receipt.deployment, state: 'outcome_unknown', revision: 5, cancelRequestedAtMs: 1794181907621 };
    }
    const controller = new AbortController();
    const phases: string[] = [];
    const runningVersions = new Map(link.machines.map(machineId => [machineId, 'uniform']));
    const cancelledChild = () => {
        // K7's cancel route accepts running revision 5 and returns revision 6
        // while the finite child is active. Its later read can be refused.
        expect(receipt.deployment.revision).toBe(5);
        receipt.deployment = { ...receipt.deployment, state: 'outcome_unknown',
            revision: 6, cancelRequestedAtMs: 1794181907621 };
        if ('childUnknownAck' in scenario) return readDeploymentChildResult({ ok: true,
            environmentId: environment.environment.id, revision: environment.environment.revision,
            deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'outcome_unknown' });
        return { ok: false as const, errorCode: failure, error: failure };
    };
    let environmentReads = 0;
    let servingReads = 0;
    let candidateReads = 0;
    const host: OwnServerDeploymentTargetHostInput = {
        credentials: { token: 'home-boundary', encryption: null }, serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine-a',
        async readEnvironment() {
            environmentReads++;
            if (advancePlacement && environmentReads === 1) {
                environment.environment.buildMachineId = 'future-builder';
                environment.environment.revision++;
            }
            return structuredClone(environment);
        },
        async readReceipt({ deploymentId }) {
            if (deploymentId === 'uniform') servingReads++;
            else {
                candidateReads++;
                // Home admits Cancel after the returning member's observe
                // response, before the next stage can dispatch.
                if ('serverCancellation' in scenario && scenario.serverCancellation === 'between'
                    && phases.includes('observe') && !receipt.deployment.cancelRequestedAtMs) cancelledChild();
            }
            return structuredClone(deploymentId === 'uniform' ? uniform : receipt);
        },
        async writeTransition(input) {
            expect(input.expectedRevision).toBe(receipt.deployment.revision);
            receipt.content = DeploymentOwnServerContentV1Schema.parse(input.content);
            receipt.deployment = { ...receipt.deployment, revision: receipt.deployment.revision + 1, state: input.state,
                // Home stamps the first running transition before any child dispatch.
                ...(input.state === 'running' ? { startedAtMs: receipt.deployment.startedAtMs ?? 1794181907620 } : {}) };
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: input.state };
        },
        runtime: { ...(localFolder ? { publishRetainedFolderSnapshot } : {}),
            async acquire() { throw new Error('Controller must not acquire remote native custody'); } },
        async dispatchBuild() {
            receipt.content.steps.push({ id: 'build', label: 'Build images', state: 'running' },
                { id: 'create', label: 'Create containers', state: 'pending' });
            return cancelledChild();
        },
        async readExpectedDownDomains() { return [{ environmentId: environment.environment.id, targetLinkId: link.id,
            domainId: 'domain', machineId: 'edge-c', installationId: 'edge-installation' }]; },
        // Only Home storage and the remote native response are substituted.
        async dispatchMember({ machineId, installationId, phase, selectedDeploymentId }) {
            if (retryAfterEnvironmentEdit && phases.length === 0) {
                expect.soft({ environmentReads, servingReads, candidateReads }).toEqual({
                    environmentReads: 1, servingReads: 1, candidateReads: 1,
                });
            }
            phases.push(phase);
            if (expectedDown && (phase === 'activate' || phase === 'restore')) {
                await new Promise<void>(resume => blocked.push({ machineId, resume }));
            }
            if ('serverCancellation' in scenario && phase === scenario.serverCancellation) {
                return cancelledChild();
            }
            if (phase === 'observe' && 'thrownFailure' in scenario && scenario.thrownFailure !== 'invalid output kind') {
                if (scenario.thrownFailure === 'rpc') throw new RpcError('private-native-error-sentinel', scenario.failure);
                if (scenario.thrownFailure === 'rpc-carrier') throw { rpcErrorCode: scenario.failure };
                throw new Error('private-native-error-sentinel');
            }
            if (phase === 'activate') {
                if ('thrownFailure' in scenario && scenario.thrownFailure === 'invalid output kind') {
                    MachineServicesListResultV1Schema.parse({ kind: 'private-native-error-sentinel' });
                }
                if (migrationPolicy) {
                    receipt.content.steps.push({ id: 'own-server-migration', label: 'Run candidate migration',
                        state: 'migrationFailed' in scenario ? 'failed' : 'succeeded' });
                    receipt.deployment.revision++;
                }
                if (failure === 'cancelled') controller.abort();
                if (editBindings && machineId === link.machines[0]) {
                    runningVersions.set(machineId, selectedDeploymentId);
                    // The receiving machine authors its successful native row.
                    receipt.content.machineResults.push({ machineId, installationId, activation: 'succeeded', health: 'healthy',
                        currentDeploymentId: selectedDeploymentId, actionOperationId: receipt.deployment.actionOperationId, steps: [] });
                    receipt.deployment.revision++;
                } else {
                    if (editBindings) {
                        // A manager edits bindings after A has cut over, just
                        // before B reports a known failure. U is still serving.
                        environment.content.bindings = [createDeploymentSecretVariableBindingV1({ name: 'DATABASE_PASSWORD',
                            phase: 'runtime', resourceId: 'edited-password', resourceRevision: 1 })];
                        environment.environment.revision++;
                    }
                    return failure === 'quota_exceeded'
                        ? readDeploymentChildResult({ ok: false, error: failure, budget: 'document', limitBytes: 1, usedBytes: 2 })
                        : { ok: false, errorCode: failure, error: failure };
                }
            }
            if (phase === 'cleanup' && 'cleanupFailure' in scenario && scenario.cleanupFailure) {
                if ('cleanupAuthored' in scenario) {
                    receipt.content.machineResults[0].steps.push({ id: 'own-server-candidate-cleanup', label: 'Remove first-deploy candidate', state: 'failed' });
                    receipt.deployment.revision++;
                }
                return { ok: false, errorCode: scenario.cleanupFailure, error: 'private-native-error-sentinel' };
            }
            if (phase === 'restore') runningVersions.set(machineId, selectedDeploymentId);
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
        },
    };
    const baseInput = {
        serverId: 'home', environmentId: environment.environment.id, expectedRevision: environment.environment.revision,
        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: receipt.deployment.requestKey,
        contentArtifactId: receipt.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1,
    };
    const requestReceipt = { ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision,
        deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'queued' as const };
    const recoveryRequests: unknown[] = [];
    const context = { surface: 'cli' as const, runtimeAccountId: 'requester',
        operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } };
    const requestContext = recoverData || migrationPolicy === 'rollbackCodeOnly' ? { ...context, hostReviewedChild: createHostReviewedChildPortV1({
        actionId: 'deployments.deploy', input: baseInput, context, reviewAdmitted: true,
        plan: { children: [{ action: 'deployments.rollback', role: 'rollout.recovery', scopeInput: { environmentId } }] },
        async execute(input, childContext, actionId) {
            expect(receipt.deployment.state).toBe('failed');
            expect(childContext.runtimeAccountId).toBe('requester');
            recoveryRequests.push({ actionId, input });
            if (rollbackFailureCode) return { ok: false, errorCode: rollbackFailureCode, error: rollbackFailureCode };
            return { ok: true, result: { deploymentId: 'recovery', state: 'succeeded' } };
        },
    }) } : context;
    const request: OwnServerDeploymentRequest = 'restoreBackupId' in scenario
        ? { actionId: 'deployments.rollback', input: { ...baseInput, deploymentId: uniform.deployment.id, restoreBackupId: scenario.restoreBackupId },
            receipt: requestReceipt, context: requestContext }
        : 'rollback' in scenario
            ? { actionId: 'deployments.rollback', input: { ...baseInput, deploymentId: uniform.deployment.id },
                receipt: requestReceipt, context: requestContext }
            : { actionId: 'deployments.deploy', input: baseInput, receipt: requestReceipt, context: requestContext };
    let executionRequest = request;
    if (retryAfterEnvironmentEdit) {
        // The first admission committed, but its dispatch response was lost.
        // Home's same-requestKey branch returns that receipt with the current
        // Environment revision (deploymentService.createDeploymentInTx).
        const acceptedRequest = structuredClone(request.input);
        environment.content.name = `${environment.content.name} renamed`;
        environment.environment.revision++;
        executionRequest = { ...request, receipt: { ...request.receipt, revision: environment.environment.revision } };
        expect(request.input).toEqual(acceptedRequest);
        expect(request.receipt.revision).not.toBe(executionRequest.receipt.revision);
    }
    let completed = false;
    const runRollout = (selected: OwnServerDeploymentRequest) => executeOwnServerRollout(host, selected,
        { ...structuredClone({ environment, link, receipt, servingReceipt: baseline ? uniform : null }),
            retainedSourceIntent: null, signal: controller.signal });
    const executed = (async () => {
        if (!expectedDown) return retryAfterEnvironmentEdit || rollbackAfterFailedMigration
            ? createOwnServerDeploymentTargetForHost(host).execute(executionRequest) : runRollout(request);
        const spec = getActionSpec('deployments.deploy');
        const runner = createActionOperationRunner({ store: operationStore,
            generateOperationId: () => receipt.deployment.actionOperationId,
            resolveAction: () => ({ actionId: spec.id, title: spec.title, operation: spec.operation }) });
        let outcome: Awaited<ReturnType<typeof runRollout>> | undefined;
        await runner.observe({ actionId: spec.id, scope: operationScope, input: request.input,
            execute: async ({ publishOwnerUpdate, operationAcceptance }) => {
                outcome = await runRollout({ ...request, context: { ...request.context, operationAcceptance,
                    operationOwnerUpdate: { update: publishOwnerUpdate } } });
                return outcome.ok ? { ok: true, result: outcome } : outcome;
            } });
        if (!outcome) throw new Error('Expected the real rollout to settle');
        return outcome;
    })().finally(() => { completed = true; });
    if (expectedDown) {
        while (!completed) {
            await vi.waitFor(() => expect(completed || blocked.length > 0).toBe(true));
            const child = blocked.shift();
            if (!child) continue;
            try {
                const snapshot = ActionOperationSnapshotV1Schema.parse(operationStore.get(operationScope, receipt.deployment.actionOperationId));
                expect(snapshot).toMatchObject({ state: 'running', domainRef: { kind: 'deployment', expectedDown: {
                    operation: 'deploy', machineId: child.machineId, installationId: `installation-${child.machineId}`,
                    serviceIds: [`${createHash('sha256').update('srv_rollout_home').digest('hex')}--${environment.environment.id}/app`],
                    domains: [{ domainId: 'domain', machineId: 'edge-c', installationId: 'edge-installation' }],
                } } });
            } finally { child.resume(); }
        }
        expect(operationStore.get(operationScope, receipt.deployment.actionOperationId)?.state).not.toBe('running');
    }
    const outcome = await executed;
    expect(outcome).toMatchObject('restoreBackupId' in scenario || retryAfterEnvironmentEdit || rollbackAfterFailedMigration
        ? { ok: false, errorCode: failure } : { ok: true, state });
    if (rollbackFailureCode) {
        expect(outcome).toMatchObject({ details: {
            failure: { code: failure }, rollbackFailureCode,
        } });
        expect(outcome).not.toHaveProperty('details.cleanupFailure');
    }
    expect(JSON.stringify(outcome)).not.toContain('private-native-error-sentinel');
    if ('serverCancellation' in scenario) {
        expect(receipt.deployment.state).toBe(state);
        expect(phases.filter(phase => phase === 'activate')).toHaveLength(scenario.serverCancellation === 'activate' ? 1 : 0);
        expect(receipt.content.machineResults).toEqual([]);
        expect(link.activeDeploymentId).toBe('uniform');
        if (scenario.serverCancellation === 'initial') {
            expect(phases).toEqual([]);
            expect(receipt.deployment.revision).toBe(6);
        }
    }
    // A migration that failed left the serving version running: only restored data still needs a rollback.
    expect(recoveryRequests).toEqual(recoverData || migrationPolicy === 'rollbackCodeOnly' && !('migrationFailed' in scenario) ? [{ actionId: 'deployments.rollback', input: {
        serverId: request.input.serverId, environmentId, deploymentId: uniform.deployment.id,
        requestKey: `rollout.recovery:${receipt.deployment.id}`, ...(recoverData ? { restoreBackupId: snapshotId } : {}),
    } }] : []);
    expect(phases.filter(phase => phase === 'restore')).toHaveLength(restores);
    expect(phases.filter(phase => phase === 'cleanup')).toHaveLength(baseline ? 0 : 1);
    expect(link.activeDeploymentId).toBe(baseline ? 'uniform' : undefined);
    expect(receipt.deployment.state).toBe(state);
    if ('serverCancellation' in scenario && state === 'cancelled') {
        expect(receipt.content.failure).toMatchObject({ code: 'cancelled' });
        if (scenario.serverCancellation === 'build') expect(receipt.content.steps.map(({ id, state }) => [id, state]))
            .toEqual([['build', 'cancelled'], ['create', 'pending']]);
        // The same reviewed receipt can be read again after reopening. Its
        // settled result must neither stage new work nor change its revision.
        const terminal = structuredClone(receipt);
        await expect(runRollout(request)).resolves.toMatchObject({ ok: true, state: 'cancelled' });
        expect(receipt).toEqual(terminal);
    } else if ('serverCancellation' in scenario) expect(receipt.content.failure).toBeUndefined();
    else {
        expect(receipt.content.failure).toMatchObject({ code: failure });
        if ('thrownFailure' in scenario && scenario.thrownFailure === 'invalid output kind') {
            expect(receipt.content.failure).toMatchObject({ phase: 'activate', validation: {
                source: 'deployment.failure', issues: [{ path: ['kind'], code: 'invalid_union' }],
            } });
        }
        expect(JSON.stringify(receipt.content.failure)).not.toContain('private-native-error-sentinel');
    }
    if (localFolder) expect(publishRetainedFolderSnapshot).toHaveBeenCalledTimes(missingCopy ? 1 : 0);
    expect(receipt.content.ownServer?.rollbackTarget).toEqual('serverCancellation' in scenario && scenario.serverCancellation === 'initial' ? undefined : baseline
        ? { deploymentId: uniform.deployment.id, revision: localFolder ? expect.objectContaining({ kind: 'folder' }) : { kind: 'repository', sha: 'a'.repeat(40) } } : null);
    if (editBindings) expect([...runningVersions.values()]).toEqual(link.machines.map(() => 'uniform'));
});

function createSettlementNoticeHttpBoundary(serverHttpBaseUrl: string) {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`, encryption: null };
    // Home persistence is the boundary; receipt admission, C1 encoding/writes
    // and Inbox projection stay real in this producer-to-consumer journey.
    const notices = new Map<string, Record<string, unknown>>();
    const writeJournal: Array<{ id: string; header: unknown }> = [];
    let writes = 0;
    const boundary: { beforeArtifactRead?: () => void } = {};
    vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
        if (new URL(url).pathname === '/v1/artifacts') return { status: 200, data: artifactListResponse(url, [...notices.values()]) };
        const before = boundary.beforeArtifactRead;
        delete boundary.beforeArtifactRead;
        before?.();
        const id = new URL(url).pathname.split('/').at(-1)!;
        return { status: notices.has(id) ? 200 : 404, data: notices.get(id) ?? {} };
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, wire) => {
        const mutation = readCarrierMutation(wire);
        const id = typeof mutation.id === 'string' ? mutation.id : new URL(url).pathname.split('/').at(-1)!;
        const previous = notices.get(id);
        // Match artifactMutationHttpResponse: owner create is idempotent;
        // update conflicts return the existing bytes at HTTP 200. Each content
        // field advances only when present, retaining its provenance pairing.
        if (typeof mutation.id === 'string') {
            if (previous) return { status: 200, data: previous };
        } else {
            if (!previous) return { status: 404, data: { error: 'Artifact not found' } };
            if (mutation.header !== undefined && mutation.expectedHeaderVersion === undefined
                || mutation.body !== undefined && mutation.expectedBodyVersion === undefined) return { status: 400, data: { error: 'Invalid parameters' } };
            if (mutation.expectedHeaderVersion !== undefined && mutation.expectedHeaderVersion !== previous.headerVersion
                || mutation.body !== undefined && mutation.expectedBodyVersion !== previous.bodyVersion) {
                return { status: 200, data: { success: false, error: 'version-mismatch',
                    ...(mutation.header !== undefined || mutation.kind !== undefined
                        ? { currentHeaderVersion: previous.headerVersion, currentHeader: previous.header } : {}),
                    ...(mutation.body !== undefined ? { currentBodyVersion: previous.bodyVersion, currentBody: previous.body } : {}) } };
            }
        }
        const headerVersion = previous ? Number(previous.headerVersion) + Number(mutation.header !== undefined) : 1;
        const bodyVersion = previous ? Number(previous.bodyVersion) + Number(mutation.body !== undefined) : 1;
        notices.set(id, { ...previous, ...mutation, id, ownerAccountId: 'account-owner', access: 'owner', publicAudience: 'none',
            encryptionMode: 'plain', headerVersion, bodyVersion, seq: 1, createdAt: 1, updatedAt: headerVersion });
        writes++;
        writeJournal.push({ id, header: typeof mutation.header === 'string' ? decodePlainArtifactStoredContent(mutation.header) : null });
        return { status: 200, data: typeof mutation.id === 'string' ? notices.get(id)! : { success: true,
            ...(mutation.header !== undefined ? { headerVersion } : {}), ...(mutation.body !== undefined ? { bodyVersion } : {}) } };
    });
    const store = createCredentialedAccountArtifactStore(credentials);
    const readArtifacts = () => runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => Promise.all([...notices.keys()].map(async id => {
            const artifact = await store.read(id);
            return { artifact, notice: artifact ? readAccountNoticeArtifactV1(artifact) : null };
        })));
    return { credentials, notices, boundary, readArtifacts, writeJournal, writes: () => writes, async read(environmentId: string, targetLinkId: string) {
        const observed = await readArtifacts();
        // Native service health and Environment settlement are distinct C1
        // identities. Count the exact settlement condition, not every Artifact
        // captured by the shared Home persistence boundary.
        const settlements = observed.filter(({ notice }) => notice?.source.kind === 'host' && notice.source.topic === 'service_health'
            && notice.source.subject.kind === 'environment' && notice.source.subject.environmentId === environmentId
            && notice.source.subject.targetLinkId === targetLinkId && notice.source.subject.condition === 'deployment_failed');
        expect(settlements).toHaveLength(1);
        const { artifact, notice } = settlements[0];
        if (!artifact) throw new Error('The settled deployment must publish its C1 notice');
        if (!notice) throw new Error('The canonical C1 reader must accept the producer notice');
        return { artifact, notice, item: projectAccountNoticeInboxItemV1({ artifactId: artifact.artifactId, header: notice,
            serverId: 'home', createdAt: artifact.createdAt, pageRoute: `/inbox/${artifact.artifactId}` }) };
    } };
}

it.for(['ordered mixed-fleet compensation', 'mid-rollout bindings edit', 'retired secret on an unchanged Machine', 'retained rollback without build',
    'plain value edit on one Machine', 'plain value edit on two Machines',
    'reference edit on one Machine', 'reference edit on two Machines',
    'secret replacement on one Machine', 'secret replacement on two Machines',
    'secret removal on one Machine', 'secret removal on two Machines',
    'activation failure diagnostic', 'activation failure diagnostic with cleanup', 'preactivation failure fleet', 'unverified incumbent joining',
    'unhealthy first deploy on a receiving Machine', 'unhealthy first deploy on the local Machine',
    'unhealthy first deploy with a native removal refusal',
    'manual recovery after an earlier rollback', 'manual recovery with one kept release',
    'manual recovery without an earlier rollback', 'replacement route refusal', 'one of two Machines cut over before Home lost contact',
    'a failed loopback bind and Deploy again', 'a failed loopback bind and Deploy again with an anonymous volume',
    'a second Machine failing its port bind before rollback',
    'a running container without its published port', 'published port on an internal network'] as const)(
    'restores native members to U after %s', { timeout: 300_000 }, async (scenario, testContext) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-own-server-rollout-'));
    const mounted = await createAdmittedPluginRuntimeFixture({ happyHomeDir: configuration.happyHomeDir,
        controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
    const originalHome = Object.getOwnPropertyDescriptor(configuration, 'happyHomeDir')!;
    const activationFailure = scenario.startsWith('activation failure diagnostic');
    const unhealthyFirstDeploy = scenario.startsWith('unhealthy first deploy');
    const localFirstDeploy = scenario === 'unhealthy first deploy on the local Machine';
    const cleanupRefused = scenario === 'unhealthy first deploy with a native removal refusal';
    const unverified = scenario === 'unverified incumbent joining';
    const manualRecovery = scenario.startsWith('manual recovery');
    const replacementMove = scenario === 'replacement route refusal';
    const interruptedHome = scenario === 'one of two Machines cut over before Home lost contact';
    const retryAnonymous = scenario === 'a failed loopback bind and Deploy again with an anonymous volume';
    const splitRollback = scenario === 'a second Machine failing its port bind before rollback';
    const retryPortBind = retryAnonymous || scenario === 'a failed loopback bind and Deploy again' || splitRollback;
    const unboundPort = scenario === 'a running container without its published port';
    const internalPort = scenario === 'published port on an internal network';
    const withoutEarlierRollback = scenario === 'manual recovery without an earlier rollback';
    const preactivationFailure = scenario === 'preactivation failure fleet';
    const bindingEdit = scenario.startsWith('plain value edit') || scenario.startsWith('reference edit')
        || scenario.startsWith('secret replacement') || scenario.startsWith('secret removal');
    const machineIds = preactivationFailure || interruptedHome || (retryPortBind && !retryAnonymous) || unboundPort || internalPort || scenario.endsWith('on two Machines') ? ['machine-a', 'machine-b']
        : scenario === 'retained rollback without build' || retryAnonymous || manualRecovery || unverified || activationFailure || unhealthyFirstDeploy
            || scenario.endsWith('on one Machine') ? ['machine-a'] : ['machine-a', 'machine-b', 'machine-c'];
    let selectedMachine = machineIds[0];
    const tools = new Map<string, Awaited<ReturnType<typeof createOwnServerDockerBoundary>>>();
    const identities = new Map(machineIds.map(machineId => {
        const keys = nacl.sign.keyPair();
        return [machineId, { version: 1 as const, installationId: `installation-${machineId.at(-1)}`, createdAt: 1,
            publicKey: Buffer.from(keys.publicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') }];
    }));
    const environment = createDeploymentEnvironmentDetailV1();
    const plain = createDeploymentVariableBindingV1({ name: 'PLAIN_SETTING', phase: 'runtime', source: { kind: 'value', value: 'original-plain' } });
    const reference = createDeploymentVariableBindingV1({ name: 'REFERENCE_SETTING', phase: 'runtime',
        source: { kind: 'reference', environmentId: environment.environment.id, export: 'original', via: 'auto' } });
    const secret = createDeploymentSecretVariableBindingV1({ name: 'SECRET_SETTING', phase: 'runtime', resourceId: 'rollout-secret', resourceRevision: 1 });
    const retiredSecret = scenario === 'retired secret on an unchanged Machine';
    if (bindingEdit || retiredSecret) {
        environment.content.bindings = [plain, reference, secret];
        environment.content.ownServer = { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: [
            { key: 'original', service: 'app', containerPort: 8080, scheme: 'http', exposure: 'loopback' },
            { key: 'changed', service: 'app', containerPort: 8081, scheme: 'http', exposure: 'loopback' },
        ] };
    }
    if (manualRecovery || replacementMove) environment.content.ownServer = { rollout: 'recreate', autoRestorePreviousRelease: false };
    if (interruptedHome) environment.content.ownServer = { rollout: 'startFirst', autoRestorePreviousRelease: false };
    environment.content.retainPreviousDeployments = scenario === 'manual recovery with one kept release' ? 1
        : scenario === 'retained rollback without build' || manualRecovery || unverified || replacementMove || interruptedHome || splitRollback ? 2 : 0;
    environment.environment.protection = 'production';
    environment.environment.owner = { kind: 'team', teamId: 'shared-source-team' };
    const link = environment.targetLinks[0].targetLink;
    link.machines = replacementMove ? ['machine-a'] : [...machineIds];
    link.members = link.machines.map(machineId => ({ machineId, installationId: identities.get(machineId)!.installationId, state: 'active' }));
    delete link.activeDeploymentId;
    let publicRouteMachine = 'machine-a';
    const readPublicImage = () => tools.get(publicRouteMachine)!.readRunningImageConfig('app');
    const routeRefusal = 'saved_content_authorship_required';
    const receipts = new Map<string, { deployment: OwnServerDeploymentReceipt['deployment']; content: OwnServerDeploymentReceipt['content'] }>();
    const stages: string[] = [];
    const dispatchErrors: string[] = [];
    const activationFailures: unknown[] = [];
    const targets = new Map<string, OwnServerDeploymentTargetForHost>();
    const hosts = new Map<string, OwnServerDeploymentTargetHostInput>();
    const routedContainers = new Map<string, readonly string[]>();
    const saveCountsBeforeBuild = new Map<string, number>();
    const buildRequests: string[] = [];
    let remoteMachineTail = Promise.resolve();
    const noticeBoundary = createSettlementNoticeHttpBoundary('https://rollout-home.test');
    const { credentials, read: readSettlementNotice } = noticeBoundary;
    const onMachine = async <T>(machineId: string, run: () => Promise<T>) => {
        selectedMachine = machineId;
        vi.stubEnv('PATH', `${join(root, machineId, 'tools')}${delimiter}${process.env.PATH ?? ''}`);
        return await run();
    };
    // Concurrent receivers have separate OS state in production. Serialize the fixture's shared PATH and identity.
    const onRemoteMachine = <T>(machineId: string, run: () => Promise<T>) => {
        const completed = remoteMachineTail.then(() => onMachine(machineId, run));
        remoteMachineTail = completed.then(() => {}, () => {});
        return completed;
    };
    // Each machine is a separate OS in production. Substitute its filesystem,
    // identity and Home HTTP boundaries, retaining installed runtime acquisition,
    // source custody, P42, native lifecycle and the actual managed-service owner.
    Object.defineProperty(configuration, 'happyHomeDir', { configurable: true, get: () => join(root, selectedMachine) });
    const settings = await persistence.readSettings();
    const profile: ServerProfile = { id: 'home', name: 'Home', serverUrl: 'https://rollout-home.test',
        webappUrl: 'https://rollout-home.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1,
        homeConnectionDescriptorAuthority: 'exact',
        homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: 'srv_rollout_home',
            canonicalServerUrl: 'https://rollout-home.test', revision: 1,
            endpoints: [{ kind: 'https', url: 'https://rollout-home.test' }] }) };
    vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockResolvedValue({ ...settings, servers: { home: profile } });
    const environmentRoot = async (machineId: string) => {
        const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: join(root, machineId),
            serverId: 'home', environmentId: environment.environment.id });
        return join(identity.deploymentRoot, identity.environmentInstanceId);
    };
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(() => identities.get(selectedMachine) ?? null);
    vi.spyOn(axios, 'request').mockImplementation(async request => {
        if (request.url?.endsWith('/secret-launch-admission')) {
            if (!bindingEdit && !retiredSecret) return { status: 200, data: { ok: true, grants: [] } };
            const identity = identities.get(selectedMachine)!;
            const { xWingPublicKey } = await machineSecretGrantTestKeysForIdentity(identity);
            const machine = { v: 1 as const, machineId: selectedMachine, installationId: identity.installationId,
                environmentId: environment.environment.id };
            const grants = await Promise.all(environment.content.bindings.flatMap(binding => {
                if (binding.purpose !== 'variable') return [];
                const common = { issuer: machineSecretGrantTestIssuer, installationXWingPublicKey: xWingPublicKey };
                if (binding.source.kind === 'secret') return [sealMachineSecretGrant({ ...common,
                    subject: { ...machine, kind: 'secret', resourceId: 'rollout-secret', resourceRevision: binding.source.resourceRevision },
                    content: { kind: 'secret', value: binding.source.resourceRevision === 1 ? 'original-secret' : 'changed-secret' },
                })];
                const selector = { purpose: 'variable' as const, phase: binding.phase, grantRef: binding.grantRef! };
                return [sealMachineSecretGrant({ ...common, subject: { ...machine, kind: 'environmentValues', binding: selector },
                    content: { kind: 'environmentValues', binding: { ...selector, name: binding.name }, definition: binding.source },
                })];
            }));
            return { status: 200, data: { ok: true, grants } };
        }
        throw new Error(`Unexpected Home request: ${request.url}`);
    });
    try {
        for (const machineId of machineIds) {
            tools.set(machineId, await createOwnServerDockerBoundary(join(root, machineId, 'tools'), {
                engineId: `engine-${machineId}`, activationCommandFailure: scenario === 'activation failure diagnostic with cleanup'
                    ? 'afterCreate' : activationFailure,
                ...(retryPortBind && machineId === 'machine-a' ? { recreateContainerIds: true } : {}),
            }));
            const host: OwnServerDeploymentTargetHostInput = {
                credentials, serverId: 'home', serverHttpBaseUrl: 'https://rollout-home.test', machineId,
                ...(unverified ? { async enrollMemberRoutes() { return { ok: true as const, environmentId: environment.environment.id,
                    revision: environment.environment.revision, deploymentId: link.activeDeploymentId!, deploymentRevision: 1, state: 'running' as const }; } } : {}),
                ...(replacementMove ? { async enrollMemberRoutes(request: OwnServerDeploymentRequest) {
                    const candidate = receipts.get(request.receipt.deploymentId)!;
                    expect(candidate.content.machineResults).toEqual(link.members.map(member => expect.objectContaining({
                        machineId: member.machineId, installationId: member.installationId,
                        activation: 'succeeded', health: 'healthy', currentDeploymentId: candidate.deployment.id,
                    })));
                    if (candidate.deployment.id === 'refused-move') {
                        return { ok: false as const, errorCode: routeRefusal, error: routeRefusal,
                            effectAttempted: false, details: { savedContentKind: 'environment' } };
                    }
                    publicRouteMachine = link.members[0].machineId;
                    return { ...request.receipt, state: 'running' as const };
                } } : {}),
                ...(interruptedHome ? { async readStartFirstRoutes() {
                    return { async switch({ incumbent, candidate }) {
                        // Each computer's ingress is a separate external system.
                        const serving = incumbent?.services.flatMap(service => service.replicas.map(replica => replica.id));
                        const replacement = candidate.services.flatMap(service => service.replicas.map(replica => replica.id));
                        if (!serving) throw new Error('Expected the current route to have a serving generation');
                        expect(serving).toEqual(routedContainers.get(machineId));
                        const running = await tools.get(machineId)!.readContainerIds();
                        expect(running).toEqual(expect.arrayContaining([...serving, ...replacement]));
                        routedContainers.set(machineId, replacement);
                        return { kind: 'switched' as const };
                    } };
                } } satisfies Pick<OwnServerDeploymentTargetHostInput, 'readStartFirstRoutes'> : {}),
                async readEnvironment() { return structuredClone(environment); },
                async readRetentionHeaders({ deploymentId }) {
                    return structuredClone({ environment: environment.environment, deployment: receipts.get(deploymentId)!.deployment, link });
                },
                async readReceipt({ deploymentId }) {
                    const receipt = receipts.get(deploymentId);
                    if (!receipt) throw Object.assign(new Error('deployment_unavailable'), { code: 'deployment_unavailable' });
                    return structuredClone(receipt);
                },
                // Persistence/transport boundaries alone are substituted. This
                // test does not claim P40's server pointer/CAS integration proof.
                async writeTransition(input) {
                    const current = receipts.get(input.deploymentId)!;
                    if (current.deployment.revision !== input.expectedRevision) return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
                    if (input.content.ownServer?.sources?.some(source => source.role === 'build')
                        && !current.content.ownServer?.sources?.some(source => source.role === 'build')) {
                        // Native archive production may only start after the
                        // admitted build tree's manifest custody is published.
                        expect((await tools.get(machineId)!.readInvocations()).filter(command => command.args[0] === 'save')).toHaveLength(
                            saveCountsBeforeBuild.get(input.deploymentId)!);
                    }
                    current.content = DeploymentOwnServerContentV1Schema.parse(input.content);
                    current.deployment = { ...current.deployment, revision: current.deployment.revision + 1, state: input.state,
                        ...(manualRecovery && input.state === 'running' ? { startedAtMs: current.deployment.requestedAtMs } : {}),
                        ...(manualRecovery && (input.state === 'succeeded' || input.state === 'failed')
                            ? { settledAtMs: current.deployment.requestedAtMs } : {}) };
                    // The real signed settlement transaction advances this
                    // pointer before acknowledging authoritative success.
                    if (input.state === 'succeeded' || input.state === 'running_unverified') {
                        link.activeDeploymentId = current.deployment.id;
                        link.revision++;
                        if (replacementMove) {
                            link.members = link.members.map(member => ({ ...member, state: 'active' }));
                        }
                    }
                    return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                        deploymentId: current.deployment.id, deploymentRevision: current.deployment.revision, state: input.state };
                },
                runtime: createOwnServerDeploymentRuntimeForHost({ credentials, serverId: 'home', serverHttpBaseUrl: 'https://rollout-home.test', machineId,
                    resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                    async acquirePluginRuntimeRegistryLease() { return mounted.controller.tryAcquireRuntimeRegistry()!; } }),
                async *readBuildHistory(request) {
                    if (!manualRecovery) {
                        for (const value of [...receipts.values()].reverse()) yield structuredClone(value);
                        return;
                    }
                    const read = (deploymentId: string) => host.readReceipt({ ...request, deploymentId });
                    yield* readOwnServerDeploymentReceiptHistoryForHost({ ...request,
                        async readPage() {
                            return { ok: true, items: [...receipts.values()].map(row => row.deployment)
                                .filter(row => row.requestedAtMs >= (request.requestedAt?.requestedAtFromMs ?? 0)
                                    && row.requestedAtMs < (request.requestedAt?.requestedAtToMs ?? Infinity))
                                .sort((left, right) => right.requestedAtMs - left.requestedAtMs), nextCursor: null };
                        },
                        readCurrent: read, open: header => read(header.id),
                    });
                },
                ...(manualRecovery || replacementMove || interruptedHome || splitRollback ? {
                    async readMemberVersions({ confirmedServingOnly }) {
                        const versions = deriveDeploymentMemberVersionsV1(link, [...receipts.values()],
                            environment.targetLinks.map(item => item.targetLink));
                        return link.members.map(({ machineId, installationId }) => {
                            const version = versions[machineId];
                            return { machineId, installationId, activation: 'pending' as const, health: 'unknown' as const, steps: [],
                                currentDeploymentId: confirmedServingOnly && version?.uncertain ? undefined : version?.deploymentId ?? undefined };
                        });
                    },
                } : {}),
                async dispatchBuild(request) {
                    buildRequests.push(request.receipt.deploymentId);
                    const buildMachineId = environment.environment.buildMachineId;
                    if (!buildMachineId) throw new Error('Expected a build Machine in the rollout fixture');
                    saveCountsBeforeBuild.set(request.receipt.deploymentId, (await tools.get(buildMachineId)!.readInvocations())
                        .filter(command => command.args[0] === 'save').length);
                    const built = await onMachine(buildMachineId,
                        () => buildOwnServerDeploymentReceipt(hosts.get(buildMachineId)!, request));
                    if (!built.ok) dispatchErrors.push(`build:${built.errorCode}`);
                    return built;
                },
                async reviewMember(input) {
                    return onRemoteMachine(input.machineId, () => targets.get(input.machineId)!.reviewMember(input));
                },
                async dispatchRetention(input) {
                    const result = await onRemoteMachine(input.machineId, () => targets.get(input.machineId)!.retain(input));
                    if (!result.ok) dispatchErrors.push(`retention:${input.machineId}:${result.errorCode}`);
                    return result;
                },
                async dispatchMember(input) {
                    stages.push(`${input.phase}:${input.machineId}:start`);
                    if (interruptedHome && input.phase === 'activate' && input.machineId === 'machine-b'
                        && input.request.receipt.deploymentId === 'interrupted') {
                        return { ok: false as const, errorCode: 'machine_carrier_unavailable', error: 'machine_carrier_unavailable' };
                    }
                    if (preactivationFailure && input.phase === 'activate') {
                        // Fault only the admitted receiving hop, after fleet preflight/build.
                        const releases = join(await environmentRoot(machineId), 'releases');
                        const outside = join(root, 'outside');
                        await mkdir(releases, { recursive: true });
                        await mkdir(outside, { recursive: true });
                        await rm(join(releases, input.request.receipt.deploymentId), { recursive: true, force: true });
                        await symlink(outside, join(releases, input.request.receipt.deploymentId), 'dir');
                    }
                    const result = await onRemoteMachine(input.machineId, () => targets.get(input.machineId)!.executeMember(input));
                    if (activationFailure && input.phase === 'activate' && !result.ok) activationFailures.push(result);
                    if (input.request.receipt.deploymentId === 'bindings-edited' && input.phase === 'activate'
                        && input.machineId === 'machine-b' && !result.ok && result.errorCode === 'native_failed') {
                        // An independent manager edits the Environment after
                        // A has cut over and B has failed. Compensation still
                        // has to reach the real receiving member and restore U.
                        environment.content.bindings = [createDeploymentVariableBindingV1({
                            name: 'UNRELATED_EDIT', phase: 'runtime', source: { kind: 'value', value: 'changed' } })];
                        environment.environment.revision++;
                    }
                    if (input.phase === 'activate' && input.request.receipt.deploymentId === 'v3' && input.machineId === 'machine-a') {
                        // A's local success is not Environment settlement. B
                        // can still fail and need the last uniform source.
                        expect(await readFile(join(await environmentRoot('machine-a'),
                            'releases', 'v1', 'compose.yaml'), 'utf8')).toContain('v1');
                    }
                    if (retiredSecret && input.request.receipt.deploymentId === 'v2' && input.phase === 'activate'
                        && input.machineId === 'machine-b' && !result.ok && result.errorCode === 'native_failed') {
                        environment.content.bindings = [plain, reference];
                        environment.environment.revision++;
                    }
                    if (!result.ok) dispatchErrors.push(`${input.phase}:${input.machineId}:${result.errorCode}`);
                    stages.push(`${input.phase}:${input.machineId}:end`);
                    return unhealthyFirstDeploy ? readDeploymentChildResult(JSON.parse(JSON.stringify(result))) : result;
                },
            };
            hosts.set(machineId, host);
            const { dispatchMember: _dispatchMember, ...directHost } = host;
            targets.set(machineId, createOwnServerDeploymentTargetForHost(localFirstDeploy ? directHost : host));
        }
        let sourceRevision = 0;
        let requestedAtMs = 1000;
        const candidate = async (version: string, onFailure: 'rollbackAll' | 'keepPartial',
            previous?: OwnServerDeploymentReceipt, retryOf?: OwnServerDeploymentReceipt) => {
            const sourceVersion = retryOf?.deployment.id ?? version;
            const images = await Promise.all(machineIds.map(machineId => tools.get(machineId)!.registerImage('app', sourceVersion,
                retryAnonymous ? { volumes: ['/data'] } : undefined)));
            const document = JSON.stringify({ services: { app: { image: images[0].registryReference, environment: { VERSION: sourceVersion,
                ...(bindingEdit || retiredSecret ? { PLAIN_SETTING: '${PLAIN_SETTING}', REFERENCE_SETTING: '${REFERENCE_SETTING}', SECRET_SETTING: '${SECRET_SETTING:-unset}' } : {}) },
                ...((retryPortBind || unboundPort || internalPort) && sourceVersion === 'port-v2'
                    ? { ports: [{ target: 80, published: '47611', host_ip: '127.0.0.1', protocol: 'tcp' }],
                        healthcheck: { disable: true } } : {}),
                ...(unverified ? { healthcheck: { disable: true } }
                    : interruptedHome ? { healthcheck: { test: ['CMD', 'true'] } } : {}) } },
                ...(internalPort ? { networks: { default: { internal: true } } } : {}) });
            const sourceIntent = { kind: 'stored' as const, document, contentRevision: ++sourceRevision,
                composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}`, services: ['app'], profiles: [] };
            environment.content.definition = sourceIntent;
            const receipt = createDeploymentReceiptDetailV1();
            receipt.deployment = { ...receipt.deployment, id: version, requestKey: version, state: 'queued', actionOperationId: `operation-${version}`,
                ...(manualRecovery || replacementMove || interruptedHome || retryPortBind || unboundPort || internalPort ? { requestedAtMs: ++requestedAtMs, predecessorDeploymentId: link.activeDeploymentId,
                    startedAtMs: undefined, settledAtMs: undefined } : {}),
                ...(replacementMove ? { targetLinkId: link.id } : {}),
                acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: identities.get('machine-a')!.installationId },
                    builder: { machineId: 'machine-a', installationId: identities.get('machine-a')!.installationId } } };
            receipt.content = { sourceIntent, machines: [...link.machines], buildMachineId: 'machine-a', onFailure,
                images: [images[0]], machineResults: previous?.content.machineResults ?? [], steps: [] };
            receipts.set(version, receipt);
            const request: OwnServerDeploymentRequest = { actionId: 'deployments.deploy',
                ...(retryOf ? { retryDeploymentId: retryOf.deployment.id } : {}),
                input: { serverId: 'home', environmentId: environment.environment.id, expectedRevision: environment.environment.revision,
                    targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: version,
                    contentArtifactId: receipt.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
                receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: version, deploymentRevision: receipt.deployment.revision, state: 'queued' },
                context: { signal: testContext.signal,
                    operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } } };
            const review = await onMachine('machine-a', () => targets.get('machine-a')!.review({ ...request, content: receipt.content }));
            expect(review.inputBasis.servicePlatforms).toEqual([{ service: 'app', platform: 'linux/amd64' }]);
            expect(review.inputBasis.runtimeProjections?.map(projection => projection.servicePlatforms)).toEqual(
                link.machines.map(() => [{ service: 'app', platform: 'linux/amd64' }]));
            receipt.content.ownServer = { approvedInputBasis: review.inputBasis };
            return { receipt, request, image: images[0], review };
        };
        if (retryPortBind || unboundPort || internalPort) {
            const deploy = (request: OwnServerDeploymentRequest) =>
                onMachine('machine-a', () => targets.get('machine-a')!.execute(request));
            const initial = await candidate('port-v1', 'keepPartial');
            expect(await deploy(initial.request)).toMatchObject({ ok: true, state: 'succeeded' });
            const a = tools.get('machine-a')!;
            const b = tools.get('machine-b')!;
            const next = await candidate('port-v2', 'keepPartial', initial.receipt);
            if (internalPort) {
                const result = await deploy(next.request);
                expect(result).toMatchObject({ ok: true, state: 'running_unverified' });
                for (const docker of [a, b]) {
                    const [container] = await docker.readContainerIds();
                    expect(await docker.readEffectivePorts(container!)).toEqual({ '80/tcp': null });
                    expect(await docker.readRunningImageConfig('app')).toBe(next.image.configDigest);
                }
                return;
            }
            await (splitRollback ? b : a).setActivationPortFault(retryPortBind ? 'occupied' : 'unbound');
            const failure = await deploy(next.request);
            expect(failure, JSON.stringify({ failure, dispatchErrors })).toMatchObject({ ok: false, errorCode: 'native_failed' });
            expect(next.receipt.content.failure).toMatchObject({ phase: 'activate',
                ...(retryPortBind ? { effectAttempted: true, failureCause: { errorCode: 'deployment_port_in_use' } } : {}) });
            if (splitRollback) {
                expect(link.activeDeploymentId).toBe(initial.receipt.deployment.id);
                expect(await a.readRunningImageConfig('app')).toBe(next.image.configDigest);
                expect(next.receipt.content.machineResults.find(row => row.machineId === 'machine-b'))
                    .toMatchObject({ activation: 'failed' });
                const rollback = createDeploymentReceiptDetailV1();
                rollback.deployment = { ...next.receipt.deployment, id: 'port-rollback', operation: 'rollback',
                    rollbackOfDeploymentId: initial.receipt.deployment.id, requestKey: 'port-rollback',
                    actionOperationId: 'operation-port-rollback', state: 'queued', revision: 1,
                    requestedAtMs: ++requestedAtMs, predecessorDeploymentId: link.activeDeploymentId,
                    startedAtMs: undefined, settledAtMs: undefined };
                const prepared = await prepareRollbackForHost({ input: { serverId: 'home', environmentId: environment.environment.id,
                    deploymentId: initial.receipt.deployment.id, requestKey: rollback.deployment.requestKey }, context: {} }, {
                    ...hosts.get('machine-a')!, async createCandidate(_environment, content) {
                        rollback.content = DeploymentOwnServerContentV1Schema.parse(content);
                        return { contentArtifactId: rollback.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 };
                    },
                });
                receipts.set(rollback.deployment.id, rollback);
                const request: OwnServerDeploymentRequest = { actionId: 'deployments.rollback', input: prepared.input,
                    receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                        deploymentId: rollback.deployment.id, deploymentRevision: 1, state: 'queued' },
                    context: { signal: testContext.signal, operationAcceptance: { operationId: rollback.deployment.actionOperationId, accept() {} } } };
                const review = await onMachine('machine-a', () => targets.get('machine-a')!.review({
                    ...request, content: rollback.content, environment: prepared.environment,
                    retainedRollbackReceipt: { ...prepared.retained, content: DeploymentOwnServerContentV1Schema.parse(prepared.retained.content) },
                }));
                const effect = DeploymentReviewV1Schema.parse(review.reviewedEffect);
                expect(effect.runtimeMachines?.map(member => member.machineId)).toEqual(machineIds);
                expect(effect).not.toHaveProperty('replaces');
                for (const member of effect.runtimeMachines ?? []) expect(member.review).not.toHaveProperty('replaces');
                rollback.content.ownServer = { approvedInputBasis: review.inputBasis };
                await b.setActivationPortFault(null);
                expect(await deploy(request)).toMatchObject({ ok: true, state: 'succeeded' });
                for (const docker of [a, b]) expect(await docker.readRunningImageConfig('app')).toBe(initial.image.configDigest);
                return;
            }
            if (b) expect(await b.readRunningImageConfig('app')).toBe(initial.image.configDigest);
            if (unboundPort) return;

            const failedIds = await a.readContainerIds();
            expect(failedIds).toHaveLength(1);
            expect(await a.readEffectivePorts(failedIds[0]!)).toEqual({});
            const failedVolume = await a.readMountedVolume(failedIds[0]!, '/data');
            if (retryAnonymous) expect(failedVolume).toBeTruthy();
            await a.setActivationPortFault(null);
            const again = await candidate('port-v2-again', 'keepPartial', initial.receipt, next.receipt);
            const result = await deploy(again.request);
            expect(result, JSON.stringify({ result, dispatchErrors })).toMatchObject({ ok: true, state: 'running_unverified' });
            const activeIds = await a.readContainerIds();
            expect(activeIds).toHaveLength(1);
            expect(activeIds).not.toEqual(failedIds);
            expect(await a.readMountedVolume(activeIds[0]!, '/data')).toBe(failedVolume);
            expect(await a.readEffectivePorts(activeIds[0]!)).toEqual({
                '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '47611' }],
            });
            expect(await a.readRunningImageConfig('app')).toBe(next.image.configDigest);
            if (b) expect(await b.readRunningImageConfig('app')).toBe(next.image.configDigest);
            return;
        }
        if (replacementMove) {
            const deploy = (request: OwnServerDeploymentRequest) =>
                onMachine('machine-a', () => targets.get('machine-a')!.execute(request));
            const incumbent = await candidate('move-incumbent', 'rollbackAll');
            expect(await deploy(incumbent.request)).toMatchObject({ ok: true, state: 'succeeded' });
            expect(await readPublicImage()).toBe(incumbent.image.configDigest);

            const predecessor = structuredClone(environment.targetLinks[0]);
            environment.targetLinks.push(predecessor);
            link.predecessorTargetLinkId = predecessor.targetLink.id;
            link.id = 'move-destination';
            link.revision = 1;
            link.machines = ['machine-b', 'machine-c'];
            link.members = link.machines.map(machineId => ({
                machineId, installationId: identities.get(machineId)!.installationId, state: 'joining',
            }));
            environment.environment.runtimeTargetLinkId = link.id;
            environment.environment.revision++;

            const failed = await candidate('refused-move', 'rollbackAll');
            expect(await deploy(failed.request)).toMatchObject({ ok: false, errorCode: routeRefusal,
                details: { failure: { code: routeRefusal, phase: 'activate' } } });
            const reopened = await hosts.get('machine-a')!.readReceipt({
                environmentId: environment.environment.id, deploymentId: failed.receipt.deployment.id, context: {},
            });
            expect(reopened.deployment.state).toBe('failed');
            expect(reopened.content.failure).toMatchObject({ code: routeRefusal, phase: 'activate' });
            expect(link.activeDeploymentId).toBe(incumbent.receipt.deployment.id);
            expect(await tools.get('machine-a')!.readRunningImageConfig('app')).toBe(incumbent.image.configDigest);
            expect(await readPublicImage()).toBe(incumbent.image.configDigest);

            const facts = projectDeploymentReceiptFactsV1(reopened, { receipt: reopened.deployment,
                items: [reopened, incumbent.receipt].map(row => projectOpenedDeploymentHistoryEntryV1(row, environment.content.name)),
                complete: true, runtime: link, targetLinks: [link, predecessor.targetLink],
                retainPreviousDeployments: environment.content.retainPreviousDeployments });
            for (const machineId of link.machines) {
                expect.soft(await tools.get(machineId)!.readRunningImageConfig('app')).toBe(incumbent.image.configDigest);
                expect.soft(reopened.content.machineResults.find(row => row.machineId === machineId)).toMatchObject({
                    currentDeploymentId: incumbent.receipt.deployment.id, restoration: 'succeeded', health: 'healthy',
                });
                expect.soft(facts.servingMembers?.[machineId]).toMatchObject({
                    version: { deploymentId: incumbent.receipt.deployment.id }, health: 'healthy',
                });
            }
            expect.soft(facts.servingVersion?.deploymentId).toBe(incumbent.receipt.deployment.id);
            expect.soft(facts.retainedRollbackTarget).toBeNull();

            const next = await candidate('move-again', 'rollbackAll');
            expect(await deploy(next.request)).toMatchObject({ ok: true, state: 'succeeded' });
            expect(link.activeDeploymentId).toBe(next.receipt.deployment.id);
            expect(await readPublicImage()).toBe(next.image.configDigest);
            for (const machineId of link.machines) {
                expect(await tools.get(machineId)!.readRunningImageConfig('app')).toBe(next.image.configDigest);
            }
            return;
        }
        if (interruptedHome) {
            const deploy = (request: OwnServerDeploymentRequest) =>
                onMachine('machine-a', () => targets.get('machine-a')!.execute(request));
            const initial = await candidate('initial', 'keepPartial');
            expect(await deploy(initial.request)).toMatchObject({ ok: true, state: 'succeeded' });
            for (const id of machineIds) routedContainers.set(id, await tools.get(id)!.readContainerIds());

            const interrupted = await candidate('interrupted', 'keepPartial');
            const lost = await deploy(interrupted.request);
            expect(interrupted.receipt.content.failure, JSON.stringify({ lost, dispatchErrors }))
                .toMatchObject({ code: 'machine_carrier_unavailable', phase: 'activate' });
            expect(interrupted.receipt.deployment.state).toBe('failed');
            expect(await tools.get('machine-a')!.readRunningImageConfig('app')).toBe(interrupted.image.configDigest);
            expect(await tools.get('machine-b')!.readRunningImageConfig('app')).toBe(initial.image.configDigest);
            expect(link.activeDeploymentId).toBe(initial.receipt.deployment.id);

            const next = await candidate('after-interruption', 'keepPartial');
            const result = await deploy(next.request);
            expect(result, JSON.stringify({ result, failure: next.receipt.content.failure, dispatchErrors }))
                .toMatchObject({ ok: true, state: 'succeeded' });
            expect(link.activeDeploymentId).toBe(next.receipt.deployment.id);
            for (const id of machineIds) {
                expect(await tools.get(id)!.readRunningImageConfig('app')).toBe(next.image.configDigest);
                expect(await tools.get(id)!.readContainerIds()).toEqual(routedContainers.get(id));
            }
            return;
        }
        if (preactivationFailure) {
            const failed = await candidate('unmaterialized', 'rollbackAll');
            await onMachine('machine-a', () => targets.get('machine-a')!.execute(failed.request));
            expect(stages, JSON.stringify({ failure: failed.receipt.content.failure, dispatchErrors })).toContain('activate:machine-a:start');
            expect(failed.receipt.deployment.state).toBe('failed');
            expect(failed.receipt.content.machineResults).toContainEqual(expect.objectContaining({
                machineId: 'machine-a', activation: 'failed', steps: expect.arrayContaining([
                    expect.objectContaining({ id: 'own-server-candidate-cleanup', state: 'succeeded' }),
                ]),
            }));
            expect(stages).not.toContain('activate:machine-b:start');
            expect(await tools.get('machine-a')!.readContainerIds()).toEqual([]);
            expect(failed.receipt.content.failure).toMatchObject({ phase: 'activate' });
            expect((await tools.get('machine-a')!.readInvocations()).some(command =>
                command.args.includes('up') || command.args.includes('rm'))).toBe(false);
            return;
        }
        if (unhealthyFirstDeploy) {
            const failed = await candidate('unhealthy-candidate', 'rollbackAll');
            const docker = tools.get('machine-a')!;
            await docker.failImageHealth(failed.image.configDigest);
            if (cleanupRefused) await writeFile(join(root, 'machine-a', 'tools', 'refuse-container-removal'), '');
            const outcome = await onMachine('machine-a', () => targets.get('machine-a')!.execute(failed.request));
            const failure = { code: 'native_failed', phase: 'activate', effectAttempted: true,
                failureCause: { phase: 'deployment.native.compose.deployment_health_check_failed',
                    errorClass: 'Error', errorCode: 'deployment_health_check_failed', httpStatus: null } };
            const candidateDirectory = join(await environmentRoot('machine-a'), 'releases', failed.receipt.deployment.id);
            expect(failed.receipt.deployment.state).toBe('failed');
            expect(link.activeDeploymentId).toBeUndefined();
            expect(failed.receipt.content.failure).toMatchObject(failure);
            const opened = await readSettlementNotice(environment.environment.id, link.id);
            expect(opened.notice.recoveryChoices?.some(choice => choice.actionId === 'deployments.rollback') ?? false).toBe(false);
            expect.soft(outcome).toMatchObject({ ok: false, errorCode: 'native_failed', details: { failure,
                ...(cleanupRefused ? { cleanupFailure: { phase: 'cleanup', failureCause: {
                    errorCode: 'native_service_control_unconfirmed',
                } } } : {}),
            } });
            expect.soft(failed.receipt.content.machineResults[0]?.steps).toContainEqual(expect.objectContaining({
                id: 'own-server-candidate-cleanup', state: cleanupRefused ? 'failed' : 'succeeded',
            }));
            if (cleanupRefused) {
                expect(failed.receipt.content.ownServer?.stageLogs).toContainEqual(expect.objectContaining({
                    machineId: 'machine-a',
                }));
                expect(failed.receipt.content.ownServer?.stageLogs?.every(log => log.excerpt === undefined)).toBe(true);
                expect(JSON.stringify(failed.receipt.content.ownServer?.stageLogs)).not.toContain('native_service_control_unconfirmed');
                const { deploymentRoot } = await resolveOwnServerDeploymentIdentityForHost({
                    happierHomeDir: join(root, 'machine-a'), serverId: 'home', environmentId: environment.environment.id,
                });
                expect(await readOwnServerDeploymentStageLogs({ deploymentRoot, serverId: profile.homeConnectionDescriptor!.homeServerIdentityId,
                    machineId: 'machine-a', installationId: identities.get('machine-a')!.installationId,
                }, failed.receipt)).toMatchObject({
                    kind: 'page', page: { text: expect.stringContaining('native_service_control_unconfirmed') },
                });
                expect(await docker.readContainerIds()).toHaveLength(1);
                expect((await stat(candidateDirectory)).isDirectory()).toBe(true);
            } else {
                expect.soft(await docker.readContainerIds()).toEqual([]);
                await expect(stat(candidateDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
                const { deploymentRoot, environmentInstanceId } = await resolveOwnServerDeploymentIdentityForHost({
                    happierHomeDir: join(root, 'machine-a'), serverId: 'home', environmentId: environment.environment.id,
                });
                const abandoned = resolveNativeComposeDeploymentImageReferences({ environmentInstanceId,
                    deploymentId: failed.receipt.deployment.id, image: failed.image });
                const invocations = await docker.readInvocations();
                for (const reference of [abandoned.ownedTag, abandoned.activationRef]) {
                    expect(invocations.some(({ args }) => args[0] === 'image' && args[1] === 'tag' && args.at(-1) === reference)).toBe(true);
                    expect.soft(await docker.readPruneReference(reference)).toBeNull();
                }
                expect(await readOwnServerDeploymentStageLogs({ deploymentRoot, serverId: profile.homeConnectionDescriptor!.homeServerIdentityId,
                    machineId: 'machine-a', installationId: identities.get('machine-a')!.installationId,
                }, failed.receipt, { ref: 'activate' })).toMatchObject({
                    kind: 'page', page: { text: expect.stringContaining('container candidate is unhealthy') },
                });
            }
            return;
        }
        if (activationFailure) {
            const failed = await candidate('missing-entrypoint', 'rollbackAll');
            const outcome = await onMachine('machine-a', () => targets.get('machine-a')!.execute(failed.request));
            const failureCause = { phase: 'deployment.native.compose.native_compose_command_failed',
                errorClass: 'Error', errorCode: null, httpStatus: null };
            // The real native child crosses the Machine transport with its cause;
            // aggregate settlement must retain it after reading the authored receipt.
            expect.soft(activationFailures).toEqual([expect.objectContaining({ ok: false, effectAttempted: true,
                errorCode: 'native_failed', failureCause })]);
            expect((await tools.get('machine-a')!.readInvocations()).some(command => command.args.includes('up'))).toBe(true);
            if (scenario === 'activation failure diagnostic with cleanup') {
                expect((await tools.get('machine-a')!.readInvocations()).some(command => command.args.includes('rm'))).toBe(true);
                expect(failed.receipt.content.machineResults[0]?.steps).toContainEqual(expect.objectContaining({
                    id: 'own-server-candidate-cleanup', state: 'succeeded',
                }));
            }
            expect(failed.receipt.deployment.state).toBe('failed');
            expect.soft(failed.receipt.content.failure).toMatchObject({ effectAttempted: true, remedy: expect.any(String) });
            expect(outcome).toMatchObject({ ok: false, errorCode: 'native_failed' });
            if (outcome.ok) throw new Error('Expected the failed native activation to settle as a failure');
            const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
                createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'deployments.deploy',
                actionArgs: failed.request.input, summary: 'Deploy reviewed native source',
                executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
                    serverId: 'home', serverIdentityId: 'home', accountId: 'account-owner', machineId: 'machine-a',
                    target: { kind: 'machine', machineId: 'machine-a' }, actionId: 'deployments.deploy', requestId: 'native-request' },
                decision: { kind: 'approve', decidedAtMs: 2 } });
            const settled = projectSettledApprovalExecution({ request: approval, actionId: approval.actionId,
                exec: outcome, dispatchEffectAttempted: true, executedAtMs: 3 });
            const artifactId = 'native-diagnostic-approval';
            await runWithServerHttpBaseUrl('https://rollout-home.test', () => createCredentialedAccountArtifactStore(credentials).create({
                artifactId, header: buildApprovalRequestArtifactHeaderV1(settled.request), body: JSON.stringify(settled.request),
            }));
            const reader = createActionExecutor({ ...createUnavailableActionTransportDeps(),
                ...createCliApprovalsArtifactStore({ credentials, serverId: 'home', serverHttpBaseUrl: 'https://rollout-home.test' }) });
            const observed = await runWithServerHttpBaseUrl('https://rollout-home.test', () => reader.execute('approval.request.get',
                { artifactId }, { surface: 'cli', authority: 'present_user', serverId: 'home' }));
            expect.soft(outcome).toMatchObject({ ok: false, effectAttempted: true, errorCode: 'native_failed', failureCause,
                details: { failure: { code: 'native_failed', phase: 'activate', remedy: expect.any(String) } } });
            expect(observed).toMatchObject({ ok: true, result: { request: { status: 'failed', execution: {
                ok: false, effectAttempted: true, errorCode: 'native_failed', failureCause,
                details: { failure: { code: 'native_failed', phase: 'activate', remedy: expect.any(String) } } } } } });
            expect(JSON.stringify(observed)).not.toContain('private-missing-entrypoint-sentinel');
            return;
        }
        if (scenario === 'retained rollback without build' || manualRecovery || unverified) {
            const expectedState = unverified ? 'running_unverified' : 'succeeded';
            const first = await candidate('v1', 'rollbackAll');
            expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(first.request))).toMatchObject({ ok: true, state: expectedState });
            if (unverified) link.members[0].state = 'joining';
            const second = await candidate('v2', 'rollbackAll', first.receipt);
            const secondResult = await onMachine('machine-a', () => targets.get('machine-a')!.execute(second.request));
            expect(secondResult, JSON.stringify({ failure: second.receipt.content.failure, dispatchErrors }))
                .toMatchObject({ ok: true, state: expectedState });
            expect(link.activeDeploymentId).toBe('v2');
            expect(buildRequests).toEqual(['v1', 'v2']);

            const rollbackModes: readonly ('joining' | 'retained')[] = withoutEarlierRollback ? []
                : manualRecovery || unverified ? ['retained'] : ['joining', 'retained'];
            for (const mode of rollbackModes) {
                const recovery = createDeploymentReceiptDetailV1();
                recovery.deployment = { ...second.receipt.deployment,
                    id: `rollback-${mode}`, operation: 'rollback', rollbackOfDeploymentId: 'v1',
                    requestKey: `rollback-${mode}`, actionOperationId: `operation-rollback-${mode}`, revision: 1, state: 'queued',
                    ...(manualRecovery ? { requestedAtMs: ++requestedAtMs, predecessorDeploymentId: link.activeDeploymentId,
                        startedAtMs: undefined, settledAtMs: undefined } : {}) };
                const prepared = await prepareRollbackForHost({ input: { serverId: 'home', environmentId: environment.environment.id,
                    deploymentId: first.receipt.deployment.id, requestKey: recovery.deployment.requestKey }, context: {} }, {
                    ...hosts.get('machine-a')!, async createCandidate(_environment, content) {
                        recovery.content = DeploymentOwnServerContentV1Schema.parse(content);
                        return { contentArtifactId: recovery.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 };
                    },
                });
                receipts.set(recovery.deployment.id, recovery);
                const request: OwnServerDeploymentRequest = { actionId: 'deployments.rollback', input: prepared.input,
                    receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                        deploymentId: recovery.deployment.id, deploymentRevision: 1, state: 'queued' },
                    context: { signal: testContext.signal, operationAcceptance: { operationId: recovery.deployment.actionOperationId, accept() {} } } };
                const review = await onMachine('machine-a', () => targets.get('machine-a')!.review({ ...request, content: recovery.content }));
                expect(DeploymentReviewV1Schema.parse(review.reviewedEffect).replaces?.deploymentId).toBe('v2');
                recovery.content.ownServer = { approvedInputBasis: review.inputBasis };
                expect(recovery.content.ownServer.buildSecretRevisions).toBeUndefined();
                const beforeCommands = (await tools.get('machine-a')!.readInvocations()).length;
                const beforeStages = stages.length;
                if (mode === 'joining') link.members[0].state = 'joining';
                const result = await onMachine('machine-a', () => targets.get('machine-a')!.execute(request));
                link.members[0].state = 'active';
                if (mode === 'joining') {
                    expect(result).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
                    expect(stages).toHaveLength(beforeStages);
                    expect(await tools.get('machine-a')!.readInvocations()).toHaveLength(beforeCommands);
                    expect(recovery.content.failure).toEqual({ code: 'unsupported_action', phase: 'admission' });
                    continue;
                }
                expect(result, JSON.stringify({ failure: recovery.content.failure, dispatchErrors })).toMatchObject({ ok: true, state: expectedState });
                expect(buildRequests).toEqual(['v1', 'v2']);
                expect(link.activeDeploymentId).toBe(recovery.deployment.id);
                expect(recovery.content.images).toEqual(first.receipt.content.images);
                expect(recovery.content.machineResults).toContainEqual(expect.objectContaining({ activation: 'succeeded',
                    currentDeploymentId: recovery.deployment.id, health: unverified ? 'unverified' : 'healthy' }));
                expect(await tools.get('machine-a')!.readRunningImageConfig('app')).toBe(first.image.configDigest);
            }
            if (manualRecovery) {
                const deploy = (request: OwnServerDeploymentRequest) =>
                    onMachine('machine-a', () => targets.get('machine-a')!.execute(request));
                const incumbent = await candidate('last-good', 'rollbackAll');
                expect(await deploy(incumbent.request)).toMatchObject({ ok: true, state: 'succeeded' });
                const failed = await candidate('failed-cutover', 'rollbackAll');
                await tools.get('machine-a')!.failImageHealth(failed.image.configDigest);
                expect(await deploy(failed.request)).toMatchObject({ ok: false, errorCode: 'native_failed',
                    details: { failure: { phase: 'activate', failureCause: { errorCode: 'deployment_health_check_failed' } } } });

                const incumbentId = incumbent.receipt.deployment.id;
                expect(await tools.get('machine-a')!.readRunningImageConfig('app')).toBe(failed.image.configDigest);
                expect(failed.receipt.deployment.predecessorDeploymentId).toBe(incumbentId);
                expect(failed.receipt.content.ownServer?.rollbackTarget?.deploymentId).toBe(incumbentId);
                expect(link.activeDeploymentId).toBe(incumbentId);
                expect(await readFile(join(await environmentRoot('machine-a'), 'releases', incumbentId, 'compose.yaml'), 'utf8'))
                    .toContain(incumbentId);

                const host = hosts.get('machine-a')!;
                const history = [];
                for await (const row of host.readBuildHistory!({ environmentId: environment.environment.id, context: {} })) {
                    history.push(projectOpenedDeploymentHistoryEntryV1(row, environment.content.name));
                }
                const receiptFacts = projectDeploymentReceiptFactsV1(failed.receipt, { receipt: failed.receipt.deployment,
                    items: history, complete: true, runtime: link, targetLinks: [link],
                    retainPreviousDeployments: environment.content.retainPreviousDeployments });
                const opened = await readSettlementNotice(environment.environment.id, link.id);
                const rollback = opened.notice.recoveryChoices?.find(choice => choice.actionId === 'deployments.rollback');
                const incumbentRevision = projectDeploymentReceiptFactsV1(incumbent.receipt).source!;
                expect.soft(rollback).toMatchObject({ label: expect.stringContaining(deploymentRevisionLabelV1(incumbentRevision)),
                    input: { deploymentId: incumbentId } });
                expect.soft(receiptFacts.retainedRollbackTarget).toEqual({ deploymentId: incumbentId, revision: incumbentRevision });
                expect(receiptFacts.servingVersion).toBeUndefined();
                if (rollback) {
                    const prepared = await prepareRollbackForHost({ input: rollback.input, context: {} }, {
                        ...host, async createCandidate(_environment, content) {
                            expect(content.images).toEqual(incumbent.receipt.content.images);
                            return { contentArtifactId: 'rollback-artifact', contentHeaderVersion: 1, contentBodyVersion: 1 };
                        },
                    });
                    expect(prepared.input.deploymentId).toBe(incumbentId);
                }

                await deploy(failed.request);
                expect((await readSettlementNotice(environment.environment.id, link.id)).notice.recoveryChoices)
                    .toEqual(opened.notice.recoveryChoices);
                const retry = await candidate('retry', 'rollbackAll');
                expect(await deploy(retry.request)).toMatchObject({ ok: true, state: 'succeeded' });
                const recovered = await readSettlementNotice(environment.environment.id, link.id);
                expect(recovered.artifact.artifactId).toBe(opened.artifact.artifactId);
                expect(recovered.notice).toMatchObject({ healthPhase: 'recovered' });
                expect(recovered.notice.recoveryChoices).toBeUndefined();
            }
            return;
        }
        if (bindingEdit) {
            const first = await candidate('v1', 'rollbackAll');
            expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(first.request)), JSON.stringify(dispatchErrors))
                .toMatchObject({ ok: true, state: 'succeeded' });
            const original = { VERSION: 'v1', PLAIN_SETTING: 'original-plain',
                REFERENCE_SETTING: 'http://app:8080', SECRET_SETTING: 'original-secret' };
            const failingMachine = machineIds.at(-1)!;
            const originalIds = await tools.get(failingMachine)!.readContainerIds();
            expect(originalIds).toHaveLength(1);
            for (const machineId of machineIds) expect(await tools.get(machineId)!.readRuntimeEnvironment('app')).toMatchObject(original);
            if (scenario.startsWith('plain value edit')) {
                environment.content.bindings = [{ ...plain, source: { kind: 'value', value: 'changed-plain' } }, reference, secret];
            } else if (scenario.startsWith('reference edit')) {
                environment.content.bindings = [plain, { ...reference,
                    source: { kind: 'reference', environmentId: environment.environment.id, export: 'changed', via: 'auto' } }, secret];
            } else if (scenario.startsWith('secret replacement')) {
                environment.content.bindings = [plain, reference, { ...secret, source: { ...secret.source, resourceRevision: 2 } }];
            } else {
                environment.content.bindings = [plain, reference];
            }
            environment.environment.revision++;
            const edited = await candidate('v2', 'rollbackAll', first.receipt);
            const withdrawnSecret = scenario.startsWith('secret');
            await tools.get(failingMachine)!.failImageHealth(edited.image.configDigest);
            const result = await onMachine('machine-a', () => targets.get('machine-a')!.execute(edited.request));
            expect(result).toMatchObject({ ok: false });
            expect(stages).toContain(`activate:${failingMachine}:end`);
            expect(link.activeDeploymentId).toBe('v1');
            if (withdrawnSecret) {
                expect(await tools.get(failingMachine)!.readContainerIds()).not.toContain(originalIds[0]);
                for (const machineId of machineIds) {
                    const running = await tools.get(machineId)!.readRunningImageConfig('app');
                    expect(running).not.toBe(first.image.configDigest);
                }
                expect(edited.review.reviewedEffect).toMatchObject({ runtimeMachines: machineIds.map(machineId => ({ machineId,
                    review: { automaticRecoveryUnavailable: { errorCode: 'required_fact_unavailable' } } })) });
            } else {
                for (const machineId of machineIds) {
                    expect(await tools.get(machineId)!.readRuntimeEnvironment('app'), JSON.stringify(dispatchErrors)).toMatchObject(original);
                    expect(edited.receipt.content.machineResults).toContainEqual(expect.objectContaining({ machineId,
                        currentDeploymentId: 'v1', restoration: 'succeeded' }));
                }
            }
            return;
        }
        if (retiredSecret) {
            const first = await candidate('v1', 'rollbackAll');
            expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(first.request)), JSON.stringify(dispatchErrors))
                .toMatchObject({ ok: true, state: 'succeeded' });
            const unchanged = tools.get('machine-c')!;
            const containers = await unchanged.readContainerIds();
            expect(containers).toHaveLength(1);
            const next = await candidate('v2', 'rollbackAll', first.receipt);
            const firstRolloutStages = stages.length;
            await tools.get('machine-b')!.failImageHealth(next.image.configDigest);
            expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(next.request)), JSON.stringify(dispatchErrors))
                .toMatchObject({ ok: false, errorCode: 'native_failed' });
            expect(environment.content.bindings).toEqual([plain, reference]);
            expect(stages.slice(firstRolloutStages)).not.toContain('activate:machine-c:start');
            expect(await unchanged.readContainerIds()).toEqual(containers);
            expect(await unchanged.readRunningImageConfig('app')).toBe(first.image.configDigest);
            expect(next.receipt.content.machineResults, JSON.stringify(dispatchErrors)).toContainEqual(expect.objectContaining({
                machineId: 'machine-c', currentDeploymentId: first.receipt.deployment.id, restoration: 'succeeded',
            }));
            return;
        }
        if (scenario === 'mid-rollout bindings edit') {
            // This regression needs only U and its failed successor. Keep the
            // separate mixed-fleet/first-deploy journey below independently runnable.
            const first = await candidate('v1', 'rollbackAll');
            expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(first.request)), JSON.stringify({ dispatchErrors, stages }))
                .toMatchObject({ ok: true, state: 'succeeded' });
            const edited = await candidate('bindings-edited', 'rollbackAll', first.receipt);
            await tools.get('machine-b')!.failImageHealth(edited.image.configDigest);
            expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(edited.request)))
                .toMatchObject({ ok: false, errorCode: 'native_failed', details: { deploymentId: edited.receipt.deployment.id,
                    failure: { code: 'native_failed', phase: 'activate' } } });
            expect(environment.content.bindings, JSON.stringify({ dispatchErrors, stages }))
                .toContainEqual(expect.objectContaining({ name: 'UNRELATED_EDIT' }));
            expect(link.activeDeploymentId).toBe('v1');
            for (const machineId of machineIds) {
                expect(await tools.get(machineId)!.readRunningImageConfig('app'), JSON.stringify(dispatchErrors))
                    .toBe(first.image.configDigest);
                expect(edited.receipt.content.machineResults).toContainEqual(expect.objectContaining({ machineId,
                    actionOperationId: edited.receipt.deployment.actionOperationId,
                    currentDeploymentId: 'v1', restoration: 'succeeded' }));
            }
            return;
        }
        const introduced = await candidate('first-failed', 'rollbackAll');
        await tools.get('machine-b')!.failImageHealth(introduced.image.configDigest);
        expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(introduced.request)))
            .toMatchObject({ ok: false, errorCode: 'native_failed', details: { deploymentId: introduced.receipt.deployment.id,
                failure: { code: 'native_failed', phase: 'activate' } } });
        // The known native failure, rather than any failed receipt, establishes
        // that this control exercised activation and candidate compensation.
        expect(dispatchErrors, JSON.stringify(stages)).toEqual(['activate:machine-b:native_failed']);
        const opened = await readSettlementNotice(environment.environment.id, link.id);
        expect(opened.notice).toMatchObject({ type: 'blocked', healthPhase: 'open', source: { kind: 'host', topic: 'service_health',
            subject: { kind: 'environment', environmentId: environment.environment.id, targetLinkId: link.id, condition: 'deployment_failed' } } });
        expect(opened.item?.view).toBe('needs_you');
        const settlementWritesBeforeRetry = noticeBoundary.writeJournal.filter(row => row.id === opened.artifact.artifactId);
        await onMachine('machine-a', () => targets.get('machine-a')!.execute(introduced.request));
        // Runtime health has its own notice identity and can settle on retry.
        // The failed deployment's settlement itself must remain idempotent.
        expect(noticeBoundary.writeJournal.filter(row => row.id === opened.artifact.artifactId))
            .toEqual(settlementWritesBeforeRetry);
        for (const machineId of machineIds) expect(await tools.get(machineId)!.readRunningImageConfig('app')).toBeNull();
        expect(introduced.receipt.content.machineResults, JSON.stringify({ dispatchErrors, stages })).toEqual(expect.arrayContaining(['machine-a', 'machine-b'].map(machineId => expect.objectContaining({
            machineId, steps: expect.arrayContaining([expect.objectContaining({ id: 'own-server-candidate-cleanup', state: 'succeeded' })]),
        }))));
        dispatchErrors.length = 0;
        const first = await candidate('v1', 'rollbackAll');
        expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(first.request))).toMatchObject({ ok: true, state: 'succeeded' });
        const recovered = await readSettlementNotice(environment.environment.id, link.id);
        expect(recovered.artifact.artifactId).toBe(opened.artifact.artifactId);
        expect(recovered.notice).toMatchObject({ type: 'update', healthPhase: 'recovered', resolved: false });
        expect(recovered.item?.view).toBe('updates');
        // The canonical P40 server advances this pointer only after its own
        // all-member proof. Its integration is covered at that storage owner.
        link.activeDeploymentId = 'v1';
        link.machines = ['machine-a', 'machine-c', 'machine-b'];
        link.members = link.machines.map(machineId => link.members.find(member => member.machineId === machineId)!);
        link.revision++;
        const partial = await candidate('v2', 'keepPartial', first.receipt);
        await tools.get('machine-b')!.failImageHealth(partial.image.configDigest);
        expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(partial.request)))
            .toMatchObject({ ok: false, errorCode: 'native_failed', details: { deploymentId: partial.receipt.deployment.id,
                failure: { code: 'native_failed', phase: 'activate' } } });
        expect(dispatchErrors).toEqual(['activate:machine-b:native_failed']);
        expect(partial.receipt.content.machineResults.find(row => row.machineId === 'machine-a')).toMatchObject({
            currentDeploymentId: 'v2', activation: 'succeeded', health: 'healthy' });
        expect(await tools.get('machine-a')!.readRunningImageConfig('app')).toBe(partial.image.configDigest);
        expect(await tools.get('machine-c')!.readRunningImageConfig('app')).toBe(partial.image.configDigest);
        expect(link.activeDeploymentId).toBe('v1');

        // Read it as the Home records an admitted deploy: later than the serving release, and naming it.
        const fixtureDeployment = partial.receipt.deployment;
        partial.receipt.deployment = { ...fixtureDeployment, requestedAtMs: first.receipt.deployment.requestedAtMs + 1, predecessorDeploymentId: 'v1' };
        const host = hosts.get('machine-a')!;
        const readRequest = { environmentId: environment.environment.id, context: {} };
        const reopened = await host.readReceipt({ ...readRequest, deploymentId: partial.receipt.deployment.id });
        const history = [];
        for await (const row of host.readBuildHistory!(readRequest)) {
            history.push(projectOpenedDeploymentHistoryEntryV1(row, environment.content.name));
        }
        const { servingVersion, servingMembers, source, retainedRollbackTarget } = projectDeploymentReceiptFactsV1(reopened, {
            receipt: reopened.deployment, items: history, complete: true, runtime: link, targetLinks: [link],
            retainPreviousDeployments: environment.content.retainPreviousDeployments,
        });
        expect.soft(servingVersion).toBeUndefined();
        // Going back means the release before this deploy; one server still runs what replaced it.
        expect.soft(retainedRollbackTarget?.deploymentId).toBe('v1');
        expect.soft(servingMembers).toMatchObject({
            'machine-a': { version: { deploymentId: 'v2', revision: source }, health: 'healthy' },
            'machine-b': { version: null, health: 'unhealthy' },
            'machine-c': { version: { deploymentId: 'v2', revision: source }, health: 'healthy' },
        });
        partial.receipt.deployment = fixtureDeployment;

        link.machines = [...machineIds];
        link.members = link.machines.map(machineId => link.members.find(member => member.machineId === machineId)!);
        link.revision++;
        const failed = await candidate('v3', 'rollbackAll', partial.receipt);
        await tools.get('machine-b')!.failImageHealth(failed.image.configDigest);
        stages.length = 0;
        expect(await onMachine('machine-a', () => targets.get('machine-a')!.execute(failed.request)))
            .toMatchObject({ ok: false, errorCode: 'native_failed', details: { deploymentId: failed.receipt.deployment.id,
                failure: { code: 'native_failed', phase: 'activate' } } });
        const restoredNotice = await readSettlementNotice(environment.environment.id, link.id);
        expect(restoredNotice.artifact.artifactId).toBe(opened.artifact.artifactId);
        expect(restoredNotice.notice).toMatchObject({ type: 'update', healthPhase: 'open', resolved: false });
        expect(restoredNotice.item?.view).toBe('updates');
        expect(stages.filter(stage => stage.startsWith('activate:'))).toEqual([
            'activate:machine-a:start', 'activate:machine-a:end', 'activate:machine-b:start', 'activate:machine-b:end',
        ]);
        for (const machineId of machineIds) {
            expect(await tools.get(machineId)!.readRunningImageConfig('app')).toBe(first.image.configDigest);
            expect(failed.receipt.content.machineResults).toContainEqual(expect.objectContaining({ machineId,
                currentDeploymentId: 'v1', restoration: 'succeeded' }));
            const commands = await tools.get(machineId)!.readInvocations();
            expect(commands.some(command => command.args.includes('build'))).toBe(false);
            // Restored aggregate settlement may expire only the abandoned
            // candidate's source. The uniform rollback baseline stays owned.
            await expect(readFile(join(await environmentRoot(machineId),
                'releases', 'v2', 'compose.yaml'), 'utf8'), JSON.stringify(dispatchErrors)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(await readFile(join(await environmentRoot(machineId),
                'releases', 'v1', 'compose.yaml'), 'utf8')).toContain('v1');
        }
        await expect(readFile(join(await environmentRoot('machine-a'),
            'builds', 'v2', 'compose.yaml'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
        Object.defineProperty(configuration, 'happyHomeDir', originalHome);
        await mounted.dispose();
        await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
});

it.each(['action_forbidden', 'outcome_unknown'] as const)(
    'settles the r30 native result after a refused final transition (%s)', async errorCode => {
    const environment = createDeploymentEnvironmentDetailV1();
    const link = environment.targetLinks[0].targetLink;
    link.machines = ['machine-a'];
    link.members = [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }];
    link.activeDeploymentId = 'uniform';
    const receipt = createDeploymentReceiptDetailV1();
    receipt.deployment = { ...receipt.deployment, id: 'rollback', operation: 'rollback',
        state: 'queued', acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: 'installation-a' }, builder: { machineId: 'machine-a', installationId: 'installation-a' } } };
    receipt.content = { ...receipt.content, machines: link.machines, machineResults: [],
        ownServer: { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
            environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
            targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
            manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'rollback',
            toolVersion: '2.40.1', services: ['app'], profiles: [], bindings: [], images: receipt.content.images,
            ownServer: environment.content.ownServer, members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })) }) } };
    const uniform = structuredClone(receipt);
    uniform.deployment = { ...uniform.deployment, id: 'uniform', state: 'succeeded' };
    const refusal = { ok: false as const, errorCode, error: errorCode === 'action_forbidden'
        ? 'action_forbidden (home_request_headers_refused)' : 'outcome_unknown' };
    const host: OwnServerDeploymentTargetHostInput = {
        credentials: { token: 'storage-boundary', encryption: null }, serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine-a',
        readEnvironment: async () => structuredClone(environment),
        readReceipt: async ({ deploymentId }) => structuredClone(deploymentId === 'uniform' ? uniform : receipt),
        async writeTransition(input) {
            expect(input.expectedRevision).toBe(receipt.deployment.revision);
            if (input.state === 'succeeded') return refusal;
            receipt.content = DeploymentOwnServerContentV1Schema.parse(input.content);
            receipt.deployment = { ...receipt.deployment, revision: receipt.deployment.revision + 1, state: input.state };
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: input.state };
        },
        runtime: { async acquire() { throw new Error('Controller must not acquire native custody'); } },
        async dispatchMember({ phase, selectedDeploymentId }) {
            if (phase === 'activate') {
                // r30: the native Machine has already authored success before Home settlement.
                receipt.content.machineResults = [{ machineId: 'machine-a', installationId: 'installation-a', activation: 'succeeded', health: 'healthy',
                    currentDeploymentId: selectedDeploymentId, actionOperationId: receipt.deployment.actionOperationId, steps: [] }];
                receipt.deployment.revision = 7;
            }
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
        },
    };
    const request: OwnServerDeploymentRequest = { actionId: 'deployments.rollback',
        input: { serverId: 'home', environmentId: environment.environment.id, deploymentId: uniform.deployment.id,
            expectedRevision: environment.environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
            requestKey: 'r30-rollback', contentArtifactId: receipt.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
        receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
            deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'queued' },
        context: { surface: 'ui',
            operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } } };
    const result = await executeOwnServerRollout(host, request,
        { ...structuredClone({ environment, link, receipt, servingReceipt: uniform }),
            retainedSourceIntent: null, signal: new AbortController().signal });
    expect(result).toEqual(refusal);
    if (errorCode === 'action_forbidden') {
        expect(receipt.deployment.state).toBe('failed');
        expect(receipt.content.failure).toMatchObject({ code: 'action_forbidden', phase: 'activate' });
    } else {
        // A lost final acknowledgement does not prove that Home refused the commit.
        expect(receipt.deployment.state).toBe('running');
        expect(receipt.content.failure).toBeUndefined();
    }
    // A global settlement failure must not falsify the Machine's signed physical result.
    expect(receipt.content.machineResults[0]).toMatchObject({ activation: 'succeeded', currentDeploymentId: receipt.deployment.id });
});

it.each(['offline', 'unknown', 'staleSettlement', 'revokedSettlement', 'missingBaseline', 'missingPlatform', 'missingVariant', 'lostAck', 'buildLostAck', 'incompleteBuild', 'transportSource', 'transportBuild', 'transportBeforeActivation', 'transportAfterActivation', 'baselineObserve', 'baselineObserveLostAck', 'keepPartialBaselineObserve', 'joiningNoRoute', 'joiningWriteRejected', 'joiningHealthy', 'joiningAddedBackupBinding', 'joiningStored', 'joiningStoredEdited', 'joiningChangedRepository', 'joiningChangedStored', 'joiningChangedConfiguration', 'joiningChangedVariableBinding', 'joiningMixed', 'joiningMultiple', 'joiningUnhealthy', 'joiningRouteRefused', 'scalingTunnel'] as const)('keeps %s transport settlement truthful without early aggregate success or uncertain replay', async mode => {
    const enrollJoining = mode.startsWith('joining') && mode !== 'joiningNoRoute' && mode !== 'joiningWriteRejected';
    const changedSource = mode === 'joiningChangedRepository' || mode === 'joiningChangedStored';
    const scalingTunnel = mode === 'scalingTunnel';
    const buildInterrupted = mode === 'transportSource' || mode === 'transportBuild';
    const activationInterrupted = mode === 'transportBeforeActivation' || mode === 'transportAfterActivation';
    const environment = createDeploymentEnvironmentDetailV1();
    const noticeBoundary = ['offline', 'unknown', 'staleSettlement', 'revokedSettlement'].includes(mode) ? createSettlementNoticeHttpBoundary('https://home.test') : null;
    if (mode === 'unknown' || mode === 'staleSettlement') environment.environment.protection = 'production';
    // Current Source access is already admitted by the Environment read owner.
    if (mode === 'unknown') environment.environment.owner = { kind: 'team', teamId: 'shared-source-team' };
    if (mode === 'staleSettlement') noticeBoundary!.boundary.beforeArtifactRead = () => { environment.environment.revision++; };
    if (mode === 'revokedSettlement') noticeBoundary!.boundary.beforeArtifactRead = () => { environment.environment.capabilities.read = false; };
    const link = environment.targetLinks[0].targetLink;
    link.machines = ['machine-a', 'machine-b', 'machine-c'];
    if (mode === 'joiningMultiple') link.machines.push('machine-d');
    link.members = link.machines.map(machineId => ({ machineId, installationId: `installation-${machineId.at(-1)}`, state: 'active' }));
    link.activeDeploymentId = 'uniform-v1';
    if (mode === 'joiningNoRoute' || mode === 'joiningWriteRejected' || enrollJoining) link.members[2].state = 'joining';
    if (mode === 'joiningMultiple') link.members[3].state = 'joining';
    if (mode === 'missingBaseline') delete link.activeDeploymentId;
    const receipt = createDeploymentReceiptDetailV1();
    receipt.deployment = { ...receipt.deployment, id: 'candidate-v3', state: 'queued' };
    receipt.content = { ...receipt.content, machines: [...link.machines], onFailure: 'rollbackAll',
        machineResults: link.members.map(({ machineId, installationId }) => ({ machineId, installationId,
            steps: [], activation: 'pending', health: 'unknown', currentDeploymentId: 'partial-v2' })) };
    const nativeBasis = { manifestFingerprint: 'native-manifest', configInputDigests: [], physicalProjectName: 'native-project',
        toolVersion: '2.39.4', services: ['app'], profiles: [] };
    receipt.content.ownServer = { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
        environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
        targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent, ...nativeBasis,
        members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })), bindings: [],
        ownServer: environment.content.ownServer, images: receipt.content.images,
        runtimeProjections: link.members.map(({ machineId, installationId }) => ({ machineId, installationId, ...nativeBasis, platform: 'linux/amd64' })) }) };
    const uniform = structuredClone(receipt);
    uniform.deployment = { ...uniform.deployment, id: 'uniform-v1', state: 'succeeded' };
    if (scalingTunnel) {
        uniform.content.ingress = { kind: 'cloudflareTunnel' };
        receipt.content.ingress = environment.content.ingress = { kind: 'cloudflareTunnel', connectorsPerMachine: 2 };
    }
    if (mode === 'joiningChangedConfiguration') {
        environment.content.ownServer = OwnServerEnvironmentConfigurationV1Schema.parse({ ...environment.content.ownServer,
            autoRestorePreviousRelease: !environment.content.ownServer?.autoRestorePreviousRelease });
        receipt.content.ownServer!.approvedInputBasis.ownServer = environment.content.ownServer;
    }
    if (mode === 'joiningAddedBackupBinding' || mode === 'joiningChangedVariableBinding') {
        const variableBinding = createDeploymentVariableBindingV1({ name: 'APP_ENV', phase: 'runtime', source: { kind: 'value', value: 'production' } });
        uniform.content.ownServer!.approvedInputBasis.bindings = [variableBinding];
        if (mode === 'joiningAddedBackupBinding') {
            const backupBinding = {
                purpose: 'backupDestination' as const,
                configKey: 'destination' as const,
                role: 'repositoryPassword' as const,
                source: createDeploymentSecretVariableBindingV1({ name: 'BACKUP_PW', phase: 'runtime', resourceId: 'backup-secret', resourceRevision: 1 }).source,
            };
            environment.content.bindings = [variableBinding, backupBinding];
        } else {
            environment.content.bindings = [createDeploymentVariableBindingV1({ name: 'APP_ENV', phase: 'runtime',
                grantRef: variableBinding.grantRef, source: { kind: 'value', value: 'staging' } })];
        }
        receipt.content.ownServer!.approvedInputBasis.bindings = structuredClone(environment.content.bindings);
    }
    if (mode === 'joiningStored' || mode === 'joiningStoredEdited' || mode === 'joiningChangedStored') {
        const document = 'services:\n  app:\n    image: example/app:v1\n';
        const sourceIntent = { kind: 'stored' as const, document, contentRevision: 1, profiles: [], services: ['app'],
            composeDigest: `sha256:${createHash('sha256').update(document).digest('hex')}` };
        uniform.content.sourceIntent = sourceIntent;
        uniform.content.ownServer!.approvedInputBasis.sourceIntent = sourceIntent;
        receipt.content.sourceIntent = mode === 'joiningChangedStored' ? { ...sourceIntent, contentRevision: 2 } : sourceIntent;
        receipt.content.ownServer!.approvedInputBasis.sourceIntent = receipt.content.sourceIntent;
        environment.content.definition = receipt.content.sourceIntent;
        if (mode === 'joiningStoredEdited') {
            const edited = document.replace('v1', 'v2');
            environment.content.definition = { ...sourceIntent, document: edited, contentRevision: 2,
                composeDigest: `sha256:${createHash('sha256').update(edited).digest('hex')}` };
        }
    }
    if (mode === 'joiningChangedRepository' && receipt.content.sourceIntent.kind === 'repository') {
        receipt.content.sourceIntent = { ...receipt.content.sourceIntent, sha: 'b'.repeat(40) };
        receipt.content.ownServer!.approvedInputBasis.sourceIntent = receipt.content.sourceIntent;
    }
    if (enrollJoining) {
        uniform.content.images = uniform.content.images.map(image => ({ ...image,
            configDigest: `sha256:${'c'.repeat(64)}`, manifestDigest: `sha256:${'d'.repeat(64)}` }));
        uniform.content.ownServer!.approvedInputBasis.images = uniform.content.images;
        receipt.content.machineResults = receipt.content.machineResults.map(row => ({ ...row,
            currentDeploymentId: mode === 'joiningMixed' && row.machineId === 'machine-b' ? 'partial-v2' : 'uniform-v1',
            activation: 'succeeded', health: 'healthy' }));
        if (mode === 'joiningMixed') receipt.content.onFailure = 'keepPartial';
    }
    if (mode === 'baselineObserve' || mode === 'keepPartialBaselineObserve' || enrollJoining) {
        // C joined after U. Only its actual read-only U render can establish
        // U's effective platform; A's host-default projection is not C's proof.
        uniform.content.machines = ['machine-a', 'machine-b'];
        uniform.content.machineResults = uniform.content.machineResults.filter(row => uniform.content.machines.includes(row.machineId));
        uniform.content.ownServer!.approvedInputBasis.members = uniform.content.ownServer!.approvedInputBasis.members.slice(0, 2);
        uniform.content.ownServer!.approvedInputBasis.runtimeProjections = uniform.content.ownServer!.approvedInputBasis.runtimeProjections!.slice(0, 2);
        uniform.content = DeploymentOwnServerContentV1Schema.parse(uniform.content);
        if (mode === 'keepPartialBaselineObserve') receipt.content.onFailure = 'keepPartial';
    }
    if (mode === 'missingVariant') {
        uniform.content.images = uniform.content.images.map(image => ({ ...image, platform: 'linux/arm64/v9' }));
        receipt.content.ownServer.approvedInputBasis.runtimeProjections!.forEach(projection => { projection.platform = 'linux/arm64'; });
    }
    const builtImages = structuredClone(receipt.content.images);
    const immutableUniform = structuredClone(uniform);
    if (buildInterrupted || mode === 'buildLostAck' || mode === 'incompleteBuild' || mode === 'baselineObserve' || mode === 'keepPartialBaselineObserve'
        || mode === 'joiningHealthy') {
        environment.environment.buildMachineId = 'builder-c';
        receipt.content.buildMachineId = 'builder-c';
        receipt.content.images = [];
        receipt.content.ownServer.approvedInputBasis.images = [];
        receipt.content.ownServer.approvedInputBasis.buildServices = ['app'];
    }
    receipt.deployment = { ...receipt.deployment, requestKey: 'transport-rollout',
        acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: 'installation-a' },
            builder: { machineId: receipt.content.buildMachineId,
                installationId: receipt.content.buildMachineId === 'builder-c' ? 'installation-c' : 'installation-a' } } };
    if (mode === 'missingPlatform') receipt.content.ownServer.approvedInputBasis.runtimeProjections![2].platform = 'linux/arm64';
    let beginActivation!: () => void;
    const activationBegan = new Promise<void>(resolve => { beginActivation = resolve; });
    let continueActivation!: () => void;
    const activationGate = new Promise<void>(resolve => { continueActivation = resolve; });
    const dispatched: string[] = [];
    let buildDispatches = 0;
    const retentionMachines: string[] = [];
    let retentionInFlight = 0;
    let peakRetention = 0;
    const disconnectAfterStage = (machineId: string, installationId: string, ref: 'source' | 'build' | 'activate') => {
        receipt.content.ownServer!.stageLogs = [{ machineId, installationId, relativePath: '.happier/deploy.log',
            steps: [{ ref, range: { start: 0, end: null } }] }];
        receipt.deployment.revision++;
        return readDeploymentChildResult({
            ok: false, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, error: 'RPC target disconnected after request submission',
        });
    };
    const request: OwnServerDeploymentRequest = { actionId: 'deployments.deploy', input: {
        serverId: 'home', environmentId: environment.environment.id, expectedRevision: environment.environment.revision,
        targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: 'transport-rollout',
        contentArtifactId: receipt.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
        receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
            deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'queued' },
        context: { operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } } };
    const target = createOwnServerDeploymentTargetForHost({ credentials: noticeBoundary?.credentials ?? { token: 'transport-boundary', encryption: null },
        machineId: 'machine-a', serverId: 'home', serverHttpBaseUrl: 'https://home.test',
        async readEnvironment() { return structuredClone(environment); },
        async readReceipt({ deploymentId }) { return structuredClone(deploymentId === 'uniform-v1' ? uniform : receipt); },
        async writeTransition(input) {
            expect(input.expectedRevision).toBe(receipt.deployment.revision);
            if (mode === 'joiningWriteRejected') return { ok: false, errorCode: 'operation_unavailable', error: 'operation_unavailable' };
            receipt.content = DeploymentOwnServerContentV1Schema.parse(input.content);
            receipt.deployment = { ...receipt.deployment, revision: receipt.deployment.revision + 1, state: input.state };
            if (mode === 'keepPartialBaselineObserve' && input.state === 'succeeded') {
                link.activeDeploymentId = receipt.deployment.id;
                link.revision++;
            }
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: input.state };
        },
        runtime: { async acquire() { throw new Error('Remote members must not acquire controller native custody'); } },
        ...(enrollJoining || scalingTunnel ? { async enrollMemberRoutes(_request: OwnServerDeploymentRequest, input: OwnServerDeploymentMemberRouteEnrollmentForHost) {
            expect(input.link.id).toBe(link.id);
            for (const joining of input.link.members.filter(member => member.state === 'joining')) {
                expect(receipt.content.machineResults.find(row => row.machineId === joining.machineId
                    && row.installationId === joining.installationId)).toMatchObject({
                    currentDeploymentId: 'uniform-v1', restoration: 'succeeded', health: 'healthy' });
            }
            expect(buildDispatches).toBe(0);
            expect(link.members[2].state).toBe(scalingTunnel ? 'active' : 'joining');
            if (scalingTunnel) expect(input).toMatchObject({ reconcileTunnelConnectorsOnly: true });
            dispatched.push('enroll');
            return mode === 'joiningRouteRefused' ? { ok: false as const, errorCode: 'native_route_unavailable', error: 'native_route_unavailable' }
                : { ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' as const };
        } } : {}),
        async dispatchBuild() {
            buildDispatches += 1;
            expect(receipt.deployment.state).toBe('running');
            expect(dispatched.filter(phase => !phase.startsWith('observe:'))).toEqual(enrollJoining
                ? mode === 'joiningMultiple' ? ['restore:machine-c', 'restore:machine-d', 'enroll']
                    : ['restore:machine-c', 'enroll'] : scalingTunnel ? ['enroll'] : []);
            if (buildInterrupted) return disconnectAfterStage('builder-c', 'installation-c', mode === 'transportSource' ? 'source' : 'build');
            receipt.content.images = builtImages;
            const builderId = receipt.content.buildMachineId;
            const builderInstallationId = builderId === 'builder-c' ? 'installation-c' : 'installation-a';
            receipt.content.ownServer!.buildSecretRevisions = receipt.content.ownServer!.approvedInputBasis.buildServices?.length
                ? [{ service: 'app', machineId: builderId, installationId: builderInstallationId, bindings: [] }] : [];
            if (mode !== 'incompleteBuild') receipt.content.ownServer!.imageArchives = builtImages.map(image => ({ image,
                holder: { serverId: 'home', machineId: builderId, installationId: builderInstallationId, rootPath: '/owned/archives', path: '/owned/archives/app.tar' },
                sizeBytes: 1, sha256: 'a'.repeat(64) }));
            receipt.deployment.revision++;
            return mode === 'buildLostAck' ? { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' }
                : { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
        },
        async dispatchRetention(input) {
            retentionMachines.push(input.machineId);
            peakRetention = Math.max(peakRetention, ++retentionInFlight);
            await Promise.resolve();
            retentionInFlight--;
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state };
        },
        // Network/persistence boundary: remote signed rows are received here;
        // the actual ordered controller and receipt admission remain real.
        async dispatchMember(input) {
            dispatched.push(`${input.phase}:${input.machineId}`);
            if (mode === 'baselineObserveLostAck' && input.phase === 'observe' && input.machineId === 'machine-c') {
                return projectDeploymentTransitionOutcomeUnknownForHost({ response: {
                    status: 503, data: { error: 'database_transaction_conflict_exhausted' },
                } });
            }
            if ((mode === 'baselineObserve' || mode === 'keepPartialBaselineObserve') && input.phase === 'observe' && input.machineId === 'machine-c') {
                return { ok: false, errorCode: 'rollback_image_unavailable', error: 'rollback_image_unavailable' };
            }
            if (mode === 'missingBaseline' || mode === 'missingPlatform' || mode === 'missingVariant' || mode === 'incompleteBuild') return { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' };
            if (activationInterrupted && input.phase === 'activate') {
                return disconnectAfterStage(input.machineId, input.installationId, mode === 'transportAfterActivation' ? 'activate' : 'source');
            }
            if (input.phase === 'activate' && input.machineId === 'machine-a' && mode !== 'joiningNoRoute' && !enrollJoining) { beginActivation(); await activationGate; }
            if (input.phase !== 'observe' && input.machineId === 'machine-b' && mode !== 'joiningNoRoute'
                && mode !== 'baselineObserve' && mode !== 'keepPartialBaselineObserve' && !enrollJoining && !scalingTunnel) {
                const errorCode = mode === 'unknown' || mode === 'staleSettlement' || mode === 'revokedSettlement' ? 'outcome_unknown' : 'machine_unavailable';
                if (mode === 'unknown') return projectDeploymentTransitionOutcomeUnknownForHost({ response: {
                    status: 503, data: { error: 'database_transaction_conflict_exhausted' },
                } });
                return { ok: false, errorCode, error: errorCode };
            }
            if (input.phase !== 'observe' || enrollJoining) {
                receipt.content.machineResults = receipt.content.machineResults.map(row => row.machineId === input.machineId ? {
                    ...row, actionOperationId: receipt.deployment.actionOperationId,
                    health: mode === 'joiningUnhealthy' && input.phase === 'restore' ? 'unhealthy' : 'healthy',
                    currentDeploymentId: input.phase === 'observe' ? row.currentDeploymentId : input.selectedDeploymentId,
                    ...(input.phase === 'restore' ? { restoration: 'succeeded' } : input.phase === 'activate' ? { activation: 'succeeded' } : {}),
                } : row);
                receipt.deployment.revision++;
            }
            if (mode === 'lostAck' && input.phase === 'activate' && input.machineId === 'machine-a') return {
                ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
        },
    });
    if (mode === 'joiningChangedConfiguration' || mode === 'joiningChangedVariableBinding') {
        expect(await target.execute(request)).toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
        expect(dispatched).toEqual([]);
        expect(buildDispatches).toBe(0);
        expect(link.members[2].state).toBe('joining');
        return;
    }
    if (enrollJoining) {
        const successful = mode !== 'joiningUnhealthy' && mode !== 'joiningRouteRefused' && mode !== 'joiningMixed';
        const outcome = await target.execute(request);
        expect(outcome, JSON.stringify({ outcome, dispatched, failure: receipt.content.failure })).toMatchObject({ ok: successful,
            ...(successful ? { state: 'succeeded' } : { errorCode: mode === 'joiningUnhealthy'
                ? 'deployment_health_failed' : mode === 'joiningMixed' ? 'deployment_conflict' : 'native_route_unavailable' }) });
        expect(dispatched[0]).toBe('restore:machine-c');
        expect(dispatched).toContainEqual(mode === 'joiningUnhealthy' || mode === 'joiningMixed' ? 'restore:machine-c' : 'enroll');
        if (mode === 'joiningMultiple') expect(dispatched).toEqual([
            'restore:machine-c', 'restore:machine-d', 'observe:machine-a', 'observe:machine-b', 'enroll',
        ]);
        expect(dispatched.filter(phase => phase === 'enroll')).toHaveLength(mode === 'joiningUnhealthy' || mode === 'joiningMixed' ? 0 : 1);
        // P40-R56: a matching current release enrolls D without rebuilding or
        // touching A/B. Changed provenance retains the ordinary deploy path.
        const deployCandidate = changedSource;
        expect(dispatched.filter(phase => phase.startsWith('activate:'))).toHaveLength(successful && deployCandidate ? link.members.length : 0);
        expect(buildDispatches).toBe(successful && deployCandidate ? 1 : 0);
        if (successful && !deployCandidate) {
            expect(dispatched.filter(phase => phase.startsWith('observe:'))).toEqual(['observe:machine-a', 'observe:machine-b']);
            expect(receipt.content.machineResults.every(row => row.currentDeploymentId === 'uniform-v1' && row.health === 'healthy')).toBe(true);
            expect(receipt.content.images).toEqual(uniform.content.images);
        }
        expect(receipt.deployment.state).toBe(successful ? 'succeeded' : 'failed');
        expect(uniform).toEqual(immutableUniform);
        // The server transition owner alone commits membership after final route proofs.
        expect(link.members[2].state).toBe('joining');
        return;
    }
    if (scalingTunnel) {
        continueActivation();
        expect(await target.execute(request)).toMatchObject({ ok: true, state: 'succeeded' });
        expect(dispatched).toContain('enroll');
        expect(dispatched.indexOf('enroll')).toBeLessThan(dispatched.indexOf('activate:machine-a'));
        return;
    }
    if (mode === 'baselineObserve' || mode === 'keepPartialBaselineObserve') {
        continueActivation();
        await target.execute(request);
        expect(receipt.deployment.state).toBe(mode === 'baselineObserve' ? 'failed' : 'succeeded');
        expect(buildDispatches).toBe(mode === 'baselineObserve' ? 0 : 1);
        expect(dispatched.filter(phase => phase.startsWith('activate:'))).toHaveLength(mode === 'baselineObserve' ? 0 : 3);
        expect(retentionMachines).toEqual(mode === 'baselineObserve' ? [] : [...link.machines, 'builder-c']);
        expect(peakRetention).toBe(mode === 'baselineObserve' ? 0 : link.machines.length + 1);
        return;
    }
    if (mode === 'missingBaseline' || mode === 'missingPlatform' || mode === 'missingVariant') {
        expect(await target.execute(request)).toMatchObject({ ok: false, errorCode: 'rollback_image_unavailable' });
        expect(dispatched).toEqual([]);
        expect(buildDispatches).toBe(0);
        expect(receipt.deployment.state).toBe('failed');
        return;
    }
    if (mode === 'joiningWriteRejected') {
        expect(await target.execute(request)).toMatchObject({ ok: false, errorCode: 'operation_unavailable' });
        expect(dispatched).toEqual([]);
        expect(receipt.deployment.state).toBe('queued');
        expect(link.activeDeploymentId).toBe('uniform-v1');
        return;
    }
    if (mode === 'joiningNoRoute') {
        expect(await target.execute(request)).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(dispatched).toEqual([]);
        expect(link.members[2].state).toBe('joining');
        expect(link.activeDeploymentId).toBe('uniform-v1');
        expect(receipt.deployment.state).toBe('failed');
        return;
    }
    if (mode === 'baselineObserveLostAck') {
        expect(await target.execute(request)).toMatchObject({ ok: true, state: 'outcome_unknown' });
        expect(receipt.content.failure).toMatchObject({ phase: 'restore', code: 'outcome_unknown', failureCause: {
            errorCode: 'database_transaction_conflict_exhausted', httpStatus: 503,
        } });
        expect(dispatched).toEqual(['observe:machine-a', 'observe:machine-b', 'observe:machine-c']);
        expect(buildDispatches).toBe(0);
        return;
    }
    if (buildInterrupted || activationInterrupted) {
        const outcome = await target.execute(request);
        if (mode === 'transportAfterActivation') {
            expect(outcome).toMatchObject({ ok: true, state: 'outcome_unknown' });
            expect(receipt.content.failure).toMatchObject({ code: 'outcome_unknown', phase: 'activate' });
        } else {
            expect(outcome).toMatchObject({ ok: false, errorCode: 'machine_unavailable' });
            expect(receipt.deployment.state).toBe('failed');
            expect(receipt.content.failure).toMatchObject({
                code: 'machine_unavailable', phase: mode === 'transportBuild' ? 'build' : 'source',
                effectAttempted: false,
            });
        }
        expect(link.activeDeploymentId).toBe('uniform-v1');
        expect(dispatched.filter(phase => !phase.startsWith('observe:'))).toEqual(activationInterrupted ? ['activate:machine-a'] : []);
        return;
    }
    if (mode === 'incompleteBuild') {
        expect(await target.execute(request)).toMatchObject({ ok: false, errorCode: 'deployment_image_unavailable',
            details: { deploymentId: receipt.deployment.id, failure: { code: 'deployment_image_unavailable', phase: 'build' } } });
        expect(dispatched.filter(phase => !phase.startsWith('observe:'))).toEqual([]);
        return;
    }
    let settled = false;
    const execution = target.execute(request).finally(() => { settled = true; });
    await Promise.race([activationBegan, execution]);
    expect(settled).toBe(false);
    expect(receipt.deployment.state).toBe('running');
    expect(dispatched).not.toContain('activate:machine-b');
    continueActivation();
    expect(await execution).toMatchObject(mode === 'unknown' || mode === 'staleSettlement' || mode === 'revokedSettlement'
        ? { ok: true, state: 'outcome_unknown' }
        : { ok: false, errorCode: 'machine_unavailable', details: { deploymentId: receipt.deployment.id,
            failure: { code: 'machine_unavailable', phase: 'activate' } } });
    if (mode === 'offline' || mode === 'unknown') {
        expect(receipt.content.failure).toMatchObject({ requiredFact: 'deploymentActionResult', remedy: expect.stringMatching(/\S/) });
    }
    if (mode === 'unknown') expect(receipt.content.failure).toMatchObject({ code: 'outcome_unknown', failureCause: {
        phase: 'deployment.transition', errorCode: 'database_transaction_conflict_exhausted', httpStatus: 503,
    } });
    expect(link.activeDeploymentId).toBe('uniform-v1');
    expect(dispatched).not.toContain('activate:machine-c');
    if (mode === 'staleSettlement' || mode === 'revokedSettlement') {
        // Source access was admitted before notice storage awaited. A later
        // revision/access change does not retract this Account's private notice.
        const { artifact, notice } = await noticeBoundary!.read(environment.environment.id, link.id);
        expect(artifact).toMatchObject({ ownerAccountId: 'account-owner', access: 'owner', publicAudience: 'none' });
        expect(notice).toMatchObject({ type: mode === 'staleSettlement' ? 'blocked' : 'update', healthPhase: 'open' });
        expect(noticeBoundary!.writes()).toBe(1);
        expect(receipt.deployment.state).toBe('outcome_unknown');
        return;
    }
    if (noticeBoundary) {
        const { artifact, notice, item } = await noticeBoundary.read(environment.environment.id, link.id);
        expect(artifact).toMatchObject({ ownerAccountId: 'account-owner', access: 'owner', publicAudience: 'none' });
        expect(notice).toMatchObject({ type: mode === 'unknown' ? 'blocked' : 'update', healthPhase: 'open', resolved: false });
        expect(item?.view).toBe(mode === 'unknown' ? 'needs_you' : 'updates');
        if (mode === 'unknown') expect(notice.body).toContain('it is not known whether the change took effect');
    }
    if (mode === 'offline' || mode === 'lostAck' || mode === 'buildLostAck') {
        expect(receipt.content.machineResults.find(row => row.machineId === 'machine-b')).toMatchObject({ restoration: 'unreachable' });
        expect(receipt.content.machineResults.find(row => row.machineId === 'machine-c')).toMatchObject({ currentDeploymentId: 'uniform-v1', restoration: 'succeeded' });
    } else {
        expect(dispatched.some(call => call.startsWith('restore:'))).toBe(false);
        const beforeReplay = [...dispatched];
        const writesBeforeReplay = noticeBoundary?.writes();
        expect(await target.execute(request)).toMatchObject({ ok: true, state: 'outcome_unknown' });
        expect(dispatched).toEqual(beforeReplay);
        if (noticeBoundary) expect(noticeBoundary.writes()).toBe(writesBeforeReplay);
    }
});

it('parallelizes fleet observe dispatches into one wave and passes admitted inputs to local members', async () => {
    const members = [
        { machineId: 'machine-a', installationId: 'installation-a', state: 'active' as const },
        { machineId: 'machine-b', installationId: 'installation-b', state: 'active' as const },
        { machineId: 'machine-c', installationId: 'installation-c', state: 'active' as const },
    ];
    const environment = createDeploymentEnvironmentDetailV1();
    const link = {
        ...environment.targetLinks[0]!.targetLink,
        revision: 3, activeDeploymentId: 'uniform-v1',
        machines: members.map(m => m.machineId), members,
    };
    environment.targetLinks = [{ targetLink: link }];
    const receipt = createDeploymentReceiptDetailV1();
    const images = [{ service: 'app', platform: 'linux/amd64', registryReference: 'registry.test/app:v2', configDigest: `sha256:${'2'.repeat(64)}`, manifestDigest: `sha256:${'3'.repeat(64)}` }];
    const servingImages = [{ service: 'app', platform: 'linux/amd64', registryReference: 'registry.test/app:v1', configDigest: `sha256:${'1'.repeat(64)}`, manifestDigest: `sha256:${'4'.repeat(64)}` }];
    const approvedInputBasis = OwnServerDeploymentInputBasisV1Schema.parse({
        v: 1, environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
        targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: receipt.content.sourceIntent,
        manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project',
        toolVersion: '2.40.1', services: ['app'], profiles: [], bindings: [], images,
        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true },
        members: members.map(({ machineId, installationId }) => ({ machineId, installationId })),
        runtimeProjections: members.map(({ machineId, installationId }) => ({
            machineId, installationId, platform: 'linux/amd64', services: ['app'], profiles: [],
            manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
        })),
    });
    const serving = createDeploymentReceiptDetailV1();
    serving.deployment = { ...serving.deployment, id: 'uniform-v1', targetLinkId: link.id, state: 'succeeded' };
    serving.content = {
        ...serving.content, machines: link.machines, buildMachineId: 'machine-a',
        images: servingImages,
        machineResults: members.map(({ machineId, installationId }) => ({
            machineId, installationId, steps: [], activation: 'succeeded' as const, health: 'healthy' as const, currentDeploymentId: 'uniform-v1',
        })),
        ownServer: { approvedInputBasis: { ...approvedInputBasis, images: servingImages } },
    };
    receipt.deployment = {
        ...receipt.deployment, id: 'candidate-v2', targetLinkId: link.id, state: 'queued',
        predecessorDeploymentId: 'uniform-v1',
        acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: 'installation-a' },
            builder: { machineId: 'machine-a', installationId: 'installation-a' } },
    };
    receipt.content = {
        ...receipt.content, machines: link.machines, buildMachineId: 'machine-a', onFailure: 'rollbackAll',
        images,
        machineResults: members.map(({ machineId, installationId }) => ({
            machineId, installationId, steps: [], activation: 'pending' as const, health: 'unknown' as const, currentDeploymentId: 'uniform-v1',
        })),
        ownServer: {
            approvedInputBasis,
            buildSecretRevisions: [],
            imageArchives: images.map(image => ({
                image,
                holder: { serverId: 'home', machineId: 'machine-a', installationId: 'installation-a', rootPath: '/owned/archives', path: '/owned/archives/app.tar' },
                sizeBytes: 1, sha256: 'a'.repeat(64),
            })),
        },
    };
    let readMemberVersionsCalls = 0;
    let readReceiptDuringObserve = 0;
    let observePhaseActive = false;
    const observeStarted: string[] = [];
    let releaseFirstObserve!: () => void;
    const firstObserveGate = new Promise<void>(resolve => { releaseFirstObserve = resolve; });
    const admittedOnLocal: unknown[] = [];
    const admittedOnRemote: unknown[] = [];
    const host: OwnServerDeploymentTargetHostInput = {
        credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
        serverId: 'home', serverHttpBaseUrl: 'https://rollout-parallel.test', machineId: 'machine-a',
        async readEnvironment() { return structuredClone(environment); },
        async readReceipt({ deploymentId }) {
            if (observePhaseActive && deploymentId === receipt.deployment.id) readReceiptDuringObserve += 1;
            return structuredClone(deploymentId === 'uniform-v1' ? serving : receipt);
        },
        async readMemberVersions() {
            readMemberVersionsCalls += 1;
            return receipt.content.machineResults;
        },
        async writeTransition(input) {
            receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
            receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state };
        },
        async dispatchMember(input) {
            if (input.machineId === 'machine-a') admittedOnLocal.push(input.admitted);
            else admittedOnRemote.push(input.admitted);
            if (input.phase === 'observe') {
                observePhaseActive = true;
                observeStarted.push(input.machineId);
                if (input.machineId === 'machine-a') await firstObserveGate;
                return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
            }
            observePhaseActive = false;
            receipt.deployment.revision += 1;
            receipt.content.machineResults = receipt.content.machineResults.map(row => row.machineId === input.machineId
                ? { ...row, actionOperationId: receipt.deployment.actionOperationId, activation: 'succeeded' as const, health: 'healthy' as const, currentDeploymentId: receipt.deployment.id } : row);
            return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
        },
        runtime: { async acquire() { throw new Error('runtime unused in rollout test'); } },
    };
    const request: OwnServerDeploymentRequest = {
        actionId: 'deployments.deploy',
        input: { serverId: 'home', environmentId: environment.environment.id, expectedRevision: environment.environment.revision,
            targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: 'parallel-observe',
            contentArtifactId: receipt.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
        receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
            deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'queued' },
        context: { operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } },
    };
    const running = executeOwnServerRollout(host, request, {
        environment, link, receipt, servingReceipt: serving, retainedSourceIntent: null, signal: new AbortController().signal,
    });
    await vi.waitFor(() => expect(observeStarted.length).toBeGreaterThanOrEqual(1));
    await Promise.resolve();
    const observedWhileFirstHeld = [...observeStarted];
    releaseFirstObserve();
    const outcome = await running;
    expect(outcome).toMatchObject({ ok: true, state: 'succeeded' });
    expect(readMemberVersionsCalls).toBe(1);
    expect(observedWhileFirstHeld).toEqual(['machine-a', 'machine-b', 'machine-c']);
    expect(readReceiptDuringObserve).toBe(1);
    expect(admittedOnLocal.every(value => value !== undefined)).toBe(true);
    expect(admittedOnRemote.every(value => value === undefined)).toBe(true);
});

it.each([
    { scenario: 'successorLinkFleetAdd' },
    { scenario: 'reinstallSuccessorLink' },
    { scenario: 'successorLinkFleetAdd', savedContentKind: 'domain' },
    { scenario: 'reinstallSuccessorLink', savedContentKind: 'environment' },
] as const)(
    'retains joinOnly serving attestation for $scenario (authorship refusal: $savedContentKind)',
    async input => {
        const { scenario } = input;
        const savedContentKind = 'savedContentKind' in input ? input.savedContentKind : undefined;
        const isReinstall = scenario === 'reinstallSuccessorLink';
        const environment = createDeploymentEnvironmentDetailV1();
        const link = environment.targetLinks[0].targetLink;
        link.id = 'successor-link';
        link.predecessorTargetLinkId = 'predecessor-link';
        link.revision = 3;
        link.activeDeploymentId = 'uniform-v1';
        if (isReinstall) {
            link.machines = ['machine-a'];
            link.members = [{ machineId: 'machine-a', installationId: 'installation-a-new', state: 'joining' }];
        } else {
            link.machines = ['machine-a', 'machine-b'];
            link.members = [
                { machineId: 'machine-a', installationId: 'installation-a', state: 'active' },
                { machineId: 'machine-b', installationId: 'installation-b', state: 'joining' },
            ];
        }
        const receipt = createDeploymentReceiptDetailV1();
        receipt.deployment = { ...receipt.deployment, id: 'successor-v2', targetLinkId: link.id, state: 'queued' };
        const nativeBasis = { manifestFingerprint: 'native-manifest', configInputDigests: [], physicalProjectName: 'native-project',
            toolVersion: '2.39.4', services: ['app'], profiles: [] };
        const builtImages = [{
            service: 'app',
            platform: 'linux/amd64',
            configDigest: `sha256:${'b'.repeat(64)}`,
            manifestDigest: `sha256:${'c'.repeat(64)}`,
        }];
        receipt.content = DeploymentOwnServerContentV1Schema.parse({
            ...receipt.content,
            machines: [...link.machines],
            buildMachineId: 'machine-a',
            onFailure: 'rollbackAll',
            images: builtImages,
            machineResults: link.members.map(({ machineId, installationId }) => ({
                machineId, installationId, steps: [], activation: 'pending' as const, health: 'unknown' as const,
            })),
            ownServer: {
                approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
                    v: 1,
                    environmentId: environment.environment.id,
                    environmentRevision: environment.environment.revision,
                    targetLinkId: link.id,
                    targetLinkRevision: link.revision,
                    sourceIntent: receipt.content.sourceIntent,
                    ...nativeBasis,
                    members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
                    bindings: [],
                    ownServer: environment.content.ownServer,
                    images: builtImages,
                    runtimeProjections: link.members.map(({ machineId, installationId }) => ({
                        machineId, installationId, ...nativeBasis, platform: 'linux/amd64',
                    })),
                }),
            },
        });
        const serving = structuredClone(receipt);
        serving.deployment = {
            ...serving.deployment,
            id: 'uniform-v1',
            targetLinkId: 'predecessor-link',
            state: 'succeeded',
        };
        serving.content.ownServer!.approvedInputBasis.targetLinkId = 'predecessor-link';
        if (isReinstall) {
            serving.content.ownServer!.approvedInputBasis.members = [{ machineId: 'machine-a', installationId: 'installation-a-old' }];
            serving.content.ownServer!.approvedInputBasis.runtimeProjections = [{
                machineId: 'machine-a', installationId: 'installation-a-old', ...nativeBasis, platform: 'linux/amd64',
            }];
        } else {
            serving.content.machines = ['machine-a'];
            serving.content.machineResults = [{
                machineId: 'machine-a', installationId: 'installation-a', steps: [],
                activation: 'succeeded', health: 'healthy', currentDeploymentId: 'uniform-v1',
            }];
            serving.content.ownServer!.approvedInputBasis.members = [{ machineId: 'machine-a', installationId: 'installation-a' }];
            serving.content.ownServer!.approvedInputBasis.runtimeProjections = [{
                machineId: 'machine-a', installationId: 'installation-a', ...nativeBasis, platform: 'linux/amd64',
            }];
        }
        const dispatched: string[] = [];
        const host: OwnServerDeploymentTargetHostInput = {
            credentials: { token: 'rollout-token', encryption: null },
            machineId: 'machine-a',
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            async readEnvironment() { return structuredClone(environment); },
            async readReceipt({ deploymentId }) { return structuredClone(deploymentId === 'uniform-v1' ? serving : receipt); },
            async writeTransition(input) {
                receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
                receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
                return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state };
            },
            async dispatchBuild() {
                dispatched.push('build');
                receipt.deployment.revision += 1;
                receipt.content.images = structuredClone(builtImages);
                receipt.content.ownServer!.buildSecretRevisions = [];
                receipt.content.ownServer!.imageArchives = builtImages.map(image => ({
                    image,
                    holder: { serverId: 'home', machineId: 'machine-a', installationId: link.members[0].installationId,
                        rootPath: '/owned/archives', path: '/owned/archives/app.tar' },
                    sizeBytes: 1, sha256: 'a'.repeat(64),
                }));
                return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' as const };
            },
            async enrollMemberRoutes() {
                dispatched.push('enroll');
                if (savedContentKind) return { ok: false, errorCode: 'saved_content_authorship_required',
                    error: 'saved_content_authorship_required', effectAttempted: false, details: { savedContentKind } };
                return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' as const };
            },
            async dispatchMember(input) {
                dispatched.push(`${input.phase}:${input.machineId}:${input.selectedDeploymentId}`);
                receipt.deployment.revision += 1;
                receipt.content.machineResults = receipt.content.machineResults.map(row => row.machineId === input.machineId ? {
                    ...row,
                    actionOperationId: receipt.deployment.actionOperationId,
                    currentDeploymentId: input.selectedDeploymentId,
                    health: 'healthy' as const,
                    ...(input.phase === 'restore' ? { restoration: 'succeeded' as const } : {}),
                    ...(input.phase === 'activate' ? { activation: 'succeeded' as const } : {}),
                } : row);
                return { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running' };
            },
            runtime: { async acquire() { throw new Error('runtime unused in rollout test'); } },
        };
        const request: OwnServerDeploymentRequest = {
            actionId: 'deployments.deploy',
            input: { serverId: 'home', environmentId: environment.environment.id, expectedRevision: environment.environment.revision,
                targetLinkId: link.id, expectedTargetLinkRevision: link.revision, requestKey: `rollout-${scenario}`,
                contentArtifactId: receipt.deployment.contentArtifactId, contentHeaderVersion: 1, contentBodyVersion: 1 },
            receipt: { ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'queued' },
            context: { authority: 'account_automation', operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } },
        };
        const outcome = await executeOwnServerRollout(host, request, {
            environment, link, receipt, servingReceipt: serving,
            retainedSourceIntent: serving.content.sourceIntent,
            signal: new AbortController().signal,
        });
        if (savedContentKind) {
            expect(outcome).toMatchObject({ ok: true, state: 'failed' });
            expect(receipt.content.failure).toMatchObject({
                code: 'saved_content_authorship_required', phase: 'activate', savedContentKind,
            });
            return;
        }
        expect(outcome).toMatchObject({ ok: true, state: 'succeeded' });
        const proof = readDeploymentUniformTargetLinkRevisionV1({
            deploymentId: receipt.deployment.id,
            actionOperationId: receipt.deployment.actionOperationId,
            targetLink: link,
            content: receipt.content,
        });
        if (isReinstall) {
            expect(dispatched).toEqual(['build', 'activate:machine-a:successor-v2', 'enroll']);
            expect(receipt.content.machineResults).toEqual([expect.objectContaining({
                machineId: 'machine-a', installationId: 'installation-a-new',
                activation: 'succeeded', currentDeploymentId: 'successor-v2', health: 'healthy',
            })]);
            expect(proof).toEqual({ expectedTargetLinkRevision: link.revision });
        } else {
            expect(dispatched.some(step => step.startsWith('activate:'))).toBe(false);
            expect(dispatched).toEqual(['restore:machine-b:uniform-v1', 'observe:machine-a:uniform-v1', 'enroll']);
            expect(receipt.content.machineResults.every(row => row.currentDeploymentId === 'uniform-v1' && row.health === 'healthy')).toBe(true);
            expect(proof).toEqual({ expectedTargetLinkRevision: link.revision, servingDeploymentId: 'uniform-v1' });
        }
    },
);


it.each(['succeeded', 'failed'] as const)(
    'rolls back a retained folder directly after a failed rejoin (activation %s)',
    async expectedState => {
        const environment = createDeploymentEnvironmentDetailV1();
        const link = environment.targetLinks[0].targetLink;
        const survivor = { machineId: 'nl3', installationId: 'nl3-installation' };
        const returning = { machineId: 'nl1', installationId: 'nl1-installation' };
        link.machines = [survivor.machineId, returning.machineId];
        link.members = [{ ...survivor, state: 'active' }, { ...returning, state: 'joining' }];
        link.activeDeploymentId = 'v2';
        const receipt = createDeploymentReceiptDetailV1();
        receipt.deployment = { ...receipt.deployment, id: 'rollback-v1', targetLinkId: link.id, state: 'queued',
            acceptedExecution: { v: 1, controller: returning, builder: returning } };
        const v1Manifest = `sha256:${'1'.repeat(64)}`;
        const v2Manifest = `sha256:${'2'.repeat(64)}`;
        const source = { kind: 'folder' as const, workspaceId: 'editor-on-nl1', manifestFingerprint: v1Manifest,
            fileCount: 1, totalBytes: 512, excludedPaths: [],
            compose: { path: 'compose.yaml', profiles: [], services: ['app'] } };
        const folderSnapshot = { holder: { serverId: 'home', ...returning, rootPath: '/owned/rollback-v1',
            path: '/owned/rollback-v1/v1.tar' }, sha256: 'a'.repeat(64), sizeBytes: 599 };
        const nativeBasis = { manifestFingerprint: v1Manifest, configInputDigests: [], physicalProjectName: 'qa-site',
            toolVersion: '2.40.1', services: ['app'], profiles: [] };
        receipt.content = DeploymentOwnServerContentV1Schema.parse({
            ...receipt.content, machines: link.machines, buildMachineId: returning.machineId, sourceIntent: source,
            folderSnapshot, onFailure: 'rollbackAll',
            machineResults: link.members.map(({ machineId, installationId }) => ({
                machineId, installationId, steps: [], activation: 'pending', health: 'unknown',
                ...(machineId === survivor.machineId ? { currentDeploymentId: 'v2' } : {}),
            })),
            ownServer: { approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({ v: 1,
                environmentId: environment.environment.id, environmentRevision: environment.environment.revision,
                targetLinkId: link.id, targetLinkRevision: link.revision, sourceIntent: source, ...nativeBasis,
                members: [survivor, returning], bindings: [], ownServer: environment.content.ownServer, images: receipt.content.images,
                runtimeProjections: [survivor, returning].map(member => ({ ...member, ...nativeBasis, platform: 'linux/amd64' })),
            }) },
        });
        // V1, captured by the earlier successful join, has already been staged by rollback preparation.
        // V2 ran only on nl3. The later add of nl1 failed and its v2 source archive is gone.
        const serving = structuredClone(receipt);
        serving.deployment = { ...serving.deployment, id: 'v2', predecessorDeploymentId: 'v1', state: 'running_unverified' };
        serving.content.sourceIntent = { ...source, manifestFingerprint: v2Manifest };
        serving.content.folderSnapshot = { ...folderSnapshot, holder: { ...folderSnapshot.holder, path: '/owned/v2/missing.tar' },
            sha256: 'b'.repeat(64) };
        serving.content.ownServer!.sources = [{ ...survivor, role: 'runtime', deploymentId: 'v2',
            manifestFingerprint: v2Manifest, rootFingerprint: 'root', manifestEntries: [], sharedBinds: [] }];
        const dispatches: string[] = [];
        const running = new Map([[survivor.machineId, 'v2']]);
        const outcome = () => ({ ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision,
            deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state });
        const host: OwnServerDeploymentTargetHostInput = {
            credentials: { token: 'home-boundary', encryption: null }, machineId: returning.machineId,
            serverId: 'home', serverHttpBaseUrl: 'https://home.test',
            async readEnvironment() { return structuredClone(environment); },
            async readReceipt({ deploymentId }) {
                expect(['v2', receipt.deployment.id]).toContain(deploymentId);
                return structuredClone(deploymentId === 'v2' ? serving : receipt);
            },
            async writeTransition(input) {
                expect(input.expectedRevision).toBe(receipt.deployment.revision);
                receipt.content = DeploymentOwnServerContentV1Schema.parse(input.content);
                receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
                return outcome();
            },
            runtime: { async acquire() { throw new Error('Runtime runs at the member boundary'); } },
            async enrollMemberRoutes() {
                dispatches.push('enroll');
                expect(running.get(returning.machineId)).toBe(receipt.deployment.id);
                expect(running.get(survivor.machineId)).toBe(receipt.deployment.id);
                return outcome();
            },
            async dispatchMember({ machineId, phase, selectedDeploymentId }) {
                dispatches.push(`${phase}:${machineId}:${selectedDeploymentId}`);
                if (phase === 'restore' && machineId === returning.machineId) {
                    return { ok: false, errorCode: 'deployment_source_unavailable', error: 'deployment_source_unavailable', effectAttempted: false };
                }
                if (phase === 'activate' && machineId === returning.machineId && expectedState === 'failed') {
                    return { ok: false, errorCode: 'deployment_image_unavailable', error: 'deployment_image_unavailable', effectAttempted: false };
                }
                if (phase === 'activate' || phase === 'restore') {
                    running.set(machineId, selectedDeploymentId);
                    receipt.content.machineResults = receipt.content.machineResults.map(row => row.machineId === machineId ? {
                        ...row, currentDeploymentId: selectedDeploymentId, health: 'healthy',
                        actionOperationId: receipt.deployment.actionOperationId,
                        ...(phase === 'activate' ? { activation: 'succeeded' } : { restoration: 'succeeded' }),
                    } : row);
                    receipt.deployment.revision++;
                }
                return outcome();
            },
        };
        const request: OwnServerDeploymentRequest = {
            actionId: 'deployments.rollback',
            input: { serverId: 'home', environmentId: environment.environment.id, deploymentId: 'v1',
                expectedRevision: environment.environment.revision, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
                requestKey: receipt.deployment.requestKey, contentArtifactId: receipt.deployment.contentArtifactId,
                contentHeaderVersion: 1, contentBodyVersion: 1 },
            receipt: { ...outcome(), state: 'queued' },
            context: { surface: 'ui', runtimeAccountId: 'requester',
                operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } },
        };
        const runRollback = () => executeOwnServerRollout(host, request, {
            ...structuredClone({ environment, link, receipt, servingReceipt: serving }),
            retainedSourceIntent: null, signal: new AbortController().signal,
        });
        await expect(runRollback()).resolves.toMatchObject({ ok: true, state: expectedState });
        if (expectedState === 'succeeded') {
            expect(dispatches).toEqual(['observe:nl3:v2', 'activate:nl3:rollback-v1', 'activate:nl1:rollback-v1', 'enroll']);
            expect(readDeploymentUniformTargetLinkRevisionV1({ deploymentId: receipt.deployment.id,
                actionOperationId: receipt.deployment.actionOperationId, targetLink: link, content: receipt.content }))
                .toEqual({ expectedTargetLinkRevision: link.revision });
        } else {
            expect(receipt.content.failure).toMatchObject({ phase: 'activate', code: 'deployment_image_unavailable' });
            expect(running).toEqual(new Map([[survivor.machineId, 'v2']]));
            expect(dispatches).toContain('restore:nl3:v2');
            expect(dispatches).not.toContain('restore:nl1:v2');
            expect(dispatches).not.toContain('enroll');
        }
        const terminalDispatches = [...dispatches];
        await expect(runRollback()).resolves.toMatchObject({ ok: true, state: expectedState });
        expect(dispatches).toEqual(terminalDispatches);
    },
);

function buildScenario() {
    const environment = createDeploymentEnvironmentDetailV1();
    environment.content.ownServer = OwnServerEnvironmentConfigurationV1Schema.parse({
        ...environment.content.ownServer,
        autoRestorePreviousRelease: false,
    });
    const link = environment.targetLinks[0].targetLink;
    link.machines = ['machine-a'];
    link.members = [{ machineId: 'machine-a', installationId: 'installation-a', state: 'active' }];
    delete link.activeDeploymentId;
    const receipt = createDeploymentReceiptDetailV1();
    receipt.deployment = {
        ...receipt.deployment,
        id: 'candidate',
        state: 'queued',
        revision: 1,
        targetLinkId: link.id,
        acceptedExecution: {
            v: 1,
            controller: { machineId: environment.environment.controllerMachineId, installationId: 'installation-a' },
            builder: { machineId: 'machine-a', installationId: 'installation-a' },
        },
    };
    const nativeBasis = {
        manifestFingerprint: 'native-manifest',
        configInputDigests: [],
        physicalProjectName: 'native-project',
        toolVersion: '2.39.4',
        services: ['app'],
        profiles: [],
    };
    const builtImages = [{
        service: 'app',
        platform: 'linux/amd64',
        configDigest: `sha256:${'b'.repeat(64)}`,
        manifestDigest: `sha256:${'c'.repeat(64)}`,
    }];
    receipt.content = DeploymentOwnServerContentV1Schema.parse({
        ...receipt.content,
        machines: ['machine-a'],
        buildMachineId: 'machine-a',
        onFailure: 'rollbackAll',
        images: builtImages,
        ownServer: {
            approvedInputBasis: OwnServerDeploymentInputBasisV1Schema.parse({
                v: 1,
                environmentId: environment.environment.id,
                environmentRevision: environment.environment.revision,
                targetLinkId: link.id,
                targetLinkRevision: link.revision,
                sourceIntent: receipt.content.sourceIntent,
                ...nativeBasis,
                members: link.members.map(({ machineId, installationId }) => ({ machineId, installationId })),
                bindings: [],
                ownServer: environment.content.ownServer,
                images: builtImages,
                runtimeProjections: [{ machineId: 'machine-a', installationId: 'installation-a', ...nativeBasis, platform: 'linux/amd64' }],
            }),
            buildSecretRevisions: [],
            imageArchives: [{
                image: builtImages[0],
                holder: { serverId: 'home', machineId: 'machine-a', installationId: 'installation-a', rootPath: '/owned/archives', path: '/owned/archives/app.tar' },
                sizeBytes: 1,
                sha256: 'a'.repeat(64),
            }],
        },
        machineResults: [{
            machineId: 'machine-a',
            installationId: 'installation-a',
            activation: 'pending',
            health: 'unknown',
            steps: [],
        }],
    });
    const request: OwnServerDeploymentRequest = {
        actionId: 'deployments.deploy',
        input: {
            serverId: 'home',
            environmentId: environment.environment.id,
            expectedRevision: environment.environment.revision,
            targetLinkId: link.id,
            expectedTargetLinkRevision: link.revision,
            requestKey: 'rollout-authoritative-write',
            contentArtifactId: receipt.deployment.contentArtifactId,
            contentHeaderVersion: 1,
            contentBodyVersion: 1,
        },
        receipt: {
            ok: true,
            environmentId: environment.environment.id,
            revision: environment.environment.revision,
            deploymentId: receipt.deployment.id,
            deploymentRevision: receipt.deployment.revision,
            state: 'queued',
        },
        context: { operationAcceptance: { operationId: receipt.deployment.actionOperationId, accept() {} } },
    };
    return { environment, link, receipt, request };
}

it('consumes authoritative writeTransition results directly and keeps reconciliation reads for uncertain or non-running outcomes', async () => {
    const lostAck = () => projectDeploymentTransitionOutcomeUnknownForHost(
        Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    );

    // 1. rejectBeforeEffects: authoritative 'failed' / 'cancelled' results require 0 readReceipt calls;
    //    lost-ACK ('outcome_unknown') reconciles via readReceipt (resolving committed settlement or preserving outcome_unknown).
    for (const mode of ['failed', 'cancelled', 'lostAckCommitted', 'lostAckUnresolved'] as const) {
        const { environment, link, receipt, request } = buildScenario();
        const projectedLostAck = lostAck();
        let readReceiptCalls = 0;
        const host: OwnServerDeploymentTargetHostInput = {
            credentials: { token: 'rollout-token', encryption: null },
            machineId: 'machine-a',
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            async readEnvironment() { return structuredClone(environment); },
            async readReceipt() { readReceiptCalls += 1; return structuredClone(receipt); },
            async readMemberVersions() {
                return [{ machineId: 'machine-a', installationId: 'installation-a', activation: 'pending', health: 'unknown', currentDeploymentId: 'prior-serving', steps: [] }];
            },
            async writeTransition(input) {
                if (input.expectedRevision !== receipt.deployment.revision) {
                    return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
                }
                if (mode === 'lostAckUnresolved') return projectedLostAck;
                const settledState = mode === 'cancelled' ? 'cancelled' : 'failed';
                receipt.deployment = { ...receipt.deployment, state: settledState, revision: receipt.deployment.revision + 1 };
                receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
                if (mode === 'lostAckCommitted') return projectedLostAck;
                return {
                    ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: settledState,
                };
            },
            async dispatchMember() { throw new Error('dispatchMember should not run before rejection'); },
            runtime: { async acquire() { throw new Error('runtime unused'); } },
        };
        const outcome = await executeOwnServerRollout(host, request, {
            environment, link, receipt, servingReceipt: null, retainedSourceIntent: null, signal: new AbortController().signal,
        });
        if (mode === 'failed') {
            expect(readReceiptCalls).toBe(0);
            expect(outcome).toMatchObject({ ok: false, errorCode: 'rollback_image_unavailable' });
        } else if (mode === 'cancelled') {
            expect(readReceiptCalls).toBe(0);
            expect(outcome).toMatchObject({ ok: true, state: 'cancelled', deploymentRevision: 2 });
        } else if (mode === 'lostAckCommitted') {
            expect(readReceiptCalls).toBe(1);
            expect(outcome).toMatchObject({ ok: false, errorCode: 'rollback_image_unavailable' });
        } else {
            expect(readReceiptCalls).toBe(1);
            expect(outcome).toEqual(projectedLostAck);
        }
    }

    // 2. preserveFailure: authoritative 'running' write consumes result directly (0 extra readReceipt);
    //    real lost-ACK ('outcome_unknown') reconciles via readReceipt so committed revisions advance for the final CAS,
    //    and unresolved lost-ACK with a late commit after readReceipt propagates the original diagnostic without a second write.
    for (const mode of ['running', 'lostAckCommitted', 'lostAckUnresolvedLateCommit'] as const) {
        const { environment, link, receipt, request } = buildScenario();
        receipt.content.onFailure = 'keepPartial';
        const projectedLostAck = lostAck();
        let readReceiptCalls = 0;
        let runningWrites = 0;
        let writeCalls = 0;
        const host: OwnServerDeploymentTargetHostInput = {
            credentials: { token: 'rollout-token', encryption: null },
            machineId: 'machine-a',
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            async readEnvironment() { return structuredClone(environment); },
            async readReceipt() {
                readReceiptCalls += 1;
                const snapshot = structuredClone(receipt);
                // Simulate the first write committing on Home right after the reconciliation read returns pre-write state.
                if (mode === 'lostAckUnresolvedLateCommit' && readReceiptCalls === 2) {
                    receipt.deployment.revision += 1;
                }
                return snapshot;
            },
            async writeTransition(input) {
                writeCalls += 1;
                if (input.expectedRevision !== receipt.deployment.revision) {
                    return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
                }
                const isPreserveWrite = input.state === 'running' && ++runningWrites === 2;
                if (isPreserveWrite && mode === 'lostAckUnresolvedLateCommit') return projectedLostAck;
                receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
                receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
                if (isPreserveWrite && mode === 'lostAckCommitted') return projectedLostAck;
                return {
                    ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: input.state,
                };
            },
            async dispatchMember() {
                return { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' };
            },
            runtime: { async acquire() { throw new Error('runtime unused'); } },
        };
        const outcome = await executeOwnServerRollout(host, request, {
            environment, link, receipt, servingReceipt: null, retainedSourceIntent: null, signal: new AbortController().signal,
        });
        if (mode === 'running') {
            // 1 readReceipt after dispatchMember (child proof), 0 redundant readReceipt after preserveFailure writeTransition.
            expect(readReceiptCalls).toBe(1);
            expect(writeCalls).toBe(3);
            expect(outcome).toMatchObject({ ok: true, state: 'failed' });
        } else if (mode === 'lostAckCommitted') {
            // 1 readReceipt after dispatchMember + 1 reconciliation readReceipt after lost ACK -> final CAS succeeds.
            expect(readReceiptCalls).toBe(2);
            expect(writeCalls).toBe(3);
            expect(outcome).toMatchObject({ ok: true, state: 'failed' });
        } else {
            // 1 readReceipt after dispatchMember + 1 reconciliation readReceipt (pre-write, followed by late commit) ->
            // propagates original typed outcome_unknown without issuing a second write('outcome_unknown') or deployment_conflict.
            expect(readReceiptCalls).toBe(2);
            expect(writeCalls).toBe(2);
            expect(outcome).toEqual(projectedLostAck);
        }
    }

    // 3. compensation (rollbackAll): unresolved lost-ACK during preserveFailure on restore propagates original
    //    diagnostic immediately without dispatching the next member or issuing a final 'failed' write.
    {
        const { environment, link, receipt, request } = buildScenario();
        environment.content.ownServer = OwnServerEnvironmentConfigurationV1Schema.parse({
            ...environment.content.ownServer,
            autoRestorePreviousRelease: true,
        });
        link.machines = ['machine-a', 'machine-b'];
        link.members = [
            { machineId: 'machine-a', installationId: 'installation-a', state: 'active' },
            { machineId: 'machine-b', installationId: 'installation-b', state: 'active' },
        ];
        link.activeDeploymentId = 'uniform-v1';
        receipt.content.machines = [...link.machines];
        receipt.content.machineResults = link.members.map(({ machineId, installationId }) => ({
            machineId, installationId, activation: 'pending' as const, health: 'unknown' as const, steps: [],
        }));
        const serving = structuredClone(receipt);
        serving.deployment = { ...serving.deployment, id: 'uniform-v1', state: 'succeeded', revision: 1 };
        const projectedLostAck = lostAck();
        const dispatchedPhases: string[] = [];
        let writeCalls = 0;
        let runningWrites = 0;
        let reconcileReadHit = false;
        const host: OwnServerDeploymentTargetHostInput = {
            credentials: { token: 'rollout-token', encryption: null },
            machineId: 'machine-a',
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            async readEnvironment() { return structuredClone(environment); },
            async readReceipt({ deploymentId }) {
                if (deploymentId === 'uniform-v1') return structuredClone(serving);
                const snapshot = structuredClone(receipt);
                if (reconcileReadHit) {
                    reconcileReadHit = false;
                    // Late commit right after reconciliation read returns pre-write state.
                    receipt.deployment.revision += 1;
                }
                return snapshot;
            },
            async writeTransition(input) {
                writeCalls += 1;
                if (input.expectedRevision !== receipt.deployment.revision) {
                    return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
                }
                // runningWrites: 1=start, 2=preserveFailure(activate), 3=preserveFailure(restore machine-a) -> lost ACK.
                if (input.state === 'running' && ++runningWrites === 3) {
                    reconcileReadHit = true;
                    return projectedLostAck;
                }
                receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
                receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
                return {
                    ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: input.state,
                };
            },
            async dispatchMember(input) {
                dispatchedPhases.push(`${input.phase}:${input.machineId}`);
                if (input.phase === 'observe') {
                    return {
                        ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                        deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: 'running',
                    };
                }
                return { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' };
            },
            runtime: { async acquire() { throw new Error('runtime unused'); } },
        };
        const outcome = await executeOwnServerRollout(host, request, {
            environment, link, receipt, servingReceipt: serving, retainedSourceIntent: null, signal: new AbortController().signal,
        });
        expect(dispatchedPhases).toEqual(['observe:machine-a', 'observe:machine-b', 'activate:machine-a', 'restore:machine-a']);
        expect(writeCalls).toBe(3);
        expect(outcome).toEqual(projectedLostAck);
    }

    // 4. dispatch failure enrichment: authoritative 'running' write consumes result directly (0 extra readReceipt);
    //    real lost-ACK ('outcome_unknown') reconciles via readReceipt so the final CAS succeeds.
    for (const mode of ['running', 'lostAckCommitted'] as const) {
        const { environment, link, receipt, request } = buildScenario();
        receipt.content.onFailure = 'keepPartial';
        const projectedLostAck = lostAck();
        let readReceiptCalls = 0;
        let runningWrites = 0;
        const host: OwnServerDeploymentTargetHostInput = {
            credentials: { token: 'rollout-token', encryption: null },
            machineId: 'machine-a',
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            async readEnvironment() { return structuredClone(environment); },
            async readReceipt() { readReceiptCalls += 1; return structuredClone(receipt); },
            async writeTransition(input) {
                if (input.expectedRevision !== receipt.deployment.revision) {
                    return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
                }
                const isEnrichWrite = input.state === 'running' && ++runningWrites === 2;
                receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
                receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
                if (isEnrichWrite && mode === 'lostAckCommitted') return projectedLostAck;
                return {
                    ok: true, environmentId: environment.environment.id, revision: environment.environment.revision,
                    deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: input.state,
                };
            },
            async dispatchMember() {
                // Member authored a failed row and basic failure on Home before transport returned richer diagnostic.
                receipt.deployment.revision += 1;
                receipt.content.machineResults = [{
                    machineId: 'machine-a', installationId: 'installation-a',
                    actionOperationId: receipt.deployment.actionOperationId,
                    activation: 'failed', health: 'unknown', steps: [],
                }];
                receipt.content.failure = { code: 'deployment_health_failed', phase: 'activate' };
                return {
                    ok: false, errorCode: 'deployment_health_failed', error: 'deployment_health_failed',
                    failureCause: { phase: 'deployment.activate', errorCode: 'deployment_health_failed', errorClass: 'Error', httpStatus: null },
                };
            },
            runtime: { async acquire() { throw new Error('runtime unused'); } },
        };
        const outcome = await executeOwnServerRollout(host, request, {
            environment, link, receipt, servingReceipt: null, retainedSourceIntent: null, signal: new AbortController().signal,
        });
        expect(readReceiptCalls).toBe(mode === 'running' ? 1 : 2);
        expect(outcome).toMatchObject({ ok: true, state: 'failed' });
        expect(receipt.content.failure?.failureCause?.phase).toBe('deployment.activate');
    }
});

it('records unhealthy activation before dispatching a restoration whose answer is lost', async () => {
    const { environment, link, receipt, request } = buildScenario();
    environment.content.ownServer = OwnServerEnvironmentConfigurationV1Schema.parse({
        ...environment.content.ownServer, autoRestorePreviousRelease: true,
    });
    link.activeDeploymentId = 'serving';
    const serving = structuredClone(receipt);
    serving.deployment = { ...serving.deployment, id: 'serving', state: 'succeeded' };
    const answer = () => ({ ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision,
        deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state });
    let failureAtRestore: typeof receipt.content.failure;
    const host: OwnServerDeploymentTargetHostInput = {
        credentials: { token: 'rollout-token', encryption: null }, machineId: 'machine-a', serverId: 'home',
        serverHttpBaseUrl: 'https://home.test',
        async readEnvironment() { return structuredClone(environment); },
        async readReceipt({ deploymentId }) { return structuredClone(deploymentId === 'serving' ? serving : receipt); },
        async writeTransition(input) {
            if (input.expectedRevision !== receipt.deployment.revision) {
                return { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
            }
            receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
            receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
            return answer();
        },
        async dispatchMember({ phase }) {
            if (phase === 'restore') {
                failureAtRestore = receipt.content.failure;
                return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown' };
            }
            if (phase === 'activate') {
                receipt.deployment.revision++;
                receipt.content.machineResults = [{ machineId: 'machine-a', installationId: 'installation-a',
                    actionOperationId: receipt.deployment.actionOperationId, steps: [], activation: 'succeeded',
                    health: 'unhealthy', currentDeploymentId: receipt.deployment.id }];
            }
            return answer();
        },
        runtime: { async acquire() { throw new Error('runtime unused'); } },
    };
    await expect(executeOwnServerRollout(host, request, {
        environment, link, receipt: structuredClone(receipt), servingReceipt: serving, retainedSourceIntent: null,
        signal: new AbortController().signal,
    })).resolves.toMatchObject({ ok: true, state: 'failed' });
    expect(failureAtRestore).toMatchObject({ code: 'deployment_health_failed', phase: 'activate' });
    expect(receipt.content.failure).toMatchObject({ code: 'deployment_health_failed', phase: 'activate' });
    expect(receipt.content.machineResults[0].restoration).toBe('outcome_unknown');
    expect(projectDeploymentReceiptFactsV1(receipt).restoration).toEqual({ kind: 'outcome_unknown' });
});

it.each(['succeeds', 'is unhealthy', 'was superseded'] as const)('takes its deploy up again when Home lost sight of this computer meanwhile (%s)', async scenario => {
    const { environment, link, receipt, request } = buildScenario();
    environment.content.ownServer = OwnServerEnvironmentConfigurationV1Schema.parse({ ...environment.content.ownServer, autoRestorePreviousRelease: true });
    link.activeDeploymentId = 'serving';
    const serving = structuredClone(receipt);
    serving.deployment = { ...serving.deployment, id: 'serving', state: 'succeeded' };
    const states: string[] = [];
    const phases: string[] = [];
    const refused = { ok: false as const, errorCode: 'deployment_conflict', error: 'deployment_conflict' };
    const answer = () => ({ ok: true as const, environmentId: environment.environment.id, revision: environment.environment.revision,
        deploymentId: receipt.deployment.id, deploymentRevision: receipt.deployment.revision, state: receipt.deployment.state });
    const host: OwnServerDeploymentTargetHostInput = {
        credentials: { token: 'rollout-token', encryption: null }, machineId: 'machine-a', serverId: 'home', serverHttpBaseUrl: 'https://home.test',
        async readEnvironment() { return structuredClone(environment); },
        async readReceipt({ deploymentId }) { return structuredClone(deploymentId === 'serving' ? serving : receipt); },
        // Home: an unknown receipt only runs again, and not once a newer one exists.
        async writeTransition(input) {
            if (input.expectedRevision !== receipt.deployment.revision) return refused;
            if (receipt.deployment.state === 'outcome_unknown' && (input.state !== 'running' || scenario === 'was superseded')) return refused;
            receipt.deployment = { ...receipt.deployment, state: input.state, revision: receipt.deployment.revision + 1 };
            receipt.content = DeploymentOwnServerContentV1Schema.parse(structuredClone(input.content));
            states.push(input.state);
            return answer();
        },
        async dispatchMember({ phase }) {
            phases.push(phase);
            if (phase === 'observe') return answer();
            const healthy = scenario !== 'is unhealthy';
            const row = { machineId: 'machine-a', installationId: 'installation-a', actionOperationId: receipt.deployment.actionOperationId, steps: [] };
            // The computer is out of reach during the health check and again during a rollback, then the machine records what it did.
            receipt.deployment = { ...receipt.deployment, state: 'outcome_unknown', revision: receipt.deployment.revision + 1 };
            receipt.content.machineResults = [phase === 'restore'
                ? { ...row, activation: 'failed', health: 'healthy', restoration: 'succeeded', currentDeploymentId: 'serving' }
                : { ...row, activation: healthy ? 'succeeded' : 'failed', health: healthy ? 'healthy' : 'unhealthy', currentDeploymentId: receipt.deployment.id }];
            receipt.deployment = { ...receipt.deployment, revision: receipt.deployment.revision + 1 };
            return phase === 'restore' || healthy ? answer()
                : { ok: false, errorCode: 'deployment_health_failed', error: 'deployment_health_failed' };
        },
        runtime: { async acquire() { throw new Error('runtime unused'); } },
    };
    const outcome = await executeOwnServerRollout(host, request, {
        environment, link, receipt: structuredClone(receipt), servingReceipt: serving, retainedSourceIntent: null, signal: new AbortController().signal,
    });
    const state = scenario === 'succeeds' ? 'succeeded' : scenario === 'is unhealthy' ? 'failed' : 'outcome_unknown';
    expect(outcome).toMatchObject({ ok: true, state });
    expect(receipt.deployment.state).toBe(state);
    expect(phases).toEqual(scenario === 'is unhealthy' ? ['observe', 'activate', 'restore'] : ['observe', 'activate']);
    if (scenario === 'was superseded') expect(states).toEqual(['running']);
    else expect(states.slice(0, 2)).toEqual(['running', 'running']);
});
