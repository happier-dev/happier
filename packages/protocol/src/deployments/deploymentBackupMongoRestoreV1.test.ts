import { describe, expect, it } from 'vitest';

import {
  DeploymentBackupRestoreCaptureV1Schema,
  DeploymentMongoBackupV1Schema,
} from './deploymentBackupActionsV1.js';

const digest = 'a'.repeat(64);
const configuration = {
  configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'local' },
  occurrenceId: 'occurrence', config: { path: '/repository' }, credentialBindings: [],
  sources: [{ kind: 'dump' as const, sourceId: '["dump","mongodb"]', service: 'mongodb', consistency: 'logical' as const }],
  ownership: { environmentId: 'env-1', prefix: 'env-1' }, retention: { kind: 'keepEverything' as const },
};
const source = {
  schemaVersion: 1 as const, environmentId: 'env-1', sourceId: '["dump","mongodb"]', kind: 'dump' as const,
  configRevision: 1, repositoryId: digest, totalBytesProcessed: 42, totalFilesProcessed: 1,
  producerChecksumSha256: digest,
  snapshot: { snapshotId: digest, treeId: digest, hostname: 'happier-env-env-1',
    time: '2026-12-05T18:00:00Z', paths: ['/mongodb.archive.gz'],
    tags: ['happier', 'env:env-1', 'kind:dump', 'src:["dump","mongodb"]'] },
};

describe('MongoDB logical backup protocol contracts', () => {
  it('parses a mongo-v1 capture through DeploymentMongoBackupV1Schema and DeploymentBackupRestoreCaptureV1Schema', () => {
    const capture = {
      source, sourceFormat: 'mongoArchive' as const,
      target: { service: 'mongodb', adapter: 'mongo-v1' as const, database: 'app' },
      repository: { repository: '/repository' }, configuration,
    };
    expect(DeploymentMongoBackupV1Schema.parse(capture)).toEqual(capture);
    expect(DeploymentBackupRestoreCaptureV1Schema.parse(capture)).toEqual(capture);
    expect(DeploymentMongoBackupV1Schema.safeParse({ ...capture, target: { ...capture.target, adapter: 'mysql-v1' } }).success).toBe(false);
    expect(DeploymentMongoBackupV1Schema.safeParse({ ...capture, source: { ...source, producerChecksumSha256: undefined } }).success).toBe(false);
  });
});
