import { describe, expect, it } from 'vitest';
import { createVercelNativeClient } from './machine/nativeClient.js';
import { createVercelPreparationClient } from './machine/preparation.js';

const scope = { teamId: 'team_one', projectId: 'prj_one' };
const launch = { image: 'vercel/sandbox/universal:latest', region: 'iad1', vcpus: 2, timeoutMs: 300000, snapshotExpirationMs: 0 };
const resource = { ...scope, name: 'happier-managed-1', managedId: 'managed-1', createdAt: 1000 };
const session = {
  id: 'sbx_one', sourceSandboxName: resource.name, projectId: scope.projectId, createdAt: 1000,
  requestedAt: 1000, updatedAt: 1000, cwd: '/vercel/sandbox', memory: 4096, region: 'iad1', runtime: 'image',
  status: 'running', timeout: 300000, vcpus: 2, networkPolicy: { mode: 'allow-all' },
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const tick = () => new Promise<void>(resolve => setTimeout(resolve, 10));

describe('machine-vercel Pass 2 perf cost contracts', () => {
  it('overlaps check() and acquire() preflight GETs and skips /logs + bounds(6) uploads in prepare-build', async () => {
    let inFlightPreflight = 0;
    let checkPeak = 0;
    const checkClient = createVercelNativeClient(scope, async url => {
      const path = new URL(String(url)).pathname;
      if (path.startsWith('/v9/projects/') || path.startsWith('/v2/teams/')) {
        inFlightPreflight++;
        checkPeak = Math.max(checkPeak, inFlightPreflight);
        await tick();
        inFlightPreflight--;
        return path.startsWith('/v9/projects/')
          ? json({ id: scope.projectId })
          : json({ id: scope.teamId, billing: { plan: 'pro' } });
      }
      throw new Error('Unexpected URL ' + path);
    }, undefined, 2000);
    expect(await checkClient.check()).toMatchObject({ available: true, nativeCredentialDelivery: { status: 'supported' } });
    expect(checkPeak).toBe(2);

    let inFlightAcquirePreflight = 0;
    let acquirePreflightPeak = 0;
    let inFlightPut = 0;
    let putPeak = 0;
    let logsGets = 0;
    let cmdCounter = 0;

    const prepName = 'happier-prepared-op1';
    const prepSession = { ...session, sourceSandboxName: prepName };
    const prepSandbox = {
      name: prepName, createdAt: 1000, updatedAt: 1000, statusUpdatedAt: 1000,
      currentSessionId: prepSession.id, persistent: false, status: 'running',
      tags: { 'happier-managed-id': 'prepared-op1' }, architecture: 'amd64',
      expiresAt: 301000, snapshotExpiration: 0, networkPolicy: { mode: 'allow-all' },
    };

    const prep = createVercelPreparationClient(scope, async (url, init) => {
      const parsed = new URL(String(url));
      const path = parsed.pathname;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && (path.startsWith('/v2/teams/') || path === '/v2/sandboxes/' + prepName)) {
        inFlightAcquirePreflight++;
        acquirePreflightPeak = Math.max(acquirePreflightPeak, inFlightAcquirePreflight);
        await tick();
        inFlightAcquirePreflight--;
        return path.startsWith('/v2/teams/') ? json({ id: scope.teamId, billing: { plan: 'pro' } }) : json({}, 404);
      }
      if (method === 'POST' && path === '/v4/sandboxes') {
        return json({ sandbox: prepSandbox, session: prepSession });
      }
      if (method === 'POST' && path.endsWith('/cmd')) {
        const body = JSON.parse(String(init?.body)) as { attachStdin?: boolean };
        const id = 'cmd_' + (++cmdCounter);
        if (body.attachStdin) {
          inFlightPut++;
          putPeak = Math.max(putPeak, inFlightPut);
          await tick();
          inFlightPut--;
        }
        return json({ command: { id, sessionId: prepSession.id, exitCode: null } });
      }
      if (method === 'POST' && path.endsWith('/stdin')) {
        const id = path.split('/').at(-2)!;
        return json({ command: { id, sessionId: prepSession.id, exitCode: null } });
      }
      if (method === 'GET' && /\/cmd\/[^/]+$/.test(path)) {
        const id = path.split('/').at(-1)!;
        return json({ command: { id, sessionId: prepSession.id, exitCode: 0 } });
      }
      if (method === 'GET' && path.endsWith('/logs')) {
        logsGets++;
        return new Response('');
      }
      if (method === 'POST' && path.endsWith('/snapshot')) {
        return json({ snapshot: { id: 'snap_1', sourceSessionId: prepSession.id, status: 'created', createdAt: 2000, expiresAt: 999999 } });
      }
      throw new Error(`Unexpected ${method} ${path}`);
    }, undefined, 2000);

    const files = Array.from({ length: 8 }, (_, i) => ({
      path: `${i < 4 ? 'bin' : 'lib'}/file-${i}.js`,
      contentsBase64: Buffer.from(`content-${i}`).toString('base64'),
    }));
    const result = await prep.build({
      operationId: 'op1',
      input: {
        launch: {
          provider: { pluginId: 'happier.machine.vercel', localId: 'vercel' },
          schemaVersion: 1,
          choices: launch,
        },
        cli: {
          identity: 'public:test', versionId: 'v1', binaryPath: '/opt/happier/bin/happier',
          installScript: 'mkdir -p /opt/happier/bin && cp bin/file-0.js /opt/happier/bin/happier',
          files,
        },
        setupScript: 'echo setup',
      },
    });
    expect(result.kind).toBe('ready');
    expect(acquirePreflightPeak).toBe(2);
    expect(logsGets).toBe(0);
    expect(putPeak).toBeGreaterThanOrEqual(4);
    expect(putPeak).toBeLessThanOrEqual(6);
  });

  it('skips /logs in exec(processConfig) and avoids duplicate read() in destroy(acquireOp)', async () => {
    let logsGets = 0;
    let sandboxReadsBeforeStop = 0;
    let stopped = false;

    const client = createVercelNativeClient(scope, async (url, init) => {
      const path = new URL(String(url)).pathname;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && path === '/v2/sandboxes/' + resource.name) {
        if (!stopped) sandboxReadsBeforeStop++;
        return json({
          sandbox: {
            name: resource.name, createdAt: 1000, currentSessionId: session.id,
            persistent: true, status: stopped ? 'stopped' : 'running',
            tags: { 'happier-managed-id': resource.managedId },
          },
          session,
        });
      }
      if (method === 'POST' && path.endsWith('/cmd')) {
        return json({ command: { id: 'cmd_1', sessionId: session.id, exitCode: null } });
      }
      if (method === 'GET' && path.endsWith('/cmd/cmd_1')) {
        return json({ command: { id: 'cmd_1', sessionId: session.id, exitCode: 0 } });
      }
      if (method === 'GET' && path.endsWith('/logs')) {
        logsGets++;
        return new Response('');
      }
      if (method === 'POST' && path.endsWith('/stop')) {
        stopped = true;
        return json({});
      }
      if (method === 'GET' && path === '/v2/sandboxes/snapshots') {
        return json({ snapshots: [], pagination: { next: null } });
      }
      throw new Error(`Unexpected ${method} ${path}`);
    }, undefined, 2000);

    const execResult = await client.exec({
      resource,
      argv: ['true'],
      processConfig: {
        environment: { HOME: '/opt/happier', HAPPIER_HOME_DIR: '/opt/happier/.happier' },
        detachedDaemonStartArgv: ['/opt/happier/cli/happier', 'daemon', 'start'],
      },
    });
    expect(execResult).toEqual({ kind: 'process-configured' });
    expect(logsGets).toBe(0);

    sandboxReadsBeforeStop = 0;
    const destroyResult = await client.destroy({
      nativeOperation: { kind: 'acquire', ...scope, name: resource.name, managedId: resource.managedId },
    });
    expect(destroyResult.kind).toBe('accepted');
    expect(sandboxReadsBeforeStop).toBe(1);
  });
});
