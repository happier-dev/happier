import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { DeploymentBackupRunResultV1Schema, type DeploymentBackupRestorePrepareInputV1, type DeploymentMysqlBackupV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentRestoreMysqlDestinationV1 } from '@happier-dev/deployments/contracts/v1';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import * as identityStore from '@/daemon/identity/store';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createDeploymentRestoreActionForHost } from './restore';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

it('restores MySQL only from the requester’s retained Run for this Environment into the reviewed fresh target', async () => {
    await withTempDir('mysql-restore-admission-', async root => {
        const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
        const { installationId } = identity;
        vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        const installation = vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
        try {
            const target = { serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId,
                targetLinkId: 'own-server', deploymentId: 'current-deployment' };
            const requester = 'requester';
            const custodian = 'installed-account';
            const operations = createHostActionOperationRuntime({ machineId: target.machineId, serverId: target.serverId,
                custodyBinding: { serverId: target.serverId, installationId }, resolveAccountId: async () => custodian });
            const source = { schemaVersion: 1, kind: 'dump', environmentId: target.environmentId, sourceId: 'mysql-source',
                configRevision: 1, repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
                snapshot: { snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'host', time: '2026-11-28T00:00:00Z',
                    paths: ['/database.sql'], tags: [] }, totalBytesProcessed: 100, totalFilesProcessed: 1,
                mysql: { family: 'mysql', version: '8.4.0', imageConfigDigest: `sha256:${'e'.repeat(64)}`,
                    objects: { tables: ['accounts'], views: [], triggers: [], procedures: [], functions: [], events: [] } } } satisfies DeploymentMysqlBackupV1['source'];
            const capture = { source, sourceFormat: 'mysqlSql', target: { service: 'mysql', adapter: 'mysql-v1', database: 'app' },
                configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage',
                    config: {}, credentialBindings: [], sources: [{ kind: 'dump', sourceId: source.sourceId,
                        service: 'mysql', consistency: 'logical' }], ownership: { environmentId: target.environmentId, prefix: 'environment' },
                    retention: { kind: 'keepEverything' } }, repository: { repository: '/repository' } } satisfies DeploymentMysqlBackupV1;
            const backupResult = (operationId: string, includeCapture = true) => DeploymentBackupRunResultV1Schema.parse({
                kind: 'verified', operationId, manifests: [source], ...(includeCapture ? { restoreCaptures: [capture] } : {}),
            });
            const recordRun = (accountId: string, operationId: string, includeCapture = true) => {
                operations.store.create({ operationId, actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, title: 'Back up database',
                    scope: { accountId, machineId: target.machineId }, cancellation: 'supported',
                    inputIdentity: JSON.stringify({ ...target, deploymentId: 'backup-deployment', expectedRevision: 1, configRevision: 1 }) });
                const result = backupResult(operationId, includeCapture);
                operations.store.succeed(operationId, result);
                return result;
            };
            const run = recordRun(requester, 'authorized-run');
            const othersRun = recordRun(custodian, 'other-account-run');
            recordRun(requester, 'run-without-capture', false);

            const restoreInput = { ...target, expectedRevision: 2, mode: 'prepare',
                source: { kind: 'repository', snapshotId: source.snapshot.snapshotId, backupOperationId: run.operationId },
                destination: { kind: 'freshDatabase', service: 'mysql', database: 'app' },
            } satisfies DeploymentBackupRestorePrepareInputV1;
            const nativeDestination = { ...capture.target, environmentId: target.environmentId, revision: restoreInput.expectedRevision,
                family: 'mysql', targetName: 'private-mysql', volumeName: 'private-data', hasMeaningfulData: false,
            } satisfies DeploymentRestoreMysqlDestinationV1;
            const native = { prepared: { kind: 'prepared', operationId: 'prepare-restore', source, sourceFormat: 'mysqlSql',
                destination: nativeDestination, repository: capture.repository }, configuration: capture.configuration } as const;
            const nativeCalls: string[] = [];
            const restore = createDeploymentRestoreActionForHost({ ...target, assertCurrent: async () => {},
                readBackupOperations: (requestTarget, context) => operations.readDeploymentBackupOperations({ target: requestTarget, context }),
                readPreparation: (operationId, context) => operations.readRestorePreparation({ operationId, context }),
                // The native process boundary reports its prepared private target and completed engine verification.
                async restore(request) {
                    nativeCalls.push(request.input.mode);
                    if (request.input.mode === 'prepare') return { ...native, kind: 'prepared' };
                    expect(request.prepared).toEqual(native);
                    return { kind: 'restored', verified: true, nextAction: 'none', source, steps: [], destination: nativeDestination };
                },
            });
            const executor = createActionExecutor({ deploymentRestore: restore, prepareDeploymentRestore: restore.prepare,
                // The real Action approval scope resolves against the Home HTTP boundary.
                resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Unexpected full Environment read'); },
                    async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'source', purpose: 'standard' } })),
            });
            const scope = { accountId: requester, machineId: target.machineId };
            const context = (operationId: string): ActionExecutorContext => ({
                surface: 'cli', authority: 'present_user', serverId: target.serverId, runtimeAccountId: requester, bypassApprovals: true,
                machineAdmission: { actorAccountId: requester, custodianAccountId: custodian, machineId: target.machineId,
                    installationId, role: 'manage', encryptionMode: 'plain' },
                operationAcceptance: { actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, operationId, accept() {} },
            });
            const execute = (input: unknown, operationId: string) => executor.execute(DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, input, context(operationId));
            const prepared = await execute(restoreInput, 'prepare-restore');
            expect(prepared).toMatchObject({ ok: true, result: { kind: 'prepared', evidence: { native } } });
            if (!prepared.ok) throw new Error('Expected the positive receipt to prepare');
            operations.store.create({ operationId: 'prepare-restore', actionId: DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1,
                title: 'Prepare restore', scope, cancellation: 'supported', inputIdentity: JSON.stringify(restoreInput) });
            operations.store.succeed('prepare-restore', prepared.result);
            const confirmInput = { ...restoreInput, mode: 'confirm', prepareOperationId: 'prepare-restore' };
            await expect(execute({ ...confirmInput, destination: { ...restoreInput.destination, service: 'other' } }, 'changed-target'))
                .resolves.toMatchObject({ ok: false, errorCode: 'stale_input' });
            await expect(execute({ ...confirmInput, source: { ...restoreInput.source, snapshotId: 'f'.repeat(64) } }, 'changed-snapshot'))
                .resolves.toMatchObject({ ok: false, errorCode: 'stale_input' });
            await expect(execute(confirmInput, 'confirm-restore')).resolves.toMatchObject({ ok: true,
                result: { kind: 'restored', verified: true, nextAction: 'none', evidence: { destination: nativeDestination } } });

            for (const [name, input, errorCode] of [
                ['carried', { ...restoreInput, source: { ...restoreInput.source, backup: run } }, 'unsupported_action'],
                ['other-account', { ...restoreInput, source: { ...restoreInput.source, backupOperationId: othersRun.operationId } }, 'backup_required'],
                ['copy', { ...restoreInput, source: { ...restoreInput.source, backupOperationId: othersRun.operationId, backup: othersRun,
                    origin: { environmentId: 'other-environment', targetLinkId: target.targetLinkId } } }, 'unsupported_action'],
                ['no-run', { ...restoreInput, source: { kind: 'repository', snapshotId: source.snapshot.snapshotId } }, 'backup_required'],
                ['missing-capture', { ...restoreInput, source: { ...restoreInput.source, backupOperationId: 'run-without-capture' } }, 'backup_required'],
                ['incumbent', { ...restoreInput, destination: { ...restoreInput.destination, kind: 'database' } }, 'unsupported_action'],
                ['upload', { ...restoreInput, source: { kind: 'upload', transferId: 'upload' } }, 'unsupported_action'],
                ['recover', { ...restoreInput, mode: 'recover', operationId: 'confirm-restore' }, 'unsupported_action'],
                ['incumbent-data-check', { ...confirmInput, dataCheck: { operation: 'statement.run', mode: 'read',
                    target: { kind: 'deployment_service',
                    environment: { serverId: target.serverId, projectSourceId: 'source', environmentId: target.environmentId },
                    deploymentId: target.deploymentId, targetLinkId: target.targetLinkId, serviceId: 'mysql', database: 'app' },
                    statement: { sql: 'SELECT COUNT(*) FROM accounts', parameters: [] } } }, 'target_mismatch'],
            ] as const) {
                expect.soft(await execute(input, name), name).toMatchObject({ ok: false, errorCode });
            }
            expect(nativeCalls).toEqual(['prepare', 'confirm']);
        } finally { installation.mockRestore(); }
    });
});
