import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveRelayRuntimeDefaults } from './relayRuntime.js';
import { installOrUpdateRelayRuntimeLocal } from './relayRuntimeInstall.js';
import { writePersonalHomeServerArtifactCapability } from './personalHome/artifactContract.js';

const serviceActions = vi.hoisted(() => [] as string[]);
const serviceEvents = vi.hoisted(() => [] as string[]);
const serviceSnapshots = vi.hoisted(() => [] as Array<{
  binary: string;
  generated: string;
  prismaClient: string;
}>);
const serviceSpecs = vi.hoisted(() => [] as Array<{
  env: Readonly<Record<string, string>>;
}>);
const checkRelayRuntimeHealthMock = vi.hoisted(() => vi.fn(async () => ({
  reachable: true,
  url: 'http://127.0.0.1:4010',
})));

vi.mock('../service/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../service/index.js')>();

  return {
    ...actual,
    resolveServiceBackend: vi.fn(() => 'systemd-user'),
    buildServiceDefinition: vi.fn((params: { spec?: { env?: Record<string, string> } }) => {
      serviceSpecs.push({ env: { ...(params.spec?.env ?? {}) } });
      return {
        path: '/tmp/happier-relay-runtime.service',
        contents: '[Service]\n',
      };
    }),
    planServiceAction: vi.fn((params: { action: string; label?: string }) => ({
      __action: params.action,
      __label: String(params.label ?? ''),
      writes: [],
      commands: [],
    })),
    applyServicePlan: vi.fn(async (plan: { __action?: string; __label?: string }) => {
      const action = String(plan?.__action ?? 'unknown');
      serviceActions.push(action);
      serviceEvents.push(`${action}:${String(plan?.__label ?? '')}`);
    }),
  };
});

vi.mock('./relayRuntime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./relayRuntime.js')>();

  return {
    ...actual,
    checkRelayRuntimeHealth: checkRelayRuntimeHealthMock,
  };
});

