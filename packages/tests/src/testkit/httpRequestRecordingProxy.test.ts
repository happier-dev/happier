import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Agent, createServer, get } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { networkInterfaces } from 'node:os';
import { brotliCompressSync, gzipSync } from 'node:zlib';

import { EXECUTION_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
  ExternalActionExecutionAuthorizationV1Schema, ExternalActionExecutionAuthorizationVerifyResponseV1Schema, ExternalActionResponseEnvelopeV2Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1 } from '@happier-dev/protocol/server/http/connectionLifetimeV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { describeNewerHomeRefusals, RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES, startHttpRequestRecordingProxy } from './httpRequestRecordingProxy';
import { withTimeoutMs } from './timing/withTimeout';
import { createEphemeralTlsServerFixture } from './tls/ephemeralTlsServerFixture.mjs';

function listen(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

async function waitForNoSockets(sockets: ReadonlySet<Socket>, label: string): Promise<void> {
  await withTimeoutMs({
    promise: new Promise<void>((resolve) => {
      const check = () => {
        if (sockets.size === 0) {
          resolve();
          return;
        }
        setTimeout(check, 25);
      };
      check();
    }),
    timeoutMs: 1_000,
    label,
  });
}

describe('startHttpRequestRecordingProxy', () => {
  it('names the transport route, issue path, and reader without exposing logged payloads', () => {
    const log = [
      'GET /v2/changes?token=sensitive',
      'ZodError: [{"code":"unrecognized_keys","path":["changes",0,"hint"],"keys":["zzNewField"]}]',
      '    at /checkout/node_modules/zod/v4/core/parse.js:12:8',
      '    at Object.safeParse (/checkout/packages/protocol/src/lazyZodSchema.ts:177:24)',
      '    at loadChanges (/checkout/apps/cli/src/api/changes.ts:105:21)',
    ].join('\n');
    expect(describeNewerHomeRefusals(log)).toEqual([
      '/v2/changes — unrecognized_keys — changes.0.hint — apps/cli/src/api/changes.ts:105',
    ]);
    expect(describeNewerHomeRefusals(JSON.stringify({ message: log }))).toEqual([
      '/v2/changes — unrecognized_keys — changes.0.hint — apps/cli/src/api/changes.ts:105',
    ]);
    expect(describeNewerHomeRefusals(log.split('\n').slice(1).join('\n'))).toEqual([
      '(route absent from log) — unrecognized_keys — changes.0.hint — apps/cli/src/api/changes.ts:105',
    ]);
  });

  it.each(['/socket.io/', '/v1/updates/'])('adds fields to newer Home replies and %s updates around opaque parts', async (socketPath) => {
    const executionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'fixture', binding: {
        actionId: 'session.title.set', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43),
        accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId: 'home', machineId: 'machine', custodianAccountId: 'owner', installationId: 'installation',
        target: { kind: 'machine', machineId: 'machine' },
      },
    });
    const row = {
      executionAuthorization,
      id: 'session',
      requestedAction: { v: 1, kind: 'send_now' },
      content: { t: 'plain', v: { text: 'message' } },
      ownerMetadata: { value: { t: 'plain', v: { title: 'session' } } },
      sessionAccessWitness: { entries: [{ sessionId: 'session', status: 'available' }] },
      prompt: { kind: 'ssh.trustHost', host: 'local', message: 'Trust this host?', keyType: null, fingerprint: 'fixture', existingFingerprint: null },
      bindingsByServiceId: { example: { id: 'account' } },
      sourceTruncations: { transcript: 1 },
      metadata: { title: 'session' },
      agentState: { working: false },
      serverRelease: { channel: 'preview' },
    };
    const access = { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' };
    const update = { id: 'update', seq: 1, createdAt: 3, body: { t: 'update-machine', machineId: 'machine', access } };
    const hint = { pluginDomain: 'availability', pluginId: 'example.tasks' };
    const change = { kind: 'pluginDomain', cursor: 9, changedAt: 10, entityId: buildPluginDomainAccountChangeEntityId(hint), hint };
    const request = '4212' + JSON.stringify([SOCKET_RPC_EVENTS.REQUEST, {
      method: 'machine:stop',
      machineAdmission: { v: 1, actorAccountId: 'owner' },
      params: { sessionId: 'session' },
    }]);
    const target = createServer((req, res) => {
      if (req.url?.startsWith(socketPath)) {
        res.setHeader('content-type', 'text/plain');
        res.end('2\x1e42["update",' + JSON.stringify(update) + ']\x1e' + request + '\x1e4313[{"ok":true}]');
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ rows: [row], changes: [change] }));
    });
    const updates = new WebSocketServer({ server: target });
    updates.on('connection', (ws) => {
      ws.send('42["update",', { fin: false });
      ws.send(JSON.stringify(update) + ']', { fin: true });
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    let mode: true | 'socket-ack' = true;
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`, simulateNewerHome: () => mode,
    });
    const ws = new WebSocket(proxy.baseUrl.replace('http:', 'ws:') + socketPath + '?EIO=4&transport=websocket');
    try {
      const received = once(ws, 'message');
      const expanded = {
        ...row,
        requestedAction: { ...row.requestedAction, zzNewField: true },
        zzNewField: true,
      };
      expect(await (await fetch(proxy.baseUrl + '/v2/changes')).json()).toEqual({
        rows: [expanded], changes: [{ ...change, hint: { ...hint, zzNewField: true }, zzNewField: true }], zzNewField: true,
      });
      for (const path of [
        '/v1/auth/request',
        '/v1/account/security',
        '/v1/machines/test-machine/data-key-envelopes',
        '/v2/sessions/data-key/envelopes/due',
        '/v2/sessions/test-session/data-key/envelopes',
      ]) {
        expect(await (await fetch(proxy.baseUrl + path)).json(), path).toEqual({ rows: [row], changes: [change] });
      }
      const expandedUpdate = { ...update, zzNewField: true, body: {
        ...update.body, zzNewField: true, access: { ...access, zzNewField: true,
          custodian: { ...access.custodian, zzNewField: true } },
      } };
      const polling = await (await fetch(proxy.baseUrl + socketPath + '?EIO=4&transport=polling')).text();
      expect(polling.split('\x1e')[0]).toBe('2');
      expect.soft(JSON.parse(polling.split('\x1e')[1]!.slice(2))).toEqual(['update', expandedUpdate]);
      expect.soft(polling.split('\x1e')[2]).toBe(request);
      const [packet] = await received;
      const event = JSON.parse(String(packet).slice(2));
      expect.soft(event).toEqual(['update', expandedUpdate]);
      expect(UpdateContainerSchema.parse(event[1]).body).toMatchObject({
        t: 'update-machine', machineId: 'machine', access,
      });

      mode = 'socket-ack';
      expect(await (await fetch(proxy.baseUrl + '/v2/changes')).json()).toEqual({ rows: [row], changes: [change] });
      const acknowledgementOnly = await (await fetch(proxy.baseUrl + socketPath + '?EIO=4&transport=polling')).text();
      expect(acknowledgementOnly.split('\x1e')).toEqual([
        '2', '42["update",' + JSON.stringify(update) + ']', request, '4313[{"ok":true,"zzNewField":true}]',
      ]);
    } finally {
      ws.terminate();
      for (const client of updates.clients) client.terminate();
      await proxy.stop();
      updates.close();
      await closeServer(target);
    }
  });

  it('keeps the verification acknowledgement and encrypted Action reply exact', async () => {
    const verificationPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(EXECUTION_RUN_GET_ACTION_ID_V1);
    const verification = ExternalActionExecutionAuthorizationVerifyResponseV1Schema.parse({ ok: true });
    const actionPath = EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 + EXECUTION_RUN_GET_ACTION_ID_V1;
    const encryptedResponse = ExternalActionResponseEnvelopeV2Schema.parse({
      v: 2, actionId: EXECUTION_RUN_GET_ACTION_ID_V1, requestId: 'request-1', payload: { t: 'encrypted', c: 'ciphertext' },
    });
    const target = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === actionPath ? encryptedResponse : verification));
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`, simulateNewerHome: true,
    });
    try {
      const verified = await fetch(proxy.baseUrl + verificationPath, { method: 'POST' });
      expect(await verified.json()).toEqual(verification);
      const action = await fetch(proxy.baseUrl + actionPath, { method: 'POST' });
      expect(await action.json()).toEqual(encryptedResponse);
      const ordinary = await fetch(proxy.baseUrl + actionPath + '?ordinary', { method: 'POST' });
      expect(await ordinary.json()).toEqual({ ok: true, zzNewField: true });
    } finally {
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('adds fields around the maintenance answer without changing its grants', async () => {
    const grants = { reboot: 'ask', osUpdates: 'off', happierUpdates: 'automatic' };
    const answer = { ok: true, machineId: 'machine', policy: { v: 1, window: null, grants } };
    const target = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(answer));
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`, simulateNewerHome: true,
    });
    try {
      const result = await fetch(proxy.baseUrl + '/v1/machines/maintenance/get', { method: 'POST' });
      expect(await result.json()).toEqual({
        ...answer,
        zzNewField: true,
        policy: { ...answer.policy, zzNewField: true },
      });
    } finally {
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('counts actual encoded HTTP bodies and upgraded bytes without retaining payloads', async () => {
    const body = gzipSync('synthetic transport body: 😀 '.repeat(128));
    const upgradedPayload = Buffer.from('synthetic upgraded response');
    const targetSockets = new Set<Socket>();
    const target = createServer((_req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': body.length });
      res.end(body);
    });
    target.on('connection', socket => {
      targetSockets.add(socket);
      socket.once('close', () => targetSockets.delete(socket));
    });
    target.on('upgrade', (_req, socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      socket.on('data', () => socket.write(upgradedPayload));
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address !== 'object') throw new Error('target server did not bind');
    const proxy = await startHttpRequestRecordingProxy({ targetBaseUrl: `http://127.0.0.1:${address.port}` });
    let upgraded: Socket | undefined;
    try {
      const response = await fetch(`${proxy.baseUrl}/body`);
      expect(await response.text()).toBe('synthetic transport body: 😀 '.repeat(128));
      expect(proxy.entries()[0]).toMatchObject({
        responseBodyWireBytes: body.length, responseContentEncoding: 'gzip', responseBody: null,
      });
      const url = new URL(proxy.baseUrl);
      upgraded = connect(Number(url.port), url.hostname);
      await once(upgraded, 'connect');
      upgraded.write(`GET /stream HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
      await once(upgraded, 'data');
      const before = proxy.entries()[1]!.upgradedResponseWireBytes;
      const received = once(upgraded, 'data');
      upgraded.write('next');
      await received;
      expect(proxy.entries()[1]!.upgradedResponseWireBytes - before).toBe(upgradedPayload.length);
    } finally {
      upgraded?.destroy();
      await proxy.stop();
      for (const socket of targetSockets) socket.destroy();
      await closeServer(target);
    }
  });

  it('holds a guest upgrade before connecting upstream while forwarding ordinary HTTP', async () => {
    const switching = 'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n';
    const target = createServer((_req, res) => res.end('reachable'));
    const upgrades: Duplex[] = [];
    target.on('upgrade', (_req, socket) => {
      upgrades.push(socket);
      socket.write(switching);
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address !== 'object') throw new Error('target server did not bind');
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`,
      beforeForwardUpgrade: () => {
        held.resolve();
        return release.promise;
      },
    });
    const url = new URL(proxy.baseUrl);
    const guest = connect(Number(url.port), url.hostname);
    try {
      await once(guest, 'connect');
      const reply = once(guest, 'data');
      void reply.catch(() => {});
      guest.write(`GET /guest HTTP/1.1\r\nHost: ${url.host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
      await withTimeoutMs({ promise: held.promise, timeoutMs: 1_000, label: 'guest upgrade reaches latch' });
      expect(await (await fetch(`${proxy.baseUrl}/home`)).text()).toBe('reachable');
      expect(upgrades).toHaveLength(0);
      release.resolve();
      const [data] = await withTimeoutMs({ promise: reply, timeoutMs: 1_000, label: 'forwarded guest upgrade' });
      expect(String(data)).toBe(switching);
      expect(upgrades).toHaveLength(1);
    } finally {
      guest.destroy();
      release.resolve();
      await proxy.stop();
      for (const socket of upgrades) socket.destroy();
      await closeServer(target);
    }
  });

  it.each([false, true])('advertises a Home-compatible client hop lifetime when rewrite is %s', async (rewrite) => {
    const home = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: true }));
    });
    await listen(home);
    const address = home.address();
    if (!address || typeof address !== 'object') throw new Error('Home did not bind');
    const homeUrl = `http://127.0.0.1:${address.port}`;
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: homeUrl,
      ...(rewrite ? { rewriteResponseBody: { when: () => true, rewrite: (_request, body) => body } } : {}),
    });
    try {
      const direct = await fetch(`${homeUrl}/v1/features`);
      const viaProxy = await fetch(`${proxy.baseUrl}/v1/features`);
      expect(await direct.json()).toEqual({ enabled: true });
      expect(await viaProxy.json()).toEqual({ enabled: true });
      expect(direct.headers.get('keep-alive')).toBe(`timeout=${home.keepAliveTimeout / 1000}`);
      expect(viaProxy.headers.get('keep-alive')).toBe(`timeout=${SERVER_HTTP_KEEP_ALIVE_TIMEOUT_MS_V1 / 1000}`);
    } finally {
      await proxy.stop();
      await closeServer(home);
    }
  });

  it.each(['br', 'gzip'])('captures decoded %s response text while forwarding its encoded bytes', async (encoding) => {
    const payload = { message: 'Captured response: 😀 '.repeat(128) };
    const text = JSON.stringify(payload);
    const encoded = encoding === 'br' ? brotliCompressSync(text) : gzipSync(text);
    const target = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': encoding,
        'content-length': encoded.length });
      res.end(encoded);
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address !== 'object') throw new Error('target server did not bind');
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`, captureResponseBody: true,
    });
    try {
      const response = await fetch(`${proxy.baseUrl}/v3/automations/query`, {
        headers: { 'accept-encoding': encoding },
      });
      expect(response.headers.get('content-encoding')).toBe(encoding);
      expect(await response.json()).toEqual(payload);
      const entry = proxy.entries()[0];
      expect(entry).toMatchObject({ responseBodyWireBytes: encoded.length, responseContentEncoding: encoding,
        responseBody: { complete: true, truncated: false } });
      expect(JSON.parse(entry!.responseBody!.text)).toEqual(payload);
    } finally {
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('keeps the existing capture bound after decompression without truncating the forwarded response', async () => {
    const text = 'x'.repeat(RECORDED_HTTP_PROXY_REQUEST_BODY_MAX_BYTES + 1);
    const encoded = gzipSync(text);
    const target = createServer((_req, res) => {
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': encoded.length });
      res.end(encoded);
    });
    await listen(target);
    const address = target.address();
    if (!address || typeof address !== 'object') throw new Error('target server did not bind');
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${address.port}`, captureResponseBody: true,
    });
    try {
      const response = await fetch(`${proxy.baseUrl}/expanded`);
      expect((await response.text()) === text).toBe(true);
      expect(proxy.entries()[0]).toMatchObject({ responseBodyWireBytes: encoded.length,
        responseBody: { complete: false, truncated: true, text: '' }, error: expect.any(String) });
    } finally {
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('can expose an HTTP target through HTTPS trusted by only the supplied fixture CA', async () => {
    const target = createServer((req, res) => {
      req.resume();
      req.once('end', () => res.end('secure ingress'));
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');
    const host = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address;
    if (!host) throw new Error('Guest Home TLS test requires a non-loopback IPv4 interface');
    const tls = await createEphemeralTlsServerFixture({ additionalIpAddresses: [host] });
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      listenHost: host,
      tls: {
        key: await readFile(tls.privateKeyPath),
        cert: await readFile(tls.leafCertificatePath),
      },
    });

    try {
      const ca = await readFile(tls.caCertificatePath);
      const payload = await new Promise<string>((resolve, reject) => {
        const request = httpsRequest(proxy.baseUrl, {
          ca,
          rejectUnauthorized: true,
        }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        });
        request.once('error', reject);
        request.end();
      });
      expect(payload).toBe('secure ingress');
      expect(new URL(proxy.baseUrl).hostname).toBe(host);
    } finally {
      await proxy.stop().catch(() => {});
      await tls.cleanup();
      await closeServer(target);
    }
  });

  it('does not retain request bodies unless capture is explicitly enabled', async () => {
    const target = createServer((req, res) => {
      req.resume();
      req.once('end', () => res.end('ok'));
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
    });

    try {
      await fetch(`${proxy.baseUrl}/private`, {
        method: 'POST',
        body: 'must-not-be-retained',
      });
      expect(proxy.entries()).toEqual([
        expect.objectContaining({
          method: 'POST',
          path: '/private',
          body: null,
        }),
      ]);
    } finally {
      await proxy.stop().catch(() => {});
      await closeServer(target);
    }
  });

  it('reports the same connection identity only for requests on the same client socket', async () => {
    const target = createServer((_req, res) => res.end('ok'));
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');
    const connections: number[] = [];
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      onRequestStart: (_request, connection) => { connections.push(connection); },
    });
    const first = new Agent({ keepAlive: true, maxSockets: 1 });
    const second = new Agent({ keepAlive: true, maxSockets: 1 });
    const read = (agent: Agent) => new Promise<void>((resolve, reject) => {
      get(proxy.baseUrl, { agent }, response => {
        response.resume();
        response.once('end', resolve);
        response.once('error', reject);
      }).once('error', reject);
    });
    try {
      await read(first);
      await read(first);
      await read(second);
      expect(connections[0]).toEqual(expect.any(Number));
      expect(connections[1]).toBe(connections[0]);
      expect(connections[2]).not.toBe(connections[0]);
    } finally {
      first.destroy();
      second.destroy();
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('retains upstream response bytes only when response capture is enabled, without breaking the forwarded body', async () => {
    const target = createServer((req, res) => {
      req.resume();
      req.once('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sealed: 'upstream-response-material' }));
      });
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');
    const targetBaseUrl = `http://127.0.0.1:${targetAddress.port}`;

    const silentProxy = await startHttpRequestRecordingProxy({ targetBaseUrl });
    const capturingProxy = await startHttpRequestRecordingProxy({
      targetBaseUrl,
      captureResponseBody: true,
    });
    try {
      const silent = await fetch(`${silentProxy.baseUrl}/v1/thing`);
      expect(await silent.text()).toContain('upstream-response-material');
      expect(silentProxy.entries()).toEqual([
        expect.objectContaining({ statusCode: 200, responseBody: null }),
      ]);

      const captured = await fetch(`${capturingProxy.baseUrl}/v1/thing`);
      expect(await captured.text()).toContain('upstream-response-material');
      expect(capturingProxy.entries()).toEqual([
        expect.objectContaining({
          statusCode: 200,
          responseBody: expect.objectContaining({
            text: JSON.stringify({ sealed: 'upstream-response-material' }),
            truncated: false,
          }),
        }),
      ]);
    } finally {
      await silentProxy.stop().catch(() => {});
      await capturingProxy.stop().catch(() => {});
      await closeServer(target);
    }
  });

  it.each([undefined, 409])('forwards a rewritten response with status %s while recording the genuine upstream bytes', async (statusCode) => {
    const target = createServer((req, res) => {
      req.resume();
      req.once('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ path: req.url, origin: 'genuine' }));
      });
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');
    const eligible: string[] = [];
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      captureResponseBody: true,
      rewriteResponseBody: {
        ...(statusCode === undefined ? {} : { statusCode }),
        when: (request) => {
          eligible.push(request.path);
          return request.path === '/forged';
        },
        rewrite: (_request, upstreamBody) =>
          JSON.stringify({ ...JSON.parse(upstreamBody), origin: 'forged' }),
      },
    });

    try {
      const forged = await fetch(`${proxy.baseUrl}/forged`);
      expect(forged.status).toBe(statusCode ?? 200);
      expect(await forged.json()).toEqual({ path: '/forged', origin: 'forged' });
      const passthrough = await fetch(`${proxy.baseUrl}/untouched`);
      expect(passthrough.status).toBe(200);
      expect(await passthrough.json()).toEqual({ path: '/untouched', origin: 'genuine' });

      // Eligibility is decided from the request, before anything is forwarded, so an
      // ineligible request is never buffered.
      expect(eligible).toEqual(['/forged', '/untouched']);
      const recorded = proxy.entries();
      expect(recorded[0]?.statusCode).toBe(200);
      expect(recorded.map((entry) => entry.path)).toEqual(['/forged', '/untouched']);
      expect(JSON.parse(recorded[0]!.responseBody!.text)).toEqual({ path: '/forged', origin: 'genuine' });
      expect(JSON.parse(recorded[1]!.responseBody!.text)).toEqual({ path: '/untouched', origin: 'genuine' });
    } finally {
      await proxy.stop().catch(() => {});
      await closeServer(target);
    }
  });

  it('fails an eligible response closed instead of buffering past the rewrite cap', async () => {
    const target = createServer((req, res) => {
      req.resume();
      req.once('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.alloc(4_096, 0x61));
      });
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      rewriteResponseBody: {
        when: (request) => request.path === '/oversized',
        rewrite: () => 'never forwarded',
        maxBufferedBytes: 512,
      },
    });

    try {
      const oversized = await fetch(`${proxy.baseUrl}/oversized`);
      expect(oversized.status).toBe(502);
      expect(await oversized.text()).toContain('buffer exceeded');

      // A request the rewrite does not select is unaffected by the cap.
      const streamed = await fetch(`${proxy.baseUrl}/streamed`);
      expect(streamed.status).toBe(200);
      expect((await streamed.arrayBuffer()).byteLength).toBe(4_096);

      expect(proxy.entries().map((entry) => ({ path: entry.path, statusCode: entry.statusCode }))).toEqual([
        { path: '/oversized', statusCode: 502 },
        { path: '/streamed', statusCode: 200 },
      ]);
      expect(proxy.entries()[0]!.error).toContain('512');
    } finally {
      await proxy.stop().catch(() => {});
      await closeServer(target);
    }
  });

  it('can withhold a committed upstream response until the caller releases it', async () => {
    let upstreamCommitCount = 0;
    let upstreamBody = '';
    const target = createServer((req, res) => {
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => {
        upstreamBody += chunk;
      });
      req.once('end', () => {
        upstreamCommitCount += 1;
        res.statusCode = 200;
        res.end('committed');
      });
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');

    let releaseResponse = (): void => {};
    const responseRelease = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    let observeCommittedResponse = (): void => {};
    const committedResponseObserved = new Promise<void>((resolve) => {
      observeCommittedResponse = resolve;
    });
    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      delayRequestMs: () => 25,
      captureRequestBody: (request) =>
        request.method === 'POST' && request.path === '/commit',
      beforeForwardResponse: async (request) => {
        expect(request).toMatchObject({
          method: 'POST',
          path: '/commit',
          statusCode: 200,
          body: {
            text: 'payload',
            byteLength: 7,
            truncated: false,
            complete: true,
          },
        });
        observeCommittedResponse();
        await responseRelease;
      },
    });
    let fetchSettled = false;
    const responsePromise = fetch(`${proxy.baseUrl}/commit`, {
      method: 'POST',
      body: 'payload',
    }).then(async (response) => {
      fetchSettled = true;
      return {
        status: response.status,
        body: await response.text(),
      };
    });

    try {
      await withTimeoutMs({
        promise: committedResponseObserved,
        timeoutMs: 1_000,
        label: 'committed upstream response to reach proxy latch',
      });
      expect(upstreamCommitCount).toBe(1);
      expect(upstreamBody).toBe('payload');
      expect(fetchSettled).toBe(false);

      releaseResponse();
      await expect(withTimeoutMs({
        promise: responsePromise,
        timeoutMs: 1_000,
        label: 'released proxy response',
      })).resolves.toEqual({
        status: 200,
        body: 'committed',
      });
    } finally {
      releaseResponse();
      await proxy.stop().catch(() => {});
      await closeServer(target);
    }
  });

  it('logs the route without the query when a response hook fails', async () => {
    const target = createServer((_req, res) => { res.end('upstream response'); });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');

    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
      beforeForwardResponse: () => { throw new Error('fixture rejected response'); },
    });
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await fetch(`${proxy.baseUrl}/callback?sample=1`);
      expect(response.status).toBe(502);
      await response.text();
      expect(errorLog).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        path: '/callback', message: 'fixture rejected response',
      }));
    } finally {
      errorLog.mockRestore();
      await proxy.stop();
      await closeServer(target);
    }
  });

  it('closes upgraded upstream sockets when stopped', async () => {
    const targetSockets = new Set<Socket>();
    const target = createServer((_req, res) => {
      res.end('ok');
    });
    target.on('connection', (socket) => {
      targetSockets.add(socket);
      socket.once('close', () => targetSockets.delete(socket));
    });
    target.on('upgrade', (_req, socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      socket.resume();
      const ping = setInterval(() => {
        if (!socket.destroyed) socket.write('ping');
      }, 25);
      socket.once('close', () => clearInterval(ping));
      socket.once('error', () => clearInterval(ping));
    });
    await listen(target);
    const targetAddress = target.address();
    if (!targetAddress || typeof targetAddress !== 'object') throw new Error('target server did not bind');

    const proxy = await startHttpRequestRecordingProxy({
      targetBaseUrl: `http://127.0.0.1:${targetAddress.port}`,
    });
    const proxyUrl = new URL(proxy.baseUrl);
    const socket = connect(Number(proxyUrl.port), proxyUrl.hostname);
    let stopPromise: Promise<void> | null = null;

    try {
      await once(socket, 'connect');
      socket.write([
        'GET /socket HTTP/1.1',
        `Host: ${proxyUrl.host}`,
        'Connection: Upgrade',
        'Upgrade: websocket',
        '',
        '',
      ].join('\r\n'));
      await once(socket, 'data');
      expect(targetSockets.size).toBeGreaterThan(0);

      stopPromise = proxy.stop();
      await expect(withTimeoutMs({
        promise: stopPromise,
        timeoutMs: 1_000,
        label: 'http request recording proxy stop',
      })).resolves.toBeUndefined();
      await expect(waitForNoSockets(targetSockets, 'http request recording upstream sockets to close')).resolves.toBeUndefined();
    } finally {
      socket.destroy();
      for (const targetSocket of targetSockets) targetSocket.destroy();
      await stopPromise?.catch(() => {});
      await closeServer(target);
    }
  });
});
