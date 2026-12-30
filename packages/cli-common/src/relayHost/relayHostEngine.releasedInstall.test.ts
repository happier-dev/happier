import { EventEmitter } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { writePersonalHomeServerArtifactCapability } from '../firstPartyRuntime/personalHome/artifactContract.js';
import { erasePersonalHomeData } from '../firstPartyRuntime/personalHome/erase.js';
import { readConfiguredPersonalHomeRuntimeLayout } from '../firstPartyRuntime/personalHome/layout.js';
import { withPersonalHomeOperationLock } from '../firstPartyRuntime/personalHome/lock.js';
import { resolveRelayRuntimeDefaults } from '../firstPartyRuntime/relayRuntime.js';
import { installOrUpdateRelayRuntimeLocal, RelayRuntimeInstallRollbackIncompleteError } from '../firstPartyRuntime/relayRuntimeInstall.js';
import { parseEnvText } from '../firstPartyRuntime/selfHostServerEnv.js';
import { buildServiceDefinition } from '../service/index.js';
import { createRelayHostEngine, PersonalHomeRuntimeClassificationRequiredError } from './relayHostEngine.js';
import { provisionRelayHostServiceCommands } from './relayHostServiceCommands.fixture.js';

const host = vi.hoisted(() => ({ homeDir: '', spawnSync: vi.fn(), createConnection: vi.fn() }));
vi.mock('node:os', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:os')>(),
  homedir: () => host.homeDir,
}));
const runtimeFiles = vi.hoisted(() => ({
  beforeBackup: vi.fn<() => Promise<void>>(),
  afterRename: vi.fn<(source: string, destination: string) => Promise<void>>(),
}));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    async mkdtemp(prefix: string) {
      if (prefix.endsWith('/.relay-runtime-backup-')) await runtimeFiles.beforeBackup();
      return actual.mkdtemp(prefix);
    },
    async rename(source: string, destination: string) {
      await actual.rename(source, destination);
      await runtimeFiles.afterRename(source, destination);
    },
  };
});
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: host.spawnSync,
}));

vi.mock('node:net', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:net')>(),
  createConnection: host.createConnection,
}));

const port = '43123';
const address = '127.0.0.1';
const publicUrl = `http://${address}:${port}`;

const unexpectedRemote = async (): Promise<never> => { throw new Error('unexpected remote access'); };
const remoteUnavailable = {
  resolveRemoteReleaseTarget: unexpectedRemote,
  runRemoteText: unexpectedRemote,
  copyLocalDirectoryToRemote: unexpectedRemote,
  installRemoteComponent: unexpectedRemote,
};

type ReleasedInstallLayout = 'legacy-preview' | 'custom-storage' | 'fresh'
  | 'external-config' | 'external-config-with-root-move';

