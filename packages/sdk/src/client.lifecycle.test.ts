import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { Socket } from 'node:net';
import { gzipSync } from 'node:zlib';
import { Server as NotificationServer } from 'socket.io';
import {
  createActionExecutor,
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionResponseEnvelopeV1Schema,
  getActionSpec,
  projectSessionSpawnNewApiRequest,
  PublicActionIdSchema,
  type ActionExecutorDeps,
} from '@happier-dev/protocol/actions';
import { readHostActionDiscoveryDefinition } from '@happier-dev/protocol/actions/actionCatalog';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import { projectSessionSpawnNewActionInputV2, SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import { connect, HappierSessionSpawnError, HappierTransportError } from './index.js';

const servers: Server[] = [];
const sockets = new Set<Socket>();
const notificationServers: NotificationServer[] = [];

afterEach(async () => {
  await Promise.all(notificationServers.map(async (server) => await new Promise<void>((resolve) => server.close(() => resolve()))));
  notificationServers.length = 0;
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map(async (server) => await new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
  servers.length = 0;
  sockets.clear();
});

describe('Happier SDK client lifecycle', () => {
  it('composes generated Session spawn tool policy through real HTTP and canonical Action ingress', async () => {
    const canonicalInput = SessionSpawnNewInputV2Schema.parse({
      creationKey: 'wil-sdk-spawn',
      executionTarget: { serverId: 'home', machineId: 'machine-1' },
      directory: { kind: 'managed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      allowedTools: ['mcp__wilson-intake__*'],
      unlistedTools: 'deny',
      organizationPlacement: { folderId: 'intake', tagIds: ['mail'] },
    });
    const producedRequest = projectSessionSpawnNewApiRequest(projectSessionSpawnNewActionInputV2(canonicalInput));
    const admittedProcesses: Array<Parameters<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>[0]> = [];
    // Only the execution machine's process-start boundary is substituted. SDK
    // generation, surface binding, strict input/output and executor remain real.
    const processBoundary: Pick<ActionExecutorDeps, 'sessionSpawnNew'> = {
      sessionSpawnNew: async request => {
        admittedProcesses.push(request);
        return SessionSpawnNewResultV1Schema.parse({
          type: 'success', disposition: 'created', sessionId: 'wil-session',
          executionTarget: request.executionTarget,
          organizationPlacement: request.organizationPlacement ?? { folderId: null, tagIds: [] },
          initialInput: { status: 'notRequested' },
        });
      },
    };
    const executor = createActionExecutor(processBoundary as ActionExecutorDeps);
    let misbindRoute = false;
    const failures: unknown[] = [];
    const server = createServer(async (request, response) => {
      try {
        const bytes: Buffer[] = [];
        for await (const chunk of request) bytes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(Buffer.concat(bytes).toString('utf8')));
        const actionId = PublicActionIdSchema.parse(decodeURIComponent(request.url?.split('/').at(-1) ?? ''));
        const execution = await executor.execute(misbindRoute ? 'session.stop' : actionId, envelope.input, {
          surface: 'api', authority: 'present_user', serverId: 'home',
          externalActionTarget: envelope.target,
          actionRequestId: envelope.requestId,
        });
        const body = ExternalActionResponseEnvelopeV1Schema.parse({ v: 1, actionId,
          ...(envelope.requestId ? { requestId: envelope.requestId } : {}), execution });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(body));
      } catch (error) {
        failures.push(error);
        response.writeHead(500);
        response.end();
      }
    });
    servers.push(server);
    server.on('connection', socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');
    const client = connect({ endpoint: `http://127.0.0.1:${address.port}`,
      token: 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    try {
      const method = client.machine(producedRequest.target.machineId).actions.session.spawnNew;
      await expect(method(producedRequest.input, { requestId: 'wil-spawn-valid' })).resolves.toMatchObject({
        type: 'success', sessionId: 'wil-session', executionTarget: { serverId: 'home', machineId: 'machine-1' },
        organizationPlacement: { sectionId: 'intake', tagIds: ['mail'] },
      });
      expect(admittedProcesses).toHaveLength(1);
      expect(admittedProcesses[0]).toMatchObject({
        creationKey: 'wil-sdk-spawn', actionRequestId: 'wil-spawn-valid',
        allowedTools: ['mcp__wilson-intake__*'], unlistedTools: 'deny',
        organizationPlacement: { folderId: 'intake', tagIds: ['mail'] },
      });
      // Mutate only the receiving route binding: the same generated method now
      // reaches a wrong real Action, so a wiring-blind test could not pass.
      misbindRoute = true;
      await expect(method(producedRequest.input, { requestId: 'wil-spawn-misbound' }))
        .rejects.toMatchObject({ name: 'HappierActionError', code: 'invalid_parameters' });
      expect(admittedProcesses).toHaveLength(1);
      misbindRoute = false;
      const attestedRequest = projectSessionSpawnNewApiRequest(projectSessionSpawnNewActionInputV2({ ...canonicalInput,
        attestedContext: { externalPrincipalId: 'salesperson@example.test', sourceMessageId: '<lead@example.test>' },
      }));
      await expect(method(attestedRequest.input, { requestId: 'wil-spawn-forged-attestation' }))
        .rejects.toMatchObject({ name: 'HappierActionError', code: 'session_attested_context_forbidden' });
      expect(admittedProcesses).toHaveLength(1);
      expect(failures).toEqual([]);
    } finally { await client.close(); }
  });

  it.each(['accepted', 'unknown', 'aborted', 'lost response'] as const)(
    'rejoins exactly one Session after a fluent start with outcome %s using the reported request ID',
    async firstOutcome => {
      const pending = firstOutcome === 'accepted' || firstOutcome === 'unknown';
      const starts = new Map<string, string>();
      const sentRequestIds: Array<string | undefined> = [];
      const failures: unknown[] = [];
      const controller = new AbortController();
      const executor = createActionExecutor({
        // The execution Machine's store is the boundary. The real Action
        // executor derives its creation tag from the SDK's HTTP request ID.
        sessionSpawnNew: async request => {
          const existing = starts.get(request.sessionCreationTag);
          const sessionId = existing ?? `session-${starts.size + 1}`;
          starts.set(request.sessionCreationTag, sessionId);
          if (!existing && starts.size === 1 && pending) {
            return { type: 'pending', outcome: firstOutcome, retryWithSameCreationKey: true };
          }
          return SessionSpawnNewResultV1Schema.parse({
            type: 'success', disposition: existing ? 'rejoined' : 'created', sessionId,
            executionTarget: request.executionTarget,
            organizationPlacement: { folderId: null, tagIds: [] },
            initialInput: { status: 'notRequested' },
          });
        },
      } as ActionExecutorDeps);
      const server = createServer(async (request, response) => {
        try {
          const bytes: Buffer[] = [];
          for await (const chunk of request) bytes.push(Buffer.from(chunk));
          const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(Buffer.concat(bytes).toString('utf8')));
          const actionId = PublicActionIdSchema.parse(decodeURIComponent(request.url?.split('/').at(-1) ?? ''));
          sentRequestIds.push(envelope.requestId);
          const execution = await executor.execute(actionId, envelope.input, {
            surface: 'api', authority: 'present_user', serverId: 'home',
            externalActionTarget: envelope.target, actionRequestId: envelope.requestId,
          });
          if (sentRequestIds.length === 1 && (firstOutcome === 'aborted' || firstOutcome === 'lost response')) {
            if (firstOutcome === 'aborted') controller.abort();
            response.destroy();
            return;
          }
          const body = ExternalActionResponseEnvelopeV1Schema.parse({
            v: 1, actionId, requestId: envelope.requestId, execution,
          });
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(body));
        } catch (error) {
          failures.push(error);
          response.writeHead(500).end();
        }
      });
      servers.push(server);
      server.on('connection', socket => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');
      const client = connect({ endpoint: `http://127.0.0.1:${address.port}`,
        token: 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
      const target = { kind: 'machine', machineId: 'machine-1' } as const;
      const machineSessions = client.machine(target.machineId).sessions;
      const input = {
        agent: buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }),
        directory: { kind: 'managed' } as const,
      };
      const spawn = (requestId?: string, signal?: AbortSignal) => firstOutcome === 'accepted'
        ? machineSessions.spawn(input, { requestId, signal })
        : client.sessions.spawn(input, { target, requestId, signal });
      try {
        const first = spawn(undefined, firstOutcome === 'aborted' ? controller.signal : undefined);
        await expect(first).rejects.toBeInstanceOf(pending ? HappierSessionSpawnError : HappierTransportError);
        if (pending) await expect(first).rejects.toMatchObject({ result: { type: 'pending', outcome: firstOutcome } });
        const error: unknown = await first.catch((failure: unknown) => failure);
        if (!(error instanceof HappierSessionSpawnError || error instanceof HappierTransportError)) {
          throw new Error('Expected a Session start error with its request ID.');
        }
        expect(error.requestId).toEqual(expect.any(String));
        expect(sentRequestIds).toEqual([error.requestId]);
        expect([...starts.values()]).toEqual(['session-1']);

        const session = await spawn(error.requestId);
        expect(session).toMatchObject({ id: 'session-1', requestId: error.requestId });
        expect(sentRequestIds).toEqual([error.requestId, error.requestId]);
        expect([...starts.values()]).toEqual(['session-1']);

        const newSession = await spawn();
        expect(newSession.id).toBe('session-2');
        expect(newSession.requestId).not.toBe(error.requestId);
        expect([...starts.values()]).toEqual(['session-1', 'session-2']);
        expect(failures).toEqual([]);
      } finally {
        await client.close();
      }
    },
  );

  it('releases its HTTP connection when the client is closed after a finite Action', async () => {
    let socketClosed = false;
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        v: 1,
        actionId: 'machines.list',
        execution: { ok: true, result: [] },
      }));
    });
    servers.push(server);
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => {
        socketClosed = true;
        sockets.delete(socket);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');

    const client = connect({ endpoint: `http://127.0.0.1:${address.port}`, token: 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    await expect(client.actions.execute('machines.list', {})).resolves.toEqual([]);

    await client.close();

    await expect.poll(() => socketClosed, { interval: 10, timeout: 1_000 }).toBe(true);
  });

  it('transfers fewer bytes for the same Action result and preserves compressed HTTP errors', async () => {
    const actionSpec = readHostActionDiscoveryDefinition(getActionSpec('session.message.send'), {
      surface: 'api', includeOutputSchema: true,
    });
    const result = { actionSpec };
    const plain = Buffer.from(JSON.stringify({ v: 1, actionId: 'action.spec.get', execution: { ok: true, result } }));
    const gzipped = gzipSync(plain);
    const error = Buffer.from(JSON.stringify({ error: 'invalid_token' }));
    const gzippedError = gzipSync(error);
    const responseBytes: number[] = [];
    const requests: string[] = [];
    const server = createServer(async (request, response) => {
      requests.push(Buffer.concat(await request.toArray()).toString('utf8'));
      // The first reply models an endpoint that does not offer gzip. Later replies negotiate it.
      const compress = requests.length > 1 && request.headers['accept-encoding'] === 'gzip';
      const failed = requests.length === 3;
      const body = failed ? error : plain;
      const wireBody = compress ? gzipSync(body) : body;
      responseBytes.push(wireBody.length);
      response.writeHead(failed ? 401 : 200, {
        'content-type': 'application/json',
        'content-length': wireBody.length,
        ...(compress ? { 'content-encoding': 'gzip' } : {}),
      });
      response.end(wireBody);
    });
    servers.push(server);
    server.on('connection', socket => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');

    const client = connect({ endpoint: `http://127.0.0.1:${address.port}`,
      token: 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    const readSpec = () => client.actions.execute('action.spec.get', { id: 'session.message.send' });
    try {
      await expect(readSpec()).resolves.toEqual(result);
      await expect(readSpec()).resolves.toEqual(result);
      await expect(readSpec()).rejects.toMatchObject({ code: 'invalid_token', status: 401 });
      expect(requests.map(request => ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(request)).input)).toEqual([
        { id: 'session.message.send' }, { id: 'session.message.send' }, { id: 'session.message.send' },
      ]);
      expect(responseBytes).toEqual([plain.length, gzipped.length, gzippedError.length]);
      expect(gzipped.length).toBeLessThan(plain.length);
    } finally {
      await client.close();
    }
  });

  it('recovers after declared, streamed, and decoded oversized responses on real sockets', async () => {
    let requestCount = 0;
    const oversizedLength = EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES + 1;
    const server = createServer((_request, response) => {
      requestCount += 1;
      response.on('error', () => undefined);
      if (requestCount === 1) {
        response.writeHead(200, {
          'content-type': 'application/json',
          'content-length': oversizedLength,
        });
        response.write('{');
        return;
      }
      if (requestCount === 2) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(Buffer.alloc(oversizedLength, 0x20));
        return;
      }
      if (requestCount === 3) {
        const compressed = gzipSync(Buffer.alloc(oversizedLength, 0x20));
        response.writeHead(200, {
          'content-type': 'application/json',
          'content-length': compressed.length,
          'content-encoding': 'gzip',
        });
        response.end(compressed);
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        v: 1,
        actionId: 'machines.list',
        execution: { ok: true, result: [] },
      }));
    });
    servers.push(server);
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');

    const client = connect({
      endpoint: `http://127.0.0.1:${address.port}`,
      token: 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
    try {
      await expect(client.actions.execute('machines.list', {})).rejects.toMatchObject({
        code: 'response_too_large',
      });
      await expect(client.actions.execute('machines.list', {})).rejects.toMatchObject({
        code: 'response_too_large',
      });
      await expect(client.actions.execute('machines.list', {})).rejects.toMatchObject({
        code: 'response_too_large',
        details: { maxSerializedBytes: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES },
      });
      await expect(client.actions.execute('machines.list', {})).resolves.toEqual([]);
      expect(requestCount).toBe(4);
    } finally {
      await client.close();
    }
  });

  it('bounds iterator return and close and releases real sockets when transcript cleanup never responds', async () => {
    let unfollowSeen = false;
    let socketClosed = false;
    const server = createServer(async (request, response) => {
      const bytes: Buffer[] = [];
      for await (const chunk of request) bytes.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const envelope = ExternalActionRequestEnvelopeV1Schema.parse(JSON.parse(Buffer.concat(bytes).toString('utf8')));
      const actionId = decodeURIComponent(request.url?.split('/').at(-1) ?? '');
      if (actionId === 'session.status.get') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...(envelope.requestId ? { requestId: envelope.requestId } : {}),
          execution: { ok: true, result: { session: {
            id: 'session-1', active: false, createdAt: 0, updatedAt: 0, activeAt: 0, encryption: null,
          } } },
        }));
        return;
      }
      if (actionId === 'transcript.follow') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          v: 1,
          actionId,
          ...(envelope.requestId ? { requestId: envelope.requestId } : {}),
          execution: { ok: true, result: { items: [{ role: 'assistant' }], nextCursor: '1', truncated: false } },
        }));
        return;
      }
      if (actionId === 'transcript.unfollow') {
        unfollowSeen = true;
        return;
      }
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'unexpected_action' }));
    });
    const notifications = new NotificationServer(server, { path: '/v1/updates/' });
    notificationServers.push(notifications);
    const handshakes: unknown[] = [];
    notifications.on('connection', (socket) => { handshakes.push(socket.handshake.auth); });
    servers.push(server);
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => {
        socketClosed = true;
        sockets.delete(socket);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');

    const client = connect({ endpoint: `http://127.0.0.1:${address.port}`, token: 'hap_v1_123e4567-e89b-42d3-a456-426614174000_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    const iterator = client.sessions.get('session-1').followTranscript()[Symbol.asyncIterator]();
    await expect(iterator.next()).resolves.toEqual({ done: false, value: { role: 'assistant' } });
    expect(handshakes).toEqual([]);
    const returned = await Promise.race([
      iterator.return!().then(() => 'returned' as const),
      new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 1_500)),
    ]);
    expect(returned).toBe('returned');
    expect(unfollowSeen).toBe(true);

    const close = client.close();
    try {
      const outcome = await Promise.race([
        close.then(() => 'closed' as const),
        new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 1_500)),
      ]);

      expect(unfollowSeen).toBe(true);
      expect(outcome).toBe('closed');
      await expect.poll(() => socketClosed, { interval: 10, timeout: 1_000 }).toBe(true);
      await expect.poll(() => sockets.size, { interval: 10, timeout: 1_000 }).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await close.catch(() => undefined);
    }
  });
});
