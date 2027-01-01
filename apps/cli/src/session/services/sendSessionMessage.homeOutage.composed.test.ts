import fastify from 'fastify';
import { Server } from 'socket.io';
import { expect, it, vi } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { observeWorkflowSessionInputResult } from '@/daemon/workflows/stepExecution';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

it.each([
  { name: '20-second outage', gapMs: 20_000 },
  { name: 'outage beyond 60 seconds', gapMs: 61_000 },
  { name: 'authored deadline during an outage', gapMs: 2_000, deadline: true },
  { name: 'a Home-held reply whose transcript read is interrupted', gapMs: 2_000, held: true },
])('observes the same accepted input through $name', async ({ gapMs, deadline, held }) => {
  const sessionId = 'c333333333333333333333333';
  const localId = 'reviewer-input';
  const answerId = 'reviewer-answer';
  const sessionPath = `/v2/sessions/${sessionId}`;
  const inputPath = `${sessionPath}/messages/by-local-id/${localId}`;
  const home = fastify();
  const controller = new AbortController();
  const accepted = Promise.withResolvers<void>();
  const cut = Promise.withResolvers<void>();
  const interruptedRead = Promise.withResolvers<void>();
  const heldRead = Promise.withResolvers<void>();
  const awaitingReply = Promise.withResolvers<void>();
  const messagesPath = `/v1/sessions/${sessionId}/messages`;
  let reachable = true;
  let inputMaterialized = false;
  let heldReplyDelivered = false;
  let interruptedHeldRead = false;
  let completed = false;
  let connections = 0;
  let refusedConnections = 0;

  home.addHook('onRequest', async (request, reply) => {
    const isMessagesRead = request.url.split('?')[0] === messagesPath;
    if (heldReplyDelivered && isMessagesRead && !interruptedHeldRead) {
      interruptedHeldRead = true;
      reachable = false;
    }
    if (reachable) return;
    if (request.url.split('?')[0] === `${inputPath}/reply` || (held && isMessagesRead)) interruptedRead.resolve();
    await reply.code(503).send({ error: 'unavailable' });
  });
  home.addHook('onResponse', async (request, reply) => {
    if (deadline && inputMaterialized && request.url.split('?')[0] === `${inputPath}/reply` && reply.statusCode === 200) {
      awaitingReply.resolve();
    }
  });
  const updates = new Server(home.server, {
    path: '/v1/updates/',
    allowRequest(_request, accept) {
      if (!reachable) refusedConnections += 1;
      accept(null, reachable);
    },
  });
  updates.on('connection', () => { connections += 1; });

  home.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
  home.get(sessionPath, async () => ({ session: createSessionRecordFixture({
    id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
  }) }));
  home.get(`${sessionPath}/pending`, async () => ({ pending: [] }));
  home.get(inputPath, async () => ({ message: {
    id: 'admitted-input', localId, seq: 1, createdAt: 1, updatedAt: 1, sidechainId: null, messageRole: 'user',
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Review the change' } } },
  } }));
  const readReply = () => ({
    v: 1, status: 'available', progress: {
      v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'reviewer-turn',
      ...(completed ? { outcome: { kind: 'answer', result: { sessionId, messageId: answerId } } } : {}),
    },
  });
  home.get(`${inputPath}/reply`, async request => {
    if (!new URL(request.url, 'http://localhost').searchParams.has('wait')) return readReply();
    heldRead.resolve();
    await cut.promise;
    heldReplyDelivered = true;
    return { v: 1, settled: 'reply', reply: readReply() };
  });
  home.get(messagesPath, async () => ({
    messages: completed ? [{
      id: answerId, localId: answerId, seq: 2, createdAt: 2, updatedAt: 2, sidechainId: null, messageRole: 'agent',
      content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Review complete' } } },
    }] : [],
    hasMore: false, nextAfterSeq: null, nextBeforeSeq: null,
  }));
  const origin = await home.listen({ host: '127.0.0.1', port: 0 });
  let observation: ReturnType<typeof observeWorkflowSessionInputResult> | undefined;
  try {
    let settled = false;
    observation = runWithServerHttpBaseUrl(origin, () => observeWorkflowSessionInputResult({
      credentials: { token: 'requester', encryption: null }, sessionId, localId, signal: controller.signal,
      ...(held ? { observeThroughHomeReplyWait: true } : {}),
      ...(deadline ? { timeoutAfterInputMs: gapMs } : {}),
      onInputMaterialized: async () => {
        inputMaterialized = true;
        accepted.resolve();
        // A deadline case establishes the outstanding reply before the cut.
        // The unbounded socket cases also cover a lost first completion read.
        if (!held && !deadline) await cut.promise;
        return deadline ? Date.now() + gapMs : undefined;
      },
    }));
    void observation.then(() => { settled = true; }, () => { settled = true; });
    await Promise.race([accepted.promise, observation.then(result => { throw new Error(JSON.stringify(result)); })]);
    if (held) {
      await heldRead.promise;
      completed = true;
      cut.resolve();
      await interruptedRead.promise;
    } else {
      await vi.waitFor(() => expect(connections).toBe(1), { timeout: 5_000 });
      if (deadline) {
        await Promise.race([awaitingReply.promise, observation.then(result => { throw new Error(JSON.stringify(result)); })]);
      }
      reachable = false;
      for (const socket of updates.sockets.sockets.values()) socket.conn.close();
      cut.resolve();
      if (!deadline) {
        await interruptedRead.promise;
        await vi.waitFor(() => expect(refusedConnections).toBeGreaterThan(0), { timeout: 5_000 });
      }
      completed = true;
    }
    if (deadline) {
      await expect(observation).resolves.toMatchObject({ ok: false, code: 'session_reply_timeout' });
    } else {
      await new Promise<void>(resolve => setTimeout(resolve, gapMs));
      expect(settled).toBe(false);
      reachable = true;
      await expect(observation).resolves.toMatchObject({ ok: true, result: { kind: 'final_text', text: 'Review complete' } });
      expect(connections).toBe(held ? 1 : 2);
    }
  } finally {
    controller.abort();
    cut.resolve();
    await observation;
    await updates.close();
  }
}, 150_000);
