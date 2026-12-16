import { describe, expect, it } from 'vitest';
import * as owners from '../index.js';
import type { ResticRequestV1 } from '../backups/resticExecutor.js';
import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { DeploymentBackupConfigurationV1Schema, DeploymentContentV1Schema, OwnServerDeploymentInputBasisV1Schema, type DeploymentPreMigrationBackupV1, type DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { createDeploymentReceiptArtifactHeaderV1 } from '../artifacts/deploymentArtifacts.js';
import { createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentBackupRestoreCaptureV1Schema } from '../backups/deploymentBackupContracts.js';

const environmentId = 'environment-a';
const snapshotId = 'a'.repeat(64), treeId = 'b'.repeat(64), repositoryId = 'c'.repeat(64), checksum = 'd'.repeat(64);
const configuration = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
  occurrenceId: 'storage', config: { bucket: 'recovery' },
  credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
  sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
  ownership: { environmentId, prefix: 'environment-a' }, retention: { kind: 'keepEverything' } };
const access = { repository: 's3:https://storage.invalid/recovery/environment-a', passwordFilePath: '/run/secrets/repository-password',
  credentialFiles: [{ hostPath: '/private/operation-password', containerPath: '/run/secrets/repository-password', readOnly: true }],
  environmentVariableNames: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
  s3: { region: 'us-east-1', addressing: 'path' as const } };
const snapshot = { id: snapshotId, tree: treeId, hostname: `happier-env-${environmentId}`, time: '2026-10-30T19:00:00Z',
  paths: ['/db.dump'], tags: ['happier', `env:${environmentId}`, 'kind:dump', 'src:main'] };

function nativeBoundary(options: Readonly<{ readBackChecksum?: string; producerExitCode?: number; unknownBackup?: boolean;
  truncatedBackup?: boolean; snapshotsExitCode?: number; missingProducer?: boolean; missingProducerChecksum?: boolean;
  repositoryExitCode?: number; repositoryOutput?: string; unknownRepository?: boolean; initExitCode?: number; unknownInit?: boolean;
  initOutput?: string; truncatedInit?: boolean; filename?: string; sourceId?: string }> = {}) {
  const requests: ResticRequestV1[] = [];
  let initialized = false;
  // Only native process IO is substituted. The parent, request builder and
  // restic evidence interpretation are real. This is not native P30 qualification.
  const execute = async (request: ResticRequestV1) => {
    requests.push(request);
    const result = (stdout: string) => ({ kind: 'completed' as const, exitCode: 0, stdout, stdoutTruncated: false });
    if (request.argv.includes('config')) return options.unknownRepository ? { kind: 'outcome_unknown' as const }
      : { ...result(options.repositoryOutput ?? JSON.stringify({ id: repositoryId, version: 2 })),
        exitCode: initialized ? 0 : options.repositoryExitCode ?? 0 };
    if (request.argv.includes('init')) {
      if (options.unknownInit) return { kind: 'outcome_unknown' as const };
      initialized = (options.initExitCode ?? 0) === 0;
      return { ...result(options.initOutput ?? JSON.stringify({ message_type: 'initialized', id: repositoryId,
        repository: access.repository })), exitCode: options.initExitCode ?? 0, stdoutTruncated: options.truncatedInit ?? false };
    }
    if (request.argv.includes('backup')) return options.unknownBackup ? { kind: 'outcome_unknown' as const }
      : { ...result([JSON.stringify({ message_type: 'status', percent_done: 0.5 }), JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId,
        total_bytes_processed: 123, total_files_processed: 1 })].join('\n')), stdoutTruncated: options.truncatedBackup ?? false,
        producer: options.missingProducer ? undefined : { exitCode: options.producerExitCode ?? 0,
          checksumSha256: options.missingProducerChecksum ? undefined : checksum } };
    if (request.argv.includes('snapshots')) return { ...result(JSON.stringify([{ ...snapshot,
      paths: [`/${options.filename ?? 'db.dump'}`],
      tags: snapshot.tags.map(tag => tag.startsWith('src:') ? `src:${options.sourceId ?? 'main'}` : tag) }])), exitCode: options.snapshotsExitCode ?? 0 };
    if (request.argv.includes('tree')) return { ...result(''), exitCode: 1 };
    if (request.argv.includes('blob')) return result(JSON.stringify({ nodes: [{ name: options.filename ?? 'db.dump', type: 'file', size: 123,
      content: ['e'.repeat(64)] }] }));
    if (request.argv.includes('dump')) return { ...result(''), stdoutChecksumSha256: options.readBackChecksum ?? checksum, stdoutBytes: 123 };
    throw new Error('Unexpected native command');
  };
  // This OS-boundary fixture deliberately emits malformed producer metadata in negative cases.
  return { execute: execute as owners.DeploymentBackupRunInputV1['execute'], requests };
}

