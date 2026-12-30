import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { createActionExecutor, getActionSpec } from '@happier-dev/protocol/actions';
import { createDeploymentApprovalScopeResolverV1 } from '@happier-dev/protocol/deployments/deploymentApprovalScopeV1';
import { DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentBackupRunResultV1Schema, DeploymentBackupVerifyResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createRestoreDrillWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/backupExamples';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import * as identityStore from '@/daemon/identity/store';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { createDeploymentRestoreActionForHost } from '@/deployments/actions/restore';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { withTempDir } from '@/testkit/fs/tempDir';

const passed: DatabaseOperationResultV1 = { ok: true, operation: 'statement.run', results: [] };
const missingTable: DatabaseOperationResultV1 = { ok: false, status: 'failed', code: 'database_statement_failed',
    reason: 'relation "orders" does not exist' };
type Drill = Readonly<{ check?: DatabaseOperationResultV1; rolledBack?: string; stopFails?: boolean }>;

/** Only the native engine, its services and the Home read are stand-ins. The saved drill, the Workflow
 * coordinator, the operation store and the restore Action are the real ones. */
async function withDrills(use: (run: (drill: Drill) => Promise<Readonly<{ state: string; confirm: unknown; running: readonly string[] }>>) => Promise<void>) {
    await withTempDir('restore-drill-', async root => {
        const identity = await identityStore.readOrCreateInstallationIdentity(join(root, 'identity.json'));
        vi.spyOn(identityStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
        const installation = vi.spyOn(identityStore, 'readInstallationIdentityIfExistsSync').mockReturnValue(identity);
        try {
            const { installationId } = identity;
            const accountId = 'account';
            const target = { serverId: 'home', environmentId: 'drill-environment', machineId: 'machine', installationId, targetLinkId: 'drill-link' };
            const backupTarget = { ...target, environmentId: 'source-environment', targetLinkId: 'source-link',
                deploymentId: 'source-deployment', expectedRevision: 4, configRevision: 1 };
            const operations = createHostActionOperationRuntime({ machineId: target.machineId, serverId: target.serverId,
                custodyBinding: { serverId: target.serverId, installationId }, resolveAccountId: async () => accountId });
            const source = { schemaVersion: 1 as const, kind: 'dump' as const, environmentId: backupTarget.environmentId, sourceId: 'orders-database',
                configRevision: 1, repositoryId: 'a'.repeat(64), producerChecksumSha256: 'b'.repeat(64),
                snapshot: { snapshotId: 'c'.repeat(64), treeId: 'd'.repeat(64), hostname: 'host', time: '2026-11-28T00:00:00Z',
                    paths: ['/database.dump'], tags: [] }, totalBytesProcessed: 100, totalFilesProcessed: 1 };
            operations.store.create({ operationId: 'nightly-backup', actionId: DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, title: 'Back up database',
                scope: { accountId, machineId: target.machineId }, cancellation: 'supported', inputIdentity: JSON.stringify(backupTarget) });
            operations.store.succeed('nightly-backup', DeploymentBackupRunResultV1Schema.parse({ kind: 'verified', operationId: 'nightly-backup', manifests: [source] }));

            let drill: Drill = {};
            const destination = { environmentId: target.environmentId, revision: 7, service: 'postgres', adapter: 'postgres-v1' as const,
                database: 'app', stagingDatabase: 'app_staging', recoveryDatabase: 'app_recovery', databaseExists: true,
                hasMeaningfulData: false, writerServices: [] };
            const configuration = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage',
                config: {}, credentialBindings: [], sources: [{ kind: 'dump', sourceId: source.sourceId, service: 'postgres', consistency: 'logical' }],
                ownership: { environmentId: source.environmentId, prefix: 'environment' }, retention: { kind: 'keepEverything' } } as const;
            const restore = createDeploymentRestoreActionForHost({ ...target, assertCurrent: async () => {},
                readBackupOperations: (requestTarget, context) => operations.readDeploymentBackupOperations({ target: requestTarget, context }),
                readPreparation: (operationId, context) => operations.readRestorePreparation({ operationId, context }),
                async restore({ input, context }) {
                    if (input.mode === 'prepare') return { kind: 'prepared', prepared: { kind: 'prepared',
                        operationId: context.operationAcceptance!.operationId, source, sourceFormat: 'postgresCustom', destination,
                        repository: { repository: '/repository' } }, configuration };
                    return drill.rolledBack ? { kind: 'rolledBack', verified: false, nextAction: 'none', steps: [], code: drill.rolledBack, source, destination }
                        : { kind: 'restored', verified: true, nextAction: 'none', steps: [], source, destination };
                },
                checkData: async () => drill.check ?? passed,
            });
            const running = new Set<string>();
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), deploymentRestore: restore,
                runActionOperation: operations.runActionOperation,
                deploymentBackupAction: async () => DeploymentBackupVerifyResultV1Schema.parse({ kind: 'verified', operationId: 'verify',
                    backupOperationId: 'nightly-backup', environmentId: source.environmentId, configRevision: 1, repositoryId: source.repositoryId,
                    snapshotId: source.snapshot.snapshotId, level: 'manifestReadBack', verified: true }) as never,
                machineServiceScope: async () => ({ kind: 'environment', environmentId: target.environmentId }),
                resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Unexpected full Environment read'); },
                    async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'source', purpose: 'standard' } })),
                machineServiceControl: async ({ input }) => {
                    if (input.operation === 'stop' && drill.stopFails) return { ok: false, errorCode: 'native_failed', error: 'native_failed' };
                    if (input.operation === 'start') running.add(input.serviceId); else running.delete(input.serviceId);
                    return getActionSpec('machines.services.control').outputSchema.parse({ kind: 'accepted',
                        operation: { operationId: `${input.operation}-${input.serviceId}` } }) as never;
                },
                machineServiceAction: async ({ actionId }) => getActionSpec(actionId).outputSchema.parse({ kind: 'snapshot', services: [{
                    serviceId: 'drill-instance/postgres', name: 'postgres', authority: 'project', lifecyclePurpose: 'deployment',
                    generation: 'drill-deployment', state: 'running', native: { phase: 'running', readiness: 'ready' },
                    environmentId: target.environmentId, capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false } }] }) as never,
            });
            let count = 0;
            await use(async next => {
                drill = next;
                const store = createInMemoryWorkflowCoordinatorStore();
                const coordinator = createTestWorkflowCoordinator({ store,
                    executeStep: async () => { throw new Error('A drill uses no agent'); },
                    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: target.machineId, directory: root, checkoutRootPath: root } }),
                    action: { executor, buildContext: async execution => ({ ...buildWorkflowActionContext(execution), serverId: target.serverId,
                        runtimeAccountId: accountId, bypassApprovals: true }),
                    observeRun: async () => { throw new Error('A drill starts no child Run'); } } });
                const settled = await coordinator.run({ runId: `restore-drill-${++count}`, definition: createRestoreDrillWorkflowV1(),
                    authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' }, executionTarget: { kind: 'detached_run' },
                    inputs: Object.fromEntries(Object.entries({ backupTarget, verificationLevel: 'manifestReadBack',
                        restoreSource: { kind: 'repository', snapshotId: source.snapshot.snapshotId, backupOperationId: 'nightly-backup',
                            origin: { environmentId: backupTarget.environmentId, targetLinkId: backupTarget.targetLinkId } },
                        drillTarget: { ...target, deploymentId: 'drill-deployment', expectedRevision: destination.revision },
                        restoreDestination: { kind: 'database', service: 'postgres', database: 'app' },
                        dataCheck: { target: { kind: 'deployment_service', environment: { serverId: target.serverId, projectSourceId: 'source',
                            environmentId: target.environmentId }, targetLinkId: target.targetLinkId, deploymentId: 'drill-deployment',
                            serviceId: 'postgres', database: 'app' }, statement: { sql: 'SELECT count(*) FROM orders', parameters: [] } },
                    }).map(([name, value]) => [name, StrictJsonValueSchema.parse(value)])) });
                const rows = store.list().map(({ blockId, lifecycle, reason, reasonMessage, result }) => ({ blockId, lifecycle, reason, reasonMessage, result }));
                const confirm = rows.find(row => row.blockId === 'confirmRestore');
                if (!confirm) throw new Error(`The drill never restored: ${JSON.stringify({ settled, rows })}`);
                return { ...settled, confirm, running: [...running] };
            });
        } finally { installation.mockRestore(); }
    });
}

