import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

import packageJson from '../../package.json' with { type: 'json' };
import { materializeSamplePluginFixture, SAMPLE_PLUGIN_ID } from '@/plugins/testkit/samplePackage';
import { resolveCliTsxTsconfigPath } from '@/utils/spawnHappyCLI';
import { PLUGIN_CHANGE_REQUEST_PATH } from '@/plugins/daemon/controlRoutePaths';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';
import { spawnTestProcess } from '@/testkit/process/spawn';

const cliEntry = new URL('../index.ts', import.meta.url).href;
const sourceLoader = fileURLToPath(new URL('../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
const runFile = promisify(execFile);
// Each case starts the CLI from source: up to 80 s on a busy worker. The limits only stop a hang.
const CASE_TIMEOUT_MS = 330_000;

async function snapshotFolder(folder: string): Promise<unknown> {
  const entries = await readdir(folder, { withFileTypes: true });
  return await Promise.all(entries.sort((a, b) => a.name.localeCompare(b.name)).map(async entry => {
    const path = join(folder, entry.name);
    const { mode, mtimeMs } = await stat(path);
    return [entry.name, mode, mtimeMs, entry.isDirectory()
      ? await snapshotFolder(path) : createHash('sha256').update(await readFile(path)).digest('hex')];
  }));
}

async function writeState(home: string, scope: string, state: Readonly<Record<string, unknown>>) {
  const path = join(home, 'servers', scope, 'daemon.state.json');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path + '.lock', String(state.pid));
  await writeFile(path, JSON.stringify({ startedAt: Date.now(), startupSource: 'manual', ...state }));
}

async function writeHomeSignIn(home: string, id: string, port: number) {
  const accountId = `${id}-account`;
  const token = `e30.${Buffer.from(JSON.stringify({
    sub: accountId, session: `${accountId}-terminal`, tokenEpoch: 1,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
  })).toString('base64url')}.fixture`;
  const profileDir = join(home, 'servers', id);
  await mkdir(profileDir, { recursive: true });
  await writeFile(join(profileDir, 'access.key'), JSON.stringify({ token, encryption: null }), { mode: 0o600 });
  await writeFile(join(home, 'settings.json'), JSON.stringify({
    schemaVersion: 6, activeServerId: id,
    ...(id === 'old-home' ? { machineIdByServerId: { [id]: 'old-machine' } } : {}),
    servers: { [id]: {
      id, name: id, serverUrl: id === 'old-home' ? `https://${id}.example.test` : `http://127.0.0.1:${port}`,
      localServerUrl: `http://127.0.0.1:${port}`,
      webappUrl: `https://${id}-web.example.test`,
    } },
  }));
}

function homeResponses(id: string): Readonly<Record<string, unknown>> {
  return {
    '/v1/account/encryption': { mode: 'plain', updatedAt: 0 },
    '/v1/account/encryption/currentness': createAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }),
    '/v1/account/profile': { id: `${id}-account` },
    '/v1/features': { features: {}, capabilities: { serverIdentity: { serverIdentityId: id } } },
    '/v2/account/settings': { content: { t: 'plain', v: {} }, version: 1 },
    '/v2/changes': { changes: [], nextCursor: 0 },
  };
}

function answerHomeRequest(response: ServerResponse, payload: unknown) {
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
}

function sessionEnvironment(home: string, folder: string, ring: 'stable' | 'alpha', id: string, port: number): NodeJS.ProcessEnv {
  const application = `http://127.0.0.1:${port}`;
  // cli-v0.2.29: daemon/service/plan.ts, daemon/spawn/buildSpawnChildProcessEnv.ts,
  // utils/env/resolveHappierRuntimeContextEnv.ts, agent/runtime/session/currentSessionIdEnv.ts.
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    HAPPIER_HOME_DIR: folder,
    HAPPIER_PUBLIC_RELEASE_CHANNEL: ring,
    HAPPIER_SERVER_URL: application,
    HAPPIER_LOCAL_SERVER_URL: application,
    ...(ring === 'stable' ? { HAPPIER_PUBLIC_SERVER_URL: `https://${id}.example.test` } : {}),
    HAPPIER_WEBAPP_URL: `https://${id}-web.example.test`,
    HAPPIER_ACTIVE_SERVER_ID: id,
    HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: id,
    HAPPIER_SESSION_ID: `${id}-session`,
    NODE_ENV: 'test',
  };
}

