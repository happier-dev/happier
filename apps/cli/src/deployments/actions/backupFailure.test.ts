import { afterEach, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { withTempDir } from '@/testkit/fs/tempDir';
import * as identityStore from '@/daemon/identity/store';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDeploymentRestoreActionForHost } from './restore';
import { createDeploymentBackupActionForHost } from './backups';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

afterEach(() => vi.restoreAllMocks());

it('retains the Environment of a pre-stop backup failure, a restore refusal and a successful verify', async () => {
    await withTempDir('backup-operation-environment-', async root => {
        const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
        vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
        const serverId = 'home';
        const machineId = 'machine';
        const accountId = 'account';
        const environmentId = 'shop';
        const target = { serverId, machineId, environmentId, installationId: identity.installationId,
            targetLinkId: 'target', deploymentId: 'serving-deployment', expectedRevision: 1 };
        const backupInput = { ...target, configRevision: 1 };
        const snapshotId = 'c'.repeat(64);
        const repositoryId = 'a'.repeat(64);
        const exactRef = { kind: 'deployment' as const, serverId, environmentId, deploymentId: target.deploymentId };
        const environmentRef = { kind: 'deploymentEnvironment', serverId, environmentId };
        let next = 0;
        const runtime = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => accountId,
            generateOperationId: () => `operation-${++next}` });
        const host = { serverId, machineId, assertCurrent: async () => {},
            readBackupOperations: (input: typeof backupInput) => runtime.readDeploymentBackupOperations({ target: input }) };
        let sourceRunning = false;
        const executor = createActionExecutor({
            resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(
                async () => { throw new Error('Already has the Environment approval summary'); },
                async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'project', purpose: 'standard' } })),
            deploymentBackupAction: createDeploymentBackupActionForHost({ ...host, async backup(request) {
                const operationId = request.context.operationAcceptance!.operationId;
                if (request.actionId === DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1) {
                    if (!sourceRunning) throw Object.assign(new Error('Source is stopped'), { code: 'backup_source_not_running', step: 'source' });
                    request.context.operationOwnerUpdate?.update({ domainRef: exactRef });
                    return { kind: 'verified', operationId, manifests: [{
                        schemaVersion: 1, environmentId, sourceId: 'database', kind: 'dump', configRevision: 1, repositoryId,
                        producerChecksumSha256: 'b'.repeat(64),
                        snapshot: { snapshotId, treeId: 'd'.repeat(64), hostname: 'host', time: '2026-11-04T10:00:00Z', paths: ['database.dump'], tags: [] },
                        totalBytesProcessed: 10, totalFilesProcessed: 1,
                    }] };
                }
                if (request.actionId === DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1) {
                    return { kind: 'verified', operationId, backupOperationId: request.input.backupOperationId,
                        environmentId, configRevision: 1, repositoryId, snapshotId, level: request.input.level, verified: true };
                }
                throw new Error('Unexpected native backup request');
            } }),
            deploymentRestore: createDeploymentRestoreActionForHost({ ...host,
                async restore() { throw new TypeError('Restore destination unavailable'); } }),
        });
        const context = { surface: 'cli' as const, authority: 'present_user' as const, serverId,
            runtimeAccountId: accountId, bypassApprovals: true };
        const run = async (actionId: ActionId, input: unknown) => {
            const result = await runtime.runActionOperation({ actionId, input, context,
                execute: admitted => executor.execute(actionId, input, admitted) });
            const operationId = `operation-${next}`;
            const wire = ActionOperationGetV1ResponseSchema.parse(await runtime.handlers.getV2({ operationId }));
            if (wire.kind !== 'found') throw new Error(`Missing operation ${operationId}`);
            return { result, snapshot: wire.operation };
        };
        const failed = await run(DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, backupInput);
        const restore = await run(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, { ...target, mode: 'prepare',
            source: { kind: 'repository', snapshotId } });
        sourceRunning = true;
        const retry = await run(DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, backupInput);
        const verify = await run(DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1, { ...backupInput, snapshotId,
            backupOperationId: retry.snapshot.operationId, level: 'manifestReadBack' });
        expect(failed.result).toMatchObject({ ok: false, errorCode: 'backup_source_not_running' });
        expect(restore.result).toMatchObject({ ok: false, errorCode: 'action_failed' });
        expect(retry.result).toMatchObject({ ok: true });
        expect(verify.result).toMatchObject({ ok: true });
        expect(failed.snapshot).toMatchObject({ state: 'failed', domainRef: environmentRef });
        expect(restore.snapshot).toMatchObject({ state: 'failed', domainRef: environmentRef });
        expect(retry.snapshot).toMatchObject({ state: 'succeeded', domainRef: exactRef });
        expect(verify.snapshot).toMatchObject({ state: 'succeeded', domainRef: environmentRef });
    });
});

