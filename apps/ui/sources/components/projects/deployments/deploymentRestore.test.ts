import { describe, expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { deploymentRestoreDatabaseUploadDestination, loadDeploymentRestoreChoices, deploymentBackupCaptureChoices, deploymentLastBackupChoice, deploymentDatabaseMoveDestination, deploymentRestoreOperands, readDeploymentRestorePreparation, retainedBackupFromSummary } from './deploymentRestore';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DeploymentBackupConfigurationV1Schema, DeploymentPreMigrationBackupV1Schema, DeploymentRestorePreparationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentBackupInventoryResultV1Schema, type DeploymentBackupInventoryResultV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { createDeploymentReadControllerV1, deploymentDataTargetOperands } from '@happier-dev/deployments';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

it('retains the canonical SQLite destination and its service-owned path from restore preparation', () => {
  const native = DeploymentRestorePreparationV1Schema.parse({ prepared: {
    kind: 'prepared', operationId: 'sqlite-prepare', sourceFormat: 'sqlite',
    source: { kind: 'upload', transferId: 'sqlite-upload', sizeBytes: 42, sha256: 'a'.repeat(64) },
    destination: { adapter: 'sqlite-v1', service: 'app', path: '/data/shop.sqlite',
      environmentId: 'shop-environment', revision: 2, stagingVolume: 'shop_restore',
      hasMeaningfulData: true, writerServices: ['app'] },
  } });
  expect(readDeploymentRestorePreparation({ kind: 'prepared', operationId: 'sqlite-prepare',
    evidence: { native } })?.destination).toEqual(native.prepared.destination);
});

describe('database copy restore operands', () => {
  it.each(['neon', 'supabase'])('returns typed unavailable for a %s move without a supported import', provider => {
    const base = createDeploymentEnvironmentDetailV1();
    const targetLink = createDeploymentTargetLinkHeaderV1({ role: 'data', targetKind: provider,
      machines: [], members: [], source: { kind: 'plugin', contribution: { pluginId: `happier.deploy.${provider}`, localId: 'database' } } });
    const destination = { ...base, runtimeTargetLink: null,
      targetLinks: [{ targetLink, content: { providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project',
        providerEnvironment: 'main' }, providerEnvironment: { kind: 'native' as const, selection: { branchId: 'main' } } } }] };
    expect(deploymentDatabaseMoveDestination(destination))
      .toEqual({ kind: 'unavailable', reason: 'unsupported' });
    // A verified source capture cannot turn an undeclared provider import into native restore operands.
    expect(deploymentRestoreOperands({ ...base, runtimeTargetLink: base.targetLinks[0]!.targetLink },
      { deploymentId: 'source-deploy', restoreBackupId: 'snapshot', takenAtMs: 1,
        service: 'postgres', database: 'shop', versionLabel: null },
      { detail: destination, service: 'database', database: 'shop', backupOperationId: 'verified-source-backup' })).toBeNull();
  });

  it('requires a shared backup transport only for a cross-Machine Move', () => {
    const source = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: createDeploymentTargetLinkHeaderV1() };
    const member = source.runtimeTargetLink.members[0]!;
    const detail = createDeploymentEnvironmentDetailV1();
    const base = { ...detail, databaseMoveCandidate: true, content: { ...detail.content, backup: {
      configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 'remote' },
      occurrenceId: 'repository', config: {}, credentialBindings: [],
      ownership: { environmentId: detail.environment.id, prefix: 'database/' },
      sources: [{ kind: 'dump' as const, sourceId: 'database', service: 'postgres', consistency: 'logical' as const }],
      retention: { kind: 'keepEverything' as const },
    },
      bindings: [
        { purpose: 'variable' as const, phase: 'runtime' as const, name: 'POSTGRES_USER', source: { kind: 'value' as const, value: 'shop' } },
        { purpose: 'variable' as const, phase: 'runtime' as const, name: 'POSTGRES_DB', source: { kind: 'value' as const, value: 'shop' } },
        createDeploymentSecretVariableBindingV1({ name: 'POSTGRES_PASSWORD', phase: 'runtime', resourceId: 'database-password', resourceRevision: 1 }),
      ],
      ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true, serviceExports: [
        { key: 'database', service: 'postgres', containerPort: 5432, scheme: 'postgres',
          exposure: 'privateNetwork' as const, privateNetwork: 'operations' },
      ] },
      template: { templateRef: { sourceId: 'apps', itemId: 'postgres', version: '17',
        ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` } },
        definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
        services: ['postgres'], data: [{ engine: 'postgres' as const, service: 'postgres',
          variables: { username: 'POSTGRES_USER', database: 'POSTGRES_DB', password: 'POSTGRES_PASSWORD' } }] },
    } };
    const on = (machineId: string, installationId: string) => ({ ...base, runtimeTargetLink: createDeploymentTargetLinkHeaderV1({
      id: 'destination-link', machines: [machineId], members: [{ ...member, machineId, installationId }] }) });
    const sameMachine = { ...base, runtimeTargetLink: createDeploymentTargetLinkHeaderV1({ id: 'destination-link' }) };
    const crossMachine = on('other-machine', 'other-installation');
    const backup = (resticTransport: 'local' | 'sftp') => ({ machineId: member.machineId, resticTransport });
    expect(deploymentDatabaseMoveDestination(crossMachine, backup('local')))
      .toEqual({ kind: 'unavailable', reason: 'local_backup_cross_machine' });
    expect(deploymentDatabaseMoveDestination(sameMachine, backup('local'))?.kind).toBe('ready');
    expect(deploymentDatabaseMoveDestination(crossMachine, { machineId: member.machineId }))
      .toEqual({ kind: 'unavailable', reason: 'backup_destination_unavailable' });
    expect(deploymentDatabaseMoveDestination(crossMachine, backup('sftp'))?.kind).toBe('ready');
  });

  it('addresses the destination while retaining the source capture identity', () => {
    const source = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: createDeploymentTargetLinkHeaderV1() };
    const destination = { ...source, environment: { ...source.environment, id: 'dedicated-database', revision: 8 },
      runtimeTargetLink: createDeploymentTargetLinkHeaderV1({ id: 'destination-link' }) };
    const backup = { deploymentId: 'source-deploy', restoreBackupId: 'snapshot', takenAtMs: 1,
      service: 'postgres', database: 'shop', versionLabel: null };
    expect(deploymentRestoreOperands(source, backup, {
      detail: destination, service: 'database', database: 'moved_shop', backupOperationId: 'backup-run',
    })).toEqual({
      ...deploymentRestoreOperands(destination, backup),
      source: { kind: 'repository', snapshotId: backup.restoreBackupId, backupOperationId: 'backup-run',
        origin: { environmentId: source.environment.id, targetLinkId: source.runtimeTargetLink!.id } },
      destination: { kind: 'database', service: 'database', database: 'moved_shop' },
    });
  });
});

it('offers the copy a deploy kept only while backups still go to the place it is in', () => {
  const place = { destinationRef: { pluginId: 'example.storage', localId: 's3' }, config: { bucket: 'first' } };
  const saved = DeploymentBackupConfigurationV1Schema.parse({ ...place, configRevision: 1, occurrenceId: 's3', credentialBindings: [],
    ownership: { environmentId: 'environment', prefix: '' }, retention: { kind: 'keepEverything' },
    sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }] });
  const capture = DeploymentPreMigrationBackupV1Schema.parse({ sourceFormat: 'postgresCustom',
    target: { service: 'postgres', adapter: 'postgres-v1', database: 'shop' }, repository: { repository: 's3:https://backup.test/first' },
    configuration: saved, source: { schemaVersion: 1, environmentId: 'environment', sourceId: 'database', kind: 'dump', configRevision: 1,
      repositoryId: 'c'.repeat(64), snapshot: { snapshotId: 'a'.repeat(64), treeId: 'b'.repeat(64), hostname: 'host',
        time: '2026-12-24T09:00:00Z', paths: ['/db.dump'], tags: [] },
      totalBytesProcessed: 1, totalFilesProcessed: 1, producerChecksumSha256: 'e'.repeat(64) } });
  const summary = { deploymentId: 'deployment', targetLinkId: 'link', backupId: 'a'.repeat(64), label: capture.source.snapshot.time, capture };
  const offered = (backup: Parameters<typeof retainedBackupFromSummary>[2]) => retainedBackupFromSummary(summary, null, backup)?.restoreBackupId;
  expect(offered(saved)).toBe('a'.repeat(64));
  // The current credentials open the new place, so the copy in the old one can't be read.
  expect(offered({ ...saved, configRevision: 2, config: { bucket: 'second' } })).toBeUndefined();
  expect(offered({ ...saved, configRevision: 2, destinationRef: { ...place.destinationRef, localId: 'sftp' } })).toBeUndefined();
  // Back at the first place, or with more data in it, the copy is readable again.
  expect(offered({ ...saved, configRevision: 3 })).toBe('a'.repeat(64));
  expect(offered({ notNeeded: true })).toBe('a'.repeat(64));
});

describe('restore lookup from receipt history', () => {
  it.each(['available', 'interrupted restore', 'history unavailable', 'receipt unavailable'] as const)(
    'opens only matching receipts and keeps the ordinary list when %s', async availability => {
      const fixture = createDeploymentEnvironmentDetailV1();
      const saved = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
        destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 's3', config: {},
        credentialBindings: [], ownership: { environmentId: fixture.environment.id, prefix: '' },
        retention: { kind: 'keepEverything' },
        sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }] });
      const detail = { ...fixture, content: { ...fixture.content, backup: saved }, runtimeTargetLink: fixture.targetLinks[0]!.targetLink };
      const target = deploymentDataTargetOperands(detail);
      if (!target) throw new Error('Expected the Environment data target');

      const epoch = Date.parse('2026-12-24T09:00:00Z');
      const attempts = Array.from({ length: 300 }, (_, index) => {
        const requestedAtMs = epoch + (300 - index) * 1000;
        return createDeploymentReceiptHeaderV1({ id: `attempt-${index}`, operation: index === 110 ? 'rollback' : 'deploy',
          environmentId: target.environmentId, targetLinkId: target.targetLinkId,
          requestedAtMs, startedAtMs: requestedAtMs + 100,
          ...(index === 110 && availability === 'interrupted restore'
            ? { state: 'running' as const, settledAtMs: undefined }
            : { settledAtMs: requestedAtMs + 500 }) });
      });
      const matching = attempts[110]!;
      const repositoryId = 'c'.repeat(64);
      const snapshot = (id: string, time: number) => ({ snapshotId: id.repeat(64), treeId: 'd'.repeat(64), hostname: 'host',
        time: new Date(time).toISOString(), paths: ['/db.dump'], tags: [] });
      const safety = snapshot('a', matching.startedAtMs! + 150);
      const foreign = snapshot('b', attempts[140]!.settledAtMs! + 1);
      const ordinary = snapshot('f', matching.requestedAtMs);
      const source = { kind: 'dump' as const, sourceId: 'database' };
      const unknown = { kind: 'unknown' as const, reason: 'captureReceiptUnavailable' as const };
      const inventory = DeploymentBackupInventoryResultV1Schema.parse({ kind: 'inventory',
        environmentId: target.environmentId, configRevision: 1, repositoryId, snapshots: [
          { snapshot: safety, source, verification: unknown },
          { snapshot: foreign, source, verification: unknown },
          { snapshot: ordinary, source, verification: { kind: 'verified', backupOperationId: 'backup-run', configRevision: 1 } },
        ] });
      const capture = DeploymentPreMigrationBackupV1Schema.parse({ sourceFormat: 'postgresCustom',
        target: { service: 'postgres', adapter: 'postgres-v1', database: 'shop' }, configuration: saved,
        repository: { repository: 's3:https://backup.test/copies' },
        source: { ...source, schemaVersion: 1, environmentId: target.environmentId, configRevision: 1, repositoryId,
          snapshot: safety, totalBytesProcessed: 1, totalFilesProcessed: 1, producerChecksumSha256: 'e'.repeat(64) } });
      const base = createDeploymentReceiptDetailV1();
      const { contentArtifactId } = matching;
      if (!contentArtifactId) throw new Error('Expected the matching receipt to have content');
      const receipt = createDeploymentReceiptDetailV1({ deployment: { ...matching, contentArtifactId },
        content: { ...base.content, ownServer: { approvedInputBasis: {
          v: 1, environmentId: target.environmentId, environmentRevision: 1, targetLinkId: target.targetLinkId,
          targetLinkRevision: 1, sourceIntent: base.content.sourceIntent, manifestFingerprint: 'manifest',
          configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1', services: ['postgres'], profiles: [],
          members: [{ machineId: 'machine-a', installationId: 'installation-a' }], bindings: [], images: [],
        }, preMigrationBackup: capture } } });
      const historyCursors: Array<string | undefined> = [];
      const openedReceipts: string[] = [];
      const unavailable = { ok: false, failure: { code: 'deployment_unavailable', retryable: true } } as const;
      const controller = createDeploymentReadControllerV1({ scope: { serverId: 'home', accountId: 'account-owner' }, transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: true, value: detail }),
        listHistory: async (_scope, _environment, query) => {
          historyCursors.push(query.cursor);
          if (availability === 'history unavailable') return unavailable;
          const start = query.cursor ? attempts.findIndex(header => header.id === query.cursor) + 1 : 0;
          const items = attempts.slice(start, start + 50);
          // The normal history transport also opens each row's private receipt.
          if (!query.headersOnly) openedReceipts.push(...items.map(header => header.id));
          return { ok: true, value: { ok: true, items, nextCursor: start + items.length < attempts.length ? items.at(-1)!.id : null } };
        },
        readReceipt: async (_scope, _environment, id) => {
          openedReceipts.push(id);
          return id === matching.id && availability !== 'receipt unavailable' ? { ok: true, value: receipt } : unavailable;
        },
      } });
      try {
        const choices = await loadDeploymentRestoreChoices({ inventory, detail, controller, target, sourceIds: 'all',
          deploymentId: 'serving', service: 'postgres', database: 'shop',
          demand: { mounted: true, focused: true, visible: true }, signal: new AbortController().signal });
        expect(choices.find(choice => choice.snapshotId === ordinary.snapshotId)?.restore?.operands.source)
          .toEqual({ kind: 'repository', snapshotId: ordinary.snapshotId, backupOperationId: 'backup-run' });
        expect(choices.find(choice => choice.snapshotId === foreign.snapshotId)?.restore).toBeNull();
        const restored = choices.find(choice => choice.snapshotId === safety.snapshotId);
        if (availability === 'available' || availability === 'interrupted restore') expect(restored).toMatchObject({ kind: 'beforeRestore', restore: { operands: {
          deploymentId: matching.id, source: { kind: 'repository', snapshotId: safety.snapshotId },
        } } });
        else expect(restored?.restore).toBeNull();
        expect(openedReceipts).toEqual(availability === 'history unavailable' ? [] : [matching.id]);
        expect(historyCursors).toEqual(availability === 'history unavailable' ? [undefined]
          : [undefined, 'attempt-49', 'attempt-99', 'attempt-149']);
      } finally {
        controller.retire();
      }
    },
  );
});

describe('last backup known before the inventory answers', () => {
  const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: createDeploymentTargetLinkHeaderV1() };
  const target = deploymentDataTargetOperands(detail)!;
  const files = { kind: 'volume', sourceId: 'files', service: 'app', volume: 'app-data', consistency: 'stopDuringCopy' } as const;
  const lastBackup = { operationId: 'backup-run', completedAt: Date.parse('2026-11-10T10:00:00Z'), configRevision: 2, snapshotIds: ['a'.repeat(64)] };
  const read = (over: Partial<Parameters<typeof deploymentLastBackupChoice>[0]> = {}) => deploymentLastBackupChoice({
    lastBackup, configRevision: 2, target, deploymentId: 'current-deploy', backupSources: [files], ...over });

  it('restores the exact snapshot of the exact run into its volume', () => {
    expect(read()).toMatchObject({ snapshotId: 'a'.repeat(64), takenAtMs: lastBackup.completedAt, backupSource: files,
      restore: { operands: { ...target, deploymentId: 'current-deploy',
        source: { kind: 'repository', snapshotId: 'a'.repeat(64), backupOperationId: 'backup-run' } } } });
  });

  it('waits for the inventory when history alone cannot say what the snapshot holds', () => {
    expect(read({ backupSources: [files, { ...files, sourceId: 'media', volume: 'media' }] })).toBeNull();
    expect(read({ backupSources: [{ kind: 'dump', sourceId: 'db', service: 'mysql', consistency: 'logical' }] })).toBeNull();
    expect(read({ configRevision: 3 })).toBeNull();
    expect(read({ lastBackup: null })).toBeNull();
  });
});

describe('database backup capture choices', () => {
  it('offers the exact verified MySQL capture for fresh recovery without offering it for preview copy', () => {
    const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: createDeploymentTargetLinkHeaderV1() };
    const target = deploymentDataTargetOperands(detail);
    if (!target) throw new Error('Fixture requires an own-server data target');
    const snapshotId = 'a'.repeat(64);
    const inventory = DeploymentBackupInventoryResultV1Schema.parse({
      kind: 'inventory', environmentId: target.environmentId, configRevision: 2, repositoryId: 'e'.repeat(64), snapshots: [{
        snapshot: { snapshotId, treeId: 'f'.repeat(64), hostname: 'source', time: '2026-11-10T10:00:00Z', paths: ['dump'], tags: [] },
        source: { kind: 'dump', sourceId: 'shop' },
        verification: { kind: 'verified', backupOperationId: 'captured-mysql-run', configRevision: 1,
          capture: { sourceFormat: 'mysqlSql', service: 'captured-mysql', database: 'captured-shop' } },
      }],
    });
    const [choice] = deploymentBackupCaptureChoices({ inventory, target, deploymentId: 'current-deploy',
      sourceIds: ['shop'], service: 'current-service', database: 'current-schema' });
    expect(choice?.copyFrom).toBeNull();
    expect(choice?.restore?.operands).toMatchObject({
      source: { kind: 'repository', snapshotId, backupOperationId: 'captured-mysql-run' },
      destination: { kind: 'freshDatabase', service: 'captured-mysql', database: 'captured-shop' },
    });
  });

  it('shares exact verified dump captures with preview intent while retaining ordinary recovery choices', () => {
    const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: createDeploymentTargetLinkHeaderV1() };
    const target = deploymentDataTargetOperands(detail);
    if (!target) throw new Error('Fixture requires an own-server data target');
    const snapshot = (id: string, time: string) => ({ snapshotId: id, treeId: 'f'.repeat(64), hostname: 'source', time, paths: ['dump'], tags: [] });
    const inventory: DeploymentBackupInventoryResultV1 = DeploymentBackupInventoryResultV1Schema.parse({ kind: 'inventory', environmentId: target.environmentId,
      configRevision: 2, repositoryId: 'e'.repeat(64), snapshots: [
        { snapshot: snapshot('a'.repeat(64), '2026-11-10T10:00:00Z'), source: { kind: 'dump', sourceId: 'shop' },
          verification: { kind: 'verified', backupOperationId: 'exact-source-run', configRevision: 1 } },
        { snapshot: snapshot('b'.repeat(64), '2026-11-10T11:00:00Z'), source: { kind: 'dump', sourceId: 'shop' },
          verification: { kind: 'unknown', reason: 'captureReceiptUnavailable' } },
        { snapshot: snapshot('c'.repeat(64), '2026-11-10T12:00:00Z'), source: { kind: 'volume', sourceId: 'files' },
          verification: { kind: 'verified', backupOperationId: 'volume-run', configRevision: 2, fromRestore: true } },
        { snapshot: snapshot('e'.repeat(64), '2026-11-10T09:00:00Z'), source: { kind: 'dump', sourceId: 'another-database' },
          verification: { kind: 'verified', backupOperationId: 'foreign-source-run', configRevision: 2 } },
      ] });
    const backup = { deploymentId: 'retained-deploy', restoreBackupId: 'd'.repeat(64), takenAtMs: 1,
      service: 'postgres', database: 'shop', versionLabel: null };
    const retainedChoice = { snapshotId: backup.restoreBackupId, takenAtMs: backup.takenAtMs,
      kind: 'beforeMigration' as const, restore: { backup, operands: { ...target,
        deploymentId: backup.deploymentId, source: { kind: 'repository' as const, snapshotId: backup.restoreBackupId } } } };
    const dump = { kind: 'dump', sourceId: 'shop', service: 'postgres', consistency: 'logical' } as const;
    const volume = { kind: 'volume', sourceId: 'files', service: 'postgres', volume: 'postgres-data', consistency: 'stopDuringCopy' } as const;
    const choices = deploymentBackupCaptureChoices({ inventory, target, deploymentId: 'current-deploy',
      sourceIds: ['shop', 'files'], service: 'postgres', database: 'shop', backupSources: [dump, volume], retainedChoice });
    // Another database's copy isn't one of this database's, so its page doesn't offer to restore it here.
    expect(choices.map(choice => choice.snapshotId)).toEqual(['c'.repeat(64), 'b'.repeat(64), 'a'.repeat(64), 'd'.repeat(64)]);
    expect(choices.find(choice => choice.snapshotId === 'c'.repeat(64))).toMatchObject({ backupSource: volume, kind: 'beforeRestore' });
    expect(choices.find(choice => choice.snapshotId === 'a'.repeat(64))).toMatchObject({ backupSource: dump, kind: 'scheduled' });
    const list = (sourceIds: readonly string[] | 'all') => deploymentBackupCaptureChoices({ inventory, target,
      deploymentId: 'current-deploy', sourceIds, service: 'postgres', database: 'shop', backupSources: [dump, volume] });
    // Data outside the backups has no copies; the whole Environment's list still holds every one.
    expect(list([])).toEqual([]);
    expect(list('all').map(choice => choice.snapshotId)).toEqual(['c'.repeat(64), 'b'.repeat(64), 'a'.repeat(64), 'e'.repeat(64)]);
    expect(list('all').find(choice => choice.snapshotId === 'e'.repeat(64))).not.toHaveProperty('backupSource');
    expect(choices.find(choice => choice.snapshotId === 'a'.repeat(64))?.copyFrom).toEqual({
      environmentId: target.environmentId, targetLinkId: target.targetLinkId, deploymentId: 'current-deploy',
      snapshotId: 'a'.repeat(64), backupOperationId: 'exact-source-run',
    });
    expect(choices.filter(choice => choice.copyFrom).map(choice => choice.snapshotId)).toEqual(['a'.repeat(64)]);
    expect(choices.find(choice => choice.snapshotId === 'b'.repeat(64))?.restore).toBeNull();
    expect(choices.find(choice => choice.snapshotId === 'd'.repeat(64))?.restore).toEqual(retainedChoice.restore);

    const listedRetained = { ...retainedChoice, snapshotId: 'a'.repeat(64),
      restore: { ...retainedChoice.restore, backup: { ...backup, restoreBackupId: 'a'.repeat(64) } } };
    const matching = deploymentBackupCaptureChoices({ inventory, target, deploymentId: 'current-deploy',
      sourceIds: ['shop'], service: 'postgres', database: 'shop', retainedChoice: listedRetained });
    const selected = matching.find(choice => choice.snapshotId === 'a'.repeat(64));
    expect(matching.filter(choice => choice.snapshotId === 'a'.repeat(64))).toHaveLength(1);
    expect(selected?.restore).toEqual(listedRetained.restore);
    expect(selected?.copyFrom?.backupOperationId).toBe('exact-source-run');
    expect(selected?.copyFrom?.deploymentId).toBe('current-deploy');

    // The repository alone cannot prove the newer safety point, but its own receipt can.
    const rollbackSnapshot = 'b'.repeat(64);
    const rollbackChoice = { ...retainedChoice, snapshotId: rollbackSnapshot,
      restore: { backup: { ...backup, deploymentId: 'data-rollback', restoreBackupId: rollbackSnapshot },
        operands: { ...target, deploymentId: 'data-rollback',
          source: { kind: 'repository' as const, snapshotId: rollbackSnapshot } } } };
    const safetyPoints = deploymentBackupCaptureChoices({ inventory, target, deploymentId: 'current-deploy',
      sourceIds: ['shop'], service: 'postgres', database: 'shop', retainedChoice: listedRetained,
      receiptChoices: [rollbackChoice] });
    expect(safetyPoints.find(choice => choice.snapshotId === rollbackSnapshot)?.restore).toEqual(rollbackChoice.restore);
    expect(safetyPoints.find(choice => choice.snapshotId === rollbackSnapshot)?.copyFrom).toBeNull();
  });
});


it('offers a file target for PostgreSQL and SQLite without offering MongoDB file restore', () => {
    expect(deploymentRestoreDatabaseUploadDestination('db', 'postgres', null)).toEqual({ kind: 'database', service: 'db' });
    expect(deploymentRestoreDatabaseUploadDestination('db', 'sqlite', null, { adapter: 'sqlite-v1', path: '/data/app.sqlite' }))
        .toEqual({ kind: 'database', service: 'db', databasePath: '/data/app.sqlite' });
    expect(deploymentRestoreDatabaseUploadDestination('db', 'sqlite', null)).toBeNull();
    expect(deploymentRestoreDatabaseUploadDestination('db', 'mongo', null)).toBeNull();
});
