import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The service manager is real; only its OS process boundary is simulated.
const processBoundary = vi.hoisted(() => ({ run: (_command: string, _args: readonly string[]) => undefined as number | undefined }));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: (command: string, args: readonly string[] = []) => {
    const status = processBoundary.run(command, args) ?? 0;
    return { status, signal: null, stdout: '', stderr: '', pid: process.pid, output: [] };
  },
}));

import { installOrUpdateRelayRuntimeLocal, RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS } from './relayRuntimeInstall.js';
import { resolveRelayRuntimeDefaults } from './relayRuntime.js';
import { parseEnvText } from './selfHostServerEnv.js';
import { writePersonalHomeServerArtifactCapability } from './personalHome/artifactContract.js';
import { resolvePersonalHomeRuntimeLayout } from './personalHome/layout.js';
import { openPersonalHomeSqliteDatabase } from './personalHome/sqlite.js';
import { inspectPersonalHomeRestoreRecovery, recoverPersonalHomeRestoreWithLease } from './personalHome/restore.js';
import {
  readPersonalHomeUpdateRecoveryRecord,
  readPreviousPersonalHomeVersion,
  resolvePersonalHomeUpdateRecoveryReferences,
  resolvePersonalHomeUpdateRecoveryPath,
  writePersonalHomeUpdateRecoveryRecord,
} from './personalHome/updateRecovery.js';

// Interrupt the real installer at the filesystem boundary for removing its update record.
const cleanupBoundary = vi.hoisted(() => ({ interruptAt: '', crossVolumeWebAssets: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    link: (source: Parameters<typeof fs.link>[0], destination: Parameters<typeof fs.link>[1]) => {
      if (cleanupBoundary.crossVolumeWebAssets && String(source).includes('ui-web')) {
        return Promise.reject(Object.assign(new Error('cross-device link'), { code: 'EXDEV' }));
      }
      return fs.link(source, destination);
    },
    rm: (path: Parameters<typeof fs.rm>[0], options?: Parameters<typeof fs.rm>[1]) => {
      if (path === cleanupBoundary.interruptAt) throw new Error('interrupted at update record removal');
      return fs.rm(path, options);
    },
  };
});

// What a 0.3 program for SQLite really carries; some of these steps exist only for PostgreSQL.
const sqliteSteps = RELAY_RUNTIME_IRREVERSIBLE_MIGRATIONS.filter(({ name }) =>
  existsSync(new URL(`../../../../apps/server/prisma/sqlite/migrations/${name}`, import.meta.url)));

const webAsset = join('ui-web', 'current', 'assets', 'main.js');
const lane = { platform: 'linux', mode: 'user', channel: 'preview' } as const;

