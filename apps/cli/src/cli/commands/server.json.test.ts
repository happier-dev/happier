import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import http from 'node:http';
import https from 'node:https';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { renderSystemdServiceUnit } from '@happier-dev/cli-common/service';

import { reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { handleServerCommand } from './server';

describe('happier server --json', () => {
  let home = '';
  let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);

  beforeEach(async () => {
    envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    home = await createTempDir('happier-server-json-');
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
  });

  afterEach(async () => {
    envScope.restore();
    reloadConfiguration();
    if (home) {
      await removeTempDir(home);
    }
  });

  // RV-11: two profiles may share one endpoint (a Home recreated at the same URL); the recorded
  // Home identity is what lets a caller tell them apart.
  it('lists the Home identity recorded for each profile', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      const { adoptServerProfileHomeConnectionDescriptor } = await import('@/server/serverProfiles');
      const home = await addServerProfile({ name: 'Home', serverUrl: 'https://home.example.test', webappUrl: 'https://home.example.test', use: false });
      await adoptServerProfileHomeConnectionDescriptor({
        descriptor: {
          v: 1,
          homeServerIdentityId: 'srv_home_new',
          canonicalServerUrl: 'https://home.example.test',
          revision: 1,
          endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
        },
        expectedProfileId: home.id,
        observation: 'exact',
      });
      const plain = await addServerProfile({ name: 'Plain', serverUrl: 'https://plain.example.test', webappUrl: 'https://plain.example.test', use: false });

      await handleServerCommand(['list', '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed).toMatchObject({ v: 1, ok: true, kind: 'server_list' });
      expect(parsed.data?.activeServerId).toBeNull();
      expect(process.exitCode).toBe(0);
      const byId = new Map((parsed.data.profiles as Array<Record<string, unknown>>).map((entry) => [entry.id, entry]));
      expect(byId.get(home.id)?.homeServerIdentityId).toBe('srv_home_new');
      expect(byId.get(plain.id)).not.toHaveProperty('homeServerIdentityId');
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('does not crash when a stored serverUrl is not a valid URL', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await addServerProfile({ name: 'A', serverUrl: 'https://a.example.test', webappUrl: 'https://a.example.test', use: true });
      const invalidUrl = 'not a url';
      const invalid = await addServerProfile({ name: 'Broken', serverUrl: invalidUrl, webappUrl: 'https://broken.example.test', use: false });

      await handleServerCommand(['list', '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      const list = Array.isArray(parsed.data?.profiles) ? parsed.data.profiles : [];
      const found = list.find((p: any) => p?.id === invalid.id);
      expect(found).toBeTruthy();
      expect(found.serverUrl).toBe(invalidUrl);
      expect(found.comparableKey).toBe(invalidUrl);
      expect(process.exitCode).toBe(0);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it.each(['https://a.example.test', 'https://a.example.test/home-a'])('prints a server_current JSON envelope for %s', async (serverUrl) => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await addServerProfile({ name: 'A', serverUrl, webappUrl: 'https://a.example.test', use: true });

      await handleServerCommand(['current', '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_current');
      expect(parsed.data?.active?.serverUrl).toBe(serverUrl);
      expect(parsed.data?.active?.comparableKey).toBe(serverUrl);
      expect(process.exitCode).toBe(0);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('prints a server_add JSON envelope', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await handleServerCommand([
        'add',
        '--name',
        'Company',
        '--server-url',
        'https://api.company.example',
        '--webapp-url',
        'https://app.company.example',
        '--use',
        '--yes',
        '--json',
      ]);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_add');
      expect(parsed.data?.created?.serverUrl).toBe('https://api.company.example');
      expect(parsed.data?.active?.serverUrl).toBe('https://api.company.example');
      expect(parsed.data?.used).toBe(true);
      expect(process.exitCode).toBe(0);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('prints a server_use JSON envelope', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await addServerProfile({ name: 'A', serverUrl: 'https://a.example.test', webappUrl: 'https://a.example.test', use: true });
      const createdB = await addServerProfile({ name: 'B', serverUrl: 'https://b.example.test', webappUrl: 'https://b.example.test', use: false });

      await handleServerCommand(['use', createdB.id, '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_use');
      expect(parsed.data?.active?.serverUrl).toBe('https://b.example.test');
      expect(process.exitCode).toBe(0);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('prints a server_remove JSON envelope', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await addServerProfile({ name: 'A', serverUrl: 'https://a.example.test', webappUrl: 'https://a.example.test', use: true });
      const createdB = await addServerProfile({ name: 'B', serverUrl: 'https://b.example.test', webappUrl: 'https://b.example.test', use: false });

      await handleServerCommand(['remove', createdB.id, '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_remove');
      expect(parsed.data?.removed?.serverUrl).toBe('https://b.example.test');
      expect(typeof parsed.data?.active?.serverUrl).toBe('string');
      expect(process.exitCode).toBe(0);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it.skipIf(process.platform !== 'linux')('reports background service follow-up when the default Home changes', async () => {
    const overrides = {
      HOME: home,
      HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_CHANNEL: 'stable',
      HAPPIER_DAEMON_SERVICE_PLATFORM: 'linux',
      HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: home,
      HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: home,
      HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
    };
    const env = createEnvKeyScope(Object.keys(overrides));
    const output = captureConsoleLogAndMuteStdout();
    const previousExitCode = process.exitCode;
    try {
      env.patch(overrides);
      reloadConfiguration();
      const cloud = await addServerProfile({ name: 'Cloud', serverUrl: 'https://api.happier.dev', webappUrl: 'https://app.happier.dev', use: true });
      expect(cloud.id).toBe('cloud');
      const other = await addServerProfile({ name: 'Other', serverUrl: 'https://other.example.test', webappUrl: 'https://other.example.test', use: false });
      reloadConfiguration();
      const { resolveDaemonServiceCliRuntimeFromEnv, resolveDaemonServicePaths } = await import('@/daemon/service/cli');
      const runtime = resolveDaemonServiceCliRuntimeFromEnv({ processEnv: process.env });
      const { installedPath } = resolveDaemonServicePaths(runtime);
      await mkdir(dirname(installedPath), { recursive: true });
      await writeFile(installedPath, renderSystemdServiceUnit({
        description: 'Happier daemon',
        execStart: ['/usr/local/bin/happier', 'daemon', 'start-sync'],
        env: {
          HAPPIER_HOME_DIR: home,
          HAPPIER_DAEMON_SERVICE_HAPPIER_HOME_DIR: home,
          HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service',
          HAPPIER_SERVER_URL: runtime.serverUrl,
          HAPPIER_PUBLIC_SERVER_URL: runtime.publicServerUrl,
          HAPPIER_ACTIVE_SERVER_ID: cloud.id,
          HAPPIER_PUBLIC_RELEASE_CHANNEL: 'stable',
          HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
        },
        wantedBy: 'default.target',
      }));
      const run = async (...args: string[]) => {
        output.logs.length = 0;
        await handleServerCommand([...args, '--json', '--yes']);
        return JSON.parse(output.logs.join('\n').trim());
      };

      expect(await run('use', other.id)).toMatchObject({ data: { backgroundService: { commands: [expect.any(String)] } } });
      expect((await run('use', other.id)).data).not.toHaveProperty('backgroundService');
      expect(await run('remove', other.id)).toMatchObject({ data: { active: { id: cloud.id }, backgroundService: { commands: [expect.any(String)] } } });
      const added = await run('add', '--name', 'Added', '--server-url', 'https://added.example.test', '--use');
      expect(added).toMatchObject({ data: { used: true, backgroundService: { commands: [expect.any(String)] } } });
      const inactive = await addServerProfile({ name: 'Inactive', serverUrl: 'https://inactive.example.test', webappUrl: 'https://inactive.example.test', use: false });
      expect((await run('remove', inactive.id)).data).not.toHaveProperty('backgroundService');
    } finally {
      output.restore();
      env.restore();
      reloadConfiguration();
      process.exitCode = previousExitCode;
    }
  });

  it('says where the sign-in of a removed Home can still be ended', async () => {
    const output = captureConsoleLogAndMuteStdout();
    try {
      const added = await addServerProfile({ name: 'B', serverUrl: 'https://b.example.test', webappUrl: 'https://b.example.test', use: false });
      await writeCredentialsTokenOnlyForServerId(added.id, { token: 'removed-home-token' });

      await handleServerCommand(['remove', added.id]);

      const text = output.logs.join('\n');
      // The entry is gone, so nothing that needs it can be advised any more.
      expect(text).not.toContain('before removing');
      expect(text).toContain('Settings → Account → Devices');
      expect(text).not.toMatch(/relay/iu);
    } finally {
      output.restore();
    }
  });

  it('saves a relay profile without selecting it when --no-use is passed', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      const existing = await addServerProfile({
        name: 'Mine',
        serverUrl: 'https://mine.example.test',
        webappUrl: 'https://mine.example.test',
        use: true,
      });

      await handleServerCommand([
        'set',
        '--server-url',
        'https://home.example.test',
        '--webapp-url',
        'https://home.example.test',
        '--no-use',
        '--json',
      ]);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_set');
      expect(parsed.data?.used).toBe(false);
      expect(parsed.data?.profile?.serverUrl).toBe('https://home.example.test');
      expect(parsed.data?.active?.id).toBe(existing.id);

      output.logs.length = 0;
      await handleServerCommand(['current', '--json']);
      const current = JSON.parse(output.logs.join('\n').trim());
      expect(current.data?.active?.id).toBe(existing.id);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('reports the selected profile as both profile and active on the default set path', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await handleServerCommand([
        'set',
        '--server-url',
        'https://s2.example.test',
        '--webapp-url',
        'https://s2.example.test',
        '--json',
      ]);
      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.data?.used).toBe(true);
      expect(parsed.data?.profile?.id).toBe(parsed.data?.active?.id);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('derives webappUrl from the new serverUrl when --webapp-url is omitted', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    try {
      await addServerProfile({
        name: 'Old',
        serverUrl: 'https://old.example.test',
        webappUrl: 'https://old-webapp.example.test',
        use: true,
      });

      await handleServerCommand([
        'set',
        '--server-url',
        'https://s.example.test',
        '--json',
      ]);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_set');
      expect(parsed.data?.active?.serverUrl).toBe('https://s.example.test');
      expect(parsed.data?.active?.webappUrl).toBe('https://s.example.test');
      expect(process.exitCode).toBe(0);
    } finally {
      output.restore();
      process.exitCode = prevExitCode;
    }
  });

  it('prints a server_test JSON envelope (ok=true)', async () => {
    const output = captureConsoleLogAndMuteStdout();
    let server: Server | null = null;

    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? ''})`);
    }) as any);
    try {
      server = createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/health') {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ status: 'ok', service: 'happier-server' }));
          return;
        }
        res.statusCode = 404;
        res.end();
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Failed to resolve test server address');
      const url = `http://127.0.0.1:${address.port}`;

      await addServerProfile({ name: 'Local', serverUrl: url, webappUrl: url, use: true });

      await handleServerCommand(['test', '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_test');
      expect(parsed.data?.ok).toBe(true);
      expect(parsed.data?.version).toBeNull();
      expect(process.exitCode).toBe(0);
    } finally {
      exitSpy.mockRestore();
      output.restore();
      if (server) {
        await new Promise<void>((resolve, reject) => server!.close((e) => (e ? reject(e) : resolve())));
      }
      process.exitCode = prevExitCode;
    }
  });

  it('prints a server_test JSON envelope (ok=false)', async () => {
    const output = captureConsoleLogAndMuteStdout();
    let server: Server | null = null;

    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? ''})`);
    }) as any);
    try {
      server = createServer((req, res) => {
        if (req.method === 'GET' && req.url === '/health') {
          res.statusCode = 500;
          res.setHeader('content-type', 'text/plain');
          res.end('nope');
          return;
        }
        res.statusCode = 404;
        res.end();
      });
      await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Failed to resolve test server address');
      const url = `http://127.0.0.1:${address.port}`;

      await addServerProfile({ name: 'Local', serverUrl: url, webappUrl: url, use: true });

      await handleServerCommand(['test', '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('server_test');
      expect(parsed.data?.ok).toBe(false);
      expect(parsed.data?.status).toBe(500);
      expect(process.exitCode).toBe(1);
    } finally {
      exitSpy.mockRestore();
      output.restore();
      if (server) {
        await new Promise<void>((resolve, reject) => server!.close((e) => (e ? reject(e) : resolve())));
      }
      process.exitCode = prevExitCode;
    }
  });

  it('reports an interrupted response body in server test JSON', async () => {
    const output = captureConsoleLogAndMuteStdout();
    const previousExitCode = process.exitCode;
    const fixture = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': 100 });
      response.write('{"status":', () => response.destroy());
    });
    const transport = vi.spyOn(https, 'request').mockImplementation((options, callback) => {
      const address = fixture.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP fixture');
      const onResponse: unknown = callback;
      if (typeof onResponse !== 'function' || typeof options !== 'object') throw new Error('Expected HTTP request options');
      // Use a real Node HTTP response stream for the HTTPS request boundary.
      const path = 'path' in options && typeof options.path === 'string' ? options.path : undefined;
      return http.request({ hostname: '127.0.0.1', port: address.port, path }, response => onResponse(response));
    });
    try {
      await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
      const url = 'https://relay.example.test';
      await addServerProfile({ name: 'Local', serverUrl: url, webappUrl: url, use: true });

      await handleServerCommand(['test', '--json']);

      expect(JSON.parse(output.logs.join('\n').trim())).toMatchObject({
        kind: 'server_test',
        data: { ok: false, status: null, url: `${url}/health` },
      });
      expect(process.exitCode).toBe(1);
    } finally {
      transport.mockRestore();
      output.restore();
      process.exitCode = previousExitCode;
      await new Promise<void>((resolve, reject) => fixture.close(error => error ? reject(error) : resolve()));
    }
  });

  it('prints a server_add error envelope on invalid arguments in --json mode', async () => {
    const output = captureConsoleLogAndMuteStdout();

    const prevExitCode = process.exitCode;
    process.exitCode = undefined;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code ?? ''})`);
    }) as any);

    try {
      await handleServerCommand(['add', '--json']);

      const parsed = JSON.parse(output.logs.join('\n').trim());
      expect(parsed.v).toBe(1);
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('server_add');
      expect(parsed.error?.code).toBe('invalid_arguments');
      expect(process.exitCode).toBe(1);
    } finally {
      exitSpy.mockRestore();
      output.restore();
      process.exitCode = prevExitCode;
    }
  });
});