describe('installOrUpdateRelayRuntimeLocal sequencing', () => {
  beforeEach(async () => {
    serviceActions.length = 0;
    serviceEvents.length = 0;
    serviceSnapshots.length = 0;
    serviceSpecs.length = 0;
    const serviceModule = await import('../service/index.js');
    vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
      const action = String((plan as { __action?: string }).__action ?? 'unknown');
      serviceActions.push(action);
      serviceEvents.push(`${action}:${String((plan as { __label?: string }).__label ?? '')}`);
    });
    checkRelayRuntimeHealthMock.mockImplementation(async () => {
      const activationSpec = [...serviceSpecs].reverse().find((spec) => (
        typeof spec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH === 'string'
        && typeof spec.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE === 'string'
      ));
      if (activationSpec) {
        const receiptPath = activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH;
        await mkdir(dirname(receiptPath), { recursive: true });
        await writeFile(receiptPath, JSON.stringify({
          nonce: activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE,
          pid: process.pid,
          host: '127.0.0.1',
          port: 4010,
        }), 'utf8');
      }
      return {
        reachable: true,
        url: 'http://127.0.0.1:4010',
      };
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    checkRelayRuntimeHealthMock.mockReset();
    checkRelayRuntimeHealthMock.mockResolvedValue({
      reachable: true,
      url: 'http://127.0.0.1:4010',
    });
  });

  it('commits install state only after candidate health and private startup attestation', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-commit-order-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      await mkdir(payloadRoot, { recursive: true });
      await mkdir(join(payloadRoot, 'ui-web', 'current'), { recursive: true });
      await writeFile(join(payloadRoot, 'ui-web', 'current', 'index.html'), '<script src="/assets/index-a.js"></script>\n', 'utf8');
      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      const statePath = join(defaults.installRoot, 'self-host-state.json');
      await mkdir(defaults.installRoot, { recursive: true });
      await writeFile(statePath, JSON.stringify({ version: '0.1.2' }), 'utf8');
      checkRelayRuntimeHealthMock.mockImplementationOnce(async () => {
        await expect(readFile(statePath, 'utf8')).resolves.toContain('0.1.2');
        const activationSpec = [...serviceSpecs].reverse().find((spec) => (
          spec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH
          && spec.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE
        ));
        expect(activationSpec).toBeDefined();
        if (activationSpec) {
          await mkdir(dirname(activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH), { recursive: true });
          await writeFile(
            activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH,
            JSON.stringify({
              nonce: activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE,
              pid: process.pid,
              host: '127.0.0.1',
              port: 4010,
            }),
            'utf8',
          );
        }
        return { reachable: true, url: 'http://127.0.0.1:4010' };
      });

      await installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        version: '0.2.0',
        runServiceCommands: true,
      });

      const committedState = JSON.parse(await readFile(statePath, 'utf8')) as Record<string, unknown>;
      expect(committedState.version).toBe('0.2.0');
      expect(committedState.uiDeploymentDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(committedState.uiDeploymentId).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
      expect(serviceSpecs.at(-1)?.env.HAPPIER_SERVER_UI_DEPLOYMENT_ID).toBe(committedState.uiDeploymentId);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
    });

    it('runs the canonical provider migration plan after payload promotion and before service activation', async () => {
      const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-migration-'));
      try {
        const payloadRoot = join(homeDir, 'payload');
        await mkdir(payloadRoot, { recursive: true });
        const serverBinaryPath = join(payloadRoot, 'happier-server');
        await writeFile(serverBinaryPath, '#!/bin/sh\n', 'utf8');
        await mkdir(join(payloadRoot, 'runtime'), { recursive: true });
        await mkdir(join(payloadRoot, 'prisma', 'migrations'), { recursive: true });
        await writeFile(join(payloadRoot, 'runtime', 'fixture.txt'), 'runtime\n', 'utf8');
        await writeFile(join(payloadRoot, 'prisma', 'migrations', 'fixture.sql'), '-- fixture\n', 'utf8');
        const migrationMarkerPath = join(homeDir, 'migration-ran.txt');
        const migrationBinaryPath = join(payloadRoot, 'happier-server-migrate');
        await writeFile(migrationBinaryPath, [
          '#!/bin/sh',
          'set -eu',
          'root="$(dirname "$0")"',
          'test -f "$root/runtime/fixture.txt"',
          'test -f "$root/prisma/migrations/fixture.sql"',
          'printf "%s\\n" "$HAPPIER_DB_PROVIDER" > "$MIGRATION_MARKER_PATH"',
          '',
        ].join('\n'), 'utf8');
        await chmod(migrationBinaryPath, 0o755);

        await installOrUpdateRelayRuntimeLocal({
          serverBinaryPath,
          channel: 'preview',
          mode: 'user',
          platform: 'linux',
          homeDir,
          env: {
            HAPPIER_DB_PROVIDER: 'postgres',
            DATABASE_URL: 'postgresql://operator:secret@db.example.test/happier',
            MIGRATION_MARKER_PATH: migrationMarkerPath,
          },
          runServiceCommands: false,
          skipHealthCheck: true,
        });

        const defaults = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'preview', homeDir });
        await expect(readFile(migrationMarkerPath, 'utf8')).resolves.toBe('postgres\n');
        await expect(readFile(join(defaults.installRoot, 'bin', 'runtime', 'fixture.txt'), 'utf8')).resolves.toBe('runtime\n');
        await expect(readFile(join(defaults.installRoot, 'bin', 'prisma', 'migrations', 'fixture.sql'), 'utf8'))
          .resolves.toBe('-- fixture\n');
        await expect(access(join(defaults.installRoot, 'happier-server-migrate'))).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await rm(homeDir, { recursive: true, force: true });
      }
    });

    it('stops the existing relay service before replacing the persistent runtime payload', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-sequence-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });

      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      await mkdir(join(dirname(installServerBinaryPath), 'generated'), { recursive: true });
      await mkdir(join(dirname(installServerBinaryPath), 'node_modules', '.prisma', 'client'), { recursive: true });
      await mkdir(join(dirname(installServerBinaryPath), 'node_modules', '@prisma', 'client'), { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(join(dirname(installServerBinaryPath), 'generated', 'dummy.txt'), 'old-generated', 'utf8');
      await writeFile(join(dirname(installServerBinaryPath), 'node_modules', '.prisma', 'client', 'index.js'), 'old-client', 'utf8');
      await writeFile(join(dirname(installServerBinaryPath), 'node_modules', '@prisma', 'client', 'index.js'), 'module.exports = { old: true };\n', 'utf8');

      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementationOnce(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        const readOrMissing = async (path: string) => await readFile(path, 'utf8').catch(() => 'missing');
        serviceSnapshots.push({
          binary: await readOrMissing(installServerBinaryPath),
          generated: await readOrMissing(join(dirname(installServerBinaryPath), 'generated', 'dummy.txt')),
          prismaClient: await readOrMissing(join(dirname(installServerBinaryPath), 'node_modules', '.prisma', 'client', 'index.js')),
        });
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
      });

      expect(serviceActions).toEqual(['stop', 'install']);
      expect(serviceSnapshots).toEqual([{
        binary: '#!/bin/sh\necho old-runtime\n',
        generated: 'old-generated',
        prismaClient: 'old-client',
      }]);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('takes over the install lock of an update that was killed, instead of refusing to repeat it', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-killed-update-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');
      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      // The killed update last refreshed its lock just over two minutes ago.
      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const { installRoot } = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'preview', homeDir });
      const lockPath = `${installRoot}.mutation.lock`;
      await mkdir(lockPath, { recursive: true });
      const lastRefresh = new Date(Date.now() - 125_000);
      await utimes(lockPath, lastRefresh, lastRefresh);

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await installOrUpdateRelayRuntimeLocal({
        serverBinaryPath, channel: 'preview', mode: 'user', platform: 'linux', arch: 'arm64', homeDir,
        runServiceCommands: true, skipHealthCheck: true,
      });

      await expect(readFile(join(installRoot, 'bin', 'happier-server'), 'utf8')).resolves.toContain('new-runtime');
      await expect(stat(lockPath)).rejects.toThrow();
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uninstalls the service definition when health fails on a first-time install', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-health-first-install-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      checkRelayRuntimeHealthMock.mockResolvedValue({
        reachable: false,
        url: 'http://127.0.0.1:4010',
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      })).rejects.toThrow(/did not become healthy/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'uninstall']);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses the long default health timeout for local relay installs', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-health-timeout-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      });

      expect(checkRelayRuntimeHealthMock).toHaveBeenCalledWith(expect.objectContaining({
        timeoutMs: 120_000,
      }));
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('rejects a Personal Home activation whose attested listener differs from its stable loopback origin', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-personal-home-listener-attestation-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');
      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');
      await writePersonalHomeServerArtifactCapability(payloadRoot);

      checkRelayRuntimeHealthMock.mockImplementationOnce(async () => {
        const activationSpec = [...serviceSpecs].reverse().find((spec) => (
          spec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH
          && spec.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE
        ));
        expect(activationSpec).toBeDefined();
        if (activationSpec) {
          await mkdir(dirname(activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH), { recursive: true });
          await writeFile(
            activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH,
            JSON.stringify({
              nonce: activationSpec.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE,
              pid: process.pid,
              host: '127.0.0.1',
              port: 43124,
            }),
            'utf8',
          );
        }
        return { reachable: true, url: 'http://127.0.0.1:43123' };
      });

      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        homeDir,
        purpose: { kind: 'personal-home', canonicalServerUrl: 'http://127.0.0.1:43123' },
        assertPersonalHomeStopped: async () => undefined,
        env: {
          HAPPIER_SERVER_HOST: '127.0.0.1',
          PORT: '43123',
          HAPPIER_CANONICAL_SERVER_URL: 'http://127.0.0.1:43123',
          HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
          HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
          AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
        },
        runServiceCommands: true,
      })).rejects.toThrow(/listener does not match its stable loopback origin/u);
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uninstalls the service definition when an existing definition exists but no previous runtime can be restored', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-health-no-restore-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      checkRelayRuntimeHealthMock.mockResolvedValue({
        reachable: false,
        url: 'http://127.0.0.1:4010',
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      })).rejects.toThrow(/did not become healthy/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'uninstall']);
    } finally {
      await rm('/tmp/happier-relay-runtime.service', { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uninstalls the service definition when the previous runtime payload is missing the server binary', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-health-broken-payload-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      await mkdir(join(defaults.installRoot, 'bin'), { recursive: true });
      await mkdir(defaults.configDir, { recursive: true });
      await writeFile(join(defaults.configDir, 'server.env'), 'PORT=4010\n', 'utf8');

      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      checkRelayRuntimeHealthMock.mockResolvedValue({
        reachable: false,
        url: 'http://127.0.0.1:4010',
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      })).rejects.toThrow(/did not become healthy/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'uninstall']);
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('restores the previous runtime payload and env when a later service install step fails after stop', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-restore-failure-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });

      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      const configEnvPath = join(defaults.configDir, 'server.env');
      await mkdir(dirname(installServerBinaryPath), { recursive: true });
      await mkdir(dirname(configEnvPath), { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(configEnvPath, 'PORT=4010\nCUSTOM_FLAG=old\n', 'utf8');

      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') {
          throw new Error('install failed');
        }
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
      })).rejects.toMatchObject({
        code: 'RELAY_RUNTIME_INSTALL_ROLLBACK_INCOMPLETE',
        rollbackFailures: expect.arrayContaining([
          expect.objectContaining({ phase: 'service_restore' }),
        ]),
      });

      await expect(readFile(installServerBinaryPath, 'utf8')).resolves.toContain('old-runtime');
      await expect(readFile(configEnvPath, 'utf8')).resolves.toContain('CUSTOM_FLAG=old');
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('restores the service definition when rolling back to an existing runtime payload', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-recovery-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });

      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      const configEnvPath = join(defaults.configDir, 'server.env');
      await mkdir(dirname(installServerBinaryPath), { recursive: true });
      await mkdir(dirname(configEnvPath), { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(configEnvPath, 'PORT=4010\nCUSTOM_FLAG=old\n', 'utf8');

      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      let installAttempts = 0;
      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') {
          installAttempts += 1;
          if (installAttempts === 1) {
            throw new Error('install failed');
          }
        }
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
      })).rejects.toThrow(/install failed/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'install']);
      await expect(readFile(installServerBinaryPath, 'utf8')).resolves.toContain('old-runtime');
      await expect(readFile(configEnvPath, 'utf8')).resolves.toContain('CUSTOM_FLAG=old');
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['20261220000100_v03_consolidated', 0],
    ['20261220000201_v03_consolidated_part', 0],
    ['20261220000201_v03_consolidated_part', 1],
    ['20261220000201_v03_consolidated_part', 0],
    ['20261220000201_v03_consolidated_part', 1],
    ['20261220000201_v03_consolidated_part', 0],
    ['20261220000201_v03_consolidated_part', 1],
  ])('does not restore the previous runtime across %s (ledger exit %s)', async (boundaryMigration, ledgerStatus) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-irreversible-boundary-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', boundaryMigration);
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- irreversible boundary\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      const configEnvPath = join(defaults.configDir, 'server.env');
      await mkdir(dirname(installServerBinaryPath), { recursive: true });
      await mkdir(dirname(configEnvPath), { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(configEnvPath, 'PORT=4010\nCUSTOM_FLAG=old\n', 'utf8');
      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') throw new Error('candidate install failed after migration');
      });

      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
        runMigrationAppliedCheckCommand: async ({ args }) => {
          expect(args).toEqual([`--is-migration-applied=${boundaryMigration}`]);
          return { status: ledgerStatus, signal: null };
        },
      })).rejects.toMatchObject({
        code: 'RELAY_RUNTIME_INSTALL_ROLLBACK_INCOMPLETE',
        rollbackFailures: expect.arrayContaining([
          expect.objectContaining({ phase: 'irreversible_boundary' }),
        ]),
      });

      await expect(readFile(installServerBinaryPath, 'utf8')).resolves.toContain('new-runtime');
      expect(serviceActions).toEqual(['stop', 'install', 'stop']);
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('preserves the candidate runtime when a PGlite format switch reached PG19 before startup failed', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-pglite-boundary-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      const payloadRoot = join(homeDir, 'payload');
      await mkdir(payloadRoot, { recursive: true });
      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const defaults = resolveRelayRuntimeDefaults({ platform: 'linux', mode: 'user', channel: 'preview', homeDir });
      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      const configEnvPath = join(defaults.configDir, 'server.env');
      const databaseDir = join(defaults.dataDir, 'pglite');
      await mkdir(dirname(installServerBinaryPath), { recursive: true });
      await mkdir(dirname(configEnvPath), { recursive: true });
      await mkdir(databaseDir, { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(configEnvPath, 'PORT=4010\nHAPPIER_DB_PROVIDER=pglite\n', 'utf8');
      await writeFile(join(databaseDir, 'PG_VERSION'), '17\n', 'utf8');
      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') throw new Error('candidate install failed');
      });

      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
        runMigrationCommand: async () => {
          const backup = `${databaseDir}.pg17-backup`;
          await mkdir(backup);
          await writeFile(join(backup, 'PG_VERSION'), '17\n', 'utf8');
          await writeFile(join(databaseDir, 'PG_VERSION'), '19\n', 'utf8');
        },
      })).rejects.toMatchObject({
        code: 'RELAY_RUNTIME_INSTALL_ROLLBACK_INCOMPLETE',
        rollbackFailures: expect.arrayContaining([expect.objectContaining({ phase: 'irreversible_boundary' })]),
      });
      await expect(readFile(installServerBinaryPath, 'utf8')).resolves.toContain('new-runtime');
      await expect(readFile(join(`${databaseDir}.pg17-backup`, 'PG_VERSION'), 'utf8')).resolves.toBe('17\n');
      expect(serviceActions).toEqual(['stop', 'install', 'stop']);
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('does not recreate a service definition when the first install fails without any prior runtime to restore', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-no-restore-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') {
          throw new Error('install failed');
        }
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
      })).rejects.toThrow(/install failed/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'uninstall']);
      await expect(readFile(serviceDefinitionPath, 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses serviceNameOverride when restoring the service definition after an install failure', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-recovery-service-name-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });

      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      const configEnvPath = join(defaults.configDir, 'server.env');
      await mkdir(dirname(installServerBinaryPath), { recursive: true });
      await mkdir(dirname(configEnvPath), { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(configEnvPath, 'PORT=4010\nCUSTOM_FLAG=old\n', 'utf8');

      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      const specLabels: string[] = [];
      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.buildServiceDefinition).mockImplementation((params) => {
        specLabels.push(String(params.spec.label ?? ''));
        return {
          kind: 'systemd-service',
          path: serviceDefinitionPath,
          contents: '[Service]\n',
          mode: 0o644,
        };
      });

      let installAttempts = 0;
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') {
          installAttempts += 1;
          if (installAttempts === 1) {
            throw new Error('install failed');
          }
        }
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
        serviceNameOverride: 'happier-server',
      })).rejects.toThrow(/install failed/);

      expect(specLabels).not.toContain(defaults.serviceName);
      expect(specLabels).toContain('happier-server');
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('does not restore a service definition when rollback has no server binary to restore, even if the unit existed', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-missing-payload-'));
    const mockedUnitPath = '/tmp/happier-relay-runtime.service';
    try {
      await mkdir(dirname(mockedUnitPath), { recursive: true });
      await writeFile(mockedUnitPath, '[Service]\n', 'utf8');

      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') {
          throw new Error('install failed');
        }
      });

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
      })).rejects.toThrow(/install failed/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'uninstall']);
      await expect(readFile(installServerBinaryPath, 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(mockedUnitPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uninstalls the service definition when the previous payload dir exists but is missing the server binary', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-missing-binary-'));
    const serviceDefinitionPath = '/tmp/happier-relay-runtime.service';
    try {
      await writeFile(serviceDefinitionPath, '[Service]\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      await mkdir(join(defaults.installRoot, 'bin'), { recursive: true });
      await mkdir(defaults.configDir, { recursive: true });
      await writeFile(join(defaults.configDir, 'server.env'), 'PORT=4010\n', 'utf8');

      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      const serviceModule = await import('../service/index.js');
      vi.mocked(serviceModule.applyServicePlan).mockImplementation(async (plan) => {
        const action = (plan as { __action?: string }).__action;
        serviceActions.push(String(action ?? 'unknown'));
        if (action === 'install') {
          throw new Error('install failed');
        }
      });

      const installedShimPath = join(defaults.binDir, 'happier-server');
      await rm(installedShimPath, { force: true });
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
        skipHealthCheck: true,
      })).rejects.toThrow(/install failed/);

      expect(serviceActions).toEqual(['stop', 'install', 'stop', 'uninstall']);
      await expect(readFile(installedShimPath, 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    } finally {
      await rm(serviceDefinitionPath, { force: true }).catch(() => undefined);
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('restores the previous state file and cleans backup directories when health fails after install', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-restore-state-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });

      const statePath = join(defaults.installRoot, 'self-host-state.json');
      const installServerBinaryPath = join(defaults.installRoot, 'bin', 'happier-server');
      const configEnvPath = join(defaults.configDir, 'server.env');

      await mkdir(dirname(installServerBinaryPath), { recursive: true });
      await mkdir(dirname(configEnvPath), { recursive: true });
      await writeFile(installServerBinaryPath, '#!/bin/sh\necho old-runtime\n', 'utf8');
      await writeFile(configEnvPath, 'PORT=4010\nCUSTOM_FLAG=old\n', 'utf8');
      await writeFile(statePath, '{"channel":"preview","mode":"user","version":"0.1.2"}\n', 'utf8');

      checkRelayRuntimeHealthMock.mockResolvedValue({
        reachable: false,
        url: 'http://127.0.0.1:4010',
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      })).rejects.toThrow(/did not become healthy/);

      await expect(readFile(statePath, 'utf8')).resolves.toContain('"version":"0.1.2"');
      const backupDirs = await readdir(defaults.installRoot, { withFileTypes: true });
      expect(backupDirs.filter((entry) => entry.isDirectory() && entry.name.startsWith('.relay-runtime-backup-'))).toEqual([]);
      await expect(lstat(installServerBinaryPath)).resolves.toSatisfy((stats) => stats.isFile());
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('restores a migrated legacy install root to the original unsuffixed path when health fails', async () => {
      const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-legacy-root-rollback-'));
      try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const stableDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });
      const previewDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });

      await mkdir(stableDefaults.installRoot, { recursive: true });
      await writeFile(join(stableDefaults.installRoot, 'legacy-marker.txt'), 'legacy-root\n', 'utf8');

      checkRelayRuntimeHealthMock.mockResolvedValue({
        reachable: false,
        url: 'http://127.0.0.1:3005',
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      })).rejects.toThrow(/did not become healthy/);

      await expect(readFile(join(stableDefaults.installRoot, 'legacy-marker.txt'), 'utf8')).resolves.toBe('legacy-root\n');
      await expect(lstat(previewDefaults.installRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('reinstalls the legacy unsuffixed service after a migrated preview install fails', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-legacy-service-rollback-'));
    try {
      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho new-runtime\n', 'utf8');

      const { resolveRelayRuntimeDefaults } = await import('./relayRuntime.js');
      const stableDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });

      await mkdir(join(stableDefaults.installRoot, 'bin'), { recursive: true });
      await writeFile(join(stableDefaults.installRoot, 'bin', 'happier-server'), '#!/bin/sh\necho legacy-runtime\n', 'utf8');

      await mkdir(stableDefaults.configDir, { recursive: true });
      await writeFile(join(stableDefaults.configDir, 'server.env'), 'PORT=3005\n', 'utf8');

      checkRelayRuntimeHealthMock.mockResolvedValue({
        reachable: false,
        url: 'http://127.0.0.1:3005',
      });

      const { installOrUpdateRelayRuntimeLocal } = await import('./relayRuntimeInstall.js');
      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: true,
      })).rejects.toThrow(/did not become healthy/);

      expect(serviceEvents).toContain('uninstall:happier-server-preview');
      expect(serviceEvents).toContain('install:happier-server');
      expect(serviceEvents[serviceEvents.length - 1]).toBe('install:happier-server');
      } finally {
          await rm(homeDir, { recursive: true, force: true });
      }
  });

  it('stages a local relay payload in a writable temp directory when the source payload parent is read-only', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-read-only-parent-'));
    const readOnlyParent = await mkdtemp(join(tmpdir(), 'happier-cli-common-relay-runtime-read-only-source-'));
    try {
      const payloadRoot = join(readOnlyParent, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');

      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho ok\n', 'utf8');
      await chmod(readOnlyParent, 0o555);

      await expect(installOrUpdateRelayRuntimeLocal({
        serverBinaryPath,
        channel: 'preview',
        mode: 'user',
        platform: 'linux',
        arch: 'arm64',
        homeDir,
        runServiceCommands: false,
        skipHealthCheck: true,
      })).resolves.toMatchObject({
        baseUrl: 'http://127.0.0.1:3005',
      });

      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      await expect(access(join(defaults.installRoot, 'bin', 'happier-server'))).resolves.toBeUndefined();
    } finally {
      await chmod(readOnlyParent, 0o755).catch(() => undefined);
      await rm(readOnlyParent, { recursive: true, force: true });
      await rm(homeDir, { recursive: true, force: true });
    }
  });
});
