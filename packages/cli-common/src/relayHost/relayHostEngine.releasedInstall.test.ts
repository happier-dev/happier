import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { writePersonalHomeServerArtifactCapability } from '../firstPartyRuntime/personalHome/artifactContract.js';
import { resolveRelayRuntimeDefaults } from '../firstPartyRuntime/relayRuntime.js';
import { installOrUpdateRelayRuntimeLocal } from '../firstPartyRuntime/relayRuntimeInstall.js';
import { parseEnvText } from '../firstPartyRuntime/selfHostServerEnv.js';
import { buildServiceDefinition } from '../service/index.js';
import { createRelayHostEngine } from './relayHostEngine.js';
import { provisionRelayHostServiceCommands } from './relayHostServiceCommands.fixture.js';

const host = vi.hoisted(() => ({ homeDir: '', spawnSync: vi.fn(), createConnection: vi.fn() }));
vi.mock('node:os', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:os')>(),
  homedir: () => host.homeDir,
}));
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

async function withReleasedInstall(run: (fixture: Awaited<ReturnType<typeof writeReleasedInstall>>) => Promise<void>) {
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
    await run(await writeReleasedInstall(homeDir));
  } finally {
    host.homeDir = '';
    await rm(homeDir, { recursive: true, force: true });
  }
}

async function writeReleasedInstall(homeDir: string) {
  const options = { platform: 'linux', channel: 'stable', mode: 'user', homeDir } as const;
  const defaults = resolveRelayRuntimeDefaults(options);
  const statePath = join(defaults.installRoot, 'self-host-state.json');
  const envPath = join(defaults.configDir, 'server.env');
  const installedBinary = join(defaults.installRoot, 'bin', 'happier-server');
  const databasePath = join(defaults.dataDir, 'happier-server-light.sqlite');
  const secretPath = join(defaults.dataDir, 'handy-master-secret.txt');
  const candidateBinary = join(homeDir, 'payload', 'happier-server');
  // Released relayRuntimeInstall.ts writes this state and launches the binary from bin/.
  const state = { channel: 'stable', mode: 'user', version: 'v0.2.28', updatedAt: '2026-01-01T00:00:00.000Z' };
  const env = {
    PORT: port,
    HAPPIER_SERVER_HOST: address,
    HAPPIER_PUBLIC_SERVER_URL: publicUrl,
    HAPPIER_SERVER_LIGHT_DATA_DIR: defaults.dataDir,
    HAPPIER_SERVER_LIGHT_FILES_DIR: join(defaults.dataDir, 'files'),
    HAPPIER_SERVER_LIGHT_DB_DIR: join(defaults.dataDir, 'pglite'),
    DATABASE_URL: `file:${databasePath}`,
    METRICS_ENABLED: 'false',
    HAPPIER_DB_PROVIDER: 'sqlite',
    HAPPIER_FILES_BACKEND: 'local',
    HAPPIER_SQLITE_AUTO_MIGRATE: '1',
    HAPPIER_SQLITE_MIGRATIONS_DIR: join(defaults.dataDir, 'migrations', 'sqlite'),
    AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
  };
  const service = buildServiceDefinition({
    backend: 'systemd-user',
    homeDir,
    spec: {
      label: defaults.serviceName,
      description: `Happier Relay Runtime (${defaults.serviceName})`,
      programArgs: [installedBinary],
      protectEnv: true,
      workingDirectory: defaults.installRoot,
      env,
      stdoutPath: join(defaults.logDir, 'server.out.log'),
      stderrPath: join(defaults.logDir, 'server.err.log'),
    },
  });
  for (const dir of [dirname(installedBinary), defaults.configDir, defaults.dataDir, env.HAPPIER_SERVER_LIGHT_FILES_DIR,
    env.HAPPIER_SERVER_LIGHT_DB_DIR, dirname(candidateBinary), dirname(service.path)]) {
    await mkdir(dir, { recursive: true });
  }
  await writeFile(statePath, JSON.stringify(state));
  await writeFile(envPath, Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
  await writeFile(installedBinary, '#!/bin/sh\n# installed\n', { mode: 0o755 });
  await writeFile(candidateBinary, '#!/bin/sh\n# candidate\n', { mode: 0o755 });
  await writeFile(secretPath, 'fixture-secret');
  await writeFile(service.path, service.contents);
  const db = new DatabaseSync(databasePath);
  try {
    db.exec('CREATE TABLE Account (id TEXT PRIMARY KEY NOT NULL); CREATE TABLE SimpleCache (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)');
    db.prepare('INSERT INTO Account (id) VALUES (?)').run('existing-account');
    db.prepare('INSERT INTO SimpleCache (key, value) VALUES (?, ?)').run('server.identity.v1', 'srv_fixture');
  } finally {
    db.close();
  }
  return { options, defaults, statePath, envPath, installedBinary, databasePath, secretPath, candidateBinary, service };
}

describe.skipIf(process.platform !== 'linux')('updating a released managed relay', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('updates the installed relay twice in place with its address and data', async () => {
    await withReleasedInstall(async (fixture) => {
      const { statePath, envPath, installedBinary, databasePath, secretPath, candidateBinary, service } = fixture;
      const engine = createRelayHostEngine({
        installRemoteComponent: async () => { throw new Error('unexpected remote install'); },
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
