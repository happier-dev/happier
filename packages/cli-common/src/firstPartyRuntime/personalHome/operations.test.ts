import { describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

import {
  createPersonalHomeOperations,
  PersonalHomeOperationsError,
  type PersonalHomeIdentityFacts,
  type PersonalHomeOperationsDeps,
  type PersonalHomeRelocateInput,
} from './operations.js';
import * as tar from 'tar';

import { createPersonalHomeBackup, listPersonalHomeBackupArchives } from './backup.js';
import { createPersonalHomeArchive, PERSONAL_HOME_BACKUP_QUICK_INSPECTION_MAX_MANIFEST_BYTES, verifyPersonalHomeArchive } from './archive.js';
import { resolvePersonalHomeRuntimeLayout, type PersonalHomeRuntimeLayout } from './layout.js';
import { fingerprintMasterSecret, serializePersonalHomeManifest, type PersonalHomeBackupManifestV1 } from './manifest.js';
import { hasInitializedPersonalHome, inspectPersonalHomeRestoreRecovery } from './restore.js';
import { createPersonalHomeSqliteMaintenance, readPersonalHomeDataCountsFromSqlite, readPersonalHomeIdentityValueFromSqlite } from './productionAdapters.js';
import { createPersonalHomeRestorePointWithLease, openPersonalHomeRestorePointWithLease } from './restorePoint.js';
import { acquirePersonalHomeOperationLock } from './lock.js';
import { assertPersonalHomeBootAdmission } from './bootAdmission.js';
import type { ManagedRelayPurpose } from './personalHomeRuntimeSpec.js';

vi.mock('tar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('tar')>();
  return { ...actual, list: vi.fn(actual.list) };
});

const sqliteOk = {
  checkpoint: async () => ({ busy: 0 }),
  quickCheck: async () => true,
  close: async () => undefined,
} as const;

async function fixture(name: string) {
  const root = await mkdtemp(join(tmpdir(), `happier-home-ops-${name}-`));
  const layout = resolvePersonalHomeRuntimeLayout({ homeDir: root, platform: 'linux', mode: 'user' });
  await mkdir(layout.dataDir, { recursive: true });
  await mkdir(join(layout.publicFilesDir, 'nested'), { recursive: true });
  await mkdir(layout.privateFilesDir, { recursive: true });
  await writeFile(layout.databasePath, 'sqlite-fixture');
  await writeFile(layout.masterSecretPath, 'master-secret-fixture');
  await writeFile(join(layout.publicFilesDir, 'nested', 'readme.txt'), 'public');
  await writeFile(join(layout.privateFilesDir, 'secret.txt'), 'private');
  await writeFile(join(layout.dataDir, 'user-marker.txt'), 'home-data');
  return { root, layout };
}

function makeDeps(layout: PersonalHomeRuntimeLayout, overrides: Partial<PersonalHomeOperationsDeps> = {}) {
  const events: string[] = [];
  let running = false;
  const deps: PersonalHomeOperationsDeps = {
    readPurpose: async (): Promise<ManagedRelayPurpose> => ({ kind: 'personal-home', canonicalServerUrl: 'http://127.0.0.1:43110' }),
    readIdentity: async (): Promise<PersonalHomeIdentityFacts> => ({ homeServerIdentityId: 'home-identity', schemaVersion: '1' }),
    resolveLayout: async () => layout,
    validateLayout: async () => undefined,
    lifecycle: {
      isRunning: async () => running,
      stop: async () => { events.push('home:stop'); running = false; },
      start: async () => { events.push('home:start'); running = true; },
      healthCheck: async () => true,
      quarantine: async () => { events.push('home:quarantine'); running = false; },
      activate: async () => { events.push('home:activate'); running = true; },
      readServiceStatus: async () => ({ running, quarantined: !running }),
    },
    attestActivatedHome: async () => ({
      authenticated: true,
      homeServerIdentityId: 'home-identity',
      accountCount: 1,
      sessionCount: 0,
    }),
    sqliteMaintenance: async () => ({
      checkpoint: async () => { events.push('sqlite:checkpoint'); return { busy: 0 }; },
      quickCheck: async () => true,
      close: async () => { events.push('sqlite:close'); },
    }),
    migrateStagedDatabase: async () => undefined,
    readIdentityFromDatabase: async () => ({ homeServerIdentityId: 'home-identity', schemaVersion: '1' }),
    readDataCountsFromDatabase: async () => ({ accountCount: 1, sessionCount: 0 }),
    readConfiguration: async () => ({ canonicalServerUrl: 'http://127.0.0.1:43110' }),
    prepareConfiguration: async () => {
      const rollbackArtifact = join(layout.configDir, 'server.env.00000000-0000-4000-8000-000000000001.restore-rollback');
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(rollbackArtifact, 'previous-configuration');
      return { rollbackArtifact, apply: async () => undefined, rollback: async () => undefined };
    },
    inspectConfigurationStorage: async () => ({ targetPath: join(layout.configDir, 'server.env'), incomingBytes: 0, rollbackBytes: 0 }),
    recoverConfiguration: async () => undefined,
    finalizeConfiguration: async (_layout, artifact) => { await rm(artifact, { force: true }); },
    readHappierVersion: async () => '0.0.0',
    isSchemaSupported: async (_layout, schemaVersion) => schemaVersion === '1',
    ...overrides,
  };
  return { deps, events, setRunning: (value: boolean) => { running = value; } };
}

/** Writes a minimal but fully valid Personal Home backup archive with controlled manifest/metadata times. */
async function writeInventoryFixtureArchive(params: Readonly<{ backupsDir: string; name: string; createdAt: string; mtimeMs: number }>): Promise<Readonly<{ path: string; createdAt: string; archiveBytes: number }>> {
  const outputPath = join(params.backupsDir, params.name);
  const staging = `${outputPath}.inventory-staging`;
  const files = new Map<string, string>([
    ['database/home.sqlite', `sqlite-${params.createdAt}`],
    ['secrets/handy-master-secret.txt', 'inventory-secret'],
    ['configuration/home.env.json', '{}'],
  ]);
  await mkdir(staging, { recursive: true });
  for (const [path, content] of files) {
    await mkdir(dirname(join(staging, path)), { recursive: true });
    await writeFile(join(staging, path), content);
  }
  const archive = await createPersonalHomeArchive({
    stagingDir: staging,
    outputPath,
    manifest: {
      format: 'happier-personal-home-backup',
      version: 1,
      createdAt: params.createdAt,
      happierVersion: '0.0.0',
      schemaVersion: '1',
      homeServerIdentityId: 'home-identity',
      masterSecretFingerprint: fingerprintMasterSecret('inventory-secret'),
      databaseProvider: 'sqlite',
      filesProvider: 'local',
      sourcePlatform: 'linux',
      sourceRuntimeMode: 'user',
      entries: [...files.entries()].map(([path, content]) => ({
        path,
        size: Buffer.byteLength(content),
        sha256: createHash('sha256').update(content).digest('hex'),
      })),
    },
  });
  await rm(staging, { recursive: true, force: true });
  await utimes(outputPath, new Date(params.mtimeMs), new Date(params.mtimeMs));
  return { path: archive.path, createdAt: params.createdAt, archiveBytes: archive.archiveBytes };
}

async function writeRestoreRecoveryJournal(
  layout: PersonalHomeRuntimeLayout,
  state: 'rollback_available' | 'finalization_available' | 'ambiguous',
): Promise<void> {
  const operationsDir = join(layout.dataDir, '.operations');
  await mkdir(operationsDir, { recursive: true });
  if (state === 'ambiguous') {
    await writeFile(join(operationsDir, 'restore-journal.json'), '{invalid-json');
    return;
  }
  const id = '00000000-0000-4000-8000-000000000001';
  const stage = `${layout.dataDir}.restore-stage-${process.pid}-${id}`;
  const entries = [
    [layout.databasePath, join(stage, 'database/home.sqlite')],
    [layout.publicFilesDir, join(stage, 'files/public')],
    [layout.privateFilesDir, join(stage, 'files/private')],
    [layout.masterSecretPath, join(stage, 'secrets/handy-master-secret.txt')],
    [layout.storageKeyringPath, join(stage, 'secrets/server-storage-keyring.json')],
    [layout.authKeyringPath, join(stage, 'secrets/server-auth-keyring.json')],
    [layout.derivedDataDir, join(stage, 'derived')],
  ].map(([target, source], index) => ({
    target,
    source,
    rollback: `${target}.restore-rollback-${id}`,
    hadTarget: false,
    state: state === 'finalization_available' && index < 4 ? 'promoted' : 'untouched',
  }));
  await writeFile(join(operationsDir, 'restore-journal.json'), `${JSON.stringify({
    version: 2,
    phase: state === 'finalization_available' ? 'completed' : 'prepared',
    stage,
    wasRunning: false,
    ...(state === 'finalization_available'
      ? { configurationRollbackArtifact: join(layout.configDir, `server.env.${id}.restore-rollback`) }
      : {}),
    entries,
  })}\n`);
}

async function writeActivatingRestoreJournal(
  layout: PersonalHomeRuntimeLayout,
  manifest: PersonalHomeBackupManifestV1,
): Promise<Readonly<{ journalPath: string; stage: string; configurationRollbackArtifact: string; rollbackPath: string }>> {
  const operationsDir = join(layout.dataDir, '.operations');
  const id = '00000000-0000-4000-8000-000000000002';
  const stage = `${layout.dataDir}.restore-stage-${process.pid}-${id}`;
  const configurationRollbackArtifact = join(layout.configDir, `server.env.${id}.restore-rollback`);
  const entries = [
    [layout.databasePath, join(stage, 'database/home.sqlite')],
    [layout.publicFilesDir, join(stage, 'files/public')],
    [layout.privateFilesDir, join(stage, 'files/private')],
    [layout.masterSecretPath, join(stage, 'secrets/handy-master-secret.txt')],
    [layout.storageKeyringPath, join(stage, 'secrets/server-storage-keyring.json')],
    [layout.authKeyringPath, join(stage, 'secrets/server-auth-keyring.json')],
    [layout.derivedDataDir, join(stage, 'derived')],
  ].map(([target, source], index) => ({
    target,
    source,
    rollback: `${target}.restore-rollback-${id}`,
    hadTarget: index === 0,
    state: index < 4 ? 'promoted' : 'untouched',
  }));
  await mkdir(operationsDir, { recursive: true });
  await mkdir(stage, { recursive: true });
  await mkdir(layout.configDir, { recursive: true });
  await writeFile(join(stage, 'manifest.json'), serializePersonalHomeManifest(manifest));
  await writeFile(configurationRollbackArtifact, 'previous-configuration');
  await writeFile(entries[0]!.rollback, 'previous-database');
  const journalPath = join(operationsDir, 'restore-journal.json');
  await writeFile(journalPath, `${JSON.stringify({
    version: 2,
    phase: 'activating',
    stage,
    wasRunning: true,
    configurationRollbackArtifact,
    configurationRollbackState: 'pending',
    entries,
  })}\n`);
  return { journalPath, stage, configurationRollbackArtifact, rollbackPath: entries[0]!.rollback };
}