it('projects an unexpected backup failure with its native step', async () => {
    const identity = await withTempDir('backup-admission-', async root =>
        await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json')));
    vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
    const backup = createDeploymentBackupActionForHost({
        serverId: 'home', machineId: 'machine', assertCurrent: async () => {},
        readBackupOperations: async () => { throw new TypeError('Unreadable backup history'); },
        backup: async () => { throw new Error('Native backup must not run for a history read'); },
    });
    await expect(backup('deployments.backups.history', { serverId: 'home', environmentId: 'environment',
        machineId: 'machine', installationId: identity.installationId, targetLinkId: 'target',
        deploymentId: 'deployment', expectedRevision: 1, configRevision: 1 }, {}))
        .resolves.toMatchObject({ ok: false, errorCode: 'action_failed',
            details: { step: 'native', code: 'action_failed' } });
});

it('names a failed backup as a backup and keeps the service that was not running', async () => {
    const identity = await withTempDir('backup-failure-', async root =>
        await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json')));
    vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
    const run = (error: Error) => createDeploymentBackupActionForHost({ serverId: 'home', machineId: 'machine', assertCurrent: async () => {},
        // The Machine's native run is the boundary.
        backup: async () => { throw error; } })('deployments.backups.run', { serverId: 'home', environmentId: 'environment',
        machineId: 'machine', installationId: identity.installationId, targetLinkId: 'target', deploymentId: 'deployment',
        expectedRevision: 1, configRevision: 1 }, { operationAcceptance: { actionId: 'deployments.backups.run', operationId: 'run', accept() {} } });
    const missing = await run(Object.assign(new Error('x'), { code: 'backup_source_not_running', step: 'source',
        details: { missingServices: ['database-2'] } }));
    expect(missing).toMatchObject({ ok: false, errorCode: 'backup_source_not_running', details: { missingServices: ['database-2'] } });
    const native = await run(Object.assign(new Error('x'), { code: 'native_failed', step: 'backupStdin' }));
    expect(native).toMatchObject({ ok: false, errorCode: 'backup_failed', details: { step: 'backupStdin', code: 'backup_failed' } });
    expect(JSON.stringify(native)).not.toMatch(/deployment log/i);
});

it('preserves the receipt owner’s typed unavailability through restore and backup history', async () => {
    await withTempDir('backup-history-refusal-', async root => {
        const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
        // Installation identity is the filesystem boundary; receipt scope and reads remain real.
        vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
        const runtime = createHostActionOperationRuntime({ serverId: 'home', machineId: 'machine',
            resolveAccountId: async () => 'account', projectOpenReceiptPersistence: null });
        const host = { serverId: 'home', machineId: 'machine', assertCurrent: async () => {},
            readBackupOperations: (target: Parameters<typeof runtime.readDeploymentBackupOperations>[0]['target']) =>
                runtime.readDeploymentBackupOperations({ target }) };
        const input = { serverId: 'home', environmentId: 'environment', machineId: 'machine',
            installationId: identity.installationId, targetLinkId: 'target', deploymentId: 'deployment', expectedRevision: 1 };
        const restore = createDeploymentRestoreActionForHost({ ...host,
            restore: async () => { throw new Error('Native restore must not run without receipt history'); } });
        const restored = await restore({ ...input, mode: 'prepare',
            source: { kind: 'repository', snapshotId: 'snapshot', backupOperationId: 'backup-operation' } },
        { operationAcceptance: { actionId: 'deployments.backups.restore', operationId: 'restore-operation', accept() {} } });
        const backup = createDeploymentBackupActionForHost({ ...host,
            backup: async () => { throw new Error('Native backup must not run for a history read'); } });
        const history = await backup('deployments.backups.history', { ...input, configRevision: 1 }, {});
        for (const result of [restored, history]) {
            expect(result).toMatchObject({ ok: false, errorCode: 'action_operation_unavailable',
                failureCause: { errorCode: 'action_operation_unavailable' } });
            expect(JSON.stringify(result)).not.toContain('Action operation receipt storage');
        }
    });
});
