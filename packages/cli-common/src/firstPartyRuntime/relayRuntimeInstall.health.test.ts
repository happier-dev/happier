import { EventEmitter } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { provisionRelayHostServiceCommands } from '../relayHost/relayHostServiceCommands.fixture.js';
import { resolveServiceDefinitionPath } from '../service/index.js';
import { resolveRelayRuntimeDefaults } from './relayRuntime.js';
import { installOrUpdateRelayRuntimeLocal } from './relayRuntimeInstall.js';
import { parseEnvText } from './selfHostServerEnv.js';

const { spawnSync, createConnection } = vi.hoisted(() => ({
  spawnSync: vi.fn(),
  createConnection: vi.fn(),
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync,
}));
vi.mock('node:net', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:net')>(),
  createConnection,
}));

describe('installOrUpdateRelayRuntimeLocal health verification', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it.each([
    { phase: 'activation', host: '::1', urlHost: '[::1]', port: 4123 },
    { phase: 'activation', host: '127.0.0.1', urlHost: '127.0.0.1', port: 80 },
    { phase: 'activation', host: '127.0.0.1', urlHost: '127.0.0.1', port: 4123 },
    { phase: 'rollback', host: '::1', urlHost: '[::1]', port: 4123 },
    { phase: 'rollback', host: '127.0.0.1', urlHost: '127.0.0.1', port: 80 },
  ])('verifies $host port $port during $phase', async ({ phase, host, urlHost, port }) => {
    const homeDir = await mkdtemp(join(tmpdir(), 'relay-install-health-'));
    try {
      const options = { platform: 'linux', channel: 'stable', mode: 'user', homeDir } as const;
      const defaults = resolveRelayRuntimeDefaults(options);
      const servicePath = resolveServiceDefinitionPath({ ...options, label: defaults.serviceName });
      const statePath = join(defaults.installRoot, 'self-host-state.json');
      const candidateBinary = join(homeDir, 'payload', 'happier-server');
      const installedBinary = join(defaults.installRoot, 'bin', 'happier-server');
      const serverEnv = { HAPPIER_SERVER_HOST: host, PORT: String(port) };
      await mkdir(dirname(candidateBinary), { recursive: true });
      await writeFile(candidateBinary, '#!/bin/sh\n# candidate\n', { mode: 0o755 });
      vi.stubEnv('PATH', await provisionRelayHostServiceCommands(homeDir));
      vi.stubEnv('HAPPIER_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS', '100');

      if (phase === 'rollback') {
        await mkdir(dirname(installedBinary), { recursive: true });
        await mkdir(defaults.configDir, { recursive: true });
        await mkdir(dirname(servicePath), { recursive: true });
        await writeFile(installedBinary, '#!/bin/sh\n# previous\n', { mode: 0o755 });
        await writeFile(statePath, JSON.stringify({ version: '1.0.0' }));
        await writeFile(join(defaults.configDir, 'server.env'), `HAPPIER_SERVER_HOST=${host}\nPORT=${port}\n`);
        await writeFile(servicePath, '[Service]\n');
      }

      let candidateRestarted = false;
      spawnSync.mockImplementation((cmd: string, args: readonly string[]) => {
        expect(cmd).toBe('systemctl');
        if (args.includes('restart')) {
          if (phase === 'rollback' && !candidateRestarted) {
            candidateRestarted = true;
            return { status: 1, stdout: '', stderr: 'candidate could not start' };
          }
          if (phase === 'activation') {
            const env = parseEnvText(readFileSync(servicePath.replace(/\.service$/u, '.env'), 'utf8'));
            // The service manager gives the child the values without the EnvironmentFile quotes.
            const receiptPath = env.HAPPIER_SERVER_STARTUP_RECEIPT_PATH.slice(1, -1);
            const nonce = env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE.slice(1, -1);
            writeFileSync(receiptPath, JSON.stringify({ nonce, pid: process.pid, host, port }));
          }
        }
        return { status: 0, stdout: '', stderr: '' };
      });
      createConnection.mockImplementation((address: { host: string; port: number }) => {
        const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() {} });
        queueMicrotask(() => {
          if (address.host === host && address.port === port) socket.emit('connect');
          else socket.emit('error', new Error(`No listener at ${address.host} port ${address.port}`));
        });
        return socket;
      });
      const fetchHealth = vi.fn(async () => new Response(JSON.stringify({ status: 'ok' })));
      vi.stubGlobal('fetch', fetchHealth);

      const install = installOrUpdateRelayRuntimeLocal({
        ...options,
        serverBinaryPath: candidateBinary,
        version: '2.0.0',
        runServiceCommands: true,
        env: phase === 'activation' ? serverEnv : { HAPPIER_SERVER_HOST: '127.0.0.1', PORT: '4011' },
      });

      if (phase === 'activation') {
        await expect(install).resolves.toMatchObject({ baseUrl: `http://${urlHost}:${port}` });
        await expect(readFile(statePath, 'utf8')).resolves.toContain('"2.0.0"');
      } else {
        await expect(install).rejects.toMatchObject({
          message: expect.stringMatching(/^\[service\].*candidate could not start/su),
        });
        await expect(readFile(installedBinary, 'utf8')).resolves.toContain('# previous');
        await expect(readFile(statePath, 'utf8')).resolves.toContain('"1.0.0"');
      }
      expect(fetchHealth).toHaveBeenCalledWith(`http://${urlHost}:${port}/health`, expect.anything());
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });
});
