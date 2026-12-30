import { createServer, type Server } from 'node:http';
import { createServer as createPortReservationServer } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolveRelayRuntimeDefaults } from '../firstPartyRuntime/relayRuntime.js';

async function withTemporaryHome(run: (homeDir: string) => Promise<void>): Promise<void> {
  const homeDir = await mkdtemp(join(tmpdir(), 'relay-host-engine-local-health-'));
  try {
    await run(homeDir);
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
}

async function startRelayHealthServer(params: Readonly<{ port: number; healthPath: string }>): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url === params.healthPath) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ version: '0.1.2' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(params.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  return server;
}

async function reserveUnusedPort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createPortReservationServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Unable to reserve relay test port'));
        return;
      }
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(address.port);
      });
    });
  });
}

describe('RelayHostEngine (local health)', () => {
  const originalPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform });
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it('marks a local relay unhealthy when the service is active but the health endpoint is unreachable', async () => {
    await withTemporaryHome(async (homeDir) => {
      const port = await reserveUnusedPort();
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });

      await mkdir(defaults.configDir, { recursive: true });
      await mkdir(defaults.installRoot, { recursive: true });
      await writeFile(join(defaults.configDir, 'server.env'), `PORT=${port}\nHAPPIER_SERVER_HOST=127.0.0.1\n`, 'utf8');
      await writeFile(join(defaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.1.2' }), 'utf8');

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && Array.isArray(args) && args.includes('show')) {
              return { status: 0, stdout: 'ActiveState=active\nSubState=running\nUnitFileState=enabled\nLoadState=loaded\n', stderr: '' };
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      const status = await engine.readStatus({
        target: { kind: 'local' },
        channel: 'stable',
        mode: 'user',
      });

      expect(status.service).toEqual({ enabled: true, active: true });
      expect(status.healthy).toBe(false);
    });
  });

  it('reports a non-colliding planned URL for an absent local runtime lane', async () => {
    await withTemporaryHome(async (homeDir) => {
      const stableDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });
      await mkdir(stableDefaults.configDir, { recursive: true });
      await mkdir(stableDefaults.installRoot, { recursive: true });
      await writeFile(join(stableDefaults.configDir, 'server.env'), 'PORT=3005\nHAPPIER_SERVER_HOST=127.0.0.1\n', 'utf8');
      await writeFile(join(stableDefaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.3.0-test' }), 'utf8');

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return { ...actual, homedir: () => homeDir };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: () => ({ status: 0, stdout: 'LoadState=not-found\n', stderr: '' }),
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'preview-1' }),
      });

      const status = await engine.readStatus({
        target: { kind: 'local' },
        channel: 'preview',
        mode: 'user',
      });

      expect(status.installed).toBe(false);
      expect(status.baseUrl).not.toBe('http://127.0.0.1:3005');
      expect(new URL(status.baseUrl).hostname).toBe('127.0.0.1');
    });
  });

  it('rejects a persisted relay URL that collides with another installed lane before service mutation', async () => {
    await withTemporaryHome(async (homeDir) => {
      const stableDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });
      await mkdir(stableDefaults.configDir, { recursive: true });
      await mkdir(stableDefaults.installRoot, { recursive: true });
      await writeFile(join(stableDefaults.configDir, 'server.env'), 'PORT=3005\nHAPPIER_SERVER_HOST=127.0.0.1\n', 'utf8');
      await writeFile(join(stableDefaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.3.0-test' }), 'utf8');

      const previewDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      await mkdir(previewDefaults.configDir, { recursive: true });
      await writeFile(join(previewDefaults.configDir, 'server.env'), 'PORT=3005\nHAPPIER_SERVER_HOST=127.0.0.1\n', 'utf8');

      const payloadRoot = join(homeDir, 'payload');
      const migrationsSourceDir = join(payloadRoot, 'prisma', 'sqlite', 'migrations', '20200101000000_init');
      await mkdir(migrationsSourceDir, { recursive: true });
      await writeFile(join(migrationsSourceDir, 'migration.sql'), '-- init\n', 'utf8');
      const serverBinaryPath = join(payloadRoot, 'happier-server');
      await writeFile(serverBinaryPath, '#!/bin/sh\necho ok\n', 'utf8');

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: () => ({ status: 0, stdout: '', stderr: '' }),
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        localInstallPolicy: { runServiceCommands: false, skipHealthCheck: true },
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await expect(engine.installOrUpdate({
        target: { kind: 'local' },
        channel: 'preview',
        mode: 'user',
        selfHostRelayBinaryOverride: serverBinaryPath,
      })).rejects.toThrow(/Persisted Home PORT=3005 collides/i);

      const status = await engine.readStatus({
        target: { kind: 'local' },
        channel: 'preview',
        mode: 'user',
      });
      expect(status.installed).toBe(false);
      expect(status.baseUrl).toBe('http://127.0.0.1:3005');
    });
  });

  it('reports a warning when older legacy relay state with a different data secret remains beside the canonical preview root', async () => {
    await withTemporaryHome(async (homeDir) => {
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      const legacyInstallRoot = join(homeDir, '.happier', 'l1', 'self-host');
      const unitDir = join(homeDir, '.config', 'systemd', 'user');

      await mkdir(defaults.configDir, { recursive: true });
      await mkdir(join(defaults.installRoot, 'data'), { recursive: true });
      await mkdir(join(legacyInstallRoot, 'data'), { recursive: true });
      await mkdir(unitDir, { recursive: true });
      await writeFile(join(defaults.configDir, 'server.env'), 'PORT=3005\nHAPPIER_SERVER_HOST=127.0.0.1\n', 'utf8');
      await writeFile(join(defaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.2.4' }), 'utf8');
      await writeFile(join(defaults.installRoot, 'data', 'handy-master-secret.txt'), 'preview-secret\n', 'utf8');
      await writeFile(join(legacyInstallRoot, 'data', 'handy-master-secret.txt'), 'legacy-secret\n', 'utf8');
      await writeFile(join(defaults.installRoot, 'data', 'happier-server-light.sqlite'), 'preview-db\n', 'utf8');
      await writeFile(join(legacyInstallRoot, 'data', 'happier-server-light.sqlite'), 'legacy-db\n', 'utf8');
      await writeFile(
        join(unitDir, 'happier-server.service'),
        [
          '[Unit]',
          'Description=Happier Relay Runtime',
          '[Service]',
          `WorkingDirectory=${legacyInstallRoot}`,
          'Environment=PORT=3005',
          'Environment=HAPPIER_SERVER_HOST=127.0.0.1',
          `ExecStart=${legacyInstallRoot}/bin/happier-server`,
          '',
        ].join('\n'),
        'utf8',
      );
      await writeFile(
        join(unitDir, 'happier-server-preview.service'),
        [
          '[Unit]',
          'Description=Happier Relay Runtime (happier-server-preview)',
          '[Service]',
          `WorkingDirectory=${defaults.installRoot}`,
          'Environment=PORT=3005',
          'Environment=HAPPIER_SERVER_HOST=127.0.0.1',
          `ExecStart=${defaults.installRoot}/bin/happier-server`,
          '',
        ].join('\n'),
        'utf8',
      );

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && Array.isArray(args) && args.includes('show')) {
              const unit = String(args.find((value) => String(value).endsWith('.service')) ?? '');
              if (unit === 'happier-server-preview.service') {
                return { status: 0, stdout: 'ActiveState=active\nSubState=running\nUnitFileState=enabled\nLoadState=loaded\n', stderr: '' };
              }
              if (unit === 'happier-server.service') {
                return { status: 0, stdout: 'ActiveState=inactive\nSubState=dead\nUnitFileState=disabled\nLoadState=loaded\n', stderr: '' };
              }
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      const status = await engine.readStatus({
        target: { kind: 'local' },
        channel: 'preview',
        mode: 'user',
      });

      const warnings = (status as Readonly<{ warnings?: readonly string[] }>).warnings ?? [];
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(legacyInstallRoot);
      expect(warnings[0]).toMatch(/different data secret/i);
    });
  });

  it('waits for local start to become healthy before returning', async () => {
    await withTemporaryHome(async (homeDir) => {
      const port = await reserveUnusedPort();
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });

      await mkdir(defaults.configDir, { recursive: true });
      await mkdir(defaults.logDir, { recursive: true });
      await writeFile(join(defaults.configDir, 'server.env'), `PORT=${port}\nHAPPIER_SERVER_HOST=127.0.0.1\n`, 'utf8');

      let server: Server | null = null;
      const delayedStart = setTimeout(async () => {
        server = await startRelayHealthServer({ port, healthPath: defaults.healthPath });
      }, 250);

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && Array.isArray(args) && args[1] === 'start') {
              return { status: 0, stdout: '', stderr: '' };
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      });

      try {
        const { createRelayHostEngine } = await import('./relayHostEngine.js');
        const engine = createRelayHostEngine({
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
          copyLocalDirectoryToRemote: async () => {},
          installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
        });

        await engine.control({
          target: { kind: 'local' },
          channel: 'stable',
          mode: 'user',
          action: 'start',
        });

        expect(server).not.toBeNull();
      } finally {
        clearTimeout(delayedStart);
        await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
      }
    });
  });

  it.each(['linux', 'darwin', 'win32'] as const)('uses current server.env on restart and stopped start of a generic Home on %s', async (platform) => {
    await withTemporaryHome(async (homeDir) => {
      const port = await reserveUnusedPort();
      const defaults = resolveRelayRuntimeDefaults({ platform, mode: 'user', channel: 'stable', homeDir });
      const configPath = join(defaults.configDir, 'server.env');
      const statePath = join(defaults.installRoot, 'self-host-state.json');
      const persistedState = { channel: 'stable', mode: 'user', version: '0.2.0', updatedAt: '2026-01-01T00:00:00Z' };
      const settings: Record<string, string> = { PORT: String(port), HAPPIER_SERVER_HOST: '127.0.0.1' };
      if (platform === 'linux') settings.DATABASE_URL = 'postgresql://example:p%23$word@db.invalid/db?schema=test&application_name=a=b';
      const settingsText = Object.entries(settings).map(([key, value]) => `${key}=${value}\n`).join('');
      const writeSettings = (value: string) => writeFile(configPath,
        `${settingsText}EDITED_SETTING=${value}\n`, { mode: 0o600 });

      Object.defineProperty(process, 'platform', { value: platform });
      if (platform === 'darwin') vi.spyOn(process, 'getuid').mockReturnValue(501);
      vi.doMock('node:os', async () => ({ ...await vi.importActual<typeof import('node:os')>('node:os'), homedir: () => homeDir }));
      vi.doMock('../process/index.js', async () => ({
        ...await vi.importActual<typeof import('../process/index.js')>('../process/index.js'),
        commandExistsOnPath: () => true,
      }));
      if (platform === 'win32') {
        // Use the real renderer and file writes on the Linux worker, with Windows ACLs at the OS boundary.
        vi.doMock('../fs/windowsProtectedAcl.js', async (importOriginal) => ({
          ...await importOriginal<typeof import('../fs/windowsProtectedAcl.js')>(),
          createWindowsProtectedAclBoundary: () => ({ applyAndVerify: async () => {}, verify: async () => {} }),
        }));
      }
      const launched: string[] = [];
      let active = true;
      let launchEnvPath: string;
      vi.doMock('node:child_process', async () => ({
        ...await vi.importActual<typeof import('node:child_process')>('node:child_process'),
        spawnSync: (cmd: string, args: readonly string[] = []) => {
          const success = { status: 0, stdout: '', stderr: '' };
          if (cmd === 'launchctl' && (args[0] === 'list' || args[0] === 'print')) {
            return active ? { ...success, stdout: 'state = running' } : { ...success, status: 113, stderr: 'Could not find specified service' };
          }
          if (cmd === 'systemctl' && args.includes('show')) {
            return { ...success, stdout: `LoadState=loaded\nActiveState=${active ? 'active' : 'inactive'}\nUnitFileState=enabled\n` };
          }
          if (cmd === 'schtasks' && args[0] === '/Query') {
            return { ...success, stdout: `Status: ${active ? 'Running' : 'Ready'}\nScheduled Task State: Enabled\n` };
          }
          if ((cmd === 'systemctl' && args.includes('stop'))
            || (cmd === 'launchctl' && args[0] === 'bootout')
            || (cmd === 'schtasks' && args[0] === '/End')
            || (cmd === 'powershell.exe' && args.some((arg) => arg.includes('Stop-ScheduledTask')))) {
            active = false;
          }
          if ((cmd === 'systemctl' && (args.includes('restart') || (!active && args.includes('start'))))
            || (cmd === 'launchctl' && args[0] === 'kickstart')
            || (cmd === 'schtasks' && !active && args[0] === '/Run')) {
            active = true;
            launched.push(readFileSync(launchEnvPath, 'utf8'));
          }
          return success;
        },
      }));

      const { buildServiceDefinition, resolveServiceBackend } = await import('../service/index.js');
      const definitionFor = (env: Record<string, string>) => buildServiceDefinition({
        backend: resolveServiceBackend({ platform, mode: 'user' }),
        homeDir,
        spec: {
          label: defaults.serviceName,
          description: `Happier Relay Runtime (${defaults.serviceName})`,
          programArgs: [join(defaults.installRoot, 'bin', platform === 'win32' ? 'happier-server.exe' : 'happier-server')],
          workingDirectory: defaults.installRoot,
          env,
          protectEnv: true,
          stdoutPath: join(defaults.logDir, 'server.out.log'),
          stderrPath: join(defaults.logDir, 'server.err.log'),
        },
      });
      const installed = definitionFor({ ...settings, REMOVED_SETTING: 'old', HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: 'old-receipt' });
      launchEnvPath = installed.environmentFile?.path ?? installed.path;
      const rendered = (value: string) => {
        const definition = definitionFor({
          ...settings,
          EDITED_SETTING: value,
          HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: 'personal-home-update-record-v1',
        });
        return definition.environmentFile?.contents ?? definition.contents;
      };
      await mkdir(dirname(installed.path), { recursive: true });
      await writeFile(installed.path, installed.contents, { mode: installed.mode });
      if (installed.environmentFile) await writeFile(launchEnvPath, installed.environmentFile.contents, { mode: 0o600 });
      await mkdir(defaults.configDir, { recursive: true });
      await mkdir(defaults.logDir, { recursive: true });
      await mkdir(defaults.installRoot, { recursive: true });
      await writeFile(statePath, JSON.stringify({ ...persistedState, purpose: { kind: 'generic' } }));

      const health = await startRelayHealthServer({ port, healthPath: defaults.healthPath });
      try {
        const { createRelayHostEngine } = await import('./relayHostEngine.js');
        const engine = createRelayHostEngine({
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
          copyLocalDirectoryToRemote: async () => {},
          installRemoteComponent: async () => ({ binaryPath: '', versionId: '' }),
        });
        const request = { target: { kind: 'local' }, channel: 'stable', mode: 'user' } as const;
        await writeSettings(String.raw` "new # $ % a\b=c"`);
        await engine.control({ ...request, action: 'restart' });
        expect(launched.at(-1)).toBe(rendered(String.raw` "new # $ % a\b=c"`));

        await writeSettings('next-start');
        await engine.control({ ...request, action: 'start' });
        expect(launched).toHaveLength(1);
        await engine.control({ ...request, action: 'stop' });
        await engine.control({ ...request, action: 'start' });
        expect(launched.at(-1)).toBe(rendered('next-start'));

        await writeFile(statePath, JSON.stringify(persistedState));
        await writeSettings('legacy-edit');
        await engine.control({ ...request, action: 'restart' });
        expect(launched.at(-1)).toBe(rendered('legacy-edit'));
      } finally {
        vi.doUnmock('node:child_process');
        vi.doUnmock('node:os');
        vi.doUnmock('../fs/windowsProtectedAcl.js');
        vi.doUnmock('../process/index.js');
        await new Promise<void>((resolve) => health.close(() => resolve()));
      }
    });
  });

  it('waits for local restart to become healthy before returning', async () => {
    await withTemporaryHome(async (homeDir) => {
      const port = await reserveUnusedPort();
      const defaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'stable',
        homeDir,
      });

      await mkdir(defaults.configDir, { recursive: true });
      await mkdir(defaults.logDir, { recursive: true });
      await writeFile(join(defaults.configDir, 'server.env'), `PORT=${port}\nHAPPIER_SERVER_HOST=127.0.0.1\n`, 'utf8');

      let server: Server | null = null;
      const delayedStart = setTimeout(async () => {
        server = await startRelayHealthServer({ port, healthPath: defaults.healthPath });
      }, 250);

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && Array.isArray(args) && args[1] === 'restart') {
              return { status: 0, stdout: '', stderr: '' };
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      });

      try {
        const { createRelayHostEngine } = await import('./relayHostEngine.js');
        const engine = createRelayHostEngine({
          resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
          runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
          copyLocalDirectoryToRemote: async () => {},
          installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
        });

        await engine.control({
          target: { kind: 'local' },
          channel: 'stable',
          mode: 'user',
          action: 'restart',
        });

        expect(server).not.toBeNull();
      } finally {
        clearTimeout(delayedStart);
        await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
      }
    });
  });

  it('installs beside an active relay lane without requesting its health', async () => {
    await withTemporaryHome(async (homeDir) => {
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

      const stablePort = await reserveUnusedPort();
      await mkdir(stableDefaults.configDir, { recursive: true });
      await mkdir(stableDefaults.installRoot, { recursive: true });
      await writeFile(join(stableDefaults.configDir, 'server.env'), `PORT=${stablePort}\nHAPPIER_SERVER_HOST=127.0.0.1\n`, 'utf8');
      await writeFile(join(stableDefaults.installRoot, 'self-host-state.json'), JSON.stringify({ version: '0.1.2' }), 'utf8');

      await mkdir(previewDefaults.installRoot, { recursive: true });
      const previewBinaryPath = join(previewDefaults.installRoot, 'happier-server');
      await writeFile(previewBinaryPath, '#!/usr/bin/env bash\n', 'utf8');

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });

      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && args?.includes('show') && args.includes(`${stableDefaults.serviceName}.service`)) {
              return { status: 0, stdout: 'ActiveState=active\nSubState=running\nUnitFileState=enabled\nLoadState=loaded\n', stderr: '' };
            }
            return { status: 0, stdout: 'LoadState=not-found\n', stderr: '' };
          },
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        localInstallPolicy: {
          runServiceCommands: false,
          skipHealthCheck: true,
        },
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      const server = await startRelayHealthServer({ port: stablePort, healthPath: stableDefaults.healthPath });
      const healthRequest = vi.fn();
      server.on('request', healthRequest);
      try {
        const result = await engine.installOrUpdate({
          target: { kind: 'local' },
          channel: 'preview',
          mode: 'user',
          selfHostRelayBinaryOverride: previewBinaryPath,
        });

        expect(result.relayUrl).not.toBe(`http://127.0.0.1:${stablePort}`);
        expect(healthRequest).not.toHaveBeenCalled();
      } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    });
  });

  it('fails closed when an active legacy unsuffixed unit with a custom root owns the requested local base URL', async () => {
    await withTemporaryHome(async (homeDir) => {
      const port = await reserveUnusedPort();
      const previewDefaults = resolveRelayRuntimeDefaults({
        platform: 'linux',
        mode: 'user',
        channel: 'preview',
        homeDir,
      });
      const legacyInstallRoot = join(homeDir, '.happier', 'l1', 'self-host');
      const unitDir = join(homeDir, '.config', 'systemd', 'user');

      await mkdir(previewDefaults.installRoot, { recursive: true });
      await mkdir(unitDir, { recursive: true });
      await writeFile(
        join(unitDir, 'happier-server.service'),
        [
          '[Unit]',
          'Description=Happier Self-Host (happier-server)',
          '[Service]',
          `WorkingDirectory=${legacyInstallRoot}`,
          `Environment=PORT=${port}`,
          'Environment=HAPPIER_SERVER_HOST=127.0.0.1',
          `ExecStart=${legacyInstallRoot}/bin/happier-server`,
          '',
        ].join('\n'),
        'utf8',
      );

      const previewBinaryPath = join(previewDefaults.installRoot, 'happier-server');
      await writeFile(previewBinaryPath, '#!/usr/bin/env bash\n', 'utf8');

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && Array.isArray(args) && args.includes('show')) {
              const unitArg = args.find((entry) => typeof entry === 'string' && entry.endsWith('.service')) ?? '';
              if (unitArg === 'happier-server.service') {
                return {
                  status: 0,
                  stdout: 'ActiveState=active\nSubState=running\nUnitFileState=enabled\nLoadState=loaded\n',
                  stderr: '',
                };
              }
              return { status: 1, stdout: 'LoadState=not-found\n', stderr: '' };
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        localInstallPolicy: {
          runServiceCommands: false,
          skipHealthCheck: true,
        },
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await expect(engine.installOrUpdate({
        target: { kind: 'local' },
        channel: 'preview',
        mode: 'user',
        selfHostRelayBinaryOverride: previewBinaryPath,
        env: { PORT: String(port), HAPPIER_SERVER_HOST: '127.0.0.1' },
      })).rejects.toThrow(/legacy.*happier-server/i);
    });
  });

  it('migrates legacy unsuffixed self-host installs when their state already records the preview lane', async () => {
    await withTemporaryHome(async (homeDir) => {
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

      await mkdir(stableDefaults.configDir, { recursive: true });
      await writeFile(join(stableDefaults.configDir, 'server.env'), 'PORT=3005\nHAPPIER_SERVER_HOST=127.0.0.1\n', 'utf8');
      await mkdir(stableDefaults.installRoot, { recursive: true });
      await writeFile(
        join(stableDefaults.installRoot, 'self-host-state.json'),
        JSON.stringify({ channel: 'preview', mode: 'user', version: '0.1.0-preview.legacy' }),
        'utf8',
      );

      const payloadDir = join(homeDir, 'payload-preview');
      await mkdir(payloadDir, { recursive: true });
      const previewBinaryPath = join(payloadDir, 'happier-server');
      await writeFile(previewBinaryPath, '#!/usr/bin/env bash\n', 'utf8');

      Object.defineProperty(process, 'platform', { value: 'linux' });
      vi.doMock('node:os', async () => {
        const actual = await vi.importActual<typeof import('node:os')>('node:os');
        return {
          ...actual,
          homedir: () => homeDir,
        };
      });
      vi.doMock('node:child_process', async () => {
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        return {
          ...actual,
          spawnSync: (cmd: string, args?: readonly string[]) => {
            if (cmd === 'systemctl' && Array.isArray(args) && args.includes('show')) {
              const unitArg = args.find((entry) => typeof entry === 'string' && entry.endsWith('.service')) ?? '';
              if (unitArg === 'happier-server.service') {
                return { status: 0, stdout: 'ActiveState=active\nSubState=running\nUnitFileState=enabled\nLoadState=loaded\n', stderr: '' };
              }
              return { status: 1, stdout: 'LoadState=not-found\n', stderr: '' };
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      });

      const { createRelayHostEngine } = await import('./relayHostEngine.js');
      const engine = createRelayHostEngine({
        localInstallPolicy: {
          runServiceCommands: false,
          skipHealthCheck: true,
        },
        resolveRemoteReleaseTarget: async () => ({ os: 'linux', arch: 'x64' }),
        runRemoteText: async () => ({ status: 0, stdout: '', stderr: '' }),
        copyLocalDirectoryToRemote: async () => {},
        installRemoteComponent: async () => ({ binaryPath: '$HOME/.happier/happier-server/current/happier-server', versionId: 'publicdev-1' }),
      });

      await expect(engine.installOrUpdate({
        target: { kind: 'local' },
        channel: 'preview',
        mode: 'user',
        selfHostRelayBinaryOverride: previewBinaryPath,
      })).resolves.toBeDefined();

      // Migration success signal: the legacy state file was moved under the requested lane's install root.
      // (Non-canonical root files may be pruned by install routines.)
      expect(existsSync(join(previewDefaults.installRoot, 'self-host-state.json'))).toBe(true);
      expect(existsSync(join(stableDefaults.installRoot, 'self-host-state.json'))).toBe(false);
    });
  });
});
