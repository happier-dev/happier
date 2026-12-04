import { createServer, type ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { Server } from 'socket.io';
import { expect, it, vi } from 'vitest';

import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { encodeBase64, encrypt } from '@/api/encryption';
import { reloadConfiguration } from '@/configuration';
import { buildProviderObservedUserPromptHandoffMeta, PROVIDER_OBSERVED_USER_PROMPT_META_KEY } from '@/session/shared/providerObservedUserPrompt';
import { createSessionRecordFixture, type SessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { sendSessionMessage } from './sendSessionMessage';

const sessionId = 'cmuo0nwxt11bptmszygswp8g3';
const localId = 'cli-wait-prompt';
const credentials = { token: 'test-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32) } };
const sessionPath = `/v2/sessions/${sessionId}`;
const pendingPath = `${sessionPath}/pending`;
const exactMessagePath = `${sessionPath}/messages/by-local-id/${localId}`;

async function sendViaLoopbackRelay(params: Readonly<{
  session: SessionRecordFixture;
  timeoutMs: number;
  readRoutes: Record<string, (response: ServerResponse, url: URL) => void | Promise<void>>;
  verifyBeforeClose?: () => Promise<void>;
}>) {
  let admitted: unknown;
  let wakeMethod: unknown;

  const http = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const { pathname } = url;
    if (request.headers.authorization !== `Bearer ${credentials.token}`) {
      response.writeHead(401).end();
    } else if (pathname === sessionPath && request.method === 'GET') {
      response.end(JSON.stringify({ session: params.session }));
    } else if (pathname === pendingPath && request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      admitted = JSON.parse(Buffer.concat(chunks).toString());
      response.end(JSON.stringify({ didWrite: true, pending: { createdAt: 100 } }));
    } else if (pathname === exactMessagePath && request.method === 'GET') {
      response.writeHead(404).end(JSON.stringify({ error: 'Message not found' }));
    } else if (request.method === 'GET' && params.readRoutes[pathname]) {
      await params.readRoutes[pathname](response, url);
    } else {
      response.writeHead(404).end();
    }
  });
  const sockets = new Server(http, { path: '/v1/updates' });
  sockets.on('connection', (socket) => {
    socket.on(SOCKET_RPC_EVENTS.CALL, (payload, acknowledge) => {
      wakeMethod = payload.method;
      acknowledge({ ok: true });
    });
  });

  try {
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback server address');
    vi.stubEnv('HAPPIER_SERVER_URL', `http://127.0.0.1:${address.port}`);
    vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', `http://127.0.0.1:${address.port}`);
    reloadConfiguration();

    const result = await sendSessionMessage({
      credentials, idOrPrefix: sessionId, localId, message: 'Hello', wait: true, timeoutMs: params.timeoutMs,
    });
    expect(wakeMethod).toBe(`${sessionId}:${SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_V1}`);
    await params.verifyBeforeClose?.();
    return { admitted, result };
  } finally {
    vi.unstubAllEnvs();
    reloadConfiguration();
    http.closeAllConnections();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
  }
}

it('ends the CLI send wait and closes a stalled Pending response before its body completes', async () => {
  const session = createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain', metadata: '{}' });
  const body = JSON.stringify({ pending: [{ localId, deliveryStatus: { status: 'queued' } }] });
  let pendingClosed: Promise<void> | undefined;
  let pendingBodyCompleted = false;

  const { admitted, result } = await sendViaLoopbackRelay({
    session,
    timeoutMs: 750,
    verifyBeforeClose: async () => {
      expect(pendingClosed).toBeDefined();
      await pendingClosed;
      expect(pendingBodyCompleted).toBe(false);
    },
    readRoutes: {
      [pendingPath]: async (response) => {
        if (pendingClosed) {
          response.end(body);
          return;
        }
        pendingClosed = new Promise((resolve) => response.once('close', resolve));
        response.write(body.slice(0, 1));
        await Promise.race([pendingClosed, delay(1_500, undefined, { ref: false })]);
        if (response.destroyed) return;
        pendingBodyCompleted = true;
        response.end(body.slice(1));
      },
    },
  });

  expect(admitted).toMatchObject({ localId, content: { t: 'plain' } });
  expect(result).toEqual({ ok: false, code: 'timeout' });
});

it('waits for the exactly attributed encrypted Pi handoff despite a later turn failure', async () => {
  const encryptPayload = (value: unknown) => encodeBase64(encrypt(credentials.encryption.secret, 'legacy', value));
  const session = createSessionRecordFixture({
    id: sessionId, active: true, seq: 10, encryptionMode: 'e2ee', metadata: encryptPayload({}),
    latestTurnStatus: 'failed', latestTurnStatusObservedAt: 160,
  });
  const observedText = {
    role: 'user',
    content: { type: 'text', text: 'Hello' },
    meta: { [PROVIDER_OBSERVED_USER_PROMPT_META_KEY]: true, ...buildProviderObservedUserPromptHandoffMeta(localId) },
  };
  const lifecycle = (id: string, type: string) => ({
    role: 'agent', content: { type: 'acp', provider: 'pi', data: { id, type } },
  });
  const transcript = [
    observedText,
    lifecycle('current', 'task_started'),
    lifecycle('current', 'task_complete'),
    { role: 'user', content: { type: 'text', text: 'Next terminal prompt' } },
    lifecycle('next', 'task_started'),
    lifecycle('next', 'turn_failed'),
  ].map((value, index) => ({
    id: `row-${index + 1}`,
    localId: index === 0 ? 'provider-user-prompt:observed-user-message' : null,
    seq: 11 + index,
    createdAt: 120 + index,
    content: { t: 'encrypted', c: encryptPayload(value) },
  }));

  const { admitted, result } = await sendViaLoopbackRelay({
    session,
    timeoutMs: 1_500,
    readRoutes: {
      [pendingPath]: (response) => { response.end(JSON.stringify({ pending: [] })); },
      [`/v1/sessions/${sessionId}/messages`]: (response, url) => {
        const afterSeq = Number(url.searchParams.get('afterSeq'));
        response.end(JSON.stringify({ messages: transcript.filter((row) => row.seq > afterSeq), hasMore: false }));
      },
    },
  });

  expect(admitted).toMatchObject({ localId, ciphertext: expect.any(String) });
  expect(result).toEqual({ ok: true, sessionId, localId, waited: true });
});