async function withAlphaFixture(run: (fixture: {
  home: string; folder: string; port: number; install: (env: NodeJS.ProcessEnv) => Promise<void>;
}) => Promise<void>) {
  await withTempDir('happier-alpha-session-', async home => {
    const folder = join(home, '.happier-alpha');
    const entry = join(home, 'payload', 'index.mjs');
    await mkdir(dirname(entry));
    await writeFile(join(dirname(entry), 'public-release-ring.id'), 'alpha\n');
    await writeFile(entry, `await import(${JSON.stringify(cliEntry)});\n`);
    const pluginPath = join(home, 'local-plugin');
    await materializeSamplePluginFixture(pluginPath);
    const requests: unknown[] = [];
    const homeApi = homeResponses('alpha-home');
    const received: string[] = [];
    const control = createServer((req, res) => {
      received.push(req.url ?? '');
      const payload = homeApi[(req.url ?? '').split('?')[0]!];
      if (req.method === 'GET' && payload !== undefined) {
        answerHomeRequest(res, payload);
        return;
      }
      if (req.headers['x-happier-daemon-token'] !== 'alpha-control') {
        res.writeHead(401).end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      if (req.url === '/ping') {
        res.end('{"status":"ok"}');
      } else if (req.url === PLUGIN_CHANGE_REQUEST_PATH) {
        let body = '';
        req.on('data', chunk => { body += String(chunk); });
        req.on('end', () => {
          requests.push(JSON.parse(body));
          res.end(JSON.stringify({
            kind: 'committed', pluginId: SAMPLE_PLUGIN_ID, desiredGeneration: null,
            appliedGeneration: null, pendingSurfaces: [],
          }));
        });
      } else {
        res.writeHead(404).end('{}');
      }
    });
    try {
      control.listen(0, '127.0.0.1');
      await once(control, 'listening');
      const port = (control.address() as AddressInfo).port;
      await writeState(folder, 'alpha-home', {
        pid: process.pid, httpPort: port, controlToken: 'alpha-control',
        startedWithCliVersion: packageJson.version, startedWithPublicReleaseChannel: 'alpha', machineControlReady: true,
      });
      await writeHomeSignIn(folder, 'alpha-home', port);
      await run({ home, folder, port, install: async env => {
        let output = '';
        let diagnostics = '';
        try {
          ({ stdout: output } = await runFile(process.execPath, [
            '--conditions=happier-source', '--import', sourceLoader, entry,
            'plugins', 'install', pluginPath, '--json',
          ], { env: { ...env, TSX_TSCONFIG_PATH: resolveCliTsxTsconfigPath() }, timeout: 300_000 }));
        } catch (error) {
          if (!error || typeof error !== 'object' || !('stdout' in error) || !('stderr' in error)) throw error;
          output = String(error.stdout);
          diagnostics = String(error.stderr).slice(-2000);
        }
        expect.soft(output, JSON.stringify({ received, diagnostics })).toContain(SAMPLE_PLUGIN_ID);
        expect.soft(requests).toContainEqual(expect.objectContaining({ kind: 'installPath', locator: await realpath(pluginPath) }));
      } });
    } finally {
      control.close();
      control.closeAllConnections();
    }
  });
}

it('an alpha started inside a 0.2 Session leaves the 0.2 service running', async () => {
  await withAlphaFixture(async ({ home, install }) => {
    const folder = join(home, '.happier');
    const requestLog = join(home, 'old-daemon-requests');
    await writeFile(requestLog, '');
    const old = spawnTestProcess(process.execPath, ['-e', `
      const { createServer } = require('node:http');
      const { appendFileSync } = require('node:fs');
      const homeApi = ${JSON.stringify(homeResponses('old-home'))};
      const server = createServer((req, res) => {
        appendFileSync(${JSON.stringify(requestLog)}, req.url + String.fromCharCode(10));
        res.setHeader('content-type', 'application/json');
        const payload = homeApi[req.url.split('?')[0]];
        if (req.method === 'GET' && payload !== undefined) {
          res.end(JSON.stringify(payload));
        } else if (req.url === '/ping' && req.headers['x-happier-daemon-token'] === 'old-control') {
          res.end('{"status":"ok"}');
        } else if (req.url === '/stop' && req.headers['x-happier-daemon-token'] === 'old-control') {
          res.end('{"status":"stopping"}', () => process.exit(0));
        } else {
          res.writeHead(404).end('{}');
        }
      });
      server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    `, '/repo/dist/index.mjs', 'daemon', 'start-sync'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const exited = once(old, 'exit');
    try {
      const [port] = await Promise.race([
        once(old, 'message'),
        exited.then(() => { throw new Error('0.2 daemon fixture exited before publishing its control port'); }),
      ]);
      await writeState(folder, 'old-home', {
        pid: old.pid, httpPort: port, controlToken: 'old-control',
        startedWithCliVersion: '0.2.29', startedWithPublicReleaseChannel: 'stable',
      });
      await writeHomeSignIn(folder, 'old-home', port);
      const before = await snapshotFolder(folder);

      await install(sessionEnvironment(home, folder, 'stable', 'old-home', port));

      expect.soft(old.exitCode).toBeNull();
      expect.soft(old.signalCode).toBeNull();
      expect.soft((await readFile(requestLog, 'utf8')).split('\n')).not.toContain('/stop');
      expect(await snapshotFolder(folder)).toEqual(before);
    } finally {
      if (old.exitCode === null && old.signalCode === null) old.kill();
      await exited;
    }
  });
}, CASE_TIMEOUT_MS);

it('routes an install from an alpha Session to its own alpha service and Home', async () => {
  await withAlphaFixture(async ({ home, folder, port, install }) => {
    await install(sessionEnvironment(home, folder, 'alpha', 'alpha-home', port));
  });
}, CASE_TIMEOUT_MS);