describe('going back to the previous version of an own Home after a failed update', () => {
  let homeDir = '';
  let server: Server;
  let canonicalServerUrl = '';
  /** Versions whose program doesn't open the Home, and what each started program was. */
  let broken: Set<string>;
  let started: string[];
  let migrationFails: boolean;
  let restorePoint: Readonly<{ restore: ReturnType<typeof vi.fn>; recover: ReturnType<typeof vi.fn>; finalize: ReturnType<typeof vi.fn> }>;

  const paths = () => {
    const defaults = resolveRelayRuntimeDefaults({ ...lane, homeDir });
    const layout = resolvePersonalHomeRuntimeLayout({ ...lane, homeDir });
    return {
      defaults, layout,
      installedBinary: join(defaults.installRoot, 'bin', 'happier-server'),
      installedWebAsset: join(defaults.installRoot, webAsset),
      archive: join(layout.backupsDir, 'restore-points', 'pre-upgrade-exact.tar'),
    };
  };
  const createPayload = async (version: string, migrations = true): Promise<string> => {
    const payloadRoot = join(homeDir, `payload-${version}`);
    await mkdir(payloadRoot, { recursive: true });
    await writePersonalHomeServerArtifactCapability(payloadRoot);
    if (migrations) for (const { name } of sqliteSteps) {
      await mkdir(join(payloadRoot, 'prisma', 'sqlite', 'migrations', name), { recursive: true });
      writeFileSync(join(payloadRoot, 'prisma', 'sqlite', 'migrations', name, 'migration.sql'), '-- step\n');
    }
    await mkdir(dirname(join(payloadRoot, webAsset)), { recursive: true });
    writeFileSync(join(payloadRoot, 'ui-web', 'current', 'index.html'), '<script src="/assets/main.js"></script>');
    writeFileSync(join(payloadRoot, webAsset), `export default "${version}";\n`);
    writeFileSync(join(payloadRoot, 'happier-server'), version);
    return join(payloadRoot, 'happier-server');
  };
  const update = async (version: string, options: Readonly<{
    migrations?: boolean;
    goBack?: true;
    assertStopped?: () => Promise<void>;
    beforeMigration?: () => Promise<void>;
  }> = {}) => {
    const { layout, archive } = paths();
    const open = async () => ({
      backup: { path: archive, manifest: { homeServerIdentityId: 'home-expected', schemaVersion: 'schema-v1' } },
      ...restorePoint, dispose: async () => { await rm(archive, { force: true }); },
    }) as never;
    return await installOrUpdateRelayRuntimeLocal({
      ...lane, homeDir, version,
      serverBinaryPath: options.goBack ? '' : await createPayload(version, options.migrations),
      purpose: { kind: 'personal-home', canonicalServerUrl },
      env: { PORT: new URL(canonicalServerUrl).port, AUTH_ANONYMOUS_SIGNUP_ENABLED: '0' },
      ...(options.goBack ? { goBackToPreviousVersion: true } : {}),
      resolvePersonalHomeUpdateLayout: async () => layout,
      assertPersonalHomeStopped: options.assertStopped ?? (async () => undefined),
      readPersonalHomeWasRunning: async () => true,
      runMigrationCommand: async () => {
        await options.beforeMigration?.();
        if (migrationFails) throw new Error('no space left on device');
      },
      createPersonalHomeRestorePoint: async () => {
        if (!started.length) return null;
        await mkdir(dirname(archive), { recursive: true });
        writeFileSync(archive, 'data from before the update');
        return open();
      },
      openPersonalHomeRestorePoint: open,
    });
  };
  const previous = async () => {
    const { layout } = paths();
    const record = await readPersonalHomeUpdateRecoveryRecord(layout);
    return record && await readPreviousPersonalHomeVersion({ layout, record });
  };

  /** The updater ended after it had put the previous data back; what that version then answered. */
  const interruptAfterRestore = async (answeredHome: string, databaseCopy = true) => {
    const { layout } = paths();
    const id = randomUUID();
    const stage = join(dirname(layout.dataDir), `${basename(layout.dataDir)}.restore-stage-1-${id}`);
    const targets = [
      [layout.databasePath, 'database/home.sqlite'], [layout.publicFilesDir, 'files/public'], [layout.privateFilesDir, 'files/private'],
      [layout.masterSecretPath, 'secrets/handy-master-secret.txt'], [layout.storageKeyringPath, 'secrets/server-storage-keyring.json'],
      [layout.authKeyringPath, 'secrets/server-auth-keyring.json'], [layout.derivedDataDir, 'derived'],
    ] as const;
    const kept = new Set<string>([layout.databasePath, layout.masterSecretPath]);
    const copyOf = (target: string) => `${target}.restore-rollback-${id}`;
    const write = async (path: string, target: string, note: string) => {
      await mkdir(dirname(path), { recursive: true });
      if (target !== layout.databasePath) return writeFileSync(path, note);
      const database = openPersonalHomeSqliteDatabase(path);
      database.exec('CREATE TABLE SimpleCache (key TEXT, value TEXT)');
      database.exec(`INSERT INTO SimpleCache VALUES ('server.identity.v1', 'home-expected'), ('note', '${note}')`);
      database.close();
    };
    for (const target of kept) {
      await write(target, target, 'written since');
      if (databaseCopy || target !== layout.databasePath) await write(copyOf(target), target, 'from before the press');
    }
    const contents = () => [...kept].map((target) => readFileSync(target));
    const current = contents();
    const beforePress = databaseCopy ? [...kept].map((target) => readFileSync(copyOf(target))) : [];
    await mkdir(join(layout.dataDir, '.operations'), { recursive: true });
    const journalPath = join(layout.dataDir, '.operations', 'restore-journal.json');
    writeFileSync(journalPath, JSON.stringify({
      version: 2, phase: 'completed', stage, wasRunning: true,
      configurationRollbackArtifact: join(layout.configDir, `server.env.${randomUUID()}.restore-rollback`),
      entries: targets.map(([target, source]) => ({
        target, source: join(stage, source), rollback: copyOf(target), hadTarget: kept.has(target), state: 'promoted',
      })),
    }));
    expect(await inspectPersonalHomeRestoreRecovery(layout)).toMatchObject({ status: 'finalization_available' });
    restorePoint.recover.mockImplementation(async () => await recoverPersonalHomeRestoreWithLease({
      layout, operationLeaseHeld: true, isHomeRunning: async () => false, stopHome: async () => undefined,
      startHome: async () => undefined, healthCheck: async () => true,
      readDataCountsFromDatabase: async () => ({ accountCount: 1, sessionCount: 1 }), recoverConfiguration: async () => undefined,
    }));
    const record = (await readPersonalHomeUpdateRecoveryRecord(layout))!;
    writeFileSync(join(layout.dataDir, 'startup-receipt.json'), JSON.stringify({
      nonce: record.expectedStartupNonce, pid: 1, host: '127.0.0.1', port: Number(new URL(canonicalServerUrl).port),
      personalHomeReadiness: { authenticated: true, accountCount: 1, sessionCount: 1, homeServerIdentityId: answeredHome },
    }));
    return { layout, journalPath, contents, current, beforePress };
  };

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'happier-go-back-'));
    server = createServer((_request, response) => { response.end('{"version":"running"}'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture listener');
    canonicalServerUrl = `http://127.0.0.1:${address.port}`;
    broken = new Set();
    started = [];
    migrationFails = false;
    restorePoint = {
      restore: vi.fn(async () => ({ outcome: 'restored' })),
      recover: vi.fn(async () => ({ outcome: 'rolled_back', restartedHome: false })),
      finalize: vi.fn(async () => ({ outcome: 'finalized', removedPaths: [] })),
    };
    const { defaults, layout, installedBinary } = paths();
    processBoundary.run = (command, args) => {
      if (command !== 'systemctl' || !args.includes('restart')) return;
      const version = readFileSync(installedBinary, 'utf8');
      started.push(version);
      const nonce = parseEnvText(readFileSync(join(homeDir, '.config', 'systemd', 'user', `${defaults.serviceName}.env`), 'utf8')
        .replaceAll('"', '')).HAPPIER_SERVER_STARTUP_RECEIPT_NONCE ?? '';
      // Every 0.3 program refuses to open a Home whose update record waits for another start (bootAdmission.ts).
      const recordPath = resolvePersonalHomeUpdateRecoveryPath(layout);
      if (existsSync(recordPath)
        && (JSON.parse(readFileSync(recordPath, 'utf8')) as { expectedStartupNonce?: string }).expectedStartupNonce !== nonce) return;
      writeFileSync(join(layout.dataDir, 'startup-receipt.json'), JSON.stringify({
        nonce, pid: process.pid, host: '127.0.0.1', port: address.port,
        personalHomeReadiness: {
          authenticated: true, accountCount: 1, sessionCount: 1,
          homeServerIdentityId: broken.has(version) ? 'home-not-opened' : 'home-expected',
        },
      }));
    };
    await update('0.3.1');
  });
  afterEach(async () => {
    processBoundary.run = () => undefined;
    cleanupBoundary.interruptAt = '';
    cleanupBoundary.crossVolumeWebAssets = false;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(homeDir, { recursive: true, force: true });
  });

  it.each([
    { volume: 'same filesystem', crossVolume: false },
    { volume: 'across filesystems', crossVolume: true },
  ])('restores the prior Web App after a failed update ($volume)', async ({ crossVolume }) => {
    migrationFails = true;
    cleanupBoundary.crossVolumeWebAssets = crossVolume;
    const { installedWebAsset, layout } = paths();
    const webAssets = async () => {
      const record = (await readPersonalHomeUpdateRecoveryRecord(layout))!;
      const { candidatePayloadDir } = resolvePersonalHomeUpdateRecoveryReferences({ layout, record });
      return {
        installed: statSync(installedWebAsset),
        candidate: statSync(join(candidatePayloadDir!, webAsset)),
        acquired: statSync(join(homeDir, 'payload-0.3.2', webAsset)),
        contents: await readFile(installedWebAsset, 'utf8'),
      };
    };
    let duringMigration: Awaited<ReturnType<typeof webAssets>> | undefined;
    await expect(update('0.3.2', {
      beforeMigration: async () => { duringMigration = await webAssets(); },
    })).rejects.toMatchObject({
      code: 'personal_home_update_returned',
      message: expect.stringMatching(/no space left on device.*version 0\.3\.1.*nothing was lost/su),
    });
    expect(duringMigration?.contents).toContain('0.3.2');
    const { acquired, candidate, installed } = duringMigration!;
    expect(installed.ino).not.toBe(acquired.ino);
    if (crossVolume) {
      expect(installed.ino).not.toBe(candidate.ino);
    } else {
      expect(installed).toMatchObject({ dev: candidate.dev, ino: candidate.ino });
      expect(installed.nlink).toBeGreaterThanOrEqual(3);
    }
    expect(await readFile(installedWebAsset, 'utf8')).toContain('0.3.1');
    expect(started).toEqual(['0.3.1', '0.3.1']);
    expect(restorePoint.restore).toHaveBeenCalledOnce();
    expect(restorePoint.finalize).toHaveBeenCalledOnce();
    expect(await readPersonalHomeUpdateRecoveryRecord(paths().layout)).toBeNull();
    expect(existsSync(paths().archive)).toBe(false);
  });

  it('can update the same version after an interruption at rollback record removal', async () => {
    broken.add('0.3.2');
    await expect(update('0.3.2')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });

    const { layout } = paths();
    const record = (await readPersonalHomeUpdateRecoveryRecord(layout))!;
    const references = resolvePersonalHomeUpdateRecoveryReferences({ layout, record });
    expect(existsSync(references.runtimeBackupRoot)).toBe(true);
    cleanupBoundary.interruptAt = resolvePersonalHomeUpdateRecoveryPath(layout);
    await expect(update('', { goBack: true })).rejects.toThrow('interrupted at update record removal');
    expect(restorePoint.finalize).toHaveBeenCalledOnce();
    expect(await readFile(paths().installedBinary, 'utf8')).toBe('0.3.1');

    cleanupBoundary.interruptAt = '';
    broken.delete('0.3.2');
    await expect(update('0.3.2')).resolves.toMatchObject({ version: '0.3.2' });
    expect(await readPersonalHomeUpdateRecoveryRecord(layout)).toBeNull();
  });

  it('offers the previous version with the time of its data once the new one was started, and goes back on request', async () => {
    broken.add('0.3.2');
    await expect(update('0.3.2')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });
    expect(restorePoint.restore).not.toHaveBeenCalled();
    const offered = await previous();
    expect(offered).toEqual({ version: '0.3.1', dataFrom: statSync(paths().archive).mtime.toISOString() });

    // Trying a newer version that is broken too keeps the offer.
    broken.add('0.3.3');
    await expect(update('0.3.3')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });
    expect(await previous()).toEqual(offered);

    await expect(update('', { goBack: true })).resolves.toEqual({ baseUrl: canonicalServerUrl, version: '0.3.1' });
    expect(started).toEqual(['0.3.1', '0.3.2', '0.3.3', '0.3.1']);
    expect(await readFile(paths().installedBinary, 'utf8')).toBe('0.3.1');
    expect(await readPersonalHomeUpdateRecoveryRecord(paths().layout)).toBeNull();
  });

  it('puts the data from before the press back when the previous version does not answer', async () => {
    broken.add('0.3.2').add('0.3.1');
    await expect(update('0.3.2')).rejects.toThrow();
    await expect(update('', { goBack: true })).rejects.toMatchObject({
      code: 'personal_home_update_retry_required',
      message: expect.stringMatching(/go back to version 0\.3\.1 again/iu),
    });
    expect(restorePoint.recover).toHaveBeenCalledOnce();
    expect(restorePoint.finalize).not.toHaveBeenCalled();
    expect(await previous()).toMatchObject({ version: '0.3.1' });

    broken.delete('0.3.2');
    await expect(update('0.3.2')).resolves.toMatchObject({ version: '0.3.2' });
  });

  it('leaves the restore available when the service manager cannot stop the previous Home', async () => {
    broken.add('0.3.2').add('0.3.1');
    await expect(update('0.3.2')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });

    const run = processBoundary.run;
    let stillRunning = false;
    processBoundary.run = (command, args) => {
      if (command === 'systemctl' && args.includes('disable') && stillRunning) return 1;
      const status = run(command, args);
      if (command === 'systemctl' && args.includes('restart')) stillRunning = true;
      return status;
    };
    await expect(update('', { goBack: true, assertStopped: async () => {
      if (stillRunning) throw new Error('Personal Home service is still active');
    } })).rejects.toMatchObject({
      code: 'personal_home_update_retry_required',
      cause: expect.objectContaining({ message: 'The previous version did not open the expected Home' }),
    });

    expect(started.at(-1)).toBe('0.3.1');
    expect(stillRunning).toBe(true);
    expect(restorePoint.recover).not.toHaveBeenCalled();
    expect(await previous()).toMatchObject({ version: '0.3.1' });

    processBoundary.run = run;
    broken.delete('0.3.1');
    await expect(update('', { goBack: true })).resolves.toMatchObject({ version: '0.3.1' });
  });

  it.each([
    { cleanup: 'not begun', databaseCopy: true },
    { cleanup: 'interrupted after the database', databaseCopy: false },
  ])('keeps what the previous version wrote after it was put back (clean-up $cleanup)', async ({ databaseCopy }) => {
    broken.add('0.3.2').add('0.3.1');
    await expect(update('0.3.2')).rejects.toThrow();
    // The Home has been used since.
    const { layout, journalPath, contents, current } = await interruptAfterRestore('home-expected', databaseCopy);

    await expect(update('0.3.3')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });
    expect(contents()).toEqual(current);
    expect(restorePoint.restore).not.toHaveBeenCalled();
    expect(await inspectPersonalHomeRestoreRecovery(layout)).toMatchObject({ status: 'finalization_available' });

    // Once it answers, the update the person asked for goes on.
    broken.delete('0.3.1');
    restorePoint.finalize.mockImplementation(async () => { await rm(journalPath); return { outcome: 'finalized', removedPaths: [] }; });
    await expect(update('0.3.3')).resolves.toMatchObject({ version: '0.3.3' });
    expect(contents()).toEqual(current);
  });

  it('finishes going back to a Home that was stopped before the update, though no version had to answer', async () => {
    broken.add('0.3.2');
    await expect(update('0.3.2')).rejects.toThrow();
    const { layout, journalPath, contents, current } = await interruptAfterRestore('home-expected', false);
    await rm(join(layout.dataDir, 'startup-receipt.json'));
    const record = (await readPersonalHomeUpdateRecoveryRecord(layout))!;
    await writePersonalHomeUpdateRecoveryRecord(layout, { ...record, priorRunning: false });
    restorePoint.finalize.mockImplementation(async () => { await rm(journalPath); return { outcome: 'finalized', removedPaths: [] }; });

    await expect(update('0.3.3')).resolves.toMatchObject({ version: '0.3.3' });
    expect(contents()).toEqual(current);
    expect(restorePoint.finalize).toHaveBeenCalledOnce();
    expect(started).toEqual(['0.3.1', '0.3.2', '0.3.3']);
  });

  it('undoes going back when the previous version never opened the Home and a newer version arrives', async () => {
    broken.add('0.3.2');
    await expect(update('0.3.2')).rejects.toThrow();
    // 0.3.1 could not be stopped after it had failed, so its data stayed in place.
    const { layout, contents, beforePress } = await interruptAfterRestore('home-not-opened');
    broken.add('0.3.1');

    await expect(update('0.3.3')).resolves.toMatchObject({ version: '0.3.3' });
    expect(contents()).toEqual(beforePress);
    expect(started.at(-1)).toBe('0.3.3');
    expect(await inspectPersonalHomeRestoreRecovery(layout)).toMatchObject({ status: 'none' });
    expect(await readPersonalHomeUpdateRecoveryRecord(layout)).toBeNull();
  });

  it('offers no way back once the new version has answered, also not when a newer one then fails', async () => {
    broken.add('0.3.2');
    await expect(update('0.3.2')).rejects.toThrow();
    const { layout } = paths();
    const record = (await readPersonalHomeUpdateRecoveryRecord(layout))!;
    await writePersonalHomeUpdateRecoveryRecord(layout, { ...record, phase: 'activated', activation: {
      nonce: record.expectedStartupNonce!, pid: 1, host: '127.0.0.1', port: Number(new URL(canonicalServerUrl).port), readiness: { authenticated: true, accountCount: 1, sessionCount: 1, homeServerIdentityId: 'home-expected' },
    } });
    broken.add('0.3.3');
    await expect(update('0.3.3')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });
    expect((await readPersonalHomeUpdateRecoveryRecord(layout))?.candidate?.state.version).toBe('0.3.3');
    expect(await previous()).toBeNull();
  });

  it('never goes back to a version from before 0.3', async () => {
    const { defaults, layout } = paths();
    await rm(join(defaults.installRoot, 'bin', 'prisma'), { recursive: true, force: true });
    // An older program installed over a 0.3 Home leaves the 0.3 steps in the data folder.
    for (const { name } of sqliteSteps) {
      await mkdir(join(layout.dataDir, 'migrations', 'sqlite', name), { recursive: true });
    }
    migrationFails = true;
    await expect(update('0.3.2')).rejects.toMatchObject({ code: 'personal_home_update_retry_required' });
    expect(await previous()).toBeNull();
    await expect(update('', { goBack: true })).rejects.toMatchObject({ code: 'personal_home_go_back_unavailable' });
    expect(restorePoint.restore).not.toHaveBeenCalled();
  });

  it('has nothing to go back to without an unfinished update', async () => {
    await expect(update('', { goBack: true })).rejects.toMatchObject({ code: 'personal_home_go_back_unavailable' });
    expect(started).toEqual(['0.3.1']);
  });
});