type CapturedData = NonNullable<NonNullable<DeploymentEnvironmentContentV1['template']>['data']>[number];
const data: CapturedData = { engine: 'postgres', service: 'db', logicalBackup: { adapter: 'postgres-v1', database: 'DATABASE_NAME' } };
async function run(native: ReturnType<typeof nativeBoundary>, signal = new AbortController().signal,
  capturedData: CapturedData | null = data): Promise<unknown> {
  const run = Reflect.get(owners, 'runDeploymentBackupV1');
  expect(run, 'The actual backup parent must consume native requests and read-back results').toBeTypeOf('function');
  return run({ environmentId, configuration, ...(capturedData ? { data: [capturedData] } : {}), access, execute: native.execute, signal });
}

describe('backup Action parent', () => {
  it.each(['mysql', 'mariadb'] as const)('retains the exact %s capture only with proven producer inventory and payload', async family => {
    const mysql = { family, version: family === 'mysql' ? '8.4.13' : '11.8.10-MariaDB',
      imageConfigDigest: `sha256:${'f'.repeat(64)}`,
      objects: { tables: ['items'], views: [], triggers: ['on_insert'], procedures: [], functions: [], events: [] } };
    const native = nativeBoundary({ filename: 'db.sql' });
    const target = { adapter: 'mysql-v1' as const, service: 'db', database: 'app' };
    const input = {
      environmentId, configuration: DeploymentBackupConfigurationV1Schema.parse(configuration),
      data: [{ engine: family, service: 'db', logicalBackup: { adapter: 'mysql-v1' as const, database: 'DB_NAME' } }],
      restoreTargets: [{ ...target, environmentId }],
      access, signal: new AbortController().signal,
    };
    await expect(owners.runDeploymentBackupV1({ ...input, execute: native.execute }))
      .rejects.toMatchObject({ code: 'backup_integrity_failed', step: 'producer' });
    const verified = await owners.runDeploymentBackupV1({ ...input, async execute(request) {
      const result = await native.execute(request);
      return result.kind === 'completed' && request.argv.includes('backup') ? { ...result, mysql } : result;
    } });
    expect(verified).toMatchObject({ kind: 'verified', manifests: [{ mysql, producerChecksumSha256: checksum }],
      restoreCaptures: [{ sourceFormat: 'mysqlSql', target, source: verified.manifests[0] }] });
    expect(DeploymentBackupRestoreCaptureV1Schema.parse(verified.restoreCaptures?.[0])).toMatchObject({ target });
  });
  it('retains the exact mongo-v1 capture with archive.gz filename and refuses a missing target', async () => {
    const native = nativeBoundary({ filename: 'db.archive.gz' });
    const input = {
      environmentId, configuration: DeploymentBackupConfigurationV1Schema.parse(configuration),
      data: [{ engine: 'mongo' as const, service: 'db', logicalBackup: { adapter: 'mongo-v1' as const, database: 'MONGO_DATABASE' } }],
      access, signal: new AbortController().signal, execute: native.execute,
    };
    await expect(owners.runDeploymentBackupV1(input))
      .rejects.toMatchObject({ code: 'backup_integrity_failed', step: 'producer' });
    const target = { adapter: 'mongo-v1' as const, service: 'db', database: 'app' };
    const safetyDestination = { ...target, environmentId };
    const verified = await owners.runDeploymentBackupV1({ ...input, restoreTargets: [safetyDestination] });
    expect(verified).toMatchObject({ kind: 'verified',
      manifests: [{ kind: 'dump', producerChecksumSha256: checksum, snapshot: { paths: ['/db.archive.gz'] } }],
      restoreCaptures: [{ sourceFormat: 'mongoArchive', target, source: verified.manifests[0] }] });
    expect(DeploymentBackupRestoreCaptureV1Schema.parse(verified.restoreCaptures?.[0])).toMatchObject({ target });
    expect(native.requests.find(request => request.argv.includes('backup'))?.argv)
      .toEqual(expect.arrayContaining(['--stdin', '--stdin-filename', 'db.archive.gz']));
  });
  it('resolves each selected dump from its own service in a mixed PostgreSQL and SQLite template', async () => {
    const sqlite: CapturedData = { engine: 'sqlite', service: 'embedded', logicalBackup: { adapter: 'sqlite-v1', path: '/data/app.sqlite' } };
    const selected = DeploymentBackupConfigurationV1Schema.parse({ ...configuration, sources: [...configuration.sources,
      { kind: 'dump', sourceId: 'embedded', service: sqlite.service, consistency: 'logical' }] });
    const postgresNative = nativeBoundary(), sqliteNative = nativeBoundary({ filename: 'embedded.sqlite', sourceId: 'embedded' });
    let current = postgresNative;
    const execute: owners.DeploymentBackupRunInputV1['execute'] = (request, source) => {
      if (source) current = source.service === sqlite.service ? sqliteNative : postgresNative;
      return current.execute(request);
    };
    const result = await Reflect.apply(owners.runDeploymentBackupV1, undefined, [{ environmentId, configuration: selected,
      data: [data, sqlite], access, execute, signal: new AbortController().signal }]);
    expect(result).toMatchObject({ kind: 'verified', manifests: [
      { sourceId: 'main', snapshot: { paths: ['/db.dump'] } },
      { sourceId: 'embedded', snapshot: { paths: ['/embedded.sqlite'] } },
    ] });
  });
  it('verifies the consistent SQLite owned-file stream through the existing dump checksum and read-back owner', async () => {
    const native = nativeBoundary({ filename: 'db.sqlite' });
    expect(await run(native, new AbortController().signal, { engine: 'sqlite', service: 'db',
      logicalBackup: { adapter: 'sqlite-v1', path: '/data/database.sqlite' } })).toMatchObject({
      kind: 'verified', manifests: [{ kind: 'dump', producerChecksumSha256: checksum,
        snapshot: { paths: ['/db.sqlite'] } }],
    });
    expect(native.requests.find(request => request.argv.includes('backup'))?.argv)
      .toEqual(expect.arrayContaining(['--stdin', '--stdin-filename', 'db.sqlite']));
    expect(native.requests.at(-1)?.argv).toEqual(expect.arrayContaining(['dump', snapshotId, '/db.sqlite']));
  });
  it.each(['volume', 'mixed'] as const)('backs up named-volume bytes without a dump producer and reads back its authenticated subtree: %s', async mode => {
    const requests: ResticRequestV1[] = [];
    const volumeSnapshot = { ...snapshot, paths: ['/happier/source'],
      tags: ['happier', `env:${environmentId}`, 'kind:volume', 'src:uploads'] };
    const volumeConfiguration = DeploymentBackupConfigurationV1Schema.parse({ ...configuration,
      sources: [...(mode === 'mixed' ? configuration.sources : []),
        { kind: 'volume', sourceId: 'uploads', service: 'app', volume: 'uploads', consistency: 'stopDuringCopy' }] });
    const dumpNative = nativeBoundary();
    let dumping = false;
    const execute: owners.DeploymentBackupRunInputV1['execute'] = async request => {
      requests.push(request);
      if (request.argv.includes('backup')) dumping = request.argv.includes('--stdin');
      if (dumping) return dumpNative.execute(request);
      const result = (stdout: string) => ({ kind: 'completed' as const, exitCode: 0, stdout, stdoutTruncated: false });
      if (request.argv.includes('config')) return result(JSON.stringify({ id: repositoryId, version: 2 }));
      if (request.argv.includes('backup')) return result(JSON.stringify({ message_type: 'summary', snapshot_id: snapshotId,
        total_bytes_processed: 3, total_files_processed: 1 }));
      if (request.argv.includes('snapshots')) return result(JSON.stringify([volumeSnapshot]));
      if (request.argv.includes('blob')) return result(JSON.stringify({ nodes: request.argv.includes(treeId)
        ? [{ name: 'happier', type: 'dir', subtree: '1'.repeat(64) }]
        : request.argv.includes('1'.repeat(64)) ? [{ name: 'source', type: 'dir', subtree: '2'.repeat(64) }]
          : [{ name: 'image.bin', type: 'file', size: 3, content: ['3'.repeat(64)] }] }));
      if (request.argv.includes('dump')) return { ...result(''), stdoutBytes: 3, stdoutChecksumSha256: checksum };
      throw new Error('Unexpected native command');
    };
    const result = await owners.runDeploymentBackupV1({ environmentId, configuration: volumeConfiguration,
      ...(mode === 'mixed' ? { data: [data], restoreTargets: [{ service: 'db', adapter: 'postgres-v1' as const, database: 'main' }] } : {}),
      access, execute, signal: new AbortController().signal });
    expect(result.kind).toBe('verified');
    expect(result.manifests.at(-1)).toMatchObject({ kind: 'volume', sourceId: 'uploads', totalBytesProcessed: 3 });
    expect(result.restoreCaptures?.at(-1)).toMatchObject({ source: { kind: 'volume', sourceId: 'uploads' },
      sourceFormat: 'volume', target: { adapter: 'volume-v1', service: 'app', volume: 'uploads' } });
    if (mode === 'mixed') expect(result.restoreCaptures?.[0]).toMatchObject({ source: { kind: 'dump', sourceId: 'main' } });
    expect(requests.find(request => request.argv.includes('backup') && !request.argv.includes('--stdin'))?.argv).toEqual(expect.arrayContaining(['--', '/happier/source']));
    expect(requests.at(-1)?.argv).toEqual(expect.arrayContaining(['dump', snapshotId, '/happier/source']));
  });
  it('creates the first verified snapshot only after restic positively reports an absent S3 repository', async () => {
    // restic 0.19.1 cat config: S3 NoSuchKey -> ErrNoRepository -> exit 10.
    // The native process boundary supplies its exit contract, never English stderr matching.
    const native = nativeBoundary({ repositoryExitCode: 10 });
    expect(await run(native)).toMatchObject({ kind: 'verified', manifests: [{ repositoryId, snapshot: { snapshotId } }] });
    expect(native.requests[0]?.argv).toContain('config');
    expect(native.requests[1]?.argv).toEqual(expect.arrayContaining(['init', '--repository-version', '2']));
    expect(native.requests.at(-1)?.argv).toContain('dump');
    expect(native.requests.every(request => request.argv.includes('s3.bucket-lookup=path')
      && request.argv.includes('s3.region=us-east-1'))).toBe(true);
    await expect(run(native)).resolves.toMatchObject({ kind: 'verified' });
    expect(native.requests.filter(request => request.argv.includes('init'))).toHaveLength(1);
  });

  it.each([1, 11, 12, 130, 99])('never initializes on restic refusal exit %s', async repositoryExitCode => {
    const native = nativeBoundary({ repositoryExitCode });
    await expect(run(native)).rejects.toMatchObject({ code: 'backup_failed', step: 'repository' });
    expect(native.requests).toHaveLength(1);
  });

  it('never initializes on an unknown repository outcome or an invalid successful config', async () => {
    const unknown = nativeBoundary({ unknownRepository: true });
    await expect(run(unknown)).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(unknown.requests).toHaveLength(1);
    const malformed = nativeBoundary({ repositoryOutput: '{}' });
    await expect(run(malformed)).rejects.toMatchObject({ code: 'backup_failed' });
    expect(malformed.requests).toHaveLength(1);
    const existing = nativeBoundary();
    await expect(run(existing)).resolves.toMatchObject({ kind: 'verified' });
    expect(existing.requests.some(request => request.argv.includes('init'))).toBe(false);
  });

  it.each([
    { initExitCode: 1, code: 'backup_failed' },
    { unknownInit: true, code: 'outcome_unknown' },
    { truncatedInit: true, code: 'outcome_unknown' },
    { initOutput: '{"message_type":"initialized","id":"invalid"}', code: 'outcome_unknown' },
    { initOutput: '{"id":"' + repositoryId + '"}', code: 'outcome_unknown' },
  ])('does not dump or snapshot after failed or uncertain initialization: %j', async ({ code, ...options }) => {
    const native = nativeBoundary({ repositoryExitCode: 10, ...options });
    await expect(run(native)).rejects.toMatchObject({ code });
    expect(native.requests.map(request => request.argv).some(argv => argv.includes('backup'))).toBe(false);
  });

  it('returns the exact manifest only after selected-repository snapshot, tree and payload read-back', async () => {
    const native = nativeBoundary();
    expect(await run(native)).toMatchObject({ kind: 'verified', manifests: [{ environmentId, sourceId: 'main', configRevision: 1,
      repositoryId, snapshot: { snapshotId, treeId }, producerChecksumSha256: checksum }] });
    const commands = native.requests.map(request => request.argv);
    expect(commands.find(argv => argv.includes('snapshots'))).toContain(snapshotId);
    expect(commands.find(argv => argv.includes('blob'))).toContain(treeId);
    expect(commands.at(-1)).toContain('dump');
    expect(native.requests.every(request => request.runtime === owners.RESTIC_RUNTIME_V1)).toBe(true);
    expect(JSON.stringify(commands)).not.toContain('/private/operation-password');
  });

  it('retains the real snapshot as recovery evidence when payload read-back does not match', async () => {
    await expect(run(nativeBoundary({ readBackChecksum: 'f'.repeat(64) }))).rejects.toMatchObject({ code: 'backup_integrity_failed',
      details: { manifests: [{ snapshot: { snapshotId } }] } });
  });

  it('retains the created snapshot identity even when inventory read-back fails before a manifest exists', async () => {
    await expect(run(nativeBoundary({ snapshotsExitCode: 7 }))).rejects.toMatchObject({ code: 'backup_failed',
      details: { snapshots: [{ environmentId, sourceId: 'main', configRevision: 1, repositoryId, snapshotId }] } });
  });

  it('never turns producer failure or unknown native settlement into a verified backup', async () => {
    const failed = nativeBoundary({ producerExitCode: 7 });
    await expect(run(failed)).rejects.toMatchObject({ code: 'backup_failed' });
    expect(failed.requests.some(request => request.argv.includes('dump'))).toBe(false);
    await expect(run(nativeBoundary({ missingProducer: true }))).rejects.toMatchObject({ code: 'backup_failed' });
    await expect(run(nativeBoundary({ missingProducerChecksum: true }))).rejects.toMatchObject({ code: 'outcome_unknown' });
    const unknown = nativeBoundary({ unknownBackup: true });
    await expect(run(unknown)).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(unknown.requests.some(request => request.argv.includes('snapshots'))).toBe(false);
    const truncated = nativeBoundary({ truncatedBackup: true });
    await expect(run(truncated)).rejects.toMatchObject({ code: 'outcome_unknown' });
    expect(truncated.requests.some(request => request.argv.includes('snapshots'))).toBe(false);
  });

  it('honors local cancellation before any native effect without another authority query', async () => {
    const native = nativeBoundary();
    const controller = new AbortController(); controller.abort();
    await expect(run(native, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(native.requests).toEqual([]);
  });

  it('refuses an undeclared dump adapter or a SQLite source without its declared path', async () => {
    for (const capturedData of [null, { engine: 'sqlite', service: 'db', logicalBackup: { adapter: 'sqlite-v1' } }] as const) {
      const native = nativeBoundary();
      await expect(run(native, undefined, capturedData)).rejects.toMatchObject({ code: 'unsupported_action' });
      expect(native.requests).toEqual([]);
    }
  });
});

const destination = { environmentId, revision: 7, service: 'db', adapter: 'postgres-v1' as const,
  database: 'actual database', stagingDatabase: 'restore-stage', recoveryDatabase: 'restore-recovery',
  databaseExists: true, hasMeaningfulData: true, writerServices: ['app'] };

async function completedPreMigrationReceipt(options: Parameters<typeof nativeBoundary>[0] = {}, writeFailure?: Error) {
  const initial = createDeploymentReceiptDetailV1();
  const basis = OwnServerDeploymentInputBasisV1Schema.parse({ v: 1, environmentId, environmentRevision: 1,
    targetLinkId: initial.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent: initial.content.sourceIntent,
    manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.39.4',
    services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
    bindings: [], images: initial.content.images, health: [{ service: 'app', participates: false }] });
  let receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1({
    deployment: createDeploymentReceiptHeaderV1({ environmentId }),
    content: { ...initial.content, ownServer: { approvedInputBasis: basis } },
  });
  let written = false;
  const native = nativeBoundary(options);
  const result = await owners.runDeploymentBackupV1({ environmentId,
    configuration: DeploymentBackupConfigurationV1Schema.parse(configuration), data: [data],
    access: { ...access, credentialFiles: [{ ...access.credentialFiles[0]!, readOnly: true }],
      environmentVariableNames: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] },
    execute: native.execute, signal: new AbortController().signal,
    preMigrationBackup: { sourceFormat: 'postgresCustom',
      target: { service: destination.service, adapter: destination.adapter, database: destination.database },
      async writeCapture(capture: DeploymentPreMigrationBackupV1) {
        if (writeFailure) throw writeFailure;
        const content = { ...receipt.content, ownServer: { approvedInputBasis: basis, preMigrationBackup: capture } };
        const header = { ...receipt.deployment, contentBodyVersion: receipt.deployment.contentBodyVersion + 1 };
        // Substitute only Artifact persistence; use the real writer projection,
        // serialization and strict reader that the existing CAS publishes.
        const opened = readDeploymentReceiptArtifactV1(header, { artifactId: header.contentArtifactId,
          revision: { headerVersion: header.contentHeaderVersion, bodyVersion: header.contentBodyVersion },
          header: createDeploymentReceiptArtifactHeaderV1('Pre-migration recovery', content), body: JSON.stringify(content) });
        if (!opened.ok) throw new Error(opened.error);
        receipt = { ...receipt, deployment: header, content: opened.content };
        written = true;
      },
    },
  });
  expect(written, 'Verified backup completion must retain its exact capture in the receipt').toBe(true);
  return { receipt, result };
}

describe('pre-migration receipt capture and ID-only restore admission', () => {
  it('copies an original capture to its admitted destination without relabeling source custody', async () => {
    const { receipt, result } = await completedPreMigrationReceipt();
    const copiedDestination = { ...destination, environmentId: 'copy-environment', service: 'copy-db', database: 'copy database',
      databaseExists: false, hasMeaningfulData: false, writerServices: [] };
    const copy = { source: { environmentId, service: destination.service, adapter: destination.adapter, database: destination.database },
      destination: { environmentId: copiedDestination.environmentId, service: copiedDestination.service,
        adapter: copiedDestination.adapter, database: copiedDestination.database } };
    const input = { environmentId: copiedDestination.environmentId, restoreBackupId: snapshotId,
      receipt, destination: copiedDestination };
    expect(owners.resolveDeploymentRestoreCaptureV1(input)).toEqual({ kind: 'refused', code: 'stale_input' });
    expect(owners.resolveDeploymentRestoreCaptureV1({ ...input, ...{ copy } })).toEqual({ kind: 'resolved',
      capture: { source: result.manifests[0], sourceFormat: 'postgresCustom', configuration,
        repository: { repository: access.repository, s3: access.s3 }, destination: copiedDestination } });
    expect(owners.resolveDeploymentRestoreCaptureV1({ environmentId: copiedDestination.environmentId,
      restoreBackupId: snapshotId, destination: copiedDestination, copy, manifest: result.manifests[0]!,
      configuration: DeploymentBackupConfigurationV1Schema.parse(configuration),
      repository: { repository: access.repository, s3: access.s3 } }))
      .toEqual({ kind: 'refused', code: 'backup_required' });
    for (const changed of [
      { ...copy, source: { ...copy.source, environmentId: 'foreign' } },
      { ...copy, source: { ...copy.source, database: 'foreign' } },
      { ...copy, destination: { ...copy.destination, service: 'foreign' } },
      { ...copy, destination: { ...copy.destination, environmentId: environmentId } },
    ]) expect(owners.resolveDeploymentRestoreCaptureV1({ ...input, ...{ copy: changed } }))
      .toEqual({ kind: 'refused', code: 'stale_input' });
  });

  it('round-trips the completed backup through the receipt and resolves its exact capture once without IO', async () => {
    const { receipt, result } = await completedPreMigrationReceipt();
    const capture = receipt.content.ownServer?.preMigrationBackup;
    expect(capture).toEqual({ source: result.manifests[0], sourceFormat: 'postgresCustom',
      target: { service: 'db', adapter: 'postgres-v1', database: destination.database }, configuration,
      repository: { repository: access.repository, s3: access.s3 } });
    expect(owners.resolveDeploymentRestoreCaptureV1({ environmentId, restoreBackupId: snapshotId, receipt, destination }))
      .toEqual({ kind: 'resolved', capture: { source: result.manifests[0], sourceFormat: 'postgresCustom',
        destination, configuration, repository: { repository: access.repository, s3: access.s3 } } });
    expect(JSON.stringify(capture)).not.toContain('passwordFilePath');
    expect(JSON.stringify(capture)).not.toContain('/private/operation-password');
    expect(DeploymentContentV1Schema.safeParse({ ...receipt.content, ownServer: { ...receipt.content.ownServer,
      preMigrationBackup: { ...capture, passwordFilePath: access.passwordFilePath } } }).success).toBe(false);
  });

  it.each(['unknown', 'other-environment', 'foreign', 'changed-target', 'no-backup'] as const)
  ('refuses %s backup selection before credential acquisition or native execution', async kind => {
    const { receipt } = await completedPreMigrationReceipt();
    const source = receipt.content.ownServer!.preMigrationBackup!.source;
    const selected = kind === 'foreign' ? { ...receipt, content: { ...receipt.content, ownServer: { ...receipt.content.ownServer!,
      preMigrationBackup: { ...receipt.content.ownServer!.preMigrationBackup!, source: { ...source,
        snapshot: { ...source.snapshot, hostname: 'happier-env-foreign' } } } } } }
      : kind === 'other-environment' ? { ...receipt, deployment: { ...receipt.deployment, environmentId: 'other' } }
      : kind === 'no-backup' ? { ...receipt, content: { ...receipt.content,
        ownServer: { approvedInputBasis: receipt.content.ownServer!.approvedInputBasis } } } : receipt;
    expect(owners.resolveDeploymentRestoreCaptureV1({ environmentId,
      restoreBackupId: kind === 'unknown' ? 'f'.repeat(64) : snapshotId, receipt: selected,
      destination: kind === 'changed-target' ? { ...destination, database: 'another' } : destination }))
      .toEqual({ kind: 'refused', code: kind === 'other-environment' || kind === 'changed-target' ? 'stale_input' : 'backup_required' });
  });

  it('never records a failed backup as a pre-migration recovery capture', async () => {
    await expect(completedPreMigrationReceipt({ readBackChecksum: 'f'.repeat(64) }))
      .rejects.toMatchObject({ code: 'backup_integrity_failed' });
  });

  it('never reports verified completion when the receipt CAS refuses the capture', async () => {
    const conflict = Object.assign(new Error('Receipt changed'), { code: 'deployment_conflict' });
    await expect(completedPreMigrationReceipt({}, conflict)).rejects.toBe(conflict);
  });
});
