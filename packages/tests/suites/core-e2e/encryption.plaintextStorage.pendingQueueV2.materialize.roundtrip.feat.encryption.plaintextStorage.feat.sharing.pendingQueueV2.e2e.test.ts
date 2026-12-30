import {
  ACCEPTED_PENDING_SETTLEMENT_EVENT_V1,
  AcceptedPendingSettlementResponseV1Schema,
  type AcceptedPendingSettlementRequestV1,
} from '@happier-dev/protocol/sessions/pending/acceptedPendingSettlementV1';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { afterEach, describe, expect, it } from 'vitest';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createPlainSession, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { buildPlainMachineContentFixture } from '../../src/testkit/machineIdentity';
import { resolveServerSourceModeDefaults } from '../../src/testkit/process/providerSourcePreparation.mjs';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createMachineBoundSessionScopedSocketCollector } from '../../src/testkit/sessionSocketBinding';
import type { SocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: plaintext pending queue v2 materialize-next', () => {
  let server: StartedServer | null = null;
  let socket: SocketCollector | null = null;

  afterEach(async () => {
    socket?.close();
    socket = null;
    await server?.stop();
    server = null;
  });

  it('enqueues and materializes plaintext pending items into plaintext transcript messages', async () => {
    const testDir = run.testDir('encryption-plaintext-pending-queue-v2-materialize');
    server = await startServerLight({
      testDir,
      dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
      extraEnv: {
        ...resolveServerSourceModeDefaults(process.env),
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });

    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });

    const sessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: 'e2e-plaintext-pending',
      metadata: { path: '/tmp', flavor: 'claude' },
    });

    const localId = 'pending-local-plain-1';
    const enqueue = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/pending`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
        ...currentSessionContentHeaders,
      },
      body: JSON.stringify({
        localId,
        messageRole: 'user',
        content: {
          t: 'plain',
          v: { role: 'user', content: { type: 'text', text: 'hello pending plain' } },
        },
      }),
      timeoutMs: 15_000,
    });
    expect(enqueue.status).toBe(200);
    expect(enqueue.data?.didWrite).toBe(true);
    expect(enqueue.data?.pending?.localId).toBe(localId);
    expect(enqueue.data?.pending?.messageRole).toBe('user');
    expect(enqueue.data?.pending?.content?.t).toBe('plain');

    const list1 = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/pending`, {
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 15_000,
    });
    expect(list1.status).toBe(200);
    expect(list1.data?.pending?.[0]?.localId).toBe(localId);
    expect(list1.data?.pending?.[0]?.content?.t).toBe('plain');
    expect(list1.data?.pending?.[0]?.content?.v?.content?.text).toBe('hello pending plain');

    const refused = await fetchJson<unknown>(`${server.baseUrl}/v2/sessions/${sessionId}/pending/materialize-next`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json', ...currentSessionContentHeaders },
      body: JSON.stringify({ deliveryState: 'provider' }),
    });
    expect(refused.status, JSON.stringify(refused.data)).toBe(403);
    expect(refused.data).toEqual({ error: 'forbidden' });

    const terminal = await createTestTerminalAuth(server.baseUrl, auth);
    const { socket: publisher } = await createMachineBoundSessionScopedSocketCollector({
      baseUrl: server.baseUrl,
      token: terminal.token,
      sessionId,
      machineContent: buildPlainMachineContentFixture('plaintext-pending-publisher'),
    });
    socket = publisher;
    publisher.connect();
    await waitFor(() => publisher.isConnected(), { timeoutMs: 20_000 });
    expect(await publisher.emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
      sessionId,
      mutationId: 'publisher-snapshot',
      snapshot: { state: 'idle', activeCount: 0 },
    })).toMatchObject({ status: 'applied' });

    const claimed = await publisher.emitWithAck('pending-materialize-next', {
      sid: sessionId,
      deliveryState: 'provider',
      deliveryTiming: 'after_runtime_idle',
      foregroundState: 'ready',
    }, 20_000);
    expect(claimed).toMatchObject({ ok: true, didMaterialize: true, didWrite: false, message: { localId, messageRole: 'user' } });

    const turnId = `turn-${localId}`;
    expect(await publisher.emitWithAck('session-turn-mutation', {
      v: 1, sessionId, turnId, mutationId: `begin-${turnId}`, action: 'begin', agentId: 'claude', observedAt: Date.now(),
    })).toMatchObject({ result: 'success', applied: true });
    const acceptedAtMs = Date.now();
    const acceptedTurn = { kind: 'newTurn', turnId } as const;
    const settlement = await publisher.emitWithAck(ACCEPTED_PENDING_SETTLEMENT_EVENT_V1, {
      v: 1,
      sessionId,
      localId,
      acceptedTurn,
      acceptedDelivery: { t: 'plain', v: { v: 1, acceptedAtMs, delivery: acceptedTurn } },
    } satisfies AcceptedPendingSettlementRequestV1);
    expect(AcceptedPendingSettlementResponseV1Schema.parse(settlement)).toMatchObject({
      ok: true, didResolve: true, message: { localId, messageRole: 'user' },
    });

    const list2 = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/pending`, {
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 15_000,
    });
    expect(list2.status).toBe(200);
    expect(list2.data?.pending?.length ?? 0).toBe(0);

    const messages = await fetchJson<any>(`${server.baseUrl}/v1/sessions/${sessionId}/messages?limit=10`, {
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 15_000,
    });
    expect(messages.status).toBe(200);
    const first = messages.data?.messages?.[0];
    expect(first?.localId).toBe(localId);
    expect(first?.messageRole).toBe('user');
    expect(first?.content?.t).toBe('plain');
    expect(first?.content?.v?.content?.text).toBe('hello pending plain');

    const userMessages = await fetchJson<any>(`${server.baseUrl}/v1/sessions/${sessionId}/messages?role=user&limit=10`, {
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 15_000,
    });
    expect(userMessages.status).toBe(200);
    expect(userMessages.data?.messages?.[0]?.localId).toBe(localId);
  }, 180_000);
});
