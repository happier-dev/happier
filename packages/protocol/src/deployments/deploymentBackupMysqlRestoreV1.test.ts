import { describe, expect, it } from 'vitest';
import { DeploymentActionInputSchemasV1 } from './deploymentActionsV1.js';
import { DeploymentBackupInventoryResultV1Schema, DeploymentBackupRestoreCaptureV1Schema } from './deploymentBackupActionsV1.js';

const target = { serverId: 'home', environmentId: 'environment', machineId: 'machine',
  installationId: 'installation', targetLinkId: 'target', deploymentId: 'deployment', expectedRevision: 1 };

describe('MySQL backup and restore Action contracts', () => {
  it('admits the explicitly reviewed fresh database without accepting caller-supplied native identities', () => {
    const schema = DeploymentActionInputSchemasV1['deployments.backups.restore'];
    const input = { ...target, mode: 'prepare', source: { kind: 'repository', snapshotId: 'snapshot', backupOperationId: 'backup' },
      destination: { kind: 'freshDatabase', service: 'mysql', database: 'app' } };
    expect(schema.parse(input)).toEqual(input);
    expect(schema.safeParse({ ...input, destination: { ...input.destination, targetName: 'incumbent' } }).success).toBe(false);
  });

  it('requires closed engine fidelity evidence in MySQL restore captures', () => {
    const digest = 'd'.repeat(64);
    const mysql = { family: 'mariadb', version: '11.4.3', imageConfigDigest: `sha256:${digest}`,
      objects: { tables: ['accounts'], views: [], triggers: [], procedures: [], functions: [], events: [] } };
    const source = { schemaVersion: 1, environmentId: 'environment', sourceId: 'db', kind: 'dump', configRevision: 1,
      repositoryId: digest, snapshot: { snapshotId: digest, treeId: digest, hostname: 'happier-env-environment',
        time: '2026-11-28T12:00:00Z', paths: ['/db.sql'], tags: ['happier', 'env:environment', 'src:db', 'kind:dump'] },
      totalBytesProcessed: 100, totalFilesProcessed: 1, producerChecksumSha256: digest };
    const capture = { source: { ...source, mysql }, sourceFormat: 'mysqlSql',
      target: { service: 'mysql', adapter: 'mysql-v1', database: 'app' }, repository: { repository: '/repository' },
      configuration: { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage',
        config: {}, credentialBindings: [], sources: [{ kind: 'dump', sourceId: 'db', service: 'mysql', consistency: 'logical' }],
        ownership: { environmentId: 'environment', prefix: 'environment' }, retention: { kind: 'keepEverything' } } };
    expect(DeploymentBackupRestoreCaptureV1Schema.parse(capture)).toEqual(capture);
    expect(DeploymentBackupRestoreCaptureV1Schema.safeParse({ ...capture, source }).success).toBe(false);
    expect(DeploymentBackupRestoreCaptureV1Schema.safeParse({ ...capture, source: {
      ...source, mysql: { ...mysql, objects: { ...mysql.objects, grants: ['root'] } },
    } }).success).toBe(false);
  });

  it('advertises the fresh restore selector only with verified inventory evidence', () => {
    const digest = 'd'.repeat(64);
    const capture = { sourceFormat: 'mysqlSql', service: 'mysql', database: 'app' };
    const snapshot = { snapshotId: digest, treeId: digest, hostname: 'happier-env-environment',
      time: '2026-11-28T12:00:00Z', paths: ['/db.sql'], tags: ['happier', 'env:environment', 'src:db', 'kind:dump'] };
    const result = { kind: 'inventory', environmentId: 'environment', configRevision: 1, repositoryId: digest,
      snapshots: [{ snapshot, source: { sourceId: 'db', kind: 'dump' }, verification: {
        kind: 'verified', backupOperationId: 'backup', configRevision: 1, capture,
      } }] };
    expect(DeploymentBackupInventoryResultV1Schema.parse(result)).toEqual(result);
    expect(DeploymentBackupInventoryResultV1Schema.safeParse({ ...result, snapshots: [{ ...result.snapshots[0],
      verification: { kind: 'unknown', reason: 'captureReceiptUnavailable', capture },
    }] }).success).toBe(false);
  });
});