async function withReleasedInstall(
  run: (fixture: Awaited<ReturnType<typeof writeReleasedInstall>>) => Promise<void>,
  layout?: ReleasedInstallLayout,
) {
  const homeDir = await mkdtemp(join(tmpdir(), 'relay-released-install-'));
  host.homeDir = homeDir;
  try {
    vi.stubEnv('PATH', await provisionRelayHostServiceCommands(homeDir));
    host.spawnSync.mockReturnValue({ status: 0, stdout: 'LoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled\n', stderr: '' });
    host.createConnection.mockImplementation(() => {
      const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
      queueMicrotask(() => socket.emit('connect'));
      return socket;
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok' }))));
    await run(await writeReleasedInstall(homeDir, layout));
  } finally {
    host.homeDir = '';
    await rm(homeDir, { recursive: true, force: true });
  }
}

async function writeReleasedInstall(homeDir: string, layout?: ReleasedInstallLayout) {
  const rootMoves = layout === 'external-config-with-root-move';
  const configOutside = layout === 'external-config' || rootMoves;
  const options = { platform: 'linux', channel: rootMoves ? 'preview' : 'stable', mode: 'user', homeDir } as const;
  const canonical = resolveRelayRuntimeDefaults(options);
  const oldRoot = rootMoves ? join(homeDir, 'old-preview') : canonical.installRoot;
  const defaults = {
    ...canonical,
    installRoot: oldRoot,
    configDir: configOutside ? join(homeDir, 'old-settings') : canonical.configDir,
    dataDir: rootMoves ? join(oldRoot, 'data') : canonical.dataDir,
    logDir: rootMoves ? join(oldRoot, 'logs') : canonical.logDir,
  };
  const statePath = join(defaults.installRoot, 'self-host-state.json');
  const envPath = join(defaults.configDir, 'server.env');
  const installedBinary = join(defaults.installRoot, 'bin', 'happier-server');
  const dataDir = layout === 'custom-storage' ? join(homeDir, 'storage') : defaults.dataDir;
  const databasePath = join(dataDir, configOutside ? 'existing-home.sqlite' : 'happier-server-light.sqlite');
  const secretPath = join(dataDir, 'handy-master-secret.txt');
  const candidateBinary = join(homeDir, 'payload', 'happier-server');
  // Released relayRuntimeInstall.ts writes this state and launches the binary from bin/.
  const state = { channel: layout === 'legacy-preview' ? 'preview' : options.channel, mode: 'user', version: 'v0.2.28', updatedAt: '2026-01-01T00:00:00.000Z' };
  const env = {
    PORT: port,
    HAPPIER_SERVER_HOST: address,
    HAPPIER_PUBLIC_SERVER_URL: publicUrl,
    HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
    HAPPIER_SERVER_LIGHT_FILES_DIR: join(dataDir, 'files'),
    HAPPIER_SERVER_LIGHT_DB_DIR: join(dataDir, 'pglite'),
    DATABASE_URL: `file:${databasePath}`,
    METRICS_ENABLED: 'false',
    HAPPIER_DB_PROVIDER: 'sqlite',
    HAPPIER_FILES_BACKEND: 'local',
    HAPPIER_SQLITE_AUTO_MIGRATE: '1',
    HAPPIER_SQLITE_MIGRATIONS_DIR: join(dataDir, 'migrations', 'sqlite'),
    AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
  };
  const service = buildServiceDefinition({
    backend: 'systemd-user',
    homeDir,
    spec: {
      label: defaults.serviceName,
      description: `Happier Relay Runtime (${defaults.serviceName})`,
      programArgs: [installedBinary],
      protectEnv: !configOutside,
      workingDirectory: defaults.installRoot,
      env,
      stdoutPath: join(defaults.logDir, 'server.out.log'),
      stderrPath: join(defaults.logDir, 'server.err.log'),
    },
  });
  await mkdir(dirname(candidateBinary), { recursive: true });
  await writeFile(candidateBinary, '#!/bin/sh\n# candidate\n', { mode: 0o755 });
  const fixture = { options, defaults, statePath, envPath, installedBinary, databasePath, secretPath, candidateBinary, service };
  if (layout === 'fresh') return fixture;

  for (const dir of [dirname(installedBinary), defaults.configDir, dataDir, env.HAPPIER_SERVER_LIGHT_FILES_DIR,
    env.HAPPIER_SERVER_LIGHT_DB_DIR, dirname(service.path)]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(statePath, JSON.stringify(state));
  await writeFile(envPath, Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
  await writeFile(installedBinary, '#!/bin/sh\n# installed\n', { mode: 0o755 });
  await writeFile(service.path, service.contents);
  await writeHomeData(databasePath, secretPath);
  return fixture;
}

async function writeHomeData(databasePath: string, secretPath: string) {
  await writeFile(secretPath, 'fixture-secret');
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('CREATE TABLE Account (id TEXT PRIMARY KEY NOT NULL); CREATE TABLE SimpleCache (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)');
    db.prepare('INSERT INTO Account (id) VALUES (?)').run('existing-account');
    db.prepare('INSERT INTO SimpleCache (key, value) VALUES (?, ?)').run('server.identity.v1', 'srv_fixture');
  } finally {
    db.close();
  }
}

describe.skipIf(process.platform !== 'linux')('updating a released managed relay', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it.each(['external-config', 'external-config-with-root-move'] as const)(
    'refuses a completed Home with %s before touching the incumbent',
    async (layout) => {
      await withReleasedInstall(async ({ options, defaults, statePath, envPath, installedBinary, databasePath, candidateBinary, service }) => {
        const previousSettings = await readFile(envPath, 'utf8');
        const previousState = await readFile(statePath, 'utf8');
        const previousDatabase = await readFile(databasePath);
        const expectedEnvPath = join(defaults.installRoot, 'config', 'server.env');

        await expect(installOrUpdateRelayRuntimeLocal({
          ...options, serverBinaryPath: candidateBinary, version: '0.3.0', runServiceCommands: true, skipHealthCheck: true,
        })).rejects.toMatchObject({
          code: 'RELAY_RUNTIME_SETTINGS_MISSING',
          envPath: expectedEnvPath,
          message: expect.stringContaining(expectedEnvPath),
        });

        await expect(readFile(statePath, 'utf8')).resolves.toBe(previousState);
        await expect(readFile(envPath, 'utf8')).resolves.toBe(previousSettings);
        await expect(readFile(installedBinary, 'utf8')).resolves.toContain('# installed');
        await expect(readFile(service.path, 'utf8')).resolves.toBe(service.contents);
        await expect(readFile(databasePath)).resolves.toEqual(previousDatabase);
        await expect(readFile(expectedEnvPath)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(host.spawnSync.mock.calls.some(([, args]) =>
          args?.some((arg: string) => ['stop', 'disable', 'enable', 'restart'].includes(arg)))).toBe(false);
      }, layout);
    },
  );

  it('updates a generic Home whose data directory is outside its root', async () => {
    await withReleasedInstall(async ({ options, databasePath, candidateBinary, service }) => {
      await installOrUpdateRelayRuntimeLocal({
        ...options, serverBinaryPath: candidateBinary, version: '0.3.0', runServiceCommands: true, skipHealthCheck: true,
      });
      const serviceEnv = await readFile(service.path.replace(/\.service$/u, '.env'), 'utf8');
      expect(serviceEnv).toContain(`PORT="${port}"`);
      expect(serviceEnv).toContain(`DATABASE_URL="file:${databasePath}"`);
    }, 'custom-storage');
  });

  it.each(['ordinary', 'Personal'] as const)('resumes a first %s Home install interrupted before server.env', { timeout: 15_000 }, async (kind) => {
    await withReleasedInstall(async ({ candidateBinary, installedBinary, statePath, envPath }) => {
      const purpose = kind === 'Personal' ? { kind: 'personal-home', canonicalServerUrl: publicUrl } as const : undefined;
      // The payload can have been copied before settings and the final state are written.
      await mkdir(dirname(installedBinary), { recursive: true });
      await copyFile(candidateBinary, installedBinary);
      if (purpose) {
        await writePersonalHomeServerArtifactCapability(dirname(candidateBinary));
        await writeFile(statePath, JSON.stringify({ purpose }));
      }
      host.spawnSync.mockReturnValue({ status: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n', stderr: '' });
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });

      await expect(engine.installOrUpdate({
        target: { kind: 'local' },
        selfHostRelayBinaryOverride: candidateBinary,
        ...(purpose ? { purpose } : {}),
        env: { PORT: port },
      })).resolves.toMatchObject({ relayUrl: publicUrl });
      expect(parseEnvText(await readFile(envPath, 'utf8'))).toMatchObject({ PORT: port });
      expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ version: '0.3.0', updatedAt: expect.any(String) });
    }, 'fresh');
  });

  it('creates a Personal Home again after erase leaves the installer state', async () => {
    await withReleasedInstall(async ({ options, defaults, candidateBinary, envPath, statePath }) => {
      await writePersonalHomeServerArtifactCapability(dirname(candidateBinary));
      host.spawnSync.mockReturnValue({ status: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n', stderr: '' });
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const create = {
        target: { kind: 'local' },
        selfHostRelayBinaryOverride: candidateBinary,
        purpose: { kind: 'personal-home', canonicalServerUrl: publicUrl },
        env: { PORT: port },
      } as const;

      await expect(engine.installOrUpdate(create)).resolves.toMatchObject({ relayUrl: publicUrl });
      const layout = await readConfiguredPersonalHomeRuntimeLayout({ ...options, defaults });
      await writeHomeData(layout.databasePath, layout.masterSecretPath);
      const completedState = await readFile(statePath, 'utf8');
      await expect(withPersonalHomeOperationLock(layout.dataDir, 'erase', () =>
        erasePersonalHomeData({ layout, operationLeaseHeld: true, userHomeDir: options.homeDir }),
      )).resolves.toMatchObject({ outcome: 'completed' });
      await expect(readFile(layout.databasePath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(envPath)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(readFile(statePath, 'utf8')).resolves.toBe(completedState);

      await expect(engine.installOrUpdate(create)).resolves.toMatchObject({ relayUrl: publicUrl });
      expect(parseEnvText(await readFile(envPath, 'utf8'))).toMatchObject({ PORT: port });
      await expect(engine.readStatus({ target: create.target })).resolves.toMatchObject({
        installed: true, purpose: create.purpose,
      });
    }, 'fresh');
  });

  it.each(['relay host install', 'home create', '0.2.28'] as const)('reinstalls a retained Home from %s', async (source) => {
    await withReleasedInstall(async ({ candidateBinary, databasePath, secretPath, envPath }) => {
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const target = { kind: 'local' } as const;
      const install = { target, selfHostRelayBinaryOverride: candidateBinary } as const;
      const personal = { kind: 'personal-home', canonicalServerUrl: publicUrl } as const;
      const serviceAbsent = { status: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n', stderr: '' };
      if (source !== '0.2.28') {
        host.spawnSync.mockReturnValue(serviceAbsent);
        if (source === 'home create') await writePersonalHomeServerArtifactCapability(dirname(candidateBinary));
        await expect(engine.installOrUpdate({
          ...install,
          env: { HAPPIER_SERVER_HOST: address, PORT: port,
            ...(source === 'home create' ? {} : { HAPPIER_PUBLIC_SERVER_URL: publicUrl }) },
          ...(source === 'home create' ? { purpose: personal } : {}),
        })).resolves.toMatchObject({ relayUrl: publicUrl });
        if (source === 'home create') {
          // The custom-storage lifecycle test covers an initialized Personal Home database.
          await writeFile(secretPath, 'fixture-secret');
        } else {
          await writeHomeData(databasePath, secretPath);
        }
      }
      const databaseBefore = source === 'home create' ? null : await readFile(databasePath);
      const envBefore = await readFile(envPath, 'utf8');
      await expect(engine.readStatus({ target })).resolves.toMatchObject({
        installed: true, baseUrl: publicUrl, ...(source === '0.2.28' ? { version: 'v0.2.28' } : {}),
      });
      host.spawnSync.mockReturnValue(serviceAbsent);
      await engine.control({ target, mode: 'user', action: 'uninstall' });
      await expect(engine.readStatus({ target })).resolves.toMatchObject({ installed: false, dataPresent: true });
      await expect(readFile(envPath, 'utf8')).resolves.toBe(envBefore);
      if (source !== 'home create') {
        await expect(engine.installOrUpdate({
          ...install, purpose: { ...personal, canonicalServerUrl: 'https://other.example.test' },
        })).rejects.toThrow(PersonalHomeRuntimeClassificationRequiredError);
      }
      await expect(engine.installOrUpdate(install)).resolves.toMatchObject({ relayUrl: publicUrl });
      await expect(engine.readStatus({ target })).resolves.toMatchObject({
        installed: true, purpose: source === 'home create' ? personal : { kind: 'generic' },
      });
      if (databaseBefore) await expect(readFile(databasePath)).resolves.toEqual(databaseBefore);
      await expect(readFile(secretPath, 'utf8')).resolves.toBe('fixture-secret');
    }, source === '0.2.28' ? undefined : 'fresh');
  });

  it('reinstalls a retained Home from the released unsuffixed preview root', async () => {
    await withReleasedInstall(async ({ options, databasePath, candidateBinary }) => {
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const preview = { target: { kind: 'local' }, mode: 'user', channel: 'preview' } as const;
      const databaseBefore = await readFile(databasePath);
      await expect(engine.readStatus(preview)).resolves.toMatchObject({ installed: true, baseUrl: publicUrl });

      host.spawnSync.mockReturnValue({ status: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n', stderr: '' });
      await engine.control({ ...preview, action: 'uninstall' });
      await expect(engine.installOrUpdate({ ...preview, selfHostRelayBinaryOverride: candidateBinary }))
        .resolves.toMatchObject({ relayUrl: publicUrl });

      const updated = resolveRelayRuntimeDefaults({ ...options, channel: 'preview' });
      const updatedDatabasePath = join(updated.dataDir, 'happier-server-light.sqlite');
      expect(parseEnvText(await readFile(join(updated.configDir, 'server.env'), 'utf8'))).toMatchObject({
        DATABASE_URL: `file:${updatedDatabasePath}`,
      });
      await expect(readFile(updatedDatabasePath)).resolves.toEqual(databaseBefore);
      await expect(readFile(join(updated.dataDir, 'handy-master-secret.txt'), 'utf8')).resolves.toBe('fixture-secret');
    }, 'legacy-preview');
  });

  it('keeps a retained stable Home separate when installing preview', async () => {
    await withReleasedInstall(async ({ options, statePath, envPath, databasePath, secretPath, candidateBinary }) => {
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const target = { kind: 'local' } as const;
      const envBefore = await readFile(envPath, 'utf8');
      const databaseBefore = await readFile(databasePath);
      host.spawnSync.mockReturnValue({ status: 0, stdout: 'LoadState=not-found\nActiveState=inactive\nSubState=dead\n', stderr: '' });
      await engine.control({ target, mode: 'user', channel: 'stable', action: 'uninstall' });
      const retained = await readFile(statePath, 'utf8');

      const previewUrl = 'http://127.0.0.1:43124';
      await expect(engine.installOrUpdate({
        target, channel: 'preview', selfHostRelayBinaryOverride: candidateBinary,
        env: { HAPPIER_SERVER_HOST: address, PORT: '43124', HAPPIER_PUBLIC_SERVER_URL: previewUrl },
      })).resolves.toMatchObject({ relayUrl: previewUrl });

      const preview = resolveRelayRuntimeDefaults({ ...options, channel: 'preview' });
      const previewEnv = parseEnvText(await readFile(join(preview.configDir, 'server.env'), 'utf8'));
      expect(previewEnv.DATABASE_URL?.split('?')[0]).toBe(`file:${join(preview.dataDir, 'happier-server-light.sqlite')}`);
      await expect(readFile(statePath, 'utf8')).resolves.toBe(retained);
      await expect(readFile(envPath, 'utf8')).resolves.toBe(envBefore);
      await expect(readFile(databasePath)).resolves.toEqual(databaseBefore);
      await expect(readFile(secretPath, 'utf8')).resolves.toBe('fixture-secret');
      await expect(engine.readStatus({ target, channel: 'stable' })).resolves.toMatchObject({
        installed: false, dataPresent: true, purpose: { kind: 'generic' },
      });
    });
  });

  it('updates the installed relay twice in place with its address and data', async () => {
    await withReleasedInstall(async (fixture) => {
      const { statePath, envPath, installedBinary, databasePath, secretPath, candidateBinary, service } = fixture;
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const target = { kind: 'local' } as const;
      const databaseBefore = await readFile(databasePath);
      for (const options of [{}, { mode: 'user', channel: 'stable', env: { HAPPIER_SERVER_HOST: address, PORT: port } }] as const) {
        await expect(engine.installOrUpdate({ target, selfHostRelayBinaryOverride: candidateBinary, ...options }))
          .resolves.toMatchObject({ relayUrl: publicUrl });
        await expect(readFile(statePath, 'utf8')).resolves.toContain('"0.3.0"');
        const env = parseEnvText(await readFile(envPath, 'utf8'));
        expect(env).toMatchObject({
          PORT: port, HAPPIER_SERVER_HOST: address, HAPPIER_PUBLIC_SERVER_URL: publicUrl,
          DATABASE_URL: `file:${databasePath}`, AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
        });
        expect(env.HAPPIER_HOME_DEVICE_APPROVAL_REQUIRED).toBeUndefined();
        await expect(readFile(installedBinary, 'utf8')).resolves.toContain('# candidate');
        await expect(readFile(databasePath)).resolves.toEqual(databaseBefore);
        await expect(readFile(secretPath, 'utf8')).resolves.toBe('fixture-secret');
        await expect(readFile(service.path, 'utf8')).resolves.toContain(fixture.defaults.installRoot);
      }
    });
  });

  it('keeps the previously installed custom server data directory and its secret', async () => {
    await withReleasedInstall(async ({ defaults, envPath, secretPath, databasePath, candidateBinary }) => {
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const target = { kind: 'local' } as const;
      await engine.installOrUpdate({ target, selfHostRelayBinaryOverride: candidateBinary });
      expect(parseEnvText(await readFile(envPath, 'utf8'))).toMatchObject({
        HAPPIER_SERVER_LIGHT_DATA_DIR: dirname(secretPath),
        HAPPIER_SERVER_LIGHT_FILES_DIR: join(dirname(secretPath), 'files'),
        HAPPIER_SERVER_LIGHT_DB_DIR: join(dirname(secretPath), 'pglite'),
        HAPPIER_SQLITE_MIGRATIONS_DIR: join(defaults.dataDir, 'migrations', 'sqlite'),
        DATABASE_URL: `file:${databasePath}`,
      });
      await expect(readFile(secretPath, 'utf8')).resolves.toBe('fixture-secret');
    }, 'custom-storage');
  });

  it.each([
    { interrupted: false, stableInstalledSince: false },
    { interrupted: true, stableInstalledSince: false },
    { interrupted: true, stableInstalledSince: true },
  ])('updates the released preview configuration after an earlier root move was interrupted: $interrupted, stable Home installed since: $stableInstalledSince', { timeout: 15_000 }, async ({ interrupted, stableInstalledSince }) => {
    await withReleasedInstall(async ({ options, defaults, statePath, databasePath, candidateBinary }) => {
      const engine = createRelayHostEngine({
        ...remoteUnavailable,
        resolveLocalInstallVersion: async () => '0.3.0',
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
      });
      const target = { kind: 'local' } as const;
      const updated = resolveRelayRuntimeDefaults({ ...options, channel: 'preview' });
      const contents = await readFile(databasePath);
      await expect(engine.readStatus({ target, channel: 'preview' }))
        .resolves.toMatchObject({ installed: true, baseUrl: publicUrl, purpose: { kind: 'generic' } });
      if (interrupted) await rename(defaults.installRoot, updated.installRoot);
      if (stableInstalledSince) {
        await mkdir(defaults.dataDir, { recursive: true });
        await mkdir(defaults.configDir, { recursive: true });
        await writeFile(statePath, JSON.stringify({ channel: 'stable', mode: 'user', version: '0.3.0', updatedAt: '2026-01-02T00:00:00.000Z' }));
        await writeFile(join(defaults.configDir, 'server.env'), 'PORT=43124\n');
        await writeFile(databasePath, 'stable-database');
      }
      await expect(engine.installOrUpdate({ target, channel: 'preview', selfHostRelayBinaryOverride: candidateBinary }))
        .resolves.toMatchObject({ relayUrl: publicUrl });
      const dbPath = join(updated.dataDir, 'happier-server-light.sqlite');
      expect(parseEnvText(await readFile(join(updated.configDir, 'server.env'), 'utf8'))).toMatchObject({
        PORT: port,
        DATABASE_URL: `file:${dbPath}`,
      });
      await expect(readFile(dbPath)).resolves.toEqual(contents);
      await expect(readFile(join(updated.dataDir, 'handy-master-secret.txt'), 'utf8')).resolves.toBe('fixture-secret');
      if (stableInstalledSince) await expect(readFile(databasePath, 'utf8')).resolves.toBe('stable-database');
    }, 'legacy-preview');
  });

  describe('rolling back a moved preview Home', () => {
    type ReleasedInstall = Awaited<ReturnType<typeof writeReleasedInstall>>;

    async function prepareMove(fixture: ReleasedInstall, kind: 'owned-current-lane' | 'legacy-unsuffixed') {
      const options = { ...fixture.options, channel: 'preview' } as const;
      const canonical = resolveRelayRuntimeDefaults(options);
      if (kind === 'legacy-unsuffixed') {
        return { ...fixture, options, canonical, originalRoot: fixture.defaults.installRoot, serviceName: fixture.defaults.serviceName };
      }

      const originalRoot = join(options.homeDir, 'old-preview');
      await rename(fixture.defaults.installRoot, originalRoot);
      const installedBinary = join(originalRoot, 'bin', 'happier-server');
      const envPath = join(originalRoot, 'config', 'server.env');
      const envText = (await readFile(envPath, 'utf8')).replaceAll(fixture.defaults.installRoot, originalRoot);
      await writeFile(envPath, envText);
      const service = buildServiceDefinition({
        backend: 'systemd-user',
        homeDir: options.homeDir,
        spec: {
          label: canonical.serviceName,
          description: `Happier Self-Host (${canonical.serviceName})`,
          workingDirectory: originalRoot,
          programArgs: [installedBinary],
          env: parseEnvText(envText),
        },
      });
      await rm(fixture.service.path);
      await writeFile(service.path, service.contents);
      return { ...fixture, options, canonical, originalRoot, installedBinary, envPath, service, serviceName: canonical.serviceName };
    }

    async function expectOldServiceRestored(move: Awaited<ReturnType<typeof prepareMove>>) {
      const env = parseEnvText(await readFile(move.envPath, 'utf8'));
      await expect(readFile(move.installedBinary, 'utf8')).resolves.toContain('# installed');
      await expect(readFile(move.service.path, 'utf8')).resolves.toContain(`ExecStart=${move.installedBinary}`);
      const serviceEnv = await readFile(move.service.path.replace(/\.service$/u, '.env'), 'utf8');
      expect(serviceEnv).toContain(`PORT="${port}"`);
      expect(serviceEnv).toContain(`DATABASE_URL="${env.DATABASE_URL}"`);
      expect(serviceEnv).toContain(`HAPPIER_SERVER_LIGHT_DATA_DIR="${join(move.originalRoot, 'data')}"`);
      expect(serviceEnv).toContain('AUTH_ANONYMOUS_SIGNUP_ENABLED="0"');
      const unit = `${move.serviceName}.service`;
      const commands = host.spawnSync.mock.calls
        .filter(([cmd, args]) => cmd === 'systemctl' && args?.includes(unit))
        .map(([, args]) => args);
      expect(commands.slice(-2)).toEqual([
        ['--user', 'enable', unit],
        ['--user', 'restart', unit],
      ]);
    }

    it.each(['owned-current-lane', 'legacy-unsuffixed'] as const)(
      'starts the previous %s service with its saved settings when backup fails after the move',
      async (kind) => {
        await withReleasedInstall(async (fixture) => {
          const move = await prepareMove(fixture, kind);
          const settingsBefore = await readFile(move.envPath, 'utf8');
          const backupFailure = new Error('test backup could not be created');
          runtimeFiles.beforeBackup.mockImplementationOnce(async () => {
            await expect(readFile(move.envPath)).rejects.toMatchObject({ code: 'ENOENT' });
            await expect(readFile(join(move.canonical.configDir, 'server.env'), 'utf8')).resolves.toBe(settingsBefore);
            throw backupFailure;
          });

          await expect(installOrUpdateRelayRuntimeLocal({
            ...move.options, serverBinaryPath: move.candidateBinary, version: '0.3.0', runServiceCommands: true,
          })).rejects.toBe(backupFailure);

          await expect(readFile(move.envPath, 'utf8')).resolves.toBe(settingsBefore);
          await expectOldServiceRestored(move);
        }, 'legacy-preview');
      },
    );

    it('restarts the released preview service from its custom root after candidate health fails', async () => {
      await withReleasedInstall(async (fixture) => {
        const move = await prepareMove(fixture, 'owned-current-lane');
        const settingsBefore = await readFile(move.envPath, 'utf8');
        vi.stubEnv('HAPPIER_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS', '1');
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));

        await expect(installOrUpdateRelayRuntimeLocal({
          ...move.options, serverBinaryPath: move.candidateBinary, version: '0.3.0', runServiceCommands: true,
          env: { AUTH_ANONYMOUS_SIGNUP_ENABLED: '1' },
        })).rejects.toThrow(/relay runtime did not become healthy/);

        await expect(readFile(move.envPath, 'utf8')).resolves.toBe(settingsBefore);
        await expectOldServiceRestored(move);
      }, 'legacy-preview');
    });

    it('keeps the backup and leaves the old service stopped when its restored settings are missing', async () => {
      await withReleasedInstall(async (fixture) => {
        const move = await prepareMove(fixture, 'legacy-unsuffixed');
        runtimeFiles.afterRename.mockImplementation(async (source, destination) => {
          if (source === move.canonical.installRoot && destination === move.originalRoot) await rm(move.envPath);
        });
        vi.stubEnv('HAPPIER_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS', '1');
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 503 })));

        const outcome = await installOrUpdateRelayRuntimeLocal({
          ...move.options, serverBinaryPath: move.candidateBinary, version: '0.3.0', runServiceCommands: true,
        }).catch((error: unknown) => error);
        expect(outcome).toBeInstanceOf(RelayRuntimeInstallRollbackIncompleteError);
        if (!(outcome instanceof RelayRuntimeInstallRollbackIncompleteError)) throw outcome;
        expect(outcome.originalError).toMatchObject({ message: expect.stringContaining('relay runtime did not become healthy') });
        expect(outcome.message).toContain(move.envPath);
        expect(outcome.recoveryArtifacts.runtimeBackupRoot).toBeDefined();
        await expect(readFile(join(outcome.recoveryArtifacts.runtimeBackupRoot!, 'payload', 'bin', 'happier-server'), 'utf8'))
          .resolves.toContain('# installed');
        await expect(readFile(move.service.path)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(readFile(move.service.path.replace(/\.service$/u, '.env'))).rejects.toMatchObject({ code: 'ENOENT' });
        const oldUnit = `${move.serviceName}.service`;
        expect(host.spawnSync.mock.calls.some(([, args]) => args?.includes(oldUnit)
          && (args.includes('enable') || args.includes('restart')))).toBe(false);
      }, 'legacy-preview');
    });
  });

  it('restores the older root and its service configuration after a failed migration, then retries', async () => {
    await withReleasedInstall(async ({ options, databasePath, statePath, service, candidateBinary }) => {
      const databaseBefore = await readFile(databasePath);
      const install = {
        ...options,
        channel: 'preview' as const,
        serverBinaryPath: candidateBinary,
        version: '0.3.0',
        runServiceCommands: true,
        skipHealthCheck: true,
      };
      await expect(installOrUpdateRelayRuntimeLocal({
        ...install,
        runMigrationCommand: async () => { throw new Error('test migration failed'); },
      })).rejects.toThrow('test migration failed');
      await expect(readFile(databasePath)).resolves.toEqual(databaseBefore);
      await expect(readFile(statePath, 'utf8')).resolves.toContain('v0.2.28');
      const serviceEnv = await readFile(service.path.replace(/\.service$/u, '.env'), 'utf8');
      expect(serviceEnv).toContain(`PORT="${port}"`);
      expect(serviceEnv).toContain(`DATABASE_URL="file:${databasePath}"`);
      await expect(installOrUpdateRelayRuntimeLocal(install)).resolves.toMatchObject({ baseUrl: publicUrl });
    }, 'legacy-preview');
  });

  it('reports the original update error when the previous generic service comes back healthy', { timeout: 35_000 }, async () => {
    await withReleasedInstall(async ({ options, statePath, installedBinary, candidateBinary, service }) => {
      await writePersonalHomeServerArtifactCapability(dirname(candidateBinary));
      const serviceEnvPath = service.path.replace(/\.service$/u, '.env');
      vi.stubGlobal('fetch', vi.fn(async () => {
        const env = parseEnvText(await readFile(serviceEnvPath, 'utf8'));
        const path = env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH?.replace(/^"|"$/gu, '');
        const nonce = env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE?.replace(/^"|"$/gu, '');
        // The released server's startup receipt contains only the nonce and process ID.
        if (path && nonce) await writeFile(path, JSON.stringify({ nonce, pid: process.pid }));
        return new Response(JSON.stringify({ status: 'ok' }));
      }));
      await expect(installOrUpdateRelayRuntimeLocal({
        ...options,
        serverBinaryPath: candidateBinary,
        version: '0.3.0',
        runServiceCommands: true,
        assertPersonalHomeStopped: async () => {},
        purpose: { kind: 'personal-home', canonicalServerUrl: `http://192.0.2.3:${port}` },
      })).rejects.toThrow(/^Personal Home canonicalServerUrl must use 127\.0\.0\.1/);
      await expect(readFile(statePath, 'utf8')).resolves.toContain('v0.2.28');
      await expect(readFile(installedBinary, 'utf8')).resolves.toContain('# installed');
      await expect(readFile(serviceEnvPath, 'utf8'))
        .resolves.not.toContain('HAPPIER_SERVER_STARTUP_RECEIPT_NONCE');
    });
  });
});
