import { afterEach, describe, expect, it } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';

import { createRunDirs } from '../../src/testkit/runDir';
import { fetchJson } from '../../src/testkit/http';
import { createPlainSession, createSessionWithCiphertexts, currentSessionContentHeaders } from '../../src/testkit/sessions';
import { createTestAuth } from '../../src/testkit/auth';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: Account encryption conversion keeps existing sessions readable', () => {
  let server: StartedServer | null = null;

  afterEach(async () => {
    await server?.stop();
    server = null;
  });

  it('keeps prior E2EE Sessions readable after the Account mode changes', async () => {
    const testDir = run.testDir('encryption-account-mode-switch');
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      },
    });

    const auth = await createTestAuth(server.baseUrl);

    const readFirstMessageContentType = async (sessionId: string): Promise<'encrypted' | 'plain'> => {
      const messages = await fetchJson<any>(`${server!.baseUrl}/v1/sessions/${sessionId}/messages?limit=10`, {
        headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
        timeoutMs: 15_000,
      });
      expect(messages.status).toBe(200);
      const first = messages.data?.messages?.[0];
      const t = first?.content?.t;
      if (t !== 'encrypted' && t !== 'plain') {
        throw new Error(`Unexpected message content.t: ${JSON.stringify(t)}`);
      }
      return t;
    };

    const { sessionId: sessionA } = await createSessionWithCiphertexts({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: 'e2e-switch-a',
      metadataCiphertextBase64: Buffer.from('cipher-meta-a', 'utf8').toString('base64'),
    });
    const writeA = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionA}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        localId: 'm-a-1',
        ciphertext: Buffer.from('cipher-a-1', 'utf8').toString('base64'),
      }),
      timeoutMs: 15_000,
    });
    expect(writeA.status, JSON.stringify(writeA.data)).toBe(200);
    expect(writeA.data?.didWrite).toBe(true);
    expect(await readFirstMessageContentType(sessionA)).toBe('encrypted');

    // Establish the post-conversion Account state in this disposable Home.
    const accountId = readAccountIdFromToken(auth.token);
    if (!accountId || !server.databaseUrl) throw new Error('Expected the test Account and its SQLite database');
    const db = await createServerLightDatabaseClient('sqlite', server.databaseUrl);
    try {
      expect(await db.$transaction(tx => tx.$executeRawUnsafe(
        'UPDATE "Account" SET "encryptionMode" = ?, "encryptionModeUpdatedAt" = ? WHERE "id" = ? AND "encryptionMode" = ?',
        'plain', Date.now(), accountId, 'e2ee',
      ))).toBe(1);
    } finally {
      await db.$disconnect();
    }

    const sessionB = await createPlainSession({
      baseUrl: server.baseUrl,
      token: auth.token,
      tag: 'e2e-switch-b',
      metadata: { path: '/tmp', flavor: 'claude' },
    });
    const writeB = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionB}/messages`, {
      method: 'POST',
      headers: {
        ...currentSessionContentHeaders,
        Authorization: `Bearer ${auth.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        localId: 'm-b-1',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'plain-b-1' } } },
      }),
      timeoutMs: 15_000,
    });
    expect(writeB.status).toBe(200);
    expect(writeB.data?.didWrite).toBe(true);
    expect(await readFirstMessageContentType(sessionB)).toBe('plain');

    // Existing sessions remain accessible and preserve their encryptionMode.
    const sessionARecord = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionA}`, {
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 15_000,
    });
    expect(sessionARecord.status).toBe(200);
    expect(sessionARecord.data?.session?.encryptionMode).toBe('e2ee');

    const sessionBRecord = await fetchJson<any>(`${server.baseUrl}/v2/sessions/${sessionB}`, {
      headers: { Authorization: `Bearer ${auth.token}`, ...currentSessionContentHeaders },
      timeoutMs: 15_000,
    });
    expect(sessionBRecord.status).toBe(200);
    expect(sessionBRecord.data?.session?.encryptionMode).toBe('plain');

    expect(await readFirstMessageContentType(sessionA)).toBe('encrypted');
    expect(await readFirstMessageContentType(sessionB)).toBe('plain');
  }, 180_000);
});
