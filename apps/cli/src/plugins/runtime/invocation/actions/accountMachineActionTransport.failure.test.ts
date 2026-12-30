import { describe, expect, it, vi } from 'vitest';
import { readPluginActionFailureAuthorPayload } from '@happier-dev/protocol/plugins/actions/invocation';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-claude/manifest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { invokeAccountMachineSourceAction } from './accountMachineActionTransport';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createDeferred } from '@/testkit/async/deferred';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { resolvePluginActionCaller } from '@/plugins/runtime/invocation/services/actionCaller';

// HTTP is the system boundary; exact-Machine admission and RPC disposition remain real.
const httpGet = vi.hoisted(() => vi.fn());
const sourceRuntimeArgs = [
  '--conditions=happier-source', '--import',
  fileURLToPath(new URL('../../../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url)),
];

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: Object.assign(actual.default, { get: httpGet }) };
});

describe('Account Machine Action failure cause', () => {
  it.each(['ready', 'closed', 'identity_mismatch'] as const)('settles a finite Home call when the Home is %s', async outcome => {
    const http = createServer((request, response) => {
      if (request.url !== '/v1/machines/cancel-machine') { response.writeHead(404).end(); return; }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ machine: { id: 'cancel-machine', kind: 'persistent',
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } }));
    });
    const home = new Server(http, { path: '/v1/updates' });
    const homeResponded = createDeferred<void>();
    home.use((socket, next) => {
      if (outcome === 'ready') return next();
      if (outcome === 'closed') socket.conn.close();
      else next(Object.assign(new Error('Selected Home refused the identity'), {
        data: { error: 'identity_mismatch', statusCode: 409 },
      }));
      homeResponded.resolve();
    });
    home.on('connection', socket => {
      socket.on(SOCKET_RPC_EVENTS.CALL, (_request, acknowledge) => {
        acknowledge({ ok: true, result: { ok: true, result: {} } });
        homeResponded.resolve();
      });
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
    const child = spawn(process.execPath, [...sourceRuntimeArgs,
      fileURLToPath(new URL('./accountMachineActionTransport.cancel.child.ts', import.meta.url)),
      `http://127.0.0.1:${address.port}`, 'finite'], { cwd: fileURLToPath(new URL('../../../../..', import.meta.url)),
      env: { ...process.env, HAPPIER_SOCKET_FORCE_WEBSOCKET: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    const callerPid = child.pid;
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    const closed = once(child, 'close');
    try {
      await Promise.race([
        homeResponded.promise,
        closed.then(([code]) => { throw new Error(`Caller ${callerPid} exited before Home responded (${code}): ${stderr}\n${stdout}`); }),
      ]);
      const [code] = await closed;
      expect(code, `caller ${callerPid}: ${stderr}\n${stdout}`).toBe(outcome === 'ready' ? 0 : 1);
      expect(JSON.parse(stdout), stdout).toMatchObject(outcome === 'ready' ? { ok: true } : {
        ok: false,
        errorCode: outcome === 'closed' ? 'socket_disconnected_before_connect' : 'identity_mismatch',
        ...(outcome === 'identity_mismatch' ? { failureCause: { errorCode: 'identity_mismatch', httpStatus: 409 } } : {}),
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await closed;
      await new Promise<void>(resolve => home.close(() => resolve()));
    }
  });

  it.each(['action', 'observation'])('exits the cancelled caller while a noncooperative Machine %s acknowledgement stays pending', async mode => {
    // Real HTTP and Socket.IO boundaries: the remote Action accepts cancellation
    // but deliberately keeps its acknowledgement pending until fixture cleanup.
    const http = createServer((request, response) => {
      if (request.url === '/v1/machines/cancel-machine') {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ machine: { id: 'cancel-machine', kind: 'persistent',
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } }));
      } else { response.writeHead(404).end(); }
    });
    const home = new Server(http, { path: '/v1/updates' });
    const issued = createDeferred<void>();
    let acknowledged = false;
    let finish: (() => void) | undefined;
    home.on('connection', socket => {
      socket.on(SOCKET_RPC_EVENTS.CALL, (_request, acknowledge) => {
        if (finish) { acknowledge({ ok: true, result: {} }); return; }
        finish = () => { acknowledged = true; acknowledge({ ok: true, result: { ok: true, result: {} } }); };
        issued.resolve();
      });
    });
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
    const child = spawn(process.execPath, [...sourceRuntimeArgs,
      fileURLToPath(new URL('./accountMachineActionTransport.cancel.child.ts', import.meta.url)),
      `http://127.0.0.1:${address.port}`, mode], { cwd: fileURLToPath(new URL('../../../../..', import.meta.url)),
      stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', issued.reject);
    child.once('exit', () => { if (!finish) issued.reject(new Error(`Caller exited before dispatch: ${stderr}\n${stdout}`)); });
    const closed = once(child, 'close');
    try {
      await issued.promise;
      child.kill('SIGINT');
      const [code] = await closed;
      expect(code, stderr).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({ ok: false, errorCode: 'cancelled', details: { outcome: 'unknown' } });
      expect(acknowledged).toBe(false);
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM');
      await closed;
      finish?.();
      await new Promise<void>(resolve => home.close(() => resolve()));
    }
  });

  it.each([undefined, true] as const)('carries a Session caller’s child under the Session witness to any Machine (requiredReadOnly=%s)', async requiredReadOnly => {
    // The requester's own sign-in never carries the child: it names no approval profile or sender.
    httpGet.mockReset();
    httpGet.mockRejectedValue(new Error('The child took the requester’s own transport'));
    const manifest = normalizePluginManifestV2(PLUGIN_MANIFEST);
    const sourceCustody = createManagedPluginSourceCustody('transport-fixture', 'archive');
    const children: Array<Readonly<{ actionId: string; input: unknown; options: unknown }>> = [];
    // The SDK stamps the calling plugin over the Session that started it.
    const actionCaller = resolvePluginActionCaller({ plugin: { id: manifest.id }, surface: 'agent',
      contribution: { id: 'fixture', qualifiedId: `${manifest.id}/actions/fixture` }, occurrenceId: 'caller-occurrence', sourceCustody,
      initiatingActionCaller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 } });
    if (!actionCaller) throw new Error('The plugin caller did not resolve');
    const result = await invokeAccountMachineSourceAction({
      credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`, encryption: null },
      serverUrl: 'https://transport.example.test', machineId: 'chosen-machine',
      callerManifest: manifest, callerSourceCustody: sourceCustody,
      source: { manifest, occurrenceId: 'source-occurrence', sourceCustody },
      request: { action: { pluginId: manifest.id, localId: 'fixture' }, input: { path: 'work.json' }, surface: 'plugin',
        ...(requiredReadOnly ? { requiredReadOnly } : {}),
        caller: { kind: 'plugin', pluginId: manifest.id, occurrenceId: 'caller-occurrence',
          contribution: { id: 'fixture', qualifiedId: `${manifest.id}/actions/fixture` }, sourceCustody, originSurface: 'agent' },
        originSurface: 'agent', requestId: 'session-child', signal: new AbortController().signal,
        approvalContext: {
          actionCaller,
          // The Session's own executor port: it mints at Home with the Session witness.
          executeOrdinaryChildAction: async (actionId, input, options) => {
            children.push({ actionId, input, options });
            return { ok: true, result: { title: 'Requester’s checkout' } };
          },
        } },
    });
    expect(result).toEqual({ status: 'executed', value: { title: 'Requester’s checkout' } });
    expect(children).toEqual([{ actionId: 'action.invoke', input: { action: { pluginId: manifest.id, localId: 'fixture' },
      input: { path: 'work.json' }, expectedContributorOccurrenceId: 'source-occurrence',
      ...(requiredReadOnly ? { requiredReadOnly: true } : {}) },
      options: expect.objectContaining({ actionRequestId: 'session-child',
        externalActionTarget: { kind: 'machine', machineId: 'chosen-machine' },
        pluginInvocation: { kind: 'clientPluginAction', clientActionBinding: expect.objectContaining({
          pluginId: manifest.id, contributionLocalId: 'fixture', occurrenceId: 'caller-occurrence' }) } }) }]);
    expect(httpGet).not.toHaveBeenCalled();
  });

  it.each(['connection reset', 'rate limited then connection reset', 'rate limited without a delay'])(
    'retains a typed pre-dispatch failure when Home is %s', async scenario => {
    httpGet.mockReset().mockRejectedValue(Object.assign(new Error('private connection detail'), { code: 'ECONNRESET' }));
    if (scenario.startsWith('rate limited')) {
      httpGet.mockRejectedValueOnce(Object.assign(new Error('rate limited'), { code: 'ERR_BAD_REQUEST',
        response: { status: 429, headers: scenario.endsWith('delay') ? {} : { 'retry-after': '0' } } }));
    }
    const manifest = normalizePluginManifestV2(PLUGIN_MANIFEST);
    const sourceCustody = createManagedPluginSourceCustody('transport-fixture', 'archive');
    const result = await invokeAccountMachineSourceAction({
      credentials: { token: 'transport-fixture', encryption: null }, serverUrl: 'https://transport.example.test', machineId: 'machine-fixture',
      callerManifest: manifest, callerSourceCustody: sourceCustody,
      source: { manifest, occurrenceId: 'source-occurrence', sourceCustody },
      request: { action: { pluginId: manifest.id, localId: 'fixture' }, input: {}, surface: 'plugin',
        caller: { kind: 'plugin', pluginId: manifest.id, occurrenceId: 'caller-occurrence',
          contribution: { id: 'fixture', qualifiedId: `${manifest.id}/actions/fixture` }, sourceCustody, originSurface: 'cli' },
        originSurface: 'cli', signal: new AbortController().signal },
    });
    expect(result).toMatchObject({ status: 'unavailable', actionHandlerInvocation: 'notStarted' });
    expect(readPluginActionFailureAuthorPayload(result.status === 'executed' ? undefined : result.data)).toMatchObject(
      scenario.endsWith('delay') ? { failureCause: { httpStatus: 429 } }
        : { failureCause: { errorCode: 'ECONNRESET', errorClass: 'Error' } });
    expect(httpGet).toHaveBeenCalledTimes(scenario === 'rate limited then connection reset' ? 2 : 1);
    expect(JSON.stringify(result)).not.toContain('private');
  });
});