describe('PersonalHomeOperations facade', () => {
  const publishedDestinationDescriptor = {
    v: 1 as const,
    homeServerIdentityId: 'srv_home_identity',
    canonicalServerUrl: 'http://127.0.0.1:43110',
    revision: 3,
    endpoints: [{ kind: 'https' as const, url: 'http://127.0.0.1:43110' }],
  };
  const makeRelocateInput = (): PersonalHomeRelocateInput => {
    let destinationStatusReads = 0;
    const absentDestination = { operationId: 'system-task:relocation-1', status: 'absent' as const };
    let descriptorReads = 0;
    return ({
    operationId: 'system-task:relocation-1',
    sourceDescriptorRevision: 1,
    destinationMachineId: 'destination-machine',
    destination: {
      stage: async (input) => ({
        ...input,
        status: 'quarantined',
        homeServerIdentityId: input.expectedHomeServerIdentityId,
        connectionDescriptor: publishedDestinationDescriptor,
        authenticated: true,
        accountCount: 1,
        sessionCount: 0,
      }),
      status: async (operationId) => destinationStatusReads++ === 0 ? absentDestination : ({
        operationId,
        status: 'quarantined',
        bundleSha256: 'a'.repeat(64),
        expectedHomeServerIdentityId: 'srv_home_identity',
        expectedCanonicalServerUrl: 'http://127.0.0.1:43110',
        sourceDescriptorRevision: 1,
        homeServerIdentityId: 'srv_home_identity',
        connectionDescriptor: publishedDestinationDescriptor,
      }),
      commit: async ({ operationId }) => ({
        operationId,
        status: 'active',
        bundleSha256: 'a'.repeat(64),
        expectedHomeServerIdentityId: 'srv_home_identity',
        expectedCanonicalServerUrl: 'http://127.0.0.1:43110',
        sourceDescriptorRevision: 1,
        homeServerIdentityId: 'srv_home_identity',
        connectionDescriptor: publishedDestinationDescriptor,
      }),
      abort: async (operationId) => ({
        operationId,
        status: 'aborted',
        bundleSha256: 'a'.repeat(64),
        expectedHomeServerIdentityId: 'srv_home_identity',
        expectedCanonicalServerUrl: 'http://127.0.0.1:43110',
        sourceDescriptorRevision: 1,
      }),
    },
    publishDestination: async () => publishedDestinationDescriptor,
    readPublishedDescriptor: async () => descriptorReads++ === 0
      ? {
          v: 1,
          homeServerIdentityId: 'srv_home_identity',
          canonicalServerUrl: 'http://127.0.0.1:43110',
          revision: 1,
          endpoints: [{ kind: 'https', url: 'http://127.0.0.1:43110' }],
        }
      : publishedDestinationDescriptor,
  });
  };
  it('dispatches backup through the low-level owner with one lock, lifecycle stop/start, and mandatory SQLite maintenance', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('backup');
    try {
      const { deps, events, setRunning } = makeDeps(layout);
      setRunning(true);
      const ops = createPersonalHomeOperations(deps);
      const result = await ops.backup();
      expect(result.manifest.homeServerIdentityId).toBe('home-identity');
      expect(result.manifest.databaseProvider).toBe('sqlite');
      expect(result.path.startsWith(layout.backupsDir)).toBe(true);
      const verified = await verifyPersonalHomeArchive(result.path);
      expect(verified.homeServerIdentityId).toBe('home-identity');
      // Lifecycle: stop before maintenance, restart after; one common lock acquired and released.
      expect(events[0]).toBe('home:stop');
      expect(events).toContain('sqlite:checkpoint');
      expect(events[events.length - 1]).toBe('home:start');
      await expect(stat(join(layout.dataDir, '.operations', 'lock'))).rejects.toMatchObject({ code: 'ENOENT' });
      // JSON-safe result with no secret bytes.
      expect(JSON.stringify(result)).not.toContain('master-secret-fixture');
      expect(result.manifest.masterSecretFingerprint).toBe(fingerprintMasterSecret('master-secret-fixture'));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('verifies its own backup once without space for a temporary archive copy', async () => {
    const { root, layout } = await fixture('backup-full-temp');
    const originalStatfs = fs.statfs;
    let snapshotCapacityChecks = 0;
    const statfs = vi.spyOn(fs, 'statfs').mockImplementation(async (path, options) => {
      const usage = await originalStatfs(path, options);
      if (typeof path !== 'string' || !basename(path).startsWith('happier-personal-home-archive-')) return usage;
      snapshotCapacityChecks += 1;
      usage.bavail = typeof usage.bavail === 'bigint' ? 0n : 0;
      return usage;
    });
    const list = vi.mocked(tar.list);
    list.mockClear();
    syncBuiltinESMExports();
    try {
      const { deps, events, setRunning } = makeDeps(layout);
      setRunning(true);
      const ops = createPersonalHomeOperations(deps);
      const result = await ops.backup();
      expect(snapshotCapacityChecks).toBe(0);
      expect(list).toHaveBeenCalledTimes(1);
      expect(events.filter((event) => event.startsWith('home:'))).toEqual(['home:stop', 'home:start']);
      const bytes = await readFile(result.path);
      expect(result.archiveBytes).toBe(bytes.length);
      expect(result.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      await expect(verifyPersonalHomeArchive(result.path)).rejects.toMatchObject({ code: 'resource_limit' });
      expect(snapshotCapacityChecks).toBe(1);
      statfs.mockRestore();
      syncBuiltinESMExports();
      await expect(verifyPersonalHomeArchive(result.path)).resolves.toEqual(result.manifest);
    } finally {
      statfs.mockRestore();
      syncBuiltinESMExports();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects unsafe production SQLite maintenance without copying the database and still restarts the Home', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('backup-unstable');
    try {
      const { deps, events, setRunning } = makeDeps(layout, {
        sqliteMaintenance: async () => ({ checkpoint: async () => ({ busy: 3 }), quickCheck: async () => true, close: async () => undefined }),
      });
      setRunning(true);
      const ops = createPersonalHomeOperations(deps);
      await expect(ops.backup()).rejects.toMatchObject({ code: 'sqlite_snapshot_unstable' });
      const backups = await readdir(layout.backupsDir).catch(() => [] as string[]);
      expect(backups.filter((name) => name.endsWith('.tar'))).toHaveLength(0);
      expect(events).toContain('home:start');
      // Fail closed: a composition without the SQLite maintenance boundary cannot be constructed.
      const broken = { ...deps, sqliteMaintenance: undefined } as unknown as PersonalHomeOperationsDeps;
      expect(() => createPersonalHomeOperations(broken)).toThrow(PersonalHomeOperationsError);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not checkpoint or copy SQLite until the lifecycle owner proves the Home stopped', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('backup-stop-failed');
    try {
      const checkpoint = vi.fn(async () => ({ busy: 0 }));
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => true,
          stop: async () => undefined,
          start: async () => undefined,
          healthCheck: async () => true,
        },
        sqliteMaintenance: async () => ({ checkpoint, quickCheck: async () => true, close: async () => undefined }),
      });
      await expect(createPersonalHomeOperations(deps).backup()).rejects.toMatchObject({ code: 'home_stop_failed' });
      expect(checkpoint).not.toHaveBeenCalled();
      expect((await readdir(layout.backupsDir).catch(() => [] as string[])).filter((name) => name.endsWith('.tar'))).toHaveLength(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('marks a completed backup for attention when the restarted Home is unhealthy', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('backup-unhealthy-restart');
    try {
      let running = true;
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; },
          start: async () => { running = true; },
          healthCheck: async () => false,
        },
      });
      const result = await createPersonalHomeOperations(deps).backup();
      expect(result.homeNeedsAttention).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('attempts to restart a previously running Home when stop throws after partially stopping it', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('backup-partial-stop');
    try {
      let running = true;
      const starts: string[] = [];
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; throw new Error('partial stop'); },
          start: async () => { starts.push('start'); running = true; },
          healthCheck: async () => true,
        },
      });
      await expect(createPersonalHomeOperations(deps).backup()).rejects.toThrow('partial stop');
      expect(starts).toEqual(['start']);
      expect(running).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports backup failure and an unverifiable restart as home restart failure', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('backup-failure-restart-failed');
    try {
      let running = true;
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; },
          start: async () => { throw new Error('service start failed'); },
          healthCheck: async () => true,
        },
        sqliteMaintenance: async () => ({
          checkpoint: async () => { throw new Error('backup checkpoint failed'); },
          quickCheck: async () => true,
          close: async () => undefined,
        }),
      });

      const error = await createPersonalHomeOperations(deps).backup().then(() => null, (failure: unknown) => failure);
      expect(error).toMatchObject({
        code: 'home_restart_failed',
        message: expect.stringMatching(/backup.*checkpoint failed.*restart.*service start failed/iu),
        cause: expect.objectContaining({ message: 'backup checkpoint failed' }),
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('treats baseline runtime configuration without Home data as an empty restore destination', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('baseline-config-empty');
    try {
      await rm(layout.databasePath, { force: true });
      await rm(layout.publicFilesDir, { recursive: true, force: true });
      await rm(layout.privateFilesDir, { recursive: true, force: true });
      await rm(layout.masterSecretPath, { force: true });
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(join(layout.configDir, 'server.env'), 'AUTH_ANONYMOUS_SIGNUP_ENABLED=0\n');
      await expect(stat(join(layout.configDir, 'server.env'))).resolves.toBeTruthy();
      await expect(createPersonalHomeOperations(makeDeps(layout).deps).inspect()).resolves.toMatchObject({
        storage: { destinationEmpty: true },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps status readable and the data protected when the database is damaged', async () => {
    const { root, layout } = await fixture('damaged-database');
    try {
      const { deps } = makeDeps(layout);
      const ops = createPersonalHomeOperations({
        ...deps,
        readDataCountsFromDatabase: async () => { throw new Error('file is not a database'); },
      });
      await expect(ops.inspect()).resolves.toMatchObject({ restoreRecovery: { status: 'none' } });
      await expect(hasInitializedPersonalHome(layout, async () => { throw new Error('file is not a database'); })).resolves.toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['private', 'both'] as const)('restores a backup missing %s file roots and discards the destination files', { timeout: 60_000 }, async (missing) => {
    const source = await fixture('missing-roots-source');
    const destination = await fixture('missing-roots-destination');
    try {
      await rm(source.layout.privateFilesDir, { recursive: true });
      if (missing === 'both') await rm(source.layout.publicFilesDir, { recursive: true });
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      const { deps, events } = makeDeps(destination.layout);
      const start = deps.lifecycle.start;
      const ops = createPersonalHomeOperations({
        ...deps,
        lifecycle: {
          ...deps.lifecycle,
          start: async () => {
            await assertPersonalHomeBootAdmission(destination.layout);
            await start();
          },
        },
      });
      await rm(join(destination.layout.publicFilesDir, 'nested'), { recursive: true });
      await writeFile(join(destination.layout.publicFilesDir, 'old.txt'), 'old public');
      await writeFile(join(destination.layout.privateFilesDir, 'secret.txt'), 'old private');

      const restored = await ops.restore({ archivePath: backup.path, confirmOverwrite: true });
      expect(restored.outcome, restored.error).toBe('restored');
      expect(events).toContain('home:start');
      await expect(readdir(destination.layout.privateFilesDir)).resolves.toEqual([]);
      await expect(readdir(destination.layout.publicFilesDir)).resolves.toEqual(missing === 'both' ? [] : ['nested']);
      if (missing === 'private') {
        await expect(readFile(join(destination.layout.publicFilesDir, 'nested', 'readme.txt'), 'utf8')).resolves.toBe('public');
      }
      await expect(stat(join(destination.layout.dataDir, '.operations', 'restore-journal.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(ops.inspect()).resolves.toMatchObject({ restoreRecovery: { status: 'none' } });
      await expect(assertPersonalHomeBootAdmission(destination.layout)).resolves.toBeUndefined();
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('recovers an interrupted updater restore point missing both file roots and finalizes on retry', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-point-missing-roots');
    try {
      await rm(layout.publicFilesDir, { recursive: true });
      await rm(layout.privateFilesDir, { recursive: true });
      const { deps } = makeDeps(layout);
      const identity = await deps.readIdentity(layout);
      const owner = {
        layout,
        schemaVersion: identity.schemaVersion,
        readIdentityFromDatabase: (databasePath: string) => deps.readIdentityFromDatabase!(layout, databasePath),
        readDataCountsFromDatabase: (databasePath: string) => deps.readDataCountsFromDatabase!(layout, databasePath),
        finalizeConfiguration: (artifact: string) => deps.finalizeConfiguration!(layout, artifact),
        recoverConfiguration: (artifact: string) => deps.recoverConfiguration(layout, artifact),
        operationLeaseHeld: true,
      } as const;
      const releaseBackup = await acquirePersonalHomeOperationLock(layout.dataDir, 'upgrade');
      let archivePath: string;
      try {
        const point = await createPersonalHomeRestorePointWithLease({
          ...owner,
          homeServerIdentityId: identity.homeServerIdentityId,
          happierVersion: '0.2.0',
          configuration: await deps.readConfiguration(layout),
          sqlite: await deps.sqliteMaintenance(layout.databasePath),
        });
        archivePath = point.backup.path;
      } finally {
        await releaseBackup();
      }
      const publicFile = join(layout.publicFilesDir, 'new-public.txt');
      const privateFile = join(layout.privateFilesDir, 'new-private.txt');
      await mkdir(layout.publicFilesDir, { recursive: true });
      await mkdir(layout.privateFilesDir, { recursive: true });
      await writeFile(publicFile, 'new public');
      await writeFile(privateFile, 'new private');
      const releaseRestore = await acquirePersonalHomeOperationLock(layout.dataDir, 'upgrade');
      try {
        const point = await openPersonalHomeRestorePointWithLease({ ...owner, archivePath, expectedHomeServerIdentityId: identity.homeServerIdentityId });
        const hooks = {
          sqliteMaintenance: deps.sqliteMaintenance,
          prepareConfiguration: (configuration: Parameters<PersonalHomeOperationsDeps['prepareConfiguration']>[1]) => deps.prepareConfiguration(layout, configuration),
          inspectConfigurationStorage: (configuration: Parameters<PersonalHomeOperationsDeps['prepareConfiguration']>[1]) => deps.inspectConfigurationStorage!(layout, configuration),
        };
        let running = false;
        const interrupted = await point.restore({
          ...hooks,
          isHomeRunning: async () => running,
          stopHome: async () => { throw new Error('test process has not stopped'); },
          startHome: async () => {
            running = true;
            throw new Error('test process did not finish starting');
          },
        });
        expect(interrupted.outcome, interrupted.error).toBe('recovery_required');
        await expect(inspectPersonalHomeRestoreRecovery(layout)).resolves.toMatchObject({ status: 'rollback_available', phase: 'activating' });
        await expect(readdir(layout.publicFilesDir)).resolves.toEqual([]);
        await expect(readdir(layout.privateFilesDir)).resolves.toEqual([]);
        // The updater recovers the interrupted attempt after stopping its candidate process.
        running = false;
        const recovered = await point.recover();
        expect(recovered.outcome, recovered.error).toBe('rolled_back');
        await expect(readFile(publicFile, 'utf8')).resolves.toBe('new public');
        await expect(readFile(privateFile, 'utf8')).resolves.toBe('new private');
        await expect(inspectPersonalHomeRestoreRecovery(layout)).resolves.toMatchObject({ status: 'none' });

        const restored = await point.restore({ ...hooks, startHome: () => assertPersonalHomeBootAdmission(layout) });
        expect(restored.outcome, restored.error).toBe('restored');
        const finalized = await point.finalize();
        expect(finalized.outcome, finalized.error).toBe('finalized');
        await expect(readdir(layout.publicFilesDir)).resolves.toEqual([]);
        await expect(readdir(layout.privateFilesDir)).resolves.toEqual([]);
        await point.dispose();
      } finally {
        await releaseRestore();
      }
      await expect(createPersonalHomeOperations(deps).inspect()).resolves.toMatchObject({ restoreRecovery: { status: 'none' } });
      await expect(assertPersonalHomeBootAdmission(layout)).resolves.toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('authenticates and automatically finalizes a successful restore while retaining its recovery archive', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-source');
    const destination = await fixture('restore-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await writeFile(destination.layout.databasePath, 'destination-before-restore');
      const { deps, events, setRunning } = makeDeps(destination.layout, {
        // The activated Home can receive a legitimate write after its listener opens.
        // Post-activation counts must remain plausible, not equal the offline stage.
        attestActivatedHome: async () => ({
          authenticated: true,
          homeServerIdentityId: 'home-identity',
          accountCount: 2,
          sessionCount: 1,
        }),
      });
      setRunning(true);
      const ops = createPersonalHomeOperations(deps);
      await expect(ops.restore({ archivePath: backup.path })).rejects.toMatchObject({
        code: 'destination_not_empty', message: expect.stringContaining('confirmOverwrite') });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('destination-before-restore');
      const result = await ops.restore({ archivePath: backup.path, confirmOverwrite: true });
      expect(result.outcome).toBe('restored');
      expect(result.manifest.homeServerIdentityId).toBe('home-identity');
      expect(result.recoveryArchive?.path.startsWith(destination.layout.backupsDir)).toBe(true);
      await expect(verifyPersonalHomeArchive(result.recoveryArchive!.path)).resolves.toMatchObject({
        homeServerIdentityId: 'home-identity',
      });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      expect(events).toContain('home:stop');
      expect(events).toContain('home:start');
      expect(events.filter((event) => event === 'home:stop')).toHaveLength(1);
      expect(events.filter((event) => event === 'home:start')).toHaveLength(1);
      await expect(ops.inspect()).resolves.toMatchObject({ restoreRecovery: { status: 'none' } });
      await expect(stat(join(destination.layout.dataDir, '.operations', 'restore-journal.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      for (const rollbackPath of result.rollbackPaths ?? []) {
        await expect(stat(rollbackPath)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('preserves stored files beside a database with no Accounts until restore is confirmed', async () => {
    const source = await fixture('restore-files-source');
    const destination = await fixture('restore-files-destination');
    try {
      const seedDatabase = async (path: string, withAccount: boolean) => {
        await rm(path);
        const database = new DatabaseSync(path);
        try {
          database.exec(`
            CREATE TABLE Account (id TEXT PRIMARY KEY);
            CREATE TABLE Session (id TEXT PRIMARY KEY);
            CREATE TABLE SimpleCache (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO SimpleCache VALUES ('server.identity.v1', 'home-identity');
          `);
          if (withAccount) database.exec("INSERT INTO Account VALUES ('source-account')");
        } finally {
          database.close();
        }
      };
      const readIdentityFromDatabase = async (_layout: PersonalHomeRuntimeLayout, path: string) => ({
        ...await readPersonalHomeIdentityValueFromSqlite(path),
        schemaVersion: '1',
      });
      const createOperations = (layout: PersonalHomeRuntimeLayout) => createPersonalHomeOperations(makeDeps(layout, {
        readIdentity: (target) => readIdentityFromDatabase(target, target.databasePath),
        readIdentityFromDatabase,
        readDataCountsFromDatabase: (_target, path) => readPersonalHomeDataCountsFromSqlite(path),
        sqliteMaintenance: createPersonalHomeSqliteMaintenance,
      }).deps);
      await seedDatabase(source.layout.databasePath, true);
      await seedDatabase(destination.layout.databasePath, false);
      const backup = await createOperations(source.layout).backup();
      const databaseBefore = await readFile(destination.layout.databasePath);
      const publicFile = join(destination.layout.publicFilesDir, 'destination-only.txt');
      await writeFile(publicFile, 'retained public file');
      const operations = createOperations(destination.layout);

      await expect(operations.restore({ archivePath: backup.path })).rejects.toMatchObject({ code: 'destination_not_empty' });
      await expect(readFile(destination.layout.databasePath)).resolves.toEqual(databaseBefore);
      await expect(readFile(publicFile, 'utf8')).resolves.toBe('retained public file');
      await expect(operations.inspect()).resolves.toMatchObject({ storage: { destinationEmpty: false } });

      const result = await operations.restore({ archivePath: backup.path, confirmOverwrite: true });
      expect(result.outcome, result.error).toBe('restored');
      expect(result.recoveryArchive?.path).toBeDefined();
      const manifest = await verifyPersonalHomeArchive(result.recoveryArchive!.path);
      expect(manifest.entries).toContainEqual(expect.objectContaining({ path: 'files/public/destination-only.txt' }));
      await expect(readFile(publicFile)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('rolls back instead of finalizing when the activated server attests a different Home', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-auth-mismatch-source');
    const destination = await fixture('restore-auth-mismatch-destination');
    const finalizeConfiguration = vi.fn(async (_layout: PersonalHomeRuntimeLayout, artifact: string) => {
      await rm(artifact, { force: true });
    });
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await writeFile(destination.layout.databasePath, 'destination-before-restore');
      const { deps, setRunning } = makeDeps(destination.layout, {
        attestActivatedHome: async () => ({
          authenticated: true,
          homeServerIdentityId: 'different-home',
          accountCount: 1,
          sessionCount: 0,
        }),
        finalizeConfiguration,
      });
      setRunning(true);

      const result = await createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
      });

      expect(result.outcome).toBe('rolled_back');
      expect(result.error).toContain('authenticated readiness attestation failed');
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('destination-before-restore');
      expect(finalizeConfiguration).not.toHaveBeenCalled();
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('leaves every destination byte untouched when the required recovery archive cannot be created', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-recovery-backup-source');
    const destination = await fixture('restore-recovery-backup-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await writeFile(destination.layout.databasePath, 'destination-before-restore');
      await writeFile(join(destination.layout.publicFilesDir, 'nested', 'readme.txt'), 'destination-public-before');
      await writeFile(join(destination.layout.privateFilesDir, 'secret.txt'), 'destination-private-before');
      await writeFile(destination.layout.masterSecretPath, 'destination-secret-before');
      const { deps, events, setRunning } = makeDeps(destination.layout, {
        sqliteMaintenance: async (databasePath) => databasePath === destination.layout.databasePath
          ? {
              checkpoint: async () => { throw new Error('recovery archive failed'); },
              quickCheck: async () => true,
              close: async () => undefined,
            }
          : sqliteOk,
      });
      setRunning(true);

      await expect(createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
      })).rejects.toThrow('recovery archive failed');

      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('destination-before-restore');
      await expect(readFile(join(destination.layout.publicFilesDir, 'nested', 'readme.txt'), 'utf8')).resolves.toBe('destination-public-before');
      await expect(readFile(join(destination.layout.privateFilesDir, 'secret.txt'), 'utf8')).resolves.toBe('destination-private-before');
      await expect(readFile(destination.layout.masterSecretPath, 'utf8')).resolves.toBe('destination-secret-before');
      await expect(stat(join(destination.layout.dataDir, '.operations', 'restore-journal.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(events.filter((event) => event === 'home:stop')).toHaveLength(1);
      expect(events.filter((event) => event === 'home:start')).toHaveLength(1);
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('reports cancellation after the recovery archive and a failed restart as home restart failure', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-cancel-restart-source');
    const destination = await fixture('restore-cancel-restart-destination');
    const abort = new AbortController();
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      let running = true;
      const { deps } = makeDeps(destination.layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; },
          start: async () => { throw new Error('service restart refused'); },
          healthCheck: async () => true,
        },
        sqliteMaintenance: async (databasePath) => ({
          checkpoint: async () => {
            if (databasePath === destination.layout.databasePath) abort.abort();
            return { busy: 0 };
          },
          quickCheck: async () => true,
          close: async () => undefined,
        }),
      });

      const error = await createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
        signal: abort.signal,
      }).then(() => null, (failure: unknown) => failure);
      expect(error).toMatchObject({
        code: 'home_restart_failed',
        message: expect.stringMatching(/cancelled.*restart.*service restart refused/iu),
        cause: expect.objectContaining({ code: 'operation_cancelled' }),
      });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it.each(['empty', 'installed without an Account'])('restores into a destination that is %s, then refuses another identity', async (incumbent) => {
    const source = await fixture('replacement-source');
    const destination = await fixture('replacement-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await rm(join(destination.layout.publicFilesDir, 'nested'), { recursive: true });
      await rm(join(destination.layout.privateFilesDir, 'secret.txt'));
      if (incumbent === 'empty') {
        await rm(destination.layout.databasePath);
        await rm(destination.layout.masterSecretPath);
      } else {
        await writeFile(destination.layout.databasePath, 'new-runtime-database');
      }
      const { deps } = makeDeps(destination.layout, {
        readIdentity: async (layout) => {
          const database = await readFile(layout.databasePath, 'utf8');
          const homeServerIdentityId = database === 'sqlite-fixture' ? 'home-identity' : database;
          return { homeServerIdentityId, schemaVersion: '1' };
        },
        readDataCountsFromDatabase: async (_layout, path) => ({
          accountCount: (await readFile(path, 'utf8')) === 'new-runtime-database' ? 0 : 1,
          sessionCount: 0,
        }),
      });
      const operations = createPersonalHomeOperations(deps);
      await expect(operations.inspect()).resolves.toMatchObject({ storage: { destinationEmpty: true } });
      await expect(operations.verifyBackup({ archivePath: backup.path })).resolves.toMatchObject({ identityMatchesCurrentHome: 'unknown' });
      const restored = await operations.restore({ archivePath: backup.path, expectedHomeServerIdentityId: 'home-identity' });
      expect(restored).toMatchObject({ outcome: 'restored', manifest: { homeServerIdentityId: 'home-identity' } });
      expect(restored.recoveryArchive).toBeUndefined();
      await expect(operations.inspect()).resolves.toMatchObject({ storage: { destinationEmpty: false } });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');

      await writeFile(destination.layout.databasePath, 'existing-other-home');
      await expect(operations.restore({ archivePath: backup.path, confirmOverwrite: true }))
        .rejects.toMatchObject({ code: 'identity_mismatch' });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('existing-other-home');
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('rejects a staged restore that contains no initialized Home account before preserving the destination', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-zero-account-source');
    const destination = await fixture('restore-zero-account-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await writeFile(destination.layout.databasePath, 'destination-before-restore');
      const { deps } = makeDeps(destination.layout, {
        readDataCountsFromDatabase: async (_layout, databasePath) => databasePath === destination.layout.databasePath
          ? { accountCount: 1, sessionCount: 0 }
          : { accountCount: 0, sessionCount: 0 },
      });

      await expect(createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
      })).rejects.toThrow(/account count/u);
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('destination-before-restore');
      await expect(stat(join(destination.layout.dataDir, '.operations', 'restore-journal.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('rolls back when promoted account or session counts differ from the verified post-migration stage', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-count-mismatch-source');
    const destination = await fixture('restore-count-mismatch-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await writeFile(destination.layout.databasePath, 'destination-before-restore');
      const countReads: string[] = [];
      const { deps, events } = makeDeps(destination.layout, {
        readDataCountsFromDatabase: async (_layout, databasePath) => {
          countReads.push(databasePath);
          if (databasePath !== destination.layout.databasePath) return { accountCount: 1, sessionCount: 2 };
          return { accountCount: 1, sessionCount: 3 };
        },
      });
      const result = await createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
      });
      expect(countReads).toContain(destination.layout.databasePath);
      expect(result.outcome).toBe('rolled_back');
      expect(result.error).toMatch(/account\/session counts/u);
      expect(events).not.toContain('home:start');
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('destination-before-restore');
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('keeps the stored destination identity authoritative over a caller-provided restore identity', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-identity-source');
    const destination = await fixture('restore-identity-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      const { deps } = makeDeps(destination.layout, {
        readIdentity: async () => ({ homeServerIdentityId: 'destination-home-identity', schemaVersion: '1' }),
        readIdentityFromDatabase: async () => ({ homeServerIdentityId: 'home-identity', schemaVersion: '1' }),
      });

      await expect(createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
        expectedHomeServerIdentityId: 'home-identity',
      })).rejects.toMatchObject({ code: 'identity_mismatch' });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('rejects caller identity when a non-empty restore destination identity is unreadable', { timeout: 60_000 }, async () => {
    const source = await fixture('restore-unreadable-identity-source');
    const destination = await fixture('restore-unreadable-identity-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      const { deps } = makeDeps(destination.layout, {
        readIdentity: async () => { throw new Error('destination identity is unreadable'); },
      });

      await expect(createPersonalHomeOperations(deps).restore({
        archivePath: backup.path,
        confirmOverwrite: true,
        expectedHomeServerIdentityId: 'home-identity',
      })).rejects.toMatchObject({ code: 'identity_unavailable' });
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('rolls back through the low-level owner when post-swap health fails', { timeout: 60_000 }, async () => {
    const source = await fixture('rollback-source');
    const destination = await fixture('rollback-destination');
    try {
      const backup = await createPersonalHomeOperations(makeDeps(source.layout).deps).backup();
      await writeFile(destination.layout.databasePath, 'destination-before-restore');
      const { deps } = makeDeps(destination.layout, {
        lifecycle: {
          isRunning: async () => false,
          stop: async () => undefined,
          start: async () => undefined,
          healthCheck: async () => false,
        },
      });
      const result = await createPersonalHomeOperations(deps).restore({ archivePath: backup.path, confirmOverwrite: true });
      expect(result.outcome).toBe('rolled_back');
      await expect(readFile(destination.layout.databasePath, 'utf8')).resolves.toBe('destination-before-restore');
    } finally {
      await rm(source.root, { recursive: true, force: true });
      await rm(destination.root, { recursive: true, force: true });
    }
  });

  it('refuses erase before confirmation when the installed Home identity is unreadable', async () => {
    const { root, layout } = await fixture('erase-unreadable-identity');
    try {
      const confirm = vi.fn(async () => false);
      const { deps, events, setRunning } = makeDeps(layout, {
        readIdentity: async () => { throw new Error('identity database unavailable'); },
      });
      setRunning(true);

      await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.toMatchObject({
        code: 'identity_unavailable',
      });
      expect(confirm).not.toHaveBeenCalled();
      expect(events).not.toContain('home:stop');
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('uses the catalog-free erase identity reader and refuses before stop when its re-read becomes unavailable', async () => {
    const { root, layout } = await fixture('erase-identity-unreadable-after-confirmation');
    try {
      let confirmed = false;
      const { deps, events, setRunning } = makeDeps(layout, {
        readIdentity: async () => { throw new Error('installed migration catalog is unavailable'); },
      });
      const depsWithEraseIdentity = {
        ...deps,
        readIdentityForErase: async () => {
          if (confirmed) throw new Error('identity database became unavailable');
          return { homeServerIdentityId: 'home-identity' };
        },
      } as PersonalHomeOperationsDeps;
      setRunning(true);
      const confirm = vi.fn(async () => { confirmed = true; return true; });

      await expect(createPersonalHomeOperations(depsWithEraseIdentity).erase({ confirm })).rejects.toMatchObject({
        code: 'identity_unavailable',
      });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(events).not.toContain('home:stop');
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('confirms the exact running-Home erase preview, revalidates it, then stops and deletes', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('erase');
    try {
      const sibling = join(root, 'sibling.txt');
      await writeFile(sibling, 'preserve');
      const order: string[] = [];
      let running = true;
      const { deps, events } = makeDeps(layout, {
        validateLayout: async () => { order.push('layout:validated'); },
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { order.push('home:stop'); running = false; },
          start: async () => { order.push('home:start'); running = true; },
          healthCheck: async () => true,
        },
      });
      const ops = createPersonalHomeOperations(deps);
      const result = await ops.erase({
        confirm: async (facts) => {
          order.push('confirm');
          expect(facts.paths).toContain(layout.databasePath);
          expect(facts.paths).toContain(layout.publicFilesDir);
          expect(facts.estimatedBytes).toBeGreaterThan(0);
          expect(facts.previewComplete).toBe(true);
          expect(facts.previewReason).toBeNull();
          await expect(stat(join(layout.dataDir, '.operations', 'lock'))).resolves.toBeTruthy();
          await expect(stat(layout.databasePath)).resolves.toBeTruthy();
          return true;
        },
        progress: (stepId) => order.push(`progress:${stepId}`),
      });
      expect(result.removedPaths).toContain(layout.databasePath);
      expect(result.remainingUnknownPaths).toContain(join(layout.dataDir, 'user-marker.txt'));
      expect(result.stoppedRunningHome).toBe(true);
      expect(order.indexOf('confirm')).toBeLessThan(order.indexOf('home:stop'));
      expect(order.indexOf('home:stop')).toBeLessThan(order.indexOf('progress:erasing'));
      expect(order).not.toContain('home:start');
      expect(events).toEqual([]);
      await expect(stat(layout.databasePath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(layout.dataDir, '.operations', 'lock'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(sibling, 'utf8')).resolves.toBe('preserve');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('aborts without confirmation when the erase preview cannot be completed', async () => {
    const { root, layout } = await fixture('erase-preview-incomplete');
    try {
      await symlink(join(root, 'outside'), join(layout.publicFilesDir, 'unsafe-link'));
      const confirm = vi.fn(async () => true);
      await expect(createPersonalHomeOperations(makeDeps(layout).deps).erase({ confirm })).rejects.toMatchObject({
        code: 'erase_preview_incomplete',
      });
      expect(confirm).not.toHaveBeenCalled();
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['running to stopped', true, false],
    ['stopped to running', false, true],
  ] as const)('aborts erase before stop or deletion when the Home writer changes from %s during confirmation', async (_label, initiallyRunning, runningAfterConfirmation) => {
    const { root, layout } = await fixture(`erase-writer-change-${initiallyRunning}-${runningAfterConfirmation}`);
    try {
      let running = initiallyRunning;
      const stop = vi.fn(async () => { running = false; });
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop,
          start: async () => { running = true; },
          healthCheck: async () => true,
        },
      });

      await expect(createPersonalHomeOperations(deps).erase({
        confirm: async () => {
          running = runningAfterConfirmation;
          return true;
        },
      })).rejects.toMatchObject({ code: 'purpose_not_personal_home' });

      expect(stop).not.toHaveBeenCalled();
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('streams an exact erase preview for a large Home without stopping it before confirmation', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('erase-large-preview');
    const { deps, events, setRunning } = makeDeps(layout);
    setRunning(true);
    try {
      for (let offset = 0; offset <= 4096; offset += 64) {
        await Promise.all(Array.from({ length: 64 }, (_, index) => writeFile(join(layout.publicFilesDir, `entry-${offset + index}`), 'x')));
      }
      let estimatedBytes: number | null | undefined;
      await expect(createPersonalHomeOperations(deps).erase({ confirm: async (facts) => {
        estimatedBytes = facts.estimatedBytes;
        expect(await deps.lifecycle.isRunning()).toBe(true);
        return false;
      } })).rejects.toMatchObject({ code: 'confirmation_required' });
      expect(estimatedBytes).toBe(14 + 21 + 6 + 7 + 65 * 64);
      expect(events).toEqual([]);
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps the streamed inspect size projection cancellable without a fixed entry ceiling', async () => {
    const { root, layout } = await fixture('inspect-size-projection-cancelled');
    const controller = new AbortController();
    try {
      await expect(createPersonalHomeOperations(makeDeps(layout).deps).inspect({
        signal: controller.signal,
        progress: (step) => {
          if (step === 'inspecting') controller.abort();
        },
      })).rejects.toMatchObject({ code: 'operation_cancelled' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['prepared', 'committed'] as const)('blocks erase before confirmation or stop while update recovery still owns a %s record', async (phase) => {
    const { root, layout } = await fixture('erase-update-recovery');
    const operationDir = join(layout.dataDir, '.operations');
    const recoveryPath = join(operationDir, 'runtime-update-recovery.v1.json');
    await mkdir(operationDir, { recursive: true });
    await writeFile(recoveryPath, JSON.stringify({
      version: 1,
      phase,
      priorRunning: true,
      previousServiceDefinitionExisted: true,
      runtimeBackup: {
        directoryName: '.relay-runtime-backup-owned',
        hasPayload: true,
        hasRestorableServerBinary: true,
        hasMigrations: true,
        previousEnvText: null,
        previousStateText: null,
      },
      restorePoint: {
        fileName: 'pre-upgrade-owned.tar',
        homeServerIdentityId: 'home-identity',
        schemaVersion: '1',
      },
    }));
    try {
      const { deps, events, setRunning } = makeDeps(layout);
      setRunning(true);
      const confirm = vi.fn(async () => true);

      await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.toMatchObject({
        code: 'operation_recovery_required',
      });
      expect(confirm).not.toHaveBeenCalled();
      expect(events).not.toContain('home:stop');
      await expect(readFile(recoveryPath, 'utf8')).resolves.toContain(`"phase":"${phase}"`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['rollback_available', 'ambiguous'] as const)(
    'refuses erase before lifecycle mutation while restore recovery is %s',
    { timeout: 60_000 },
    async (recoveryState) => {
      const { root, layout } = await fixture(`erase-restore-${recoveryState}`);
      try {
        await writeRestoreRecoveryJournal(layout, recoveryState);
        const confirm = vi.fn(async () => true);
        const isRunning = vi.fn(async () => true);
        const stop = vi.fn(async () => undefined);
        const start = vi.fn(async () => undefined);
        const { deps } = makeDeps(layout, {
          lifecycle: { isRunning, stop, start, healthCheck: async () => true },
        });

        await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.toMatchObject({
          code: 'restore_recovery_required',
        });

        expect(confirm).not.toHaveBeenCalled();
        expect(isRunning).toHaveBeenCalledTimes(2);
        expect(stop).toHaveBeenCalledTimes(1);
        expect(start).not.toHaveBeenCalled();
        await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
        await expect(readFile(layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.each([
    ['decline', async () => false],
    ['prompt failure', async () => { throw new Error('prompt transport failed'); }],
  ])('leaves a running Home untouched and preserves bytes on erase %s', { timeout: 60_000 }, async (_label, confirm) => {
    const { root, layout } = await fixture('erase-declined');
    try {
      let running = true;
      const events: string[] = [];
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { events.push('home:stop'); running = false; },
          start: async () => { events.push('home:start'); running = true; },
          healthCheck: async () => true,
        },
      });
      await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.toBeTruthy();
      expect(events).toEqual([]);
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ['declined confirmation', async () => false, async () => { throw new Error('service start failed'); }],
    ['prompt failure', async () => { throw new Error('prompt transport failed'); }, async () => undefined],
  ])('does not invoke restart after %s because confirmation precedes the lifecycle boundary', { timeout: 60_000 }, async (_label, confirm, start) => {
    const { root, layout } = await fixture('erase-restart-failed');
    try {
      let running = true;
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; },
          start: async () => { await start(); running = true; },
          healthCheck: async () => false,
        },
      });

      await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.not.toMatchObject({ code: 'home_restart_failed' });
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restarts a previously running Home when erase stop throws after stopping it', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('erase-partial-stop');
    try {
      let running = true;
      const events: string[] = [];
      const confirm = vi.fn(async () => true);
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { events.push('home:stop'); running = false; throw new Error('partial stop'); },
          start: async () => { events.push('home:start'); running = true; },
          healthCheck: async () => true,
        },
      });

      await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.toThrow('partial stop');
      expect(events).toEqual(['home:stop', 'home:start']);
      expect(running).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['cancelled', 'preflight', 'restart_failed'] as const)('recovers an intact Home when erase is %s after stop', async (failure) => {
    const { root, layout } = await fixture(`erase-after-stop-${failure}`);
    const controller = new AbortController();
    let running = true;
    const { deps } = makeDeps(layout, {
      lifecycle: {
        isRunning: async () => running,
        stop: async () => {
          running = false;
          if (failure === 'preflight') {
            // A new unsafe target appears after confirmation and before destructive preflight.
            await mkdir(dirname(layout.irohEndpointKeyPath), { recursive: true });
            await symlink(layout.masterSecretPath, layout.irohEndpointKeyPath);
          } else controller.abort();
        },
        start: async () => {
          if (failure === 'restart_failed') throw new Error('service restart refused');
          running = true;
        },
        healthCheck: async () => true,
      },
    });
    try {
      await expect(createPersonalHomeOperations(deps).erase({ confirm: async () => true, signal: controller.signal }))
        .rejects.toMatchObject({ code: failure === 'restart_failed' ? 'home_restart_failed' : failure === 'preflight' ? 'unsafe_data_root' : 'operation_cancelled' });
      expect(running).toBe(failure !== 'restart_failed');
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('restarts the intact Home if the progress transport fails immediately before deletion', async () => {
    const { root, layout } = await fixture('erase-progress-failed');
    const { deps, events, setRunning } = makeDeps(layout);
    setRunning(true);
    try {
      await expect(createPersonalHomeOperations(deps).erase({
        confirm: async () => true,
        progress: (step) => { if (step === 'erasing') throw new Error('progress transport failed'); },
      })).rejects.toThrow('progress transport failed');
      expect(events).toEqual(['home:stop', 'home:start']);
      expect(await deps.lifecycle.isRunning()).toBe(true);
      expect(await readFile(layout.databasePath, 'utf8')).toBe('sqlite-fixture');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('reports a failed recovery restart when erase stop throws after partially stopping the Home', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('erase-partial-stop-restart-failed');
    try {
      let running = true;
      const confirm = vi.fn(async () => true);
      const { deps } = makeDeps(layout, {
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; throw new Error('partial stop'); },
          start: async () => { throw new Error('service start failed'); },
          healthCheck: async () => true,
        },
      });

      await expect(createPersonalHomeOperations(deps).erase({ confirm })).rejects.toMatchObject({
        code: 'home_restart_failed',
        message: expect.stringMatching(/erase was not performed.*partial stop.*restart.*needs attention/iu),
      });
      expect(confirm).toHaveBeenCalledTimes(1);
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('aborts without stopping or deleting when the canonical layout changes after confirmation', { timeout: 60_000 }, async () => {
    const first = await fixture('erase-layout-first');
    const second = await fixture('erase-layout-second');
    try {
      let current = first.layout;
      const { deps } = makeDeps(first.layout, { resolveLayout: async () => current });
      await expect(createPersonalHomeOperations(deps).erase({
        confirm: async (facts) => {
          expect(facts.paths).toContain(first.layout.databasePath);
          expect(facts.paths).not.toContain(second.layout.databasePath);
          current = second.layout;
          return true;
        },
      })).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      await expect(readFile(first.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(second.layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(readFile(second.layout.masterSecretPath, 'utf8')).resolves.toBe('master-secret-fixture');
    } finally {
      await rm(first.root, { recursive: true, force: true });
      await rm(second.root, { recursive: true, force: true });
    }
  });

  it('routes backup and erase through the same data-operation lock and refuses while another operation owns it', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('lock');
    try {
      const { deps } = makeDeps(layout);
      const ops = createPersonalHomeOperations(deps);
      const release = await acquirePersonalHomeOperationLock(layout.dataDir, 'backup');
      try {
        await expect(ops.erase({ confirm: async () => true })).rejects.toMatchObject({ code: 'operation_in_progress' });
        await expect(ops.backup()).rejects.toMatchObject({ code: 'operation_in_progress' });
      } finally {
        await release();
      }
      await expect(stat(join(layout.dataDir, '.operations', 'lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('claims the Home owner through the server one-shot under the data-operation lease without stopping the running Home', async () => {
    const { root, layout } = await fixture('claim-owner');
    try {
      const output = {
        v: 1,
        command: 'claim-home-owner',
        intent: 'initial_claim',
        homeServerIdentityId: 'home-identity',
        targetAccountId: 'acct_1',
        result: { status: 'claimed', ownerAccountId: 'acct_1' },
      } as const;
      const invocations: unknown[] = [];
      const { deps, events, setRunning } = makeDeps(layout, {
        runOwnerClaimCommand: async (commandLayout, targetAccountId) => {
          const lock = JSON.parse(await readFile(join(layout.dataDir, '.operations', 'lock'), 'utf8')) as { operation: string };
          invocations.push({ dataDir: commandLayout.dataDir, targetAccountId, leaseOperation: lock.operation });
          return output;
        },
      });
      setRunning(true);
      const progress: string[] = [];
      const ops = createPersonalHomeOperations(deps);

      await expect(ops.claimOwner({ accountId: 'acct_1', progress: (step) => progress.push(step) })).resolves.toEqual(output);

      expect(invocations).toEqual([{ dataDir: layout.dataDir, targetAccountId: 'acct_1', leaseOperation: 'claim_owner' }]);
      // SQLite WAL admits the one-shot's single transaction beside the running server; the
      // claim never stops, restarts, or quarantines the Home.
      expect(events).toEqual([]);
      expect(progress).toContain('claiming_owner');
      await expect(stat(join(layout.dataDir, '.operations', 'lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses the owner claim without running the one-shot while another operation owns the Home or it is not a Personal Home', async () => {
    const { root, layout } = await fixture('claim-owner-refused');
    try {
      let invoked = 0;
      const runOwnerClaimCommand = async (): Promise<never> => {
        invoked += 1;
        throw new Error('the claim one-shot must not run');
      };
      const busy = makeDeps(layout, { runOwnerClaimCommand });
      const release = await acquirePersonalHomeOperationLock(layout.dataDir, 'backup');
      try {
        await expect(createPersonalHomeOperations(busy.deps).claimOwner({ accountId: 'acct_1' }))
          .rejects.toMatchObject({ code: 'operation_in_progress' });
      } finally {
        await release();
      }
      const generic = makeDeps(layout, {
        runOwnerClaimCommand,
        readPurpose: async (): Promise<ManagedRelayPurpose> => ({ kind: 'generic' }),
      });
      await expect(createPersonalHomeOperations(generic.deps).claimOwner({ accountId: 'acct_1' }))
        .rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      expect(invoked).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('enforces the personal-home purpose before any operation touches the Home', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('purpose');
    try {
      const { deps, events } = makeDeps(layout, {
        readPurpose: async (): Promise<ManagedRelayPurpose> => ({ kind: 'generic' }),
      });
      const ops = createPersonalHomeOperations(deps);
      const relocateInput = makeRelocateInput();
      await expect(ops.inspect()).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      await expect(ops.backup()).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      await expect(ops.restore({ archivePath: join(root, 'missing.tar'), confirmOverwrite: true })).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      await expect(ops.verifyBackup({ archivePath: join(root, 'missing.tar') })).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      await expect(ops.erase({ confirm: async () => true })).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      await expect(ops.relocate(relocateInput)).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      expect(events).toEqual([]);
      await expect(stat(join(layout.dataDir, '.operations', 'lock'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('dispatches relocation through the opaque destination owner and leaves the source durably quarantined', { timeout: 60_000 }, async () => {
    const source = await fixture('relocate-source');
    try {
      const { deps, events, setRunning } = makeDeps(source.layout, {
        readIdentity: async () => ({ homeServerIdentityId: 'srv_home_identity', schemaVersion: '1' }),
      });
      setRunning(true);
      let quarantined = false;
      const input = makeRelocateInput();
      const stage = vi.fn(input.destination.stage);
      const commit = vi.fn(input.destination.commit);
      const publishDestination = vi.fn(async () => {
        events.push('publish');
        return publishedDestinationDescriptor;
      });
      const ops = createPersonalHomeOperations({
        ...deps,
        lifecycle: {
          ...deps.lifecycle,
          quarantine: async () => { events.push('home:quarantine'); quarantined = true; },
          activate: async () => { events.push('home:activate'); quarantined = false; },
          readServiceStatus: async () => ({ running: !quarantined, quarantined }),
        },
      });
      const result = await ops.relocate({
        ...input,
        destination: { ...input.destination, stage, commit },
        publishDestination,
      });
      expect(result).toMatchObject({
        operationId: 'system-task:relocation-1',
        status: 'committed',
        destinationMachineId: 'destination-machine',
      });
      expect(events).toEqual(['home:stop', 'sqlite:checkpoint', 'sqlite:close', 'home:quarantine', 'publish']);
      expect(events).not.toContain('home:start');
      expect(stage).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(publishDestination).toHaveBeenCalledWith(expect.objectContaining({ homeServerIdentityId: 'srv_home_identity' }));
      const marker = JSON.parse(await readFile(join(source.layout.dataDir, '.operations', 'relocation-source.json'), 'utf8')) as { phase: string };
      expect(marker.phase).toBe('committed');
      await expect(assertPersonalHomeBootAdmission(source.layout)).rejects.toMatchObject({ reason: 'relocation_source_blocked' });
      const confirmErase = vi.fn(async () => true);
      await expect(ops.erase({ confirm: confirmErase })).resolves.toMatchObject({ outcome: 'completed', stoppedRunningHome: false });
      expect(confirmErase).toHaveBeenCalledOnce();
      await expect(readFile(source.layout.databasePath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(join(source.layout.dataDir, 'user-marker.txt'), 'utf8')).resolves.toBe('home-data');
    } finally {
      await rm(source.root, { recursive: true, force: true });
    }
  });

  it('restores the source when relocation stop throws after actually stopping it', async () => {
    const source = await fixture('relocate-ambiguous-stop');
    try {
      const { deps } = makeDeps(source.layout, {
        readIdentity: async () => ({ homeServerIdentityId: 'srv_home_identity', schemaVersion: '1' }),
      });
      let running = true;
      let quarantined = false;
      const activate = vi.fn(async () => { running = true; quarantined = false; });
      const input = makeRelocateInput();
      const stage = vi.fn(input.destination.stage);
      const ops = createPersonalHomeOperations({
        ...deps,
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; throw new Error('service stop response lost'); },
          start: async () => { running = true; },
          quarantine: async () => { running = false; quarantined = true; },
          activate,
          readServiceStatus: async () => ({ running, quarantined }),
        },
      });

      await expect(ops.relocate({
        ...input,
        destination: { ...input.destination, stage },
      })).rejects.toThrow('service stop response lost');
      expect(activate).toHaveBeenCalledTimes(1);
      expect(running).toBe(true);
      expect(stage).not.toHaveBeenCalled();
    } finally {
      await rm(source.root, { recursive: true, force: true });
    }
  });

  it('returns a reserved source to service across a process restart when the destination staged nothing', { timeout: 60_000 }, async () => {
    const source = await fixture('relocate-restart-return');
    try {
      const { deps } = makeDeps(source.layout, {
        readIdentity: async () => ({ homeServerIdentityId: 'srv_home_identity', schemaVersion: '1' }),
      });
      let running = true;
      let quarantined = false;
      const activate = vi.fn(async () => { running = true; quarantined = false; });
      const lifecycle = {
        isRunning: async () => running,
        stop: async () => { running = false; },
        start: async () => { running = true; },
        healthCheck: async () => true,
        quarantine: async () => { running = false; quarantined = true; },
        activate,
        readServiceStatus: async () => ({ running, quarantined }),
      };
      const reserving = makeRelocateInput();
      let destinationStatusReads = 0;
      await expect(createPersonalHomeOperations({ ...deps, lifecycle }).relocate({
        ...reserving,
        destination: {
          ...reserving.destination,
          stage: async () => { throw new Error('transport closed'); },
          status: async (operationId) => {
            if (destinationStatusReads++ === 0) return { operationId, status: 'absent' as const };
            throw new Error('destination unreachable');
          },
        },
      })).rejects.toThrow('transport closed');
      expect(running).toBe(false);

      // A new process owns no invocation-local memory of the pre-relocation state.
      const restarted = makeRelocateInput();
      const abort = vi.fn(restarted.destination.abort);
      await expect(createPersonalHomeOperations({ ...deps, lifecycle }).relocate({
        ...restarted,
        recoveryAction: 'return_to_source',
        destination: {
          ...restarted.destination,
          abort,
          status: async (operationId) => ({ operationId, status: 'absent' as const }),
        },
      })).resolves.toMatchObject({ status: 'returned' });

      expect(activate).toHaveBeenCalledTimes(1);
      expect(running).toBe(true);
      expect(abort).not.toHaveBeenCalled();
      const marker = JSON.parse(await readFile(join(source.layout.dataDir, '.operations', 'relocation-source.json'), 'utf8')) as { phase: string };
      expect(marker.phase).toBe('returned_to_source');
    } finally {
      await rm(source.root, { recursive: true, force: true });
    }
  });

  it('releases a failed reservation without starting a Home that was already stopped', { timeout: 60_000 }, async () => {
    const source = await fixture('relocate-initially-stopped');
    try {
      const { deps } = makeDeps(source.layout, {
        readIdentity: async () => ({ homeServerIdentityId: 'srv_home_identity', schemaVersion: '1' }),
      });
      let running = false;
      let quarantined = false;
      const activate = vi.fn(async () => { running = true; quarantined = false; });
      const input = makeRelocateInput();
      const ops = createPersonalHomeOperations({
        ...deps,
        lifecycle: {
          isRunning: async () => running,
          stop: async () => { running = false; },
          start: async () => { running = true; },
          healthCheck: async () => true,
          quarantine: async () => { running = false; quarantined = true; },
          activate,
          readServiceStatus: async () => ({ running, quarantined }),
        },
      });

      await expect(ops.relocate({
        ...input,
        destination: {
          ...input.destination,
          stage: async () => { throw new Error('transport closed'); },
          status: async (operationId) => ({ operationId, status: 'absent' as const }),
        },
      })).rejects.toThrow('transport closed');

      expect(activate).not.toHaveBeenCalled();
      expect(running).toBe(false);
      const marker = JSON.parse(await readFile(join(source.layout.dataDir, '.operations', 'relocation-source.json'), 'utf8')) as { phase: string };
      expect(marker.phase).toBe('returned_to_source');
    } finally {
      await rm(source.root, { recursive: true, force: true });
    }
  });

  it('verifies a backup through the archive owner and compares identity without leaking secrets', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('verify');
    try {
      const ops = createPersonalHomeOperations(makeDeps(layout).deps);
      const backup = await createPersonalHomeBackup({
        layout,
        outputPath: join(layout.backupsDir, 'home.tar'),
        stagingDir: join(root, 'staging'),
        homeServerIdentityId: 'home-identity',
        schemaVersion: '1',
        happierVersion: '0.0.0',
        configuration: {},
        sqlite: sqliteOk,
      });
      const matched = await ops.verifyBackup({ archivePath: backup.path });
      expect(matched.manifest.version).toBe(1);
      expect(matched.archiveBytes).toBe(backup.archiveBytes);
      expect(matched.identityMatchesCurrentHome).toBe('match');
      expect(JSON.stringify(matched)).not.toContain('master-secret-fixture');
      const other = await createPersonalHomeBackup({
        layout,
        outputPath: join(layout.backupsDir, 'other.tar'),
        stagingDir: join(root, 'staging-other'),
        homeServerIdentityId: 'other-home',
        schemaVersion: '1',
        happierVersion: '0.0.0',
        configuration: {},
        sqlite: sqliteOk,
      });
      expect((await ops.verifyBackup({ archivePath: other.path })).identityMatchesCurrentHome).toBe('mismatch');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('inspects purpose, identity, layout, storage, and only the master-secret fingerprint', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('inspect');
    try {
      const { deps } = makeDeps(layout);
      const inspection = await createPersonalHomeOperations(deps).inspect();
      expect(inspection.purpose).toBe('personal-home');
      expect(inspection.canonicalServerUrl).toBe('http://127.0.0.1:43110');
      expect(inspection.layout.dataDir).toBe(layout.dataDir);
      expect(inspection.identity).toEqual({ homeServerIdentityId: 'home-identity', schemaVersion: '1' });
      expect(inspection.masterSecret).toEqual({ present: true, fingerprint: fingerprintMasterSecret('master-secret-fixture') });
      expect(inspection.storage.databasePresent).toBe(true);
      expect(inspection.running).toBe(false);
      expect(inspection.storage.latestBackup).toBeNull();
      expect(JSON.stringify(inspection)).not.toContain('master-secret-fixture');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('automatically finalizes a completed restore journal on the next operations contact', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-contact-completed');
    try {
      await writeRestoreRecoveryJournal(layout, 'finalization_available');
      const artifact = join(layout.configDir, 'server.env.00000000-0000-4000-8000-000000000001.restore-rollback');
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(artifact, 'previous-configuration');

      const { deps, setRunning } = makeDeps(layout);
      setRunning(true);
      await expect(createPersonalHomeOperations(deps).reconcileRestore()).resolves.toMatchObject({
        outcome: 'finalized',
      });
      await expect(stat(join(layout.dataDir, '.operations', 'restore-journal.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(artifact)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps completed restore files while the Home is stopped and starts the restored Home before explicit cleanup', async () => {
    const { root, layout } = await fixture('restore-contact-completed-stopped');
    try {
      await writeRestoreRecoveryJournal(layout, 'finalization_available');
      const artifact = join(layout.configDir, 'server.env.00000000-0000-4000-8000-000000000001.restore-rollback');
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(artifact, 'previous-configuration');
      const { deps, events } = makeDeps(layout, {
        finalizeConfiguration: async (_layout, path) => {
          expect(await deps.lifecycle.isRunning()).toBe(true);
          await rm(path);
        },
      });
      const ops = createPersonalHomeOperations(deps);
      await expect(ops.reconcileRestore()).resolves.toMatchObject({ outcome: 'recovery_required' });
      await expect(ops.inspect()).resolves.toMatchObject({
        running: false,
        restoreRecovery: { status: 'finalization_available', phase: 'completed' },
      });
      await expect(readFile(artifact, 'utf8')).resolves.toBe('previous-configuration');
      await expect(ops.recoverRestore()).resolves.toMatchObject({ outcome: 'restored', restartedHome: true });
      expect(events).toEqual(['home:start']);
      await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('sqlite-fixture');
      await expect(stat(artifact)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('identifies staged recovery material before a restore has touched any Home targets', async () => {
    const { root, layout } = await fixture('restore-contact-prepared');
    try {
      await writeRestoreRecoveryJournal(layout, 'rollback_available');
      await expect(createPersonalHomeOperations(makeDeps(layout).deps).inspect()).resolves.toMatchObject({
        restoreRecovery: { status: 'rollback_available', phase: 'prepared', affectedTargets: [expect.stringContaining('.restore-stage-')] },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('retains the completed restore rollback while relocation is activating', async () => {
    const { root, layout } = await fixture('relocation-activating-restore');
    try {
      await writeRestoreRecoveryJournal(layout, 'finalization_available');
      const artifact = join(layout.configDir, 'server.env.00000000-0000-4000-8000-000000000001.restore-rollback');
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(artifact, 'previous-configuration');
      await writeFile(join(layout.dataDir, '.operations', 'relocation-destination.json'), JSON.stringify({
        version: 1,
        operationId: 'relocation-1',
        status: 'activating',
        bundleSha256: 'a'.repeat(64),
        expectedHomeServerIdentityId: publishedDestinationDescriptor.homeServerIdentityId,
        expectedCanonicalServerUrl: publishedDestinationDescriptor.canonicalServerUrl,
        sourceDescriptorRevision: 1,
        connectionDescriptor: publishedDestinationDescriptor,
        authenticated: true,
        accountCount: 1,
        sessionCount: 0,
      }));
      const { deps, setRunning, events } = makeDeps(layout);
      setRunning(true);
      await expect(createPersonalHomeOperations(deps).recoverRestore()).resolves.toMatchObject({ outcome: 'recovery_required' });
      await expect(readFile(artifact, 'utf8')).resolves.toBe('previous-configuration');
      expect(events).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ...(['prepared', 'preserving', 'promoting', 'applying_configuration', 'activating', 'completed', 'rolling_back'] as const)
      .map((phase) => [phase, 'initialized'] as const),
    ['prepared', 'empty'],
    ...(['prepared', 'preserving', 'promoting', 'applying_configuration', 'activating', 'completed', 'rolling_back'] as const)
      .map((phase) => [phase, 'uninitialized'] as const),
  ] as const)(
    'recovers and restores again after an interrupted %s phase (%s destination)',
    { timeout: 60_000 },
    async (phase, incumbent) => {
      const source = await fixture('interruption-source');
      const { root, layout } = await fixture('interruption-target');
      try {
        const configPath = join(layout.configDir, 'server.env');
        const publicPath = join(layout.publicFilesDir, 'nested', 'readme.txt');
        await mkdir(layout.configDir, { recursive: true });
        await writeFile(configPath, 'previous-configuration');
        if (incumbent === 'empty') {
          await rm(layout.dataDir, { recursive: true, force: true });
        } else if (incumbent === 'uninitialized') {
          await writeFile(layout.databasePath, 'uninitialized-database');
        }
        await writeFile(source.layout.databasePath, 'incoming-database');
        await writeFile(join(source.layout.publicFilesDir, 'nested', 'readme.txt'), 'incoming-file');
        const incoming = await createPersonalHomeBackup({
          layout: source.layout,
          outputPath: join(source.layout.backupsDir, 'incoming.tar'),
          stagingDir: join(source.root, 'backup-staging'),
          homeServerIdentityId: 'home-identity',
          schemaVersion: '1',
          happierVersion: '0.0.0',
          configuration: {},
          sqlite: sqliteOk,
        });
        const recoveryPath = join(layout.backupsDir, 'recovery.tar');
        const loader = fileURLToPath(new URL('../../../registerSourceRuntime.mjs', import.meta.url));
        const child = fileURLToPath(new URL('./restoreInterruptionChild.mjs', import.meta.url));
        const interruption = await promisify(execFile)(process.execPath, [
          '--conditions=happier-source', '--import', loader, child, root, incoming.path, recoveryPath, phase, incumbent,
        ], { env: { ...process.env, HOME: root, USERPROFILE: root, TMPDIR: root, TMP: root, TEMP: root } }).catch((error: NodeJS.ErrnoException) => {
          if (Number(error.code) !== 42) throw error;
          return error.code;
        });
        expect(interruption).toBe(42);
        expect(await readFile(join(root, 'service-commands'), 'utf8')).toMatch(/^stop\n/u);

        const journalPath = join(layout.dataDir, '.operations', 'restore-journal.json');
        const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { stage: string; configurationRollbackArtifact?: string };
        const completed = phase === 'completed';
        const shouldRun = completed || incumbent === 'initialized';
        const { deps, events } = makeDeps(layout, {
          readDataCountsFromDatabase: async (_layout, databasePath) => ({
            accountCount: (await readFile(databasePath, 'utf8')) === 'uninitialized-database' ? 0 : 1,
            sessionCount: 0,
          }),
          recoverConfiguration: async (_layout, artifact) => writeFile(configPath, await readFile(artifact)),
        });
        let checkingRecovery = true;
        const ops = createPersonalHomeOperations({
          ...deps,
          lifecycle: {
            ...deps.lifecycle,
            start: async () => {
              await assertPersonalHomeBootAdmission(layout);
              if (checkingRecovery && !shouldRun) {
                throw new Error('Personal Home lifecycle start did not produce a fresh matching startup receipt');
              }
              await deps.lifecycle.start();
            },
            healthCheck: async () => {
              if (!checkingRecovery) return true;
              await expect(stat(journal.stage)).resolves.toBeTruthy();
              if (journal.configurationRollbackArtifact) {
                await expect(readFile(journal.configurationRollbackArtifact, 'utf8')).resolves.toBe('previous-configuration');
              }
              await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe(completed ? 'incoming-database' : 'sqlite-fixture');
              await expect(readFile(configPath, 'utf8')).resolves.toBe(completed ? 'incoming-configuration' : 'previous-configuration');
              await expect(readFile(publicPath, 'utf8')).resolves.toBe(completed ? 'incoming-file' : 'public');
              return true;
            },
          },
        });
        const inspection = await ops.inspect();
        expect(inspection.restoreRecovery).toMatchObject({
          phase,
          status: completed ? 'finalization_available' : 'rollback_available',
        });
        expect(inspection.restoreRecovery.affectedTargets.length).toBeGreaterThan(0);
        await expect(ops.recoverRestore()).resolves.toMatchObject({
          outcome: completed ? 'restored' : 'rolled_back', restartedHome: shouldRun,
        });
        expect(events).toEqual(shouldRun ? ['home:start'] : []);
        checkingRecovery = false;
        await expect(ops.inspect()).resolves.toMatchObject({ running: shouldRun, restoreRecovery: { status: 'none' } });
        await expect(stat(journal.stage)).rejects.toMatchObject({ code: 'ENOENT' });
        if (journal.configurationRollbackArtifact) {
          await expect(stat(journal.configurationRollbackArtifact)).rejects.toMatchObject({ code: 'ENOENT' });
        }
        if (incumbent === 'initialized') {
          await expect(verifyPersonalHomeArchive(recoveryPath)).resolves.toMatchObject({ homeServerIdentityId: 'home-identity' });
        } else if (!completed) {
          if (incumbent === 'empty') {
            await expect(stat(layout.databasePath)).rejects.toMatchObject({ code: 'ENOENT' });
          } else {
            await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('uninitialized-database');
          }
          await expect(readFile(configPath, 'utf8')).resolves.toBe('previous-configuration');
        }
        await expect(ops.restore({ archivePath: incoming.path, confirmOverwrite: true })).resolves.toMatchObject({ outcome: 'restored' });
        await expect(readFile(layout.databasePath, 'utf8')).resolves.toBe('incoming-database');
      } finally {
        await rm(source.root, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('reads a Home without a restore while another operation holds it', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-contact-concurrent');
    try {
      const release = await acquirePersonalHomeOperationLock(layout.dataDir, 'inspect');
      try {
        await expect(createPersonalHomeOperations(makeDeps(layout).deps).reconcileRestore()).resolves.toMatchObject({ outcome: 'none' });
      } finally {
        await release();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('surfaces completed-journal finalization failure and blocks ordinary mutation', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-contact-completed-failure');
    try {
      await writeRestoreRecoveryJournal(layout, 'finalization_available');
      const artifact = join(layout.configDir, 'server.env.00000000-0000-4000-8000-000000000001.restore-rollback');
      await mkdir(layout.configDir, { recursive: true });
      await writeFile(artifact, 'previous-configuration');
      const { deps, setRunning } = makeDeps(layout, {
        finalizeConfiguration: async () => { throw new Error('configuration cleanup unavailable'); },
      });
      setRunning(true);
      const ops = createPersonalHomeOperations(deps);

      await expect(ops.backup({ outputPath: join(layout.backupsDir, 'must-not-exist.tar') })).rejects.toMatchObject({
        code: 'restore_recovery_required',
        message: expect.stringContaining('configuration cleanup unavailable'),
      });
      await expect(stat(join(layout.backupsDir, 'must-not-exist.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(join(layout.dataDir, '.operations', 'restore-journal.json'))).resolves.toBeTruthy();
      await expect(ops.inspect()).resolves.toMatchObject({
        restoreRecovery: { status: 'finalization_available', phase: 'completed' },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('revalidates and finalizes a valid running activating candidate on the next operations contact', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-contact-activating-valid');
    try {
      const backup = await createPersonalHomeBackup({
        layout,
        outputPath: join(layout.backupsDir, 'contact.tar'),
        stagingDir: join(root, 'backup-staging'),
        homeServerIdentityId: 'home-identity',
        schemaVersion: '1',
        happierVersion: '0.0.0',
        configuration: {},
        sqlite: sqliteOk,
      });
      const interrupted = await writeActivatingRestoreJournal(layout, backup.manifest);
      const { deps, setRunning } = makeDeps(layout);
      setRunning(true);

      await expect(createPersonalHomeOperations(deps).inspect()).resolves.toMatchObject({
        restoreRecovery: { status: 'none' },
      });
      await expect(stat(interrupted.journalPath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(interrupted.stage)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(interrupted.configurationRollbackArtifact)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(interrupted.rollbackPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stops an invalid activating candidate, preserves recovery artifacts, and blocks ordinary mutation', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-contact-activating-invalid');
    try {
      const backup = await createPersonalHomeBackup({
        layout,
        outputPath: join(layout.backupsDir, 'contact.tar'),
        stagingDir: join(root, 'backup-staging'),
        homeServerIdentityId: 'home-identity',
        schemaVersion: '1',
        happierVersion: '0.0.0',
        configuration: {},
        sqlite: sqliteOk,
      });
      const interrupted = await writeActivatingRestoreJournal(layout, backup.manifest);
      let running = true;
      const stop = vi.fn(async () => { running = false; });
      const { deps } = makeDeps(layout, {
        lifecycle: { isRunning: async () => running, stop, start: async () => { running = true; }, healthCheck: async () => true },
        attestActivatedHome: async () => ({ authenticated: true, homeServerIdentityId: 'home-identity', accountCount: 2, sessionCount: 0 }),
      });

      await expect(createPersonalHomeOperations(deps).backup({ outputPath: join(layout.backupsDir, 'must-not-exist.tar') })).rejects.toMatchObject({
        code: 'restore_recovery_required',
      });
      expect(stop).toHaveBeenCalledTimes(1);
      expect(running).toBe(false);
      await expect(stat(interrupted.journalPath)).resolves.toBeTruthy();
      await expect(stat(interrupted.stage)).resolves.toBeTruthy();
      await expect(readFile(interrupted.configurationRollbackArtifact, 'utf8')).resolves.toBe('previous-configuration');
      await expect(readFile(interrupted.rollbackPath, 'utf8')).resolves.toBe('previous-database');
      await expect(stat(join(layout.backupsDir, 'must-not-exist.tar'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(createPersonalHomeOperations(deps).inspect()).resolves.toMatchObject({
        restoreRecovery: { status: 'rollback_available', phase: 'activating' },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('stops before blocking an ambiguous journal without trusting journal-controlled paths', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('restore-contact-ambiguous');
    try {
      const outside = join(root, 'outside-sentinel');
      await writeFile(outside, 'preserve');
      await mkdir(join(layout.dataDir, '.operations'), { recursive: true });
      await writeFile(join(layout.dataDir, '.operations', 'restore-journal.json'), JSON.stringify({ phase: 'activating', target: outside }));
      let running = true;
      const stop = vi.fn(async () => { running = false; });
      const { deps } = makeDeps(layout, {
        lifecycle: { isRunning: async () => running, stop, start: async () => { running = true; }, healthCheck: async () => true },
      });

      await expect(createPersonalHomeOperations(deps).backup({ outputPath: join(layout.backupsDir, 'must-not-exist.tar') })).rejects.toMatchObject({
        code: 'restore_recovery_required',
      });
      expect(stop).toHaveBeenCalledTimes(1);
      expect(running).toBe(false);
      await expect(readFile(outside, 'utf8')).resolves.toBe('preserve');
      await expect(stat(join(layout.dataDir, '.operations', 'restore-journal.json'))).resolves.toBeTruthy();
      await expect(createPersonalHomeOperations(deps).inspect()).resolves.toMatchObject({
        restoreRecovery: { status: 'ambiguous', affectedTargets: [] },
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('inspects manifest metadata without treating arbitrary tar files as Personal Home backups', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('inspect-backup-metadata');
    try {
      const olderPath = join(layout.backupsDir, 'personal-home-valid.tar');
      const newestPath = join(layout.backupsDir, 'newest-placeholder.tar');
      const { deps } = makeDeps(layout);
      const created = await createPersonalHomeOperations(deps).backup({ outputPath: olderPath });
      await writeFile(newestPath, Buffer.alloc(4096));
      await utimes(newestPath, new Date('2026-02-02T03:04:05.006Z'), new Date('2026-02-02T03:04:05.006Z'));
      await mkdir(join(layout.backupsDir, 'directory.tar'));
      await symlink(newestPath, join(layout.backupsDir, 'alias.tar'));
      await writeFile(join(layout.backupsDir, 'ignored.txt'), 'not an archive');

      const inspection = await createPersonalHomeOperations(deps).inspect();
      expect(inspection.storage.backupsCount).toBe(1);
      expect(inspection.storage.backupsCountComplete).toBe(true);
      expect(inspection.storage.latestBackup).toEqual({
        path: olderPath,
        createdAt: created.manifest.createdAt,
        archiveBytes: created.archiveBytes,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('streams the complete backup inventory beyond the former manifest-count ceiling', { timeout: 120_000 }, async () => {
    const { root, layout } = await fixture('inspect-backup-inventory-complete');
    try {
      const { deps } = makeDeps(layout);
      const total = 34;
      const created: Array<Readonly<{ path: string; createdAt: string; archiveBytes: number }>> = [];
      for (let index = 0; index < total; index += 1) {
        const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, index * 7)).toISOString();
        created.push(await writeInventoryFixtureArchive({
          backupsDir: layout.backupsDir,
          name: `personal-home-${String(index).padStart(3, '0')}.tar`,
          createdAt,
          mtimeMs: Date.parse(createdAt),
        }));
      }
      const inspection = await createPersonalHomeOperations(deps).inspect();
      expect(inspection.storage.backupsCountComplete).toBe(true);
      expect(inspection.storage.backupsCount).toBe(total);
      expect(inspection.storage.latestBackup).toEqual(created.at(-1));
      // Inventory never deletes or rewrites user-created backups.
      await expect(stat(created[0]!.path)).resolves.toMatchObject({ size: created[0]!.archiveBytes });
      await expect(stat(created[1]!.path)).resolves.toMatchObject({ size: created[1]!.archiveBytes });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('enumerates backup archives after releasing the common mutation lease', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('inspect-backup-outside-mutation-lease');
    try {
      await writeInventoryFixtureArchive({
        backupsDir: layout.backupsDir,
        name: 'personal-home-valid.tar',
        createdAt: '2026-02-02T03:04:05.006Z',
        mtimeMs: Date.parse('2026-02-02T03:04:05.006Z'),
      });
      let competingLease: Promise<() => Promise<void>> | undefined;
      const inspection = await createPersonalHomeOperations(makeDeps(layout).deps).inspect({
        progress: (stepId) => {
          if (stepId === 'inspecting') {
            competingLease = acquirePersonalHomeOperationLock(layout.dataDir, 'backup');
          }
        },
      });

      expect(inspection.storage.backupsCount).toBe(1);
      const release = await competingLease;
      expect(release).toBeTypeOf('function');
      await release!();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('selects the latest same-time archive with locale-independent artifact ordering', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('inspect-backup-ordering');
    try {
      const createdAt = '2026-02-02T03:04:05.006Z';
      await writeInventoryFixtureArchive({ backupsDir: layout.backupsDir, name: 'z.tar', createdAt, mtimeMs: Date.parse(createdAt) });
      const expected = await writeInventoryFixtureArchive({ backupsDir: layout.backupsDir, name: 'ä.tar', createdAt, mtimeMs: Date.parse(createdAt) });

      await expect(listPersonalHomeBackupArchives(layout.backupsDir)).resolves.toMatchObject({
        complete: true,
        count: 2,
        latest: expected,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports the backup inventory as incomplete when a candidate archive exceeds the quick-manifest budget', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('inspect-backup-inventory-unconfirmable');
    try {
      const { deps } = makeDeps(layout);
      const confirmed = await createPersonalHomeOperations(deps).backup({ outputPath: join(layout.backupsDir, 'personal-home-confirmed.tar') });
      const header = Buffer.alloc(512);
      new tar.Header({ path: 'manifest.json', type: 'File', size: PERSONAL_HOME_BACKUP_QUICK_INSPECTION_MAX_MANIFEST_BYTES + 1, mode: 0o600 }).encode(header);
      await writeFile(join(layout.backupsDir, 'personal-home-oversized.tar'), Buffer.concat([header, Buffer.alloc(1024)]));

      const inspection = await createPersonalHomeOperations(deps).inspect();
      expect(inspection.storage.backupsCountComplete).toBe(false);
      expect(inspection.storage.backupsCount).toBe(1);
      expect(inspection.storage.latestBackup).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('does not let unrelated directory entries hide a valid backup from inventory', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('inspect-backup-directory-complete');
    try {
      await mkdir(layout.backupsDir, { recursive: true });
      for (let index = 0; index < 65; index += 1) {
        await writeFile(join(layout.backupsDir, `unrelated-${String(index).padStart(3, '0')}.txt`), 'not a backup');
      }
      const created = await writeInventoryFixtureArchive({
        backupsDir: layout.backupsDir,
        name: 'zz-personal-home-valid.tar',
        createdAt: '2026-02-02T03:04:05.006Z',
        mtimeMs: Date.parse('2026-02-02T03:04:05.006Z'),
      });

      const inspection = await createPersonalHomeOperations(makeDeps(layout).deps).inspect();
      expect(inspection.storage).toMatchObject({
        backupsCount: 1,
        backupsCountComplete: true,
        latestBackup: created,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps a streamed backup inventory cancellable without a fixed entry ceiling', async () => {
    const { root, layout } = await fixture('inspect-backup-directory-cancelled');
    const cancelled = new Error('cancelled by operation owner');
    try {
      await mkdir(layout.backupsDir, { recursive: true });
      for (let index = 0; index < 20; index += 1) {
        await writeFile(join(layout.backupsDir, `unrelated-${String(index).padStart(3, '0')}.txt`), 'not a backup');
      }
      let observations = 0;
      await expect(listPersonalHomeBackupArchives(layout.backupsDir, () => {
        observations += 1;
        if (observations === 10) throw cancelled;
      })).rejects.toBe(cancelled);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('tolerates an uninitialized Home for inspection but refuses data operations without identity', { timeout: 60_000 }, async () => {
    const { root, layout } = await fixture('uninitialized');
    try {
      const { deps } = makeDeps(layout, {
        readIdentity: async (): Promise<PersonalHomeIdentityFacts> => { throw new Error('identity database unavailable'); },
      });
      const ops = createPersonalHomeOperations(deps);
      await expect(ops.inspect()).resolves.toMatchObject({ identity: null });
      await expect(ops.backup()).rejects.toMatchObject({ code: 'identity_unavailable' });
      await expect(ops.relocate(makeRelocateInput())).rejects.toMatchObject({ code: 'identity_unavailable' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('resolves one fresh canonical layout and runtime version snapshot for each operation', { timeout: 60_000 }, async () => {
    const first = await fixture('fresh-layout-first'); const second = await fixture('fresh-layout-second');
    try {
      let current = first.layout; let version = '1.0.0';
      const { deps } = makeDeps(first.layout, { resolveLayout: async () => current, readHappierVersion: async () => version });
      const ops = createPersonalHomeOperations(deps);
      const one = await ops.backup();
      current = second.layout; version = '2.0.0';
      const two = await ops.backup();
      expect(one.path.startsWith(first.layout.backupsDir)).toBe(true);
      expect(two.path.startsWith(second.layout.backupsDir)).toBe(true);
      expect(one.manifest.happierVersion).toBe('1.0.0');
      expect(two.manifest.happierVersion).toBe('2.0.0');
    } finally { await rm(first.root, { recursive: true, force: true }); await rm(second.root, { recursive: true, force: true }); }
  });

  it('aborts under the acquired old lease when purpose layout changes before mutation', async () => {
    const first = await fixture('lease-layout-first'); const second = await fixture('lease-layout-second');
    try {
      let reads = 0; const checkpoint = vi.fn(async () => ({ busy: 0 }));
      const { deps } = makeDeps(first.layout, { resolveLayout: async () => ++reads === 1 ? first.layout : second.layout, sqliteMaintenance: async () => ({ checkpoint, quickCheck: async () => true, close: async () => undefined }) });
      await expect(createPersonalHomeOperations(deps).backup()).rejects.toMatchObject({ code: 'purpose_not_personal_home' });
      expect(checkpoint).not.toHaveBeenCalled();
      await expect(readdir(first.layout.backupsDir)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readdir(second.layout.backupsDir)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(first.root, { recursive: true, force: true }); await rm(second.root, { recursive: true, force: true }); }
  });

  it.each(['purpose', 'layout', 'identity'] as const)(
    'revalidates the source %s under the source operation lease before moving bytes',
    { timeout: 60_000 },
    async (changedFact) => {
      const first = await fixture(`relocate-revalidate-${changedFact}-first`);
      const second = await fixture(`relocate-revalidate-${changedFact}-second`);
      try {
        let purposeReads = 0;
        let layoutReads = 0;
        let identityReads = 0;
        const input = makeRelocateInput();
        const stage = vi.fn(input.destination.stage);
        const publish = vi.fn(input.publishDestination);
        const { deps } = makeDeps(first.layout, {
          readPurpose: async (): Promise<ManagedRelayPurpose> => {
            purposeReads += 1;
            return changedFact === 'purpose' && purposeReads > 1
              ? { kind: 'generic' }
              : { kind: 'personal-home', canonicalServerUrl: 'http://127.0.0.1:43110' };
          },
          resolveLayout: async () => {
            layoutReads += 1;
            return changedFact === 'layout' && layoutReads > 1 ? second.layout : first.layout;
          },
          readIdentity: async () => {
            identityReads += 1;
            return {
              homeServerIdentityId: changedFact === 'identity' && identityReads > 1 ? 'srv_changed_home' : 'srv_home_identity',
              schemaVersion: '1',
            };
          },
        });
        const ops = createPersonalHomeOperations(deps);

        await expect(ops.relocate({
          ...input,
          destination: { ...input.destination, stage },
          publishDestination: publish,
        })).rejects.toMatchObject({
          code: changedFact === 'identity' ? 'identity_unavailable' : 'purpose_not_personal_home',
        });
        expect(stage).not.toHaveBeenCalled();
        expect(publish).not.toHaveBeenCalled();
      } finally {
        await rm(first.root, { recursive: true, force: true });
        await rm(second.root, { recursive: true, force: true });
      }
    },
  );

});
