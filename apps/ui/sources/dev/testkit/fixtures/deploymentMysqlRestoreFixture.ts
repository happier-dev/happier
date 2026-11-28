import { DeploymentRestorePreparationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentBackupInventoryResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentBackupRestoreResultV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';

export function createDeploymentMysqlRestoreFixture(environmentId: string, snapshotId: string, time: string) {
  const service = 'mysql';
  const database = 'shop';
  const sourceFormat = 'mysqlSql';
  const backupOperationId = 'mysql-backup-run';
  const operationId = 'prepare-op-1';
  const repositoryId = 'a'.repeat(64);
  const snapshot = { snapshotId, treeId: 'd'.repeat(64), hostname: 'store-database', time, paths: ['mysql.sql'], tags: [] };
  const source = { kind: 'dump', sourceId: 'database' };
  const targetName = 'shop-recovery';
  const destination = { adapter: 'mysql-v1', service, database, family: 'mysql', environmentId, revision: 1,
    targetName, volumeName: 'shop-recovery-data', hasMeaningfulData: false };
  const inventory = () => DeploymentBackupInventoryResultV1Schema.parse({
    kind: 'inventory', environmentId, configRevision: 1, repositoryId,
    snapshots: [{ snapshot, source, verification: { kind: 'verified', backupOperationId, configRevision: 1,
      capture: { sourceFormat, service, database } } }],
  });
  const prepared = () => DeploymentBackupRestoreResultV1Schema.parse({ kind: 'prepared', operationId, evidence: {
    native: DeploymentRestorePreparationV1Schema.parse({
      prepared: { kind: 'prepared', operationId, destination, sourceFormat,
        repository: { repository: 's3:https://backups.example.com/staging' },
        source: { schemaVersion: 1, environmentId, ...source, configRevision: 1, repositoryId, snapshot,
          producerChecksumSha256: 'b'.repeat(64), totalBytesProcessed: 42, totalFilesProcessed: 1,
          mysql: { family: 'mysql', version: '8.4.7', imageConfigDigest: `sha256:${'f'.repeat(64)}`,
            objects: { tables: ['orders'], views: [], triggers: [], procedures: [], functions: [], events: [] } } } },
      configuration: { configRevision: 1, destinationRef: { pluginId: 'happier.backups-s3', localId: 'open' },
        occurrenceId: 'backup-nightly', config: {}, credentialBindings: [], ownership: { environmentId, prefix: 'staging/' },
        sources: [{ ...source, service, consistency: 'logical' }], retention: { kind: 'keepEverything' } },
    }),
  } });
  const restored = () => DeploymentBackupRestoreResultV1Schema.parse({
    kind: 'restored', verified: true, nextAction: 'none', evidence: { destination },
  });
  const failed = () => DeploymentBackupRestoreResultV1Schema.parse({
    kind: 'notActivated', verified: false, nextAction: 'retryFreshDatabaseRestore',
    evidence: { destination, code: 'restore_failed' },
  });
  return { service, database, targetName, snapshotId, backupOperationId, operationId, inventory, prepared, restored, failed };
}
