import { afterEach, describe, expect, it } from 'vitest';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createPlainSession, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { createTestAuth } from '../../src/testkit/auth';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: plaintext pending queue v2 materialize-next', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('enqueues and materializes plaintext pending items into plaintext transcript messages', async () => {
    const testDir = run.testDir('encryption-plaintext-pending-queue-v2-materialize');
    server = await startServerLight({
      testDir,
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      },
    });

    const auth = await createTestAuth(server.baseUrl);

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

    const materialize = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionId}/pending/materialize-next`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 20_000,
    });
    expect(materialize.status).toBe(200);
    expect(materialize.data?.ok).toBe(true);
    expect(materialize.data?.didMaterialize).toBe(true);
    expect(materialize.data?.didWriteMessage).toBe(true);
    expect(materialize.data?.message?.localId).toBe(localId);
    expect(materialize.data?.message?.messageRole).toBe('user');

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