describe('Restore drill', () => {
    it('fails with the data check’s own reason after a good restore, stops its copy, and the next drill on it passes', async () => {
        await withDrills(async run => {
            const failed = await run({ check: missingTable });
            expect(failed.confirm).toMatchObject({ lifecycle: 'failed', reason: 'database_statement_failed',
                reasonMessage: 'relation "orders" does not exist', result: { kind: 'restored', evidence: { dataCheck: missingTable } } });
            expect(failed).toMatchObject({ state: 'failed', running: [] });
            expect(await run({})).toMatchObject({ state: 'succeeded', confirm: { lifecycle: 'completed' }, running: [] });
        });
    });

    it('keeps the data check’s reason when stopping the copy fails too', async () => {
        await withDrills(async run => {
            expect(await run({ check: missingTable, stopFails: true })).toMatchObject({ state: 'failed', reason: 'database_statement_failed',
                confirm: { reason: 'database_statement_failed' } });
        });
    });

    it('fails when the restore was undone, so nothing was checked', async () => {
        await withDrills(async run => {
            expect(await run({ rolledBack: 'backup_integrity_failed' })).toMatchObject({ state: 'failed', running: [],
                confirm: { lifecycle: 'failed', reason: 'backup_integrity_failed', result: { kind: 'rolledBack' } } });
        });
    });
});
