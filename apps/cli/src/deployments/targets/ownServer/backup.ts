import { inventoryDeploymentBackupsV1, runDeploymentBackupV1, verifyDeploymentBackupV1,
    pruneDeploymentBackupsV1, readDeploymentBackupPruneNoopV1, testDeploymentBackupDestinationV1,
    type DeploymentBackupRunInputV1, type ResticAccessV1 } from '@happier-dev/deployments';
import type { DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupActionResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DEPLOYMENT_BACKUP_TEST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { OwnServerBackupRequestForHost } from './ownServerDeploymentTarget';
import type { OwnServerBackupRepositoryOperandsForHost, OwnServerPreMigrationBackupOperandsForHost, OwnServerBackupRunOperandsForHost } from './backupDestination';
import { withOwnServerNativeBackup, type OwnServerNativeRestoreInput } from './nativeRestore';

export type AdmittedBackupExecutionForHost = Readonly<{
    configuration: DeploymentBackupConfigurationV1;
    operationId: string;
    signal: AbortSignal;
    execute(): Promise<DeploymentBackupActionResultV1>;
}>;

export function readOwnServerBackupPruneNoopForHost(request: OwnServerBackupRequestForHost,
    configuration: DeploymentBackupConfigurationV1): DeploymentBackupActionResultV1 | undefined {
    if (request.actionId !== 'deployments.backups.prune') return undefined;
    const { environmentId } = request.input;
    const noop = readDeploymentBackupPruneNoopV1({ environmentId, configuration, verification: request.verification });
    return noop && { kind: 'noop', environmentId, configRevision: configuration.configRevision, forgottenSnapshotIds: [] };
}

/** Shared backup action dispatch for both full native backup runs and lightweight repository-only ops. */
export async function executeOwnServerBackupOperationForHost(
    request: OwnServerBackupRequestForHost,
    native: Readonly<{ access: ResticAccessV1; signal: AbortSignal; executeBackup: DeploymentBackupRunInputV1['execute'] }>,
    operands: Pick<OwnServerBackupRepositoryOperandsForHost, 'configuration'> | OwnServerPreMigrationBackupOperandsForHost | OwnServerBackupRunOperandsForHost,
    operationId: string,
): Promise<DeploymentBackupActionResultV1> {
    const destinations = 'destinations' in operands ? operands.destinations : undefined;
    const restoreTargets = destinations?.map(({ environmentId: _environmentId, ...target }) => target);
    const common = { environmentId: request.input.environmentId, configuration: operands.configuration,
        destinationRef: operands.configuration.destinationRef, access: native.access, signal: native.signal, execute: native.executeBackup };
    switch (request.actionId) {
        case DEPLOYMENT_BACKUP_TEST_ACTION_ID_V1: return testDeploymentBackupDestinationV1({ ...common, operationId });
        case 'deployments.backups.run': {
            const result = await runDeploymentBackupV1({ ...common, ...('data' in operands
                ? { data: operands.data, restoreTargets } : {}) });
            return { kind: 'verified', operationId, manifests: [...result.manifests],
                ...(result.restoreCaptures ? { restoreCaptures: [...result.restoreCaptures] } : {}),
                ...(result.missingServices ? { missingServices: [...result.missingServices] } : {}) };
        }
        case 'deployments.backups.inventory': {
            const evidence = request.verificationEvidence ?? [];
            const result = await inventoryDeploymentBackupsV1({ ...common, verificationEvidence: evidence.map(row => row.manifest) });
            const operations = new Map(evidence.map(row => [row.manifest.snapshot.snapshotId, row]));
            return { kind: 'inventory', environmentId: common.environmentId,
                configRevision: operands.configuration.configRevision, repositoryId: result.repositoryId,
                snapshots: result.entries.map(entry => {
                    const operation = entry.verified ? operations.get(entry.snapshot.snapshotId) : undefined;
                    const target = operation?.capture?.sourceFormat === 'mysqlSql' ? operation.capture.target : undefined;
                    return { snapshot: entry.snapshot, source: { sourceId: entry.sourceId, kind: entry.kind },
                        ...(entry.totalBytesProcessed === undefined ? {} : { totalBytesProcessed: entry.totalBytesProcessed }),
                        verification: operation && entry.manifest ? { kind: 'verified' as const, backupOperationId: operation.backupOperationId,
                            configRevision: entry.manifest.configRevision,
                            ...(target ? { capture: { sourceFormat: 'mysqlSql' as const, service: target.service, database: target.database } } : {}) }
                            : { kind: 'unknown' as const, reason: 'captureReceiptUnavailable' as const } };
                }) };
        }
        case 'deployments.backups.verify': {
            const result = await verifyDeploymentBackupV1({ ...common, configRevision: request.input.configRevision,
                manifest: request.manifest, level: request.input.level });
            return { kind: 'verified', operationId, backupOperationId: request.input.backupOperationId,
                environmentId: common.environmentId, configRevision: result.manifest.configRevision,
                repositoryId: result.manifest.repositoryId, snapshotId: result.manifest.snapshot.snapshotId,
                level: result.level, verified: true,
                ...(result.manifest.schemaVersion === 2 ? { schemaVersion: 2 as const, postgresScope: result.manifest.postgresScope } : {}) };
        }
        case 'deployments.backups.prune': {
            const result = await pruneDeploymentBackupsV1({ ...common, verification: request.verification,
                protectedSnapshotIds: request.protectedSnapshotIds });
            return { kind: result.kind === 'pruned' ? 'pruned' : 'noop', environmentId: common.environmentId,
                configRevision: operands.configuration.configRevision, forgottenSnapshotIds: [...result.removedSnapshotIds] };
        }
    }
}

/** Public Actions project the one backup owner through the existing native runner. */
export async function executeOwnServerBackupForHost(request: OwnServerBackupRequestForHost,
    input: OwnServerNativeRestoreInput,
    operands: Pick<OwnServerBackupRepositoryOperandsForHost, 'configuration'> | OwnServerPreMigrationBackupOperandsForHost | OwnServerBackupRunOperandsForHost,
    operationId: string): Promise<DeploymentBackupActionResultV1> {
    const destinations = 'destinations' in operands ? operands.destinations : undefined;
    return withOwnServerNativeBackup<DeploymentBackupActionResultV1>(input, destinations, native =>
        executeOwnServerBackupOperationForHost(request, native, operands, operationId));
}
